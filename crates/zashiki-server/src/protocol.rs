//! Wire types for `/ws/control` (`ClientMessage` / `ServerMessage` / `CockpitTerminalInfo`, using serde
//! internally-tagged enums). The JSON shape is the contract the client depends on, so it must stay stable.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Longest `sid` / `model` string sent or stored. It matches the client's Zod bounds, which reject the
/// whole `state.sync` when exceeded, so an implausible value is dropped at the source instead of
/// stalling every terminal's state.
pub(crate) const WIRE_STRING_MAX_LEN: usize = 256;

/// One account usage limit: the rounded used percentage and, when known, the epoch-ms reset time.
/// Populated from the statusLine bridge (`POST /api/hooks/statusline`); the client renders a live
/// reset countdown from `resets_at`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimit {
    pub used_percent: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
}

/// Account usage limits Claude Code exposes to its statusLine (5-hour session window and weekly). These
/// are global to the Claude account; the hub reconciles the per-session readings into one and delivers
/// it via `state.sync`'s `account_limits`. Each window is absent until the bridge has reported it.
///
/// `captured_at` (epoch ms) is when the hub last received a statusLine reading, refreshed even when the
/// reconciled value is unchanged, so the footer can flag a value that has gone unrefreshed as stale. It
/// is stamped by the hub, not the statusLine payload, so it is absent on a freshly parsed reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLimits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub five_hour: Option<UsageLimit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub week: Option<UsageLimit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub captured_at: Option<u64>,
}

/// A colored band of a status-footer indicator: whether it paints and the value at or above which it
/// applies. Mirrors the shared `FooterBand` (guarded by the client's protocol tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FooterBand {
    pub enabled: bool,
    pub value: i64,
}

impl FooterBand {
    pub const fn new(enabled: bool, value: i64) -> Self {
        Self { enabled, value }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageBands {
    pub warn: FooterBand,
    pub high: FooterBand,
    pub crit: FooterBand,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenBands {
    pub warn: FooterBand,
    pub crit: FooterBand,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ElapsedBands {
    pub crit: FooterBand,
}

/// Per-indicator status-footer severity thresholds. Mirrors the shared `FooterThresholds`; `Default`
/// reproduces the built-in bands (kept in sync with shared/config by the client's protocol tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FooterThresholds {
    pub usage_percent: UsageBands,
    pub session_tokens: TokenBands,
    pub elapsed_ms: ElapsedBands,
}

impl Default for FooterThresholds {
    fn default() -> Self {
        Self {
            usage_percent: UsageBands {
                warn: FooterBand::new(true, 50),
                high: FooterBand::new(true, 75),
                crit: FooterBand::new(true, 91),
            },
            session_tokens: TokenBands {
                warn: FooterBand::new(true, 1_500_000),
                crit: FooterBand::new(true, 3_000_000),
            },
            elapsed_ms: ElapsedBands {
                crit: FooterBand::new(true, 86_400_000),
            },
        }
    }
}

/// A selectable notification-sound preset. Mirrors the shared `SoundPreset` union; wire values are the
/// lowercase ids. Stays `Copy` so `NotifyCategoryPref` can too.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SoundPreset {
    #[default]
    Chime,
    Descend,
    Ping,
    Pong,
    Tick,
    Tock,
    Marimba,
    Bell,
}

/// Per-category notification preference: whether to show the notification, whether to play a sound, and which sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyCategoryPref {
    pub notify: bool,
    pub sound: bool,
    pub sound_type: SoundPreset,
}

impl NotifyCategoryPref {
    const fn new(notify: bool, sound: bool, sound_type: SoundPreset) -> Self {
        Self { notify, sound, sound_type }
    }
}

/// The per-category switches. `waiting` / `done` mirror the historical on-by-default; the Background
/// Activity edges are opt-in. Each category's `sound_type` reproduces its historical chirp. Kept in
/// sync with shared/config by the client's protocol tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyCategories {
    pub waiting: NotifyCategoryPref,
    pub done: NotifyCategoryPref,
    pub subagent_start: NotifyCategoryPref,
    pub subagent_end: NotifyCategoryPref,
    pub shell_start: NotifyCategoryPref,
    pub shell_end: NotifyCategoryPref,
}

impl Default for NotifyCategories {
    fn default() -> Self {
        Self {
            waiting: NotifyCategoryPref::new(true, true, SoundPreset::Descend),
            done: NotifyCategoryPref::new(true, true, SoundPreset::Chime),
            subagent_start: NotifyCategoryPref::new(false, false, SoundPreset::Ping),
            subagent_end: NotifyCategoryPref::new(false, false, SoundPreset::Pong),
            shell_start: NotifyCategoryPref::new(false, false, SoundPreset::Tick),
            shell_end: NotifyCategoryPref::new(false, false, SoundPreset::Tock),
        }
    }
}

/// Master switch plus per-category preferences. Mirrors the shared `NotificationSettings`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    pub enabled: bool,
    pub categories: NotifyCategories,
    #[serde(default)]
    pub max_visible_toasts: MaxVisibleToasts,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            categories: NotifyCategories::default(),
            max_visible_toasts: MaxVisibleToasts::default(),
        }
    }
}

/// How many notification toasts the client shows at once. Always within `MIN..=MAX`; a whole number
/// sent from the client is clamped into range. Mirrors the shared `maxVisibleToasts` schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(into = "u8")]
pub struct MaxVisibleToasts(u8);

impl MaxVisibleToasts {
    pub const MIN: u8 = 3;
    pub const MAX: u8 = 10;
    pub const DEFAULT: Self = Self(3);

    pub fn clamped(count: i64) -> Self {
        Self(count.clamp(i64::from(Self::MIN), i64::from(Self::MAX)) as u8)
    }

    pub fn get(self) -> u8 {
        self.0
    }
}

impl Default for MaxVisibleToasts {
    fn default() -> Self {
        Self::DEFAULT
    }
}

impl MaxVisibleToasts {
    /// A whole number is clamped into range; anything else falls back to the default.
    pub fn from_json(value: &serde_json::Value) -> Self {
        whole_number_saturating(value).map(Self::clamped).unwrap_or_default()
    }
}

/// Never fails, so one bad value cannot reject the rest of the notification settings it rides with.
impl<'de> Deserialize<'de> for MaxVisibleToasts {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(Self::from_json(&value))
    }
}

/// A JSON whole number as i64, saturating one too large for i64; `None` for anything else.
pub(crate) fn whole_number_saturating(v: &serde_json::Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_u64().map(|_| i64::MAX))
}

impl From<MaxVisibleToasts> for u8 {
    fn from(count: MaxVisibleToasts) -> Self {
        count.0
    }
}

impl NotificationSettings {
    pub fn pref_for(&self, kind: NotifyKind) -> NotifyCategoryPref {
        match kind {
            NotifyKind::Waiting => self.categories.waiting,
            NotifyKind::Done => self.categories.done,
            NotifyKind::SubagentStart => self.categories.subagent_start,
            NotifyKind::SubagentEnd => self.categories.subagent_end,
            NotifyKind::ShellStart => self.categories.shell_start,
            NotifyKind::ShellEnd => self.categories.shell_end,
        }
    }

    /// Whether the master is on and the category wants either a visual or a sound. Gates both delivery
    /// and the NOTIFICATION-panel record so a disabled category leaves no trace.
    pub fn delivers(&self, kind: NotifyKind) -> bool {
        if !self.enabled {
            return false;
        }
        let pref = self.pref_for(kind);
        pref.notify || pref.sound
    }
}

/// When the dashboard page is shown. Mirrors the shared `DashboardShowOn`; `Both` covers launch and wake.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DashboardShowOn {
    #[default]
    Launch,
    Wake,
    Both,
}

/// How often the dashboard is shown at a matching moment. Mirrors the shared `DashboardFrequency`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DashboardFrequency {
    #[default]
    EveryTime,
    OncePerDay,
}

/// The page shown in front of the cockpit at launch / on wake from sleep. A blank `url` turns it off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSettings {
    pub url: String,
    pub show_on: DashboardShowOn,
    pub frequency: DashboardFrequency,
}

/// A named set of extra `claude` options the launch-options form offers. `args` is the text as typed;
/// the client parses it when the preset is used. Mirrors the shared `LaunchPreset`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPreset {
    pub name: String,
    pub args: String,
}

const MIB: u64 = 1024 * 1024;

/// How large a file the Viewer opens: over `confirm_bytes` it asks before reading, and over
/// `max_bytes` it refuses. Mirrors the shared `FileSizeLimits`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSizeLimits {
    pub confirm_bytes: u64,
    pub max_bytes: u64,
}

impl FileSizeLimits {
    pub const DEFAULT_CONFIRM_BYTES: u64 = 20 * MIB;
    pub const DEFAULT_MAX_BYTES: u64 = 200 * MIB;
    /// The smallest either size may be set to.
    pub const FLOOR_BYTES: u64 = MIB;
    /// The largest `max_bytes` may be set to.
    pub const CEILING_BYTES: u64 = 1024 * MIB;
}

impl Default for FileSizeLimits {
    fn default() -> Self {
        Self {
            confirm_bytes: Self::DEFAULT_CONFIRM_BYTES,
            max_bytes: Self::DEFAULT_MAX_BYTES,
        }
    }
}

/// How large one log file may get, in MB. Always within `MIN..=MAX`. Mirrors the shared
/// `logFileMaxMbSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct LogFileMaxMb(u8);

impl LogFileMaxMb {
    pub const MIN: u8 = 1;
    pub const MAX: u8 = 100;
    pub const DEFAULT: Self = Self(10);

    pub fn clamped(mb: i64) -> Self {
        Self(mb.clamp(i64::from(Self::MIN), i64::from(Self::MAX)) as u8)
    }

    pub fn get(self) -> u8 {
        self.0
    }

    pub fn bytes(self) -> u64 {
        u64::from(self.0) * 1024 * 1024
    }
}

impl Default for LogFileMaxMb {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Session status-footer material: token totals plus the epoch-ms starting points for live elapsed.
/// `turn` is measured from the most recent human prompt; `session` from the most recent compaction
/// (the whole transcript when it was never compacted).
/// Tokens/timestamps come from the transcript (no user setup). Account usage limits are global, not
/// per session, so they ride on `state.sync`'s `account_limits` rather than here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsage {
    pub turn_tokens: u64,
    pub session_tokens: u64,
    /// Tokens this session's subagents spent, counted apart from `session_tokens` because Claude Code
    /// keeps a subagent's conversation in its own transcript. 0 for servers that did not report it.
    #[serde(default)]
    pub subagent_tokens: u64,
    pub turn_started_at: u64,
    pub session_started_at: u64,
    /// The session's totals before its most recent compaction; absent when it was never compacted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before_compaction: Option<UsageBeforeCompaction>,
}

