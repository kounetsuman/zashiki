use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use tokio::sync::broadcast;

use crate::account_status::AccountStatus;
use crate::claude_settings::RegistrationStatus;
use crate::control::ConfigView;
use crate::logs::Logs;
use crate::photo_shelf::PhotoEntry;
use crate::hooks::{notify_delivery, MacNotification, MacNotify, NotifyEvent, NotifyMode};
use crate::protocol::{ClaudeInstall, Notification, RuntimeUpdateState, ServerMessage, CockpitTerminalInfo, UsageLimit, UsageLimits};
use crate::status_poller::StateSnapshot;

struct HubState {
    config: ConfigView,
    /// The notification channel (ZK_NOTIFY; web/macos/both/off), for delivery routing in `notify`.
    notify_mode: NotifyMode,
    /// The macOS notification executor (terminal-notifier by default; a no-op until set by runtime).
    mac_notify: MacNotify,
    notifications: Vec<Notification>,
    snapshot: StateSnapshot,
    /// Terminals created since the last status pass that included them. A pass that began before a
    /// creation does not list it, so these rows ride along in every published snapshot until one does.
    created_pending: Vec<CockpitTerminalInfo>,
    /// Each Cockpit Terminal's most recent Claude Session, kept after it exits so the tasks it left
    /// behind can still be listed.
    claude_sessions_seen: HashMap<String, ClaudeSessionSource>,
    /// Terminals relaunched recently, with when their mark was set. See [`ControlHub::mark_restarted`].
    relaunching: HashMap<String, Instant>,
    /// The single app-wide memo (Markdown), delivered on connect and re-broadcast on any change.
    memo: String,
    /// The photo shelf's folder (as configured) and its newest images, delivered on connect and
    /// re-broadcast when either changes.
    photos: (String, Vec<PhotoEntry>),
    /// Presence of zashiki's integration in ~/.claude/settings.json, delivered on connect and after
    /// register/unregister. Defaults to "not registered" until the startup probe (runtime) sets it.
    hooks_status: RegistrationStatus,
    /// The signed-in Claude account, delivered on connect and re-read on each account.refresh. Defaults
    /// to logged-out until the startup probe (runtime) sets it.
    account_status: AccountStatus,
    /// The Claude Code CLI installations detected on this machine (active + leftovers), delivered on
    /// connect and re-scanned on each runtime.query / after a runtime.update. Empty until the startup
    /// scan (runtime) fills it.
    runtime_info: Vec<ClaudeInstall>,
    /// The createdAt of the last enqueued notification. Kept monotonically increasing so
    /// occurrence order is preserved even for bursts within the same millisecond.
    last_notification_at: u64,
    /// The single account-global usage reading, reconciled from every session's statusLine reports
    /// (see `reconcile_account_limits`). Delivered on `state.sync` as `account_limits`. None until the
    /// bridge has reported any.
    account_limits: Option<UsageLimits>,
}

impl HubState {
    fn session_title(&self, cockpit_terminal_id: &str) -> Option<String> {
        self.snapshot
            .sessions
            .iter()
            .find(|s| s.cockpit_terminal_id == cockpit_terminal_id)
            .and_then(|s| s.title.clone())
    }
}

/// Epoch-ms slack that absorbs tiny reset-time jitter between sessions reporting the same window, so
/// only a genuine window rollover (hours/days later) counts as a newer window.
const RESET_EPSILON_MS: u64 = 5 * 60 * 1000;

/// Whether `incoming` is a fresher reading of one usage window than `stored`. Account usage percent is
/// monotonic within a window and drops when the window rolls over, so with both reset times known the
/// fresher reading is the one from the later window, or — within the same window — the strictly higher
/// percent. This keeps a stale idle-session reading from regressing the display when its statusLine
/// fires on a tab switch. When a reset time is missing (window undecidable) the latest reading wins, so
/// a rollover can never leave the value stuck at a stale high percent.
fn incoming_is_fresher(stored: UsageLimit, incoming: UsageLimit) -> bool {
    match (stored.resets_at, incoming.resets_at) {
        (Some(s), Some(i)) if i > s.saturating_add(RESET_EPSILON_MS) => true,
        (Some(s), Some(i)) if s > i.saturating_add(RESET_EPSILON_MS) => false,
        (Some(_), Some(_)) => incoming.used_percent > stored.used_percent,
        _ => true,
    }
}

/// Merges one window's incoming reading into the stored one, keeping whichever is fresher. A missing
/// side yields the other.
fn merge_window(stored: Option<UsageLimit>, incoming: Option<UsageLimit>) -> Option<UsageLimit> {
    match (stored, incoming) {
        (Some(s), Some(i)) => Some(if incoming_is_fresher(s, i) { i } else { s }),
        (stored, incoming) => incoming.or(stored),
    }
}

/// Whether `incoming` re-confirms (does not lag behind) the stored value for one window — the gate for
/// refreshing `captured_at`. A reading confirms when it reports a later window, or the same/undecidable
/// window at no lower a percent (so reset-time jitter within the epsilon and a re-reported equal percent
/// both count), or simply doesn't carry this window (absence is not disagreement). Only a reading from an
/// earlier window, or the same window at a strictly lower percent, lags and fails to confirm.
fn window_confirms(stored: Option<UsageLimit>, incoming: Option<UsageLimit>) -> bool {
    let (Some(s), Some(i)) = (stored, incoming) else {
        return true;
    };
    match (s.resets_at, i.resets_at) {
        (Some(sr), Some(ir)) if ir > sr.saturating_add(RESET_EPSILON_MS) => true,
        (Some(sr), Some(ir)) if sr > ir.saturating_add(RESET_EPSILON_MS) => false,
        _ => i.used_percent >= s.used_percent,
    }
}

/// Whether switching from `prev` to `next` account invalidates the account-global usage reading. The
/// account identity is its email, so a different (or absent) email means the stored usage belonged to
/// someone else and must be dropped; the same email is a plain reload and keeps it.
fn account_switch_clears_usage(prev: &AccountStatus, next: &AccountStatus) -> bool {
    prev.email != next.email
}

/// Folds an incoming statusLine reading into the stored account-global reading, keeping the fresher of
/// each window. Returns None when neither side carries any window (so the footer stays hidden until a
/// real reading arrives). `captured_at` is left absent here and stamped by [`ControlHub::publish_rate_limits`].
fn reconcile_account_limits(
    stored: Option<UsageLimits>,
    incoming: UsageLimits,
) -> Option<UsageLimits> {
    let (stored_five, stored_week) = stored.map_or((None, None), |s| (s.five_hour, s.week));
    let five_hour = merge_window(stored_five, incoming.five_hour);
    let week = merge_window(stored_week, incoming.week);
    (five_hour.is_some() || week.is_some())
        .then_some(UsageLimits { five_hour, week, captured_at: None })
}

/// The shared state + broadcast that all control connections refer to. When the poller
/// driver (to come) or a settings/notification update source calls `publish_*`, a
/// ServerMessage flows to each subscribed connection.
pub struct ControlHub {
    inner: RwLock<HubState>,
    tx: broadcast::Sender<ServerMessage>,
    /// Where the notification list is persisted (`<repos.conf dir>/notifications.json`). `None` keeps the
    /// list in RAM only (tests / standalone with no repos.conf).
    notifications_path: RwLock<Option<PathBuf>>,
    /// Serializes notification disk writes so concurrent record_* calls neither collide on the shared
    /// temp file nor let a stale snapshot win the last write.
    notifications_persist: Mutex<()>,
    logs: OnceLock<Logs>,
}

/// How long a relaunch mark survives without claude being seen. Generous enough for a resume of a large
/// transcript to finish, and bounded so a relaunch that never completes still lets the user try again
/// rather than leaving the row permanently un-restartable. Measured in time rather than in polls: a
/// poll also runs on every refresh request, and a busy neighbouring terminal would otherwise spend the
/// budget in seconds.
const RELAUNCH_MARK_TTL: Duration = Duration::from_secs(60);

/// How long a relaunch is given to produce a claude before a poll reporting none is taken as its
/// answer. The window the poller gives a fresh launch, for the same reason: a login shell's profile
/// runs before the `claude` exec, and from outside it looks the same as no claude coming at all. A
/// launch slower than this is indistinguishable from one that failed, so what stands between it and a
/// restart is the two-click confirm, not this.
pub(crate) const CLAUDE_SETTLE_GRACE: Duration = Duration::from_millis(
    (zashiki_core::session_state::STARTUP_GRACE_SEC * 1000.0) as u64,
);

fn apply_to_logs(logs: &Logs, config: &ConfigView) {
    logs.set_max(config.log_file_max_mb);
    logs.set_server_log_enabled(config.server_log_enabled);
    logs.set_operations_log_enabled(config.operations_log_enabled);
}

pub(crate) fn hooks_status_message(status: RegistrationStatus) -> ServerMessage {
    ServerMessage::HooksStatus {
        hooks_registered: status.hooks_registered,
        status_line_registered: status.status_line_registered,
        status_line_conflict: status.status_line_conflict,
    }
}

pub(crate) fn state_sync_of(
    snapshot: &StateSnapshot,
    account_limits: Option<UsageLimits>,
) -> ServerMessage {
    ServerMessage::StateSync {
        cockpit_terminals: snapshot.sessions.clone(),
        orgs: snapshot.orgs.clone(),
        org_colors: snapshot.org_colors.clone(),
        org_aliases: snapshot.org_aliases.clone(),
        account_limits,
    }
}

