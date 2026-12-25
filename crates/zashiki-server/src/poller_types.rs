//! The public data types and infra-boundary trait of the status poller.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;

use crate::jsonl::{SessionUsageData, TranscriptTitle};
use crate::protocol::CockpitTerminalInfo;
use zashiki_core::session_state::SubagentTranscript;
use zashiki_core::subagent_progress::SubagentRecord;

/// Pane material for a work window (material for the poller's decisions).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CockpitTerminalPane {
    pub pane_id: String,
    pub active: bool,
    pub pid: i64,
    pub left: i64,
    pub in_mode: bool,
    pub current_path: String,
}

/// A work window (in owned mode, 1 session = 1 window and `cockpit_terminal_id` is the owned PTY's session id).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CockpitTerminal {
    pub cockpit_terminal_id: String,
    pub name: String,
    pub active: bool,
    /// The terminal's own process has ended. Read from the process rather than the screen, because a
    /// dead terminal keeps rendering whatever it showed last.
    pub exited: bool,
    /// A restart is swapping this terminal's PTY right now. Only used to keep the swap from reading as
    /// the terminal's background work finishing.
    pub replacing: bool,
    pub panes: Vec<CockpitTerminalPane>,
}

/// The head/tail slices of jsonl plus the elapsed mtime seconds of the tail file (read by the infra).
pub struct Slices {
    pub head: String,
    pub tail: String,
    pub mtime_age_sec: f64,
}

/// The last hook event for a sid with its age (seconds), read from the shared hook-event store. The
/// age is computed by the infra (mirroring `Slices.mtime_age_sec`) so `resolve_state`'s freshness gate
/// stays a pure decision in the poller.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HookEventAge {
    pub event: zashiki_core::session_state::HookEvent,
    pub age_sec: f64,
}

/// One reading of a session's model with when it was established (epoch-ms), so the poller can take
/// the newer of its two sources without needing a clock of its own. `at_ms` is None when the source
/// gave no timestamp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelReading {
    pub model: String,
    pub at_ms: Option<u64>,
}

