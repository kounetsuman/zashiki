//! Claude transcript (jsonl) parser.
//! Since it involves JSON parsing, it lives in the server crate rather than core (which has zero dependencies).
//! File I/O is infra's responsibility; this module only receives content strings and parses them.

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use zashiki_core::session_state::{TranscriptEvent, TranscriptKind};

use crate::protocol::PendingPrompt;

/// Tail window of 50: still picks up user/assistant events even when noise like attachment/ai-title fills the end.
const LAST_EVENT_TAIL_LINES: usize = 50;

const INTERRUPT_MARKER: &str = "[Request interrupted by user]";
/// Also covers the `[Request interrupted by user for tool use]` variant.
const INTERRUPT_MARKER_PREFIX: &str = "[Request interrupted by user";

/// Extracts text from message.content (arrays join only text elements with spaces; strings pass through as-is).
fn text_of_content(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(|c| {
                if c.get("type").and_then(Value::as_str) == Some("text") {
                    c.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// Parses a single line as a JSON object (broken lines or non-objects return None).
fn parse_line(line: &str) -> Option<Value> {
    match serde_json::from_str::<Value>(line) {
        Ok(v) if v.is_object() => Some(v),
        _ => None,
    }
}

/// event.message.content (None if there is no message).
fn content_of(event: &Value) -> Option<&Value> {
    let message = event.get("message")?;
    if message.is_object() {
        message.get("content")
    } else {
        None
    }
}

/// The single trailing user/assistant event of the transcript (None if there is none).
/// interrupted = the body text contains the interruption marker (does not look inside tool_result).
pub fn last_user_or_assistant_event(jsonl_tail: &str) -> Option<TranscriptEvent> {
    let lines: Vec<&str> = jsonl_tail.split('\n').filter(|l| !l.is_empty()).collect();
    let start = lines.len().saturating_sub(LAST_EVENT_TAIL_LINES);
    for line in lines[start..].iter().rev() {
        let Some(event) = parse_line(line) else {
            continue;
        };
        let kind = match event.get("type").and_then(Value::as_str) {
            Some("user") => TranscriptKind::User,
            Some("assistant") => TranscriptKind::Assistant,
            _ => continue,
        };
        let text = content_of(&event).map(text_of_content).unwrap_or_default();
        return Some(TranscriptEvent {
            kind,
            interrupted: text.contains(INTERRUPT_MARKER),
        });
    }
    None
}

/// The longest command, path or question kept for the session info pane, in characters.
const PENDING_TEXT_MAX_CHARS: usize = 200;

/// Tools whose call stays without a result while it runs, not while it waits on the user: a
/// foreground subagent, or a wait on a background task.
const RUNNING_WITHOUT_RESULT: [&str; 4] = ["Agent", "Task", "TaskOutput", "Monitor"];

/// The oldest tool call since the user's last prompt that has no result yet, as what it waits on:
/// the question an `AskUserQuestion` asks, or else an approval of the tool with what it would act
/// on. Claude Code asks about parallel calls in order, so the oldest is the one on screen; a call
/// left without a result before the last prompt (the session was killed while asking) is not.
/// Paths under `cwd` are shown relative to it. None when every such call has its result.
pub fn pending_prompt(jsonl_tail: &str, cwd: &str) -> Option<PendingPrompt> {
    let mut calls: Vec<(String, String, Value)> = Vec::new();
    let mut answered: std::collections::HashSet<String> = std::collections::HashSet::new();
    for event in jsonl_tail.split('\n').filter_map(parse_line) {
        if event.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if is_user_sent_prompt(&event) {
            calls.clear();
            continue;
        }
        let Some(Value::Array(blocks)) = content_of(&event) else {
            continue;
        };
        for block in blocks {
            let id = |key: &str| block.get(key).and_then(Value::as_str).map(str::to_string);
            match block.get("type").and_then(Value::as_str) {
                Some("tool_use") => {
                    if let (Some(id), Some(name)) = (id("id"), id("name")) {
                        calls.push((id, name, block.get("input").cloned().unwrap_or(Value::Null)));
                    }
                }
                Some("tool_result") => {
                    answered.extend(id("tool_use_id"));
                }
                _ => {}
            }
        }
    }
    let (_, name, input) = calls.into_iter().find(|(id, name, _)| {
        !answered.contains(id) && !RUNNING_WITHOUT_RESULT.contains(&name.as_str())
    })?;
    let text = |pointer: &str| {
        input
            .pointer(pointer)
            .and_then(Value::as_str)
            .map(|s| s.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(PENDING_TEXT_MAX_CHARS).collect::<String>())
    };
    if name == "AskUserQuestion" {
        if let Some(question) = text("/questions/0/question") {
            return Some(PendingPrompt::Question { text: question });
        }
    }
    let path = |pointer: &str| text(pointer).map(|p| relative_to(&p, cwd));
    let target = match name.as_str() {
        "Bash" => text("/command"),
        "Edit" | "MultiEdit" | "Write" | "Read" => path("/file_path"),
        "NotebookEdit" => path("/notebook_path"),
        "WebFetch" => text("/url"),
        "WebSearch" => text("/query"),
        "Glob" | "Grep" => text("/pattern"),
        "Skill" => text("/skill"),
        _ => None,
    };
    Some(PendingPrompt::Approval { tool: name, target })
}

fn relative_to(path: &str, cwd: &str) -> String {
    path.strip_prefix(cwd.trim_end_matches('/'))
        .and_then(|rest| rest.strip_prefix('/'))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(path)
        .to_string()
}

/// Whether the transcript tail shows a pending self-paced `/loop` wakeup: the newest turn boundary
/// is a `ScheduleWakeup`, not yet superseded by a human prompt or a fired wakeup. Between iterations
/// the pane looks identical to a completed session, so the poller uses this to keep it off the
/// "completed" read. See the tests for the boundary cases.
pub fn loop_wakeup_pending(jsonl_tail: &str) -> bool {
    let lines: Vec<&str> = jsonl_tail.split('\n').filter(|l| !l.is_empty()).collect();
    let start = lines.len().saturating_sub(LAST_EVENT_TAIL_LINES);
    for line in lines[start..].iter().rev() {
        let Some(event) = parse_line(line) else {
            continue;
        };
        if let Some(pending) = classify_loop_boundary(&event) {
            return pending;
        }
    }
    false
}

/// Classifies an event as a loop turn boundary: `Some(true)` schedules a wakeup, `Some(false)` ends
/// the loop (human prompt or fired wakeup), `None` is noise the scan skips.
fn classify_loop_boundary(event: &Value) -> Option<bool> {
    match event.get("type").and_then(Value::as_str) {
        Some("assistant") if has_schedule_wakeup(event) => Some(true),
        Some("user") if is_human_prompt(event) => Some(false),
        Some("system")
            if event.get("subtype").and_then(Value::as_str) == Some("scheduled_task_fire") =>
        {
            Some(false)
        }
        _ => None,
    }
}

/// Whether an assistant message carries a `ScheduleWakeup` tool_use block.
fn has_schedule_wakeup(event: &Value) -> bool {
    let Some(Value::Array(blocks)) = content_of(event) else {
        return false;
    };
    blocks.iter().any(|b| {
        b.get("type").and_then(Value::as_str) == Some("tool_use")
            && b.get("name").and_then(Value::as_str) == Some("ScheduleWakeup")
    })
}

/// Strips meta tags emitted when running skills/slash commands (command-name keeps its inner /foo),
/// along with whole local-command and `!` shell blocks, whose output may itself contain `<`.
/// The opening and closing block tags match independently.
pub(crate) fn strip_command_tags(text: &str) -> String {
    static COMMAND_ARGS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"<command-args>[^<]*</command-args>").unwrap());
    static COMMAND_MESSAGE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"<command-message>[^<]*</command-message>").unwrap());
    static LOCAL_COMMAND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?s)<(?:local-command|bash)-(?:caveat|input|stdout|stderr)>.*?</(?:local-command|bash)-(?:caveat|input|stdout|stderr)>")
            .unwrap()
    });
    static COMMAND_NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"</?command-name>").unwrap());

    let t = COMMAND_ARGS.replace_all(text, "");
    let t = COMMAND_MESSAGE.replace_all(&t, "");
    let t = LOCAL_COMMAND.replace_all(&t, "");
    COMMAND_NAME.replace_all(&t, "").into_owned()
}

