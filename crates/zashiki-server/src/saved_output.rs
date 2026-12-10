//! A terminal's output kept on disk, so its scrollback survives a restart until the terminal is closed.
//!
//! Each terminal has `<id>.out`, appended to as output arrives. When a terminal starts again, what was
//! saved moves to `<id>.prev` and the new run starts a fresh `<id>.out`; once the part of the old output
//! worth keeping is known, it is written in front of the new output and `<id>.prev` goes. If zashiki
//! stops in between, the next start reads both, so nothing saved is lost (at worst it repeats).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

/// Where a terminal's output is kept.
#[derive(Debug, Clone)]
pub struct SavedOutput {
    out: PathBuf,
    prev: PathBuf,
}

impl SavedOutput {
    /// The files for terminal `id` in `dir`. None for an id that is not a plain UUID: only those are
    /// stable across restarts, and the id becomes part of a path.
    pub fn new(dir: &Path, id: &str) -> Option<Self> {
        zashiki_core::save_file::is_uuid_sid(id).then(|| Self {
            out: dir.join(format!("{id}.out")),
            prev: dir.join(format!("{id}.prev")),
        })
    }

    /// Everything saved by earlier runs, moved aside so this run can start its own file. Kept in
    /// `<id>.prev` until [`Writer::keep_in_front`] has placed what is kept in front of the new output.
    pub fn take(&self) -> io::Result<Vec<u8>> {
        let mut saved = read_or_empty(&self.prev)?;
        let current = read_or_empty(&self.out)?;
        if !current.is_empty() {
            saved.extend_from_slice(&current);
            write_replacing(&self.prev, &saved)?;
        }
        File::create(&self.out)?;
        Ok(saved)
    }

    /// Removes the terminal's files, for a terminal closed for good.
    pub fn delete(&self) {
        for path in [&self.out, &self.prev, &self.out.with_extension("tmp"), &self.prev.with_extension("tmp")] {
            if let Err(e) = fs::remove_file(path) {
                if e.kind() != io::ErrorKind::NotFound {
                    tracing::warn!("zashiki-server: 端末の出力の保存ファイルを消せませんでした: {e}");
                }
            }
        }
    }
}

fn read_or_empty(path: &Path) -> io::Result<Vec<u8>> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

fn write_replacing(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

enum Job {
    Append(Arc<[u8]>),
    KeepInFront(Vec<u8>),
}

/// Appends a terminal's output to its file on a thread of its own, so the PTY reader never waits on
/// the disk. A write that fails is logged and dropped: the terminal works the same without its file.
pub struct Writer {
    jobs: Sender<Job>,
}

impl Writer {
    /// Starts writing to `saved`'s `<id>.out`, which [`SavedOutput::take`] has just emptied.
    pub fn start(saved: SavedOutput) -> (Self, JoinHandle<()>) {
        let (jobs, rx) = channel();
        let handle = thread::spawn(move || run(saved, rx));
        (Self { jobs }, handle)
    }

    pub fn append(&self, bytes: Arc<[u8]>) {
        let _ = self.jobs.send(Job::Append(bytes));
    }

    /// Puts `kept` (the part of the earlier output that stays) in front of what this run has written,
    /// and drops the earlier runs' file.
    pub fn keep_in_front(&self, kept: Vec<u8>) {
        let _ = self.jobs.send(Job::KeepInFront(kept));
    }
}

fn run(saved: SavedOutput, jobs: Receiver<Job>) {
    let mut file = OpenOptions::new().append(true).create(true).open(&saved.out);
    // Logged once per run of failures: a full disk would otherwise log every chunk of output.
    let mut failing = false;
    for job in jobs {
        let result = match job {
            Job::Append(bytes) => file
                .as_mut()
                .map_err(|e| io::Error::new(e.kind(), e.to_string()))
                .and_then(|f| f.write_all(&bytes)),
            Job::KeepInFront(kept) => {
                let joined = keep_in_front(&saved, &kept);
                // Whatever happened, the old handle may now point at a replaced file.
                file = OpenOptions::new().append(true).create(true).open(&saved.out);
                joined
            }
        };
        match result {
            Err(e) if !failing => {
                failing = true;
                tracing::warn!("zashiki-server: 端末の出力を保存できませんでした: {e}");
            }
            Err(_) => {}
            Ok(()) => failing = false,
        }
    }
}

fn keep_in_front(saved: &SavedOutput, kept: &[u8]) -> io::Result<()> {
    let mut joined = kept.to_vec();
    joined.extend_from_slice(&read_or_empty(&saved.out)?);
    write_replacing(&saved.out, &joined)?;
    let _ = fs::remove_file(&saved.prev);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0e455e66-55ea-4d4a-aa44-59940f422495";

    fn finish(writer: Writer, handle: JoinHandle<()>) {
        drop(writer);
        handle.join().unwrap();
    }

    #[test]
    fn only_uuid_ids_get_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(SavedOutput::new(dir.path(), ID).is_some());
        assert!(SavedOutput::new(dir.path(), "shell:0:main").is_none());
        assert!(SavedOutput::new(dir.path(), "../escape").is_none());
    }

    #[test]
    fn output_is_appended_and_taken_by_the_next_run() {
        let dir = tempfile::tempdir().unwrap();
        let saved = SavedOutput::new(dir.path(), ID).unwrap();
        assert_eq!(saved.take().unwrap(), b"");
        let (w, h) = Writer::start(saved.clone());
        w.append(Arc::from(&b"first "[..]));
        w.append(Arc::from(&b"run"[..]));
        finish(w, h);
        assert_eq!(saved.take().unwrap(), b"first run");
        assert_eq!(fs::read(&saved.out).unwrap(), b"");
    }

    #[test]
    fn kept_output_goes_in_front_of_the_new_run() {
        let dir = tempfile::tempdir().unwrap();
        let saved = SavedOutput::new(dir.path(), ID).unwrap();
        fs::write(&saved.out, b"old output").unwrap();
        saved.take().unwrap();
        let (w, h) = Writer::start(saved.clone());
        w.append(Arc::from(&b" new"[..]));
        w.keep_in_front(b"old".to_vec());
        w.append(Arc::from(&b" more"[..]));
        finish(w, h);
        assert_eq!(fs::read(&saved.out).unwrap(), b"old new more");
        assert!(!saved.prev.exists());
        assert_eq!(saved.take().unwrap(), b"old new more");
    }

    #[test]
    fn a_run_that_stopped_before_keeping_loses_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let saved = SavedOutput::new(dir.path(), ID).unwrap();
        fs::write(&saved.out, b"old").unwrap();
        saved.take().unwrap();
        let (w, h) = Writer::start(saved.clone());
        w.append(Arc::from(&b" new"[..]));
        finish(w, h);
        assert_eq!(saved.take().unwrap(), b"old new");
    }

    #[test]
    fn delete_removes_both_files() {
        let dir = tempfile::tempdir().unwrap();
        let saved = SavedOutput::new(dir.path(), ID).unwrap();
        fs::write(&saved.out, b"a").unwrap();
        fs::write(&saved.prev, b"b").unwrap();
        saved.delete();
        assert!(!saved.out.exists() && !saved.prev.exists());
        saved.delete();
    }
}