/// The infra boundary the poller depends on (onion port). Implementations are the real-I/O adapter and test stubs.
/// It requires `Send` on the returned futures so tasks can be spawned onto a timer-driven task (the impl side can
/// still satisfy this as a plain `async fn`; RPITIT).
pub trait PollerPorts {
    fn list_work_windows(&self) -> impl Future<Output = Vec<CockpitTerminal>> + Send;
    /// The visible screen of the capture target pane. Empty string on failure.
    fn capture_pane(&self, target: &str) -> impl Future<Output = String> + Send;
    fn ps_snapshot(&self) -> impl Future<Output = String> + Send;
    /// The head/tail slices of jsonl (None if the sid is unresolved or unread).
    fn read_slices(&self, cwd: &str, sid: &str) -> impl Future<Output = Option<Slices>> + Send;
    /// The session title (None if unresolved). Defaulted to None so stubs that do not exercise
    /// titling need not implement it.
    fn read_title(
        &self,
        _cwd: &str,
        _sid: &str,
        _max_chars: usize,
    ) -> impl Future<Output = Option<TranscriptTitle>> + Send {
        async { None }
    }
    /// Each subagents/*.jsonl file: the agent that wrote it and how long ago it last did (material
    /// for the count, and for matching stops to the agents still to be accounted for).
    fn subagent_transcripts(
        &self,
        cwd: &str,
        sid: &str,
    ) -> impl Future<Output = Vec<SubagentTranscript>> + Send;
    /// The wall clock in epoch ms, for ages measured against file times.
    fn now_ms(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64)
    }
    /// Each subagent whose transcript changed at or after `since_ms`, for the batch progress.
    /// Defaulted to none so stubs that do not exercise it need not implement it.
    fn subagent_records(
        &self,
        _cwd: &str,
        _sid: &str,
        _since_ms: u64,
    ) -> impl Future<Output = Vec<SubagentRecord>> + Send {
        async { Vec::new() }
    }
    /// The pid the process subtree that lsof looks at is rooted at: the server itself, under which
    /// every Cockpit Terminal's shell, claude, and tool shells run.
    fn server_pid(&self) -> i64 {
        i64::from(std::process::id())
    }
    /// Raw `lsof -F pfn -n -P -w -a -d 1 -p <pids>` output for resident background-shell detection
    /// (parsed by `crate::shells`).
    fn lsof_fd_outputs(&self, pids: &[i64]) -> impl Future<Output = String> + Send;
    /// The set of `toolUseResult.backgroundTaskId` in the transcript (separates bg shells from fg).
    fn background_task_ids(&self, cwd: &str, sid: &str)
        -> impl Future<Output = HashSet<String>> + Send;
    /// Forgets how far the transcripts of every Claude Session but these `(cwd, sid)` pairs were read
    /// for `session_usage` and `background_task_ids`. Defaulted to nothing so stubs that keep no read
    /// progress need not implement it.
    fn keep_status_scans(&self, _sessions: &[(&str, &str)]) {}
    /// Token/timing rollup for the status footer (None when there is no readable transcript).
    /// Defaulted to None so stubs that do not exercise the footer need not implement it.
    fn session_usage(
        &self,
        _cwd: &str,
        _sid: &str,
    ) -> impl Future<Output = Option<SessionUsageData>> + Send {
        async { None }
    }
    /// The model Claude Code last reported for `sid` through its statusLine, with when it reported it
    /// (None when the statusLine bridge is not in place, or nothing was reported). Reported from a
    /// session's first render, so it covers a terminal whose transcript has no assistant reply yet.
    /// Defaulted to None so stubs that do not exercise the footer need not implement it.
    fn active_model(&self, _sid: &str) -> impl Future<Output = Option<ModelReading>> + Send {
        async { None }
    }
    /// The last recorded Claude Code hook event for `sid` (None if hooks are unconfigured or nothing
    /// recorded). Read from the shared hook-event store; feeds `resolve_state`. Defaulted to None so
    /// stubs that do not exercise the event layer need not implement it.
    fn last_hook_event(&self, _sid: &str) -> impl Future<Output = Option<HookEventAge>> + Send {
        async { None }
    }
    /// The sid the claude `claude_pid` in `cockpit_terminal_id` last reported through its hooks, which
    /// differs from its launch-argument sid after an in-session `/resume` or `/clear`. Defaulted to
    /// None so stubs that do not exercise it need not implement it.
    fn reported_claude_session(
        &self,
        _cockpit_terminal_id: &str,
        _claude_pid: i64,
    ) -> impl Future<Output = Option<String>> + Send {
        async { None }
    }
    /// Records the Claude Session seen running in the terminal, which a relaunch resumes. Defaulted to
    /// nothing so stubs that do not exercise it need not implement it.
    fn remember_claude_session(
        &self,
        _cockpit_terminal_id: &str,
        _sid: &str,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }
    /// How long ago each agent under `sid` reported stopping, matched against the subagent
    /// transcripts so a tray left drawn after its agents finished stops counting as one. Defaulted to
    /// nothing heard so stubs that do not exercise the event layer need not implement it.
    /// The tool call `sid` asks the user to approve, from its `PermissionRequest` hook, while nothing
    /// has followed it. Defaulted to none so stubs that do not exercise it need not implement it.
    fn pending_approval(
        &self,
        _sid: &str,
    ) -> impl Future<Output = Option<crate::hook_event_store::PendingApproval>> + Send {
        async { None }
    }
    fn stopped_subagent_ages_sec(
        &self,
        _sid: &str,
    ) -> impl Future<Output = HashMap<String, f64>> + Send {
        async { HashMap::new() }
    }
}

/// Evaluation configuration (reposRoots is fixed at startup; colors can be read each time).
pub struct PollConfig {
    pub repos_roots: Vec<String>,
    pub org_colors: BTreeMap<String, String>,
    pub org_aliases: BTreeMap<String, String>,
    pub poll_sec: f64,
    pub run_marker: Option<String>,
    pub bg_agent_marker: Option<String>,
    /// Comma-separated marker phrases for the limit-reached banners (ZK_LIMIT_MARKER; empty/unset
    /// falls back to DEFAULT_LIMIT_MARKERS). Each must head a line after leading decoration, not
    /// merely appear in it.
    pub limit_marker: Option<String>,
    /// Comma-separated marker phrases for Claude Code menu/overlay screens (ZK_MENU_MARKERS;
    /// empty/unset falls back to DEFAULT_MENU_MARKERS).
    pub menu_markers: Option<String>,
}

/// The result of one evaluation (the shape distributed via state.sync; same shape as protocol's StateSync).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateSnapshot {
    pub sessions: Vec<CockpitTerminalInfo>,
    pub orgs: Vec<String>,
    pub org_colors: BTreeMap<String, String>,
    pub org_aliases: BTreeMap<String, String>,
}