/// What [`SessionUsage`] counted from the transcript's start up to its most recent compaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBeforeCompaction {
    pub session_tokens: u64,
    pub subagent_tokens: u64,
    pub elapsed_ms: u64,
}

/// One window's snapshot distributed via state.sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CockpitTerminalInfo {
    /// The id of the owned PTY session (the session UUID when owned).
    pub cockpit_terminal_id: String,
    pub name: String,
    pub org: String,
    pub repo: String,
    /// The pane's working directory; the scanned repo containing it is the terminal's repo. Absent for
    /// old servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// State string (`waiting_input`/`running`/`idle`/`no_claude`/`unknown`).
    pub state: String,
    /// Summary of the first user utterance (null if absent).
    pub title: Option<String>,
    /// The running claude's session id (sid), used to build the client's resume command. Absent for
    /// windows where claude is not started, when sid detection fails, or with old servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sid: Option<String>,
    pub active: bool,
    /// Total number of running subagents (including nested). An orthogonal attribute populated
    /// whenever the background-agent tray is present, independent of the resolved lifecycle state
    /// (so it survives when the main session simultaneously reads as running). Optional for backward
    /// compatibility with older servers; 0/absent means no background subagent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running_subagents: Option<u32>,
    /// Number of persistent background shells (Bash run_in_background) whose output fd is still held
    /// by a live wrapper. Orthogonal to the primary state (meaningful in any state). Absent when zero
    /// or unfetched (older servers).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shells_running: Option<u32>,
    /// Number of running command-based Monitors (Claude Code's background watchers). Orthogonal to the
    /// primary state (meaningful in any state). Absent when zero or unfetched (older servers).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitors_running: Option<u32>,
    /// Number of MCP tool calls Claude Code moved to the background, read from its footer pill
    /// (they start no process of their own). Orthogonal to the primary state. Absent when zero or
    /// unfetched (older servers).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tasks_running: Option<u32>,
    /// Number of running vitest processes in this session's process subtree — the sustained signal for
    /// which worktree's tests are eating the CPU. Orthogonal to the primary state (meaningful in any
    /// state). Absent when zero or unfetched (older servers).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vitest_running: Option<u32>,
    /// Flag indicating the Claude Code usage limit has been reached. Detected from the limit banner
    /// text at the bottom of the screen. Orthogonal to the primary state (meaningful in any state).
    /// For backward compatibility with older servers, false is not sent (not sent = treated as false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub limited: bool,
    /// Flag indicating one of Claude Code's built-in menu/overlay screens (/usage, /status, /login,
    /// /model, /mcp, …) is open, detected from the captured screen. Orthogonal to the primary state:
    /// it only overrides the rendered state glyph. For backward compatibility with older servers,
    /// false is not sent (not sent = treated as false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub menu_open: bool,
    /// Flag indicating the latest turn ended on an API error (`API Error: …` near the bottom of the
    /// captured screen). Orthogonal to the primary state: it only overrides an idle state glyph. For
    /// backward compatibility with older servers, false is not sent (not sent = treated as false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub api_error: bool,
    /// Model id of the model answering in this terminal (e.g. `claude-opus-5`), for the session status
    /// footer. Read from Claude Code's statusLine while that bridge is in place (known from the
    /// session's first render, and following an in-session `/model` switch), otherwise from the newest
    /// assistant reply in the transcript. Absent for old servers and while no source knows it. It does
    /// not ride on `usage`, which a terminal without a readable transcript does not have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Token totals and elapsed anchors for the session status footer (absent for old servers, or
    /// while there is no readable transcript).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<SessionUsage>,
    /// How far a starting terminal has come. Absent once it is ready, when its start failed, and for
    /// old servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_step: Option<StartupStep>,
    /// The current batch of subagents while any of them is still running. Absent otherwise, and for
    /// old servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_progress: Option<SubagentProgress>,
    /// What a terminal waiting for input is waiting on: the tool call its `PermissionRequest` hook asked
    /// to approve, or else the question left unanswered in its transcript. Absent otherwise, and for
    /// old servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_prompt: Option<PendingPrompt>,
}

/// A tool call waiting on the user: an approval to run it, or an answer to the question it asks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PendingPrompt {
    Approval {
        tool: String,
        /// The command, file, URL or pattern the call would act on, when the tool has one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
    },
    Question { text: String },
}

/// How many of the current batch of subagents are done, and which still-running ones are quiet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentProgress {
    pub done: u32,
    pub total: u32,
    /// Longest quiet first.
    #[serde(default)]
    pub quiet: Vec<QuietSubagent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietSubagent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Epoch ms of its last write.
    pub quiet_since: u64,
}

/// The step a starting Cockpit Terminal is on, in order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StartupStep {
    /// The shell is up and claude is not in its process tree yet.
    Shell,
    /// claude is running and has not reported its session yet.
    Claude,
    /// claude has reported its session and its screen is not ready for input yet.
    Connect,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Control messages from client to server (discriminated by `t`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t")]
pub enum ClientMessage {
    #[serde(rename = "term.open", rename_all = "camelCase")]
    TermOpen {
        term_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cockpit_terminal_id: Option<String>,
        cols: u32,
        rows: u32,
        /// The client's id for this opening, which the server's log line repeats.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        op_id: Option<String>,
    },
    #[serde(rename = "term.resize", rename_all = "camelCase")]
    TermResize {
        term_id: String,
        cols: u32,
        rows: u32,
    },
    #[serde(rename = "term.select", rename_all = "camelCase")]
    TermSelect {
        term_id: String,
        cockpit_terminal_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        op_id: Option<String>,
    },
    /// What the client has to log. Each record is validated on its own (`crate::log_report`), so one
    /// that is refused does not take the others with it.
    #[serde(rename = "log.report")]
    LogReport {
        records: Vec<serde_json::Value>,
        dropped: u32,
    },
    #[serde(rename = "term.close", rename_all = "camelCase")]
    TermClose { term_id: String },
    /// Flow-control ACK. `bytes` is the amount xterm.js has finished writing (in UTF-16 code units).
    #[serde(rename = "term.ack", rename_all = "camelCase")]
    TermAck { term_id: String, bytes: u64 },
    #[serde(rename = "cockpitTerminal.new", rename_all = "camelCase")]
    CockpitTerminalNew {
        org: String,
        /// Extra arguments for this one `claude` launch. Empty for a plain new session; never remembered.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        claude_args: Vec<String>,
        /// Source Claude session id to fork into the new terminal (duplicate). Absent for a plain new session.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume_sid: Option<String>,
        /// The term of the view asking, whose size the terminal starts at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        term_id: Option<String>,
        /// The size the asking window last measured, for a window with no term open. Absent with no
        /// `term_id`: the size a view reported last.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cols: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rows: Option<u32>,
    },
    #[serde(rename = "cockpitTerminal.close", rename_all = "camelCase")]
    CockpitTerminalClose { cockpit_terminal_id: String },
    /// Tear the terminal down and bring it back under the same id, so its conversation resumes.
    #[serde(rename = "cockpitTerminal.restart", rename_all = "camelCase")]
    CockpitTerminalRestart {
        cockpit_terminal_id: String,
        /// The term of the view asking, whose size the terminal restarts at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        term_id: Option<String>,
        /// The size the asking window last measured, for a window with no term open. Absent with no
        /// `term_id`: the size a view reported last.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cols: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rows: Option<u32>,
    },
    /// Restart with extra arguments for this one `claude` launch. Unlike `CockpitTerminalRestart` it
    /// ends a running claude first; the conversation resumes under the same id.
    #[serde(rename = "cockpitTerminal.restartWithOptions", rename_all = "camelCase")]
    CockpitTerminalRestartWithOptions {
        cockpit_terminal_id: String,
        claude_args: Vec<String>,
        /// The term of the view asking, whose size the terminal restarts at.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        term_id: Option<String>,
        /// The size the asking window last measured, for a window with no term open. Absent with no
        /// `term_id`: the size a view reported last.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cols: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rows: Option<u32>,
    },
    /// New SESSION LIST display order (the full ordered list of cockpit terminal ids).
    #[serde(rename = "cockpitTerminal.reorder", rename_all = "camelCase")]
    CockpitTerminalReorder { order: Vec<String> },
    #[serde(rename = "state.refresh")]
    StateRefresh,
    /// Manual dismissal of a notification (the ✕ in the NOTIFICATION panel). Only dismissible
    /// notifications are removed.
    #[serde(rename = "notification.dismiss")]
    NotificationDismiss { id: String },
    /// Configuration change from SETTINGS (currently only the display language). The server persists
    /// it to config.json and distributes config.sync to all connections via watch.
    #[serde(rename = "config.update", rename_all = "camelCase")]
    ConfigUpdate { language: String },
    /// Opt-in toggle for the account-usage bridge from SETTINGS / the footer modal. Persisted to
    /// config.json and distributed via config.sync, like the language change.
    #[serde(rename = "config.setAccountUsage", rename_all = "camelCase")]
    ConfigSetAccountUsage { enabled: bool },
    /// Opt-in toggle for the global memo from SETTINGS. Persisted to config.json and distributed via
    /// config.sync, like the account-usage change.
    #[serde(rename = "config.setMemoEnabled", rename_all = "camelCase")]
    ConfigSetMemoEnabled { enabled: bool },
    /// External editor command change from SETTINGS. Persisted to config.json and distributed via
    /// config.sync, like the language change. A blank value clears it.
    #[serde(rename = "config.setEditor", rename_all = "camelCase")]
    ConfigSetEditor { editor: String },
    /// Photo shelf folder change from SETTINGS. Persisted to config.json and distributed via
    /// config.sync. A blank value goes back to the default folder.
    #[serde(rename = "config.setPhotoFolder", rename_all = "camelCase")]
    ConfigSetPhotoFolder { photo_folder: String },
    /// The saved launch-option presets from SETTINGS or the launch-options form, as a whole list.
    /// Persisted to config.json and distributed via config.sync.
    #[serde(rename = "config.setLaunchPresets", rename_all = "camelCase")]
    ConfigSetLaunchPresets { launch_presets: Vec<LaunchPreset> },
    /// Status-footer severity threshold change from SETTINGS. Persisted to config.json and distributed
    /// via config.sync, like the language change.
    #[serde(rename = "config.setFooterThresholds", rename_all = "camelCase")]
    ConfigSetFooterThresholds { footer_thresholds: FooterThresholds },
    /// Per-category notification switches change from SETTINGS. Persisted to config.json and
    /// distributed via config.sync, like the footer-thresholds change.
    #[serde(rename = "config.setNotifications", rename_all = "camelCase")]
    ConfigSetNotifications { notifications: NotificationSettings },
    /// Dashboard page change from SETTINGS. Persisted to config.json and distributed via config.sync,
    /// like the notification-switches change.
    #[serde(rename = "config.setDashboard", rename_all = "camelCase")]
    ConfigSetDashboard { dashboard: DashboardSettings },
    /// Viewer file-size limits change from SETTINGS. Persisted to config.json and distributed via
    /// config.sync, like the dashboard change.
    #[serde(rename = "config.setFileSizeLimits", rename_all = "camelCase")]
    ConfigSetFileSizeLimits { file_size_limits: FileSizeLimits },
    /// How large one log file may get, from SETTINGS. Clamped into range, persisted to config.json and
    /// distributed via config.sync.
    #[serde(rename = "config.setLogFileMaxMb", rename_all = "camelCase")]
    ConfigSetLogFileMaxMb { log_file_max_mb: i64 },
    /// Whether `server.log` takes new lines, from SETTINGS. Persisted to config.json and distributed
    /// via config.sync, which applies it.
    #[serde(rename = "config.setServerLogEnabled", rename_all = "camelCase")]
    ConfigSetServerLogEnabled { enabled: bool },
    /// Whether `operations.log` takes new lines, from SETTINGS. Persisted to config.json and
    /// distributed via config.sync, which applies it.
    #[serde(rename = "config.setOperationsLogEnabled", rename_all = "camelCase")]
    ConfigSetOperationsLogEnabled { enabled: bool },
    /// Install zashiki's Claude Code hooks + statusLine into ~/.claude/settings.json (first-run
    /// wizard or SETTINGS). Idempotent merge; the resulting hooks.status is broadcast.
    #[serde(rename = "hooks.register")]
    HooksRegister,
    /// Remove only zashiki's entries from ~/.claude/settings.json (restoring any wrapped legacy
    /// statusLine). The resulting hooks.status is broadcast.
    #[serde(rename = "hooks.unregister")]
    HooksUnregister,
    /// On-demand "Check for updates" from SETTINGS. The server checks GitHub Releases now and replies
    /// with an `update.check.result` (a newer version additionally lands as a notification).
    #[serde(rename = "update.check")]
    UpdateCheck,
    /// Trigger a self-update from the header Update button. On a Homebrew-cask desktop install this
    /// pre-downloads the cask, then a detached helper upgrades and relaunches; otherwise it opens the
    /// releases page. Progress is reported to all connections via `update.status`.
    #[serde(rename = "update.perform")]
    UpdatePerform,
    /// Re-read the signed-in Claude account and reply with `account.status`. When `restart_sessions`
    /// is true the server first restarts every Cockpit Terminal with `--resume` so their `claude`
    /// re-reads the switched account (the client sets it only after confirming, and only when running
    /// Cockpit Terminals exist).
    #[serde(rename = "account.refresh", rename_all = "camelCase")]
    AccountRefresh { restart_sessions: bool },
    /// Start the interactive `claude auth login` (browser OAuth) to sign in or switch accounts; on
    /// completion the server re-reads and broadcasts `account.status`.
    #[serde(rename = "account.login")]
    AccountLogin,
    /// Sign out via `claude auth logout`, then re-read and broadcast `account.status`.
    #[serde(rename = "account.logout")]
    AccountLogout,
    /// Re-scan the machine for Claude Code CLI installations and broadcast a fresh `runtime.info`
    /// (the SETTINGS "Claude Code" tab refresh).
    #[serde(rename = "runtime.query")]
    RuntimeQuery,
    /// Update the active Claude Code CLI. Offered only when the active install is the native
    /// installer (runs `claude update`); progress is broadcast via `runtime.update.status` and a
    /// fresh `runtime.info` follows on success.
    #[serde(rename = "runtime.update")]
    RuntimeUpdate,
}

/// Result of an on-demand update check, sent only to the requester so SETTINGS can show feedback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateCheckStatus {
    Available,
    UpToDate,
    Error,
}

