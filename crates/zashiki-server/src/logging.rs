//! Persistent, redacted server log: `tracing` events to a rotating file plus stderr.

use std::borrow::Cow;
use std::ffi::OsString;
use std::io::{self, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use file_rotate::{compression::Compression, suffix::AppendCount, ContentLimit, FileRotate};
use regex::Regex;
use secrecy::{ExposeSecret as _, SecretString};
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::layer::SubscriberExt as _;
use tracing_subscriber::util::SubscriberInitExt as _;
use tracing_subscriber::EnvFilter;

use crate::logs::{LogSizeLimit, LogSwitch, Logs};

/// How many older files are kept, all but the newest compressed.
const OLDER_LOG_FILES: usize = 3;
/// A shorter token is not looked for: it would match ordinary text and leave the log unreadable.
const MIN_TOKEN_CHARS: usize = 8;
#[cfg(unix)]
const LOG_FILE_MODE: u32 = 0o600;

static TOKEN_SHAPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b[0-9a-fA-F]{48}\b").expect("static regex"));

/// Rewrites a formatted log line to drop secrets before it reaches a sink.
pub struct Redactor {
    home: Option<String>,
    // Literal token catches an any-shape ZK_TOKEN; TOKEN_SHAPE backs up other 48-hex secrets.
    token: Option<String>,
}

impl Redactor {
    pub fn new(home: Option<String>, token: Option<String>) -> Self {
        Self {
            // len > 1 so a degenerate HOME (e.g. "/") doesn't rewrite every path separator.
            home: home.filter(|h| h.len() > 1),
            token: token.filter(|t| t.chars().count() >= MIN_TOKEN_CHARS),
        }
    }

    pub fn redact(&self, line: &str) -> String {
        let mut out = Cow::Borrowed(line);
        if let Some(token) = &self.token {
            if out.contains(token.as_str()) {
                out = Cow::Owned(out.replace(token.as_str(), "[REDACTED_TOKEN]"));
            }
        }
        if let Some(home) = &self.home {
            if out.contains(home.as_str()) {
                out = Cow::Owned(out.replace(home.as_str(), "~"));
            }
        }
        TOKEN_SHAPE.replace_all(&out, "[REDACTED_TOKEN]").into_owned()
    }
}

/// `io::Write` adapter that redacts each complete line; buffers across `write` calls to keep a secret
/// scrubbed even when it is split mid-line.
pub struct RedactWriter<W: Write> {
    inner: W,
    redactor: Arc<Redactor>,
    buf: Vec<u8>,
}

impl<W: Write> RedactWriter<W> {
    pub fn new(inner: W, redactor: Arc<Redactor>) -> Self {
        Self { inner, redactor, buf: Vec::new() }
    }

    fn drain_lines(&mut self) -> io::Result<()> {
        while let Some(nl) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=nl).collect();
            let text = String::from_utf8_lossy(&line[..line.len() - 1]);
            let mut redacted = self.redactor.redact(&text);
            redacted.push('\n');
            self.inner.write_all(redacted.as_bytes())?;
        }
        Ok(())
    }
}

impl<W: Write> Write for RedactWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        self.drain_lines()?;
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.buf.is_empty() {
            let text = String::from_utf8_lossy(&self.buf);
            self.inner.write_all(self.redactor.redact(&text).as_bytes())?;
            self.buf.clear();
        }
        self.inner.flush()
    }
}

impl<W: Write> Drop for RedactWriter<W> {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

/// Passes writes through only while `on` is on; dropped ones never reach the file or its size count.
struct SwitchedWriter<W: Write> {
    inner: W,
    on: LogSwitch,
}

impl<W: Write> Write for SwitchedWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if self.on.is_on() {
            self.inner.write_all(data)?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// A log file that starts anew before the line after the one that took it past `limit`, so no line is
/// ever cut in two.
struct RotatingFile {
    path: PathBuf,
    file: FileRotate<AppendCount>,
    written: u64,
    limit: LogSizeLimit,
}

impl RotatingFile {
    fn new(path: &Path, limit: LogSizeLimit) -> Self {
        let mut rotating = Self {
            path: path.to_path_buf(),
            file: Self::open(path),
            written: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
            limit,
        };
        rotating.keep_older_owner_only();
        rotating
    }