/// A session title read from a transcript. `Ai` is the title Claude Code writes once it has summarized
/// the conversation and never changes afterwards; the others stand in until it appears.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptTitle {
    Ai(String),
    TypedPrompt(String),
    CommandPrompt(String),
}

impl TranscriptTitle {
    pub fn into_text(self) -> String {
        match self {
            TranscriptTitle::Ai(t) | TranscriptTitle::TypedPrompt(t) | TranscriptTitle::CommandPrompt(t) => t,
        }
    }
}

/// Collects title candidates from transcript lines fed in file order, so a reader can feed only the
/// lines appended since its last pass.
#[derive(Debug)]
pub struct TitleScan {
    max_chars: usize,
    ai: Option<String>,
    typed_prompt: Option<String>,
    command_prompt: Option<String>,
}

impl TitleScan {
    pub fn new(max_chars: usize) -> Self {
        Self {
            max_chars,
            ai: None,
            typed_prompt: None,
            command_prompt: None,
        }
    }

    /// Whether the final title has been seen, after which further lines change nothing.
    pub fn is_settled(&self) -> bool {
        self.ai.is_some()
    }

    pub fn feed(&mut self, line: &str) {
        if self.is_settled() {
            return;
        }
        if let Some(title) = ai_line_title(line) {
            self.ai = Some(title);
            return;
        }
        if self.typed_prompt.is_some() {
            return;
        }
        if let Some((title, is_command)) = prompt_line_title(line, self.max_chars) {
            if !is_command {
                self.typed_prompt = Some(title);
            } else if self.command_prompt.is_none() {
                self.command_prompt = Some(title);
            }
        }
    }

    pub fn title(&self) -> Option<TranscriptTitle> {
        let ai = self.ai.clone().map(TranscriptTitle::Ai);
        ai.or_else(|| self.typed_prompt.clone().map(TranscriptTitle::TypedPrompt))
            .or_else(|| self.command_prompt.clone().map(TranscriptTitle::CommandPrompt))
    }
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn ai_line_title(line: &str) -> Option<String> {
    if !line.contains(r#""type":"ai-title""#) {
        return None;
    }
    let event = parse_line(line)?;
    if event.get("type").and_then(Value::as_str) != Some("ai-title") {
        return None;
    }
    let title = collapse_whitespace(event.get("aiTitle").and_then(Value::as_str)?);
    (!title.is_empty()).then_some(title)
}

/// The title of a prompt the user sent, with whether it was a bare slash command. Prompts that strip
/// to nothing have no title.
fn prompt_line_title(line: &str, max_chars: usize) -> Option<(String, bool)> {
    if !line.contains(r#""type":"user""#) {
        return None;
    }
    let event = parse_line(line)?;
    if !is_user_sent_prompt(&event) {
        return None;
    }
    let raw = content_of(&event).map(text_of_content).unwrap_or_default();
    let raw = raw.trim_start();
    if raw.starts_with(INTERRUPT_MARKER_PREFIX) {
        return None;
    }
    let title = collapse_whitespace(&strip_command_tags(raw));
    if title.is_empty() {
        return None;
    }
    let is_command = raw.starts_with("<command-name>") || raw.starts_with("<command-message>");
    Some((title.chars().take(max_chars).collect(), is_command))
}

/// The session title of a whole transcript (or any prefix of one).
#[cfg(test)]
pub fn transcript_title(jsonl: &str, max_chars: usize) -> Option<TranscriptTitle> {
    let mut scan = TitleScan::new(max_chars);
    jsonl.split('\n').for_each(|line| scan.feed(line));
    scan.title()
}

/// The epoch ms of a transcript line that is a prompt the user sent.
pub fn user_prompt_ms(line: &str) -> Option<u64> {
    if !line.contains(r#""type":"user""#) {
        return None;
    }
    let event = parse_line(line)?;
    if !is_user_sent_prompt(&event) {
        return None;
    }
    parse_iso8601_ms(event.get("timestamp")?.as_str()?)
}

/// cwd -> the project directory name under ~/.claude/projects (replaces `/` with `-`).
pub fn claude_project_dir_name(cwd: &str) -> String {
    cwd.replace('/', "-")
}

/// Token/timing rollup for a session's transcript (the material for the session status footer).
/// `turn` counts from the most recent human prompt; `session` counts from the most recent compaction,
/// or the whole transcript when it was never compacted.
/// `*_at_ms` are epoch-ms starting points (the client renders live elapsed as `now - start`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionUsageData {
    pub turn_tokens: u64,
    pub session_tokens: u64,
    /// Tokens this session's subagents spent. They write to their own transcripts under
    /// `<sid>/subagents/` rather than the session transcript, so [`session_usage`] leaves this at 0
    /// and the projects adapter fills it from those files; `session_tokens` never includes it.
    pub subagent_tokens: u64,
    pub turn_started_at_ms: u64,
    pub session_started_at_ms: u64,
    /// Everything counted before the most recent compaction; None when the transcript was never compacted.
    pub before_compaction: Option<BeforeCompaction>,
    /// Model id of the newest main-session assistant reply (the model that answered); None until one
    /// exists. See [`main_session_model`] for why sidechain and synthetic replies are excluded.
    pub model: Option<String>,
    /// Epoch-ms of that reply, so the reading can be weighed against Claude Code's statusLine report.
    /// None when the reply carried no parseable timestamp.
    pub model_at_ms: Option<u64>,
    /// Epoch-ms of the newest prompt the user sent. Unlike `turn_started_at_ms`, a background task
    /// notice or a meta line does not move it.
    pub last_prompt_at_ms: Option<u64>,
}

/// The session's totals from its first line up to its most recent compaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BeforeCompaction {
    pub session_tokens: u64,
    /// Left at 0 by [`session_usage`] and filled by the projects adapter, like
    /// [`SessionUsageData::subagent_tokens`].
    pub subagent_tokens: u64,
    pub started_at_ms: u64,
    pub compacted_at_ms: u64,
}

/// A subagent transcript's tokens, split at the session's most recent compaction.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SubagentTokens {
    pub before_compaction: u64,
    pub since_compaction: u64,
}

const SYNTHETIC_MODEL: &str = "<synthetic>";

/// The `message.model` of a main-session assistant reply, or None for sidechain replies, the
/// `<synthetic>` sentinel, or a missing/blank id.
fn main_session_model(event: &Value) -> Option<String> {
    if event.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let model = event.get("message")?.get("model")?.as_str()?;
    if model.is_empty() || model == SYNTHETIC_MODEL {
        return None;
    }
    Some(model.to_string())
}

/// Counts each assistant reply once while walking a transcript.
///
/// Claude Code writes one reply as several lines — its thinking, each tool call, its text — and every
/// one of them repeats that reply's `message.id` and its `usage` as written so far. Adding the lines
/// up would charge a reply once per content block, so a reply contributes its first reading and then
/// only what a later line grew it by. A line without an id stands on its own. A transcript that
/// replays lines it already holds can report a reply below its own high-water mark, which is why the
/// mark only ever rises: otherwise the dip would be charged again on the way back up.
#[derive(Clone, Default)]
struct ReplyUsage {
    counted: HashMap<String, u64>,
}

impl ReplyUsage {
    /// What this assistant event adds to a running total (0 when it carries no usage).
    fn add(&mut self, event: &Value) -> u64 {
        let Some(message) = event.get("message") else {
            return 0;
        };
        let Some(total) = message.get("usage").map(usage_total) else {
            return 0;
        };
        let Some(id) = message.get("id").and_then(Value::as_str) else {
            return total;
        };
        let counted = self.counted.entry(id.to_string()).or_default();
        let growth = total.saturating_sub(*counted);
        *counted = (*counted).max(total);
        growth
    }
}

/// Sum of the tokens the API touched for one assistant response
/// (input + cache_creation + cache_read + output).
fn usage_total(usage: &Value) -> u64 {
    const KEYS: [&str; 4] = [
        "input_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
        "output_tokens",
    ];
    KEYS.iter()
        .map(|k| usage.get(*k).and_then(Value::as_u64).unwrap_or(0))
        .sum()
}

