//! The photo shelf: the newest images in a watched folder (default `~/Downloads`), offered for pasting
//! into a Cockpit Terminal. HEIC/HEIF is converted to JPEG with macOS's `sips` into a zashiki
//! temporary folder, since Claude Code only attaches JPEG/PNG/GIF/WebP. Canonical spec: the tests below.

use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::control_hub::ControlHub;

pub const DEFAULT_PHOTO_FOLDER: &str = "~/Downloads";
pub const PHOTO_SHELF_SIZE: usize = 10;
pub const PHOTOS_POLL: Duration = Duration::from_secs(1);
/// Converted photos and thumbnails older than this are removed.
const KEEP_CONVERTED_FOR: Duration = Duration::from_secs(24 * 60 * 60);
const PRUNE_EVERY: Duration = Duration::from_secs(60 * 60);
const THUMBNAIL_PX: &str = "160";
#[cfg(target_os = "macos")]
const SIPS_TIMEOUT: Duration = Duration::from_secs(20);

const PHOTO_EXTENSIONS: [&str; 7] = ["heic", "heif", "jpg", "jpeg", "png", "gif", "webp"];

/// One image in the watched folder (an element of photos.sync).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoEntry {
    pub name: String,
    /// When the file arrived on this Mac: its ctime, since AirDrop keeps the capture time as mtime.
    pub arrived_ms: u64,
    /// Whether the name first appeared in the folder after zashiki began watching it. Opening an old
    /// photo in Preview also bumps its ctime, so the time alone does not tell a new arrival.
    #[serde(default)]
    pub arrived: bool,
}

/// The folder as configured (`~` expanded against `home`). Relative values resolve against `home`.
pub fn resolve_folder(folder: &str, home: &Path) -> PathBuf {
    if folder == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = folder.strip_prefix("~/") {
        return home.join(rest);
    }
    home.join(folder)
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

fn extension_of(name: &str) -> Option<String> {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
}

/// A control character in a pasted path could end the bracketed paste and submit what follows.
fn has_control_char(name: &str) -> bool {
    name.chars().any(|c| c < ' ' || c == '\u{7f}')
}

pub fn is_photo_name(name: &str) -> bool {
    !name.starts_with('.')
        && !has_control_char(name)
        && extension_of(name).is_some_and(|ext| PHOTO_EXTENSIONS.contains(&ext.as_str()))
}

fn needs_conversion(name: &str) -> bool {
    matches!(extension_of(name).as_deref(), Some("heic" | "heif"))
}

/// A bare file name: not empty, no `/`, and not `.` or `..`.
pub fn is_plain_name(name: &str) -> bool {
    !name.is_empty() && !name.contains('/') && !name.contains('\0') && name != "." && name != ".."
}

fn arrived_ms(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    let secs = u64::try_from(meta.ctime()).unwrap_or(0);
    let nanos = u64::try_from(meta.ctime_nsec()).unwrap_or(0);
    secs * 1000 + nanos / 1_000_000
}

/// Newest arrival first; ties by name.
fn sort_newest_first(photos: &mut [PhotoEntry]) {
    photos.sort_by(|a, b| b.arrived_ms.cmp(&a.arrived_ms).then_with(|| a.name.cmp(&b.name)));
}

/// Every image directly in `dir`, newest arrival first (ties by name), or None when the folder cannot
/// be read.
fn scan_photos(dir: &Path) -> Option<Vec<PhotoEntry>> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut photos: Vec<PhotoEntry> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if !is_photo_name(&name) {
                return None;
            }
            let meta = std::fs::metadata(entry.path()).ok()?;
            meta.is_file().then(|| PhotoEntry {
                arrived_ms: arrived_ms(&meta),
                name,
                arrived: false,
            })
        })
        .collect();
    sort_newest_first(&mut photos);
    Some(photos)
}

/// The images that arrived last directly in `dir`, newest first (ties by name). A missing or
/// unreadable folder lists nothing.
pub fn list_photos(dir: &Path) -> Vec<PhotoEntry> {
    let mut photos = scan_photos(dir).unwrap_or_default();
    photos.truncate(PHOTO_SHELF_SIZE);
    photos
}

/// Remembers which image names a folder already held, so only a name that appears later counts as
/// an arrival. Watching another folder starts over, taking everything in it as already there.
#[derive(Default)]
pub struct ArrivalTracker {
    folder: Option<String>,
    seen: HashSet<String>,
    arrivals: HashSet<String>,
}