    fn open(path: &Path) -> FileRotate<AppendCount> {
        FileRotate::new(
            path,
            AppendCount::new(OLDER_LOG_FILES),
            ContentLimit::None,
            Compression::OnRotate(1),
            #[cfg(unix)]
            Some(LOG_FILE_MODE),
        )
    }

    fn rotate(&mut self) {
        self.written = 0;
        self.remove_half_compressed();
        // FileRotate panics on an older file that is gone, so have it look again at which there are.
        self.reopen();
        let rotated = catch_unwind(AssertUnwindSafe(|| self.file.rotate()));
        match rotated {
            Ok(Ok(())) => {}
            Ok(Err(e)) => eprintln!("zashiki-server: a log file could not be rotated: {e}"),
            // It may have closed the file before it panicked.
            Err(_) => self.reopen(),
        }
        self.keep_older_owner_only();
    }

    /// Keeps the file it has when it cannot be opened again: FileRotate panics then, and a panic here
    /// would end the thread that writes the log.
    fn reopen(&mut self) {
        if let Ok(file) = catch_unwind(|| Self::open(&self.path)) {
            self.file = file;
        }
    }

    /// A compression that failed leaves both files, and FileRotate takes either for the older one.
    fn remove_half_compressed(&self) {
        for n in 1..=OLDER_LOG_FILES + 1 {
            let older = |suffix: &str| {
                let mut name = self.path.clone().into_os_string();
                name.push(format!(".{n}{suffix}"));
                PathBuf::from(name)
            };
            if older("").exists() {
                let _ = std::fs::remove_file(older(".gz"));
            }
        }
    }

    /// Compressed files are created with the umask's mode.
    fn keep_older_owner_only(&mut self) {
        #[cfg(unix)]
        for path in self.file.log_paths() {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(LOG_FILE_MODE));
        }
    }
}

impl Write for RotatingFile {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if !self.path.exists() {
            // Deleted by hand: the open file could no longer be read by anyone.
            self.reopen();
            self.written = 0;
        }
        if self.written > self.limit.get() {
            self.rotate();
        }
        self.file.write_all(data)?;
        self.written += data.len() as u64;
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

/// Where the server logs: `override_path` (ZK_SERVER_LOG), else the app's own log for the server on
/// the app's port. Any other server logs to stderr only, so no file has two writers.
pub fn server_log_path(
    override_path: Option<OsString>,
    home: Option<OsString>,
    port: u16,
) -> Option<PathBuf> {
    if let Some(path) = override_path {
        return Some(PathBuf::from(path));
    }
    if port != crate::DEFAULT_PORT {
        return None;
    }
    let home = home.filter(|h| !h.is_empty())?;
    Some(PathBuf::from(home).join("Library/Logs/zashiki/server.log"))
}

fn open_log_file(path: &Path, limit: LogSizeLimit) -> io::Result<RotatingFile> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // FileRotate::new defers the open, so probe writability here to make the fail-soft decision eager.
    // The probe must set the mode, since creating the file here means FileRotate won't (its mode applies
    // only to files it creates).
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(LOG_FILE_MODE);
    }
    opts.open(path)?;
    Ok(RotatingFile::new(path, limit))
}

