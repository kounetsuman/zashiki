//! Adapter for reading `~/.claude/projects` jsonl.
//! Transcripts can grow large, so rather than reading the whole file we read only the
//! head/tail slices (the title lives at the head, the most recent event at the tail).
//! Parsing is the responsibility of the pure functions in `jsonl` / `status_poller`;
//! this module only handles I/O (`spawn_blocking` + std::fs) and computing freshness in seconds.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::background_tasks::{BackgroundTaskScan, TaskRecord};
use crate::jsonl::{
    background_task_id, claude_project_dir_name, ended_agent_result, subagent_tokens, SessionUsageData,
    SessionUsageScan, SubagentTokens, TitleScan, user_prompt_ms, TranscriptTitle,
};
use crate::protocol::{ConversationItem, PastedText, SessionEvent, SessionImage, SessionLink, SessionTask};
use crate::session_images::{image_in_line, index_session_images, LineImage, LineSpan, SessionImageIndex};
use crate::session_links::session_links;
use crate::session_pasted_texts::{
    paste_cache_file, pasted_text, PastedTextRecord, PastedTextScan, PastedTextSource, PastedTextSummary,
};
use crate::session_stats::{is_agent_id, session_events, subagent_events, TranscriptEvents};
use crate::session_commits::{recorded_git_work, subagent_work_dirs, RecordedGitWork};
use crate::session_tasks::session_tasks;
use crate::status_poller::Slices;
use crate::transcript_history::{conversation, READ_CHUNK_BYTES};
use zashiki_core::session_state::SubagentTranscript;
use zashiki_core::subagent_progress::{SubagentRecord, LIVE_WITHIN_MS};

const DEFAULT_MAX_SLICE_BYTES: u64 = 64 * 1024;

/// Claude Code's prompt history and the texts it keeps for long pastes, in the directory that holds
/// the projects root.
const PROMPT_HISTORY_FILE: &str = "history.jsonl";
const PASTE_CACHE_DIR: &str = "paste-cache";

type NowMs = Box<dyn Fn() -> u64 + Send + Sync>;

/// What a subagent transcript was worth when it was last read, with the size and mtime it was read
/// at and the compaction it was split at. Transcripts are only ever appended to, so a file matching
/// all three is worth the same again.
#[derive(Clone, Copy, Default)]
struct CachedTotal {
    len: u64,
    mtime_ms: u64,
    compacted_at_ms: Option<u64>,
    tokens: SubagentTokens,
}

/// Per-subagents-directory file totals, so a poll re-reads only the transcripts that grew.
type SubagentTotals = Arc<Mutex<HashMap<PathBuf, HashMap<PathBuf, CachedTotal>>>>;

/// A subagent record and the mtimes of the two files it was read from.
#[derive(Clone)]
struct CachedRecord {
    mtime_ms: u64,
    meta_mtime_ms: Option<u64>,
    record: SubagentRecord,
}

/// Per-subagents-directory records, so a poll re-reads a `.meta.json` only when one of its files changed.
type SubagentRecords = Arc<Mutex<HashMap<PathBuf, HashMap<PathBuf, CachedRecord>>>>;

/// How far a transcript has been scanned for its title. Transcripts only grow, so the next pass
/// resumes at `offset` instead of re-reading the file until Claude Code writes its title.
struct TitleProgress {
    offset: u64,
    scan: TitleScan,
}

type TitleScans = Arc<Mutex<HashMap<PathBuf, TitleProgress>>>;

/// How far a transcript has been scanned, and what its lines added up to; the next pass resumes at
/// `offset`. `tail` holds the bytes just before `offset`, so a transcript rewritten with other
/// content is read from the start again rather than resumed mid-way.
#[derive(Default)]
struct ScanProgress<S> {
    offset: u64,
    tail: Vec<u8>,
    scan: S,
}

/// How many bytes before the resume offset are compared to tell an appended transcript from a
/// rewritten one.
const SCAN_TAIL_BYTES: usize = 64;

/// Each transcript's progress sits behind its own lock, so callers reading the same transcript at
/// once take turns and the later one reads only what the earlier left unread, while other
/// transcripts are read in parallel.
type ScanSlots<S> = Mutex<HashMap<PathBuf, Arc<Mutex<ScanProgress<S>>>>>;

type LineScans<S> = Arc<ScanSlots<S>>;

/// The summaries of cached pastes by hash. A paste cache file is named after the hash of its text,
/// so a summary stays right for as long as the file is there.
type PasteSummaries = Arc<Mutex<HashMap<String, PastedTextSummary>>>;

/// How many transcripts' parses are held at once per cache; the least recently read is dropped first.
const TRANSCRIPT_CACHE_CAPACITY: usize = 32;
/// Subagent transcripts are many per session but each is remembered as a few directories.
const SUBAGENT_DIRS_CACHE_CAPACITY: usize = 512;
/// A conversation is read only for a terminal scrolled back past its top, so few are held.
const CONVERSATION_CACHE_CAPACITY: usize = 4;

/// What a whole transcript parsed to at the size and mtime it was read at.
struct CachedParse<T> {
    len: u64,
    mtime_ms: u64,
    value: T,
    last_read: u64,
}

struct TranscriptCacheEntries<T> {
    entries: HashMap<PathBuf, CachedParse<T>>,
    reads: u64,
    capacity: usize,
}

impl<T> Default for TranscriptCacheEntries<T> {
    fn default() -> Self {
        Self::holding(TRANSCRIPT_CACHE_CAPACITY)
    }
}

impl<T> TranscriptCacheEntries<T> {
    fn holding(capacity: usize) -> Self {
        Self { entries: HashMap::new(), reads: 0, capacity }
    }
}

impl<T: Clone> TranscriptCacheEntries<T> {
    fn fresh(&mut self, path: &Path, len: u64, mtime_ms: u64) -> Option<T> {
        self.reads += 1;
        let reads = self.reads;
        let cached = self
            .entries
            .get_mut(path)
            .filter(|c| c.len == len && c.mtime_ms == mtime_ms)?;
        cached.last_read = reads;
        Some(cached.value.clone())
    }

    fn insert(&mut self, path: &Path, len: u64, mtime_ms: u64, value: T) {
        self.entries.insert(
            path.to_path_buf(),
            CachedParse { len, mtime_ms, value, last_read: self.reads },
        );
        if self.entries.len() > self.capacity {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, c)| c.last_read)
                .map(|(p, _)| p.clone());
            if let Some(oldest) = oldest {
                self.entries.remove(&oldest);
            }
        }
    }
}

type TranscriptCache<T> = Arc<Mutex<TranscriptCacheEntries<T>>>;

/// Adapter for reading jsonl slices plus subagents mtime.
pub struct ClaudeProjectsAdapter {
    root_dir: PathBuf,
    max_slice_bytes: u64,
    now_ms: NowMs,
    subagent_totals: SubagentTotals,
    subagent_records: SubagentRecords,
    title_scans: TitleScans,
    task_scans: LineScans<BackgroundTaskScan>,
    prompt_scans: LineScans<Option<u64>>,
    usage_scans: LineScans<SessionUsageScan>,
    task_id_scans: LineScans<HashSet<String>>,
    ended_agent_scans: LineScans<HashMap<String, u64>>,
    prompt_history_scans: LineScans<PastedTextScan>,
    paste_summaries: PasteSummaries,
    link_cache: TranscriptCache<Vec<SessionLink>>,
    image_cache: TranscriptCache<Arc<SessionImageIndex>>,
    task_cache: TranscriptCache<Vec<SessionTask>>,
    git_work_cache: TranscriptCache<RecordedGitWork>,
    subagent_dirs_cache: TranscriptCache<Vec<PathBuf>>,
    stats_cache: TranscriptCache<TranscriptEvents>,
    conversation_cache: TranscriptCache<Arc<Vec<ConversationItem>>>,
}

fn real_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Elapsed seconds since mtime (floored, clamped to 0): `max(0, floor((now-mtimeMs)/1000))`.
fn age_sec(now_ms_val: u64, mtime_ms_val: u64) -> f64 {
    (now_ms_val.saturating_sub(mtime_ms_val) / 1000) as f64
}

impl ClaudeProjectsAdapter {
    pub fn new(root_dir: PathBuf) -> Self {
        Self {
            root_dir,
            subagent_totals: SubagentTotals::default(),
            subagent_records: SubagentRecords::default(),
            title_scans: TitleScans::default(),
            task_scans: LineScans::default(),
            prompt_scans: LineScans::default(),
            usage_scans: LineScans::default(),
            task_id_scans: LineScans::default(),
            ended_agent_scans: LineScans::default(),
            prompt_history_scans: LineScans::default(),
            paste_summaries: PasteSummaries::default(),
            link_cache: TranscriptCache::default(),
            image_cache: TranscriptCache::default(),
            task_cache: TranscriptCache::default(),
            git_work_cache: TranscriptCache::default(),
            subagent_dirs_cache: Arc::new(Mutex::new(TranscriptCacheEntries::holding(SUBAGENT_DIRS_CACHE_CAPACITY))),
            stats_cache: TranscriptCache::default(),
            conversation_cache: Arc::new(Mutex::new(TranscriptCacheEntries::holding(CONVERSATION_CACHE_CAPACITY))),
            max_slice_bytes: DEFAULT_MAX_SLICE_BYTES,
            now_ms: Box::new(real_now_ms),
        }
    }

    /// cwd + sid → transcript slices (None when the file is missing or unreadable).
    pub async fn read_slices(&self, cwd: &str, sid: &str) -> Option<Slices> {
        let path = self
            .root_dir
            .join(claude_project_dir_name(cwd))
            .join(format!("{sid}.jsonl"));
        let max = self.max_slice_bytes;
        let now = (self.now_ms)();
        tokio::task::spawn_blocking(move || read_slices_sync(&path, max, now))
            .await
            .ok()
            .flatten()
    }

    /// The session title (None when the file is missing/unreadable or holds no title yet).
    pub async fn read_title(
        &self,
        cwd: &str,
        sid: &str,
        max_chars: usize,
    ) -> Option<TranscriptTitle> {
        let path = self
            .root_dir
            .join(claude_project_dir_name(cwd))
            .join(format!("{sid}.jsonl"));
        let scans = Arc::clone(&self.title_scans);
        tokio::task::spawn_blocking(move || read_title_sync(&path, max_chars, &scans))
            .await
            .ok()
            .flatten()
    }

    /// Each `<sid>/subagents/agent-*.jsonl` file as the agent it is named for plus how long ago it
    /// last changed (empty if the directory is missing).
    pub async fn subagent_transcripts(&self, cwd: &str, sid: &str) -> Vec<SubagentTranscript> {
        let dir = self
            .root_dir
            .join(claude_project_dir_name(cwd))
            .join(sid)
            .join("subagents");
        let now = (self.now_ms)();
        tokio::task::spawn_blocking(move || subagent_transcripts_sync(&dir, now))
            .await
            .unwrap_or_default()
    }

    /// Each subagent whose transcript changed at or after `since_ms`: whether it has finished and
    /// what it was started for (from its `.meta.json`), when it started, and when it last wrote.
    /// Empty when no transcript was written within [`LIVE_WITHIN_MS`], as none of them can be live.
    pub async fn subagent_records(&self, cwd: &str, sid: &str, since_ms: u64) -> Vec<SubagentRecord> {
        let dir = self
            .root_dir
            .join(claude_project_dir_name(cwd))
            .join(sid)
            .join("subagents");
        let live_after_ms = (self.now_ms)().saturating_sub(LIVE_WITHIN_MS);
        let cache = Arc::clone(&self.subagent_records);
        let transcript = self.transcript_path(cwd, sid);
        let ended_scans = Arc::clone(&self.ended_agent_scans);
        tokio::task::spawn_blocking(move || {
            let mut records = subagent_records_sync(&dir, since_ms, live_after_ms, &cache);
            if !records.is_empty() {
                let ended = scan_appended_lines_sync(&transcript, &ended_scans, remember_ended_agent, HashMap::clone)
                    .unwrap_or_default();
                mark_ended_agents(&mut records, &ended);
            }
            records
        })
        .await
        .unwrap_or_default()
    }