impl ArrivalTracker {
    /// The shelf's listing for one scan of `folder`: the newest images, each flagged when its name
    /// appeared after the first scan. A name that leaves the folder is forgotten, so one that comes
    /// back counts as arriving again.
    pub fn listing(&mut self, folder: &str, scan: Vec<PhotoEntry>) -> Vec<PhotoEntry> {
        let names: HashSet<String> = scan.iter().map(|p| p.name.clone()).collect();
        if self.folder.as_deref() == Some(folder) {
            self.arrivals.extend(names.difference(&self.seen).cloned());
            self.arrivals.retain(|n| names.contains(n));
        } else {
            self.folder = Some(folder.to_string());
            self.arrivals.clear();
        }
        self.seen = names;
        scan.into_iter()
            .take(PHOTO_SHELF_SIZE)
            .map(|p| PhotoEntry {
                arrived: self.arrivals.contains(&p.name),
                ..p
            })
            .collect()
    }
}

/// The path of `name` when it is a plain name currently in `dir`'s listing; anything else is refused.
pub fn listed_photo(dir: &Path, name: &str) -> Option<(PathBuf, PhotoEntry)> {
    if !is_plain_name(name) {
        return None;
    }
    let entry = list_photos(dir).into_iter().find(|p| p.name == name)?;
    Some((dir.join(name), entry))
}

/// A file name in the temporary folder that changes whenever the source path or its arrival time
/// does (ctime also moves when the content is rewritten).
fn cache_name(prefix: &str, source: &Path, arrived_ms: u64) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hasher);
    arrived_ms.hash(&mut hasher);
    format!("{prefix}-{:016x}.jpg", hasher.finish())
}

pub fn temp_folder() -> PathBuf {
    std::env::temp_dir().join("zashiki-photos")
}