/// Progress of an `update.perform`, broadcast to all connections. `running` while the download runs,
/// `relaunching` once the download is verified and the detached updater has started (the app is about
/// to quit, upgrade, and reopen), `opened` when the env isn't a cask install so the releases page was
/// opened instead, `failed` when the download or launching the updater fails (detail carries the brew
/// stderr tail). A failure during the detached upgrade is surfaced by the updater itself (a
/// notification plus `~/Library/Logs/zashiki/update.log`), not here, since the server is gone by then.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStatusState {
    Running,
    Relaunching,
    Opened,
    Failed,
}

/// How a detected `claude` CLI is managed on disk. The client maps each to a display label.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallMethod {
    Native,
    NpmGlobal,
    Volta,
    Homebrew,
    Unknown,
}

/// One detected Claude Code CLI installation (an element of `runtime.info`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeInstall {
    pub method: InstallMethod,
    /// Absolute, symlink-resolved path to the binary.
    pub path: String,
    /// Version reported by `<path> --version`; null when it could not be read.
    pub version: Option<String>,
    /// True for the single install resolved first on `$PATH` — the one that launches sessions.
    pub is_active: bool,
}

/// Progress of a `runtime.update`, broadcast to all connections. `unsupported` means the active
/// install is not the native installer, so in-app update is not offered for it (yet).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeUpdateState {
    Running,
    Done,
    Failed,
    Unsupported,
}

/// The kind of notify. `waiting` / `done` are Claude Code hook events; the rest are Background
/// Activity edges (subagent / background-shell start & end) emitted by the poller.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotifyKind {
    Waiting,
    Done,
    SubagentStart,
    SubagentEnd,
    ShellStart,
    ShellEnd,
}

/// The kind of Claude Code hook event.
/// prompt only refreshes (no notification), tool only feeds the session state, waiting/done deliver
/// notifications, subagent_end names one finished agent for the poller to account for, and
/// session_start tells which session a terminal's claude moved to on startup, `/resume` or `/clear`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HookKind {
    /// `SessionStart` — fired on startup, `--resume`/`--continue`, `/resume` and `/clear`.
    #[serde(rename = "session_start")]
    SessionStart,
    Prompt,
    Tool,
    Waiting,
    Done,
    /// `SubagentStop` — one background agent finished, named by `agent_id`. Two words on the wire,
    /// so it carries its own rename rather than the lowercase default.
    #[serde(rename = "subagent_end")]
    SubagentEnd,
    /// `PermissionRequest` — Claude Code is about to ask the user to approve the tool call named by
    /// `tool_name`, the main session's or a subagent's.
    Permission,
}

/// Request for `POST /api/hooks/event`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct HookEventRequest {
    pub kind: HookKind,
    /// The Claude Code session_id (the primary key for sid -> window resolution).
    #[serde(default)]
    pub sid: Option<String>,
    /// The cwd at hook firing time (a fallback key when resolution by sid fails).
    #[serde(default)]
    pub cwd: Option<String>,
    /// The agent that fired a `SubagentStop`, as Claude Code identifies it. Absent on every other
    /// kind, and on a Claude Code old enough not to report it.
    #[serde(default)]
    pub agent_id: Option<String>,
    /// The Cockpit Terminal the hook's claude runs in, inherited from the `ZK_COCKPIT_TERMINAL_ID`
    /// zashiki sets at launch. Absent for a claude zashiki did not launch.
    #[serde(default)]
    pub cockpit_terminal_id: Option<String>,
    /// The parent of the hook command's process, from which the server finds the claude that fired
    /// it — the terminal's own, or one it started such as `claude -p`.
    #[serde(default)]
    pub hook_parent_pid: Option<i64>,
    /// The tool a `permission` asks to run, or a `tool` ran. Absent on every other kind, and from an
    /// older hook script.
    #[serde(default)]
    pub tool_name: Option<String>,
    /// The few fields of that call's input the session info pane can show (command, path, URL, …),
    /// already cut short by the hook script; a `tool` carries them so the approval it ends can be
    /// matched. Absent on every other kind.
    #[serde(default)]
    pub tool_input: Option<serde_json::Value>,
    /// What a `waiting` puts on screen (`permission_prompt`, `elicitation_dialog`). Absent on every
    /// other kind, and from an older Claude Code.
    #[serde(default)]
    pub notification_type: Option<String>,
}

/// Response for `POST /api/hooks/event`. `ok` is always true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HookEventResponse {
    pub ok: bool,
    pub matched: bool,
}

/// Request for `POST /api/focus`. Resolved like a hook event (sid then cwd).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct FocusRequest {
    #[serde(default)]
    pub sid: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
}

/// Response for `POST /api/focus`. `cockpit_terminal_id` is present only when resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusResponse {
    pub resolved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cockpit_terminal_id: Option<String>,
}

/// One entry of `GET /api/cockpit-terminals/last-activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CockpitTerminalLastActivity {
    pub cockpit_terminal_id: String,
    /// Epoch ms of the last user activity: a typed key or a prompt sent to Claude.
    pub last_activity_at: u64,
}

/// Response for `GET /api/cockpit-terminals/last-activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CockpitTerminalLastActivityResponse {
    pub terminals: Vec<CockpitTerminalLastActivity>,
}

/// Response for `GET /api/cockpit-terminals/tail?id=`: the last lines of the visible screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CockpitTerminalTailResponse {
    pub lines: Vec<String>,
}

/// Which popover tab a session link belongs to: written in the conversation, handed to a tool, or a
/// page a tool could not read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionLinkTab {
    Conversation,
    AiReferenced,
    /// A page a tool could not read: its fetch or navigation failed or was denied.
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionLinkKind {
    Pr,
    Issue,
    Other,
}

/// Whether a GitHub pull request or issue is still open. `Merged` is only ever a pull request's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GithubState {
    Open,
    Closed,
    Merged,
}

/// The repository and number of a GitHub pull request or issue link, with its title and state once
/// they have been looked up.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct GithubLinkRef {
    pub owner: String,
    pub repo: String,
    pub number: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<GithubState>,
}