/// `snapshot` with each created terminal it does not list yet appended, and its org added if missing.
fn with_created(mut snapshot: StateSnapshot, created: &[CockpitTerminalInfo]) -> StateSnapshot {
    for terminal in created {
        if snapshot
            .sessions
            .iter()
            .any(|s| s.cockpit_terminal_id == terminal.cockpit_terminal_id)
        {
            continue;
        }
        if !snapshot.orgs.contains(&terminal.org) {
            snapshot.orgs.push(terminal.org.clone());
        }
        snapshot.sessions.push(terminal.clone());
    }
    snapshot
}

/// In-flight work counts backing `GET /api/activity`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySummary {
    pub active_sessions: u32,
    pub running_subagents: u32,
    pub background_shells: u32,
}

/// A Cockpit Terminal's Claude Session as last seen, for reading its transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ClaudeSessionSource {
    pub cockpit_terminal_id: String,
    pub org: String,
    pub repo: String,
    pub cwd: String,
    pub sid: String,
    pub title: Option<String>,
    pub claude_alive: bool,
}

/// Updates the last-seen Claude Session of each terminal in `snapshot` and forgets closed terminals.
fn remember_claude_sessions(
    mut seen: HashMap<String, ClaudeSessionSource>,
    snapshot: &StateSnapshot,
) -> HashMap<String, ClaudeSessionSource> {
    seen.retain(|id, _| snapshot.sessions.iter().any(|s| &s.cockpit_terminal_id == id));
    for terminal in &snapshot.sessions {
        let id = &terminal.cockpit_terminal_id;
        match (&terminal.cwd, &terminal.sid) {
            (Some(cwd), Some(sid)) if terminal.state != "no_claude" => {
                seen.insert(
                    id.clone(),
                    ClaudeSessionSource {
                        cockpit_terminal_id: id.clone(),
                        org: terminal.org.clone(),
                        repo: terminal.repo.clone(),
                        cwd: cwd.clone(),
                        sid: sid.clone(),
                        title: terminal.title.clone(),
                        claude_alive: true,
                    },
                );
            }
            _ => {
                if let Some(source) = seen.get_mut(id) {
                    source.claude_alive = false;
                }
            }
        }
    }
    seen
}

/// A session counts as active when Claude is working (`running`/`running_bg_agent`) or blocked
/// awaiting the user (`waiting_input`). `idle`/`watching`/`no_claude`/`starting` are safely
/// restorable (a watching session's turn has ended; its open tasks persist on disk) and do not,
/// on their own, warrant a quit confirmation.
fn is_active_state(state: &str) -> bool {
    matches!(state, "running" | "running_bg_agent" | "waiting_input")
}

fn summarize_activity(sessions: &[CockpitTerminalInfo]) -> ActivitySummary {
    let mut summary = ActivitySummary::default();
    for session in sessions {
        if is_active_state(&session.state) {
            summary.active_sessions += 1;
        }
        summary.running_subagents += session.running_subagents.unwrap_or(0);
        summary.background_shells += session.shells_running.unwrap_or(0);
    }
    summary
}

impl ControlHub {
    pub fn new(
        config: ConfigView,
        notifications: Vec<Notification>,
        snapshot: StateSnapshot,
    ) -> Arc<Self> {
        let (tx, _) = broadcast::channel(64);
        let photo_folder = config.photo_folder.clone();
        Arc::new(Self {
            inner: RwLock::new(HubState {
                relaunching: HashMap::new(),
                created_pending: Vec::new(),
                config,
                notify_mode: NotifyMode::default(),
                mac_notify: Arc::new(|_| {}),
                notifications,
                claude_sessions_seen: remember_claude_sessions(HashMap::new(), &snapshot),
                snapshot,
                memo: String::new(),
                photos: (photo_folder, Vec::new()),
                last_notification_at: 0,
                account_limits: None,
                hooks_status: RegistrationStatus::default(),
                account_status: AccountStatus::default(),
                runtime_info: Vec::new(),
            }),
            tx,
            notifications_path: RwLock::new(None),
            notifications_persist: Mutex::new(()),
            logs: OnceLock::new(),
        })
    }

    /// Wired at startup; until then, and in tests, [`Self::logs`] writes nowhere.
    pub fn set_logs(&self, logs: Logs) {
        apply_to_logs(&logs, &self.inner.read().unwrap().config);
        let _ = self.logs.set(logs);
    }

    pub fn logs(&self) -> &Logs {
        static NOWHERE: LazyLock<Logs> = LazyLock::new(Logs::default);
        self.logs.get().unwrap_or(&NOWHERE)
    }

    /// Enables disk persistence of the notification list at `path` (`<repos.conf dir>/notifications.json`).
    /// Wired at startup once the repos.conf location is known; unset hubs keep the list in RAM only.
    pub fn set_notifications_store(&self, path: PathBuf) {
        *self.notifications_path.write().unwrap() = Some(path);
    }

    /// Persists the list to disk and broadcasts notifications.sync. Every notification-list mutation
    /// funnels through here so the on-disk store survives a restart and stays in step with the broadcast.
    fn store_and_broadcast(&self, items: Vec<Notification>) {
        self.persist_notifications();
        let _ = self.tx.send(ServerMessage::NotificationsSync { items });
    }

    /// Best-effort disk persistence (a write failure is logged, not fatal). Serialized and always
    /// writing the freshest RAM snapshot, so concurrent mutations converge on the current list on disk.
    fn persist_notifications(&self) {
        let path = self.notifications_path.read().unwrap();
        let Some(path) = path.as_ref() else {
            return;
        };
        let _serialized = self.notifications_persist.lock().unwrap();
        let current = self.inner.read().unwrap().notifications.clone();
        if let Err(e) = crate::notifications_store::write_notifications(path, &current) {
            tracing::warn!("failed to persist notifications to {}: {e}", path.display());
        }
    }

    /// Wires the notification delivery channel + macOS executor. Defaults to web + a no-op executor.
    pub fn set_notifier(&self, notify_mode: NotifyMode, mac_notify: MacNotify) {
        let mut state = self.inner.write().unwrap();
        state.notify_mode = notify_mode;
        state.mac_notify = mac_notify;
    }

    /// The live per-category notification switches (a copy).
    pub fn notification_settings(&self) -> crate::protocol::NotificationSettings {
        self.inner.read().unwrap().config.notifications
    }