    /// Token/timing rollup for the session status footer (None when the file is missing/unreadable or
    /// has no timestamped event). Session totals need every assistant `usage`, not just the tail
    /// slice, so the whole transcript is folded, reading only what was appended since the previous
    /// call for the same transcript.
    pub async fn session_usage(&self, cwd: &str, sid: &str) -> Option<SessionUsageData> {
        let project_dir = self.root_dir.join(claude_project_dir_name(cwd));
        let path = project_dir.join(format!("{sid}.jsonl"));
        let subagents_dir = project_dir.join(sid).join("subagents");
        let totals = Arc::clone(&self.subagent_totals);
        let scans = Arc::clone(&self.usage_scans);
        tokio::task::spawn_blocking(move || {
            let mut data =
                scan_appended_lines_sync(&path, &scans, SessionUsageScan::feed, SessionUsageScan::usage)??;
            let compacted_at_ms = data.before_compaction.map(|b| b.compacted_at_ms);
            let tokens = subagent_tokens_sync(&subagents_dir, compacted_at_ms, &totals);
            data.subagent_tokens = tokens.since_compaction;
            if let Some(before) = data.before_compaction.as_mut() {
                before.subagent_tokens = tokens.before_compaction;
            }
            Some(data)
        })
        .await
        .ok()
        .flatten()
    }

    /// The links in the session transcript (empty when it is missing or unreadable). The whole file
    /// is read, leniently decoded like `session_usage`, and only again once its size or mtime moves.
    pub async fn session_links(&self, cwd: &str, sid: &str) -> Vec<SessionLink> {
        let path = self
            .root_dir
            .join(claude_project_dir_name(cwd))
            .join(format!("{sid}.jsonl"));
        let cache = Arc::clone(&self.link_cache);
        tokio::task::spawn_blocking(move || read_cached_sync(&path, &cache, session_links))
            .await
            .unwrap_or_default()
    }

    /// The images in the session transcript, without their bytes (empty when it is missing or
    /// unreadable), cached like `session_links`.
    pub async fn session_images(&self, cwd: &str, sid: &str) -> Vec<SessionImage> {
        let path = self.transcript_path(cwd, sid);
        let cache = Arc::clone(&self.image_cache);
        tokio::task::spawn_blocking(move || read_cached_with_sync(&path, &cache, read_image_index).images.clone())
            .await
            .unwrap_or_default()
    }

    /// The media type and bytes of one image listed by `session_images`, read from its transcript line
    /// alone rather than holding every image's bytes.
    pub async fn session_image(&self, cwd: &str, sid: &str, key: &str) -> Option<(String, Vec<u8>)> {
        let path = self.transcript_path(cwd, sid);
        let cache = Arc::clone(&self.image_cache);
        let key = key.to_string();
        tokio::task::spawn_blocking(move || session_image_sync(&path, &cache, &key))
            .await
            .ok()
            .flatten()
    }

    /// Claude's task list in the session transcript, in creation order (empty when it is missing or
    /// unreadable), cached like `session_links`.
    pub async fn session_tasks(&self, cwd: &str, sid: &str) -> Vec<SessionTask> {
        let path = self.transcript_path(cwd, sid);
        let cache = Arc::clone(&self.task_cache);
        tokio::task::spawn_blocking(move || read_cached_sync(&path, &cache, session_tasks))
            .await
            .unwrap_or_default()
    }

    /// The commits and pull request the session transcript recorded (empty when it is missing or
    /// unreadable), with the directories its subagents worked in too, each transcript cached like
    /// `session_links`.
    pub async fn session_git_work(&self, cwd: &str, sid: &str) -> RecordedGitWork {
        let path = self.transcript_path(cwd, sid);
        let subagents_dir = self.root_dir.join(claude_project_dir_name(cwd)).join(sid).join("subagents");
        let cache = Arc::clone(&self.git_work_cache);
        let subagent_cache = Arc::clone(&self.subagent_dirs_cache);
        tokio::task::spawn_blocking(move || {
            let mut work = read_cached_sync(&path, &cache, recorded_git_work);
            let subagent_dirs: Vec<Vec<PathBuf>> = subagent_transcript_files(&subagents_dir)
                .into_iter()
                .map(|(file, _, _)| read_cached_sync(&file, &subagent_cache, subagent_work_dirs))
                .collect();
            work.add_subagent_work_dirs(&subagent_dirs);
            work
        })
        .await
        .unwrap_or_default()
    }

    /// The texts pasted into the Claude Session `sid`, oldest first, without their full text. A paste
    /// whose text can no longer be read is left out. Reads only what was appended to the prompt history
    /// since the previous call, and only the paste cache files not summarized before.
    pub async fn session_pasted_texts(&self, sid: &str) -> Vec<PastedText> {
        let Some(config_dir) = self.claude_config_dir() else {
            return Vec::new();
        };
        let sid = sid.to_string();
        let scans = Arc::clone(&self.prompt_history_scans);
        let summaries = Arc::clone(&self.paste_summaries);
        tokio::task::spawn_blocking(move || {
            pasted_text_records_sync(&config_dir, &sid, &scans)
                .iter()
                .filter_map(|record| {
                    let summary = pasted_text_summary_sync(&config_dir, record, &summaries)?;
                    Some(pasted_text(record, &summary))
                })
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    /// The full text of one paste listed by `session_pasted_texts`.
    pub async fn session_pasted_text(&self, sid: &str, key: &str) -> Option<String> {
        let config_dir = self.claude_config_dir()?;
        let (sid, key) = (sid.to_string(), key.to_string());
        let scans = Arc::clone(&self.prompt_history_scans);
        tokio::task::spawn_blocking(move || {
            let records = pasted_text_records_sync(&config_dir, &sid, &scans);
            let record = records.iter().find(|r| r.key == key)?;
            pasted_text_content_sync(&config_dir, record)
        })
        .await
        .ok()
        .flatten()
    }

    fn claude_config_dir(&self) -> Option<PathBuf> {
        self.root_dir.parent().map(Path::to_path_buf)
    }

    /// Every background task launched in the transcript, with its end once noticed. Reads only what was
    /// appended since the previous call for the same transcript.
    pub async fn background_tasks(&self, cwd: &str, sid: &str) -> Vec<TaskRecord> {
        let path = self.transcript_path(cwd, sid);
        let scans = Arc::clone(&self.task_scans);
        tokio::task::spawn_blocking(move || {
            scan_appended_lines_sync(&path, &scans, BackgroundTaskScan::feed, BackgroundTaskScan::records)
        })
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
    }

    /// Drops the saved background task read progress of every transcript but these `(cwd, sid)` pairs.
    pub fn keep_background_task_scans<'a>(&self, sessions: impl IntoIterator<Item = (&'a str, &'a str)>) {
        self.keep_scans(&self.task_scans, sessions);
    }

    /// Epoch ms of the last prompt the user sent in the transcript (None when it is missing or holds
    /// none). Reads only what was appended since the previous call for the same transcript.
    pub async fn last_user_prompt_ms(&self, cwd: &str, sid: &str) -> Option<u64> {
        let path = self.transcript_path(cwd, sid);
        let scans = Arc::clone(&self.prompt_scans);
        tokio::task::spawn_blocking(move || {
            scan_appended_lines_sync(&path, &scans, remember_latest_prompt, |last| *last)
        })
        .await
        .ok()
        .flatten()
        .flatten()
    }

    /// Drops the saved prompt read progress of every transcript but these `(cwd, sid)` pairs.
    pub fn keep_prompt_scans<'a>(&self, sessions: impl IntoIterator<Item = (&'a str, &'a str)>) {
        self.keep_scans(&self.prompt_scans, sessions);
    }

    /// Drops the saved session usage and background task id read progress of every transcript but
    /// these `(cwd, sid)` pairs.
    pub fn keep_status_scans<'a>(&self, sessions: impl IntoIterator<Item = (&'a str, &'a str)> + Clone) {
        self.keep_scans(&self.usage_scans, sessions.clone());
        self.keep_scans(&self.task_id_scans, sessions.clone());
        self.keep_scans(&self.ended_agent_scans, sessions);
    }

    fn keep_scans<'a, S>(&self, scans: &LineScans<S>, sessions: impl IntoIterator<Item = (&'a str, &'a str)>) {
        let keep: HashSet<PathBuf> = sessions
            .into_iter()
            .map(|(cwd, sid)| self.transcript_path(cwd, sid))
            .collect();
        if let Ok(mut scans) = scans.lock() {
            scans.retain(|path, _| keep.contains(path));
        }
    }

    fn transcript_path(&self, cwd: &str, sid: &str) -> PathBuf {
        self.root_dir
            .join(claude_project_dir_name(cwd))
            .join(format!("{sid}.jsonl"))

    }

    /// The events of the session transcript for the Session Stats View (empty when it is missing or
    /// unreadable), cached like `session_links`. A subagent call with no result yet takes the agent
    /// whose `.meta.json` names the call.
    pub async fn session_events(&self, cwd: &str, sid: &str) -> Vec<SessionEvent> {
        let path = self.transcript_path(cwd, sid);
        let subagents_dir = self.subagents_dir(cwd, sid);
        let cache = Arc::clone(&self.stats_cache);
        let cwd = cwd.to_string();
        tokio::task::spawn_blocking(move || {
            let parsed = read_cached_sync(&path, &cache, |text| session_events(text, &cwd));
            link_subagent_calls_sync(parsed, &subagents_dir)
        })
        .await
        .unwrap_or_default()
    }

    /// The events of the transcript of the session's subagent `agent_id`, wherever it sits below the
    /// subagents directory (empty when there is none), cached like `session_events`. Of several such
    /// transcripts, the shallowest is read, then the first by path. No call in it is
    /// linked to `agent_id` itself, as a fork's copy of the call that started it would be.
    pub async fn subagent_events(&self, cwd: &str, sid: &str, agent_id: &str) -> Vec<SessionEvent> {
        let subagents_dir = self.subagents_dir(cwd, sid);
        let cache = Arc::clone(&self.stats_cache);
        let cwd = cwd.to_string();
        let agent_id = agent_id.to_string();
        tokio::task::spawn_blocking(move || {
            let Some(path) = subagent_transcript_files(&subagents_dir)
                .into_iter()
                .map(|(path, _, _)| path)
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| transcript_agent_id(&name.to_string_lossy()).map(|id| id == agent_id))
                        .unwrap_or(false)
                })
                .min_by_key(|path| (path.components().count(), path.clone()))
            else {
                return Vec::new();
            };
            let parsed = read_cached_sync(&path, &cache, |text| subagent_events(text, &cwd));
            let mut events = link_subagent_calls_sync(parsed, &subagents_dir);
            for event in &mut events {
                if event.agent_id.as_deref() == Some(agent_id.as_str()) {
                    event.agent_id = None;
                }
            }
            events
        })
        .await
        .unwrap_or_default()
    }

    fn subagents_dir(&self, cwd: &str, sid: &str) -> PathBuf {
        self.root_dir.join(claude_project_dir_name(cwd)).join(sid).join("subagents")
    }

    /// The conversation the session transcript records, oldest first (empty when it is missing or
    /// unreadable). Read from the end, and only again once its size or mtime moves.
    pub async fn conversation(&self, cwd: &str, sid: &str) -> Arc<Vec<ConversationItem>> {
        let path = self.transcript_path(cwd, sid);
        let cache = Arc::clone(&self.conversation_cache);
        tokio::task::spawn_blocking(move || {
            read_cached_with_sync(&path, &cache, |path| {
                let mut file = fs::File::open(path).ok()?;
                conversation(&mut file, READ_CHUNK_BYTES).ok().map(Arc::new)
            })
        })
        .await
        .unwrap_or_default()
    }

    /// The set of `toolUseResult.backgroundTaskId` in the transcript (empty when the file is missing
    /// or has none). Unlike `read_slices`, this covers the whole file: a still-live background shell
    /// may have been launched far from the tail, so its launch line must not be sliced away. Reads
    /// only what was appended since the previous call for the same transcript.
    pub async fn background_task_ids(&self, cwd: &str, sid: &str) -> HashSet<String> {
        let path = self.transcript_path(cwd, sid);
        let scans = Arc::clone(&self.task_id_scans);
        tokio::task::spawn_blocking(move || {
            scan_appended_lines_sync(&path, &scans, remember_background_task_id, HashSet::clone)
        })
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
    }
}

fn remember_ended_agent(ended: &mut HashMap<String, u64>, line: &str) {
    if let Some((agent_id, at_ms)) = ended_agent_result(line) {
        ended.insert(agent_id, at_ms);
    }
}

/// Slack (ms) on "the result came after the agent's last write": the result line's timestamp and the
/// transcript's mtime come from different clocks. An agent sent back to work writes again well
/// outside this.
const RESULT_ORDERING_SLACK_MS: u64 = 2_000;

