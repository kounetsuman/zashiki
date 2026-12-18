//! Implementation behind `POST /api/git/diff` and `POST /api/git/open`: runs git read-only to load
//! the two versions of a file, and checks an open target stays inside its repo.

use std::path::Path;
use std::process::Stdio;

use serde::Serialize;
use tokio::process::Command;

/// Response for `POST /api/git/diff`. Carries the two file versions so the client can render both
/// unified and split via CodeMirror's merge view. `oldText`/`newText` are empty when `binary` or
/// `tooLarge`, both of which are decided before either body is loaded.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffPayload {
    pub old_text: String,
    pub new_text: String,
    pub binary: bool,
    pub too_large: bool,
    pub added: u32,
    pub removed: u32,
}

/// Upper bound on either side's blob size (bytes) before a diff is refused as too large.
pub(crate) const DIFF_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Upper bound on added+removed lines before a diff is refused as too large.
pub(crate) const DIFF_MAX_LINES: u32 = 20_000;

// ---- git execution ----
//
// Every git process starts from `git_base`: no shell, `core.quotepath=false`,
// `GIT_LITERAL_PATHSPECS=1` (file arguments always follow `--`, so pathspec magic such as a
// leading `:` or `*` globs never widens "that one file"), and `core.fsmonitor=false`.
//
// The diff view runs git through `ReadOnlyGit`, which also refuses every other program a repo's
// own config can name.

fn git_base(path: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(path)
        .args(["-c", "core.quotepath=false", "-c", "core.fsmonitor=false"])
        .env("GIT_LITERAL_PATHSPECS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

fn git_command(path: &Path, args: &[&str]) -> Command {
    let mut cmd = git_base(path);
    cmd.args(args);
    cmd
}

/// Config that makes a read-only command skip the repo's hooks (no index write can fire
/// `post-index-change`) and signature verification through its `gpg.program`.
const READ_ONLY_CONFIG: [&str; 4] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "log.showSignature=false",
];

/// `args` with `--no-ext-diff --no-textconv` after a `diff`/`show`/`log` subcommand, so a diff
/// driver or textconv named by the repo's `.gitattributes` never runs, and with
/// `--ignore-submodules=dirty` after `status`/`diff`, so git never runs inside a submodule whose
/// own config the overrides were not built from. A submodule's new commit still shows.
fn read_only_args<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut out = args.to_vec();
    if matches!(args.first(), Some(&("status" | "diff"))) {
        out.insert(1, "--ignore-submodules=dirty");
    }
    if matches!(args.first(), Some(&("diff" | "show" | "log"))) {
        out.splice(1..1, ["--no-ext-diff", "--no-textconv"]);
    }
    out
}