/// One URL seen in a Claude Session's transcript. A GitHub pull request or issue `url` is the
/// canonical `https://github.com/{owner}/{repo}/pull|issues/{n}`, whatever sub-page was seen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLink {
    pub url: String,
    pub tab: SessionLinkTab,
    pub kind: SessionLinkKind,
    /// `user` / `assistant` in the conversation tab; the tool name (`WebFetch`, `Bash`, …) otherwise.
    pub source: String,
    /// A title already known from the transcript (a WebSearch result's title).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github: Option<GithubLinkRef>,
    /// The linked page's own title, fetched for a link to another site.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_title: Option<String>,
    /// Present once the page's favicon is cached: the `origin` to ask `/api/session-links/favicon` for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon_origin: Option<String>,
    /// In the failed tab, who denied the access; absent when it was tried and failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub denied_by: Option<SessionEventDeniedBy>,
}

/// Which popover tab a session image belongs to: pasted by the user, or returned by a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionImageTab {
    Pasted,
    AiReferenced,
}

/// One image in a Claude Session's transcript, without its bytes; they are served by
/// `/api/cockpit-terminals/image` under `key`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionImage {
    /// The transcript entry's uuid and the image's position in it, `{uuid}:{index}`.
    pub key: String,
    pub tab: SessionImageTab,
    /// The `#N` Claude Code gave a pasted image.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paste_number: Option<u32>,
    /// `user` for a pasted image; the tool name (`Read`, …) otherwise.
    pub source: String,
    /// The base name of the file the tool read or saved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    pub media_type: String,
    pub byte_length: u64,
    /// Epoch ms of the transcript entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<u64>,
}

/// Response for `GET /api/cockpit-terminals/images?id=`: oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionImagesResponse {
    pub images: Vec<SessionImage>,
}

/// One text pasted into a Claude Session, without its full text; that is served by
/// `/api/cockpit-terminals/pasted-text` under `key`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedText {
    /// The prompt history entry's epoch ms and the paste's number, `{timestamp}:{pasteNumber}`.
    pub key: String,
    /// The `#N` Claude Code gave the paste.
    pub paste_number: u32,
    /// The `+M lines` Claude Code showed for it.
    pub line_count: u32,
    /// Up to the first two lines, each cut short.
    pub preview: Vec<String>,
    /// Epoch ms of the prompt it was pasted into.
    pub timestamp: u64,
}

/// Response for `GET /api/cockpit-terminals/pasted-texts?id=`: oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPastedTextsResponse {
    pub pasted_texts: Vec<PastedText>,
}

/// Where a task in Claude's task list stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionTaskStatus {
    Pending,
    InProgress,
    Completed,
}

/// One task in the task list Claude keeps for a Claude Session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTask {
    pub id: String,
    pub subject: String,
    /// What Claude shows while the task is in progress, such as "Running the tests".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_form: Option<String>,
    pub status: SessionTaskStatus,
}

/// Response for `GET /api/cockpit-terminals/tasks?id=`: in the order the tasks were created.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionTasksResponse {
    pub tasks: Vec<SessionTask>,
}

/// One commit a Claude Session made, as its repository has it now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCommit {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    /// The branch the commit was made on, when it is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Epoch ms of the commit's author time.
    pub timestamp: u64,
    pub added: u32,
    pub removed: u32,
    /// Whether a remote-tracking branch already contains the commit.
    pub pushed: bool,
    /// Whether the commit has more than one parent.
    pub merge: bool,
}

/// A pull request the Claude Session created.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionPullRequest {
    pub number: u64,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Response for `GET /api/cockpit-terminals/commits?id=`: in the order the commits were made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCommitsResponse {
    pub commits: Vec<SessionCommit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pull_request: Option<SessionPullRequest>,
}

/// Where a background task stands, from what can be observed: its completion notice and its process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundTaskPhase {
    Running,
    Ended,
    /// No notice and no process: the Claude Session ended under it.
    Disconnected,
}

/// What a background task runs: a Bash command, or an MCP tool call Claude Code moved to the
/// background (no process or output file of its own).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundTaskKind {
    Shell,
    Mcp,
}

/// One background Bash task of a Claude Session in a Cockpit Terminal. Times are epoch ms; ages are
/// left to the client so the response does not change every second.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTask {
    pub cockpit_terminal_id: String,
    pub org: String,
    pub repo: String,
    pub cwd: String,
    pub sid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub task_id: String,
    pub kind: BackgroundTaskKind,
    pub description: String,
    /// The Bash command, or the MCP tool's `server/tool` name.
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    pub phase: BackgroundTaskPhase,
    /// The notice's status (`completed` / `failed` / `killed` / `stopped`); absent before it arrives.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_modified_at: Option<u64>,
    /// The output's last non-blank line, read while running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_line: Option<String>,
    /// How many lines in a row at the end of the output repeat `last_line`.
    pub last_line_repeats: u32,
}

/// Response for `GET /api/background-tasks`: every Cockpit Terminal's tasks, launch order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BackgroundTasksResponse {
    pub tasks: Vec<BackgroundTask>,
}

/// Response for `GET /api/cockpit-terminals/links?id=`: newest appearance first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionLinksResponse {
    pub links: Vec<SessionLink>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionEventKind {
    Prompt,
    Read,
    Edit,
    Command,
    Web,
    Search,
    Subagent,
    Skill,
    Tool,
    Interrupt,
    Compaction,
    Thinking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionEventOutcome {
    Ok,
    Failed,
    Denied,
    Interrupted,
}

/// Who stopped a denied tool call: the user, a PreToolUse hook, the auto-mode classifier, or a
/// permission rule in settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionEventDeniedBy {
    User,
    Hook,
    Classifier,
    Rule,
}

/// One thing a Claude Session did, in transcript order. A tool call carries its outcome once its
/// result has been written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub at: u64,
    pub kind: SessionEventKind,
    /// One line: the prompt, thinking, path, command, URL, query, description, skill or tool name.
    pub text: String,
    /// The whole text, sent only when `text` had to be cut to one line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// The key a Summary row groups by: the file path for read/edit, the command group for a command.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub domains: Vec<String>,
    /// For a shell command, the programs (`curl`, `wget`) that reached `domains`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub via: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<SessionEventOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub denied_by: Option<SessionEventDeniedBy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_tokens: Option<u64>,
    /// For a subagent call, the agent whose transcript holds its steps.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
}

/// Response for `GET /api/cockpit-terminals/stats?id=` and
/// `GET /api/cockpit-terminals/subagent-stats?id=&agentId=`: oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionStatsResponse {
    pub events: Vec<SessionEvent>,
}

/// One Timeline event that matched a search, with its position among the Timeline's events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionSearchHit {
    pub position: usize,
    pub event: SessionEvent,
}

/// The hits in one Cockpit Terminal's current Claude Session, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchTerminal {
    pub cockpit_terminal_id: String,
    pub hits: Vec<SessionSearchHit>,
}

/// Response for `GET /api/cockpit-terminals/search?q=`: the newest conversation first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionSearchResponse {
    pub terminals: Vec<SessionSearchTerminal>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationItemKind {
    Prompt,
    AssistantText,
    ToolUse,
    ToolResult,
    Compact,
}

/// One entry of a Claude Session's conversation as its transcript recorded it, with images left out
/// and long text cut.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationItem {
    pub kind: ConversationItemKind,
    /// For a tool call, a one-line summary of what it was given.
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// How many images were left out.
    #[serde(skip_serializing_if = "is_zero")]
    pub images: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// Response for `GET /api/cockpit-terminals/history?id=&before=&limit=`: one page, oldest first, and
/// where the next older page ends (None once the page reaches the first entry).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CockpitTerminalHistoryResponse {
    pub items: Vec<ConversationItem>,
    pub next_before: Option<usize>,
}

/// In-app notification level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NotificationLevel {
    Info,
    Warn,
    Error,
}

/// An in-app notification (an element of notifications.sync). The field order is the wire order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    /// Deduplication key for identical notifications.
    pub id: String,
    pub level: NotificationLevel,
    pub title: String,
    /// Supplementary body text (null if absent).
    pub body: Option<String>,
    /// Creation time (epoch ms).
    pub created_at: u64,
    /// While true, the toast is not auto-dismissed.
    pub sticky: bool,
    /// Whether the user can dismiss it manually.
    pub dismissible: bool,
    /// Whether to show it as a toast (true when omitted). An error that has a separate surface
    /// (ErrorDialog) uses `Some(false)` to avoid double display. It appears in the panel regardless of
    /// this value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toast: Option<bool>,
    /// The Cockpit Terminal this entry belongs to. `Some` only for session activity events (the
    /// ACTIVITY view); `None` for system notifications. Its presence classifies the entry and drives
    /// auto-read when the target Cockpit Terminal becomes active.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cockpit_terminal_id: Option<String>,
    /// The session's title when an ACTIVITY entry was recorded, which outlives the terminal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    /// The session event behind an ACTIVITY entry, so the client can draw its icon and status color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notify_kind: Option<NotifyKind>,
}