/// Installs the global `tracing` subscriber, redacting both stderr and the rotating file. Adds the file
/// when `log_path` is writable, else stays stderr-only so an unwritable log dir never blocks startup.
/// `server_log` turns only the file off; stderr keeps every line. Also opens the logs beside it.
/// Returns the file workers' guards, held for the process lifetime.
pub fn init(
    log_path: Option<PathBuf>,
    token: Option<&SecretString>,
    limit: LogSizeLimit,
    server_log: LogSwitch,
    operations_log: LogSwitch,
    version: Option<String>,
) -> (Logs, Vec<WorkerGuard>) {
    let token = token.map(|t| t.expose_secret().clone());
    let redactor = Arc::new(Redactor::new(std::env::var("HOME").ok(), token));
    let stderr_redactor = Arc::clone(&redactor);
    // Default info (RUST_LOG overrides): keeps dependency debug/trace out of the sinks.
    let filter = EnvFilter::builder()
        .with_default_directive(tracing_subscriber::filter::LevelFilter::INFO.into())
        .from_env_lossy();
    // with_ansi(false): color escapes would corrupt the crash tail and the redactor's literal matches.
    let stderr_layer = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(move || RedactWriter::new(io::stderr(), Arc::clone(&stderr_redactor)));

    let opened = log_path.as_deref().map(|path| open_log_file(path, limit.clone()));
    let side_redactor = Arc::clone(&redactor);
    let (file_layer, guard) = match opened.transpose() {
        Ok(Some(rotate)) => {
            let (writer, guard) = tracing_appender::non_blocking(SwitchedWriter {
                inner: RedactWriter::new(rotate, redactor),
                on: server_log.clone(),
            });
            let layer = tracing_subscriber::fmt::layer().with_ansi(false).with_writer(writer);
            (Some(layer), Some(guard))
        }
        Ok(None) => (None, None),
        Err(e) => {
            eprintln!("zashiki-server: persistent log file unavailable: {e}");
            (None, None)
        }
    };

    // try_init (not init) so a second call is a no-op rather than a panic.
    let _ = tracing_subscriber::registry()
        .with(filter)
        .with(stderr_layer)
        .with(file_layer)
        .try_init();
    let dir = guard.as_ref().and(log_path.as_deref()).and_then(Path::parent);
    let (mut logs, mut guards) = match dir {
        Some(dir) => open_side_logs(dir, limit, version, Some(side_redactor)),
        None => (Logs { limit, version, ..Logs::default() }, Vec::new()),
    };
    logs.server_log = server_log;
    logs.operations_log = operations_log;
    guards.extend(guard);
    (logs, guards)
}

/// Opens `operations.log` and `input.log` in `dir`. One that cannot be opened is left out.
pub(crate) fn open_side_logs(
    dir: &Path,
    limit: LogSizeLimit,
    version: Option<String>,
    redactor: Option<Arc<Redactor>>,
) -> (Logs, Vec<WorkerGuard>) {
    let redactor = redactor.unwrap_or_else(|| Arc::new(Redactor::new(None, None)));
    let mut guards = Vec::new();
    let mut open = |name: &str| {
        let file = match open_log_file(&dir.join(name), limit.clone()) {
            Ok(file) => file,
            Err(e) => {
                tracing::warn!("{name} is unavailable: {e}");
                return None;
            }
        };
        let (writer, guard) =
            tracing_appender::non_blocking(RedactWriter::new(file, Arc::clone(&redactor)));
        guards.push(guard);
        Some(Mutex::new(writer))
    };
    let operations = open("operations.log");
    let input = open("input.log");
    (Logs { limit, version, operations, input, ..Logs::default() }, guards)
}

/// Reads a panic payload as text, covering the `&str` and `String` shapes that `panic!`/`unwrap`
/// produce; anything else is reported as non-string rather than dropped.
fn panic_payload_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "<non-string panic payload>".to_string()
    }
}