fn ensure_temp_folder(temp: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(temp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(temp, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Whether the temporary folder is due for a prune: never pruned yet, or `every` has passed.
fn prune_due(last: Option<std::time::Instant>, now: std::time::Instant, every: Duration) -> bool {
    last.is_none_or(|last| now.duration_since(last) >= every)
}

/// Removes converted photos and thumbnails older than `keep` (by mtime).
pub fn prune_temp_folder(temp: &Path, keep: Duration, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(temp) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > keep);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(target_os = "macos")]
async fn run_sips(args: &[&std::ffi::OsStr]) -> bool {
    let run = tokio::process::Command::new("/usr/bin/sips")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .status();
    matches!(tokio::time::timeout(SIPS_TIMEOUT, run).await, Ok(Ok(status)) if status.success())
}

#[cfg(not(target_os = "macos"))]
async fn run_sips(_args: &[&std::ffi::OsStr]) -> bool {
    false
}

/// Marks a cached file as just used, so the age-based prune keeps it while it is being pasted.
fn touch_cached(path: &Path) -> bool {
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)
        .and_then(|f| f.set_modified(SystemTime::now()))
        .is_ok()
}

/// Converts `source` to a JPEG at `out` (optionally scaled to fit `max_px`), unless `out` already
/// exists. Writes to a sibling first and renames, so a concurrent reader never sees a half-written file.
async fn convert_to_jpeg(source: &Path, out: &Path, max_px: Option<&str>) -> bool {
    if out.is_file() && touch_cached(out) {
        return true;
    }
    let partial = out.with_extension(format!("{}.jpg", uuid::Uuid::new_v4().simple()));
    let os = std::ffi::OsStr::new;
    let mut args: Vec<&std::ffi::OsStr> = Vec::new();
    if let Some(px) = max_px {
        args.extend([os("-Z"), os(px)]);
    }
    args.extend([
        os("-s"),
        os("format"),
        os("jpeg"),
        source.as_os_str(),
        os("--out"),
        partial.as_os_str(),
    ]);
    let ok = run_sips(&args).await && std::fs::rename(&partial, out).is_ok();
    if !ok {
        let _ = std::fs::remove_file(&partial);
    }
    ok
}

/// A small JPEG of a listed photo (cached in `temp` by path and arrival time).
pub async fn thumbnail(dir: &Path, name: &str, temp: &Path) -> Option<Vec<u8>> {
    let (source, entry) = listed_photo(dir, name)?;
    ensure_temp_folder(temp).ok()?;
    let out = temp.join(cache_name("thumb", &source, entry.arrived_ms));
    if !convert_to_jpeg(&source, &out, Some(THUMBNAIL_PX)).await {
        return None;
    }
    std::fs::read(out).ok()
}

#[derive(Debug, PartialEq, Eq)]
pub enum PrepareError {
    NotListed(String),
    /// A dropped path that is not absolute or holds a control character.
    InvalidPath(String),
    ConversionFailed(String),
}

/// The paths to paste for `names`, in the same order: HEIC/HEIF converted to a JPEG in `temp`, any
/// other format by its original path. Every name must be in `dir`'s current listing.
pub async fn prepare(dir: &Path, names: &[String], temp: &Path) -> Result<Vec<PathBuf>, PrepareError> {
    let mut listed = Vec::with_capacity(names.len());
    for name in names {
        listed.push(listed_photo(dir, name).ok_or_else(|| PrepareError::NotListed(name.clone()))?);
    }
    let mut paths = Vec::with_capacity(listed.len());
    for (source, entry) in listed {
        if !needs_conversion(&entry.name) {
            paths.push(source);
            continue;
        }
        let failed = || PrepareError::ConversionFailed(entry.name.clone());
        ensure_temp_folder(temp).map_err(|_| failed())?;
        let out = temp.join(cache_name("photo", &source, entry.arrived_ms));
        if !convert_to_jpeg(&source, &out, None).await {
            return Err(failed());
        }
        paths.push(out);
    }
    Ok(paths)
}

/// What a drop on a terminal pastes: the paths in drop order, and how many dropped items were left
/// out because they are not regular files (folders, packages such as `.app`, or gone).
#[derive(Debug, PartialEq, Eq)]
pub struct DroppedPaths {
    pub paths: Vec<PathBuf>,
    pub skipped: usize,
}

/// A dropped path checked without reading its content: Err when it is not absolute or holds a control
/// character, None when it is not an existing regular file (after following links).
fn dropped_file(path: &str) -> Result<Option<(PathBuf, u64)>, PrepareError> {
    let source = Path::new(path);
    if !source.is_absolute() || has_control_char(path) {
        return Err(PrepareError::InvalidPath(path.to_string()));
    }
    Ok(std::fs::metadata(source)
        .ok()
        .filter(std::fs::Metadata::is_file)
        .map(|meta| (source.to_path_buf(), arrived_ms(&meta))))
}

/// The paths to paste for items dropped on a terminal, in the same order: HEIC/HEIF converted to a
/// JPEG in `temp`, any other file by its original path, and anything that is not a regular file left
/// out and counted. Every path must be absolute and free of control characters.
pub async fn prepare_dropped(paths: &[String], temp: &Path) -> Result<DroppedPaths, PrepareError> {
    let mut dropped = Vec::with_capacity(paths.len());
    for path in paths {
        dropped.push(dropped_file(path)?);
    }
    let skipped = dropped.iter().filter(|d| d.is_none()).count();
    let mut out = Vec::with_capacity(dropped.len());
    for (source, arrived) in dropped.into_iter().flatten() {
        let name = source.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if !needs_conversion(name) {
            out.push(source);
            continue;
        }
        let failed = || PrepareError::ConversionFailed(source.to_string_lossy().into_owned());
        ensure_temp_folder(temp).map_err(|_| failed())?;
        let jpeg = temp.join(cache_name("dropped", &source, arrived));
        if !convert_to_jpeg(&source, &jpeg, None).await {
            return Err(failed());
        }
        out.push(jpeg);
    }
    Ok(DroppedPaths { paths: out, skipped })
}

/// Spawns a resident task that re-lists the configured folder each tick and broadcasts photos.sync
/// when the folder or its listing changed.
pub fn spawn_photos_watch(hub: Arc<ControlHub>, poll: Duration) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_prune = None;
        let mut interval = tokio::time::interval(poll);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut arrivals = ArrivalTracker::default();
        loop {
            interval.tick().await;
            let now = std::time::Instant::now();
            if prune_due(last_prune, now, PRUNE_EVERY) {
                last_prune = Some(now);
                let _ = tokio::task::spawn_blocking(|| {
                    prune_temp_folder(&temp_folder(), KEEP_CONVERTED_FOR, SystemTime::now())
                })
                .await;
            }
            let folder = hub.photo_folder();
            let dir = resolve_folder(&folder, &home_dir());
            let Ok(scan) = tokio::task::spawn_blocking(move || scan_photos(&dir)).await else {
                continue;
            };
            let photos = match scan {
                Some(scan) => arrivals.listing(&folder, scan),
                None => Vec::new(),
            };
            hub.publish_photos_if_changed(folder, photos);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use filetime::{set_file_mtime, FileTime};
    use std::time::UNIX_EPOCH;

    /// Writes a file with the given mtime. Its ctime is now, and the pause keeps each file's arrival
    /// distinct, so files arrive in the order they are touched.
    fn touch(dir: &Path, name: &str, mtime_secs: i64) {
        let path = dir.join(name);
        std::fs::write(&path, b"x").unwrap();
        set_file_mtime(&path, FileTime::from_unix_time(mtime_secs, 0)).unwrap();
        std::thread::sleep(Duration::from_millis(5));
    }

    #[test]
    fn resolves_the_folder_against_home() {
        let home = Path::new("/home/me");
        assert_eq!(resolve_folder("~/Downloads", home), home.join("Downloads"));
        assert_eq!(resolve_folder("~", home), home.to_path_buf());
        assert_eq!(resolve_folder("/tmp/x", home), PathBuf::from("/tmp/x"));
        assert_eq!(resolve_folder("Pictures", home), home.join("Pictures"));
    }

    #[test]
    fn takes_only_image_names_case_insensitively() {
        for name in ["a.HEIC", "a.heif", "a.jpg", "a.JPEG", "a.png", "a.gif", "a.webp"] {
            assert!(is_photo_name(name), "{name}");
        }
        for name in [
            "a.pdf",
            "a",
            "heic",
            ".hidden.jpg",
            "a.jpg.download",
            "a\x1b[201~\r.jpg",
            "a\nb.png",
            "a\u{7f}.heic",
        ] {
            assert!(!is_photo_name(name), "{name}");
        }
    }

    #[test]
    fn lists_the_ten_last_arrived_images_newest_first_without_recursing() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..12 {
            touch(dir.path(), &format!("p{i:02}.jpg"), 1_000 + i);
        }
        touch(dir.path(), "newer.pdf", 9_000);
        std::fs::create_dir(dir.path().join("sub.jpg")).unwrap();
        touch(&dir.path().join("sub.jpg"), "deep.jpg", 9_000);

        let names: Vec<String> = list_photos(dir.path()).into_iter().map(|p| p.name).collect();
        let expected: Vec<String> = (2..12).rev().map(|i| format!("p{i:02}.jpg")).collect();
        assert_eq!(names, expected);
    }

    #[test]
    fn orders_by_arrival_not_by_the_capture_time_kept_as_mtime() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "taken_today.jpg", 2_000_000_000);
        touch(dir.path(), "taken_years_ago_airdropped_now.HEIC", 1_000);
        let photos = list_photos(dir.path());
        let names: Vec<&str> = photos.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["taken_years_ago_airdropped_now.HEIC", "taken_today.jpg"]);
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        assert!(now_ms.abs_diff(photos[0].arrived_ms) < 60_000);
    }

    fn arrivals_of(photos: &[PhotoEntry]) -> Vec<&str> {
        photos.iter().filter(|p| p.arrived).map(|p| p.name.as_str()).collect()
    }

    #[test]
    fn flags_only_names_that_appear_after_the_first_scan() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "known.jpg", 1_000);
        let mut tracker = ArrivalTracker::default();
        let first = tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        assert!(arrivals_of(&first).is_empty());

        // Opening a photo in Preview writes xattrs and bumps its ctime, as touching its mtime does.
        touch(dir.path(), "new.HEIC", 1_000);
        set_file_mtime(dir.path().join("known.jpg"), FileTime::from_unix_time(2_000, 0)).unwrap();
        let second = tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        assert_eq!(second[0].name, "known.jpg");
        assert_eq!(arrivals_of(&second), ["new.HEIC"]);

        let third = tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        assert_eq!(arrivals_of(&third), ["new.HEIC"]);
    }

    #[test]
    fn a_name_that_comes_back_arrives_again_and_a_new_folder_starts_over() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "a.jpg", 1);
        let mut tracker = ArrivalTracker::default();
        tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        std::fs::remove_file(dir.path().join("a.jpg")).unwrap();
        tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        touch(dir.path(), "a.jpg", 1);
        let back = tracker.listing("~/in", scan_photos(dir.path()).unwrap());
        assert_eq!(arrivals_of(&back), ["a.jpg"]);

        let other = tracker.listing("~/other", scan_photos(dir.path()).unwrap());
        assert!(arrivals_of(&other).is_empty());
    }

    #[test]
    fn breaks_arrival_ties_by_name() {
        let entry = |name: &str| PhotoEntry { name: name.into(), arrived_ms: 5, arrived: false };
        let mut photos = vec![entry("b.png"), entry("a.png")];
        sort_newest_first(&mut photos);
        let names: Vec<&str> = photos.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["a.png", "b.png"]);
    }

    #[test]
    fn a_missing_folder_lists_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_photos(&dir.path().join("gone")).is_empty());
    }

    #[test]
    fn refuses_names_that_are_not_plain_or_not_listed() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "ok.jpg", 10);
        touch(dir.path(), "notes.txt", 10);
        let outside = tempfile::tempdir().unwrap();
        touch(outside.path(), "secret.jpg", 10);
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();

        assert!(listed_photo(dir.path(), "ok.jpg").is_some());
        for name in ["", ".", "..", "../ok.jpg", "link/secret.jpg", "notes.txt", "missing.jpg", "/etc/passwd"] {
            assert!(listed_photo(dir.path(), name).is_none(), "{name}");
        }
    }

    #[test]
    fn refuses_a_listed_name_once_it_falls_out_of_the_newest_ten() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "old.jpg", 2_000_000_000);
        for i in 0..10 {
            touch(dir.path(), &format!("n{i}.jpg"), 100 + i);
        }
        assert!(listed_photo(dir.path(), "old.jpg").is_none());
    }

    #[test]
    fn the_cache_name_follows_the_path_and_arrival_time() {
        let a = cache_name("thumb", Path::new("/x/a.heic"), 1);
        assert_eq!(a, cache_name("thumb", Path::new("/x/a.heic"), 1));
        assert_ne!(a, cache_name("thumb", Path::new("/x/a.heic"), 2));
        assert_ne!(a, cache_name("thumb", Path::new("/x/b.heic"), 1));
        assert!(a.starts_with("thumb-") && a.ends_with(".jpg") && !a.contains(' '));
    }

    #[tokio::test]
    async fn prepare_keeps_non_heic_paths_and_refuses_unlisted_names() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        touch(dir.path(), "a.png", 2);
        touch(dir.path(), "b c.jpg", 1);
        let paths = prepare(dir.path(), &["b c.jpg".into(), "a.png".into()], temp.path())
            .await
            .unwrap();
        assert_eq!(paths, [dir.path().join("b c.jpg"), dir.path().join("a.png")]);

        assert_eq!(
            prepare(dir.path(), &["a.png".into(), "../a.png".into()], temp.path()).await,
            Err(PrepareError::NotListed("../a.png".into()))
        );
    }

    #[tokio::test]
    async fn prepare_dropped_keeps_other_files_by_path_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        touch(dir.path(), "spec sheet.pdf", 1);
        touch(dir.path(), "a.png", 1);
        let pdf = dir.path().join("spec sheet.pdf").to_string_lossy().into_owned();
        let png = dir.path().join("a.png").to_string_lossy().into_owned();
        let dropped = prepare_dropped(&[pdf, png], temp.path()).await.unwrap();
        assert_eq!(dropped.paths, [dir.path().join("spec sheet.pdf"), dir.path().join("a.png")]);
        assert_eq!(dropped.skipped, 0);
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn prepare_dropped_refuses_a_relative_path_or_a_control_character() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        touch(dir.path(), "ok.pdf", 1);
        touch(dir.path(), "a\nb.pdf", 1);
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        for bad in ["ok.pdf".to_string(), "".to_string(), at("a\nb.pdf"), format!("{}\x1b[201~", at("ok.pdf"))] {
            assert_eq!(
                prepare_dropped(&[at("ok.pdf"), bad.clone()], temp.path()).await,
                Err(PrepareError::InvalidPath(bad.clone())),
                "{bad:?}"
            );
        }
    }

    #[tokio::test]
    async fn prepare_dropped_skips_folders_packages_and_missing_items_and_counts_them() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        touch(dir.path(), "a.pdf", 1);
        touch(dir.path(), "b.png", 1);
        std::fs::create_dir(dir.path().join("Photos")).unwrap();
        std::fs::create_dir(dir.path().join("Tool.app")).unwrap();
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let dropped = prepare_dropped(
            &[at("Photos"), at("a.pdf"), at("Tool.app"), at("gone.pdf"), at("b.png")],
            temp.path(),
        )
        .await
        .unwrap();
        assert_eq!(dropped.paths, [dir.path().join("a.pdf"), dir.path().join("b.png")]);
        assert_eq!(dropped.skipped, 3);
    }

    #[test]
    fn prunes_at_start_and_then_once_every_period() {
        let start = std::time::Instant::now();
        let hour = Duration::from_secs(3_600);
        assert!(prune_due(None, start, hour));
        assert!(!prune_due(Some(start), start + Duration::from_secs(3_599), hour));
        assert!(prune_due(Some(start), start + hour, hour));
    }

    #[test]
    fn reusing_a_cached_jpeg_refreshes_its_mtime() {
        let temp = tempfile::tempdir().unwrap();
        touch(temp.path(), "photo-cached.jpg", 1_000);
        let cached = temp.path().join("photo-cached.jpg");
        let ok = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(convert_to_jpeg(Path::new("/nonexistent.heic"), &cached, None));
        assert!(ok);
        let modified = std::fs::metadata(&cached).unwrap().modified().unwrap();
        assert!(SystemTime::now().duration_since(modified).unwrap() < Duration::from_secs(60));
        assert_eq!(std::fs::read(&cached).unwrap(), b"x");
    }

    #[test]
    fn prune_removes_only_old_files() {
        let temp = tempfile::tempdir().unwrap();
        touch(temp.path(), "old.jpg", 1_000);
        touch(temp.path(), "new.jpg", 1_000 + 3_600);
        let now = UNIX_EPOCH + Duration::from_secs(1_000 + 3_600 + 60);
        prune_temp_folder(temp.path(), Duration::from_secs(3_600), now);
        assert!(!temp.path().join("old.jpg").exists());
        assert!(temp.path().join("new.jpg").exists());
    }

    /// Converts a real HEIC made by `sips` (macOS only).
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn converts_heic_to_a_jpeg_in_the_temp_folder() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let png = dir.path().join("seed.png");
        std::fs::write(&png, TINY_PNG).unwrap();
        let heic = dir.path().join("IMG 1.HEIC");
        let made = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic"])
            .arg(&png)
            .arg("--out")
            .arg(&heic)
            .output()
            .unwrap();
        assert!(made.status.success());
        std::fs::remove_file(&png).unwrap();

        let paths = prepare(dir.path(), &["IMG 1.HEIC".into()], temp.path()).await.unwrap();
        assert_eq!(paths.len(), 1);
        assert!(paths[0].starts_with(temp.path()));
        let jpeg = std::fs::read(&paths[0]).unwrap();
        assert!(jpeg.starts_with(&[0xff, 0xd8, 0xff]));
        assert!(heic.exists());

        let thumb = thumbnail(dir.path(), "IMG 1.HEIC", temp.path()).await.unwrap();
        assert!(thumb.starts_with(&[0xff, 0xd8, 0xff]));

        let dropped = prepare_dropped(&[heic.to_string_lossy().into_owned()], temp.path())
            .await
            .unwrap()
            .paths;
        assert!(dropped[0].starts_with(temp.path()));
        assert!(!dropped[0].to_string_lossy().contains(' '));
        assert!(std::fs::read(&dropped[0]).unwrap().starts_with(&[0xff, 0xd8, 0xff]));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_dropped_file_that_is_not_really_heic_fails_to_convert() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        touch(dir.path(), "fake.heic", 1);
        let fake = dir.path().join("fake.heic").to_string_lossy().into_owned();
        assert_eq!(
            prepare_dropped(std::slice::from_ref(&fake), temp.path()).await,
            Err(PrepareError::ConversionFailed(fake))
        );
    }

    #[cfg(target_os = "macos")]
    const TINY_PNG: &[u8] = include_bytes!("../../../apps/desktop/src-tauri/icons/32x32.png");
}