/// Marks done each agent whose tool result in the session transcript came after its last write.
fn mark_ended_agents(records: &mut [SubagentRecord], ended: &HashMap<String, u64>) {
    for record in records {
        record.finished |= ended
            .get(&record.agent_id)
            .is_some_and(|at_ms| at_ms + RESULT_ORDERING_SLACK_MS >= record.last_write_ms);
    }
}

fn remember_background_task_id(ids: &mut HashSet<String>, line: &str) {
    if let Some(id) = background_task_id(line) {
        ids.insert(id);
    }
}

fn remember_latest_prompt(last: &mut Option<u64>, line: &str) {
    if let Some(ms) = user_prompt_ms(line) {
        *last = Some(last.map_or(ms, |l| l.max(ms)));
    }
}

/// Feeds `feed` the complete lines appended to `path` since the previous call and returns `result` of
/// everything fed so far (None when the file cannot be opened). A file that shrank, or whose bytes
/// before the saved offset changed, is fed again from its start.
fn scan_appended_lines_sync<S: Default, T>(
    path: &Path,
    scans: &ScanSlots<S>,
    feed: impl Fn(&mut S, &str),
    result: impl FnOnce(&S) -> T,
) -> Option<T> {
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let slot = Arc::clone(
        scans
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(path.to_path_buf())
            .or_default(),
    );
    let mut progress = slot.lock().unwrap_or_else(|poisoned| {
        slot.clear_poison();
        let mut progress = poisoned.into_inner();
        *progress = ScanProgress::default();
        progress
    });
    if progress.offset > len || !ends_with_tail(&mut file, progress.offset, &progress.tail) {
        *progress = ScanProgress::default();
    }
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    if reader.seek(SeekFrom::Start(progress.offset)).is_ok() {
        loop {
            buf.clear();
            let Ok(read) = reader.read_until(b'\n', &mut buf) else {
                break;
            };
            if buf.last() != Some(&b'\n') {
                break;
            }
            progress.offset += read as u64;
            progress.tail.extend_from_slice(&buf);
            let excess = progress.tail.len().saturating_sub(SCAN_TAIL_BYTES);
            progress.tail.drain(..excess);
            feed(&mut progress.scan, String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']));
        }
    }
    Some(result(&progress.scan))
}

fn pasted_text_records_sync(
    config_dir: &Path,
    sid: &str,
    scans: &ScanSlots<PastedTextScan>,
) -> Vec<PastedTextRecord> {
    let history = config_dir.join(PROMPT_HISTORY_FILE);
    scan_appended_lines_sync(&history, scans, PastedTextScan::feed, |scan| scan.of_session(sid))
        .unwrap_or_default()
}

fn pasted_text_content_sync(config_dir: &Path, record: &PastedTextRecord) -> Option<String> {
    match &record.source {
        PastedTextSource::Inline(text) => Some(text.clone()),
        PastedTextSource::Cached(hash) => {
            let bytes = fs::read(paste_cache_file(&config_dir.join(PASTE_CACHE_DIR), hash)).ok()?;
            Some(String::from_utf8_lossy(&bytes).into_owned())
        }
    }
}

fn pasted_text_summary_sync(
    config_dir: &Path,
    record: &PastedTextRecord,
    summaries: &Mutex<HashMap<String, PastedTextSummary>>,
) -> Option<PastedTextSummary> {
    let PastedTextSource::Cached(hash) = &record.source else {
        return pasted_text_content_sync(config_dir, record).map(|text| PastedTextSummary::of(&text));
    };
    let known = summaries.lock().ok().and_then(|known| known.get(hash).cloned());
    if let Some(summary) = known {
        return paste_cache_file(&config_dir.join(PASTE_CACHE_DIR), hash)
            .is_file()
            .then_some(summary);
    }
    let summary = PastedTextSummary::of(&pasted_text_content_sync(config_dir, record)?);
    if let Ok(mut known) = summaries.lock() {
        known.insert(hash.clone(), summary.clone());
    }
    Some(summary)
}

/// Whether the bytes of `file` just before `offset` are `tail`.
fn ends_with_tail(file: &mut fs::File, offset: u64, tail: &[u8]) -> bool {
    let Some(start) = offset.checked_sub(tail.len() as u64) else {
        return false;
    };
    let mut found = vec![0; tail.len()];
    file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut found).is_ok() && found == tail
}

fn read_cached_sync<T: Clone + Default>(
    path: &Path,
    cache: &Mutex<TranscriptCacheEntries<T>>,
    parse: impl FnOnce(&str) -> T,
) -> T {
    read_cached_with_sync(path, cache, |path| {
        fs::read(path).ok().map(|bytes| parse(&String::from_utf8_lossy(&bytes)))
    })
}

fn read_cached_with_sync<T: Clone + Default>(
    path: &Path,
    cache: &Mutex<TranscriptCacheEntries<T>>,
    read: impl FnOnce(&Path) -> Option<T>,
) -> T {
    let Ok(meta) = fs::metadata(path) else {
        if let Ok(mut cache) = cache.lock() {
            cache.entries.remove(path);
        }
        return T::default();
    };
    let (len, mtime) = (meta.len(), mtime_ms(&meta));
    if let Some(value) = cache.lock().ok().and_then(|mut c| c.fresh(path, len, mtime)) {
        return value;
    }
    let Some(value) = read(path) else {
        return T::default();
    };
    if let Ok(mut cache) = cache.lock() {
        cache.insert(path, len, mtime, value.clone());
    }
    value
}

fn read_image_index(path: &Path) -> Option<Arc<SessionImageIndex>> {
    let file = fs::File::open(path).ok()?;
    index_session_images(BufReader::new(file)).ok().map(Arc::new)
}

/// Reads the image's line at the offset the cached index holds. A line that turns out not to be the
/// image's entry means the transcript was rewritten, so the index is rebuilt once and asked again.
fn session_image_sync(
    path: &Path,
    cache: &Mutex<TranscriptCacheEntries<Arc<SessionImageIndex>>>,
    key: &str,
) -> Option<(String, Vec<u8>)> {
    for _ in 0..2 {
        let span = read_cached_with_sync(path, cache, read_image_index).line_of(key)?;
        let found = read_span(path, span).map_or(LineImage::Stale, |line| image_in_line(&line, key));
        match found {
            LineImage::Image(media_type, bytes) => return Some((media_type, bytes)),
            LineImage::Missing => return None,
            LineImage::Stale => {
                if let Ok(mut cache) = cache.lock() {
                    cache.entries.remove(path);
                }
            }
        }
    }
    None
}

fn read_span(path: &Path, span: LineSpan) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(span.offset)).ok()?;
    let mut line = vec![0; span.len];
    file.read_exact(&mut line).ok()?;
    Some(line)
}

/// Core of slice reading (std::fs, synchronous). When size <= max*2, read the whole
/// file with head=tail; when larger, read the first `max` and last `max` bytes, dropping
/// the one partial line at the start of the tail.
fn read_slices_sync(path: &Path, max_bytes: u64, now_ms_val: u64) -> Option<Slices> {
    let meta = fs::metadata(path).ok()?;
    let size = meta.len();
    let mtime_age_sec = age_sec(now_ms_val, mtime_ms(&meta));

    if size <= max_bytes.saturating_mul(2) {
        let content = String::from_utf8_lossy(&fs::read(path).ok()?).into_owned();
        return Some(Slices {
            head: content.clone(),
            tail: content,
            mtime_age_sec,
        });
    }

    let mut file = fs::File::open(path).ok()?;
    let mut head_buf = vec![0u8; max_bytes as usize];
    file.read_exact(&mut head_buf).ok()?;
    let mut tail_buf = vec![0u8; max_bytes as usize];
    file.seek(SeekFrom::Start(size - max_bytes)).ok()?;
    file.read_exact(&mut tail_buf).ok()?;

    let raw_tail = String::from_utf8_lossy(&tail_buf);
    let tail = match raw_tail.find('\n') {
        Some(i) => raw_tail[i + 1..].to_string(),
        None => String::new(),
    };
    Some(Slices {
        head: String::from_utf8_lossy(&head_buf).into_owned(),
        tail,
        mtime_age_sec,
    })
}

/// Scans the lines appended since the last pass. Whole lines are read rather than the byte-capped head
/// slice so a prompt inflated by inline base64 (pasted images) still parses, and a trailing line still
/// being written is left for the next pass. A file shorter than the saved offset was replaced, so it is
/// scanned again from the start. A failed read keeps what was found so far for the next pass.
fn read_title_sync(
    path: &Path,
    max_chars: usize,
    scans: &Mutex<HashMap<PathBuf, TitleProgress>>,
) -> Option<TranscriptTitle> {
    let file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut progress = scans
        .lock()
        .ok()
        .and_then(|mut scans| scans.remove(path))
        .filter(|p| p.offset <= len)
        .unwrap_or_else(|| TitleProgress {
            offset: 0,
            scan: TitleScan::new(max_chars),
        });
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    let seeked = reader.seek(SeekFrom::Start(progress.offset)).is_ok();
    while seeked && !progress.scan.is_settled() {
        buf.clear();
        let Ok(read) = reader.read_until(b'\n', &mut buf) else {
            break;
        };
        if buf.last() != Some(&b'\n') {
            break;
        }
        progress.offset += read as u64;
        progress
            .scan
            .feed(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']));
    }
    let title = progress.scan.title();
    if !progress.scan.is_settled() {
        if let Ok(mut scans) = scans.lock() {
            scans.insert(path.to_path_buf(), progress);
        }
    }
    title
}

/// The agent id a subagent transcript is named for (`agent-<id>.jsonl`), which is the same id its
/// `SubagentStop` hook reports. `.meta.json` and anything else in the directory is skipped.
fn transcript_agent_id(name: &str) -> Option<&str> {
    name.strip_prefix("agent-")?.strip_suffix(".jsonl")
}

/// Every subagent transcript at or below the subagents directory, with the size and mtime it was
/// found at. A workflow keeps its agents in a `workflows/<run>/` directory of their own, so the walk
/// descends rather than reading the top level alone. Symlinked directories are left alone (the file
/// type is read without following them), so the walk cannot be sent in a circle.
fn subagent_transcript_files(dir: &Path) -> Vec<(PathBuf, u64, u64)> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                pending.push(entry.path());
                continue;
            }
            if !file_type.is_file()
                || transcript_agent_id(&entry.file_name().to_string_lossy()).is_none()
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            files.push((entry.path(), meta.len(), mtime_ms(&meta)));
        }
    }
    files
}

/// Tokens spent across every subagent transcript below the directory, split at `compacted_at_ms`
/// (0 when it is missing).
///
/// Like the session transcript, a file is read whole: a total needs every assistant `usage`, not a
/// slice. A transcript is only appended to, so one whose size and mtime are unchanged since the last
/// poll is taken from `cache` instead, which is what keeps a session whose agents have finished from
/// re-reading tens of megabytes every poll; a transcript still being written is read again until it
/// settles. A directory's entry is rebuilt from this walk, so files that are gone drop out of it, and
/// a directory left with nothing drops out itself.
/// Bytes are decoded leniently: a poll can land mid-append, in the middle of a multi-byte character.
fn subagent_tokens_sync(
    dir: &Path,
    compacted_at_ms: Option<u64>,
    cache: &Mutex<HashMap<PathBuf, HashMap<PathBuf, CachedTotal>>>,
) -> SubagentTokens {
    let files = subagent_transcript_files(dir);
    let known = cache
        .lock()
        .ok()
        .and_then(|totals| totals.get(dir).cloned())
        .unwrap_or_default();
    let mut fresh = HashMap::with_capacity(files.len());
    for (path, len, mtime) in files {
        let cached = known
            .get(&path)
            .filter(|c| {
                c.len == len && c.mtime_ms == mtime && c.compacted_at_ms == compacted_at_ms
            })
            .copied();
        let total = match cached {
            Some(total) => total,
            None => match fs::read(&path) {
                Ok(bytes) => CachedTotal {
                    len,
                    mtime_ms: mtime,
                    compacted_at_ms,
                    tokens: subagent_tokens(&String::from_utf8_lossy(&bytes), compacted_at_ms),
                },
                // Hold the last good reading at the size it was read at, so a file that could not be
                // opened this once keeps its tokens in the total and is read again next poll.
                Err(_) => known
                    .get(&path)
                    .copied()
                    .filter(|c| c.compacted_at_ms == compacted_at_ms)
                    .unwrap_or_default(),
            },
        };
        fresh.insert(path, total);
    }
    let tokens = fresh.values().fold(SubagentTokens::default(), |sum, c| SubagentTokens {
        before_compaction: sum.before_compaction + c.tokens.before_compaction,
        since_compaction: sum.since_compaction + c.tokens.since_compaction,
    });
    if let Ok(mut totals) = cache.lock() {
        // Most sessions run no subagents at all, so without this every terminal polled would leave
        // an empty entry behind for as long as the server is up.
        if fresh.is_empty() {
            totals.remove(dir);
        } else {
            totals.insert(dir.to_path_buf(), fresh);
        }
    }
    tokens
}