/// A human-typed user line (the boundary of a "turn"): a `user` event whose content is not solely
/// tool_result output (string content is always human; an array counts unless it holds a tool_result block).
fn is_human_prompt(event: &Value) -> bool {
    if event.get("type").and_then(Value::as_str) != Some("user") {
        return false;
    }
    match content_of(event) {
        Some(Value::String(_)) => true,
        Some(Value::Array(blocks)) => !blocks
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")),
        _ => true,
    }
}

/// Whether a user event is a prompt the user sent, not a record Claude Code wrote on its own: a meta
/// entry, tool results, the compaction summary, a background task notice, a non-human origin, or the
/// output of a `!` shell or slash command.
fn is_user_sent_prompt(event: &Value) -> bool {
    let flagged = |key: &str| event.get(key).and_then(Value::as_bool) == Some(true);
    let human_origin = event
        .pointer("/origin/kind")
        .and_then(Value::as_str)
        .is_none_or(|kind| kind == "human");
    is_human_prompt(event)
        && human_origin
        && !flagged("isMeta")
        && !flagged("isCompactSummary")
        && content_of(event).is_some_and(holds_user_writing)
}

/// Whether content carries an image or text outside command output blocks and task notices.
fn holds_user_writing(content: &Value) -> bool {
    static NOT_WRITTEN_BY_USER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?s)<(?:local-command|bash)-(?:caveat|stdout|stderr)>.*?</(?:local-command|bash)-(?:caveat|stdout|stderr)>|<task-notification>.*?</task-notification>")
            .unwrap()
    });
    let has_image = content.as_array().is_some_and(|blocks| {
        blocks
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("image"))
    });
    has_image
        || !NOT_WRITTEN_BY_USER
            .replace_all(&text_of_content(content), "")
            .trim()
            .is_empty()
}

/// The text of a user message that is a background task notice (how older Claude Code delivers it).
pub(crate) fn task_notification_message(event: &Value) -> Option<&str> {
    let text = content_of(event)?.as_str()?;
    (event.get("type").and_then(Value::as_str) == Some("user")
        && text.trim_start().starts_with("<task-notification>"))
    .then_some(text)
}

/// Parses Claude's transcript timestamp (`YYYY-MM-DDTHH:MM:SS[.fff]Z`, always UTC) to epoch ms.
/// Dependency-free (no chrono): fixed-layout digits plus the civil-days formula. Fractional seconds
/// and a trailing `Z` are optional; any offset other than `Z` is read as the same wall clock in UTC.
pub(crate) fn parse_iso8601_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> {
        let mut v: i64 = 0;
        for &c in &b[from..to] {
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + i64::from(c - b'0');
        }
        Some(v)
    };
    let year = num(0, 4)?;
    let month = num(5, 7)?;
    let day = num(8, 10)?;
    let hour = num(11, 13)?;
    let min = num(14, 16)?;
    let sec = num(17, 19)?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut ms: i64 = 0;
    if b.get(19) == Some(&b'.') {
        let mut i = 20;
        let mut frac = 0i64;
        let mut digits = 0;
        while i < b.len() && b[i].is_ascii_digit() && digits < 3 {
            frac = frac * 10 + i64::from(b[i] - b'0');
            digits += 1;
            i += 1;
        }
        for _ in digits..3 {
            frac *= 10;
        }
        ms = frac;
    }
    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3_600 + min * 60 + sec;
    u64::try_from(secs * 1_000 + ms).ok()
}

/// Days since the Unix epoch for a proleptic-Gregorian date (Howard Hinnant's `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Timestamp of a `/compact` (manual or automatic) boundary line. Claude Code keeps appending to the
/// same transcript after compacting, so this line is the only mark of where the new context begins.
fn compaction_at_ms(event: &Value) -> Option<u64> {
    if event.get("type").and_then(Value::as_str) != Some("system")
        || event.get("subtype").and_then(Value::as_str) != Some("compact_boundary")
    {
        return None;
    }
    event
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(parse_iso8601_ms)
}

/// Per-turn / per-session token totals and their starting timestamps, folded over transcript lines fed
/// in file order, so a reader can feed only the lines appended since its last pass.
/// A turn boundary (`is_human_prompt`) resets the turn total and moves the turn start. A compaction
/// boundary resets both the turn and the session, carrying the session's totals into `before_compaction`.
#[derive(Clone, Default)]
pub struct SessionUsageScan {
    session_tokens: u64,
    turn_tokens: u64,
    first_event_at_ms: Option<u64>,
    turn_started_at_ms: Option<u64>,
    last_prompt_at_ms: Option<u64>,
    model: Option<String>,
    model_at_ms: Option<u64>,
    before_compaction: Option<BeforeCompaction>,
    /// Kept across a compaction, so a reply whose lines reappear after the boundary is not charged twice.
    session_replies: ReplyUsage,
    /// A turn counts its replies on its own: Claude Code can inject a user line into the middle of a
    /// reply, and the turn that starts there must still be charged for the rest of that reply.
    turn_replies: ReplyUsage,
}

impl SessionUsageScan {
    pub fn feed(&mut self, line: &str) {
        if !(line.contains("\"type\":\"user\"")
            || line.contains("\"type\":\"assistant\"")
            || line.contains("\"compact_boundary\""))
        {
            return;
        }
        let Some(event) = parse_line(line) else {
            return;
        };
        if let Some(compacted_at_ms) = compaction_at_ms(&event) {
            let earlier = self.before_compaction.map_or(0, |b| b.session_tokens);
            let started_at_ms = self
                .before_compaction
                .map(|b| b.started_at_ms)
                .or(self.first_event_at_ms)
                .unwrap_or(compacted_at_ms);
            self.before_compaction = Some(BeforeCompaction {
                session_tokens: earlier + self.session_tokens,
                subagent_tokens: 0,
                started_at_ms,
                compacted_at_ms,
            });
            self.session_tokens = 0;
            self.turn_tokens = 0;
            self.turn_replies = self.session_replies.clone();
            self.turn_started_at_ms = None;
            return;
        }
        let kind = event.get("type").and_then(Value::as_str);
        if kind != Some("user") && kind != Some("assistant") {
            return;
        }
        let ts = event
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_iso8601_ms);
        if let Some(ts) = ts {
            self.first_event_at_ms.get_or_insert(ts);
        }
        if is_human_prompt(&event) {
            if is_user_sent_prompt(&event) {
                self.last_prompt_at_ms = self.last_prompt_at_ms.max(ts);
            }
            self.turn_tokens = 0;
            self.turn_replies = ReplyUsage::default();
            if let Some(ts) = ts {
                let compacted_at_ms = self.before_compaction.map_or(0, |b| b.compacted_at_ms);
                self.turn_started_at_ms = Some(ts.max(compacted_at_ms));
            }
            return;
        }
        if kind == Some("assistant") {
            self.session_tokens += self.session_replies.add(&event);
            self.turn_tokens += self.turn_replies.add(&event);
            if let Some(m) = main_session_model(&event) {
                self.model = Some(m);
                self.model_at_ms = ts;
            }
        }
    }

    /// The totals of every line fed so far. None when no user/assistant event carried a parseable
    /// timestamp (nothing to anchor elapsed on).
    pub fn usage(&self) -> Option<SessionUsageData> {
        let session_started_at_ms = match self.before_compaction {
            Some(b) => b.compacted_at_ms,
            None => self.first_event_at_ms?,
        };
        Some(SessionUsageData {
            turn_tokens: self.turn_tokens,
            session_tokens: self.session_tokens,
            subagent_tokens: 0,
            turn_started_at_ms: self.turn_started_at_ms.unwrap_or(session_started_at_ms),
            session_started_at_ms,
            before_compaction: self.before_compaction,
            model: self.model.clone(),
            model_at_ms: self.model_at_ms,
            last_prompt_at_ms: self.last_prompt_at_ms,
        })
    }
}

/// [`SessionUsageScan`] over a whole transcript.
pub fn session_usage(content: &str) -> Option<SessionUsageData> {
    let mut scan = SessionUsageScan::default();
    for line in content.split('\n') {
        scan.feed(line);
    }
    scan.usage()
}