/// Messages from server to client (discriminated by `t`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t")]
pub enum ServerMessage {
    #[serde(rename = "state.sync", rename_all = "camelCase")]
    StateSync {
        cockpit_terminals: Vec<CockpitTerminalInfo>,
        orgs: Vec<String>,
        /// org name -> display color. An empty map when omitted (tolerant of rolling updates).
        #[serde(default)]
        org_colors: BTreeMap<String, String>,
        /// org name -> display alias. An empty map when omitted (tolerant of rolling updates).
        #[serde(default)]
        org_aliases: BTreeMap<String, String>,
        /// Account-wide Claude Code usage, reconciled by the hub from every session's statusLine
        /// reading into one account-global value. Absent until the bridge has reported any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account_limits: Option<UsageLimits>,
    },
    #[serde(rename = "term.reconnect", rename_all = "camelCase")]
    TermReconnect { term_ids: Vec<String> },
    #[serde(rename = "notify", rename_all = "camelCase")]
    Notify {
        kind: NotifyKind,
        cockpit_terminal_id: String,
        title: String,
    },
    /// Selects a window without a notification. Broadcast on POST /api/focus.
    #[serde(rename = "select", rename_all = "camelCase")]
    Select { cockpit_terminal_id: String },
    #[serde(rename = "error")]
    Error { code: String, message: String },
    /// Distribution of live-applied settings (to all control connections right after connecting and
    /// on config.json changes). The wire form is flat. `language` is the persisted display language
    /// value (null when unset = defer to the client's browser detection).
    #[serde(rename = "config.sync", rename_all = "camelCase")]
    ConfigSync {
        notify_sound: bool,
        update_check: bool,
        language: Option<String>,
        account_usage: bool,
        memo_enabled: bool,
        editor: Option<String>,
        footer_thresholds: FooterThresholds,
        notifications: NotificationSettings,
        dashboard: DashboardSettings,
        file_size_limits: FileSizeLimits,
        log_file_max_mb: LogFileMaxMb,
        server_log_enabled: bool,
        operations_log_enabled: bool,
        photo_folder: String,
        launch_presets: Vec<LaunchPreset>,
    },
    /// Full distribution of in-app notifications (to all control connections right after connecting
    /// and on changes; a full replacement, not a diff).
    #[serde(rename = "notifications.sync")]
    NotificationsSync { items: Vec<Notification> },
    /// Distribution of the single app-wide memo (Markdown text; to all control connections right after
    /// connecting and whenever the memo is written or externally edited). A full replacement.
    #[serde(rename = "memo.sync", rename_all = "camelCase")]
    MemoSync { text: String },
    /// The newest images in the photo shelf's folder, newest first (to all control connections right
    /// after connecting and whenever the folder or its listing changes). `folder` is as configured.
    #[serde(rename = "photos.sync", rename_all = "camelCase")]
    PhotosSync {
        folder: String,
        photos: Vec<crate::photo_shelf::PhotoEntry>,
    },
    /// Whether zashiki's Claude Code integration is present in ~/.claude/settings.json (sent right
    /// after connecting and after each register/unregister). Drives the first-run wizard and the
    /// SETTINGS toggle. `status_line_conflict` means a non-zashiki statusLine is present (registering
    /// will wrap it to preserve it).
    #[serde(rename = "hooks.status", rename_all = "camelCase")]
    HooksStatus {
        hooks_registered: bool,
        status_line_registered: bool,
        status_line_conflict: bool,
    },
    /// Reply to a `update.check`, sent only to the requester. `version` carries the newer version when
    /// `status` is `available`, and is null otherwise.
    #[serde(rename = "update.check.result", rename_all = "camelCase")]
    UpdateCheckResult {
        status: UpdateCheckStatus,
        version: Option<String>,
    },
    /// Progress of an `update.perform`, broadcast to all connections. `detail` is null except on
    /// `failed`, where it carries the brew stderr tail.
    #[serde(rename = "update.status", rename_all = "camelCase")]
    UpdateStatus {
        state: UpdateStatusState,
        detail: Option<String>,
    },
    /// The signed-in Claude account (from `claude auth status`), sent right after connecting and again
    /// in reply to each `account.refresh`. `email` is null when not signed in or the status is
    /// unreadable. Auth is global per OS user, so this reflects every session at once.
    #[serde(rename = "account.status", rename_all = "camelCase")]
    AccountStatus {
        logged_in: bool,
        email: Option<String>,
    },
    /// The Claude Code CLI installations detected on this machine (sent right after connecting and in
    /// reply to each `runtime.query` / after a `runtime.update`). Exactly one is `isActive` when any
    /// resolve on `$PATH`.
    #[serde(rename = "runtime.info", rename_all = "camelCase")]
    RuntimeInfo { installs: Vec<ClaudeInstall> },
    /// Progress of a `runtime.update`, broadcast to all connections. `detail` carries the command
    /// output tail on `failed`.
    #[serde(rename = "runtime.update.status", rename_all = "camelCase")]
    RuntimeUpdateStatus {
        state: RuntimeUpdateState,
        detail: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_json(v: &impl Serialize) -> String {
        serde_json::to_string(v).unwrap()
    }

    #[test]
    fn delivers_requires_master_and_either_channel() {
        let mut settings = NotificationSettings::default();
        assert!(settings.delivers(NotifyKind::Waiting));
        settings.enabled = false;
        assert!(!settings.delivers(NotifyKind::Waiting));
        settings.enabled = true;
        settings.categories.done =
            NotifyCategoryPref { notify: false, sound: false, sound_type: SoundPreset::Chime };
        assert!(!settings.delivers(NotifyKind::Done));
        settings.categories.done =
            NotifyCategoryPref { notify: false, sound: true, sound_type: SoundPreset::Chime };
        assert!(settings.delivers(NotifyKind::Done));
    }

    // ---- client -> server: the wire JSON shape (t tag + camelCase) ----

    #[test]
    fn term_open_roundtrips_and_matches_wire() {
        let json = r#"{"t":"term.open","termId":"abc","cockpitTerminalId":"@3","cols":80,"rows":24}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::TermOpen {
                term_id: "abc".into(),
                cockpit_terminal_id: Some("@3".into()),
                cols: 80,
                rows: 24,
                op_id: None,
            }
        );
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn term_open_omits_absent_cockpit_terminal_id() {
        let json = r#"{"t":"term.open","termId":"abc","cols":80,"rows":24}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(
            msg,
            ClientMessage::TermOpen {
                cockpit_terminal_id: None,
                ..
            }
        ));
        assert_eq!(to_json(&msg), json); // cockpitTerminalId is omitted
    }

    #[test]
    fn term_ack_and_others() {
        for (json, expected) in [
            (
                r#"{"t":"term.ack","termId":"t1","bytes":4096}"#,
                ClientMessage::TermAck {
                    term_id: "t1".into(),
                    bytes: 4096,
                },
            ),
            (
                r#"{"t":"term.resize","termId":"t1","cols":120,"rows":40}"#,
                ClientMessage::TermResize {
                    term_id: "t1".into(),
                    cols: 120,
                    rows: 40,
                },
            ),
            (
                r#"{"t":"term.select","termId":"t1","cockpitTerminalId":"@2"}"#,
                ClientMessage::TermSelect {
                    term_id: "t1".into(),
                    cockpit_terminal_id: "@2".into(),
                    op_id: None,
                },
            ),
            (
                r#"{"t":"term.close","termId":"t1"}"#,
                ClientMessage::TermClose {
                    term_id: "t1".into(),
                },
            ),
            (
                r#"{"t":"cockpitTerminal.new","org":"charlie"}"#,
                ClientMessage::CockpitTerminalNew {
                    org: "charlie".into(),
                    claude_args: vec![],
                    resume_sid: None,
                    term_id: None,
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.new","org":"charlie","termId":"t1"}"#,
                ClientMessage::CockpitTerminalNew {
                    org: "charlie".into(),
                    claude_args: vec![],
                    resume_sid: None,
                    term_id: Some("t1".into()),
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.new","org":"charlie","cols":200,"rows":50}"#,
                ClientMessage::CockpitTerminalNew {
                    org: "charlie".into(),
                    claude_args: vec![],
                    resume_sid: None,
                    term_id: None,
                    cols: Some(200),
                    rows: Some(50),
                },
            ),
            (
                r#"{"t":"cockpitTerminal.new","org":"charlie","resumeSid":"1b4e28ba-2fa1-11d2-883f-0016d3cca427"}"#,
                ClientMessage::CockpitTerminalNew {
                    org: "charlie".into(),
                    claude_args: vec![],
                    resume_sid: Some("1b4e28ba-2fa1-11d2-883f-0016d3cca427".into()),
                    term_id: None,
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.new","org":"charlie","claudeArgs":["--chrome","--model","opus"]}"#,
                ClientMessage::CockpitTerminalNew {
                    org: "charlie".into(),
                    claude_args: vec!["--chrome".into(), "--model".into(), "opus".into()],
                    resume_sid: None,
                    term_id: None,
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.close","cockpitTerminalId":"@5"}"#,
                ClientMessage::CockpitTerminalClose {
                    cockpit_terminal_id: "@5".into(),
                },
            ),
            (
                r#"{"t":"cockpitTerminal.restart","cockpitTerminalId":"579fa8cf-4901-45cb-b9ec-17e229231a37"}"#,
                ClientMessage::CockpitTerminalRestart {
                    cockpit_terminal_id: "579fa8cf-4901-45cb-b9ec-17e229231a37".into(),
                    term_id: None,
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.restart","cockpitTerminalId":"579fa8cf-4901-45cb-b9ec-17e229231a37","termId":"t1"}"#,
                ClientMessage::CockpitTerminalRestart {
                    cockpit_terminal_id: "579fa8cf-4901-45cb-b9ec-17e229231a37".into(),
                    term_id: Some("t1".into()),
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.restartWithOptions","cockpitTerminalId":"579fa8cf-4901-45cb-b9ec-17e229231a37","claudeArgs":["--chrome"],"termId":"t1"}"#,
                ClientMessage::CockpitTerminalRestartWithOptions {
                    cockpit_terminal_id: "579fa8cf-4901-45cb-b9ec-17e229231a37".into(),
                    claude_args: vec!["--chrome".into()],
                    term_id: Some("t1".into()),
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.restartWithOptions","cockpitTerminalId":"579fa8cf-4901-45cb-b9ec-17e229231a37","claudeArgs":[]}"#,
                ClientMessage::CockpitTerminalRestartWithOptions {
                    cockpit_terminal_id: "579fa8cf-4901-45cb-b9ec-17e229231a37".into(),
                    claude_args: vec![],
                    term_id: None,
                    cols: None,
                    rows: None,
                },
            ),
            (
                r#"{"t":"cockpitTerminal.reorder","order":["a","b"]}"#,
                ClientMessage::CockpitTerminalReorder {
                    order: vec!["a".into(), "b".into()],
                },
            ),
            (r#"{"t":"state.refresh"}"#, ClientMessage::StateRefresh),
        ] {
            let msg: ClientMessage = serde_json::from_str(json).unwrap();
            assert_eq!(msg, expected);
            assert_eq!(to_json(&msg), json);
        }
    }

    // ---- server -> client ----

    #[test]
    fn state_sync_matches_wire() {
        let msg = ServerMessage::StateSync {
            cockpit_terminals: vec![CockpitTerminalInfo {
                cockpit_terminal_id: "@1".into(),
                name: "repo".into(),
                org: "org1".into(),
                repo: "repo".into(),
                cwd: None,
                state: "running".into(),
                title: None,
                sid: None,
                active: true,
                running_subagents: None,
                shells_running: None,
                monitors_running: None,
                mcp_tasks_running: None,
                vitest_running: None,
                limited: false,
                menu_open: false,
                api_error: false,
                model: None,
                usage: None,
                startup_step: None,
                subagent_progress: None,
                pending_prompt: None,
            }],
            orgs: vec!["org1".into()],
            org_colors: BTreeMap::from([("org1".to_string(), "#7ec699".to_string())]),
            org_aliases: BTreeMap::from([("org1".to_string(), "Team One".to_string())]),
            account_limits: None,
        };
        let json = r##"{"t":"state.sync","cockpitTerminals":[{"cockpitTerminalId":"@1","name":"repo","org":"org1","repo":"repo","state":"running","title":null,"active":true}],"orgs":["org1"],"orgColors":{"org1":"#7ec699"},"orgAliases":{"org1":"Team One"}}"##;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn state_sync_accepts_missing_org_colors() {
        // Backward compatibility with older servers: a missing orgColors collapses to an empty map.
        let json = r#"{"t":"state.sync","cockpitTerminals":[],"orgs":[]}"#;
        let msg: ServerMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ServerMessage::StateSync {
                cockpit_terminals: vec![],
                orgs: vec![],
                org_colors: BTreeMap::new(),
                org_aliases: BTreeMap::new(),
                account_limits: None,
            }
        );
    }

    #[test]
    fn server_messages_match_wire() {
        for (json, msg) in [
            (
                r#"{"t":"term.reconnect","termIds":["a","b"]}"#,
                ServerMessage::TermReconnect {
                    term_ids: vec!["a".into(), "b".into()],
                },
            ),
            (
                r#"{"t":"notify","kind":"waiting","cockpitTerminalId":"@1","title":"hi"}"#,
                ServerMessage::Notify {
                    kind: NotifyKind::Waiting,
                    cockpit_terminal_id: "@1".into(),
                    title: "hi".into(),
                },
            ),
            (
                r#"{"t":"select","cockpitTerminalId":"@1"}"#,
                ServerMessage::Select {
                    cockpit_terminal_id: "@1".into(),
                },
            ),
            (
                r#"{"t":"error","code":"unknown_org","message":"no"}"#,
                ServerMessage::Error {
                    code: "unknown_org".into(),
                    message: "no".into(),
                },
            ),
        ] {
            assert_eq!(to_json(&msg), json);
            assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
        }
    }

    #[test]
    fn cockpit_terminal_last_activity_is_camel_case() {
        assert_eq!(
            to_json(&CockpitTerminalLastActivityResponse {
                terminals: vec![CockpitTerminalLastActivity {
                    cockpit_terminal_id: "@1".into(),
                    last_activity_at: 1_700_000_000_000,
                }],
            }),
            r#"{"terminals":[{"cockpitTerminalId":"@1","lastActivityAt":1700000000000}]}"#
        );
    }

    #[test]
    fn focus_response_omits_cockpit_terminal_id_when_unresolved() {
        assert_eq!(
            to_json(&FocusResponse {
                resolved: true,
                cockpit_terminal_id: Some("@1".into()),
            }),
            r#"{"resolved":true,"cockpitTerminalId":"@1"}"#
        );
        assert_eq!(
            to_json(&FocusResponse {
                resolved: false,
                cockpit_terminal_id: None,
            }),
            r#"{"resolved":false}"#
        );
    }

    #[test]
    fn focus_request_defaults_absent_fields_to_none() {
        assert_eq!(
            serde_json::from_str::<FocusRequest>(r#"{"sid":"abc"}"#).unwrap(),
            FocusRequest {
                sid: Some("abc".into()),
                cwd: None,
            }
        );
        assert_eq!(
            serde_json::from_str::<FocusRequest>(r#"{}"#).unwrap(),
            FocusRequest { sid: None, cwd: None }
        );
    }

    #[test]
    fn unknown_tag_is_rejected() {
        assert!(serde_json::from_str::<ClientMessage>(r#"{"t":"bogus"}"#).is_err());
    }

    // ---- wire-shape coverage (notification.dismiss / config.sync /
    //      notifications.sync / CockpitTerminalInfo.runningSubagents) ----

    #[test]
    fn session_info_serializes_running_subagents_when_present() {
        let msg = ServerMessage::StateSync {
            cockpit_terminals: vec![CockpitTerminalInfo {
                cockpit_terminal_id: "@1".into(),
                name: "repo".into(),
                org: "o".into(),
                repo: "repo".into(),
                cwd: None,
                state: "running_bg_agent".into(),
                title: None,
                sid: None,
                active: true,
                running_subagents: Some(3),
                shells_running: None,
                monitors_running: None,
                mcp_tasks_running: None,
                vitest_running: None,
                limited: false,
                menu_open: false,
                api_error: false,
                model: None,
                usage: None,
                startup_step: None,
                subagent_progress: None,
                pending_prompt: None,
            }],
            orgs: vec![],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
            account_limits: None,
        };
        let json = r#"{"t":"state.sync","cockpitTerminals":[{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"running_bg_agent","title":null,"active":true,"runningSubagents":3}],"orgs":[],"orgColors":{},"orgAliases":{}}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn session_info_carries_the_startup_step_in_snake_case() {
        for (step, wire) in [
            (StartupStep::Shell, "shell"),
            (StartupStep::Claude, "claude"),
            (StartupStep::Connect, "connect"),
        ] {
            assert_eq!(to_json(&step), format!("\"{wire}\""));
        }
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"starting","title":null,"active":true,"startupStep":"shell"}"#;
        let info = serde_json::from_str::<CockpitTerminalInfo>(json).unwrap();
        assert_eq!(info.startup_step, Some(StartupStep::Shell));
        assert_eq!(to_json(&info), json);
    }

    #[test]
    fn session_info_round_trips_the_subagent_progress() {
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"running","title":null,"active":true,"subagentProgress":{"done":3,"total":8,"quiet":[{"label":"Fix the tests","quietSince":1700000000000},{"quietSince":1}]}}"#;
        let info = serde_json::from_str::<CockpitTerminalInfo>(json).unwrap();
        assert_eq!(
            info.subagent_progress,
            Some(SubagentProgress {
                done: 3,
                total: 8,
                quiet: vec![
                    QuietSubagent { label: Some("Fix the tests".to_string()), quiet_since: 1_700_000_000_000 },
                    QuietSubagent { label: None, quiet_since: 1 },
                ],
            })
        );
        assert_eq!(to_json(&info), json);
    }

    #[test]
    fn session_info_round_trips_the_pending_prompt() {
        for (wire, prompt) in [
            (
                r#"{"kind":"approval","tool":"Bash","target":"pnpm add -D vitest"}"#,
                PendingPrompt::Approval { tool: "Bash".into(), target: Some("pnpm add -D vitest".into()) },
            ),
            (r#"{"kind":"approval","tool":"mcp__x__y"}"#, PendingPrompt::Approval { tool: "mcp__x__y".into(), target: None }),
            (r#"{"kind":"question","text":"Table or cards?"}"#, PendingPrompt::Question { text: "Table or cards?".into() }),
        ] {
            let json = format!(
                r#"{{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"waiting_input","title":null,"active":true,"pendingPrompt":{wire}}}"#
            );
            let info = serde_json::from_str::<CockpitTerminalInfo>(&json).unwrap();
            assert_eq!(info.pending_prompt, Some(prompt));
            assert_eq!(to_json(&info), json);
        }
    }

    #[test]
    fn session_info_serializes_cwd_when_present() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "client".into(),
            cwd: Some("/ws/o/repo/packages/client".into()),
            state: "idle".into(),
            title: None,
            sid: None,
            active: false,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"client","cwd":"/ws/o/repo/packages/client","state":"idle","title":null,"active":false}"#;
        assert_eq!(to_json(&info), json);
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn session_info_serializes_shells_running_when_present() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "idle".into(),
            title: None,
            sid: None,
            active: false,
            running_subagents: None,
            shells_running: Some(2),
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"idle","title":null,"active":false,"shellsRunning":2}"#;
        assert_eq!(to_json(&info), json);
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn session_info_round_trips_monitors_running() {
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"idle","title":null,"active":false,"monitorsRunning":2}"#;
        let info: CockpitTerminalInfo = serde_json::from_str(json).unwrap();
        assert_eq!(info.monitors_running, Some(2));
        assert!(serde_json::to_string(&info).unwrap().contains(r#""monitorsRunning":2"#));
    }

    #[test]
    fn session_info_round_trips_mcp_tasks_running() {
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"idle","title":null,"active":false,"mcpTasksRunning":2}"#;
        let info: CockpitTerminalInfo = serde_json::from_str(json).unwrap();
        assert_eq!(info.mcp_tasks_running, Some(2));
        assert!(serde_json::to_string(&info).unwrap().contains(r#""mcpTasksRunning":2"#));
    }

    #[test]
    fn session_info_serializes_vitest_running_when_present() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "running".into(),
            title: None,
            sid: None,
            active: true,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: Some(4),
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"running","title":null,"active":true,"vitestRunning":4}"#;
        assert_eq!(to_json(&info), json);
        // Backward compatibility with older servers: a missing vitestRunning collapses to None.
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn session_info_omits_running_subagents_when_absent() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "running".into(),
            title: None,
            sid: None,
            active: false,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"running","title":null,"active":false}"#;
        assert_eq!(to_json(&info), json);
        // Backward compatibility with older servers: a missing runningSubagents collapses to None.
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn session_info_serializes_sid_when_present() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "running".into(),
            title: None,
            sid: Some("0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f".into()),
            active: true,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"running","title":null,"sid":"0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f","active":true}"#;
        assert_eq!(to_json(&info), json);
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn state_sync_serializes_account_limits() {
        let msg = ServerMessage::StateSync {
            cockpit_terminals: vec![],
            orgs: vec![],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
            account_limits: Some(UsageLimits {
                five_hour: Some(UsageLimit {
                    used_percent: 42,
                    resets_at: Some(1_700_010_000_000),
                }),
                week: Some(UsageLimit {
                    used_percent: 61,
                    resets_at: None,
                }),
                captured_at: Some(1_700_010_050_000),
            }),
        };
        let json = r#"{"t":"state.sync","cockpitTerminals":[],"orgs":[],"orgColors":{},"orgAliases":{},"accountLimits":{"fiveHour":{"usedPercent":42,"resetsAt":1700010000000},"week":{"usedPercent":61},"capturedAt":1700010050000}}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn session_info_serializes_transcript_usage() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "idle".into(),
            title: None,
            sid: None,
            active: false,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: None,
            usage: Some(SessionUsage {
                turn_tokens: 0,
                session_tokens: 500,
                subagent_tokens: 300,
                turn_started_at: 10,
                session_started_at: 10,
                before_compaction: None,
            }),
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"idle","title":null,"active":false,"usage":{"turnTokens":0,"sessionTokens":500,"subagentTokens":300,"turnStartedAt":10,"sessionStartedAt":10}}"#;
        assert_eq!(to_json(&info), json);
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn session_usage_round_trips_the_totals_before_compaction() {
        let usage = SessionUsage {
            turn_tokens: 1,
            session_tokens: 2,
            subagent_tokens: 0,
            turn_started_at: 3,
            session_started_at: 4,
            before_compaction: Some(UsageBeforeCompaction {
                session_tokens: 500,
                subagent_tokens: 300,
                elapsed_ms: 60_000,
            }),
        };
        let json = r#"{"turnTokens":1,"sessionTokens":2,"subagentTokens":0,"turnStartedAt":3,"sessionStartedAt":4,"beforeCompaction":{"sessionTokens":500,"subagentTokens":300,"elapsedMs":60000}}"#;
        assert_eq!(to_json(&usage), json);
        assert_eq!(serde_json::from_str::<SessionUsage>(json).unwrap(), usage);
    }

    #[test]
    fn session_usage_reads_a_server_that_reports_no_subagent_tokens_as_zero() {
        let json = r#"{"turnTokens":1,"sessionTokens":2,"turnStartedAt":3,"sessionStartedAt":4}"#;
        let usage: SessionUsage = serde_json::from_str(json).unwrap();
        assert_eq!(usage.subagent_tokens, 0);
    }

    #[test]
    fn session_info_round_trips_the_model_without_any_usage() {
        let info = CockpitTerminalInfo {
            cockpit_terminal_id: "@1".into(),
            name: "repo".into(),
            org: "o".into(),
            repo: "repo".into(),
            cwd: None,
            state: "idle".into(),
            title: None,
            sid: None,
            active: false,
            running_subagents: None,
            shells_running: None,
            monitors_running: None,
            mcp_tasks_running: None,
            vitest_running: None,
            limited: false,
            menu_open: false,
            api_error: false,
            model: Some("claude-opus-5".into()),
            usage: None,
            startup_step: None,
            subagent_progress: None,
            pending_prompt: None,
        };
        let json = r#"{"cockpitTerminalId":"@1","name":"repo","org":"o","repo":"repo","state":"idle","title":null,"active":false,"model":"claude-opus-5"}"#;
        assert_eq!(to_json(&info), json);
        assert_eq!(serde_json::from_str::<CockpitTerminalInfo>(json).unwrap(), info);
    }

    #[test]
    fn notification_dismiss_roundtrips_and_matches_wire() {
        let json = r#"{"t":"notification.dismiss","id":"restart-required"}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::NotificationDismiss {
                id: "restart-required".into(),
            }
        );
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_sync_matches_wire() {
        let msg = ServerMessage::ConfigSync {
            notify_sound: true,
            update_check: true,
            language: Some("ja".into()),
            account_usage: false,
            memo_enabled: false,
            editor: Some("cursor -g".into()),
            footer_thresholds: FooterThresholds::default(),
            notifications: NotificationSettings::default(),
            dashboard: DashboardSettings {
                url: "file:///Users/me/board.html".into(),
                show_on: DashboardShowOn::Both,
                frequency: DashboardFrequency::OncePerDay,
            },
            file_size_limits: FileSizeLimits {
                confirm_bytes: 5 * 1024 * 1024,
                max_bytes: 50 * 1024 * 1024,
            },
            log_file_max_mb: LogFileMaxMb::clamped(20),
            server_log_enabled: true,
            operations_log_enabled: false,
            photo_folder: "~/Pictures/In box".into(),
            launch_presets: vec![LaunchPreset {
                name: "Chrome".into(),
                args: "--chrome".into(),
            }],
        };
        let json = concat!(
            r#"{"t":"config.sync","notifySound":true,"updateCheck":true,"language":"ja","accountUsage":false,"memoEnabled":false,"editor":"cursor -g","footerThresholds":"#,
            r#"{"usagePercent":{"warn":{"enabled":true,"value":50},"high":{"enabled":true,"value":75},"crit":{"enabled":true,"value":91}},"#,
            r#""sessionTokens":{"warn":{"enabled":true,"value":1500000},"crit":{"enabled":true,"value":3000000}},"#,
            r#""elapsedMs":{"crit":{"enabled":true,"value":86400000}}},"#,
            r#""notifications":{"enabled":true,"categories":{"waiting":{"notify":true,"sound":true,"soundType":"descend"},"done":{"notify":true,"sound":true,"soundType":"chime"},"subagentStart":{"notify":false,"sound":false,"soundType":"ping"},"subagentEnd":{"notify":false,"sound":false,"soundType":"pong"},"shellStart":{"notify":false,"sound":false,"soundType":"tick"},"shellEnd":{"notify":false,"sound":false,"soundType":"tock"}},"maxVisibleToasts":3},"#,
            r#""dashboard":{"url":"file:///Users/me/board.html","showOn":"both","frequency":"once_per_day"},"#,
            r#""fileSizeLimits":{"confirmBytes":5242880,"maxBytes":52428800},"#,
            r#""logFileMaxMb":20,"serverLogEnabled":true,"operationsLogEnabled":false,"photoFolder":"~/Pictures/In box","#,
            r#""launchPresets":[{"name":"Chrome","args":"--chrome"}]"#,
            r#"}"#
        );
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn config_sync_language_null_when_unset() {
        let msg = ServerMessage::ConfigSync {
            notify_sound: true,
            update_check: false,
            language: None,
            account_usage: true,
            memo_enabled: true,
            editor: None,
            footer_thresholds: FooterThresholds::default(),
            notifications: NotificationSettings::default(),
            dashboard: DashboardSettings::default(),
            file_size_limits: FileSizeLimits::default(),
            log_file_max_mb: LogFileMaxMb::default(),
            server_log_enabled: false,
            operations_log_enabled: true,
            photo_folder: "~/Downloads".into(),
            launch_presets: vec![],
        };
        let json = concat!(
            r#"{"t":"config.sync","notifySound":true,"updateCheck":false,"language":null,"accountUsage":true,"memoEnabled":true,"editor":null,"footerThresholds":"#,
            r#"{"usagePercent":{"warn":{"enabled":true,"value":50},"high":{"enabled":true,"value":75},"crit":{"enabled":true,"value":91}},"#,
            r#""sessionTokens":{"warn":{"enabled":true,"value":1500000},"crit":{"enabled":true,"value":3000000}},"#,
            r#""elapsedMs":{"crit":{"enabled":true,"value":86400000}}},"#,
            r#""notifications":{"enabled":true,"categories":{"waiting":{"notify":true,"sound":true,"soundType":"descend"},"done":{"notify":true,"sound":true,"soundType":"chime"},"subagentStart":{"notify":false,"sound":false,"soundType":"ping"},"subagentEnd":{"notify":false,"sound":false,"soundType":"pong"},"shellStart":{"notify":false,"sound":false,"soundType":"tick"},"shellEnd":{"notify":false,"sound":false,"soundType":"tock"}},"maxVisibleToasts":3},"#,
            r#""dashboard":{"url":"","showOn":"launch","frequency":"every_time"},"#,
            r#""fileSizeLimits":{"confirmBytes":20971520,"maxBytes":209715200},"#,
            r#""logFileMaxMb":10,"serverLogEnabled":false,"operationsLogEnabled":true,"photoFolder":"~/Downloads","launchPresets":[]"#,
            r#"}"#
        );
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn config_update_roundtrips_and_matches_wire() {
        let json = r#"{"t":"config.update","language":"en"}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::ConfigUpdate { language: "en".into() });
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_account_usage_roundtrips_and_matches_wire() {
        let json = r#"{"t":"config.setAccountUsage","enabled":true}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::ConfigSetAccountUsage { enabled: true });
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_memo_enabled_roundtrips_and_matches_wire() {
        let json = r#"{"t":"config.setMemoEnabled","enabled":true}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::ConfigSetMemoEnabled { enabled: true });
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_launch_presets_roundtrips_and_matches_wire() {
        let json = concat!(
            r#"{"t":"config.setLaunchPresets","launchPresets":"#,
            r#"[{"name":"Chrome","args":"--chrome"},{"name":"Brief","args":"--append-system-prompt \"be brief\""}]}"#
        );
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::ConfigSetLaunchPresets {
                launch_presets: vec![
                    LaunchPreset { name: "Chrome".into(), args: "--chrome".into() },
                    LaunchPreset {
                        name: "Brief".into(),
                        args: r#"--append-system-prompt "be brief""#.into(),
                    },
                ],
            }
        );
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_dashboard_roundtrips_and_matches_wire() {
        let json = concat!(
            r#"{"t":"config.setDashboard","dashboard":"#,
            r#"{"url":"https://dash.example/board","showOn":"wake","frequency":"once_per_day"}}"#
        );
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::ConfigSetDashboard {
                dashboard: DashboardSettings {
                    url: "https://dash.example/board".into(),
                    show_on: DashboardShowOn::Wake,
                    frequency: DashboardFrequency::OncePerDay,
                },
            }
        );
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_file_size_limits_roundtrips_and_matches_wire() {
        let json = r#"{"t":"config.setFileSizeLimits","fileSizeLimits":{"confirmBytes":1048576,"maxBytes":2097152}}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::ConfigSetFileSizeLimits {
                file_size_limits: FileSizeLimits {
                    confirm_bytes: 1024 * 1024,
                    max_bytes: 2 * 1024 * 1024,
                },
            }
        );
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn config_set_notifications_reads_max_visible_toasts_clamped_and_defaults_when_absent() {
        let max = |extra: &str| {
            let json = format!(
                r#"{{"t":"config.setNotifications","notifications":{{"enabled":true,"categories":{}{extra}}}}}"#,
                serde_json::to_string(&NotifyCategories::default()).unwrap()
            );
            match serde_json::from_str::<ClientMessage>(&json).unwrap() {
                ClientMessage::ConfigSetNotifications { notifications } => {
                    notifications.max_visible_toasts.get()
                }
                other => panic!("unexpected {other:?}"),
            }
        };
        assert_eq!(max(""), 3);
        assert_eq!(max(r#","maxVisibleToasts":6"#), 6);
        assert_eq!(max(r#","maxVisibleToasts":1"#), 3);
        assert_eq!(max(r#","maxVisibleToasts":42"#), 10);
    }

    #[test]
    fn config_set_notifications_keeps_other_fields_when_max_visible_toasts_is_malformed() {
        let categories = NotifyCategories {
            done: NotifyCategoryPref { notify: false, sound: true, sound_type: SoundPreset::Bell },
            ..Default::default()
        };
        let categories_json = serde_json::to_string(&categories).unwrap();
        for (raw, expected) in
            [("4.5", 3), ("null", 3), (r#""5""#, 3), ("18446744073709551615", 10)]
        {
            let json = format!(
                r#"{{"t":"config.setNotifications","notifications":{{"enabled":false,"categories":{categories_json},"maxVisibleToasts":{raw}}}}}"#
            );
            let msg: ClientMessage = serde_json::from_str(&json)
                .unwrap_or_else(|e| panic!("{raw} should not reject the message: {e}"));
            let ClientMessage::ConfigSetNotifications { notifications } = msg else {
                panic!("unexpected {msg:?}");
            };
            assert!(!notifications.enabled, "{raw}");
            assert_eq!(notifications.categories, categories, "{raw}");
            assert_eq!(notifications.max_visible_toasts.get(), expected, "{raw}");
        }
    }

    #[test]
    fn notification_settings_serializes_max_visible_toasts_as_a_camel_case_number() {
        let settings = NotificationSettings {
            max_visible_toasts: MaxVisibleToasts::clamped(5),
            ..Default::default()
        };
        assert_eq!(serde_json::to_value(settings).unwrap()["maxVisibleToasts"], 5);
    }

    #[test]
    fn log_file_max_mb_defaults_to_10_and_clamps_into_1_to_100() {
        assert_eq!(LogFileMaxMb::default().get(), 10);
        assert_eq!(LogFileMaxMb::clamped(0).get(), 1);
        assert_eq!(LogFileMaxMb::clamped(i64::MAX).get(), 100);
        assert_eq!(LogFileMaxMb::clamped(2).bytes(), 2 * 1024 * 1024);
    }

    #[test]
    fn log_report_and_log_file_max_mb_match_the_wire() {
        for json in [
            r#"{"t":"config.setLogFileMaxMb","logFileMaxMb":12}"#,
            r#"{"t":"config.setServerLogEnabled","enabled":false}"#,
            r#"{"t":"config.setOperationsLogEnabled","enabled":true}"#,
            r#"{"t":"log.report","records":[{"agoMs":1,"entry":{"kind":"error","message":"x"}}],"dropped":2}"#,
            r#"{"t":"term.select","termId":"t1","cockpitTerminalId":"@1","opId":"op-1"}"#,
        ] {
            let msg: ClientMessage = serde_json::from_str(json).unwrap();
            assert_eq!(to_json(&msg), json);
        }
    }

    #[test]
    fn update_check_roundtrips_and_matches_wire() {
        let json = r#"{"t":"update.check"}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::UpdateCheck);
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn update_perform_roundtrips_and_matches_wire() {
        let json = r#"{"t":"update.perform"}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::UpdatePerform);
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn account_refresh_roundtrips_and_matches_wire() {
        let json = r#"{"t":"account.refresh","restartSessions":true}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(msg, ClientMessage::AccountRefresh { restart_sessions: true });
        assert_eq!(to_json(&msg), json);
    }

    #[test]
    fn account_login_and_logout_roundtrip_and_match_wire() {
        for (json, want) in [
            (r#"{"t":"account.login"}"#, ClientMessage::AccountLogin),
            (r#"{"t":"account.logout"}"#, ClientMessage::AccountLogout),
        ] {
            let msg: ClientMessage = serde_json::from_str(json).unwrap();
            assert_eq!(msg, want);
            assert_eq!(to_json(&msg), json);
        }
    }

    #[test]
    fn account_status_matches_wire() {
        let signed_in = ServerMessage::AccountStatus {
            logged_in: true,
            email: Some("user@example.com".into()),
        };
        assert_eq!(
            to_json(&signed_in),
            r#"{"t":"account.status","loggedIn":true,"email":"user@example.com"}"#
        );
        let signed_out = ServerMessage::AccountStatus {
            logged_in: false,
            email: None,
        };
        assert_eq!(
            to_json(&signed_out),
            r#"{"t":"account.status","loggedIn":false,"email":null}"#
        );
    }

    #[test]
    fn update_status_matches_wire() {
        let running = ServerMessage::UpdateStatus {
            state: UpdateStatusState::Running,
            detail: None,
        };
        assert_eq!(
            to_json(&running),
            r#"{"t":"update.status","state":"running","detail":null}"#
        );
        let failed = ServerMessage::UpdateStatus {
            state: UpdateStatusState::Failed,
            detail: Some("boom".into()),
        };
        assert_eq!(
            to_json(&failed),
            r#"{"t":"update.status","state":"failed","detail":"boom"}"#
        );
    }

    #[test]
    fn update_check_result_matches_wire() {
        let available = ServerMessage::UpdateCheckResult {
            status: UpdateCheckStatus::Available,
            version: Some("0.2.0".into()),
        };
        assert_eq!(
            to_json(&available),
            r#"{"t":"update.check.result","status":"available","version":"0.2.0"}"#
        );
        let up_to_date = ServerMessage::UpdateCheckResult {
            status: UpdateCheckStatus::UpToDate,
            version: None,
        };
        assert_eq!(
            to_json(&up_to_date),
            r#"{"t":"update.check.result","status":"upToDate","version":null}"#
        );
    }

    #[test]
    fn runtime_info_matches_wire() {
        let msg = ServerMessage::RuntimeInfo {
            installs: vec![
                ClaudeInstall {
                    method: InstallMethod::Native,
                    path: "/Users/x/.local/share/claude/versions/2.1.236".into(),
                    version: Some("2.1.236".into()),
                    is_active: true,
                },
                ClaudeInstall {
                    method: InstallMethod::NpmGlobal,
                    path: "/opt/node/bin/claude".into(),
                    version: None,
                    is_active: false,
                },
            ],
        };
        assert_eq!(
            to_json(&msg),
            r#"{"t":"runtime.info","installs":[{"method":"native","path":"/Users/x/.local/share/claude/versions/2.1.236","version":"2.1.236","isActive":true},{"method":"npm_global","path":"/opt/node/bin/claude","version":null,"isActive":false}]}"#
        );
    }

    #[test]
    fn runtime_update_status_matches_wire() {
        let running = ServerMessage::RuntimeUpdateStatus {
            state: RuntimeUpdateState::Running,
            detail: None,
        };
        assert_eq!(
            to_json(&running),
            r#"{"t":"runtime.update.status","state":"running","detail":null}"#
        );
        let unsupported = ServerMessage::RuntimeUpdateStatus {
            state: RuntimeUpdateState::Unsupported,
            detail: None,
        };
        assert_eq!(
            to_json(&unsupported),
            r#"{"t":"runtime.update.status","state":"unsupported","detail":null}"#
        );
    }

    #[test]
    fn runtime_query_and_update_roundtrip() {
        assert_eq!(
            serde_json::from_str::<ClientMessage>(r#"{"t":"runtime.query"}"#).unwrap(),
            ClientMessage::RuntimeQuery
        );
        assert_eq!(
            serde_json::from_str::<ClientMessage>(r#"{"t":"runtime.update"}"#).unwrap(),
            ClientMessage::RuntimeUpdate
        );
    }

    #[test]
    fn notifications_sync_matches_wire() {
        let msg = ServerMessage::NotificationsSync {
            items: vec![
                Notification {
                    id: "restart-required".into(),
                    level: NotificationLevel::Warn,
                    title: "cfg".into(),
                    body: Some("b".into()),
                    created_at: 1000,
                    sticky: true,
                    dismissible: false,
                    toast: None,
                    cockpit_terminal_id: None,
                    session_title: None,
                    notify_kind: None,
                },
                Notification {
                    id: "n2".into(),
                    level: NotificationLevel::Info,
                    title: "t".into(),
                    body: None,
                    created_at: 2000,
                    sticky: false,
                    dismissible: true,
                    toast: None,
                    cockpit_terminal_id: None,
                    session_title: None,
                    notify_kind: None,
                },
            ],
        };
        let json = r#"{"t":"notifications.sync","items":[{"id":"restart-required","level":"warn","title":"cfg","body":"b","createdAt":1000,"sticky":true,"dismissible":false},{"id":"n2","level":"info","title":"t","body":null,"createdAt":2000,"sticky":false,"dismissible":true}]}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn error_notification_wire_carries_toast_false() {
        let msg = ServerMessage::NotificationsSync {
            items: vec![Notification {
                id: "e1".into(),
                level: NotificationLevel::Error,
                title: "internal".into(),
                body: Some("boom".into()),
                created_at: 3000,
                sticky: false,
                dismissible: true,
                toast: Some(false),
                cockpit_terminal_id: None,
                session_title: None,
                notify_kind: None,
            }],
        };
        let json = r#"{"t":"notifications.sync","items":[{"id":"e1","level":"error","title":"internal","body":"boom","createdAt":3000,"sticky":false,"dismissible":true,"toast":false}]}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn activity_notification_wire_carries_cockpit_terminal_id() {
        let msg = ServerMessage::NotificationsSync {
            items: vec![Notification {
                id: "a1".into(),
                level: NotificationLevel::Warn,
                title: "応答待ち repo-a".into(),
                body: None,
                created_at: 4000,
                sticky: false,
                dismissible: true,
                toast: Some(false),
                cockpit_terminal_id: Some("@3".into()),
                session_title: Some("Fix the login form".to_string()),
                notify_kind: Some(NotifyKind::Waiting),
            }],
        };
        let json = r#"{"t":"notifications.sync","items":[{"id":"a1","level":"warn","title":"応答待ち repo-a","body":null,"createdAt":4000,"sticky":false,"dismissible":true,"toast":false,"cockpitTerminalId":"@3","sessionTitle":"Fix the login form","notifyKind":"waiting"}]}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn memo_sync_matches_wire() {
        let msg = ServerMessage::MemoSync {
            text: "# Memo\n".to_string(),
        };
        let json = r##"{"t":"memo.sync","text":"# Memo\n"}"##;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn photos_sync_matches_wire() {
        let msg = ServerMessage::PhotosSync {
            folder: "~/Downloads".into(),
            photos: vec![crate::photo_shelf::PhotoEntry {
                name: "IMG_1.HEIC".into(),
                arrived_ms: 1_700_000_000_123,
                arrived: true,
            }],
        };
        let json = r#"{"t":"photos.sync","folder":"~/Downloads","photos":[{"name":"IMG_1.HEIC","arrivedMs":1700000000123,"arrived":true}]}"#;
        assert_eq!(to_json(&msg), json);
        assert_eq!(serde_json::from_str::<ServerMessage>(json).unwrap(), msg);
    }

    #[test]
    fn config_set_photo_folder_roundtrips_and_matches_wire() {
        let json = r#"{"t":"config.setPhotoFolder","photoFolder":"~/Pictures"}"#;
        let msg: ClientMessage = serde_json::from_str(json).unwrap();
        assert_eq!(
            msg,
            ClientMessage::ConfigSetPhotoFolder {
                photo_folder: "~/Pictures".into()
            }
        );
    }
}