/// Every `agent-*.jsonl` file in the subagents directory itself, unordered. A workflow's agents sit
/// one directory deeper and are not reported here.
fn subagent_transcripts_sync(dir: &Path, now_ms_val: u64) -> Vec<SubagentTranscript> {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut transcripts = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(agent_id) = transcript_agent_id(&name) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_file() {
            transcripts.push(SubagentTranscript {
                agent_id: agent_id.to_string(),
                age_sec: age_sec(now_ms_val, mtime_ms(&meta)),
            });
        }
    }
    transcripts
}

/// The events, each subagent call that has no result yet given the agent whose `.meta.json` names
/// the call. Agents already named by a result are not looked up again.
fn link_subagent_calls_sync(parsed: TranscriptEvents, subagents_dir: &Path) -> Vec<SessionEvent> {
    if parsed.unlinked_subagents.is_empty() {
        return parsed.events;
    }
    let named: HashSet<&str> = parsed.events.iter().filter_map(|e| e.agent_id.as_deref()).collect();
    let mut agent_of_call = HashMap::new();
    for (path, _, _) in subagent_transcript_files(subagents_dir) {
        let Some(agent_id) = path
            .file_name()
            .and_then(|name| transcript_agent_id(&name.to_string_lossy()).map(str::to_string))
            .filter(|id| is_agent_id(id))
        else {
            continue;
        };
        if named.contains(agent_id.as_str()) {
            continue;
        }
        let meta: SubagentMeta = fs::read(path.with_extension("meta.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if let Some(call_id) = meta.tool_use_id.filter(|id| !id.is_empty()) {
            agent_of_call.insert(call_id, agent_id);
        }
    }
    parsed.linked(&agent_of_call)
}

/// The metadata Claude Code writes next to a subagent's transcript.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubagentMeta {
    #[serde(default)]
    finished: bool,
    stopped_by_user: Option<bool>,
    description: Option<String>,
    name: Option<String>,
    agent_type: Option<String>,
    /// The `tool_use` id of the call that started the agent, when Claude Code wrote it.
    tool_use_id: Option<String>,
}

impl SubagentMeta {
    fn label(self) -> Option<String> {
        [self.description, self.name, self.agent_type]
            .into_iter()
            .flatten()
            .map(|s| s.trim().to_string())
            .find(|s| !s.is_empty())
    }
}

/// When the transcript file was created, capped by its mtime. The first line is no start time: a
/// forked subagent's transcript opens with a copy of the parent's history.
fn created_ms(path: &Path, mtime: u64) -> u64 {
    fs::metadata(path)
        .and_then(|meta| meta.created())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(mtime, |d| (d.as_millis() as u64).min(mtime))
}

fn subagent_records_sync(
    dir: &Path,
    since_ms: u64,
    live_after_ms: u64,
    cache: &Mutex<HashMap<PathBuf, HashMap<PathBuf, CachedRecord>>>,
) -> Vec<SubagentRecord> {
    let files = subagent_transcript_files(dir);
    if !files.iter().any(|(_, _, mtime)| *mtime >= live_after_ms) {
        if let Ok(mut records) = cache.lock() {
            records.remove(dir);
        }
        return Vec::new();
    }
    let known = cache
        .lock()
        .ok()
        .and_then(|records| records.get(dir).cloned())
        .unwrap_or_default();
    let mut fresh = HashMap::new();
    for (path, _, mtime) in files.into_iter().filter(|(_, _, mtime)| *mtime >= since_ms) {
        let meta_path = path.with_extension("meta.json");
        let meta_mtime_ms = fs::metadata(&meta_path).ok().map(|meta| mtime_ms(&meta));
        let entry = match known.get(&path) {
            Some(c) if c.mtime_ms == mtime && c.meta_mtime_ms == meta_mtime_ms => c.clone(),
            _ => CachedRecord {
                mtime_ms: mtime,
                meta_mtime_ms,
                record: read_subagent_record(&path, &meta_path, mtime),
            },
        };
        fresh.insert(path, entry);
    }
    let records = fresh.values().map(|c| c.record.clone()).collect();
    if let Ok(mut cached) = cache.lock() {
        cached.insert(dir.to_path_buf(), fresh);
    }
    records
}