/// Disabling overrides for every filter driver and config-defined hook that comes from outside
/// the user's own system/global config, from `git config --list --show-scope -z`. Names are
/// matched as bytes because git allows any bytes in a subsection name. An empty
/// `clean`/`smudge`/`process` disables that filter step, `required=false` keeps git from
/// failing, and `enabled=false` turns a `hook.<name>` off.
fn repo_config_overrides(listing: &[u8]) -> Vec<(Vec<u8>, &'static str)> {
    let mut drivers: Vec<&[u8]> = Vec::new();
    let mut hooks: Vec<&[u8]> = Vec::new();
    let mut fields = listing.split(|&b| b == 0);
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        if matches!(scope, b"system" | b"global") {
            continue;
        }
        let key = entry.split(|&b| b == b'\n').next().unwrap_or_default();
        let (names, rest) = if let Some(rest) = key.strip_prefix(b"filter.") {
            (&mut drivers, rest)
        } else if let Some(rest) = key.strip_prefix(b"hook.") {
            (&mut hooks, rest)
        } else {
            continue;
        };
        if let Some(dot) = rest.iter().rposition(|&b| b == b'.') {
            let name = &rest[..dot];
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    let key = |section: &[u8], name: &[u8], var: &[u8]| {
        [section, b".", name, b".", var].concat()
    };
    let filter_overrides = drivers.into_iter().flat_map(|d| {
        [
            (key(b"filter", d, b"clean"), ""),
            (key(b"filter", d, b"smudge"), ""),
            (key(b"filter", d, b"process"), ""),
            (key(b"filter", d, b"required"), "false"),
        ]
    });
    let hook_overrides = hooks
        .into_iter()
        .map(|h| (key(b"hook", h, b"enabled"), "false"));
    filter_overrides.chain(hook_overrides).collect()
}

#[cfg(unix)]
fn os_string(bytes: Vec<u8>) -> std::ffi::OsString {
    use std::os::unix::ffi::OsStringExt;
    std::ffi::OsString::from_vec(bytes)
}

#[cfg(not(unix))]
fn os_string(bytes: Vec<u8>) -> std::ffi::OsString {
    String::from_utf8_lossy(&bytes).into_owned().into()
}

/// git for commands Zashiki runs on a repo by itself, which must not execute any program the
/// repo's own config names, including a fetch from a promisor remote a repo can declare for
/// itself. Config overrides go through `GIT_CONFIG_KEY_n` rather than `-c`
/// because a driver or hook name may contain `=`, which `-c` would split on.
pub(crate) struct ReadOnlyGit<'a> {
    path: &'a Path,
    config_overrides: Vec<(std::ffi::OsString, &'static str)>,
}

/// The overrides for a config listing, or `None` unless git listed it cleanly: without the
/// listing nothing tells which programs the repo names, so the caller runs no read-only command.
fn overrides_from_listing(
    listing: std::io::Result<std::process::Output>,
) -> Option<Vec<(Vec<u8>, &'static str)>> {
    let output = listing.ok().filter(|o| o.status.success())?;
    Some(repo_config_overrides(&output.stdout))
}

impl<'a> ReadOnlyGit<'a> {
    /// `None` when the repo's config cannot be listed (not a repo, unreadable config, a git
    /// without `--show-scope`); such a repo is treated as a git failure.
    pub(crate) async fn open(path: &'a Path) -> Option<Self> {
        let listing = git_command(path, &["config", "--list", "--show-scope", "-z"])
            .output()
            .await;
        Some(Self {
            path,
            config_overrides: overrides_from_listing(listing)?
                .into_iter()
                .map(|(key, value)| (os_string(key), value))
                .collect(),
        })
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = git_base(self.path);
        cmd.args(READ_ONLY_CONFIG)
            .args(read_only_args(args))
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1");
        let inherited: usize = std::env::var("GIT_CONFIG_COUNT")
            .ok()
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        for (i, (key, value)) in self.config_overrides.iter().enumerate() {
            let n = inherited + i;
            cmd.env(format!("GIT_CONFIG_KEY_{n}"), key)
                .env(format!("GIT_CONFIG_VALUE_{n}"), value);
        }
        if !self.config_overrides.is_empty() {
            cmd.env(
                "GIT_CONFIG_COUNT",
                (inherited + self.config_overrides.len()).to_string(),
            );
        }
        cmd
    }

    /// stdout even on a non-zero exit (`git diff --no-index` exits non-zero when the files
    /// differ); empty on spawn failure.
    pub(crate) async fn stdout(&self, args: &[&str]) -> String {
        self.command(args)
            .output()
            .await
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    }

    /// stdout of a command that exited cleanly; `None` when it failed or could not start.
    pub(crate) async fn stdout_if_ok(&self, args: &[&str]) -> Option<String> {
        let output = self.command(args).output().await.ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// The first `max_bytes` of a command's stdout and whether it wrote more, in which case it is
    /// stopped there; `None` when it failed or could not start.
    pub(crate) async fn stdout_up_to(&self, args: &[&str], max_bytes: u64) -> Option<(Vec<u8>, bool)> {
        use tokio::io::AsyncReadExt;
        let mut cmd = self.command(args);
        cmd.stderr(Stdio::null()).kill_on_drop(true);
        let mut child = cmd.spawn().ok()?;
        let stdout = child.stdout.take()?;
        let mut bytes = Vec::new();
        stdout.take(max_bytes + 1).read_to_end(&mut bytes).await.ok()?;
        if bytes.len() as u64 > max_bytes {
            let _ = child.start_kill();
            let _ = child.wait().await;
            bytes.truncate(max_bytes as usize);
            return Some((bytes, true));
        }
        child.wait().await.ok()?.success().then_some((bytes, false))
    }
}

/// The byte size of a blob addressed as `<rev>:<file>` (e.g. `HEAD:app.ts`, `:app.ts`), or 0 when
/// the object is absent (a new file at HEAD, a staged-deleted file in the index).
async fn blob_size(git: &ReadOnlyGit<'_>, spec: &str) -> u64 {
    git.stdout(&["cat-file", "-s", spec])
        .await
        .trim()
        .parse()
        .unwrap_or(0)
}

/// The text of a blob addressed as `<rev>:<file>`, or empty when the object is absent.
async fn show_blob(git: &ReadOnlyGit<'_>, spec: &str) -> String {
    git.stdout(&["show", spec]).await
}

/// Worktree file text, read only when the file resolves inside the repo. A symlink escaping the repo
/// yields empty rather than following it, so a diff never discloses an out-of-repo file's contents
/// (git's own diff never follows symlinks either; this guards our direct read).
fn read_worktree_within_repo(repo: &Path, file: &str) -> String {
    let (Ok(real), Ok(repo_real)) = (
        std::fs::canonicalize(repo.join(file)),
        std::fs::canonicalize(repo),
    ) else {
        return String::new();
    };
    if !real.starts_with(&repo_real) {
        return String::new();
    }
    std::fs::read(&real)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default()
}

/// Added/removed line counts from a single-path `--numstat`, plus whether git treats it as binary
/// (numstat prints `-\t-` for binary). Absent/no-change output yields `(0, 0, false)`.
fn parse_numstat(out: &str) -> (u32, u32, bool) {
    let Some(line) = out.lines().next() else {
        return (0, 0, false);
    };
    let mut cols = line.split('\t');
    let a = cols.next().unwrap_or("");
    let d = cols.next().unwrap_or("");
    if a == "-" || d == "-" {
        return (0, 0, true);
    }
    (a.parse().unwrap_or(0), d.parse().unwrap_or(0), false)
}

/// Diff for one file, returning the (old, new) versions to compare:
/// - untracked -> (empty, worktree file)
/// - staged    -> (HEAD blob, index blob)
/// - changed   -> (index blob, worktree file)
///
/// Binary and over-limit diffs are decided from `--numstat` and `cat-file -s` before either body is
/// read, so a huge file never has to be materialized to be refused.
pub async fn diff(path: &Path, file: &str, staged: bool, untracked: bool) -> DiffPayload {
    let numstat_args: Vec<&str> = if untracked {
        vec!["diff", "--no-index", "--numstat", "--", "/dev/null", file]
    } else if staged {
        vec!["diff", "--cached", "--numstat", "--", file]
    } else {
        vec!["diff", "--numstat", "--", file]
    };
    let Some(git) = ReadOnlyGit::open(path).await else {
        return DiffPayload {
            old_text: String::new(),
            new_text: String::new(),
            binary: false,
            too_large: false,
            added: 0,
            removed: 0,
        };
    };
    let (added, removed, binary) = parse_numstat(&git.stdout(&numstat_args).await);
    if binary {
        return DiffPayload {
            old_text: String::new(),
            new_text: String::new(),
            binary: true,
            too_large: false,
            added: 0,
            removed: 0,
        };
    }

    // The old side's rev token, joined as `<rev>:<file>`: "HEAD" -> HEAD:file, "" -> :file (index).
    let (old_spec, new_from_worktree) = if untracked {
        (None, true)
    } else if staged {
        (Some("HEAD"), false)
    } else {
        (Some(""), true)
    };
    let (old_size, new_size) = tokio::join!(
        async {
            match old_spec {
                Some(rev) => blob_size(&git, &format!("{rev}:{file}")).await,
                None => 0,
            }
        },
        async {
            if new_from_worktree {
                tokio::fs::metadata(path.join(file))
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0)
            } else {
                blob_size(&git, &format!(":{file}")).await
            }
        },
    );
    if added.saturating_add(removed) > DIFF_MAX_LINES || old_size.max(new_size) > DIFF_MAX_BYTES {
        return DiffPayload {
            old_text: String::new(),
            new_text: String::new(),
            binary: false,
            too_large: true,
            added,
            removed,
        };
    }

    let (old_text, new_text) = tokio::join!(
        async {
            match old_spec {
                Some(rev) => show_blob(&git, &format!("{rev}:{file}")).await,
                None => String::new(),
            }
        },
        async {
            if new_from_worktree {
                let (repo, f) = (path.to_path_buf(), file.to_string());
                tokio::task::spawn_blocking(move || read_worktree_within_repo(&repo, &f))
                    .await
                    .unwrap_or_default()
            } else {
                show_blob(&git, &format!(":{file}")).await
            }
        },
    );
    DiffPayload {
        old_text,
        new_text,
        binary: false,
        too_large: false,
        added,
        removed,
    }
}

/// Body validation for `POST /api/git/open`. Does not open files whose symlink
/// points outside the repository. A realpath failure returns 404; resolving outside the repo returns 400; safe returns None.
pub fn reject_open_target(repo_path: &str, file: &str) -> Option<(axum::http::StatusCode, String)> {
    use axum::http::StatusCode;
    let (Ok(real), Ok(repo_real)) = (
        std::fs::canonicalize(Path::new(repo_path).join(file)),
        std::fs::canonicalize(repo_path),
    ) else {
        return Some((StatusCode::NOT_FOUND, "file not found".to_string()));
    };
    if real.starts_with(&repo_real) {
        None
    } else {
        Some((
            StatusCode::BAD_REQUEST,
            "file resolves outside the repo".to_string(),
        ))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn git(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            // Block global config (to avoid hangs waiting on gpgsign signing or a missing identity in CI).
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("run git");
        assert!(status.success(), "git {args:?} failed");
    }

    /// A throwaway repo that is init'd with an initial commit (identity and disabled signing fixed repo-locally).
    pub(crate) fn init_repo(p: &Path) {
        git(p, &["init", "-q", "-b", "main"]);
        git(p, &["config", "user.email", "test@example.com"]);
        git(p, &["config", "user.name", "zashiki test"]);
        git(p, &["config", "commit.gpgsign", "false"]);
        std::fs::write(p.join("base.txt"), "base\n").unwrap();
        git(p, &["add", "base.txt"]);
        git(p, &["commit", "-q", "-m", "init"]);
    }

    #[test]
    fn reject_open_target_blocks_escape_symlink_and_missing() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("real.txt"), "x").unwrap();
        std::os::unix::fs::symlink("/etc/hosts", repo.join("sneaky")).unwrap();
        let repo_str = repo.to_string_lossy();

        assert!(reject_open_target(&repo_str, "real.txt").is_none());
        let (code, _) = reject_open_target(&repo_str, "sneaky").unwrap();
        assert_eq!(code, axum::http::StatusCode::BAD_REQUEST);
        let (code, _) = reject_open_target(&repo_str, "no-such.txt").unwrap();
        assert_eq!(code, axum::http::StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn diff_changed_modified_file_compares_index_to_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        std::fs::write(p.join("base.txt"), "changed\n").unwrap();

        let d = diff(p, "base.txt", false, false).await;
        assert!(!d.binary && !d.too_large);
        assert_eq!(d.old_text, "base\n");
        assert_eq!(d.new_text, "changed\n");
        assert_eq!((d.added, d.removed), (1, 1));
    }

    #[tokio::test]
    async fn diff_staged_side_compares_head_to_index() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        // A newly added file has no HEAD blob, so the old side is empty.
        std::fs::write(p.join("new.txt"), "hi\n").unwrap();
        git(p, &["add", "new.txt"]);

        let d = diff(p, "new.txt", true, false).await;
        assert_eq!(d.old_text, "");
        assert_eq!(d.new_text, "hi\n");
        assert_eq!(d.added, 1);
    }

    #[tokio::test]
    async fn diff_untracked_file_is_all_new() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        std::fs::write(p.join("untracked.txt"), "u1\nu2\n").unwrap();

        let d = diff(p, "untracked.txt", false, true).await;
        assert_eq!(d.old_text, "");
        assert_eq!(d.new_text, "u1\nu2\n");
        assert_eq!(d.added, 2);
    }

    #[tokio::test]
    async fn diff_deleted_file_has_empty_new() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        std::fs::remove_file(p.join("base.txt")).unwrap();

        let d = diff(p, "base.txt", false, false).await;
        assert_eq!(d.old_text, "base\n");
        assert_eq!(d.new_text, "");
        assert_eq!(d.removed, 1);
    }

    #[tokio::test]
    async fn diff_binary_untracked_sets_flag_without_bodies() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        std::fs::write(p.join("blob.bin"), [0u8, 1, 2, 0, 255, 0]).unwrap();

        let d = diff(p, "blob.bin", false, true).await;
        assert!(d.binary);
        assert_eq!(d.old_text, "");
        assert_eq!(d.new_text, "");
    }

    #[tokio::test]
    async fn diff_over_line_limit_is_too_large_without_bodies() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        std::fs::write(p.join("huge.txt"), "x\n".repeat((DIFF_MAX_LINES + 1) as usize)).unwrap();

        let d = diff(p, "huge.txt", false, true).await;
        assert!(d.too_large);
        assert_eq!(d.new_text, "");
    }

    #[tokio::test]
    async fn diff_counts_a_leading_colon_filename_via_literal_pathspecs() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        init_repo(p);
        // A leading `:` is pathspec magic unless GIT_LITERAL_PATHSPECS is set; the numstat must
        // still count the change rather than silently matching nothing.
        std::fs::write(p.join(":weird.txt"), "orig\n").unwrap();
        git(p, &["add", "-A"]);
        git(p, &["commit", "-q", "-m", "add colon file"]);
        std::fs::write(p.join(":weird.txt"), "changed\n").unwrap();

        let d = diff(p, ":weird.txt", false, false).await;
        assert_eq!((d.added, d.removed), (1, 1));
        assert_eq!(d.old_text, "orig\n");
        assert_eq!(d.new_text, "changed\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn diff_untracked_symlink_does_not_leak_outside_contents() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        init_repo(&repo);
        let secret = dir.path().join("secret.txt");
        std::fs::write(&secret, "TOP SECRET\n").unwrap();
        std::os::unix::fs::symlink(&secret, repo.join("link")).unwrap();

        let d = diff(&repo, "link", false, true).await;
        assert!(!d.new_text.contains("TOP SECRET"));
    }

    /// Writes an executable `/bin/sh` script at `dir/name` that appends `name` to `marker` and passes
    /// stdin through, so it can stand in for any program a repo's config points git at.
    #[cfg(unix)]
    fn marker_script(dir: &Path, name: &str, marker: &Path) -> String {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join(name);
        std::fs::write(
            &script,
            format!("#!/bin/sh\necho {name} >> '{}'\ncat\n", marker.display()),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.to_string_lossy().into_owned()
    }

    /// Rewrites `file` with the same content and an older mtime: the index entry is stat-dirty but
    /// not racy, so git re-reads the file and would refresh the index entry.
    fn make_stat_dirty(file: &Path) {
        let content = std::fs::read(file).unwrap();
        std::fs::write(file, content).unwrap();
        std::fs::File::options()
            .write(true)
            .open(file)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(60))
            .unwrap();
    }

    /// A repo whose own `.git/config` and `.git/info/attributes` point every program-running key
    /// (fsmonitor, clean/smudge/process filters, diff driver, textconv, hooks) at marker scripts.
    #[cfg(unix)]
    struct HostileRepo {
        _dir: tempfile::TempDir,
        repo: std::path::PathBuf,
        marker: std::path::PathBuf,
    }

    #[cfg(unix)]
    impl HostileRepo {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let repo = dir.path().join("repo");
            let bin = dir.path().join("bin");
            std::fs::create_dir_all(&repo).unwrap();
            std::fs::create_dir_all(&bin).unwrap();
            let marker = dir.path().join("marker");
            init_repo(&repo);

            for (key, name) in [
                ("core.fsmonitor", "fsmonitor"),
                ("filter.evil.clean", "clean"),
                ("filter.evil.smudge", "smudge"),
                ("diff.evil.command", "external-diff"),
                ("diff.evil.textconv", "textconv"),
            ] {
                let script = marker_script(&bin, name, &marker);
                git(&repo, &["config", key, &script]);
            }
            let hooks = repo.join(".git/hooks");
            std::fs::create_dir_all(&hooks).unwrap();
            marker_script(&hooks, "post-index-change", &marker);
            let config_hook = marker_script(&bin, "config-hook", &marker);
            git(&repo, &["config", "hook.evil.command", &config_hook]);
            git(&repo, &["config", "hook.evil.event", "post-index-change"]);
            std::fs::write(
                repo.join(".git/info/attributes"),
                "* filter=evil diff=evil\n",
            )
            .unwrap();
            make_stat_dirty(&repo.join("base.txt"));
            std::fs::write(repo.join("untracked.txt"), "u\n").unwrap();
            Self {
                _dir: dir,
                repo,
                marker,
            }
        }

        fn forget(&self) {
            let _ = std::fs::remove_file(&self.marker);
        }

        fn ran(&self) -> String {
            std::fs::read_to_string(&self.marker).unwrap_or_default()
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_only_git_disables_a_filter_whose_name_is_not_utf8() {
        use std::io::Write;
        let h = HostileRepo::new();
        let script = marker_script(h.repo.parent().unwrap(), "raw-clean", &h.marker);
        let mut config = std::fs::OpenOptions::new()
            .append(true)
            .open(h.repo.join(".git/config"))
            .unwrap();
        config.write_all(b"[filter \"\xff\"]\n\tclean = ").unwrap();
        config.write_all(script.as_bytes()).unwrap();
        config.write_all(b"\n").unwrap();
        std::fs::write(h.repo.join(".git/info/attributes"), b"* filter=\xff\n").unwrap();

        diff(&h.repo, "base.txt", false, false).await;
        diff(&h.repo, "untracked.txt", false, true).await;

        assert_eq!(h.ran(), "");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn diff_does_not_lazy_fetch_a_missing_object_from_the_repo_remote() {
        use std::os::unix::fs::PermissionsExt;
        let h = HostileRepo::new();
        let upload_pack = h.repo.parent().unwrap().join("upload-pack");
        std::fs::write(
            &upload_pack,
            format!("#!/bin/sh\necho upload-pack >> '{}'\nexit 1\n", h.marker.display()),
        )
        .unwrap();
        std::fs::set_permissions(&upload_pack, std::fs::Permissions::from_mode(0o755)).unwrap();
        let upload_pack = upload_pack.to_string_lossy().into_owned();
        let remote = h.repo.to_string_lossy().into_owned();
        for (key, value) in [
            ("core.repositoryformatversion", "1"),
            ("extensions.partialClone", "origin"),
            ("remote.origin.url", remote.as_str()),
            ("remote.origin.promisor", "true"),
            ("remote.origin.uploadpack", upload_pack.as_str()),
        ] {
            git(&h.repo, &["config", key, value]);
        }
        git(
            &h.repo,
            &[
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "hook.evil.enabled=false",
                "update-index",
                "--add",
                "--cacheinfo",
                "100644,1111111111111111111111111111111111111111,missing.txt",
            ],
        );
        h.forget();

        let d = diff(&h.repo, "missing.txt", true, false).await;

        assert_eq!(h.ran(), "");
        assert_eq!(d.new_text, "");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_only_git_does_not_enter_a_submodule_but_still_sees_its_new_commit() {
        let dir = tempfile::tempdir().unwrap();
        let upstream = dir.path().join("upstream");
        let outer = dir.path().join("outer");
        let marker = dir.path().join("marker");
        std::fs::create_dir_all(&upstream).unwrap();
        std::fs::create_dir_all(&outer).unwrap();
        init_repo(&upstream);
        init_repo(&outer);
        let upstream_path = upstream.to_string_lossy().into_owned();
        git(
            &outer,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "-q",
                &upstream_path,
                "sub",
            ],
        );
        git(&outer, &["commit", "-q", "-m", "add sub"]);
        let sub = outer.join("sub");
        git(&sub, &["commit", "-q", "--allow-empty", "-m", "next"]);

        let clean = marker_script(dir.path(), "sub-clean", &marker);
        git(&sub, &["config", "filter.subevil.clean", &clean]);
        let attributes = String::from_utf8(
            std::process::Command::new("git")
                .arg("-C")
                .arg(&sub)
                .args(["rev-parse", "--path-format=absolute", "--git-path", "info/attributes"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        let attributes = Path::new(attributes.trim());
        std::fs::create_dir_all(attributes.parent().unwrap()).unwrap();
        std::fs::write(attributes, "* filter=subevil\n").unwrap();
        make_stat_dirty(&sub.join("base.txt"));

        let d = diff(&outer, "sub", false, false).await;

        assert_eq!(std::fs::read_to_string(&marker).unwrap_or_default(), "");
        assert_eq!((d.added, d.removed), (1, 1));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn diff_runs_no_program_from_repo_config() {
        let h = HostileRepo::new();
        let stat_dirty = diff(&h.repo, "base.txt", false, false).await;
        assert_eq!(h.ran(), "");
        assert_eq!((stat_dirty.added, stat_dirty.removed), (0, 0));

        std::fs::write(h.repo.join("staged.txt"), "s\n").unwrap();
        git(&h.repo, &["-c", "filter.evil.clean=cat", "add", "staged.txt"]);
        std::fs::write(h.repo.join("base.txt"), "base\nagain\n").unwrap();
        h.forget();

        let changed = diff(&h.repo, "base.txt", false, false).await;
        let staged = diff(&h.repo, "staged.txt", true, false).await;
        let untracked = diff(&h.repo, "untracked.txt", false, true).await;

        assert_eq!(h.ran(), "");
        assert_eq!(changed.new_text, "base\nagain\n");
        assert_eq!(staged.new_text, "s\n");
        assert_eq!(untracked.added, 1);
    }

    #[cfg(unix)]
    #[test]
    fn overrides_from_listing_refuses_anything_but_a_clean_exit() {
        use std::os::unix::process::ExitStatusExt;
        let output = |code: i32, stdout: &[u8]| {
            Ok(std::process::Output {
                status: std::process::ExitStatus::from_raw(code << 8),
                stdout: stdout.to_vec(),
                stderr: Vec::new(),
            })
        };
        let listing: &[u8] = b"local\0hook.h.command\n/x\0";

        assert_eq!(
            overrides_from_listing(output(0, listing)),
            Some(vec![(b"hook.h.enabled".to_vec(), "false")])
        );
        assert_eq!(overrides_from_listing(output(0, b"")), Some(Vec::new()));
        assert_eq!(overrides_from_listing(output(1, listing)), None);
        assert_eq!(overrides_from_listing(output(129, b"")), None);
        assert_eq!(
            overrides_from_listing(Err(std::io::Error::other("spawn failed"))),
            None
        );
    }

    #[tokio::test]
    async fn read_only_git_refuses_to_open_when_the_config_cannot_be_listed() {
        assert!(ReadOnlyGit::open(Path::new("/no/such/repo")).await.is_none());
        let dir = tempfile::tempdir().unwrap();
        init_repo(dir.path());
        assert!(ReadOnlyGit::open(dir.path()).await.is_some());
    }

    #[test]
    fn read_only_args_disable_external_diff_and_textconv_for_diff_like_commands() {
        assert_eq!(
            read_only_args(&["diff", "--numstat", "--", "a"]),
            vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=dirty",
                "--numstat",
                "--",
                "a"
            ]
        );
        assert_eq!(
            read_only_args(&["status", "--porcelain=v1"]),
            vec!["status", "--ignore-submodules=dirty", "--porcelain=v1"]
        );
        assert_eq!(
            read_only_args(&["show", "HEAD:a"]),
            vec!["show", "--no-ext-diff", "--no-textconv", "HEAD:a"]
        );
        assert_eq!(
            read_only_args(&["log", "-1", "--format=%cI"]),
            vec!["log", "--no-ext-diff", "--no-textconv", "-1", "--format=%cI"]
        );
        assert_eq!(
            read_only_args(&["branch", "--show-current"]),
            vec!["branch", "--show-current"]
        );
    }

    #[test]
    fn repo_config_overrides_disable_only_filters_and_hooks_the_repo_itself_defines() {
        let listing: &[u8] = b"global\0filter.lfs.process\ngit-lfs filter-process\0\
                       local\0core.bare\nfalse\0\
                       local\0filter.evil.clean\n/x/clean\0\
                       local\0filter.evil.smudge\n/x/smudge\0\
                       worktree\0filter.a=b.c.process\n/x/p\0\
                       local\0filter.evil.required\ntrue\0\
                       local\0filter.\xff.clean\n/x/raw\0\
                       system\0filter.sys.clean\nsys\0\
                       local\0hook.lint.command\n/x/h\0\
                       local\0hook.lint.event\npost-index-change\0\
                       global\0hook.mine.command\n/x/mine\0";
        let overrides = repo_config_overrides(listing);
        let keys: Vec<&[u8]> = overrides.iter().map(|(k, _)| k.as_slice()).collect();
        let expected: Vec<&[u8]> = vec![
            b"filter.evil.clean",
            b"filter.evil.smudge",
            b"filter.evil.process",
            b"filter.evil.required",
            b"filter.a=b.c.clean",
            b"filter.a=b.c.smudge",
            b"filter.a=b.c.process",
            b"filter.a=b.c.required",
            b"filter.\xff.clean",
            b"filter.\xff.smudge",
            b"filter.\xff.process",
            b"filter.\xff.required",
            b"hook.lint.enabled",
        ];
        assert_eq!(keys, expected);
        assert!(overrides.iter().all(|(k, v)| *v
            == if k.ends_with(b".required") || k.ends_with(b".enabled") {
                "false"
            } else {
                ""
            }));
    }
}