    /// Deliver a notification, applying the live per-category switches. Nothing is sent unless the
    /// master is on and the category wants show or sound. The web push carries the event so the client
    /// renders the visual and/or sound per its own read of the same switches. terminal-notifier cannot
    /// play a sound without also showing a banner, so the macOS path fires whenever the category wants
    /// either, and plays its sound only when `sound` is on.
    pub fn notify(&self, event: NotifyEvent) {
        let (settings, notify_mode, mac_notify) = {
            let state = self.inner.read().unwrap();
            (state.config.notifications, state.notify_mode, state.mac_notify.clone())
        };
        if !settings.delivers(event.kind) {
            return;
        }
        let pref = settings.pref_for(event.kind);
        let delivery = notify_delivery(notify_mode, self.client_count());
        if delivery.push {
            self.broadcast(ServerMessage::Notify {
                kind: event.kind,
                cockpit_terminal_id: event.cockpit_terminal_id.clone(),
                title: event.name.clone(),
            });
        }
        if delivery.mac {
            mac_notify(MacNotification {
                kind: event.kind,
                title: event.name,
                message: event.session_title,
                sound: pref.sound,
            });
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerMessage> {
        self.tx.subscribe()
    }

    /// The messages sent right after connecting (config.sync -> notifications.sync -> state.sync -> hooks.status -> memo.sync -> account.status -> runtime.info -> photos.sync).
    pub(crate) fn connect_messages(&self) -> [ServerMessage; 8] {
        let state = self.inner.read().unwrap();
        [
            ServerMessage::ConfigSync {
                notify_sound: state.config.notify_sound,
                update_check: state.config.update_check,
                language: state.config.language.clone(),
                account_usage: state.config.account_usage,
                memo_enabled: state.config.memo_enabled,
                editor: state.config.editor.clone(),
                footer_thresholds: state.config.footer_thresholds,
                notifications: state.config.notifications,
                dashboard: state.config.dashboard.clone(),
                file_size_limits: state.config.file_size_limits,
                log_file_max_mb: state.config.log_file_max_mb,
                server_log_enabled: state.config.server_log_enabled,
                operations_log_enabled: state.config.operations_log_enabled,
                photo_folder: state.config.photo_folder.clone(),
                launch_presets: state.config.launch_presets.clone(),
            },
            ServerMessage::NotificationsSync {
                items: state.notifications.clone(),
            },
            state_sync_of(&state.snapshot, state.account_limits),
            hooks_status_message(state.hooks_status),
            ServerMessage::MemoSync {
                text: state.memo.clone(),
            },
            state.account_status.to_message(),
            ServerMessage::RuntimeInfo {
                installs: state.runtime_info.clone(),
            },
            ServerMessage::PhotosSync {
                folder: state.photos.0.clone(),
                photos: state.photos.1.clone(),
            },
        ]
    }

    /// The state.sync for the currently held snapshot (a response guarantee for when the refresh path is unavailable).
    pub(crate) fn current_state_sync(&self) -> ServerMessage {
        let state = self.inner.read().unwrap();
        state_sync_of(&state.snapshot, state.account_limits)
    }

    /// The current reconciled account-global usage reading.
    #[cfg(test)]
    pub(crate) fn account_limits(&self) -> Option<UsageLimits> {
        self.inner.read().unwrap().account_limits
    }

    /// The cwd and sid of the Claude Session a Cockpit Terminal ran at the last poll (None before one
    /// is detected).
    pub(crate) fn claude_session_of(&self, cockpit_terminal_id: &str) -> Option<(String, String)> {
        let state = self.inner.read().unwrap();
        let terminal = state
            .snapshot
            .sessions
            .iter()
            .find(|s| s.cockpit_terminal_id == cockpit_terminal_id)?;
        Some((terminal.cwd.clone()?, terminal.sid.clone()?))
    }

    /// Every Cockpit Terminal's most recent Claude Session, whether or not it is still running.
    pub(crate) fn claude_session_sources(&self) -> Vec<ClaudeSessionSource> {
        let state = self.inner.read().unwrap();
        let mut sources: Vec<_> = state.claude_sessions_seen.values().cloned().collect();
        sources.sort_by(|a, b| a.cockpit_terminal_id.cmp(&b.cockpit_terminal_id));
        sources
    }

    /// A count of in-flight work (active sessions / running subagents / resident background shells)
    /// from the currently held snapshot, for the guarded-quit confirmation (`GET /api/activity`).
    pub fn activity_summary(&self) -> ActivitySummary {
        summarize_activity(&self.inner.read().unwrap().snapshot.sessions)
    }

    /// Manual dismissal (removes only dismissible notifications). Broadcasts notifications.sync
    /// if anything changed (sticky/system notifications are kept).
    pub fn dismiss_notification(&self, id: &str) {
        let changed = {
            let mut state = self.inner.write().unwrap();
            let before = state.notifications.len();
            state
                .notifications
                .retain(|n| !(n.id == id && n.dismissible));
            (state.notifications.len() != before).then(|| state.notifications.clone())
        };
        if let Some(items) = changed {
            self.store_and_broadcast(items);
        }
    }

    /// Stores the latest snapshot and broadcasts state.sync (with the current account-global usage) to
    /// all connections. Called by the poller driver.
    pub fn publish_snapshot(&self, snapshot: StateSnapshot) {
        let sync = {
            let mut state = self.inner.write().unwrap();
            state.created_pending.retain(|created| {
                !snapshot
                    .sessions
                    .iter()
                    .any(|s| s.cockpit_terminal_id == created.cockpit_terminal_id)
            });
            let snapshot = with_created(snapshot, &state.created_pending);
            Self::store_snapshot(&mut state, snapshot)
        };
        let _ = self.tx.send(sync);
    }

    /// Publishes a just-created terminal's row at once, and keeps it in every published snapshot until
    /// a status pass lists the terminal itself.
    pub fn publish_created(&self, terminal: CockpitTerminalInfo) {
        let sync = {
            let mut state = self.inner.write().unwrap();
            state
                .created_pending
                .retain(|c| c.cockpit_terminal_id != terminal.cockpit_terminal_id);
            state.created_pending.push(terminal);
            let snapshot = with_created(state.snapshot.clone(), &state.created_pending);
            Self::store_snapshot(&mut state, snapshot)
        };
        let _ = self.tx.send(sync);
    }

    /// Withdraws the row of a created terminal no status pass has listed yet (closed before one ran).
    pub fn forget_created(&self, cockpit_terminal_id: &str) {
        let sync = {
            let mut state = self.inner.write().unwrap();
            let before = state.created_pending.len();
            state
                .created_pending
                .retain(|c| c.cockpit_terminal_id != cockpit_terminal_id);
            if state.created_pending.len() == before {
                return;
            }
            let mut snapshot = state.snapshot.clone();
            snapshot
                .sessions
                .retain(|s| s.cockpit_terminal_id != cockpit_terminal_id);
            Self::store_snapshot(&mut state, snapshot)
        };
        let _ = self.tx.send(sync);
    }

    fn store_snapshot(state: &mut HubState, snapshot: StateSnapshot) -> ServerMessage {
        state.claude_sessions_seen =
            remember_claude_sessions(std::mem::take(&mut state.claude_sessions_seen), &snapshot);
        state.snapshot = snapshot;
        state_sync_of(&state.snapshot, state.account_limits)
    }

    /// Folds a statusLine-bridge reading into the single account-global usage reading. A stale reading
    /// from an idle session (older window or lower percent) is discarded so it can't regress the display.
    /// `captured_at` (this receipt time) advances only when the reading *confirms* the shown value — a
    /// fresher value, or the same value re-reported — never on a discarded staler one, so the footer's
    /// stale check can't be defeated by an idle session re-emitting an old reading. A pure `captured_at`
    /// refresh (value unchanged) rides the poller's next state.sync instead of broadcasting here, since
    /// the statusLine fires on every render. `None` (clock unavailable) keeps the prior timestamp.
    pub fn publish_rate_limits(&self, incoming: UsageLimits, captured_at: Option<u64>) {
        let sync = {
            let mut guard = self.inner.write().unwrap();
            let state = &mut *guard;
            let Some(mut reconciled) = reconcile_account_limits(state.account_limits, incoming) else {
                return;
            };
            let (stored_five, stored_week) = state
                .account_limits
                .map_or((None, None), |s| (s.five_hour, s.week));
            let value_changed =
                (stored_five, stored_week) != (reconciled.five_hour, reconciled.week);
            let confirms = value_changed
                || (window_confirms(stored_five, incoming.five_hour)
                    && window_confirms(stored_week, incoming.week));
            let prev_captured = state.account_limits.and_then(|s| s.captured_at);
            reconciled.captured_at = if confirms {
                captured_at.or(prev_captured)
            } else {
                prev_captured
            };
            state.account_limits = Some(reconciled);
            if !value_changed {
                return;
            }
            state_sync_of(&state.snapshot, state.account_limits)
        };
        let _ = self.tx.send(sync);
    }

    /// Stores the settings and broadcasts config.sync to all connections.
    pub fn publish_config(&self, config: ConfigView) {
        let msg = ServerMessage::ConfigSync {
            notify_sound: config.notify_sound,
            update_check: config.update_check,
            language: config.language.clone(),
            account_usage: config.account_usage,
            memo_enabled: config.memo_enabled,
            editor: config.editor.clone(),
            footer_thresholds: config.footer_thresholds,
            notifications: config.notifications,
            dashboard: config.dashboard.clone(),
            file_size_limits: config.file_size_limits,
            log_file_max_mb: config.log_file_max_mb,
            server_log_enabled: config.server_log_enabled,
            operations_log_enabled: config.operations_log_enabled,
            photo_folder: config.photo_folder.clone(),
            launch_presets: config.launch_presets.clone(),
        };
        apply_to_logs(self.logs(), &config);
        self.inner.write().unwrap().config = config;
        let _ = self.tx.send(msg);
    }

    /// Whether the update check is currently enabled (the live `updateCheck` config flag). The update-check
    /// task reads this each poll so disabling it in config.json stops the github.com egress without a restart (#26).
    pub fn update_check_enabled(&self) -> bool {
        self.inner.read().unwrap().config.update_check
    }

    /// Whether the account-usage bridge is opted in (the live `accountUsage` config flag). Read per launch
    /// so toggling the opt-in applies to the next launched claude without a restart.
    pub fn account_usage_enabled(&self) -> bool {
        self.inner.read().unwrap().config.account_usage
    }

    /// Records that `cockpit_terminal_id` has just been relaunched, so [`Self::reported_state`] stops
    /// answering with a state the relaunch has already invalidated. The mark lasts until a poll settles
    /// the relaunch — claude up, or the startup grace waited out with none — or until
    /// [`RELAUNCH_MARK_TTL`] has passed. A resume of a large transcript can take longer than that grace,
    /// and the row falling back to "no claude" in the meantime would offer a restart that kills it. Deliberately does not touch the
    /// published snapshot: the poller decides whether to publish by comparing against its own copy, and
    /// editing the hub's behind its back would break that. The next published snapshot supersedes this.
    /// Restarts the grace on an existing mark, for a relaunch that reached the swap while an earlier
    /// one's mark was still standing. Adds no mark of its own — the one placed before the swap is what
    /// covers the relaunch, and a terminal nothing is relaunching must not start reading `starting`.
    pub fn restamp_restarted(&self, cockpit_terminal_id: &str) {
        if let Some(since) = self
            .inner
            .write()
            .unwrap()
            .relaunching
            .get_mut(cockpit_terminal_id)
        {
            *since = Instant::now();
        }
    }

    pub fn mark_restarted(&self, cockpit_terminal_id: &str) {
        self.inner
            .write()
            .unwrap()
            .relaunching
            .entry(cockpit_terminal_id.to_string())
            // Not overwritten: a caller that loses the race still marks, and refreshing the timestamp
            // would extend the winner's mark for as long as the retries keep coming.
            .or_insert_with(Instant::now);
    }

    /// Forgets the given relaunch marks: the poll that just ran read those terminals' new processes, so
    /// whatever it concluded is a better answer than the mark. Called after every poll, not only the
    /// ones that publish — a poll whose result happens to match the last one still read them. Only
    /// terminals whose process the poll actually saw are dropped; a restart still in flight keeps its
    /// mark, since that poll looked at the process on its way out.
    pub fn clear_restart_marks(
        &self,
        claude_up: &HashSet<String>,
        no_claude: &HashSet<String>,
        live: &HashSet<String>,
        observed_at: Instant,
    ) {
        self.inner.write().unwrap().relaunching.retain(|id, since| {
            // A mark placed once this poll had already read its inputs describes a relaunch the poll
            // never saw: the claude it resolved belongs to the process on its way out.
            if *since >= observed_at {
                return true;
            }
            if claude_up.contains(id) || !live.contains(id) {
                return false;
            }
            // A relaunch that has not produced a claude is only called off once it has had time to: a
            // login shell's profile can take longer to reach the `claude` exec than the poller's startup
            // grace allows, and dropping the mark there would offer a restart that kills it.
            if no_claude.contains(id) && since.elapsed() >= CLAUDE_SETTLE_GRACE {
                return false;
            }
            since.elapsed() < RELAUNCH_MARK_TTL
        });
    }

    /// Ages every relaunch mark by `by`, so a test can reach a deadline without waiting for it.
    #[cfg(test)]
    pub fn age_relaunch_marks_for_test(&self, by: Duration) {
        let mut state = self.inner.write().unwrap();
        for since in state.relaunching.values_mut() {
            // checked: a monotonic clock below `by` (a freshly booted machine) would panic.
            *since = since.checked_sub(by).unwrap_or(*since);
        }
    }

    /// The state last reported for `cockpit_terminal_id`, or `None` if it is not in the last snapshot.
    /// A terminal relaunched since that snapshot reads as `starting`, because what it says about such a
    /// terminal — that it has no process — was true only before the relaunch.
    pub fn reported_state(&self, cockpit_terminal_id: &str) -> Option<String> {
        let state = self.inner.read().unwrap();
        if state.relaunching.contains_key(cockpit_terminal_id) {
            return Some("starting".to_string());
        }
        state
            .snapshot
            .sessions
            .iter()
            .find(|s| s.cockpit_terminal_id == cockpit_terminal_id)
            .map(|s| s.state.clone())
    }

    /// Whether the global memo is opted in (the live `memoEnabled` config flag).
    pub fn memo_enabled(&self) -> bool {
        self.inner.read().unwrap().config.memo_enabled
    }

    /// The live Viewer file-size limits. Read per `/api/file` read.
    pub fn file_size_limits(&self) -> crate::protocol::FileSizeLimits {
        self.inner.read().unwrap().config.file_size_limits
    }

    /// The live `editor` config value (None when unset). Read per `POST /api/git/open`.
    pub fn editor_command(&self) -> Option<String> {
        self.inner.read().unwrap().config.editor.clone()
    }

    /// Stores the integration status and broadcasts hooks.status to all connections (startup probe
    /// and after each register/unregister).
    pub fn publish_hooks_status(&self, status: RegistrationStatus) {
        self.inner.write().unwrap().hooks_status = status;
        let _ = self.tx.send(hooks_status_message(status));
    }

    /// Stores the signed-in account and broadcasts account.status to all connections (startup probe,
    /// login/logout, and each account.refresh). A switched account invalidates the account-global usage
    /// reading (it belonged to the previous account), so it is dropped and a fresh state.sync is
    /// broadcast: the footer stops showing the old account's numbers at once, then refills from the next
    /// usage report. A same-account reload keeps the reading (no needless clear/rebroadcast).
    pub fn publish_account_status(&self, status: AccountStatus) {
        let msg = status.to_message();
        let cleared_sync = {
            let mut state = self.inner.write().unwrap();
            let clear = account_switch_clears_usage(&state.account_status, &status)
                && state.account_limits.is_some();
            state.account_status = status;
            clear.then(|| {
                state.account_limits = None;
                state_sync_of(&state.snapshot, None)
            })
        };
        let _ = self.tx.send(msg);
        if let Some(sync) = cleared_sync {
            let _ = self.tx.send(sync);
        }
    }

    /// Stores the detected Claude Code CLI installations and broadcasts runtime.info to all
    /// connections. Called by the startup scan and after each runtime.query / runtime.update.
    pub fn publish_runtime_info(&self, installs: Vec<ClaudeInstall>) {
        self.inner.write().unwrap().runtime_info = installs.clone();
        let _ = self.tx.send(ServerMessage::RuntimeInfo { installs });
    }

    /// Broadcasts the progress of a runtime.update (native `claude update`) to all connections.
    pub fn publish_runtime_update_status(&self, state: RuntimeUpdateState, detail: Option<String>) {
        let _ = self.tx.send(ServerMessage::RuntimeUpdateStatus { state, detail });
    }

    /// Stores the notification list and broadcasts notifications.sync to all connections.
    pub fn publish_notifications(&self, notifications: Vec<Notification>) {
        self.inner.write().unwrap().notifications = notifications.clone();
        self.store_and_broadcast(notifications);
    }

    /// Stores the memo and broadcasts memo.sync. Called with the freshly read text on the startup
    /// scan, a REST write, and an external-edit watch tick.
    pub fn publish_memo(&self, text: String) {
        let msg = ServerMessage::MemoSync { text: text.clone() };
        self.inner.write().unwrap().memo = text;
        let _ = self.tx.send(msg);
    }

    /// The live photo shelf folder, as configured (`~` unexpanded).
    pub fn photo_folder(&self) -> String {
        self.inner.read().unwrap().config.photo_folder.clone()
    }

    /// Stores the photo shelf's folder and listing and broadcasts photos.sync, unless both are unchanged.
    pub fn publish_photos_if_changed(&self, folder: String, photos: Vec<PhotoEntry>) {
        let mut state = self.inner.write().unwrap();
        if state.photos.0 == folder && state.photos.1 == photos {
            return;
        }
        let msg = ServerMessage::PhotosSync {
            folder: folder.clone(),
            photos: photos.clone(),
        };
        state.photos = (folder, photos);
        drop(state);
        let _ = self.tx.send(msg);
    }

    /// The currently held memo (for the watch to diff against without a redundant re-broadcast).
    pub fn memo(&self) -> String {
        self.inner.read().unwrap().memo.clone()
    }

    /// The number of connected control WS clients (subscribers = WS connections only; used for the macOS fallback decision).
    pub fn client_count(&self) -> usize {
        self.tx.receiver_count()
    }

    /// Broadcasts an arbitrary ServerMessage to all connections (hooks' notify, select, update status).
    pub fn broadcast(&self, msg: ServerMessage) {
        let _ = self.tx.send(msg);
    }

    /// Enqueues hooks' waiting/done into NOTIFICATION and broadcasts notifications.sync to all
    /// connections. createdAt is kept
    /// monotonically increasing so that "prune oldest-first by occurrence order" holds even for
    /// bursts within the same millisecond.
    pub fn record_activity(
        &self,
        id: String,
        event: &NotifyEvent,
        now_ms: u64,
    ) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let session_title = Some(event.session_title.clone())
                .filter(|title| !title.is_empty())
                .or_else(|| state.session_title(&event.cockpit_terminal_id));
            let n = crate::notifications::notify_notification(
                id,
                event.kind,
                event.cockpit_terminal_id.clone(),
                &event.name,
                session_title,
                created,
            );
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Enqueues orphan/zombie process detection into NOTIFICATION and broadcasts notifications.sync
    /// to all connections. createdAt is kept monotonically increasing via the same
    /// `last_notification_at` as the other record_* methods.
    pub fn record_warning(&self, id: String, title: String, body: Option<String>, now_ms: u64) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::warn_notification(id, title, body, created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Surfaces an external-dependency boundary failure (missing binary / unreadable settings) as a Warn
    /// NOTIFICATION. The fixed id per cause upserts so repeated failures refresh one entry rather than stacking.
    pub fn record_boundary_failure(
        &self,
        failure: crate::notifications::BoundaryFailure,
        now_ms: u64,
    ) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::boundary_notification(failure, created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Drops persisted update-available entries the running bundle has caught up to and re-persists the
    /// pruned list. Runs once at startup: during a run every recorded update is strictly newer than the
    /// running version, so stale entries can only come from the seed persisted by an older bundle (#408).
    pub fn prune_stale_update_notifications(&self, current: &semver::Version) {
        let changed = {
            let mut state = self.inner.write().unwrap();
            let before = state.notifications.len();
            state
                .notifications
                .retain(|n| !crate::notifications::is_stale_update_notification(n, current));
            (state.notifications.len() != before).then(|| state.notifications.clone())
        };
        if let Some(items) = changed {
            self.store_and_broadcast(items);
        }
    }

    /// Enqueues an "update available" announcement into NOTIFICATION and broadcasts notifications.sync (#26).
    /// The per-version id coalesces repeated daily polls of the same latest version (upsert), while a newer
    /// version stacks as a new entry. createdAt is kept monotonically increasing like the other record_* methods.
    pub fn record_update_available(&self, version: String, url: String, now_ms: u64) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::update_available_notification(&version, &url, created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Records an error against one Cockpit Terminal, so the client can point at the row it is about.
    /// Two terminals in the same repo otherwise produce notifications that read identically.
    pub fn record_terminal_error(
        &self,
        id: String,
        code: &str,
        message: &str,
        cockpit_terminal_id: &str,
        now_ms: u64,
    ) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let mut n = crate::notifications::error_notification(id, code, message, created);
            n.cockpit_terminal_id = Some(cockpit_terminal_id.to_string());
            n.session_title = state.session_title(cockpit_terminal_id);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Enqueues a server error into NOTIFICATION and broadcasts notifications.sync to all
    /// connections. createdAt is kept monotonically increasing via the same `last_notification_at` as
    /// `record_activity`.
    pub fn record_error(&self, id: String, code: &str, message: &str, now_ms: u64) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::error_notification(id, code, message, created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Enqueues a creation failure due to PTY exhaustion into NOTIFICATION and broadcasts
    /// notifications.sync to all connections. Consecutive failures are collapsed into a single
    /// entry via a fixed id (upsert). createdAt is monotonically increasing like record_activity.
    pub fn record_pty_exhaustion(&self, now_ms: u64) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::pty_exhaustion_notification(created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Enqueues a scrollback-memory pressure warning into NOTIFICATION and broadcasts
    /// notifications.sync. A fixed id upserts so repeated ticks above the threshold refresh a single
    /// entry rather than stacking. createdAt is monotonically increasing like the other record_* methods.
    pub fn record_scrollback_pressure(&self, used_bytes: usize, now_ms: u64) {
        let items = {
            let mut state = self.inner.write().unwrap();
            let created = now_ms.max(state.last_notification_at + 1);
            state.last_notification_at = created;
            let n = crate::notifications::scrollback_pressure_notification(used_bytes, created);
            let next = crate::notifications::append_notification(
                &state.notifications,
                n,
                crate::notifications::NOTIFICATIONS_MAX,
            );
            state.notifications = next.clone();
            next
        };
        self.store_and_broadcast(items);
    }

    /// Withdraws the scrollback-memory pressure warning once aggregate usage drops back below the
    /// clear watermark (server-driven removal regardless of dismissible). No-op broadcast is skipped
    /// when the entry was not present.
    pub fn withdraw_scrollback_pressure(&self) {
        let changed = {
            let mut state = self.inner.write().unwrap();
            let before = state.notifications.len();
            state
                .notifications
                .retain(|n| n.id != crate::notifications::SCROLLBACK_PRESSURE_ID);
            (state.notifications.len() != before).then(|| state.notifications.clone())
        };
        if let Some(items) = changed {
            self.store_and_broadcast(items);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::CockpitTerminalInfo;
    use std::collections::BTreeMap;

    fn snapshot_with(window: &str) -> StateSnapshot {
        StateSnapshot {
            sessions: vec![CockpitTerminalInfo {
                cockpit_terminal_id: window.to_string(),
                name: "repo".to_string(),
                org: "org".to_string(),
                repo: "repo".to_string(),
                cwd: None,
                state: "running".to_string(),
                title: None,
                sid: None,
                active: true,
                running_subagents: Some(0),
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
            orgs: vec!["org".to_string()],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
        }
    }

    /// The restart gate reads the reported state, and a second confirmed click inside the poll interval
    /// would otherwise take down the process the first one started. The published snapshot is left
    /// alone — the poller owns that — so only the answer changes, until the next poll supersedes it.
    #[test]
    fn a_relaunched_terminal_reads_as_starting_until_the_next_poll() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));

        hub.mark_restarted("@1");
        assert_eq!(hub.reported_state("@1").as_deref(), Some("starting"));

        // A poll that only saw the shell come up leaves the mark standing: resuming a large transcript,
        // or a slow login profile, can take longer than the startup grace, and answering `no_claude`
        // there would offer a restart that kills the launch.
        let live = HashSet::from(["@1".to_string()]);
        let only = |id: &str| HashSet::from([id.to_string()]);
        hub.clear_restart_marks(&HashSet::new(), &only("@1"), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("starting"));

        // Cleared by the poll that finds claude running there.
        hub.clear_restart_marks(&only("@1"), &HashSet::new(), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));

        // A relaunch that has had its grace and still shows no claude is called off, so the user can
        // try again rather than being refused.
        hub.mark_restarted("@1");
        hub.age_relaunch_marks_for_test(CLAUDE_SETTLE_GRACE);
        hub.clear_restart_marks(&HashSet::new(), &only("@1"), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));

        // A mark for a terminal that is gone is dropped too, rather than outliving the daemon.
        hub.mark_restarted("@1");
        hub.clear_restart_marks(&HashSet::new(), &HashSet::new(), &HashSet::new(), Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));

        // And one that never settles at all expires with the TTL.
        hub.mark_restarted("@1");
        hub.age_relaunch_marks_for_test(RELAUNCH_MARK_TTL);
        hub.clear_restart_marks(&HashSet::new(), &HashSet::new(), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));
    }

    /// A relaunch that reached the swap while an earlier mark was still standing gets the full grace
    /// from its own swap, not what was left of the first one.
    #[test]
    fn a_relaunch_that_replaced_the_process_gets_its_own_grace() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let live = HashSet::from(["@1".to_string()]);
        let only = |id: &str| HashSet::from([id.to_string()]);

        hub.mark_restarted("@1");
        hub.age_relaunch_marks_for_test(CLAUDE_SETTLE_GRACE);
        hub.mark_restarted("@1");
        hub.restamp_restarted("@1");

        // The first mark had used up its grace; the swap that just happened starts it over.
        hub.clear_restart_marks(&HashSet::new(), &only("@1"), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("starting"));
    }

    /// Restamping never marks a terminal on its own: a relaunch that was refused before the swap must
    /// not leave the row reading `starting`.
    #[test]
    fn restamping_an_unmarked_terminal_leaves_it_unmarked() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.restamp_restarted("@1");
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));
    }