fn read_subagent_record(path: &Path, meta_path: &Path, mtime: u64) -> SubagentRecord {
    let meta: SubagentMeta = fs::read(meta_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    SubagentRecord {
        agent_id: path
            .file_name()
            .and_then(|name| transcript_agent_id(&name.to_string_lossy()).map(str::to_string))
            .unwrap_or_default(),
        finished: meta.finished || meta.stopped_by_user == Some(true),
        label: meta.label(),
        started_ms: created_ms(path, mtime),
        last_write_ms: mtime,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jsonl::{last_user_or_assistant_event, transcript_title};
    use filetime::{set_file_mtime, FileTime};
    use zashiki_core::session_state::TranscriptKind;

    const CWD: &str = "/Users/test/workspace/org/repo";
    const PROJ_DIR: &str = "-Users-test-workspace-org-repo";
    const SID: &str = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";
    const BASE_SEC: u64 = 1_700_000_000;

    fn write_jsonl(root: &Path, sid: &str, content: &str, mtime_sec: u64) -> PathBuf {
        let dir = root.join(PROJ_DIR);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{sid}.jsonl"));
        fs::write(&path, content).unwrap();
        set_file_mtime(&path, FileTime::from_unix_time(mtime_sec as i64, 0)).unwrap();
        path
    }

    fn write_subagent(root: &Path, sid: &str, name: &str, mtime_sec: u64) {
        let dir = root.join(PROJ_DIR).join(sid).join("subagents");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, "{}\n").unwrap();
        set_file_mtime(&path, FileTime::from_unix_time(mtime_sec as i64, 0)).unwrap();
    }

    fn write_subagent_content(root: &Path, sid: &str, name: &str, content: &str) {
        write_subagent_at(root, sid, Path::new(name), content);
    }

    fn write_subagent_at(root: &Path, sid: &str, rel: &Path, content: &str) {
        let path = root.join(PROJ_DIR).join(sid).join("subagents").join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    /// One assistant reply spending `tokens`, as a subagent transcript line.
    fn agent_reply(tokens: u64) -> String {
        format!(
            "{{\"type\":\"assistant\",\"message\":{{\"usage\":{{\"input_tokens\":{tokens}}}}}}}\n"
        )
    }

    fn slices_path(root: &Path, sid: &str) -> PathBuf {
        root.join(PROJ_DIR).join(format!("{sid}.jsonl"))
    }

    #[tokio::test]
    async fn background_task_ids_reads_full_transcript() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"user\",\"toolUseResult\":{\"backgroundTaskId\":\"bush20ok3\"}}\n{\"type\":\"user\",\"message\":{\"content\":\"x\"}}\n{\"type\":\"user\",\"toolUseResult\":{\"backgroundTaskId\":\"b48tqxha9\"}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let ids = adapter.background_task_ids(CWD, SID).await;
        assert_eq!(
            ids,
            HashSet::from(["bush20ok3".to_string(), "b48tqxha9".to_string()])
        );
    }

    #[tokio::test]
    async fn background_tasks_resume_after_appended_lines_and_hold_a_partial_line() {
        let tmp = tempfile::tempdir().unwrap();
        let launch = "{\"type\":\"user\",\"toolUseResult\":{\"backgroundTaskId\":\"b1\"}}\n";
        let notice = "{\"type\":\"user\",\"message\":{\"content\":\"<task-notification><task-id>b1</task-id><status>completed</status><summary>completed (exit code 0)</summary></task-notification>\"}}\n";
        let path = write_jsonl(tmp.path(), SID, &format!("{launch}{}", &notice[..20]), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let first = adapter.background_tasks(CWD, SID).await;
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].end, None);

        std::fs::write(&path, format!("{launch}{notice}")).unwrap();
        let second = adapter.background_tasks(CWD, SID).await;
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].end.as_ref().map(|e| e.exit_code), Some(Some(0)));
    }

    #[tokio::test]
    async fn background_task_scans_of_sessions_no_longer_listed_are_dropped() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, "", BASE_SEC);
        write_jsonl(tmp.path(), "other-sid", "", BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        adapter.background_tasks(CWD, SID).await;
        adapter.background_tasks(CWD, "other-sid").await;
        adapter.keep_background_task_scans([(CWD, SID)]);
        let kept: Vec<PathBuf> = adapter.task_scans.lock().unwrap().keys().cloned().collect();
        assert_eq!(kept, vec![adapter.transcript_path(CWD, SID)]);
    }

    fn prompt_at(ts: &str, text: &str) -> String {
        format!("{{\"type\":\"user\",\"timestamp\":\"{ts}\",\"message\":{{\"content\":\"{text}\"}}}}\n")
    }

    #[tokio::test]
    async fn last_user_prompt_is_the_latest_prompt_and_ignores_tool_results() {
        let tmp = tempfile::tempdir().unwrap();
        let tool_result = "{\"type\":\"user\",\"timestamp\":\"2026-11-09T03:00:00Z\",\"message\":{\"content\":[{\"type\":\"tool_result\",\"content\":\"ok\"}]}}\n";
        let content = format!(
            "{}{}{tool_result}",
            prompt_at("2026-11-09T01:00:00Z", "first"),
            prompt_at("2026-11-09T02:00:00Z", "second"),
        );
        write_jsonl(tmp.path(), SID, &content, BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.last_user_prompt_ms(CWD, SID).await, Some(1_794_189_600_000));
    }

    #[tokio::test]
    async fn last_user_prompt_resumes_after_appended_lines_and_holds_a_partial_line() {
        let tmp = tempfile::tempdir().unwrap();
        let first = prompt_at("2026-11-09T01:00:00Z", "first");
        let second = prompt_at("2026-11-09T02:00:00Z", "second");
        let path = write_jsonl(tmp.path(), SID, &format!("{first}{}", &second[..30]), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.last_user_prompt_ms(CWD, SID).await, Some(1_794_186_000_000));

        std::fs::write(&path, format!("{first}{second}")).unwrap();
        assert_eq!(adapter.last_user_prompt_ms(CWD, SID).await, Some(1_794_189_600_000));
    }

    #[tokio::test]
    async fn last_user_prompt_of_a_missing_transcript_is_none() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.last_user_prompt_ms(CWD, SID).await, None);
    }

    #[tokio::test]
    async fn prompt_scans_of_sessions_no_longer_listed_are_dropped() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, "", BASE_SEC);
        write_jsonl(tmp.path(), "other-sid", "", BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        adapter.last_user_prompt_ms(CWD, SID).await;
        adapter.last_user_prompt_ms(CWD, "other-sid").await;
        adapter.keep_prompt_scans([(CWD, SID)]);
        let kept: Vec<PathBuf> = adapter.prompt_scans.lock().unwrap().keys().cloned().collect();
        assert_eq!(kept, vec![adapter.transcript_path(CWD, SID)]);
    }

    fn usage_reply_at(ts: &str, tokens: u64) -> String {
        format!(
            "{{\"type\":\"assistant\",\"timestamp\":\"{ts}\",\"message\":{{\"usage\":{{\"input_tokens\":{tokens}}}}}}}\n"
        )
    }

    fn compaction_at(ts: &str) -> String {
        format!("{{\"type\":\"system\",\"subtype\":\"compact_boundary\",\"timestamp\":\"{ts}\"}}\n")
    }

    fn task_launch(id: &str) -> String {
        format!("{{\"type\":\"user\",\"toolUseResult\":{{\"backgroundTaskId\":\"{id}\"}}}}\n")
    }

    #[tokio::test]
    async fn session_usage_resumes_after_appended_lines_and_matches_the_whole_transcript() {
        let tmp = tempfile::tempdir().unwrap();
        let lines = [
            prompt_at("2000-01-01T00:00:00Z", "go"),
            usage_reply_at("2000-01-01T00:00:05Z", 10),
            compaction_at("2000-01-01T01:00:00Z"),
            prompt_at("2000-01-01T01:00:10Z", "again"),
            usage_reply_at("2000-01-01T01:00:15Z", 7),
        ];
        let path = write_jsonl(tmp.path(), SID, "", BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let mut written = String::new();
        for line in &lines {
            written.push_str(line);
            fs::write(&path, &written).unwrap();
            assert_eq!(
                adapter.session_usage(CWD, SID).await,
                crate::jsonl::session_usage(&written),
            );
        }
        let u = adapter.session_usage(CWD, SID).await.unwrap();
        assert_eq!(u.session_tokens, 7);
        assert_eq!(u.before_compaction.unwrap().session_tokens, 10);
    }

    #[tokio::test]
    async fn session_usage_holds_a_partial_line_until_it_is_complete() {
        let tmp = tempfile::tempdir().unwrap();
        let first = usage_reply_at("2000-01-01T00:00:05Z", 10);
        let second = usage_reply_at("2000-01-01T00:00:06Z", 4);
        let path = write_jsonl(tmp.path(), SID, &format!("{first}{}", &second[..30]), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 10);

        fs::write(&path, format!("{first}{second}")).unwrap();
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 14);
    }

    #[tokio::test]
    async fn session_usage_reads_from_the_start_again_when_the_transcript_shrank() {
        let tmp = tempfile::tempdir().unwrap();
        let long = format!(
            "{}{}",
            usage_reply_at("2000-01-01T00:00:05Z", 10),
            usage_reply_at("2000-01-01T00:00:06Z", 20),
        );
        let path = write_jsonl(tmp.path(), SID, &long, BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 30);

        fs::write(&path, usage_reply_at("2000-01-01T00:00:07Z", 3)).unwrap();
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 3);
    }

    #[tokio::test]
    async fn session_usage_reads_from_the_start_again_when_the_transcript_was_replaced_by_a_longer_one() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_jsonl(tmp.path(), SID, &usage_reply_at("2000-01-01T00:00:05Z", 10), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 10);

        let replaced = format!(
            "{}{}",
            usage_reply_at("2000-01-01T00:00:05Z", 90),
            usage_reply_at("2000-01-01T00:00:06Z", 2),
        );
        fs::write(&path, &replaced).unwrap();
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 92);
    }

    #[tokio::test]
    async fn background_task_ids_resume_after_appended_lines_and_hold_a_partial_line() {
        let tmp = tempfile::tempdir().unwrap();
        let (first, second) = (task_launch("b1"), task_launch("b2"));
        let path = write_jsonl(tmp.path(), SID, &format!("{first}{}", &second[..20]), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.background_task_ids(CWD, SID).await, HashSet::from(["b1".to_string()]));

        fs::write(&path, format!("{first}{second}")).unwrap();
        assert_eq!(
            adapter.background_task_ids(CWD, SID).await,
            HashSet::from(["b1".to_string(), "b2".to_string()])
        );
    }

    #[tokio::test]
    async fn background_task_ids_read_from_the_start_again_when_the_transcript_was_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_jsonl(tmp.path(), SID, &task_launch("b1"), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.background_task_ids(CWD, SID).await, HashSet::from(["b1".to_string()]));

        fs::write(&path, format!("{}{}", task_launch("c1"), task_launch("c2"))).unwrap();
        assert_eq!(
            adapter.background_task_ids(CWD, SID).await,
            HashSet::from(["c1".to_string(), "c2".to_string()])
        );
    }

    #[tokio::test]
    async fn background_task_ids_read_from_the_start_again_when_a_rewrite_ends_its_prefix_with_the_same_empty_line() {
        let tmp = tempfile::tempdir().unwrap();
        let original = format!("{}\n", task_launch("b1"));
        let path = write_jsonl(tmp.path(), SID, &original, BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.background_task_ids(CWD, SID).await, HashSet::from(["b1".to_string()]));

        let replaced = format!("{}\n{}", task_launch("c1"), task_launch("c2"));
        assert_eq!(replaced.as_bytes()[original.len() - 1], b'\n');
        fs::write(&path, &replaced).unwrap();
        assert_eq!(
            adapter.background_task_ids(CWD, SID).await,
            HashSet::from(["c1".to_string(), "c2".to_string()])
        );
    }

    #[tokio::test]
    async fn status_scans_of_sessions_no_longer_listed_are_dropped() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, "", BASE_SEC);
        write_jsonl(tmp.path(), "other-sid", "", BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        for sid in [SID, "other-sid"] {
            adapter.session_usage(CWD, sid).await;
            adapter.background_task_ids(CWD, sid).await;
        }
        adapter.keep_status_scans([(CWD, SID)]);
        let expected = vec![adapter.transcript_path(CWD, SID)];
        let usage_kept: Vec<PathBuf> = adapter.usage_scans.lock().unwrap().keys().cloned().collect();
        let task_id_kept: Vec<PathBuf> = adapter.task_id_scans.lock().unwrap().keys().cloned().collect();
        assert_eq!(usage_kept, expected);
        assert_eq!(task_id_kept, expected);
    }

    fn link_line(url: &str) -> String {
        format!("{{\"type\":\"user\",\"message\":{{\"content\":\"{url}\"}}}}\n")
    }

    fn link_urls(links: &[crate::protocol::SessionLink]) -> Vec<&str> {
        links.iter().map(|l| l.url.as_str()).collect()
    }

    #[tokio::test]
    async fn session_links_reads_the_main_transcript_only() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, &link_line("https://example.com/main"), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &link_line("https://example.com/agent"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let links = adapter.session_links(CWD, SID).await;
        assert_eq!(link_urls(&links), vec!["https://example.com/main"]);
    }

    #[tokio::test]
    async fn session_links_of_a_missing_transcript_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.session_links(CWD, SID).await.is_empty());
    }

    #[tokio::test]
    async fn session_links_rereads_only_when_the_size_or_mtime_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        write_jsonl(tmp.path(), SID, &link_line("https://example.com/aaaa"), BASE_SEC);
        adapter.session_links(CWD, SID).await;

        write_jsonl(tmp.path(), SID, &link_line("https://example.com/bbbb"), BASE_SEC);
        let cached = adapter.session_links(CWD, SID).await;
        assert_eq!(link_urls(&cached), vec!["https://example.com/aaaa"]);

        write_jsonl(tmp.path(), SID, &link_line("https://example.com/bbbb"), BASE_SEC + 1);
        let touched = adapter.session_links(CWD, SID).await;
        assert_eq!(link_urls(&touched), vec!["https://example.com/bbbb"]);

        write_jsonl(tmp.path(), SID, &link_line("https://example.com/ccccc"), BASE_SEC + 1);
        let grown = adapter.session_links(CWD, SID).await;
        assert_eq!(link_urls(&grown), vec!["https://example.com/ccccc"]);
    }

    fn prompt_line(text: &str) -> String {
        format!(r#"{{"type":"user","uuid":"u","parentUuid":null,"message":{{"role":"user","content":"{text}"}}}}"#) + "\n"
    }

    fn conversation_texts(items: &[crate::protocol::ConversationItem]) -> Vec<&str> {
        items.iter().map(|i| i.text.as_str()).collect()
    }

    #[tokio::test]
    async fn the_conversation_is_read_again_only_when_the_size_or_mtime_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        write_jsonl(tmp.path(), SID, &prompt_line("aaaa"), BASE_SEC);
        adapter.conversation(CWD, SID).await;

        write_jsonl(tmp.path(), SID, &prompt_line("bbbb"), BASE_SEC);
        assert_eq!(conversation_texts(&adapter.conversation(CWD, SID).await), vec!["aaaa"]);

        write_jsonl(tmp.path(), SID, &prompt_line("bbbb"), BASE_SEC + 1);
        assert_eq!(conversation_texts(&adapter.conversation(CWD, SID).await), vec!["bbbb"]);
    }

    #[tokio::test]
    async fn the_conversation_of_a_missing_transcript_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.conversation(CWD, SID).await.is_empty());
    }

    #[tokio::test]
    async fn session_links_keeps_only_the_most_recently_read_transcripts() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let sids: Vec<String> = (0..=TRANSCRIPT_CACHE_CAPACITY).map(|i| format!("sid-{i}")).collect();
        for sid in &sids {
            write_jsonl(tmp.path(), sid, &link_line("https://example.com/x"), BASE_SEC);
        }
        for sid in &sids[..TRANSCRIPT_CACHE_CAPACITY] {
            adapter.session_links(CWD, sid).await;
        }
        adapter.session_links(CWD, &sids[0]).await;
        adapter.session_links(CWD, &sids[TRANSCRIPT_CACHE_CAPACITY]).await;

        let cache = &adapter.link_cache.lock().unwrap().entries;
        assert_eq!(cache.len(), TRANSCRIPT_CACHE_CAPACITY);
        assert!(cache.contains_key(&slices_path(tmp.path(), &sids[0])));
        assert!(!cache.contains_key(&slices_path(tmp.path(), &sids[1])));
        assert!(cache.contains_key(&slices_path(tmp.path(), &sids[TRANSCRIPT_CACHE_CAPACITY])));
    }

    #[tokio::test]
    async fn session_links_reads_a_transcript_cut_mid_character() {
        let tmp = tempfile::tempdir().unwrap();
        let mut bytes = link_line("https://example.com/ok").into_bytes();
        bytes.extend_from_slice(&"あ".as_bytes()[..2]);
        let dir = tmp.path().join(PROJ_DIR);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{SID}.jsonl")), bytes).unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let links = adapter.session_links(CWD, SID).await;
        assert_eq!(link_urls(&links), vec!["https://example.com/ok"]);
    }

    fn pasted_image_line(uuid: &str) -> String {
        format!(
            "{{\"type\":\"user\",\"uuid\":\"{uuid}\",\"imagePasteIds\":[1],\"message\":{{\"content\":[{{\"type\":\"image\",\"source\":{{\"type\":\"base64\",\"media_type\":\"image/png\",\"data\":\"iVBORw0KGgo=\"}}}}]}}}}\n"
        )
    }

    #[tokio::test]
    async fn session_images_read_the_main_transcript_only_and_serve_its_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, &pasted_image_line("u-main"), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &pasted_image_line("u-agent"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let keys: Vec<String> = adapter.session_images(CWD, SID).await.into_iter().map(|i| i.key).collect();
        assert_eq!(keys, vec!["u-main:0"]);
        assert_eq!(
            adapter.session_image(CWD, SID, "u-main:0").await,
            Some(("image/png".to_string(), b"\x89PNG\r\n\x1a\n".to_vec()))
        );
        assert_eq!(adapter.session_image(CWD, SID, "u-agent:0").await, None);
    }

    const PNG_BYTES: &[u8] = b"\x89PNG\r\n\x1a\n";

    fn png(bytes: Option<(String, Vec<u8>)>) -> Option<Vec<u8>> {
        bytes.filter(|(media_type, _)| media_type == "image/png").map(|(_, b)| b)
    }

    #[tokio::test]
    async fn a_listed_image_is_served_after_more_lines_are_appended() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_jsonl(tmp.path(), SID, &pasted_image_line("u1"), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_images(CWD, SID).await.len(), 1);
        append(&path, &pasted_image_line("u2"));
        append(&path, &link_line("https://example.com/later"));
        assert_eq!(png(adapter.session_image(CWD, SID, "u1:0").await).as_deref(), Some(PNG_BYTES));
        assert_eq!(png(adapter.session_image(CWD, SID, "u2:0").await).as_deref(), Some(PNG_BYTES));
    }

    #[tokio::test]
    async fn a_rewritten_transcript_is_indexed_again_instead_of_read_at_an_old_offset() {
        let tmp = tempfile::tempdir().unwrap();
        let (first, second) = (pasted_image_line("u1"), pasted_image_line("u2"));
        write_jsonl(tmp.path(), SID, &format!("{first}{second}"), BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_images(CWD, SID).await.len(), 2);
        write_jsonl(tmp.path(), SID, &format!("{second}{first}"), BASE_SEC);
        assert_eq!(png(adapter.session_image(CWD, SID, "u1:0").await).as_deref(), Some(PNG_BYTES));
        assert_eq!(png(adapter.session_image(CWD, SID, "u2:0").await).as_deref(), Some(PNG_BYTES));
        write_jsonl(tmp.path(), SID, &second, BASE_SEC + 1);
        assert_eq!(adapter.session_image(CWD, SID, "u1:0").await, None);
        assert_eq!(png(adapter.session_image(CWD, SID, "u2:0").await).as_deref(), Some(PNG_BYTES));
    }

    #[tokio::test]
    async fn session_images_of_a_missing_transcript_are_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.session_images(CWD, SID).await.is_empty());
        assert_eq!(adapter.session_image(CWD, SID, "u:0").await, None);
    }

    fn task_create_lines(call: &str, task_id: &str) -> String {
        format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"{call}\",\"name\":\"TaskCreate\",\"input\":{{\"subject\":\"Task {task_id}\"}}}}]}}}}\n\
             {{\"type\":\"user\",\"toolUseResult\":{{\"task\":{{\"id\":\"{task_id}\"}}}},\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{call}\",\"content\":\"ok\"}}]}}}}\n"
        )
    }

    #[tokio::test]
    async fn session_tasks_read_the_main_transcript_only_and_follow_it_as_it_grows() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_jsonl(tmp.path(), SID, &task_create_lines("c1", "1"), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &task_create_lines("c9", "9"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let ids = |tasks: Vec<SessionTask>| tasks.into_iter().map(|t| t.id).collect::<Vec<_>>();
        assert_eq!(ids(adapter.session_tasks(CWD, SID).await), vec!["1"]);
        append(&path, &task_create_lines("c2", "2"));
        assert_eq!(ids(adapter.session_tasks(CWD, SID).await), vec!["1", "2"]);
    }

    #[tokio::test]
    async fn session_tasks_of_a_missing_transcript_are_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.session_tasks(CWD, SID).await.is_empty());
    }

    fn prompt_history_line(sid: &str, timestamp: u64, number: u32, paste: &str) -> String {
        format!(
            "{{\"display\":\"[Pasted text #{number} +1 lines]\",\"pastedContents\":{{\"{number}\":{{\"id\":{number},\"type\":\"text\",{paste}}}}},\"timestamp\":{timestamp},\"sessionId\":\"{sid}\"}}\n"
        )
    }

    /// A Claude config directory holding `projects/`, `history.jsonl` and `paste-cache/`.
    fn claude_config_dir(history: &str) -> (tempfile::TempDir, ClaudeProjectsAdapter) {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("history.jsonl"), history).unwrap();
        fs::create_dir_all(tmp.path().join("paste-cache")).unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().join("projects"));
        (tmp, adapter)
    }

    fn pasted_keys(texts: &[PastedText]) -> Vec<&str> {
        texts.iter().map(|t| t.key.as_str()).collect()
    }

    #[tokio::test]
    async fn pasted_texts_are_read_inline_or_from_the_paste_cache() {
        let history = [
            prompt_history_line(SID, 100, 1, "\"content\":\"inline\\ntext\""),
            prompt_history_line(SID, 200, 2, "\"contentHash\":\"ab12\""),
            prompt_history_line(SID, 300, 3, "\"contentHash\":\"cd34\""),
            prompt_history_line("other", 400, 1, "\"content\":\"theirs\""),
        ]
        .concat();
        let (tmp, adapter) = claude_config_dir(&history);
        fs::write(tmp.path().join("paste-cache/ab12.txt"), "cached\ntext").unwrap();

        let texts = adapter.session_pasted_texts(SID).await;
        assert_eq!(pasted_keys(&texts), vec!["100:1", "200:2"]);
        assert_eq!(texts[1].preview, vec!["cached".to_string(), "text".to_string()]);
        assert_eq!(adapter.session_pasted_text(SID, "100:1").await.as_deref(), Some("inline\ntext"));
        assert_eq!(adapter.session_pasted_text(SID, "200:2").await.as_deref(), Some("cached\ntext"));
        assert_eq!(adapter.session_pasted_text(SID, "300:3").await, None);
        assert_eq!(adapter.session_pasted_text(SID, "400:1").await, None);
    }

    #[tokio::test]
    async fn pasted_texts_follow_the_prompt_history_as_it_grows_or_is_replaced() {
        let first = prompt_history_line(SID, 100, 1, "\"content\":\"one\"");
        let (tmp, adapter) = claude_config_dir(&first);
        let path = tmp.path().join("history.jsonl");
        assert_eq!(pasted_keys(&adapter.session_pasted_texts(SID).await), vec!["100:1"]);

        let second = prompt_history_line(SID, 200, 2, "\"content\":\"two\"");
        fs::write(&path, format!("{first}{second}")).unwrap();
        assert_eq!(pasted_keys(&adapter.session_pasted_texts(SID).await), vec!["100:1", "200:2"]);

        fs::write(&path, prompt_history_line(SID, 300, 1, "\"content\":\"new\"")).unwrap();
        assert_eq!(pasted_keys(&adapter.session_pasted_texts(SID).await), vec!["300:1"]);
    }

    #[tokio::test]
    async fn a_cached_paste_is_read_for_the_list_only_the_first_time() {
        let history = prompt_history_line(SID, 100, 1, "\"contentHash\":\"ab12\"");
        let (tmp, adapter) = claude_config_dir(&history);
        let cached = tmp.path().join("paste-cache/ab12.txt");
        fs::write(&cached, "first\nread").unwrap();
        assert_eq!(adapter.session_pasted_texts(SID).await[0].preview, vec!["first", "read"]);

        fs::write(&cached, "not\nread").unwrap();
        assert_eq!(adapter.session_pasted_texts(SID).await[0].preview, vec!["first", "read"]);
        assert_eq!(adapter.session_pasted_text(SID, "100:1").await.as_deref(), Some("not\nread"));

        fs::remove_file(&cached).unwrap();
        assert!(adapter.session_pasted_texts(SID).await.is_empty());
    }

    #[tokio::test]
    async fn pasted_texts_without_a_prompt_history_are_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().join("projects"));
        assert!(adapter.session_pasted_texts(SID).await.is_empty());
        assert_eq!(adapter.session_pasted_text(SID, "1:1").await, None);
    }

    fn read_line(path: &str) -> String {
        format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"t\",\"name\":\"Read\",\"input\":{{\"file_path\":\"{path}\"}}}}]}}}}\n"
        )
    }

    fn event_targets(events: &[crate::protocol::SessionEvent]) -> Vec<&str> {
        events.iter().filter_map(|e| e.target.as_deref()).collect()
    }

    #[tokio::test]
    async fn session_events_read_the_main_transcript_relative_to_its_cwd() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, &read_line(&format!("{CWD}/src/main.rs")), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &read_line("/agent"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let events = adapter.session_events(CWD, SID).await;
        assert_eq!(event_targets(&events), vec!["src/main.rs"]);
    }

    #[tokio::test]
    async fn session_events_of_a_missing_transcript_are_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.session_events(CWD, SID).await.is_empty());
    }

    #[tokio::test]
    async fn session_events_reread_only_when_the_size_or_mtime_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        write_jsonl(tmp.path(), SID, &read_line("/aaaa"), BASE_SEC);
        adapter.session_events(CWD, SID).await;

        write_jsonl(tmp.path(), SID, &read_line("/bbbb"), BASE_SEC);
        assert_eq!(event_targets(&adapter.session_events(CWD, SID).await), vec!["/aaaa"]);

        write_jsonl(tmp.path(), SID, &read_line("/bbbb"), BASE_SEC + 1);
        assert_eq!(event_targets(&adapter.session_events(CWD, SID).await), vec!["/bbbb"]);
    }

    fn agent_call_line(id: &str) -> String {
        format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"Agent\",\"input\":{{\"description\":\"Explore acme-api\"}}}}]}}}}\n"
        )
    }

    fn agent_result_line(id: &str, agent_id: &str) -> String {
        format!(
            "{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":\"done\"}}]}},\"toolUseResult\":{{\"agentId\":\"{agent_id}\"}}}}\n"
        )
    }

    fn agent_ids(events: &[crate::protocol::SessionEvent]) -> Vec<Option<&str>> {
        events.iter().map(|e| e.agent_id.as_deref()).collect()
    }

    #[tokio::test]
    async fn session_events_name_a_running_subagent_by_the_meta_that_names_its_call() {
        let tmp = tempfile::tempdir().unwrap();
        let transcript = [
            agent_call_line("t1"),
            agent_result_line("t1", "done1"),
            agent_call_line("t2"),
            agent_call_line("t3"),
        ]
        .concat();
        write_jsonl(tmp.path(), SID, &transcript, BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-done1.jsonl", "");
        write_subagent_content(tmp.path(), SID, "agent-done1.meta.json", r#"{"toolUseId":"t2"}"#);
        write_subagent_content(tmp.path(), SID, "agent-run2.jsonl", "");
        write_subagent_content(tmp.path(), SID, "agent-run2.meta.json", r#"{"toolUseId":"t2"}"#);
        write_subagent_content(tmp.path(), SID, "agent-nometa.jsonl", "");
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let events = adapter.session_events(CWD, SID).await;
        assert_eq!(agent_ids(&events), vec![Some("done1"), Some("run2"), None]);

        write_subagent_content(tmp.path(), SID, "agent-run3.jsonl", "");
        write_subagent_content(tmp.path(), SID, "agent-run3.meta.json", r#"{"toolUseId":"t3"}"#);
        let events = adapter.session_events(CWD, SID).await;
        assert_eq!(agent_ids(&events), vec![Some("done1"), Some("run2"), Some("run3")]);
    }

    #[tokio::test]
    async fn session_events_take_no_agent_from_a_transcript_whose_name_is_not_an_agent_id() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, &agent_call_line("t1"), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a.b.jsonl", "");
        write_subagent_content(tmp.path(), SID, "agent-a.b.meta.json", r#"{"toolUseId":"t1"}"#);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(agent_ids(&adapter.session_events(CWD, SID).await), vec![None]);
    }

    #[tokio::test]
    async fn subagent_events_read_the_agents_own_transcript_wherever_it_sits() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, &read_line("/session"), BASE_SEC);
        let sidechain_read = format!(
            "{{\"type\":\"assistant\",\"isSidechain\":true,\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"s\",\"name\":\"Read\",\"input\":{{\"file_path\":\"{CWD}/src/lib.rs\"}}}}]}}}}\n"
        );
        write_subagent_at(tmp.path(), SID, Path::new("nested/agent-a1.jsonl"), &sidechain_read);
        write_subagent_content(tmp.path(), SID, "agent-a2.jsonl", &read_line("/other"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let events = adapter.subagent_events(CWD, SID, "a1").await;
        assert_eq!(event_targets(&events), vec!["src/lib.rs"]);
        assert!(adapter.subagent_events(CWD, SID, "missing").await.is_empty());
    }

    #[tokio::test]
    async fn subagent_events_read_the_shallowest_transcript_of_the_agent_then_the_first_by_path() {
        let tmp = tempfile::tempdir().unwrap();
        write_subagent_at(tmp.path(), SID, Path::new("a/agent-x.jsonl"), &read_line("/a-x"));
        write_subagent_at(tmp.path(), SID, Path::new("b/agent-x.jsonl"), &read_line("/b-x"));
        write_subagent_at(tmp.path(), SID, Path::new("b/agent-y.jsonl"), &read_line("/b-y"));
        write_subagent_at(tmp.path(), SID, Path::new("a/c/agent-y.jsonl"), &read_line("/a-c-y"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(event_targets(&adapter.subagent_events(CWD, SID, "x").await), vec!["/a-x"]);
        assert_eq!(event_targets(&adapter.subagent_events(CWD, SID, "y").await), vec!["/b-y"]);
    }

    #[tokio::test]
    async fn subagent_events_never_link_a_forks_copy_of_its_own_call_to_itself() {
        let tmp = tempfile::tempdir().unwrap();
        write_subagent_content(tmp.path(), SID, "agent-fork1.jsonl", &agent_call_line("p1"));
        write_subagent_content(tmp.path(), SID, "agent-fork1.meta.json", r#"{"toolUseId":"p1"}"#);
        let copied_with_result = [agent_call_line("p2"), agent_result_line("p2", "fork2")].concat();
        write_subagent_content(tmp.path(), SID, "agent-fork2.jsonl", &copied_with_result);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(agent_ids(&adapter.subagent_events(CWD, SID, "fork1").await), vec![None]);
        assert_eq!(agent_ids(&adapter.subagent_events(CWD, SID, "fork2").await), vec![None]);
    }

    #[tokio::test]
    async fn subagent_events_name_the_agents_its_own_subagent_calls_started() {
        let tmp = tempfile::tempdir().unwrap();
        let transcript = [agent_call_line("c1"), agent_call_line("c2"), agent_result_line("c2", "inner2")].concat();
        write_subagent_content(tmp.path(), SID, "agent-outer.jsonl", &transcript);
        write_subagent_content(tmp.path(), SID, "agent-inner1.jsonl", "");
        write_subagent_content(tmp.path(), SID, "agent-inner1.meta.json", r#"{"toolUseId":"c1"}"#);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let events = adapter.subagent_events(CWD, SID, "outer").await;
        assert_eq!(agent_ids(&events), vec![Some("inner1"), Some("inner2")]);
    }

    #[tokio::test]
    async fn session_usage_reads_full_transcript_totals() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"user\",\"timestamp\":\"2000-01-01T00:00:00Z\",\"message\":{\"content\":\"go\"}}\n{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"content\":[],\"usage\":{\"input_tokens\":10,\"output_tokens\":5}}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let u = adapter.session_usage(CWD, SID).await.unwrap();
        assert_eq!(u.session_tokens, 15);
        assert_eq!(u.subagent_tokens, 0);
        assert_eq!(u.session_started_at_ms, 946_684_800_000);
    }

    /// A subagent's replies live in its own transcript, so its tokens reach the footer only through
    /// the `<sid>/subagents` directory — never through the session transcript's own totals.
    #[tokio::test]
    async fn session_usage_counts_every_subagent_transcript_apart_from_the_session() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"user\",\"timestamp\":\"2000-01-01T00:00:00Z\",\"message\":{\"content\":\"go\"}}\n{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"content\":[],\"usage\":{\"input_tokens\":10,\"output_tokens\":5}}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &agent_reply(700));
        write_subagent_content(tmp.path(), SID, "agent-a2.jsonl", &agent_reply(40));
        write_subagent_content(tmp.path(), SID, "agent-a1.meta.json", &agent_reply(999));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let u = adapter.session_usage(CWD, SID).await.unwrap();
        assert_eq!(u.subagent_tokens, 740);
        assert_eq!(u.session_tokens, 15);
    }

    /// A subagent that answered before the session was compacted counts toward the earlier totals.
    #[tokio::test]
    async fn session_usage_splits_subagent_tokens_at_the_compaction() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n{\"type\":\"system\",\"subtype\":\"compact_boundary\",\"timestamp\":\"2000-01-01T01:00:00Z\"}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        write_subagent_content(
            tmp.path(),
            SID,
            "agent-a1.jsonl",
            "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:30:00Z\",\"message\":{\"usage\":{\"input_tokens\":700}}}\n",
        );
        write_subagent_content(
            tmp.path(),
            SID,
            "agent-a2.jsonl",
            "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T01:30:00Z\",\"message\":{\"usage\":{\"input_tokens\":40}}}\n",
        );
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let u = adapter.session_usage(CWD, SID).await.unwrap();
        assert_eq!(u.subagent_tokens, 40);
        assert_eq!(u.session_tokens, 0);
        let before = u.before_compaction.unwrap();
        assert_eq!(before.subagent_tokens, 700);
        assert_eq!(before.session_tokens, 10);
    }

    /// A workflow parks its agents one directory deeper, under `workflows/<run>/`.
    #[tokio::test]
    async fn session_usage_counts_subagents_a_workflow_ran() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &agent_reply(700));
        write_subagent_at(
            tmp.path(),
            SID,
            Path::new("workflows/wf_1/agent-a2.jsonl"),
            &agent_reply(40),
        );
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(
            adapter
                .session_usage(CWD, SID)
                .await
                .unwrap()
                .subagent_tokens,
            740
        );
    }

    /// The poll can land mid-append, splitting a multi-byte character; the transcript still counts.
    #[tokio::test]
    async fn session_usage_counts_a_subagent_transcript_cut_mid_character() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        let dir = tmp.path().join(PROJ_DIR).join(SID).join("subagents");
        fs::create_dir_all(&dir).unwrap();
        let mut bytes = agent_reply(700).into_bytes();
        bytes.extend_from_slice(&"日本語".as_bytes()[..4]);
        fs::write(dir.join("agent-a1.jsonl"), bytes).unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(
            adapter
                .session_usage(CWD, SID)
                .await
                .unwrap()
                .subagent_tokens,
            700
        );
    }

    /// An unchanged transcript is not read again: the second poll answers from the first one's
    /// reading, which a file rewritten behind the adapter's back (same size, same mtime) exposes.
    #[tokio::test]
    async fn session_usage_rereads_only_subagent_transcripts_that_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n";
        write_jsonl(tmp.path(), SID, content, BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &agent_reply(700));
        let path = tmp
            .path()
            .join(PROJ_DIR)
            .join(SID)
            .join("subagents")
            .join("agent-a1.jsonl");
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(
            adapter
                .session_usage(CWD, SID)
                .await
                .unwrap()
                .subagent_tokens,
            700
        );

        let mtime = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, agent_reply(300)).unwrap();
        set_file_mtime(&path, FileTime::from_system_time(mtime)).unwrap();
        assert_eq!(
            adapter
                .session_usage(CWD, SID)
                .await
                .unwrap()
                .subagent_tokens,
            700
        );

        fs::write(&path, agent_reply(3000)).unwrap();
        assert_eq!(
            adapter
                .session_usage(CWD, SID)
                .await
                .unwrap()
                .subagent_tokens,
            3000
        );
    }

    /// The session transcript is appended to continuously, so a poll can read it mid-character.
    /// The footer keeps its reading rather than falling back to a row of dashes.
    #[tokio::test]
    async fn session_usage_reads_a_transcript_cut_mid_character() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"assistant\",\"timestamp\":\"2000-01-01T00:00:05Z\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n";
        let path = write_jsonl(tmp.path(), SID, content, BASE_SEC);
        let mut bytes = fs::read(&path).unwrap();
        bytes.extend_from_slice(&"日本語".as_bytes()[..4]);
        fs::write(&path, bytes).unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert_eq!(adapter.session_usage(CWD, SID).await.unwrap().session_tokens, 10);
    }

    #[test]
    fn callers_scanning_the_same_file_at_once_read_each_line_only_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Barrier;
        use std::time::Duration;

        const LINES: usize = 20;
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("history.jsonl");
        fs::write(&path, "line\n".repeat(LINES)).unwrap();
        let scans: ScanSlots<usize> = Mutex::default();
        let fed = AtomicUsize::new(0);
        let start = Barrier::new(2);
        let counts: Vec<Option<usize>> = std::thread::scope(|threads| {
            let callers: Vec<_> = (0..2)
                .map(|_| {
                    threads.spawn(|| {
                        start.wait();
                        let feed = |count: &mut usize, _: &str| {
                            fed.fetch_add(1, Ordering::SeqCst);
                            std::thread::sleep(Duration::from_millis(2));
                            *count += 1;
                        };
                        scan_appended_lines_sync(&path, &scans, feed, |count| *count)
                    })
                })
                .collect();
            callers.into_iter().map(|caller| caller.join().unwrap()).collect()
        });
        assert_eq!(counts, vec![Some(LINES), Some(LINES)]);
        assert_eq!(fed.load(Ordering::SeqCst), LINES);
    }

    #[test]
    fn subagent_totals_forget_a_directory_once_its_transcripts_are_gone() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("agent-a1.jsonl");
        fs::write(&path, agent_reply(700)).unwrap();
        let cache = Mutex::new(HashMap::new());
        assert_eq!(
            subagent_tokens_sync(tmp.path(), None, &cache).since_compaction,
            700
        );
        assert_eq!(cache.lock().unwrap().len(), 1);

        fs::remove_file(&path).unwrap();
        assert_eq!(
            subagent_tokens_sync(tmp.path(), None, &cache).since_compaction,
            0
        );
        assert!(cache.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn session_usage_missing_transcript_is_none() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.session_usage(CWD, SID).await.is_none());
    }

    #[tokio::test]
    async fn background_task_ids_missing_transcript_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.background_task_ids(CWD, SID).await.is_empty());
    }

    #[test]
    fn small_file_is_returned_whole_with_age() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(
            tmp.path(),
            SID,
            "{\"type\":\"user\",\"message\":{\"content\":\"最初の依頼\"}}\n",
            BASE_SEC,
        );
        let slices = read_slices_sync(
            &slices_path(tmp.path(), SID),
            64 * 1024,
            (BASE_SEC + 5) * 1000,
        )
        .unwrap();
        assert!(slices.head.contains("最初の依頼"));
        assert!(slices.tail.contains("最初の依頼"));
        assert_eq!(slices.mtime_age_sec, 5.0);
    }

    #[test]
    fn age_reflects_old_mtime() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, "{}\n", BASE_SEC);
        let slices = read_slices_sync(
            &slices_path(tmp.path(), SID),
            64 * 1024,
            (BASE_SEC + 120) * 1000,
        )
        .unwrap();
        assert_eq!(slices.mtime_age_sec, 120.0);
    }

    #[test]
    fn large_file_is_sliced_and_parses_with_shared_fns() {
        let tmp = tempfile::tempdir().unwrap();
        let first = "{\"type\":\"user\",\"message\":{\"content\":\"最初の依頼タイトル\"}}";
        let filler = format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"{}\"}}]}}}}",
            "x".repeat(200)
        );
        let last = "{\"type\":\"user\",\"message\":{\"content\":\"最後の依頼\"}}";
        let mut lines = vec![first.to_string()];
        for _ in 0..100 {
            lines.push(filler.clone());
        }
        lines.push(last.to_string());
        write_jsonl(
            tmp.path(),
            SID,
            &format!("{}\n", lines.join("\n")),
            BASE_SEC,
        );

        let slices =
            read_slices_sync(&slices_path(tmp.path(), SID), 4096, BASE_SEC * 1000).unwrap();
        assert_eq!(
            transcript_title(&slices.head, 30),
            Some(TranscriptTitle::TypedPrompt("最初の依頼タイトル".to_string()))
        );
        let ev = last_user_or_assistant_event(&slices.tail).expect("tail event");
        assert_eq!(ev.kind, TranscriptKind::User);
        assert!(!ev.interrupted);
    }

    fn read_title_once(path: &Path) -> Option<TranscriptTitle> {
        read_title_sync(path, 30, &Mutex::default())
    }

    fn append(path: &Path, text: &str) {
        let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
        std::io::Write::write_all(&mut file, text.as_bytes()).unwrap();
    }

    const AI_TITLE: &str = "{\"type\":\"ai-title\",\"aiTitle\":\"要約タイトル\"}\n";

    #[test]
    fn title_survives_a_first_line_larger_than_the_slice_cap() {
        let tmp = tempfile::tempdir().unwrap();
        let meta: String = (0..80)
            .map(|_| format!("{{\"type\":\"summary\",\"summary\":\"{}\"}}\n", "s".repeat(180)))
            .collect();
        let image = "A".repeat(200 * 1024);
        let first_user = format!(
            "{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"状態の正当性を確認\"}},{{\"type\":\"image\",\"source\":{{\"data\":\"{image}\"}}}}]}}}}"
        );
        let path = write_jsonl(tmp.path(), SID, &format!("{meta}{first_user}\n"), BASE_SEC);

        let head = read_slices_sync(&path, 64 * 1024, BASE_SEC * 1000)
            .unwrap()
            .head;
        assert_eq!(transcript_title(&head, 30), None);

        assert_eq!(
            read_title_once(&path),
            Some(TranscriptTitle::TypedPrompt("状態の正当性を確認".to_string()))
        );
    }

    #[tokio::test]
    async fn read_title_missing_transcript_is_none() {
        let tmp = tempfile::tempdir().unwrap();
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        assert!(adapter.read_title(CWD, SID, 30).await.is_none());
    }

    #[test]
    fn title_reads_past_an_empty_first_user_utterance() {
        let tmp = tempfile::tempdir().unwrap();
        let content = "{\"type\":\"summary\",\"summary\":\"s\"}\n{\"type\":\"user\",\"message\":{\"content\":\"\"}}\n{\"type\":\"user\",\"message\":{\"content\":\"後の依頼\"}}\n";
        let path = write_jsonl(tmp.path(), SID, content, BASE_SEC);
        assert_eq!(
            read_title_once(&path),
            Some(TranscriptTitle::TypedPrompt("後の依頼".to_string()))
        );
    }

    #[test]
    fn a_later_pass_reads_only_the_appended_lines_and_picks_up_the_ai_title() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_jsonl(
            tmp.path(),
            SID,
            "{\"type\":\"user\",\"message\":{\"content\":\"最初の依頼\"}}\n",
            BASE_SEC,
        );
        let scans = Mutex::default();
        assert_eq!(
            read_title_sync(&path, 30, &scans),
            Some(TranscriptTitle::TypedPrompt("最初の依頼".to_string()))
        );

        append(&path, AI_TITLE);
        assert_eq!(
            read_title_sync(&path, 30, &scans),
            Some(TranscriptTitle::Ai("要約タイトル".to_string()))
        );
        assert!(scans.lock().unwrap().is_empty(), "a settled transcript is not tracked any further");
    }

    #[test]
    fn a_line_still_being_written_is_read_once_it_is_complete() {
        let tmp = tempfile::tempdir().unwrap();
        let (written, rest) = AI_TITLE.split_at(20);
        let path = write_jsonl(tmp.path(), SID, written, BASE_SEC);
        let scans = Mutex::default();
        assert_eq!(read_title_sync(&path, 30, &scans), None);

        append(&path, rest);
        assert_eq!(
            read_title_sync(&path, 30, &scans),
            Some(TranscriptTitle::Ai("要約タイトル".to_string()))
        );
    }

    #[test]
    fn a_transcript_shorter_than_the_saved_offset_is_scanned_again_from_the_start() {
        let tmp = tempfile::tempdir().unwrap();
        let long_prompt = format!(
            "{{\"type\":\"user\",\"message\":{{\"content\":\"{}\"}}}}\n",
            "長".repeat(200)
        );
        let path = write_jsonl(tmp.path(), SID, &long_prompt, BASE_SEC);
        let scans = Mutex::default();
        read_title_sync(&path, 30, &scans);

        fs::write(&path, AI_TITLE).unwrap();
        assert_eq!(
            read_title_sync(&path, 30, &scans),
            Some(TranscriptTitle::Ai("要約タイトル".to_string()))
        );
    }

    #[test]
    fn missing_file_is_none() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read_slices_sync(
            &slices_path(tmp.path(), "ffffffff-0000-0000-0000-000000000000"),
            64 * 1024,
            BASE_SEC * 1000,
        )
        .is_none());
    }

    #[test]
    fn subagent_records_read_the_meta_and_mtime() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "33333333-2222-3333-4444-555555555555";
        write_subagent_content(
            tmp.path(),
            sid,
            "agent-aaa.jsonl",
            "{\"type\":\"user\",\"timestamp\":\"2023-11-14T22:13:00.000Z\"}\n{}\n",
        );
        write_subagent_content(
            tmp.path(),
            sid,
            "agent-aaa.meta.json",
            r#"{"agentType":"general-purpose","description":"Fix the tests","name":"fixer","finished":true}"#,
        );
        write_subagent_content(tmp.path(), sid, "agent-bbb.jsonl", "{}\n");
        write_subagent_content(
            tmp.path(),
            sid,
            "agent-bbb.meta.json",
            r#"{"agentType":"Explore","description":"  "}"#,
        );
        write_subagent_content(tmp.path(), sid, "agent-ccc.jsonl", "{}\n");
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        for (name, sec) in [("agent-aaa.jsonl", BASE_SEC), ("agent-bbb.jsonl", BASE_SEC - 60), ("agent-ccc.jsonl", BASE_SEC - 30)] {
            set_file_mtime(dir.join(name), FileTime::from_unix_time(sec as i64, 0)).unwrap();
        }
        let mut found = subagent_records_sync(&dir, 0, 0, &Mutex::default());
        found.sort_by_key(|r| std::cmp::Reverse(r.last_write_ms));
        assert_eq!(
            found,
            vec![
                SubagentRecord {
                    agent_id: "aaa".to_string(),
                    label: Some("Fix the tests".to_string()),
                    finished: true,
                    started_ms: BASE_SEC * 1000,
                    last_write_ms: BASE_SEC * 1000,
                },
                SubagentRecord {
                    agent_id: "ccc".to_string(),
                    label: None,
                    finished: false,
                    started_ms: (BASE_SEC - 30) * 1000,
                    last_write_ms: (BASE_SEC - 30) * 1000,
                },
                SubagentRecord {
                    agent_id: "bbb".to_string(),
                    label: Some("Explore".to_string()),
                    finished: false,
                    started_ms: (BASE_SEC - 60) * 1000,
                    last_write_ms: (BASE_SEC - 60) * 1000,
                },
            ]
        );
    }

    #[test]
    fn subagent_record_starts_when_its_file_was_created_not_at_its_first_line() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "55555555-2222-3333-4444-555555555555";
        let before_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        write_subagent_content(
            tmp.path(),
            sid,
            "agent-fork.jsonl",
            "{\"type\":\"user\",\"timestamp\":\"2023-11-14T22:13:00.000Z\"}\n",
        );
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        let path = dir.join("agent-fork.jsonl");
        if fs::metadata(&path).and_then(|m| m.created()).is_err() {
            return;
        }
        let later_sec = before_ms / 1000 + 600;
        set_file_mtime(&path, FileTime::from_unix_time(later_sec as i64, 0)).unwrap();
        let found = subagent_records_sync(&dir, 0, 0, &Mutex::default());
        assert!(found[0].started_ms + 2_000 >= before_ms, "{found:?}");
        assert!(found[0].started_ms < later_sec * 1000, "{found:?}");
    }

    /// A foreground agent is done once the session transcript holds its result, unless it wrote again
    /// after; an interrupted one is done by its metadata. Neither needs the server to have been up.
    #[tokio::test]
    async fn subagent_records_end_by_the_session_transcript_and_by_an_interrupt() {
        let tmp = tempfile::tempdir().unwrap();
        let result = |id: &str, at: &str| {
            format!("{{\"type\":\"user\",\"timestamp\":\"{at}\",\"toolUseResult\":{{\"status\":\"forked\",\"agentId\":\"{id}\"}}}}\n")
        };
        write_jsonl(
            tmp.path(),
            SID,
            &format!("{}{}", result("done", "2023-11-14T22:13:20Z"), result("again", "2023-11-14T22:11:20Z")),
            BASE_SEC,
        );
        for name in ["agent-done.jsonl", "agent-again.jsonl", "agent-stopped.jsonl", "agent-busy.jsonl"] {
            write_subagent(tmp.path(), SID, name, BASE_SEC);
        }
        let dir = tmp.path().join(PROJ_DIR).join(SID).join("subagents");
        fs::write(dir.join("agent-stopped.meta.json"), r#"{"stoppedByUser":true}"#).unwrap();
        let mut adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        adapter.now_ms = Box::new(|| BASE_SEC * 1000);
        let mut finished: Vec<(String, bool)> = adapter
            .subagent_records(CWD, SID, 0)
            .await
            .into_iter()
            .map(|r| (r.agent_id, r.finished))
            .collect();
        finished.sort();
        assert_eq!(
            finished,
            vec![
                ("again".to_string(), false),
                ("busy".to_string(), false),
                ("done".to_string(), true),
                ("stopped".to_string(), true),
            ]
        );
    }

    #[test]
    fn subagent_records_are_empty_when_none_was_written_within_the_live_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "66666666-2222-3333-4444-555555555555";
        write_subagent(tmp.path(), sid, "agent-old.jsonl", BASE_SEC - 3600);
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        assert!(subagent_records_sync(&dir, 0, (BASE_SEC - 60) * 1000, &Mutex::default()).is_empty());
    }

    #[test]
    fn subagent_meta_is_read_again_only_when_a_file_changed() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "77777777-2222-3333-4444-555555555555";
        write_subagent(tmp.path(), sid, "agent-aaa.jsonl", BASE_SEC);
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        let meta = dir.join("agent-aaa.meta.json");
        let write_meta = |content: &str, sec: u64| {
            fs::write(&meta, content).unwrap();
            set_file_mtime(&meta, FileTime::from_unix_time(sec as i64, 0)).unwrap();
        };
        let cache = Mutex::default();
        let read = || subagent_records_sync(&dir, 0, 0, &cache)[0].label.clone();
        write_meta(r#"{"description":"first"}"#, BASE_SEC);
        assert_eq!(read().as_deref(), Some("first"));
        write_meta(r#"{"description":"second"}"#, BASE_SEC);
        assert_eq!(read().as_deref(), Some("first"));
        write_meta(r#"{"description":"second"}"#, BASE_SEC + 1);
        assert_eq!(read().as_deref(), Some("second"));
    }

    #[test]
    fn subagent_records_skip_transcripts_unchanged_since() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "44444444-2222-3333-4444-555555555555";
        write_subagent(tmp.path(), sid, "agent-old.jsonl", BASE_SEC - 3600);
        write_subagent(tmp.path(), sid, "agent-new.jsonl", BASE_SEC);
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        let found = subagent_records_sync(&dir, (BASE_SEC - 60) * 1000, 0, &Mutex::default());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].last_write_ms, BASE_SEC * 1000);
    }

    #[test]
    fn subagent_transcripts_name_their_agent_and_mtime_age() {
        let tmp = tempfile::tempdir().unwrap();
        let sub_sid = "11111111-2222-3333-4444-555555555555";
        write_subagent(tmp.path(), sub_sid, "agent-aaa.jsonl", BASE_SEC);
        write_subagent(tmp.path(), sub_sid, "agent-bbb.jsonl", BASE_SEC - 120);
        let dir = tmp.path().join(PROJ_DIR).join(sub_sid).join("subagents");
        let mut found = subagent_transcripts_sync(&dir, BASE_SEC * 1000);
        found.sort_by(|a, b| a.age_sec.partial_cmp(&b.age_sec).unwrap());
        assert_eq!(
            found,
            vec![
                SubagentTranscript { agent_id: "aaa".to_string(), age_sec: 0.0 },
                SubagentTranscript { agent_id: "bbb".to_string(), age_sec: 120.0 },
            ]
        );
    }

    #[test]
    fn subagent_transcripts_ignore_non_agent_jsonl_files() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "22222222-2222-3333-4444-555555555555";
        write_subagent(tmp.path(), sid, "agent-aaa.jsonl", BASE_SEC);
        write_subagent(tmp.path(), sid, "agent-aaa.meta.json", BASE_SEC);
        write_subagent(tmp.path(), sid, "note.txt", BASE_SEC);
        let dir = tmp.path().join(PROJ_DIR).join(sid).join("subagents");
        let found = subagent_transcripts_sync(&dir, BASE_SEC * 1000);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].agent_id, "aaa");
    }

    #[test]
    fn subagent_transcripts_missing_dir_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp
            .path()
            .join(PROJ_DIR)
            .join("99999999-0000-0000-0000-000000000000")
            .join("subagents");
        assert!(subagent_transcripts_sync(&dir, BASE_SEC * 1000).is_empty());
    }

    #[tokio::test]
    async fn session_git_work_includes_the_directories_its_subagents_worked_in() {
        let tmp = tempfile::tempdir().unwrap();
        let line = |cwd: &str| format!("{{\"type\":\"user\",\"cwd\":\"{cwd}\",\"timestamp\":\"2026-01-02T03:04:05Z\"}}\n");
        write_jsonl(tmp.path(), SID, &line("/work/acme"), BASE_SEC);
        write_subagent_content(tmp.path(), SID, "agent-a1.jsonl", &line("/work/acme-wt"));
        write_subagent_at(tmp.path(), SID, Path::new("workflows/run-1/agent-a2.jsonl"), &line("/work/acme-wt2"));
        let adapter = ClaudeProjectsAdapter::new(tmp.path().to_path_buf());
        let mut dirs = adapter.session_git_work(CWD, SID).await.work_dirs;
        dirs[1..].sort();
        assert_eq!(dirs, ["/work/acme", "/work/acme-wt", "/work/acme-wt2"].map(PathBuf::from));
    }

    #[tokio::test]
    async fn adapter_reads_slices_through_async_wrapper() {
        let tmp = tempfile::tempdir().unwrap();
        write_jsonl(tmp.path(), SID, "{\"type\":\"user\"}\n", BASE_SEC);
        let adapter = ClaudeProjectsAdapter {
            root_dir: tmp.path().to_path_buf(),
            subagent_totals: SubagentTotals::default(),
            subagent_records: SubagentRecords::default(),
            title_scans: TitleScans::default(),
            task_scans: LineScans::default(),
            prompt_scans: LineScans::default(),
            usage_scans: LineScans::default(),
            task_id_scans: LineScans::default(),
            ended_agent_scans: LineScans::default(),
            prompt_history_scans: LineScans::default(),
            paste_summaries: PasteSummaries::default(),
            link_cache: TranscriptCache::default(),
            image_cache: TranscriptCache::default(),
            task_cache: TranscriptCache::default(),
            git_work_cache: TranscriptCache::default(),
            subagent_dirs_cache: TranscriptCache::default(),
            stats_cache: TranscriptCache::default(),
            conversation_cache: TranscriptCache::default(),
            max_slice_bytes: 64 * 1024,
            now_ms: Box::new(|| (BASE_SEC + 3) * 1000),
        };
        let slices = adapter.read_slices(CWD, SID).await.unwrap();
        assert_eq!(slices.mtime_age_sec, 3.0);
        assert!(adapter.subagent_transcripts(CWD, SID).await.is_empty());
    }
}