/// Sum of the tokens the API touched across one subagent transcript's assistant replies, split at
/// `compacted_at_ms` (all of it is `since_compaction` when None). A reply without a parseable timestamp
/// is counted as `since_compaction`.
/// Turn boundaries do not apply: a subagent runs to completion inside the turn that spawned it.
pub fn subagent_tokens(content: &str, compacted_at_ms: Option<u64>) -> SubagentTokens {
    let mut replies = ReplyUsage::default();
    let mut tokens = SubagentTokens::default();
    for event in content
        .split('\n')
        .filter(|line| line.contains("\"type\":\"assistant\""))
        .filter_map(parse_line)
        .filter(|event| event.get("type").and_then(Value::as_str) == Some("assistant"))
    {
        let added = replies.add(&event);
        let at_ms = event
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_iso8601_ms);
        match (at_ms, compacted_at_ms) {
            (Some(at), Some(boundary)) if at < boundary => tokens.before_compaction += added,
            _ => tokens.since_compaction += added,
        }
    }
    tokens
}

/// The background shell launch ID (`toolUseResult.backgroundTaskId`) a transcript line records
/// (present only for Bash run_in_background, not for foreground). Only candidate lines are
/// JSON-parsed, so this stays lightweight even on huge transcripts.
pub fn background_task_id(line: &str) -> Option<String> {
    if !line.contains("\"backgroundTaskId\"") {
        return None;
    }
    parse_line(line)?
        .get("toolUseResult")
        .filter(|r| r.is_object())
        .and_then(|r| r.get("backgroundTaskId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// The agent whose end a transcript line reports, and the line's epoch ms. A foreground subagent's
/// tool result arrives only once it is done; a background one's arrives at launch (`isAsync`,
/// `background`) and says nothing about its end.
pub fn ended_agent_result(line: &str) -> Option<(String, u64)> {
    if !line.contains("\"agentId\"") {
        return None;
    }
    let event = parse_line(line)?;
    let result = event.get("toolUseResult").filter(|r| r.is_object())?;
    let flagged = |key: &str| result.get(key).and_then(Value::as_bool) == Some(true);
    if flagged("isAsync") || flagged("background") {
        return None;
    }
    let agent_id = result.get("agentId").and_then(Value::as_str).filter(|id| !id.is_empty())?;
    let at_ms = parse_iso8601_ms(event.get("timestamp")?.as_str()?)?;
    Some((agent_id.to_string(), at_ms))
}

/// Every [`background_task_id`] in the transcript, deduplicated.
pub fn background_task_ids(content: &str) -> std::collections::HashSet<String> {
    content.split('\n').filter_map(background_task_id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ended_agent_result_reads_a_foreground_result_and_skips_a_background_launch() {
        let line = |result: Value| {
            json!({"type": "user", "timestamp": "2000-01-01T00:00:00Z", "toolUseResult": result}).to_string()
        };
        assert_eq!(
            ended_agent_result(&line(json!({"status": "forked", "agentId": "a1", "result": "done"}))),
            Some(("a1".to_string(), 946_684_800_000))
        );
        assert_eq!(ended_agent_result(&line(json!({"status": "completed", "agentId": "a2"}))).map(|r| r.0), Some("a2".to_string()));
        assert_eq!(ended_agent_result(&line(json!({"isAsync": true, "status": "async_launched", "agentId": "a3"}))), None);
        assert_eq!(ended_agent_result(&line(json!({"status": "forked", "background": true, "agentId": "a4"}))), None);
        assert_eq!(ended_agent_result(&line(json!({"backgroundTaskId": "b1"}))), None);
    }

    fn tool_use_line(id: &str, name: &str, input: Value) -> String {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": name, "input": input}]}})
            .to_string()
    }

    fn tool_result_line(id: &str) -> String {
        json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": "ok"}]}})
            .to_string()
    }

    #[test]
    fn pending_prompt_is_the_oldest_parallel_call_and_skips_running_subagents() {
        let tail = [
            tool_use_line("a1", "Agent", json!({"description": "x"})),
            tool_use_line("t1", "Bash", json!({"command": "rm -rf dist"})),
            tool_use_line("t2", "Bash", json!({"command": "pnpm build"})),
        ]
        .join("\n");
        let target = |tail: &str| match pending_prompt(tail, "/r") {
            Some(PendingPrompt::Approval { target, .. }) => target,
            other => panic!("{other:?}"),
        };
        assert_eq!(target(&tail), Some("rm -rf dist".into()));
        assert_eq!(target(&format!("{tail}\n{}", tool_result_line("t1"))), Some("pnpm build".into()));
        assert_eq!(pending_prompt(&tool_use_line("a1", "Agent", json!({})), "/r"), None);
    }

    #[test]
    fn pending_prompt_leaves_out_a_call_from_before_the_last_prompt() {
        let tail = [
            tool_use_line("t1", "Bash", json!({"command": "rm -rf build"})),
            user_line(json!("続けて")),
        ]
        .join("\n");
        assert_eq!(pending_prompt(&tail, "/r"), None);
    }

    #[test]
    fn pending_prompt_clears_once_the_call_has_a_result() {
        let tail = [
            tool_use_line("t1", "Read", json!({"file_path": "/r/app/a.ts"})),
            tool_result_line("t1"),
            tool_use_line("t2", "Bash", json!({"command": "\n  pnpm add -D vitest\n  && pnpm test"})),
        ]
        .join("\n");
        assert_eq!(
            pending_prompt(&tail, "/r/app"),
            Some(PendingPrompt::Approval { tool: "Bash".into(), target: Some("pnpm add -D vitest".into()) })
        );
        assert_eq!(pending_prompt(&format!("{tail}\n{}", tool_result_line("t2")), "/r/app"), None);
    }

    #[test]
    fn pending_prompt_names_the_file_relative_to_the_cwd_and_leaves_others_whole() {
        let at = |path: &str| pending_prompt(&tool_use_line("t1", "Edit", json!({"file_path": path})), "/r/app/");
        let target = |p: Option<PendingPrompt>| match p {
            Some(PendingPrompt::Approval { target, .. }) => target,
            other => panic!("{other:?}"),
        };
        assert_eq!(target(at("/r/app/src/migrate.ts")), Some("src/migrate.ts".into()));
        assert_eq!(target(at("/r/application/x.ts")), Some("/r/application/x.ts".into()));
        assert_eq!(
            pending_prompt(&tool_use_line("t1", "mcp__x__y", json!({"a": 1})), "/r"),
            Some(PendingPrompt::Approval { tool: "mcp__x__y".into(), target: None })
        );
    }

    #[test]
    fn pending_prompt_reads_the_first_question_and_skips_subagent_calls() {
        let question = tool_use_line(
            "q1",
            "AskUserQuestion",
            json!({"questions": [{"question": "表とカードのどちらで並べますか？", "header": "x"}, {"question": "2"}]}),
        );
        let sidechain = json!({"type": "assistant", "isSidechain": true, "message": {"content": [
            {"type": "tool_use", "id": "s1", "name": "Bash", "input": {"command": "ls"}}]}})
        .to_string();
        assert_eq!(
            pending_prompt(&format!("{question}\n{sidechain}"), "/r"),
            Some(PendingPrompt::Question { text: "表とカードのどちらで並べますか？".into() })
        );
    }

    fn user_line(content: Value) -> String {
        json!({"type": "user", "message": {"content": content}}).to_string()
    }

    fn assistant_line(content: Value) -> String {
        json!({"type": "assistant", "message": {"content": content}}).to_string()
    }

    fn assert_event(ev: Option<TranscriptEvent>, kind: TranscriptKind, interrupted: bool) {
        let ev = ev.expect("expected an event");
        assert_eq!(ev.kind, kind);
        assert_eq!(ev.interrupted, interrupted);
    }

    // ---- last_user_or_assistant_event ----

    #[test]
    fn picks_trailing_user_event() {
        assert_event(
            last_user_or_assistant_event(&user_line(json!("作業して"))),
            TranscriptKind::User,
            false,
        );
    }

    #[test]
    fn picks_user_past_40_noise_lines() {
        let mut lines = vec![user_line(json!("作業して"))];
        for _ in 0..40 {
            lines.push(json!({"type": "ai-title", "title": "x"}).to_string());
        }
        assert_event(
            last_user_or_assistant_event(&lines.join("\n")),
            TranscriptKind::User,
            false,
        );
    }

    #[test]
    fn drops_user_pushed_out_of_tail_window() {
        let mut lines = vec![user_line(json!("作業して"))];
        for _ in 0..50 {
            lines.push(json!({"type": "ai-title", "title": "x"}).to_string());
        }
        assert!(last_user_or_assistant_event(&lines.join("\n")).is_none());
    }

    #[test]
    fn interrupted_user_sets_flag() {
        let content = user_line(json!([{"type": "text", "text": INTERRUPT_MARKER}]));
        assert_event(
            last_user_or_assistant_event(&content),
            TranscriptKind::User,
            true,
        );
    }

    #[test]
    fn assistant_event_is_not_interrupted() {
        let content = assistant_line(json!([{"type": "text", "text": "ok"}]));
        assert_event(
            last_user_or_assistant_event(&content),
            TranscriptKind::Assistant,
            false,
        );
    }

    #[test]
    fn tool_result_marker_is_not_interruption() {
        let content = user_line(json!([{
            "type": "tool_result",
            "content": "[Request interrupted by user] という文字列を含む出力"
        }]));
        assert_event(
            last_user_or_assistant_event(&content),
            TranscriptKind::User,
            false,
        );
    }

    #[test]
    fn broken_json_line_is_skipped_not_fatal() {
        let content = [
            user_line(json!("作業して")),
            r#"{"type":"ai-title","broken"#.to_string(),
        ]
        .join("\n");
        assert_event(
            last_user_or_assistant_event(&content),
            TranscriptKind::User,
            false,
        );
    }

    #[test]
    fn none_when_no_user_or_assistant() {
        assert!(last_user_or_assistant_event(r#"{"type":"summary","summary":"x"}"#).is_none());
        assert!(last_user_or_assistant_event("").is_none());
    }

    #[test]
    fn picks_last_of_multiple_events() {
        let content = [
            user_line(json!("最初")),
            assistant_line(json!("応答")),
            user_line(json!("次の依頼")),
        ]
        .join("\n");
        assert_event(
            last_user_or_assistant_event(&content),
            TranscriptKind::User,
            false,
        );
    }

    // ---- loop_wakeup_pending ----

    fn schedule_wakeup_line() -> String {
        assistant_line(json!([{
            "type": "tool_use",
            "name": "ScheduleWakeup",
            "input": {"delaySeconds": 1200, "reason": "r", "prompt": "p"},
        }]))
    }

    fn wakeup_result_line() -> String {
        user_line(json!([{"type": "tool_result", "content": "scheduled"}]))
    }

    fn fire_line() -> String {
        json!({
            "type": "system",
            "subtype": "scheduled_task_fire",
            "content": "Claude resuming /loop wakeup (Aug 27 3:46pm)",
        })
        .to_string()
    }

    #[test]
    fn pending_when_latest_boundary_is_schedule_wakeup() {
        let jsonl = [schedule_wakeup_line(), wakeup_result_line()].join("\n");
        assert!(loop_wakeup_pending(&jsonl));
    }

    #[test]
    fn pending_survives_trailing_noise_after_the_wakeup() {
        let jsonl = [
            schedule_wakeup_line(),
            wakeup_result_line(),
            json!({"type": "ai-title", "title": "x"}).to_string(),
            json!({"type": "mode"}).to_string(),
        ]
        .join("\n");
        assert!(loop_wakeup_pending(&jsonl));
    }

    #[test]
    fn not_pending_when_user_took_over_after_the_wakeup() {
        let jsonl = [
            schedule_wakeup_line(),
            wakeup_result_line(),
            user_line(json!("代わりにこうして")),
        ]
        .join("\n");
        assert!(!loop_wakeup_pending(&jsonl));
    }

    #[test]
    fn not_pending_when_last_wakeup_fired_without_rescheduling() {
        let jsonl = [
            schedule_wakeup_line(),
            wakeup_result_line(),
            fire_line(),
            assistant_line(json!([{"type": "text", "text": "loop done, nothing left"}])),
        ]
        .join("\n");
        assert!(!loop_wakeup_pending(&jsonl));
    }

    #[test]
    fn pending_when_rescheduled_after_a_fire() {
        let jsonl = [
            fire_line(),
            assistant_line(json!([{"type": "text", "text": "continuing"}])),
            schedule_wakeup_line(),
            wakeup_result_line(),
        ]
        .join("\n");
        assert!(loop_wakeup_pending(&jsonl));
    }

    #[test]
    fn tool_result_only_tail_is_not_a_boundary() {
        assert!(!loop_wakeup_pending(&wakeup_result_line()));
    }

    #[test]
    fn not_pending_without_any_boundary_or_when_empty() {
        assert!(!loop_wakeup_pending(""));
        assert!(!loop_wakeup_pending(&assistant_line(json!([{"type": "text", "text": "done"}]))));
    }

    // ---- transcript_title ----

    fn title_text(content: &str) -> Option<String> {
        transcript_title(content, 30).map(TranscriptTitle::into_text)
    }

    #[test]
    fn title_takes_first_30_chars_of_first_user() {
        let long = "あ".repeat(40);
        let content = [user_line(json!(long)), assistant_line(json!("応答"))].join("\n");
        assert_eq!(
            title_text(&content).as_deref(),
            Some("あ".repeat(30).as_str())
        );
    }

    #[test]
    fn title_joins_text_array_elements() {
        let content = user_line(json!([
            {"type": "text", "text": "前半"},
            {"type": "text", "text": "後半"}
        ]));
        assert_eq!(title_text(&content).as_deref(), Some("前半 後半"));
    }

    #[test]
    fn title_collapses_newlines_and_runs_of_spaces() {
        let content = user_line(json!("一行目\n二行目   三行目"));
        assert_eq!(
            title_text(&content).as_deref(),
            Some("一行目 二行目 三行目")
        );
    }

    #[test]
    fn title_strips_slash_command_tags_but_keeps_command_name_body() {
        let content = user_line(json!(
            "<command-name>/day-closing</command-name>\n<command-message>day-closing</command-message>\n<command-args>今日の分</command-args>"
        ));
        assert_eq!(
            title_text(&content).as_deref(),
            Some("/day-closing")
        );
    }

    #[test]
    fn title_removes_local_command_blocks() {
        let content = user_line(json!(
            "<local-command-caveat>注意書き</local-command-caveat>実行結果を見て<local-command-stdout>出力</local-command-stdout><local-command-stderr>エラー</local-command-stderr>"
        ));
        assert_eq!(
            title_text(&content).as_deref(),
            Some("実行結果を見て")
        );
    }

    #[test]
    fn title_ignores_events_before_first_user() {
        let content = [
            json!({"type": "summary", "summary": "前セッション要約"}).to_string(),
            user_line(json!("本題の依頼")),
        ]
        .join("\n");
        assert_eq!(
            title_text(&content).as_deref(),
            Some("本題の依頼")
        );
    }

    #[test]
    fn title_none_when_no_user() {
        assert!(title_text(&assistant_line(json!("応答のみ"))).is_none());
        assert!(title_text("").is_none());
    }

    #[test]
    fn title_none_when_stripped_to_empty() {
        let content = user_line(json!("<command-args>引数だけ</command-args>"));
        assert!(title_text(&content).is_none());
    }

    fn ai_title_line(title: &str) -> String {
        json!({"type": "ai-title", "aiTitle": title, "sessionId": "s"}).to_string()
    }

    fn local_command_lines(name: &str) -> Vec<String> {
        vec![
            json!({"type": "user", "isMeta": true, "message": {"content":
                "<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>"}})
            .to_string(),
            user_line(json!(format!(
                "<command-name>/{name}</command-name> <command-message>{name}</command-message> <command-args></command-args>"
            ))),
            user_line(json!("<local-command-stdout>Set model to Opus</local-command-stdout>")),
        ]
    }

    #[test]
    fn title_prefers_the_ai_title_over_the_first_prompt_wherever_it_appears() {
        let content = [
            user_line(json!("最初の依頼")),
            assistant_line(json!("応答")),
            ai_title_line("ダイエットランチの店探し"),
        ]
        .join("\n");
        assert_eq!(
            transcript_title(&content, 30),
            Some(TranscriptTitle::Ai("ダイエットランチの店探し".to_string()))
        );
    }

    #[test]
    fn ai_title_is_kept_whole_and_the_first_one_wins() {
        let long = "Session icon and title not updating on resume";
        let content = [ai_title_line(long), ai_title_line("後から来た別名")].join("\n");
        assert_eq!(title_text(&content).as_deref(), Some(long));
    }

    #[test]
    fn title_reads_past_a_leading_local_command_to_the_typed_prompt() {
        let mut lines = local_command_lines("model");
        lines.push(user_line(json!("明日のランチの店を探して")));
        assert_eq!(
            transcript_title(&lines.join("\n"), 30),
            Some(TranscriptTitle::TypedPrompt("明日のランチの店を探して".to_string()))
        );
    }

    #[test]
    fn a_bare_command_titles_the_session_only_until_a_typed_prompt_appears() {
        let lines = local_command_lines("model");
        assert_eq!(
            transcript_title(&lines.join("\n"), 30),
            Some(TranscriptTitle::CommandPrompt("/model".to_string()))
        );
    }

    #[test]
    fn title_skips_meta_records_and_tool_results() {
        let content = [
            user_line(json!(
                "<command-name>/food</command-name> <command-message>food</command-message> <command-args>パスタ</command-args>"
            )),
            json!({"type": "user", "isMeta": true, "message": {"content":
                [{"type": "text", "text": "Base directory for this skill: /x"}]}})
            .to_string(),
            user_line(json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}])),
        ]
        .join("\n");
        assert_eq!(
            transcript_title(&content, 30),
            Some(TranscriptTitle::CommandPrompt("/food".to_string()))
        );
    }

    #[test]
    fn title_skips_background_task_notices_and_the_compaction_summary() {
        let content = [
            user_line(json!("<task-notification><task-id>b1</task-id></task-notification>")),
            json!({"type": "user", "origin": {"kind": "task-notification"}, "message": {"content": "done"}}).to_string(),
            json!({"type": "user", "isCompactSummary": true, "message": {"content": "This session is being continued"}})
                .to_string(),
            user_line(json!("fix the build")),
        ]
        .join("\n");
        assert_eq!(
            transcript_title(&content, 30),
            Some(TranscriptTitle::TypedPrompt("fix the build".to_string()))
        );
    }

    #[test]
    fn interrupt_markers_and_shell_blocks_are_not_prompts() {
        let content = [
            user_line(json!("<command-name>/review</command-name> <command-message>review</command-message>")),
            user_line(json!([{"type": "text", "text": "[Request interrupted by user]"}])),
            user_line(json!("[Request interrupted by user for tool use]")),
            user_line(json!("<bash-input>git status</bash-input>")),
            user_line(json!("<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>")),
            user_line(json!("<local-command-stdout>tokens < 200k\n</local-command-stdout>")),
            user_line(json!("本題")),
        ]
        .join("\n");
        assert_eq!(
            transcript_title(&content, 30),
            Some(TranscriptTitle::TypedPrompt("本題".to_string()))
        );
    }

    #[test]
    fn a_typed_prompt_quoting_a_command_tag_is_not_a_command() {
        let content = user_line(json!("`<command-name>/x</command-name>` のパースを直して"));
        assert!(matches!(transcript_title(&content, 30), Some(TranscriptTitle::TypedPrompt(_))));
    }

    #[test]
    fn title_scan_fed_in_pieces_picks_up_a_later_ai_title() {
        let mut scan = TitleScan::new(30);
        scan.feed(&user_line(json!("最初の依頼")));
        assert_eq!(scan.title(), Some(TranscriptTitle::TypedPrompt("最初の依頼".to_string())));
        scan.feed(&ai_title_line("要約タイトル"));
        assert_eq!(scan.title(), Some(TranscriptTitle::Ai("要約タイトル".to_string())));
    }

    // ---- claude_project_dir_name ----

    #[test]
    fn project_dir_replaces_slashes_with_dashes() {
        assert_eq!(
            claude_project_dir_name("/Users/kilo/workspace/charlie"),
            "-Users-kilo-workspace-charlie"
        );
    }

    // ---- background_task_ids ----

    fn bg(id: &str) -> String {
        json!({"type": "user", "toolUseResult": {"backgroundTaskId": id}}).to_string()
    }

    fn ids(list: &[&str]) -> std::collections::HashSet<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn background_task_ids_returns_deduplicated_set() {
        let jsonl = [
            bg("bush20ok3"),
            json!({"type": "user", "toolUseResult": {"stdout": "x"}}).to_string(),
            bg("b48tqxha9"),
            bg("bush20ok3"),
        ]
        .join("\n");
        assert_eq!(background_task_ids(&jsonl), ids(&["bush20ok3", "b48tqxha9"]));
    }

    #[test]
    fn background_task_ids_foreground_only_is_empty() {
        let jsonl = json!({"type": "user", "toolUseResult": {"stdout": "ok"}}).to_string();
        assert!(background_task_ids(&jsonl).is_empty());
    }

    #[test]
    fn background_task_ids_skips_broken_lines_and_continues() {
        let jsonl = format!("not json\n{}\n{{\"broken", bg("bcyiin1lh"));
        assert_eq!(background_task_ids(&jsonl), ids(&["bcyiin1lh"]));
    }

    #[test]
    fn background_task_ids_empty_string_is_empty() {
        assert!(background_task_ids("").is_empty());
    }

    // ---- parse_iso8601_ms ----

    #[test]
    fn iso_epoch_zero_and_millis() {
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:01.500Z"), Some(1500));
    }

    #[test]
    fn iso_known_date_and_optional_fraction() {
        assert_eq!(
            parse_iso8601_ms("2000-01-01T00:00:00Z"),
            Some(946_684_800_000)
        );
        assert_eq!(
            parse_iso8601_ms("2000-01-01T00:00:00.250Z"),
            Some(946_684_800_250)
        );
    }

    #[test]
    fn iso_rejects_malformed() {
        assert_eq!(parse_iso8601_ms("not-a-date"), None);
        assert_eq!(parse_iso8601_ms("2000-13-01T00:00:00Z"), None);
        assert_eq!(parse_iso8601_ms(""), None);
    }

    // ---- user_prompt_ms ----

    fn prompt_line(extra: Value, content: Value) -> String {
        let mut event = json!({"type": "user", "timestamp": "2026-11-09T01:00:00.000Z", "message": {"content": content}});
        event.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        event.to_string()
    }

    const PROMPT_MS: u64 = 1_794_186_000_000;

    #[test]
    fn a_typed_prompt_is_a_user_prompt() {
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("hello"))), Some(PROMPT_MS));
        assert_eq!(
            user_prompt_ms(&prompt_line(json!({}), json!([{"type": "text", "text": "hi"}, {"type": "image"}]))),
            Some(PROMPT_MS)
        );
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!([{"type": "image"}]))), Some(PROMPT_MS));
    }

    #[test]
    fn meta_entries_tool_results_and_other_types_are_not_user_prompts() {
        assert_eq!(user_prompt_ms(&prompt_line(json!({"isMeta": true}), json!("caveat"))), None);
        assert_eq!(
            user_prompt_ms(&prompt_line(json!({}), json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]))),
            None
        );
        let assistant = json!({"type": "assistant", "timestamp": "2026-11-09T01:00:00.000Z",
            "message": {"content": [{"type": "text", "text": "ok"}]}});
        assert_eq!(user_prompt_ms(&assistant.to_string()), None);
        assert_eq!(user_prompt_ms("{broken"), None);
    }

    #[test]
    fn background_task_notices_and_the_compaction_summary_are_not_user_prompts() {
        let notice = "<task-notification><task-id>b1</task-id><status>completed</status></task-notification>";
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!(notice))), None);
        assert_eq!(user_prompt_ms(&prompt_line(json!({"origin": {"kind": "task-notification"}}), json!("done"))), None);
        let summary = "This session is being continued from a previous conversation that ran out of context.";
        assert_eq!(user_prompt_ms(&prompt_line(json!({"isCompactSummary": true}), json!(summary))), None);
        assert_eq!(user_prompt_ms(&prompt_line(json!({"origin": {"kind": "human"}}), json!("hi"))), Some(PROMPT_MS));
    }

    #[test]
    fn command_output_records_are_not_user_prompts() {
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>"))), None);
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("<local-command-stdout>Set model</local-command-stdout>"))), None);
        assert_eq!(
            user_prompt_ms(&prompt_line(json!({}), json!([{"type": "text", "text": "<bash-stderr>boom</bash-stderr>"}]))),
            None
        );
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("<bash-input>pnpm test</bash-input>"))), Some(PROMPT_MS));
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("<command-name>/model</command-name>"))), Some(PROMPT_MS));
    }

    #[test]
    fn records_with_nothing_the_user_wrote_are_not_user_prompts() {
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!([]))), None);
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), json!("  "))), None);
        let no_content = json!({"type": "user", "timestamp": "2026-11-09T01:00:00.000Z", "message": {}}).to_string();
        assert_eq!(user_prompt_ms(&no_content), None);
    }

    #[test]
    fn only_a_human_origin_is_a_user_prompt() {
        assert_eq!(user_prompt_ms(&prompt_line(json!({"origin": {"kind": "peer"}}), json!("hi"))), None);
        let notice = json!([{"type": "text", "text": "<task-notification><status>completed</status></task-notification>"}]);
        assert_eq!(user_prompt_ms(&prompt_line(json!({}), notice)), None);
    }

    #[test]
    fn a_prompt_without_a_readable_timestamp_has_no_time() {
        let line = json!({"type": "user", "message": {"content": "hello"}}).to_string();
        assert_eq!(user_prompt_ms(&line), None);
    }

    // ---- session_usage ----

    fn user_at(ts: &str, content: Value) -> String {
        json!({"type": "user", "timestamp": ts, "message": {"content": content}}).to_string()
    }

    fn assistant_usage(ts: &str, input: u64, cache_read: u64, output: u64) -> String {
        json!({
            "type": "assistant",
            "timestamp": ts,
            "message": {"content": [{"type": "text", "text": "ok"}], "usage": {
                "input_tokens": input,
                "cache_read_input_tokens": cache_read,
                "output_tokens": output,
            }},
        })
        .to_string()
    }

    #[test]
    fn usage_sums_session_and_resets_turn_on_human_prompt() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("最初")),
            assistant_usage("2000-01-01T00:00:05Z", 10, 20, 5),
            assistant_usage("2000-01-01T00:00:10Z", 1, 2, 3),
            user_at("2000-01-01T00:01:00Z", json!("次")),
            assistant_usage("2000-01-01T00:01:05Z", 100, 0, 7),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 10 + 20 + 5 + 1 + 2 + 3 + 100 + 7);
        assert_eq!(u.turn_tokens, 100 + 7);
        assert_eq!(u.session_started_at_ms, 946_684_800_000);
        assert_eq!(u.turn_started_at_ms, 946_684_800_000 + 60_000);
    }

    #[test]
    fn last_prompt_ignores_task_notices_that_start_a_turn() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("最初")),
            assistant_usage("2000-01-01T00:00:05Z", 1, 0, 1),
            user_at("2000-01-01T00:01:00Z", json!("<task-notification><task-id>b1</task-id></task-notification>")),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.turn_started_at_ms, 946_684_800_000 + 60_000);
        assert_eq!(u.last_prompt_at_ms, Some(946_684_800_000));
    }

    #[test]
    fn last_prompt_stays_on_the_newest_when_an_older_one_reappears() {
        let jsonl = [
            user_at("2000-01-01T00:01:00Z", json!("次")),
            user_at("2000-01-01T00:00:00Z", json!("最初")),
        ]
        .join("\n");
        assert_eq!(session_usage(&jsonl).unwrap().last_prompt_at_ms, Some(946_684_800_000 + 60_000));
    }

    fn assistant_reply_block(id: &str, ts: &str, block: &str, input: u64, output: u64) -> String {
        json!({
            "type": "assistant",
            "timestamp": ts,
            "message": {
                "id": id,
                "content": [{"type": block}],
                "usage": {"input_tokens": input, "output_tokens": output},
            },
        })
        .to_string()
    }

    #[test]
    fn usage_counts_a_reply_written_as_several_blocks_once() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("お願い")),
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "thinking", 40, 10),
            assistant_reply_block("msg_1", "2000-01-01T00:00:06Z", "tool_use", 40, 10),
            assistant_reply_block("msg_2", "2000-01-01T00:00:09Z", "text", 3, 1),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 50 + 4);
        assert_eq!(u.turn_tokens, 50 + 4);
    }

    /// A reply's later lines report its usage as written so far, so the reply is worth the largest
    /// reading rather than the first.
    #[test]
    fn usage_follows_a_reply_that_grows_across_its_lines() {
        let jsonl = [
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "thinking", 40, 10),
            assistant_reply_block("msg_1", "2000-01-01T00:00:06Z", "text", 40, 25),
        ]
        .join("\n");
        assert_eq!(session_usage(&jsonl).unwrap().session_tokens, 65);
    }

    /// Claude Code injects context as a user line, which can land between two lines of one reply.
    /// The turn that starts there is still owed the rest of the reply.
    #[test]
    fn usage_charges_the_turn_for_a_reply_an_injected_line_split() {
        let injected = json!({
            "type": "user",
            "isMeta": true,
            "timestamp": "2000-01-01T00:00:06Z",
            "message": {"content": [{"type": "text", "text": "<reminder>"}]},
        })
        .to_string();
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("お願い")),
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "thinking", 40, 10),
            injected,
            assistant_reply_block("msg_1", "2000-01-01T00:00:07Z", "text", 40, 10),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 50);
        assert_eq!(u.turn_tokens, 50);
    }

    /// A transcript can replay lines it already holds, reporting a reply below what it was last
    /// worth; the reply keeps its high-water mark rather than being charged the climb back.
    #[test]
    fn usage_does_not_recharge_a_reply_that_is_replayed_lower() {
        let jsonl = [
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "text", 40, 25),
            assistant_reply_block("msg_1", "2000-01-01T00:00:06Z", "thinking", 40, 10),
            assistant_reply_block("msg_1", "2000-01-01T00:00:07Z", "text", 40, 25),
        ]
        .join("\n");
        assert_eq!(session_usage(&jsonl).unwrap().session_tokens, 65);
    }

    #[test]
    fn subagent_tokens_count_a_reply_written_as_several_blocks_once() {
        let jsonl = [
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "thinking", 40, 10),
            assistant_reply_block("msg_1", "2000-01-01T00:00:06Z", "tool_use", 40, 10),
            assistant_reply_block("msg_2", "2000-01-01T00:00:09Z", "text", 3, 1),
        ]
        .join("\n");
        assert_eq!(subagent_tokens(&jsonl, None).since_compaction, 50 + 4);
    }

    #[test]
    fn subagent_tokens_sum_assistant_usage_only() {
        let jsonl = [
            json!({"type": "user", "isSidechain": true, "message": {"content": "調べて"}})
                .to_string(),
            assistant_usage("2000-01-01T00:00:05Z", 10, 20, 5),
            "half-written line".to_string(),
            assistant_usage("2000-01-01T00:00:09Z", 1, 0, 2),
        ]
        .join("\n");
        assert_eq!(subagent_tokens(&jsonl, None).since_compaction, 10 + 20 + 5 + 1 + 2);
    }

    #[test]
    fn subagent_tokens_of_a_transcript_without_replies_is_zero() {
        assert_eq!(subagent_tokens("", None).since_compaction, 0);
        assert_eq!(
            subagent_tokens(&user_at("2000-01-01T00:00:00Z", json!("調べて")), None)
                .since_compaction,
            0
        );
    }

    #[test]
    fn session_usage_leaves_subagent_tokens_to_the_adapter() {
        let u = session_usage(&assistant_usage("2000-01-01T00:00:05Z", 4, 0, 1)).unwrap();
        assert_eq!(u.subagent_tokens, 0);
    }

    fn compact_boundary_at(ts: &str) -> String {
        json!({
            "type": "system",
            "subtype": "compact_boundary",
            "content": "Conversation compacted",
            "timestamp": ts,
            "compactMetadata": {"trigger": "manual"},
        })
        .to_string()
    }

    #[test]
    fn usage_counts_the_session_from_its_latest_compaction() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("最初")),
            assistant_usage("2000-01-01T00:00:05Z", 10, 0, 5),
            compact_boundary_at("2000-01-01T01:00:00Z"),
            user_at("2000-01-01T01:00:01Z", json!("要約")),
            assistant_usage("2000-01-01T01:00:05Z", 3, 0, 1),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 4);
        assert_eq!(u.turn_tokens, 4);
        assert_eq!(u.session_started_at_ms, 946_684_800_000 + 3_600_000);
        assert_eq!(u.turn_started_at_ms, 946_684_800_000 + 3_601_000);
        assert_eq!(
            u.before_compaction,
            Some(BeforeCompaction {
                session_tokens: 15,
                subagent_tokens: 0,
                started_at_ms: 946_684_800_000,
                compacted_at_ms: 946_684_800_000 + 3_600_000,
            })
        );
    }

    /// The footer reports everything before the latest compaction, not just the stretch since the
    /// one before it.
    #[test]
    fn usage_before_compaction_accumulates_across_compactions() {
        let jsonl = [
            assistant_usage("2000-01-01T00:00:05Z", 10, 0, 0),
            compact_boundary_at("2000-01-01T01:00:00Z"),
            assistant_usage("2000-01-01T01:00:05Z", 20, 0, 0),
            compact_boundary_at("2000-01-01T02:00:00Z"),
            assistant_usage("2000-01-01T02:00:05Z", 7, 0, 0),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 7);
        let before = u.before_compaction.unwrap();
        assert_eq!(before.session_tokens, 30);
        assert_eq!(before.started_at_ms, 946_684_800_000 + 5_000);
        assert_eq!(before.compacted_at_ms, 946_684_800_000 + 7_200_000);
    }

    /// Without a new prompt the turn still starts at the compaction, so it never outlasts the session.
    #[test]
    fn usage_turn_starts_at_the_compaction_without_a_later_prompt() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("最初")),
            assistant_usage("2000-01-01T00:00:05Z", 10, 0, 5),
            compact_boundary_at("2000-01-01T01:00:00Z"),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.turn_tokens, 0);
        assert_eq!(u.turn_started_at_ms, u.session_started_at_ms);
    }

    #[test]
    fn usage_does_not_recharge_a_reply_replayed_after_compaction() {
        let jsonl = [
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "text", 40, 10),
            compact_boundary_at("2000-01-01T01:00:00Z"),
            assistant_reply_block("msg_1", "2000-01-01T00:00:05Z", "text", 40, 10),
            assistant_reply_block("msg_2", "2000-01-01T01:00:05Z", "text", 3, 1),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 4);
        assert_eq!(u.turn_tokens, 4);
        assert_eq!(u.before_compaction.unwrap().session_tokens, 50);
    }

    #[test]
    fn usage_turn_does_not_start_before_compaction_when_a_prompt_is_replayed() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("最初")),
            compact_boundary_at("2000-01-01T01:00:00Z"),
            user_at("2000-01-01T00:00:00Z", json!("最初")),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.turn_started_at_ms, u.session_started_at_ms);
    }

    /// A transcript that opens at a compaction still dates the earlier totals from the first event
    /// it holds, not from whatever followed the first compaction.
    #[test]
    fn usage_before_compaction_keeps_its_first_start_across_compactions() {
        let jsonl = [
            compact_boundary_at("2000-01-01T01:00:00Z"),
            assistant_usage("2000-01-01T01:30:00Z", 1, 0, 0),
            compact_boundary_at("2000-01-01T02:00:00Z"),
        ]
        .join("\n");
        let before = session_usage(&jsonl).unwrap().before_compaction.unwrap();
        assert_eq!(before.started_at_ms, 946_684_800_000 + 3_600_000);
    }

    #[test]
    fn usage_without_compaction_has_nothing_before_it() {
        let u = session_usage(&assistant_usage("2000-01-01T00:00:05Z", 4, 0, 1)).unwrap();
        assert_eq!(u.before_compaction, None);
    }

    #[test]
    fn usage_ignores_a_compaction_without_a_readable_timestamp() {
        let boundary = json!({"type": "system", "subtype": "compact_boundary"}).to_string();
        let jsonl = [assistant_usage("2000-01-01T00:00:05Z", 4, 0, 1), boundary].join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 5);
        assert_eq!(u.before_compaction, None);
    }

    /// A subagent that kept running across a compaction is split at it, reply by reply.
    #[test]
    fn subagent_tokens_split_at_the_compaction() {
        let jsonl = [
            assistant_usage("2000-01-01T00:59:00Z", 10, 0, 0),
            assistant_usage("2000-01-01T01:00:00Z", 3, 0, 0),
            json!({"type": "assistant", "message": {"usage": {"input_tokens": 2}}}).to_string(),
        ]
        .join("\n");
        assert_eq!(
            subagent_tokens(&jsonl, Some(946_684_800_000 + 3_600_000)),
            SubagentTokens {
                before_compaction: 10,
                since_compaction: 5,
            }
        );
    }

    #[test]
    fn usage_tool_result_user_is_not_a_turn_boundary() {
        let jsonl = [
            user_at("2000-01-01T00:00:00Z", json!("依頼")),
            assistant_usage("2000-01-01T00:00:05Z", 10, 0, 0),
            user_at(
                "2000-01-01T00:00:06Z",
                json!([{"type": "tool_result", "content": "out"}]),
            ),
            assistant_usage("2000-01-01T00:00:10Z", 5, 0, 0),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.turn_tokens, 15);
        assert_eq!(u.turn_started_at_ms, 946_684_800_000);
    }

    #[test]
    fn usage_turn_start_falls_back_to_session_start_without_human_prompt() {
        let jsonl = assistant_usage("2000-01-01T00:00:05Z", 4, 0, 1);
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 5);
        assert_eq!(u.turn_tokens, 5);
        assert_eq!(u.turn_started_at_ms, u.session_started_at_ms);
        assert_eq!(u.session_started_at_ms, 946_684_800_000 + 5_000);
    }

    #[test]
    fn usage_none_without_timestamped_event() {
        assert!(session_usage("").is_none());
        assert!(session_usage(r#"{"type":"summary","summary":"x"}"#).is_none());
    }

    #[test]
    fn usage_skips_broken_lines() {
        let jsonl = [
            r#"{"type":"user","broken"#.to_string(),
            assistant_usage("2000-01-01T00:00:05Z", 2, 0, 3),
        ]
        .join("\n");
        let u = session_usage(&jsonl).unwrap();
        assert_eq!(u.session_tokens, 5);
    }

    fn assistant_model(ts: &str, model: &str) -> String {
        json!({
            "type": "assistant",
            "timestamp": ts,
            "message": {"model": model, "content": [{"type": "text", "text": "ok"}]},
        })
        .to_string()
    }

    #[test]
    fn usage_model_is_the_newest_assistant_reply() {
        let jsonl = [
            assistant_model("2000-01-01T00:00:05Z", "claude-sonnet-5"),
            assistant_model("2000-01-01T00:00:10Z", "claude-opus-4-8"),
        ]
        .join("\n");
        assert_eq!(
            session_usage(&jsonl).unwrap().model.as_deref(),
            Some("claude-opus-4-8")
        );
    }

    #[test]
    fn usage_model_ignores_synthetic_and_keeps_last_real() {
        let jsonl = [
            assistant_model("2000-01-01T00:00:05Z", "claude-opus-4-8"),
            assistant_model("2000-01-01T00:00:10Z", "<synthetic>"),
        ]
        .join("\n");
        assert_eq!(
            session_usage(&jsonl).unwrap().model.as_deref(),
            Some("claude-opus-4-8")
        );
    }

    #[test]
    fn usage_model_ignores_sidechain_replies() {
        let sidechain = json!({
            "type": "assistant",
            "timestamp": "2000-01-01T00:00:10Z",
            "isSidechain": true,
            "message": {"model": "claude-haiku-4-5", "content": [{"type": "text", "text": "sub"}]},
        })
        .to_string();
        let jsonl = [
            assistant_model("2000-01-01T00:00:05Z", "claude-opus-4-8"),
            sidechain,
        ]
        .join("\n");
        assert_eq!(
            session_usage(&jsonl).unwrap().model.as_deref(),
            Some("claude-opus-4-8")
        );
    }

    #[test]
    fn usage_model_carries_the_timestamp_of_the_reply_it_came_from() {
        let jsonl = [
            assistant_model("2000-01-01T00:00:05Z", "claude-sonnet-5"),
            assistant_model("2000-01-01T00:00:10Z", "claude-opus-5"),
        ]
        .join("\n");
        let usage = session_usage(&jsonl).unwrap();
        assert_eq!(usage.model.as_deref(), Some("claude-opus-5"));
        assert_eq!(usage.model_at_ms, parse_iso8601_ms("2000-01-01T00:00:10Z"));
    }

    #[test]
    fn usage_model_none_without_assistant_reply() {
        let jsonl = user_at("2000-01-01T00:00:00Z", json!("依頼"));
        assert_eq!(session_usage(&jsonl).unwrap().model, None);
    }
}