    #[test]
    fn a_restart_marked_after_a_poll_read_its_inputs_survives_that_poll() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let live = HashSet::from(["@1".to_string()]);
        let only = |id: &str| HashSet::from([id.to_string()]);

        // The poll reads its inputs, and the restart lands while it is still resolving them.
        let observed_at = Instant::now();
        hub.mark_restarted("@1");

        hub.clear_restart_marks(&only("@1"), &HashSet::new(), &live, observed_at);
        assert_eq!(hub.reported_state("@1").as_deref(), Some("starting"));

        // The next poll, which read its inputs after the swap, does call it off.
        hub.clear_restart_marks(&only("@1"), &HashSet::new(), &live, Instant::now());
        assert_eq!(hub.reported_state("@1").as_deref(), Some("running"));
    }

    fn session(state: &str, subagents: Option<u32>, shells: Option<u32>) -> CockpitTerminalInfo {
        CockpitTerminalInfo {
            cockpit_terminal_id: "@1".to_string(),
            name: "repo".to_string(),
            org: "org".to_string(),
            repo: "repo".to_string(),
            cwd: None,
            state: state.to_string(),
            title: None,
            sid: None,
            active: true,
            running_subagents: subagents,
            shells_running: shells,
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
        }
    }

    #[test]
    fn summarize_activity_counts_active_states_subagents_and_shells() {
        let sessions = vec![
            session("running", Some(0), None),
            session("running_bg_agent", Some(2), None),
            session("waiting_input", None, None),
            session("idle", None, Some(1)),
            session("no_claude", None, None),
        ];
        let summary = summarize_activity(&sessions);
        assert_eq!(summary.active_sessions, 3);
        assert_eq!(summary.running_subagents, 2);
        assert_eq!(summary.background_shells, 1);
    }

    #[test]
    fn summarize_activity_is_all_zero_when_nothing_runs() {
        let sessions = vec![session("idle", None, None), session("no_claude", None, None)];
        assert_eq!(summarize_activity(&sessions), ActivitySummary::default());
    }

    #[test]
    fn connect_messages_are_config_notifications_state_in_order() {
        let hub = ControlHub::new(
            ConfigView {
                notify_sound: true,
                update_check: true,
                language: None,
                account_usage: false,
                memo_enabled: false,
                editor: None,
                footer_thresholds: Default::default(),
                notifications: Default::default(),
                dashboard: Default::default(),
                file_size_limits: Default::default(),
                log_file_max_mb: Default::default(),
                server_log_enabled: true,
                operations_log_enabled: true,
                photo_folder: crate::photo_shelf::DEFAULT_PHOTO_FOLDER.into(),
                launch_presets: Vec::new(),
            },
            vec![],
            snapshot_with("@1"),
        );
        let msgs = hub.connect_messages();
        assert!(matches!(msgs[0], ServerMessage::ConfigSync { .. }));
        assert!(matches!(msgs[1], ServerMessage::NotificationsSync { .. }));
        assert!(matches!(msgs[2], ServerMessage::StateSync { .. }));
        assert!(matches!(msgs[3], ServerMessage::HooksStatus { .. }));
        assert!(matches!(msgs[4], ServerMessage::MemoSync { .. }));
        assert!(matches!(msgs[5], ServerMessage::AccountStatus { .. }));
        assert!(matches!(msgs[6], ServerMessage::RuntimeInfo { .. }));
        assert!(matches!(msgs[7], ServerMessage::PhotosSync { .. }));
    }

    #[test]
    fn photos_sync_before_the_first_scan_names_the_configured_folder() {
        let config = ConfigView {
            photo_folder: "~/Pictures".into(),
            ..ConfigView::default()
        };
        let hub = ControlHub::new(config, vec![], snapshot_with("@1"));
        assert!(matches!(
            &hub.connect_messages()[7],
            ServerMessage::PhotosSync { folder, photos } if folder == "~/Pictures" && photos.is_empty()
        ));
    }

    #[tokio::test]
    async fn photos_sync_is_broadcast_only_when_the_folder_or_listing_changes() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        let one = vec![PhotoEntry { name: "a.jpg".into(), arrived_ms: 1, arrived: true }];
        hub.publish_photos_if_changed("~/Downloads".into(), one.clone());
        hub.publish_photos_if_changed("~/Downloads".into(), one.clone());
        hub.publish_photos_if_changed("~/Pictures".into(), one.clone());
        for folder in ["~/Downloads", "~/Pictures"] {
            match rx.recv().await.unwrap() {
                ServerMessage::PhotosSync { folder: got, photos } => {
                    assert_eq!((got.as_str(), photos), (folder, one.clone()));
                }
                other => panic!("expected photos.sync, got {other:?}"),
            }
        }
        assert!(rx.try_recv().is_err());
        assert!(matches!(
            &hub.connect_messages()[7],
            ServerMessage::PhotosSync { folder, .. } if folder == "~/Pictures"
        ));
    }

    #[test]
    fn claude_session_sources_outlive_the_claude_session_but_not_the_terminal() {
        let with_claude = |state: &str, sid: Option<&str>| {
            let mut snapshot = snapshot_with("@1");
            snapshot.sessions[0].cwd = Some("/w/repo".into());
            snapshot.sessions[0].state = state.into();
            snapshot.sessions[0].sid = sid.map(str::to_string);
            snapshot
        };
        let hub = ControlHub::new(ConfigView::default(), vec![], with_claude("running", Some("s1")));
        assert_eq!(hub.claude_session_sources()[0].sid, "s1");
        assert!(hub.claude_session_sources()[0].claude_alive);

        hub.publish_snapshot(with_claude("no_claude", None));
        let sources = hub.claude_session_sources();
        assert_eq!((sources[0].sid.as_str(), sources[0].claude_alive), ("s1", false));

        hub.publish_snapshot(with_claude("running", Some("s2")));
        assert_eq!(hub.claude_session_sources()[0].sid, "s2");

        hub.publish_snapshot(StateSnapshot { sessions: vec![], ..with_claude("running", None) });
        assert!(hub.claude_session_sources().is_empty());
    }

    #[tokio::test]
    async fn publish_snapshot_broadcasts_state_sync_to_subscribers() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.publish_snapshot(snapshot_with("@2"));
        let got = rx.recv().await.unwrap();
        match got {
            ServerMessage::StateSync { cockpit_terminals: sessions, .. } => {
                assert_eq!(sessions[0].cockpit_terminal_id, "@2");
            }
            _ => panic!("expected state.sync"),
        }
        // It is also stored and reflected in the initial delivery of the next connection.
        assert!(matches!(
            hub.connect_messages()[2],
            ServerMessage::StateSync { .. }
        ));
    }

    fn five_hour_at(used_percent: u32, resets_at: Option<u64>) -> UsageLimits {
        UsageLimits {
            five_hour: Some(UsageLimit {
                used_percent,
                resets_at,
            }),
            week: None,
            captured_at: None,
        }
    }

    fn five_hour(used_percent: u32) -> UsageLimits {
        five_hour_at(used_percent, None)
    }

    fn recv_account_five_hour(msg: ServerMessage) -> Option<u32> {
        match msg {
            ServerMessage::StateSync { account_limits, .. } => {
                Some(account_limits?.five_hour?.used_percent)
            }
            _ => None,
        }
    }

    #[test]
    fn incoming_is_fresher_prefers_higher_percent_in_same_window() {
        let base = Some(1_000_000);
        assert!(incoming_is_fresher(
            UsageLimit { used_percent: 50, resets_at: base },
            UsageLimit { used_percent: 60, resets_at: base },
        ));
        assert!(!incoming_is_fresher(
            UsageLimit { used_percent: 60, resets_at: base },
            UsageLimit { used_percent: 50, resets_at: base },
        ));
    }

    #[test]
    fn incoming_is_fresher_takes_a_later_window_even_when_percent_drops() {
        let now = 1_000_000;
        // A genuine rollover (well past the jitter epsilon) resets the percent to a lower value.
        assert!(incoming_is_fresher(
            UsageLimit { used_percent: 95, resets_at: Some(now) },
            UsageLimit { used_percent: 3, resets_at: Some(now + 6 * 3_600_000) },
        ));
        // An older window never wins, however high its percent.
        assert!(!incoming_is_fresher(
            UsageLimit { used_percent: 3, resets_at: Some(now + 6 * 3_600_000) },
            UsageLimit { used_percent: 95, resets_at: Some(now) },
        ));
    }

    #[test]
    fn incoming_is_fresher_takes_the_latest_when_a_reset_time_is_missing() {
        // Without a reset time the window is undecidable, so a rollover (percent drop) must still be
        // taken — otherwise the value would stick at the stale high percent forever.
        assert!(incoming_is_fresher(
            UsageLimit { used_percent: 95, resets_at: None },
            UsageLimit { used_percent: 2, resets_at: None },
        ));
    }

    #[test]
    fn reconcile_account_limits_is_none_when_nothing_reported() {
        let empty = UsageLimits { five_hour: None, week: None, captured_at: None };
        assert_eq!(reconcile_account_limits(None, empty), None);
    }

    #[tokio::test]
    async fn publish_rate_limits_sets_account_limits_and_survives_next_poll() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();

        hub.publish_rate_limits(five_hour(80), Some(1_000));
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(80));

        // A subsequent poll carries the account-global reading unchanged (it's not per session).
        hub.publish_snapshot(snapshot_with("@2"));
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(80));
    }

    fn recv_account_captured_at(msg: ServerMessage) -> Option<u64> {
        match msg {
            ServerMessage::StateSync { account_limits, .. } => account_limits?.captured_at,
            _ => None,
        }
    }

    #[tokio::test]
    async fn publish_rate_limits_refreshes_captured_at_without_rebroadcasting_an_unchanged_value() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();

        // First reading broadcasts and stamps its receipt time.
        hub.publish_rate_limits(five_hour(80), Some(1_000));
        assert_eq!(recv_account_captured_at(rx.recv().await.unwrap()), Some(1_000));

        // A later reading of the same value does not rebroadcast, but the fresher captured_at is stored
        // and rides the next poll's state.sync — proof of liveness for a steady value.
        hub.publish_rate_limits(five_hour(80), Some(5_000));
        hub.publish_snapshot(snapshot_with("@2"));
        assert_eq!(recv_account_captured_at(rx.recv().await.unwrap()), Some(5_000));
    }

    #[tokio::test]
    async fn publish_rate_limits_skips_rebroadcast_when_value_unchanged() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();

        hub.publish_rate_limits(five_hour(80), Some(1_000));
        hub.publish_rate_limits(five_hour(80), Some(2_000));
        hub.publish_rate_limits(five_hour(90), Some(3_000));

        // The unchanged reading is skipped, so the second delivery is the 90 update, not another 80.
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(80));
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(90));
    }

    #[tokio::test]
    async fn publish_rate_limits_discards_a_stale_lower_reading_within_the_window() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        let window = Some(9_000_000);

        // A high reading, then a stale idle-session reading (same window, lower) that must not regress
        // the display, then a genuinely higher one.
        hub.publish_rate_limits(five_hour_at(90, window), Some(1_000));
        hub.publish_rate_limits(five_hour_at(30, window), Some(2_000));
        hub.publish_rate_limits(five_hour_at(95, window), Some(3_000));

        // The stale 30 is discarded (no rebroadcast), so the deliveries are 90 then 95.
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(90));
        assert_eq!(recv_account_five_hour(rx.recv().await.unwrap()), Some(95));
    }

    #[tokio::test]
    async fn publish_rate_limits_keeps_captured_at_when_a_stale_reading_is_discarded() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        let window = Some(9_000_000);

        hub.publish_rate_limits(five_hour_at(90, window), Some(1_000));
        let _ = rx.recv().await.unwrap();

        // An idle session re-emits an older/lower reading: it is discarded, and must NOT advance
        // captured_at — otherwise the footer would treat the unconfirmed 90 as fresh indefinitely.
        hub.publish_rate_limits(five_hour_at(30, window), Some(2_000));
        hub.publish_snapshot(snapshot_with("@2"));
        match rx.recv().await.unwrap() {
            ServerMessage::StateSync { account_limits, .. } => {
                let l = account_limits.unwrap();
                assert_eq!(l.five_hour.unwrap().used_percent, 90);
                assert_eq!(l.captured_at, Some(1_000));
            }
            _ => panic!("expected state.sync"),
        }
    }

    #[tokio::test]
    async fn publish_rate_limits_advances_captured_at_when_incoming_reports_only_one_window() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        let w = Some(9_000_000);
        let both = |five, week| UsageLimits {
            five_hour: Some(UsageLimit { used_percent: five, resets_at: w }),
            week: Some(UsageLimit { used_percent: week, resets_at: w }),
            captured_at: None,
        };

        hub.publish_rate_limits(both(80, 50), Some(1_000));
        let _ = rx.recv().await.unwrap();

        // A live reading that carries only the five-hour window, re-confirming 80%: the absent week is
        // not a disagreement, so captured_at advances rather than the footer going stale.
        hub.publish_rate_limits(five_hour_at(80, w), Some(100_000));
        hub.publish_snapshot(snapshot_with("@2"));
        assert_eq!(recv_account_captured_at(rx.recv().await.unwrap()), Some(100_000));
    }

    #[tokio::test]
    async fn publish_rate_limits_advances_captured_at_across_sub_epsilon_reset_jitter() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();

        hub.publish_rate_limits(five_hour_at(80, Some(9_000_000)), Some(1_000));
        let _ = rx.recv().await.unwrap();

        // Same percent, reset time wobbling within RESET_EPSILON_MS across sessions: still a live
        // confirmation, so captured_at advances.
        hub.publish_rate_limits(five_hour_at(80, Some(9_060_000)), Some(100_000));
        hub.publish_snapshot(snapshot_with("@2"));
        assert_eq!(recv_account_captured_at(rx.recv().await.unwrap()), Some(100_000));
    }

    #[tokio::test]
    async fn publish_rate_limits_accepts_a_weekly_rollover_to_a_lower_percent() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        let week = |used_percent, resets_at| UsageLimits {
            five_hour: None,
            week: Some(UsageLimit { used_percent, resets_at: Some(resets_at) }),
            captured_at: None,
        };
        let recv_week = |msg| match msg {
            ServerMessage::StateSync { account_limits, .. } => {
                account_limits.and_then(|l| l.week).map(|w| w.used_percent)
            }
            _ => None,
        };
        let base = 9_000_000;

        hub.publish_rate_limits(week(61, base), Some(1_000));
        // The weekly window rolls over (a week later): the lower percent must be taken, not stuck at 61.
        hub.publish_rate_limits(week(2, base + 7 * 86_400_000), Some(2_000));

        assert_eq!(recv_week(rx.recv().await.unwrap()), Some(61));
        assert_eq!(recv_week(rx.recv().await.unwrap()), Some(2));
    }

    #[tokio::test]
    async fn publish_config_and_notifications_broadcast() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.publish_config(ConfigView {
            notify_sound: true,
            update_check: true,
            language: Some("en".into()),
            account_usage: false,
            memo_enabled: false,
            editor: None,
            footer_thresholds: Default::default(),
            notifications: Default::default(),
            dashboard: Default::default(),
            file_size_limits: Default::default(),
            log_file_max_mb: Default::default(),
            server_log_enabled: true,
            operations_log_enabled: true,
            photo_folder: crate::photo_shelf::DEFAULT_PHOTO_FOLDER.into(),
            launch_presets: Vec::new(),
        });
        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::ConfigSync {
                notify_sound: true,
                ..
            }
        ));
        hub.publish_notifications(vec![]);
        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::NotificationsSync { .. }
        ));
    }

    /// An error recorded against a terminal carries its id, so the client can point at the row rather
    /// than leaving the user to guess which of two terminals in a repo it means.
    #[test]
    fn a_terminal_error_names_the_terminal_it_is_about() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.record_terminal_error("n1".to_string(), "restart_failed", "body", "@1", 1);
        let recorded = hub
            .inner
            .read()
            .unwrap()
            .notifications
            .last()
            .cloned()
            .unwrap();
        assert_eq!(recorded.cockpit_terminal_id.as_deref(), Some("@1"));
    }

    #[test]
    fn editor_command_reflects_seed_then_live_update() {
        let hub = ControlHub::new(
            ConfigView {
                editor: Some("code -w".into()),
                ..Default::default()
            },
            vec![],
            snapshot_with("@1"),
        );
        assert_eq!(hub.editor_command(), Some("code -w".into()));
        hub.publish_config(ConfigView {
            editor: None,
            ..Default::default()
        });
        assert_eq!(hub.editor_command(), None);
    }

    async fn next_notifications(
        rx: &mut tokio::sync::broadcast::Receiver<ServerMessage>,
    ) -> Vec<crate::protocol::Notification> {
        loop {
            if let ServerMessage::NotificationsSync { items } = rx.recv().await.unwrap() {
                return items;
            }
        }
    }

    #[test]
    fn recorded_notifications_persist_and_reseed_a_restarted_hub() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications.json");
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.set_notifications_store(path.clone());
        hub.record_activity(
            "id1".to_string(),
            &activity_event(crate::protocol::NotifyKind::Done, "repo"),
            1000,
        );
        // The list is written to disk on the mutation...
        let persisted = crate::notifications_store::read_notifications(&path);
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].id, "id1");
        // ...and seeding a fresh hub with it (a restart) delivers it on connect (index 1).
        let restarted = ControlHub::new(ConfigView::default(), persisted, snapshot_with("@1"));
        match &restarted.connect_messages()[1] {
            ServerMessage::NotificationsSync { items } => {
                assert_eq!(
                    items.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
                    ["id1"]
                );
            }
            other => panic!("expected notifications.sync, got {other:?}"),
        }
    }

    #[test]
    fn dismiss_persists_the_removal_so_a_restart_starts_clean() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notifications.json");
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.set_notifications_store(path.clone());
        hub.record_error("e1".to_string(), "internal", "boom", 1000);
        assert_eq!(
            crate::notifications_store::read_notifications(&path).len(),
            1
        );
        hub.dismiss_notification("e1");
        // The now-empty list removes the file (absent = empty), so a restart reseeds nothing.
        assert!(crate::notifications_store::read_notifications(&path).is_empty());
    }

    #[test]
    fn without_a_store_notifications_stay_ram_only() {
        // A hub with no store path set (tests / standalone) must not touch the filesystem.
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.record_error("e1".to_string(), "internal", "boom", 1000);
        assert!(hub.notifications_path.read().unwrap().is_none());
    }

    #[tokio::test]
    async fn record_activity_appends_with_monotonic_created_at() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        // Even with the same now_ms, createdAt is kept monotonically increasing so occurrence order is preserved (newest-first, so the second entry is at the head).
        hub.record_activity("id1".to_string(), &activity_event(crate::protocol::NotifyKind::Waiting, "repo-a"), 1000);
        hub.record_activity("id2".to_string(), &activity_event(crate::protocol::NotifyKind::Done, "repo-a"), 1000);
        let _first = next_notifications(&mut rx).await;
        let second = next_notifications(&mut rx).await;
        assert_eq!(second.len(), 2);
        assert_eq!(second[0].id, "id2");
        assert_eq!(second[0].created_at, 1001);
        assert_eq!(second[1].created_at, 1000);
        assert_eq!(second[0].title, "完了 repo-a");
        assert_eq!(second[0].session_title.as_deref(), Some("Fix the login form"));
        assert_eq!(second[0].cockpit_terminal_id.as_deref(), Some("@1"));
    }

    #[tokio::test]
    async fn record_warning_appends_warn_notification_and_broadcasts() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_warning(
            "orphan:42".to_string(),
            "👻 孤児プロセス pid 42".to_string(),
            Some("claude --resume".to_string()),
            1000,
        );
        let items = next_notifications(&mut rx).await;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].level, crate::protocol::NotificationLevel::Warn);
        assert_eq!(items[0].id, "orphan:42");
        assert_eq!(items[0].title, "👻 孤児プロセス pid 42");
        assert_eq!(items[0].body.as_deref(), Some("claude --resume"));
    }

    #[tokio::test]
    async fn record_error_appends_error_notification_and_broadcasts() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_error("e1".to_string(), "internal", "boom", 1000);
        let items = next_notifications(&mut rx).await;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].level, crate::protocol::NotificationLevel::Error);
        assert_eq!(items[0].title, "internal");
        assert_eq!(items[0].body.as_deref(), Some("boom"));
        assert_eq!(items[0].toast, Some(false));
    }

    #[test]
    fn activity_entries_fall_back_to_the_last_known_session_title() {
        let mut snapshot = snapshot_with("@1");
        snapshot.sessions[0].title = Some("Known title".to_string());
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot);
        let untitled = NotifyEvent {
            session_title: String::new(),
            ..activity_event(crate::protocol::NotifyKind::Done, "repo")
        };
        hub.record_activity("a".to_string(), &untitled, 1);
        hub.record_terminal_error("e".to_string(), "restart_failed", "body", "@1", 2);
        let recorded = hub.inner.read().unwrap().notifications.clone();
        assert_eq!(recorded.len(), 2);
        assert!(recorded.iter().all(|n| n.session_title.as_deref() == Some("Known title")));
    }

    #[tokio::test]
    async fn record_error_shares_monotonic_clock_with_activity() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_activity("a".to_string(), &activity_event(crate::protocol::NotifyKind::Waiting, "repo"), 1000);
        hub.record_error("e".to_string(), "internal", "boom", 1000);
        let _first = next_notifications(&mut rx).await;
        let second = next_notifications(&mut rx).await;
        // The error is enqueued by +1'ing the same last_notification_at as activity, so it is at the head in newest-first order.
        assert_eq!(second[0].id, "e");
        assert_eq!(second[0].created_at, 1001);
    }

    #[tokio::test]
    async fn record_boundary_failure_appends_warn_and_upserts_by_cause() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_boundary_failure(crate::notifications::BoundaryFailure::RgMissing, 1000);
        hub.record_boundary_failure(crate::notifications::BoundaryFailure::RgMissing, 1000);
        let _first = next_notifications(&mut rx).await;
        let second = next_notifications(&mut rx).await;
        // The same cause upserts into one entry (refreshed timestamp), staying a Warn.
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].id, "boundary:rg-missing");
        assert_eq!(second[0].created_at, 1001);
        assert_eq!(second[0].level, crate::protocol::NotificationLevel::Warn);
        assert_eq!(
            second[0].title,
            crate::notifications::BoundaryFailure::RgMissing.title()
        );
    }

    #[tokio::test]
    async fn record_boundary_failure_keeps_distinct_causes_separate() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_boundary_failure(crate::notifications::BoundaryFailure::RgMissing, 1000);
        hub.record_boundary_failure(crate::notifications::BoundaryFailure::ClaudeMissing, 1000);
        let _first = next_notifications(&mut rx).await;
        let second = next_notifications(&mut rx).await;
        assert_eq!(second.len(), 2);
        let ids: std::collections::HashSet<_> = second.iter().map(|n| n.id.as_str()).collect();
        assert!(ids.contains("boundary:rg-missing"));
        assert!(ids.contains("boundary:claude-missing"));
    }

    #[tokio::test]
    async fn record_pty_exhaustion_appends_sticky_warn_and_dedupes() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.record_pty_exhaustion(1000);
        hub.record_pty_exhaustion(1000);
        let _first = next_notifications(&mut rx).await;
        let second = next_notifications(&mut rx).await;
        // Aggregated into a single entry via a fixed id, with monotonically increasing createdAt, keeping sticky/warn.
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].id, crate::notifications::PTY_EXHAUSTION_ID);
        assert_eq!(second[0].created_at, 1001);
        assert_eq!(second[0].level, crate::protocol::NotificationLevel::Warn);
        assert!(second[0].sticky);
    }

    fn hub_with_notifications(
        notifications: crate::protocol::NotificationSettings,
    ) -> (Arc<ControlHub>, Arc<std::sync::Mutex<Vec<MacNotification>>>) {
        let config = ConfigView { notifications, ..Default::default() };
        let hub = ControlHub::new(config, vec![], snapshot_with("@1"));
        let log = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = log.clone();
        hub.set_notifier(NotifyMode::Both, Arc::new(move |n| sink.lock().unwrap().push(n)));
        (hub, log)
    }

    fn activity_event(kind: crate::protocol::NotifyKind, name: &str) -> NotifyEvent {
        NotifyEvent {
            kind,
            cockpit_terminal_id: "@1".to_string(),
            name: name.to_string(),
            session_title: "Fix the login form".to_string(),
        }
    }

    fn subagent_start_event() -> NotifyEvent {
        NotifyEvent {
            kind: crate::protocol::NotifyKind::SubagentStart,
            cockpit_terminal_id: "@1".to_string(),
            name: "repo".to_string(),
            session_title: "題名".to_string(),
        }
    }

    fn settings_for_subagent_start(
        enabled: bool,
        pref: crate::protocol::NotifyCategoryPref,
    ) -> crate::protocol::NotificationSettings {
        let categories = crate::protocol::NotifyCategories {
            subagent_start: pref,
            ..Default::default()
        };
        crate::protocol::NotificationSettings { enabled, categories, ..Default::default() }
    }

    fn pushed_notify(rx: &mut broadcast::Receiver<ServerMessage>) -> bool {
        std::iter::from_fn(|| rx.try_recv().ok())
            .any(|m| matches!(m, ServerMessage::Notify { .. }))
    }

    #[test]
    fn notify_suppressed_entirely_when_master_off() {
        let settings = settings_for_subagent_start(
            false,
            crate::protocol::NotifyCategoryPref {
                notify: true,
                sound: true,
                sound_type: crate::protocol::SoundPreset::Ping,
            },
        );
        let (hub, macs) = hub_with_notifications(settings);
        let mut rx = hub.subscribe();
        hub.notify(subagent_start_event());
        assert!(!pushed_notify(&mut rx));
        assert!(macs.lock().unwrap().is_empty());
    }

    #[test]
    fn notify_pushes_and_macs_with_sound_when_category_on() {
        let settings = settings_for_subagent_start(
            true,
            crate::protocol::NotifyCategoryPref {
                notify: true,
                sound: true,
                sound_type: crate::protocol::SoundPreset::Ping,
            },
        );
        let (hub, macs) = hub_with_notifications(settings);
        let mut rx = hub.subscribe();
        hub.notify(subagent_start_event());
        assert!(pushed_notify(&mut rx));
        let macs = macs.lock().unwrap();
        assert_eq!(macs.len(), 1);
        assert!(macs[0].sound);
    }

    #[test]
    fn notify_pushes_and_macs_with_sound_when_only_sound_on() {
        // terminal-notifier can't play a sound without a banner, so a sound-only category still fires
        // the macOS notification (with sound); the client suppresses the visual per the same switch.
        let settings = settings_for_subagent_start(
            true,
            crate::protocol::NotifyCategoryPref {
                notify: false,
                sound: true,
                sound_type: crate::protocol::SoundPreset::Ping,
            },
        );
        let (hub, macs) = hub_with_notifications(settings);
        let mut rx = hub.subscribe();
        hub.notify(subagent_start_event());
        assert!(pushed_notify(&mut rx));
        let macs = macs.lock().unwrap();
        assert_eq!(macs.len(), 1);
        assert!(macs[0].sound);
    }

    #[test]
    fn notify_macs_without_sound_when_visual_on_but_sound_off() {
        let settings = settings_for_subagent_start(
            true,
            crate::protocol::NotifyCategoryPref {
                notify: true,
                sound: false,
                sound_type: crate::protocol::SoundPreset::Ping,
            },
        );
        let (hub, macs) = hub_with_notifications(settings);
        hub.notify(subagent_start_event());
        let macs = macs.lock().unwrap();
        assert_eq!(macs.len(), 1);
        assert!(!macs[0].sound);
    }

    fn account(email: &str) -> AccountStatus {
        AccountStatus { logged_in: true, email: Some(email.to_string()) }
    }

    #[test]
    fn account_switch_clears_usage_only_on_a_different_email() {
        assert!(account_switch_clears_usage(&account("a@x.com"), &account("b@x.com")));
        assert!(!account_switch_clears_usage(&account("a@x.com"), &account("a@x.com")));
        // Signing out (email -> none) is a switch away from the account.
        assert!(account_switch_clears_usage(&account("a@x.com"), &AccountStatus::default()));
    }

    #[tokio::test]
    async fn publish_account_status_drops_usage_when_the_account_changes() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        // The current account reports its usage; then a different account signs in.
        hub.publish_account_status(account("old@example.com"));
        hub.publish_rate_limits(five_hour(80), Some(1_000));
        let mut rx = hub.subscribe();

        hub.publish_account_status(account("new@example.com"));
        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::AccountStatus { email: Some(e), .. } if e == "new@example.com"
        ));
        // The stale old-account reading is dropped in the same breath.
        match rx.recv().await.unwrap() {
            ServerMessage::StateSync { account_limits, .. } => assert!(account_limits.is_none()),
            other => panic!("expected state.sync clearing usage, got {other:?}"),
        }
        assert!(hub.account_limits().is_none());
    }

    #[tokio::test]
    async fn publish_account_status_keeps_usage_on_a_same_account_reload() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.publish_account_status(account("me@example.com"));
        hub.publish_rate_limits(five_hour(80), Some(1_000));
        let mut rx = hub.subscribe();

        hub.publish_account_status(account("me@example.com"));
        assert!(matches!(
            rx.recv().await.unwrap(),
            ServerMessage::AccountStatus { .. }
        ));
        // A same-account reload broadcasts nothing more: the reading is still valid.
        assert!(rx.try_recv().is_err());
        assert_eq!(
            hub.account_limits().and_then(|l| l.five_hour).map(|w| w.used_percent),
            Some(80)
        );
    }

    fn published_ids(msg: ServerMessage) -> Vec<String> {
        match msg {
            ServerMessage::StateSync { cockpit_terminals, .. } => cockpit_terminals
                .into_iter()
                .map(|t| t.cockpit_terminal_id)
                .collect(),
            other => panic!("expected state.sync, got {other:?}"),
        }
    }

    fn created(id: &str, org: &str) -> CockpitTerminalInfo {
        CockpitTerminalInfo {
            org: org.to_string(),
            state: "starting".to_string(),
            ..snapshot_with(id).sessions.remove(0)
        }
    }

    #[tokio::test]
    async fn a_created_terminal_is_published_without_waiting_for_a_pass() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();

        hub.publish_created(created("@new", "fresh"));

        assert_eq!(published_ids(rx.recv().await.unwrap()), ["@1", "@new"]);
        assert_eq!(hub.reported_state("@new").as_deref(), Some("starting"));
        match hub.current_state_sync() {
            ServerMessage::StateSync { orgs, .. } => assert_eq!(orgs, ["org", "fresh"]),
            other => panic!("expected state.sync, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_pass_that_missed_the_creation_keeps_the_created_terminal() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.publish_created(created("@new", "org"));
        let mut rx = hub.subscribe();

        hub.publish_snapshot(snapshot_with("@1"));

        assert_eq!(published_ids(rx.recv().await.unwrap()), ["@1", "@new"]);
    }

    #[tokio::test]
    async fn a_pass_that_includes_the_created_terminal_takes_over_its_row() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.publish_created(created("@new", "org"));
        let mut with_new = snapshot_with("@1");
        with_new.sessions.push(snapshot_with("@new").sessions.remove(0));
        hub.publish_snapshot(with_new);
        let mut rx = hub.subscribe();

        hub.publish_snapshot(snapshot_with("@1"));

        assert_eq!(published_ids(rx.recv().await.unwrap()), ["@1"]);
        assert_eq!(hub.reported_state("@new"), None);
    }

    #[tokio::test]
    async fn closing_a_created_terminal_before_any_pass_withdraws_its_row() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        hub.publish_created(created("@new", "org"));
        let mut rx = hub.subscribe();

        hub.forget_created("@new");

        assert_eq!(published_ids(rx.recv().await.unwrap()), ["@1"]);
        hub.publish_snapshot(snapshot_with("@1"));
        assert_eq!(published_ids(rx.recv().await.unwrap()), ["@1"]);
    }

    #[test]
    fn forgetting_a_terminal_that_was_never_pending_publishes_nothing() {
        let hub = ControlHub::new(ConfigView::default(), vec![], snapshot_with("@1"));
        let mut rx = hub.subscribe();
        hub.forget_created("@1");
        assert!(rx.try_recv().is_err());
    }
}