/// Routes panics through `tracing::error!` so the cause lands in the redacted server log, then chains
/// to the previous hook (default: print to stderr). Without this a panic prints only to stderr, which
/// the sidecar discards — leaving `server.log` with no record of why the process died. Install after
/// [`init`] so the subscriber is already in place.
pub fn install_panic_logger() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "<unknown location>".to_string());
        // "panicked at" keeps the crash line greppable in server.log.
        tracing::error!("zashiki-server panicked at {location}: {}", panic_payload_message(info.payload()));
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef"; // 48 hex

    fn redactor() -> Arc<Redactor> {
        Arc::new(Redactor::new(Some("/Users/alice".to_string()), Some(TOKEN.to_string())))
    }

    #[test]
    fn redact_scrubs_48_hex_token() {
        let out = redactor().redact(&format!("token file wrote {TOKEN} ok"));
        assert!(!out.contains(TOKEN), "token must not survive: {out}");
        assert!(out.contains("[REDACTED_TOKEN]"), "{out}");
    }

    #[test]
    fn redact_scrubs_any_shape_external_token() {
        // An externally supplied ZK_TOKEN need not be 48 hex; the literal seed must still catch it.
        let r = Redactor::new(None, Some("hunter22".to_string()));
        assert_eq!(r.redact("auth with hunter22 failed"), "auth with [REDACTED_TOKEN] failed");
    }

    #[test]
    fn redact_scrubs_token_abutting_word_chars() {
        // The 48-hex regex needs word boundaries; the literal seed does not, so a token joined to a word
        // char (e.g. inside a filename) is still caught.
        let out = redactor().redact(&format!("wrote {TOKEN}_bak"));
        assert!(!out.contains(TOKEN), "{out}");
    }

    #[test]
    fn redact_without_token_seed_still_scrubs_48_hex() {
        let r = Redactor::new(None, None);
        let out = r.redact(&format!("saw {TOKEN}"));
        assert!(!out.contains(TOKEN) && out.contains("[REDACTED_TOKEN]"), "{out}");
    }

    #[test]
    fn redact_leaves_64_hex_sha_intact() {
        let sha = "a".repeat(64);
        let out = redactor().redact(&format!("commit {sha}"));
        assert!(out.contains(&sha), "a 64-hex sha is not token-shaped: {out}");
    }

    #[test]
    fn redact_scrubs_uppercase_token() {
        let upper = TOKEN.to_uppercase();
        let out = redactor().redact(&format!("ZK_TOKEN={upper}"));
        assert!(!out.contains(&upper) && out.contains("[REDACTED_TOKEN]"), "{out}");
    }

    #[test]
    fn redact_collapses_home_to_tilde() {
        let out = redactor().redact("restore failed at /Users/alice/.zashiki/saves/last.tsv");
        assert_eq!(out, "restore failed at ~/.zashiki/saves/last.tsv");
    }

    #[test]
    fn redact_collapses_every_home_occurrence() {
        let out = redactor().redact("/Users/alice/a and /Users/alice/b");
        assert_eq!(out, "~/a and ~/b");
    }

    #[test]
    fn redact_is_noop_without_secrets() {
        assert_eq!(redactor().redact("plain listening line"), "plain listening line");
    }

    #[test]
    fn empty_home_disables_path_collapse() {
        let r = Redactor::new(Some(String::new()), None);
        assert_eq!(r.redact("/Users/alice/x"), "/Users/alice/x");
    }

    #[test]
    fn degenerate_root_home_does_not_collapse_separators() {
        let r = Redactor::new(Some("/".to_string()), None);
        assert_eq!(r.redact("/Users/alice/x"), "/Users/alice/x");
    }

    #[test]
    fn open_log_file_creates_parent_and_probes_writable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logs").join("server.log");
        assert!(open_log_file(&path, LogSizeLimit::default()).is_ok());
        assert!(path.parent().unwrap().is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "the live log must be created owner-only");
        }
    }

    #[test]
    #[cfg(unix)]
    fn open_log_file_then_write_keeps_live_file_owner_only() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let mut w = open_log_file(&path, LogSizeLimit::default()).unwrap();
        writeln!(w, "a line").unwrap();
        w.flush().unwrap();
        drop(w);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "the live log must stay owner-only after writes");
    }

    #[test]
    fn open_log_file_errs_when_path_is_unwritable() {
        let dir = tempfile::tempdir().unwrap();
        // Parent is a regular file, so create_dir_all/open must fail and callers fall back to stderr-only.
        let file = dir.path().join("not-a-dir");
        std::fs::write(&file, b"x").unwrap();
        assert!(open_log_file(&file.join("server.log"), LogSizeLimit::default()).is_err());
    }

    #[test]
    fn redact_writer_scrubs_token_split_across_writes() {
        let sink = Vec::new();
        let mut w = RedactWriter::new(sink, redactor());
        // Split the token between two write() calls; only line buffering catches this.
        w.write_all(format!("line {}", &TOKEN[..20]).as_bytes()).unwrap();
        w.write_all(format!("{}\n", &TOKEN[20..]).as_bytes()).unwrap();
        let out = String::from_utf8(std::mem::take(&mut w.inner)).unwrap();
        assert!(!out.contains(TOKEN) && out.contains("[REDACTED_TOKEN]"), "{out}");
    }

    #[test]
    fn redact_writer_scrubs_each_line_of_a_multiline_event() {
        let sink = Vec::new();
        let mut w = RedactWriter::new(sink, redactor());
        w.write_all(format!("a /Users/alice/x\nb {TOKEN}\n").as_bytes()).unwrap();
        let out = String::from_utf8(std::mem::take(&mut w.inner)).unwrap();
        assert_eq!(out, "a ~/x\nb [REDACTED_TOKEN]\n");
    }

    #[test]
    fn redact_writer_flushes_residual_without_trailing_newline() {
        let sink = Vec::new();
        let mut w = RedactWriter::new(sink, redactor());
        w.write_all(format!("tail {TOKEN}").as_bytes()).unwrap();
        w.flush().unwrap();
        let out = String::from_utf8(std::mem::take(&mut w.inner)).unwrap();
        assert_eq!(out, "tail [REDACTED_TOKEN]");
    }

    #[test]
    fn rotation_bounds_file_count_and_applies_mode() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(100));
        for i in 0..200 {
            w.write_all(format!("line {i:04} 0123456789abcdef0123456789abcdef\n").as_bytes()).unwrap();
        }
        w.flush().unwrap();
        drop(w);

        let files: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("server.log"))
            .collect();
        assert!(
            files.len() == OLDER_LOG_FILES + 1,
            "live file + the older ones kept, got {}",
            files.len()
        );
        let newest_older = std::fs::read_to_string(dir.path().join("server.log.1")).unwrap();
        assert!(newest_older.lines().all(|l| l.len() == 42), "no line is cut: {newest_older}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            for f in &files {
                let mode = f.metadata().unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o600, "{:?} must be 0600", f.file_name());
            }
        }
    }

    #[test]
    fn a_file_deleted_by_hand_is_started_anew() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.log");
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(1_000));
        w.write_all(b"secret\n").unwrap();
        std::fs::remove_file(&path).unwrap();
        w.write_all(b"next\n").unwrap();
        w.flush().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "next\n");
    }

    #[test]
    fn an_older_file_deleted_by_hand_does_not_stop_the_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.log");
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(1));
        for line in ["one\n", "two\n", "three\n"] {
            w.write_all(line.as_bytes()).unwrap();
        }
        for entry in std::fs::read_dir(dir.path()).unwrap() {
            let older = entry.unwrap().path();
            if older != path {
                std::fs::remove_file(older).unwrap();
            }
        }
        w.write_all(b"four\n").unwrap();
        w.flush().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "four\n");
    }

    #[test]
    fn a_compression_that_failed_does_not_stop_the_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        for older in ["server.log", "server.log.1", "server.log.2", "server.log.2.gz"] {
            std::fs::write(dir.path().join(older), "older\n").unwrap();
        }
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(1));
        for line in ["one\n", "two\n"] {
            w.write_all(line.as_bytes()).unwrap();
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_that_cannot_be_read_does_not_stop_the_log() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(1));
        w.write_all(b"one\n").unwrap();
        let mode = |m| std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(m));
        mode(0o300).unwrap();
        w.write_all(b"two\n").unwrap();
        mode(0o700).unwrap();
        w.write_all(b"three\n").unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().ends_with("three\n"));
    }

    #[test]
    fn a_lowered_limit_applies_to_an_open_file_at_its_next_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let limit = LogSizeLimit::bytes(10 << 20);
        let mut w = RotatingFile::new(&path, limit.clone());
        w.write_all(&vec![b'a'; 2 << 20]).unwrap();
        limit.set(crate::protocol::LogFileMaxMb::clamped(1));
        w.write_all(b"next\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "next\n");
    }

    #[test]
    fn a_file_left_over_the_limit_rotates_at_its_first_line_and_drops_the_oldest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        std::fs::write(&path, vec![b'a'; 20]).unwrap();
        std::fs::write(dir.path().join("server.log.1"), "newest older").unwrap();
        for n in 2..=7 {
            std::fs::write(dir.path().join(format!("server.log.{n}.gz")), "older").unwrap();
        }
        let mut w = RotatingFile::new(&path, LogSizeLimit::bytes(10));
        w.write_all(b"next\n").unwrap();
        let mut names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["server.log", "server.log.1", "server.log.2.gz", "server.log.3.gz"]);
    }

    #[test]
    fn a_switched_off_log_takes_no_lines_until_it_is_on_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let on = LogSwitch::default();
        let mut w = SwitchedWriter {
            inner: RotatingFile::new(&path, LogSizeLimit::default()),
            on: on.clone(),
        };
        w.write_all(b"one\n").unwrap();
        on.set(false);
        w.write_all(b"two\n").unwrap();
        w.flush().unwrap();
        let kept = std::fs::read_to_string(&path).unwrap();
        assert_eq!(kept, "one\n", "the file stays, without new lines");
        on.set(true);
        w.write_all(b"three\n").unwrap();
        w.flush().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "one\nthree\n");
    }

    #[test]
    fn lines_dropped_while_off_do_not_count_toward_the_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let on = LogSwitch::new(false);
        let mut w = SwitchedWriter {
            inner: RotatingFile::new(&path, LogSizeLimit::bytes(10)),
            on: on.clone(),
        };
        w.write_all(&[b'a'; 100]).unwrap();
        on.set(true);
        w.write_all(b"first\n").unwrap();
        w.write_all(b"second line\n").unwrap();
        w.write_all(b"third\n").unwrap();
        w.flush().unwrap();
        let live = std::fs::read_to_string(&path).unwrap();
        assert_eq!(live, "third\n", "it rotates by what was written");
        assert_eq!(
            std::fs::read_to_string(dir.path().join("server.log.1")).unwrap(),
            "first\nsecond line\n"
        );
    }

    #[test]
    fn only_the_server_on_the_apps_port_writes_the_apps_log() {
        let home = || Some(OsString::from("/Users/alice"));
        let own = Some(PathBuf::from("/Users/alice/Library/Logs/zashiki/server.log"));
        assert_eq!(server_log_path(None, home(), crate::DEFAULT_PORT), own);
        assert_eq!(server_log_path(None, home(), 18_790), None);
        assert_eq!(server_log_path(None, None, crate::DEFAULT_PORT), None);
        assert_eq!(
            server_log_path(Some("/tmp/dev.log".into()), home(), 18_790),
            Some(PathBuf::from("/tmp/dev.log"))
        );
    }

    #[test]
    fn a_short_token_leaves_the_text_alone() {
        let r = Redactor::new(None, Some("t".to_string()));
        assert_eq!(r.redact("terminal attached"), "terminal attached");
    }

    #[test]
    fn fmt_layer_emits_no_ansi_escapes() {
        use tracing_subscriber::fmt::MakeWriter;

        #[derive(Clone)]
        struct Shared(Arc<Mutex<Vec<u8>>>);
        impl Write for Shared {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        impl<'a> MakeWriter<'a> for Shared {
            type Writer = Shared;
            fn make_writer(&'a self) -> Shared {
                self.clone()
            }
        }

        let buf = Arc::new(Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_writer(Shared(Arc::clone(&buf)))
            .finish();
        tracing::subscriber::with_default(subscriber, || {
            tracing::error!("boundary failure at /Users/alice/.zashiki");
        });
        assert!(
            !buf.lock().unwrap().contains(&0x1b),
            "no ESC byte may reach a sink that feeds a public issue"
        );
    }

    #[test]
    fn panic_payload_reads_str_and_string_shapes() {
        assert_eq!(panic_payload_message(&"boom"), "boom");
        assert_eq!(panic_payload_message(&"boom".to_string()), "boom");
    }

    #[test]
    fn panic_payload_falls_back_for_non_string() {
        assert_eq!(panic_payload_message(&42_u8), "<non-string panic payload>");
    }
}
