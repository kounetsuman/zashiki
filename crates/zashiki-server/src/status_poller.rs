//! The evaluation logic of the server-side state poller.
//! It captures every work window, decides using core's pure functions, and notifies the caller only when something
//! changed. The infra (screen capture / ps / jsonl reads) is injected via `PollerPorts`, and this module holds only
//! the logic (timer driving and WS broadcast wiring come later).

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use zashiki_core::process_tree::{
    build_process_maps, count_monitors, count_vitest_in_tree, parse_ps_snapshot, pids_in_tree,
};
use zashiki_core::repos::org_of_cwd;
use zashiki_core::session_state::{
    apply_jsonl_fallback, apply_loop_pending, apply_startup_grace, count_running_subagents,
    detect_state, fleet_view_counts, footer_pills, has_api_error, has_bg_agent, hook_event_fresh_within_sec,
    is_limit_reached,
    is_menu_open, is_wizard, open_tasks_remaining, resolve_state, skill_agents_running, startup_grace_polls,
    all_subagents_stopped, stopped_since_last_write, subagent_fresh_within_sec, CockpitTerminalState, DetectStateOptions,
};

use crate::jsonl::{
    last_user_or_assistant_event, loop_wakeup_pending, pending_question, prompt_of_call, TranscriptTitle,
};
use crate::hooks::NotifyEvent;
use crate::protocol::{
    CockpitTerminalInfo, NotifyKind, QuietSubagent, SessionUsage, SubagentProgress,
    UsageBeforeCompaction,
};
use zashiki_core::subagent_progress::{subagent_progress as batch_progress, LIVE_WITHIN_MS};
use crate::shells::{
    count_running_shells_for_sid, parse_lsof_fd_outputs, parse_lsof_socket_stdout_pids, ShellOutput,
};

const TITLE_MAX_CHARS: usize = 30;

/// The wire value for a terminal whose process has ended (`CockpitTerminalState::Exited`).
const EXITED_WIRE: &str = "exited";

/// Wire value for a terminal whose process is up but is not running claude.
const NO_CLAUDE_WIRE: &str = "no_claude";

/// Wire value for a terminal that has no claude yet but is still inside the startup grace. The poll
/// that first sees claude gone publishes this, not `no_claude`, so an edge guard needs both.
const STARTING_WIRE: &str = "starting";

/// Detect Background Activity edges between two snapshots: per terminal, a subagent / background-shell
/// count crossing 0→>0 fires a start, >0→0 fires an end. Only terminals present in both snapshots are
/// considered, so a newly-appearing terminal (or the first poll cycle, which has no previous snapshot)
/// never fires — a reconnect or restart that resends running state does not burst. Absent counts read
/// as 0.
///
/// A terminal reports no edge at all while claude is gone from it — including the startup grace, which
/// is what the poll that first sees it gone publishes — or it has just been replaced: an end would
/// claim work finished when it was cut off, and a start would attribute a survivor's activity to a
/// terminal that is no longer running it. `replaced` names the terminals whose process changed this
/// round (a restart, or an account switch).
pub fn detect_activity_transitions(
    prev: &StateSnapshot,
    cur: &StateSnapshot,
    replaced: &HashSet<String>,
) -> Vec<NotifyEvent> {
    let mut events = Vec::new();
    for session in &cur.sessions {
        let Some(before) = prev
            .sessions
            .iter()
            .find(|s| s.cockpit_terminal_id == session.cockpit_terminal_id)
        else {
            continue;
        };
        let counts = [
            (
                before.running_subagents.unwrap_or(0),
                session.running_subagents.unwrap_or(0),
                NotifyKind::SubagentStart,
                NotifyKind::SubagentEnd,
            ),
            (
                before.shells_running.unwrap_or(0),
                session.shells_running.unwrap_or(0),
                NotifyKind::ShellStart,
                NotifyKind::ShellEnd,
            ),
        ];
        for (prev_n, cur_n, start, end) in counts {
            let settled = session.state != EXITED_WIRE
                && session.state != NO_CLAUDE_WIRE
                && session.state != STARTING_WIRE
                && !replaced.contains(&session.cockpit_terminal_id);
            let kind = if prev_n == 0 && cur_n > 0 && settled {
                Some(start)
            } else if prev_n > 0 && cur_n == 0 && settled {
                Some(end)
            } else {
                None
            };
            if let Some(kind) = kind {
                events.push(NotifyEvent {
                    kind,
                    cockpit_terminal_id: session.cockpit_terminal_id.clone(),
                    name: session.name.clone(),
                    session_title: session.title.clone().unwrap_or_default(),
                });
            }
        }
    }
    events
}

pub use crate::poller_types::{
    CockpitTerminal, CockpitTerminalPane, HookEventAge, ModelReading, PollConfig, PollerPorts,
    Slices, StateSnapshot,
};
pub use zashiki_core::session_state::SubagentTranscript;

use crate::poller_eval_helpers::{
    build_orgs, claude_is_alive, is_pane_in_mode, last_path_segment, pick_pane,
    resolve_bg_agent_marker, resolve_limit_markers, resolve_menu_markers, resolve_model, roots_ref,
    startup_step, state_wire,
};
use crate::protocol::StartupStep;

/// How long a starting claude is waited on to report its session before the steps stop waiting for
/// it: without zashiki's hooks registered, no report ever comes.
const SESSION_REPORT_WAIT: Duration = Duration::from_secs(15);

/// The server-side state poller (the core evaluation logic). It holds the previous state for pane_in_mode skips
/// and the title cache, keeping them across `evaluate` calls.
#[derive(Default)]
pub struct StatusPoller {
    last: Option<StateSnapshot>,
    /// The previous state of windows whose decision was skipped due to pane_in_mode (copy-mode, etc.).
    prev_states: HashMap<String, CockpitTerminalState>,
    /// The previous limited of windows whose decision was skipped due to pane_in_mode (carried over because the capture becomes history and cannot be re-decided).
    prev_limited: HashMap<String, bool>,
    /// The previous menu_open of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited).
    prev_menu_open: HashMap<String, bool>,
    /// The previous api_error of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited).
    prev_api_error: HashMap<String, bool>,
    /// The previous background-agent presence of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited, so the subagent chip does not flicker off during copy-mode).
    prev_bg_present: HashMap<String, bool>,
    /// The previous on-screen open-task fact of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited, so watching does not flicker off during copy-mode).
    prev_open_tasks: HashMap<String, bool>,
    /// The previous footer MCP task count of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited).
    prev_mcp_tasks: HashMap<String, usize>,
    /// The previous footer shell count of windows whose decision was skipped due to pane_in_mode (carried over for the same reason as prev_limited).
    prev_footer_shells: HashMap<String, usize>,
    /// The consecutive no_claude poll count per window (material for the startup grace decision). Reset to 0 on anything other than no_claude.
    no_claude_streak: HashMap<String, u32>,
    /// Terminals whose process was replaced during the last evaluate. Whatever work the old one had
    /// was cut off with it, so it must not be reported as having finished.
    replaced_this_round: HashSet<String>,
    /// The most recent picked pane pid per window. The basis for detecting a window rebuild from restore/kill
    /// (a pid change under the same cockpit_terminal_id) and resetting the streak (closes the gap where stale carried-over state disables the grace).
    last_pid: HashMap<String, i64>,
    /// The most recent launch-argument sid seen per window (stable across a relaunch with `--resume`). When the pane-pid trace later
    /// fails to reach claude, this recovers the session as long as that sid is still live in the ps
    /// table (`ProcessMaps::has_sid`), so a stale pane pid does not misread a live session as no_claude.
    last_sid: HashMap<String, String>,
    /// The Claude Session last handed to `remember_claude_session` per Cockpit Terminal, so the registry is
    /// written only when it changes.
    remembered_sid: HashMap<String, String>,
    /// `cwd\0sid` → the title Claude Code wrote for the session (cached since it never changes).
    title_cache: HashMap<String, String>,
    /// Terminals whose current process has finished starting (ready, or failed). They report no
    /// startup step until their process is replaced, so a busy terminal never reads as starting.
    started: HashSet<String>,
    /// When claude was first seen in each terminal still starting, for [`SESSION_REPORT_WAIT`].
    claude_seen_at: HashMap<String, Instant>,
}

impl StatusPoller {
    pub fn new() -> Self {
        Self::default()
    }

    /// The most recent evaluation result (None if not yet evaluated).
    pub fn snapshot(&self) -> Option<&StateSnapshot> {
        self.last.as_ref()
    }

    /// Terminals whose process was replaced during the last [`Self::evaluate`].
    pub fn replaced_this_round(&self) -> &HashSet<String> {
        &self.replaced_this_round
    }

    /// Ages every "claude first seen" mark by `by`, so a test can reach the report wait without waiting.
    #[cfg(test)]
    fn age_claude_seen_for_test(&mut self, by: Duration) {
        for at in self.claude_seen_at.values_mut() {
            *at = at.checked_sub(by).unwrap_or(*at);
        }
    }

    fn startup_step_of(
        &mut self,
        cockpit_terminal_id: &str,
        state: CockpitTerminalState,
        claude_present: bool,
        session_reported: bool,
    ) -> Option<StartupStep> {
        if self.started.contains(cockpit_terminal_id) {
            return None;
        }
        let report_overdue = claude_present
            && self
                .claude_seen_at
                .entry(cockpit_terminal_id.to_string())
                .or_insert_with(Instant::now)
                .elapsed()
                >= SESSION_REPORT_WAIT;
        let step = startup_step(state, claude_present, session_reported || report_overdue);
        if step.is_none() {
            self.started.insert(cockpit_terminal_id.to_string());
            self.claude_seen_at.remove(cockpit_terminal_id);
        }
        step
    }


    /// Evaluates all windows to build a StateSnapshot. The returned bool indicates whether it changed from last time
    /// (the caller broadcasts only when true).
    pub async fn evaluate<P: PollerPorts>(
        &mut self,
        ports: &P,
        config: &PollConfig,
    ) -> (StateSnapshot, bool) {
        self.replaced_this_round.clear();
        let windows = ports.list_work_windows().await;
        let maps = build_process_maps(&parse_ps_snapshot(&ports.ps_snapshot().await));
        // No windows = no session to attribute a shell to, so skip the lsof spawn entirely.
        let lsof = if windows.is_empty() {
            String::new()
        } else {
            ports
                .lsof_fd_outputs(&pids_in_tree(ports.server_pid(), &maps))
                .await
        };
        let shell_outputs = parse_lsof_fd_outputs(&lsof);
        let socket_stdout_pids = parse_lsof_socket_stdout_pids(&lsof);

        let mut sessions = Vec::new();
        for win in &windows {
            if let Some(info) = self
                .evaluate_window(win, &maps, &shell_outputs, &socket_stdout_pids, ports, config)
                .await
            {
                sessions.push(info);
            }
        }

        // Forget the previous state of vanished windows (prevents unbounded map growth).
        let live: std::collections::HashSet<&str> =
            sessions.iter().map(|s| s.cockpit_terminal_id.as_str()).collect();
        self.prev_states.retain(|id, _| live.contains(id.as_str()));
        self.prev_limited.retain(|id, _| live.contains(id.as_str()));
        self.prev_menu_open.retain(|id, _| live.contains(id.as_str()));
        self.prev_api_error.retain(|id, _| live.contains(id.as_str()));
        self.prev_bg_present.retain(|id, _| live.contains(id.as_str()));
        self.prev_open_tasks.retain(|id, _| live.contains(id.as_str()));
        self.prev_mcp_tasks.retain(|id, _| live.contains(id.as_str()));
        self.prev_footer_shells.retain(|id, _| live.contains(id.as_str()));
        self.no_claude_streak
            .retain(|id, _| live.contains(id.as_str()));
        self.last_pid.retain(|id, _| live.contains(id.as_str()));
        self.last_sid.retain(|id, _| live.contains(id.as_str()));
        self.remembered_sid.retain(|id, _| live.contains(id.as_str()));
        self.started.retain(|id| live.contains(id.as_str()));
        self.claude_seen_at.retain(|id, _| live.contains(id.as_str()));
        let claude_sessions: Vec<(&str, &str)> = sessions
            .iter()
            .filter_map(|s| Some((s.cwd.as_deref()?, s.sid.as_deref()?)))
            .collect();
        ports.keep_status_scans(&claude_sessions);

        let snapshot = StateSnapshot {
            orgs: build_orgs(&config.repos_roots, &sessions),
            sessions,
            org_colors: config.org_colors.clone(),
            org_aliases: config.org_aliases.clone(),
        };
        let changed = self.last.as_ref() != Some(&snapshot);
        self.last = Some(snapshot.clone());
        (snapshot, changed)
    }

    async fn evaluate_window<P: PollerPorts>(
        &mut self,
        win: &CockpitTerminal,
        maps: &zashiki_core::process_tree::ProcessMaps,
        shell_outputs: &[ShellOutput],
        socket_stdout_pids: &HashSet<i64>,
        ports: &P,
        config: &PollConfig,
    ) -> Option<CockpitTerminalInfo> {
        let picked = pick_pane(win, maps)?;
        let claude_pid = picked.claude_pid;
        let cwd = picked.cwd;
        let pid = picked.pid;
        // A pane pid change means restore/kill rebuilt the window, so the remembered sid no longer
        // belongs to it and must not be recovered below.
        if self.last_pid.get(&win.cockpit_terminal_id) != Some(&pid) {
            self.last_sid.remove(&win.cockpit_terminal_id);
        }
        // The pane-pid trace can miss a live claude when the recorded pane pid goes stale; fall back to
        // the last-seen sid only while its claude is still in the ps table (proof it is alive, not exited).
        let sid = picked.sid.or_else(|| {
            self.last_sid
                .get(&win.cockpit_terminal_id)
                .filter(|s| maps.has_sid(s.as_str()))
                .cloned()
        });
        if let Some(s) = &sid {
            self.last_sid.insert(win.cockpit_terminal_id.clone(), s.clone());
        }
        let claude_pid =
            claude_pid.or_else(|| sid.as_deref().and_then(|s| maps.claude_pid_with_sid(s)));
        // An in-session `/resume` or `/clear` moves claude to a sid its launch arguments never show.
        // Its hooks report it, and only what the claude running the pane reported counts: a relaunched
        // claude has another pid, and a claude it started (`claude -p`) is not the pane's.
        let reported_sid = match claude_pid {
            Some(pid) => ports.reported_claude_session(&win.cockpit_terminal_id, pid).await,
            None => None,
        };
        let session_reported = reported_sid.is_some();
        let sid = sid.map(|launch_sid| reported_sid.unwrap_or(launch_sid));
        if let Some(sid) = &sid {
            if self.remembered_sid.get(&win.cockpit_terminal_id) != Some(sid) {
                ports.remember_claude_session(&win.cockpit_terminal_id, sid).await;
                self.remembered_sid
                    .insert(win.cockpit_terminal_id.clone(), sid.clone());
            }
        }
        let org = org_of_cwd(&cwd, &roots_ref(&config.repos_roots)).to_string();

        let title_key = sid.as_ref().map(|s| format!("{cwd}\u{0}{s}"));

        let in_mode = is_pane_in_mode(win, &picked.pane_id);
        let mut skill_agents: Option<usize> = None;
        let mut fleet_view_working: Option<usize> = None;
        let mut bg_agent_scraped = false;
        let mut open_tasks_on_screen = false;
        let mut mcp_tasks = 0;
        let mut footer_shells = 0;
        let mut footer_shells_held = false;
        let (mut state, mut limited, mut menu_open, mut api_error) = if in_mode {
            (
                self.prev_states
                    .get(&win.cockpit_terminal_id)
                    .copied()
                    .unwrap_or(CockpitTerminalState::Unknown),
                self.prev_limited
                    .get(&win.cockpit_terminal_id)
                    .copied()
                    .unwrap_or(false),
                self.prev_menu_open
                    .get(&win.cockpit_terminal_id)
                    .copied()
                    .unwrap_or(false),
                self.prev_api_error
                    .get(&win.cockpit_terminal_id)
                    .copied()
                    .unwrap_or(false),
            )
        } else {
            let capture = ports.capture_pane(&picked.pane_id).await;
            let state = detect_state(
                &capture,
                &DetectStateOptions {
                    has_claude: sid.is_some(),
                    run_marker: config.run_marker.as_deref(),
                    bg_agent_marker: config.bg_agent_marker.as_deref(),
                },
            );
            // Claude Code's last frame stays on screen after it quits; its pills describe nothing running.
            let pills = if sid.is_some() { footer_pills(&capture) } else { Default::default() };
            skill_agents = skill_agents_running(&capture).or((pills.agents > 0).then_some(pills.agents));
            mcp_tasks = pills.mcp_tasks;
            footer_shells_held = sid.is_some() && is_wizard(&capture);
            footer_shells = if footer_shells_held {
                self.prev_footer_shells
                    .get(&win.cockpit_terminal_id)
                    .copied()
                    .unwrap_or(0)
            } else {
                pills.shells
            };
            fleet_view_working = fleet_view_counts(&capture).map(|f| f.working);
            bg_agent_scraped =
                has_bg_agent(&capture, resolve_bg_agent_marker(config)) || skill_agents.is_some();
            open_tasks_on_screen = open_tasks_remaining(&capture).is_some();
            let limit_markers = resolve_limit_markers(config);
            let limit_refs: Vec<&str> = limit_markers.iter().map(String::as_str).collect();
            let limited = is_limit_reached(&capture, &limit_refs);
            let markers = resolve_menu_markers(config);
            let marker_refs: Vec<&str> = markers.iter().map(String::as_str).collect();
            let menu_open = is_menu_open(&capture, &marker_refs);
            (state, limited, menu_open, has_api_error(&capture))
        };
        if in_mode {
            bg_agent_scraped = self
                .prev_bg_present
                .get(&win.cockpit_terminal_id)
                .copied()
                .unwrap_or(false);
            open_tasks_on_screen = self
                .prev_open_tasks
                .get(&win.cockpit_terminal_id)
                .copied()
                .unwrap_or(false);
            mcp_tasks = self
                .prev_mcp_tasks
                .get(&win.cockpit_terminal_id)
                .copied()
                .unwrap_or(0);
            footer_shells = self
                .prev_footer_shells
                .get(&win.cockpit_terminal_id)
                .copied()
                .unwrap_or(0);
        }

        let mut slices: Option<Slices> = None;
        if let Some(sid) = &sid {
            let no_screen_hint = matches!(
                state,
                CockpitTerminalState::Idle | CockpitTerminalState::Watching
            );
            if no_screen_hint {
                slices = ports.read_slices(&cwd, sid).await;
            }
            if no_screen_hint {
                let last_ev = slices
                    .as_ref()
                    .and_then(|s| last_user_or_assistant_event(&s.tail));
                let age = slices.as_ref().map(|s| s.mtime_age_sec);
                state = apply_jsonl_fallback(state, last_ev.as_ref(), age, config.poll_sec);
                let loop_pending = slices
                    .as_ref()
                    .is_some_and(|s| loop_wakeup_pending(&s.tail));
                state = apply_loop_pending(state, loop_pending);
            }
        }

        // Startup grace: right after restore/new, claude has not yet appeared in the process tree and looks like
        // no_claude. Count the consecutive polls since no_claude began and fall back to Starting while within the
        // grace. in_mode has no decision (it carries over the previous state), so pass through without touching the streak.
        if !in_mode {
            // A pid change under the same cockpit_terminal_id signals that restore/kill rebuilt the window. Discard the
            // carried-over streak (e.g. the previous claude already settled as no_claude) and apply the grace to the rebuilt window.
            let rebuilt = self.last_pid.insert(win.cockpit_terminal_id.clone(), pid) != Some(pid);
            if rebuilt {
                self.no_claude_streak.remove(&win.cockpit_terminal_id);
            }
            // A pid change is only visible once the new process is up; the teardown before it is just
            // as much a replacement, and reads the same way to the activity counts.
            if rebuilt || win.replacing {
                self.replaced_this_round
                    .insert(win.cockpit_terminal_id.clone());
                self.started.remove(&win.cockpit_terminal_id);
                self.claude_seen_at.remove(&win.cockpit_terminal_id);
                if footer_shells_held {
                    footer_shells = 0;
                }
            }
            let streak = if state == CockpitTerminalState::NoClaude {
                let entry = self
                    .no_claude_streak
                    .entry(win.cockpit_terminal_id.clone())
                    .or_insert(0);
                *entry += 1;
                *entry
            } else {
                self.no_claude_streak.remove(&win.cockpit_terminal_id);
                0
            };
            state = apply_startup_grace(state, streak, startup_grace_polls(config.poll_sec));
        }

        // A fresh hook event arbitrates only the waiting-input dimension on top of the scrape.
        // prev_states stores the scrape base (not the resolved state) so the arbitration is recomputed
        // each poll rather than compounding.
        let scrape_state = state;
        let state = match &sid {
            Some(sid) => {
                let (event, fresh) = match ports.last_hook_event(sid).await {
                    Some(h) => (
                        Some(h.event),
                        h.age_sec <= hook_event_fresh_within_sec(config.poll_sec),
                    ),
                    None => (None, false),
                };
                resolve_state(scrape_state, event, fresh, true)
            }
            None => scrape_state,
        };
        // A wizard-priority scrape hides the footer from detect_state, so an arbitration verdict
        // of Idle (fresh Done clearing a phantom bell) re-reads the on-screen open-task fact.
        let state = if state == CockpitTerminalState::Idle && open_tasks_on_screen {
            CockpitTerminalState::Watching
        } else {
            state
        };
        // The pane keeps rendering its last screen after the process behind it ends, so every verdict
        // scraped above describes a terminal that is no longer there — the activity it showed included.
        // Left standing, a tray frozen on screen would keep reporting subagents that cannot be running.
        // Only the screen-derived signals are dropped: what is read from the process table below stays,
        // because a descendant that outlived the terminal really is still running.
        let state = if win.exited {
            skill_agents = None;
            fleet_view_working = None;
            bg_agent_scraped = false;
            open_tasks_on_screen = false;
            mcp_tasks = 0;
            footer_shells = 0;
            limited = false;
            menu_open = false;
            api_error = false;
            CockpitTerminalState::Exited
        } else {
            state
        };

        let mut title: Option<String> = None;
        if let (Some(key), Some(sid)) = (&title_key, &sid) {
            title = match self.title_cache.get(key) {
                Some(cached) => Some(cached.clone()),
                None => {
                    let read = ports.read_title(&cwd, sid, TITLE_MAX_CHARS).await;
                    if let Some(TranscriptTitle::Ai(t)) = &read {
                        self.title_cache.insert(key.clone(), t.clone());
                    }
                    read.map(TranscriptTitle::into_text)
                }
            };
        }

        // Orthogonal to the resolved state, not gated on it: detect_state resolves a busy main to
        // `Running` before it can reach the bg panel, so gating on `RunningBgAgent` would drop the
        // count whenever the main is also working. A scraped tray is itself proof of >=1 live agent,
        // so `bg_present` floors the count at 1 even when the jsonl mtimes have gone stale — until
        // every transcript it could account for has a `SubagentStop` against it (`all_subagents_stopped`).
        let bg_present = bg_agent_scraped || state == CockpitTerminalState::RunningBgAgent;
        let mut running_subagents = 0;
        if bg_present {
            running_subagents = if let Some(n) = skill_agents {
                n
            } else if let Some(sid) = &sid {
                let transcripts = ports.subagent_transcripts(&cwd, sid).await;
                let ages: Vec<f64> = transcripts.iter().map(|t| t.age_sec).collect();
                let recorded =
                    count_running_subagents(&ages, subagent_fresh_within_sec(config.poll_sec));
                if recorded > 0 {
                    recorded
                } else if !bg_agent_scraped {
                    // No tray/panel on screen: use the FleetView header's working count (a dashboard
                    // terminal records no subagents of its own); carried-over state floors at 1.
                    fleet_view_working.unwrap_or(1)
                } else {
                    let stopped = ports.stopped_subagent_ages_sec(sid).await;
                    if all_subagents_stopped(&transcripts, &stopped) {
                        0
                    } else {
                        1
                    }
                }
            } else {
                1
            };
        }

        // Only sids with a live fd1 output need a transcript read to tell bg from fg; absent that,
        // there is nothing resident (0 shells is omitted, not sent as 0). An ended terminal reports
        // none: the sid is resolved by walking the pane's own subtree, and anything that outlived the
        // terminal was reparented out of it.
        let mut shells_with_task_output = 0;
        if let Some(sid) = &sid {
            if shell_outputs.iter().any(|o| &o.sid == sid) {
                let bg_ids = ports.background_task_ids(&cwd, sid).await;
                shells_with_task_output = count_running_shells_for_sid(shell_outputs, sid, &bg_ids);
            }
        }
        // A shell that sends its own output elsewhere holds no task output file open; only the
        // footer pill counts it.
        let shells_running = match shells_with_task_output.max(footer_shells as u32) {
            0 => None,
            n => Some(n),
        };

        // Counted from the pane pid so claude's Bash-spawned test runs (deeper in the subtree) are
        // included. Absent when zero, mirroring the other Background Activity counts. Unlike the
        // shells above — which lsof finds by sid anywhere in the server's process subtree — this walks
        // the pane's subtree, so survivors reparented away from an ended terminal fall out of it on
        // their own.
        let vitest_running = match count_vitest_in_tree(pid, maps) {
            0 => None,
            n => Some(n),
        };

        let monitors_running = match claude_pid.map(|p| count_monitors(p, maps, socket_stdout_pids)) {
            None | Some(0) => None,
            n => n,
        };

        let footer_sid = sid.as_deref().filter(|_| claude_is_alive(state));
        let usage_data = match footer_sid {
            Some(sid) => ports.session_usage(&cwd, sid).await,
            None => None,
        };
        // Claude Code's statusLine knows the model from a session's first render and follows an
        // in-session `/model` switch, while the transcript only learns it from an assistant reply.
        // A resolved sid already means claude is in the ps table, so the report is read even in the
        // states that keep the transcript unread (a pane scrolled back into copy-mode reads Unknown).
        let reported_model = match &sid {
            Some(sid) => ports.active_model(sid).await,
            None => None,
        };
        let transcript_model = usage_data.as_ref().and_then(|d| {
            d.model.clone().map(|model| ModelReading { model, at_ms: d.model_at_ms })
        });
        let model = resolve_model(reported_model, transcript_model);
        let prompt_sent_ms = usage_data.as_ref().and_then(|d| d.last_prompt_at_ms);
        let subagent_progress = match footer_sid {
            Some(sid) => {
                let now_ms = ports.now_ms();
                let since_ms = prompt_sent_ms
                    .unwrap_or(now_ms)
                    .min(now_ms.saturating_sub(LIVE_WITHIN_MS));
                let mut records = ports.subagent_records(&cwd, sid, since_ms).await;
                // A foreground subagent's metadata never says it finished; a SubagentStop it has not
                // written past does.
                let stopped = ports.stopped_subagent_ages_sec(sid).await;
                for record in &mut records {
                    let write_age_sec = (now_ms.saturating_sub(record.last_write_ms) / 1000) as f64;
                    record.finished |= stopped
                        .get(&record.agent_id)
                        .is_some_and(|stop_age| stopped_since_last_write(*stop_age, write_age_sec));
                }
                batch_progress(&records, now_ms, prompt_sent_ms).map(subagent_progress_wire)
            }
            None => None,
        };
        let pending_prompt = match (&sid, state) {
            (Some(sid), CockpitTerminalState::WaitingInput) => match ports.pending_approval(sid).await {
                Some(approval) => Some(prompt_of_call(&approval.tool, &approval.input, &cwd)),
                None => {
                    if slices.is_none() {
                        slices = ports.read_slices(&cwd, sid).await;
                    }
                    slices.as_ref().and_then(|s| pending_question(&s.tail))
                }
            },
            _ => None,
        };
        let usage = usage_data.map(|d| SessionUsage {
            turn_tokens: d.turn_tokens,
            session_tokens: d.session_tokens,
            subagent_tokens: d.subagent_tokens,
            turn_started_at: d.turn_started_at_ms,
            session_started_at: d.session_started_at_ms,
            before_compaction: d.before_compaction.map(|b| UsageBeforeCompaction {
                session_tokens: b.session_tokens,
                subagent_tokens: b.subagent_tokens,
                elapsed_ms: b.compacted_at_ms.saturating_sub(b.started_at_ms),
            }),
        });

        let startup_step = self.startup_step_of(
            &win.cockpit_terminal_id,
            state,
            claude_pid.is_some(),
            session_reported,
        );
        self.prev_states
            .insert(win.cockpit_terminal_id.clone(), scrape_state);
        self.prev_limited.insert(win.cockpit_terminal_id.clone(), limited);
        self.prev_menu_open
            .insert(win.cockpit_terminal_id.clone(), menu_open);
        self.prev_api_error
            .insert(win.cockpit_terminal_id.clone(), api_error);
        self.prev_bg_present
            .insert(win.cockpit_terminal_id.clone(), bg_agent_scraped);
        self.prev_open_tasks
            .insert(win.cockpit_terminal_id.clone(), open_tasks_on_screen);
        self.prev_mcp_tasks
            .insert(win.cockpit_terminal_id.clone(), mcp_tasks);
        self.prev_footer_shells
            .insert(win.cockpit_terminal_id.clone(), footer_shells);
        Some(CockpitTerminalInfo {
            cockpit_terminal_id: win.cockpit_terminal_id.clone(),
            name: win.name.clone(),
            org,
            repo: last_path_segment(&cwd).to_string(),
            cwd: Some(cwd.clone()),
            state: state_wire(state).to_string(),
            title,
            sid,
            active: win.active,
            running_subagents: Some(running_subagents as u32),
            shells_running,
            monitors_running,
            mcp_tasks_running: (mcp_tasks > 0).then_some(mcp_tasks as u32),
            vitest_running,
            limited,
            menu_open,
            api_error,
            model,
            usage,
            startup_step,
            subagent_progress,
            pending_prompt,
        })
    }
}

fn subagent_progress_wire(p: zashiki_core::subagent_progress::SubagentProgress) -> SubagentProgress {
    SubagentProgress {
        done: p.done,
        total: p.total,
        quiet: p
            .quiet
            .into_iter()
            .map(|q| QuietSubagent { label: q.label, quiet_since: q.quiet_since_ms })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jsonl::transcript_title;
    use std::collections::{BTreeMap, HashSet};

    const SID: &str = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";

    fn pane(pane_id: &str, pid: i64, left: i64, cwd: &str) -> CockpitTerminalPane {
        CockpitTerminalPane {
            pane_id: pane_id.to_string(),
            active: true,
            pid,
            left,
            in_mode: false,
            current_path: cwd.to_string(),
        }
    }

    fn window(cockpit_terminal_id: &str, name: &str, panes: Vec<CockpitTerminalPane>) -> CockpitTerminal {
        CockpitTerminal {
            exited: false,
            replacing: false,
            cockpit_terminal_id: cockpit_terminal_id.to_string(),
            name: name.to_string(),
            active: true,
            panes,
        }
    }

    #[derive(Default)]
    struct FakePorts {
        windows: Vec<CockpitTerminal>,
        ps: String,
        captures: HashMap<String, String>,
        slices: HashMap<String, Slices>,
        subagent_ages: HashMap<String, Vec<f64>>,
        lsof: String,
        server_pid: Option<i64>,
        lsof_pids: std::sync::Mutex<Vec<Vec<i64>>>,
        bg_task_ids: HashMap<String, HashSet<String>>,
        hook_events: HashMap<String, HookEventAge>,
        subagent_stops: HashMap<String, HashMap<String, f64>>,
        session_usages: HashMap<String, crate::jsonl::SessionUsageData>,
        active_models: HashMap<String, ModelReading>,
        reported_sessions: HashMap<(String, i64), String>,
        remembered_sessions: std::sync::Mutex<Vec<(String, String)>>,
        kept_status_scans: std::sync::Mutex<Vec<Vec<(String, String)>>>,
        subagent_records: HashMap<String, Vec<zashiki_core::subagent_progress::SubagentRecord>>,
        approvals: HashMap<String, crate::hook_event_store::PendingApproval>,
        subagent_record_since: std::sync::Mutex<Vec<u64>>,
        now_ms: Option<u64>,
    }

    impl PollerPorts for FakePorts {
        async fn list_work_windows(&self) -> Vec<CockpitTerminal> {
            self.windows.clone()
        }
        fn now_ms(&self) -> u64 {
            self.now_ms.unwrap_or(0)
        }
        async fn subagent_records(
            &self,
            cwd: &str,
            sid: &str,
            since_ms: u64,
        ) -> Vec<zashiki_core::subagent_progress::SubagentRecord> {
            self.subagent_record_since.lock().unwrap().push(since_ms);
            self.subagent_records
                .get(&format!("{cwd}\u{0}{sid}"))
                .cloned()
                .unwrap_or_default()
        }
        async fn capture_pane(&self, target: &str) -> String {
            self.captures.get(target).cloned().unwrap_or_default()
        }
        async fn ps_snapshot(&self) -> String {
            self.ps.clone()
        }
        async fn read_slices(&self, cwd: &str, sid: &str) -> Option<Slices> {
            self.slices
                .get(&format!("{cwd}\u{0}{sid}"))
                .map(|s| Slices {
                    head: s.head.clone(),
                    tail: s.tail.clone(),
                    mtime_age_sec: s.mtime_age_sec,
                })
        }
        async fn read_title(
            &self,
            cwd: &str,
            sid: &str,
            max_chars: usize,
        ) -> Option<TranscriptTitle> {
            self.slices
                .get(&format!("{cwd}\u{0}{sid}"))
                .and_then(|s| transcript_title(&s.head, max_chars))
        }
        async fn pending_approval(&self, sid: &str) -> Option<crate::hook_event_store::PendingApproval> {
            self.approvals.get(sid).cloned()
        }
        async fn stopped_subagent_ages_sec(&self, sid: &str) -> HashMap<String, f64> {
            self.subagent_stops.get(sid).cloned().unwrap_or_default()
        }
        /// Ages come from the fixture; the agent ids are synthesized positionally (`a0`, `a1`, …)
        /// so a test that cares about stops can name them.
        async fn subagent_transcripts(&self, cwd: &str, sid: &str) -> Vec<SubagentTranscript> {
            self.subagent_ages
                .get(&format!("{cwd}\u{0}{sid}"))
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .enumerate()
                .map(|(i, age_sec)| SubagentTranscript {
                    agent_id: format!("a{i}"),
                    age_sec,
                })
                .collect()
        }
        fn server_pid(&self) -> i64 {
            self.server_pid.unwrap_or(i64::from(std::process::id()))
        }
        async fn lsof_fd_outputs(&self, pids: &[i64]) -> String {
            let mut sorted = pids.to_vec();
            sorted.sort_unstable();
            self.lsof_pids.lock().unwrap().push(sorted);
            self.lsof.clone()
        }
        async fn background_task_ids(&self, cwd: &str, sid: &str) -> HashSet<String> {
            self.bg_task_ids
                .get(&format!("{cwd}\u{0}{sid}"))
                .cloned()
                .unwrap_or_default()
        }
        async fn last_hook_event(&self, sid: &str) -> Option<HookEventAge> {
            self.hook_events.get(sid).copied()
        }
        async fn session_usage(
            &self,
            cwd: &str,
            sid: &str,
        ) -> Option<crate::jsonl::SessionUsageData> {
            self.session_usages.get(&format!("{cwd}\u{0}{sid}")).cloned()
        }
        async fn active_model(&self, sid: &str) -> Option<ModelReading> {
            self.active_models.get(sid).cloned()
        }
        async fn remember_claude_session(&self, cockpit_terminal_id: &str, sid: &str) {
            self.remembered_sessions
                .lock()
                .unwrap()
                .push((cockpit_terminal_id.to_string(), sid.to_string()));
        }
        async fn reported_claude_session(&self, cockpit_terminal_id: &str, claude_pid: i64) -> Option<String> {
            self.reported_sessions
                .get(&(cockpit_terminal_id.to_string(), claude_pid))
                .cloned()
        }
        fn keep_status_scans(&self, sessions: &[(&str, &str)]) {
            self.kept_status_scans.lock().unwrap().push(
                sessions
                    .iter()
                    .map(|(cwd, sid)| (cwd.to_string(), sid.to_string()))
                    .collect(),
            );
        }
    }

    fn config() -> PollConfig {
        PollConfig {
            repos_roots: vec!["/repos/charlie".to_string()],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
            poll_sec: 2.0,
            run_marker: None,
            bg_agent_marker: None,
            limit_marker: None,
            menu_markers: None,
        }
    }

    /// A ps snapshot where pid=300 becomes the claude(sid) pane.
    fn ps_with_claude(pane_pid: i64) -> String {
        format!("  {pane_pid}    1 -zsh\n  300 {pane_pid} claude --session-id {SID}\n")
    }

    const RUN_CAPTURE: &str = "✻ Simmering… (esc to interrupt · ctrl+t)";

    #[tokio::test]
    async fn running_session_maps_to_wire_fields() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, changed) = poller.evaluate(&ports, &config()).await;
        assert!(changed);
        assert_eq!(snap.sessions.len(), 1);
        let s = &snap.sessions[0];
        assert_eq!(s.cockpit_terminal_id, "@1");
        assert_eq!(s.org, "charlie");
        assert_eq!(s.repo, "app");
        assert_eq!(s.state, "running");
        assert!(s.active);
        assert_eq!(s.sid.as_deref(), Some(SID));
        assert_eq!(s.running_subagents, Some(0));
        assert!(!s.limited);
    }

    fn reported(model: &str, at_ms: u64) -> ModelReading {
        ModelReading { model: model.to_string(), at_ms: Some(at_ms) }
    }

    fn transcript_usage(model: Option<&str>, model_at_ms: u64) -> crate::jsonl::SessionUsageData {
        crate::jsonl::SessionUsageData {
            turn_tokens: 10,
            session_tokens: 20,
            subagent_tokens: 40,
            turn_started_at_ms: 1000,
            session_started_at_ms: 500,
            before_compaction: None,
            model: model.map(str::to_string),
            model_at_ms: model.map(|_| model_at_ms),
            last_prompt_at_ms: Some(1000),
        }
    }

    /// A terminal whose process has ended reports `exited`, even though its last screen still shows a
    /// running claude: the screen outlives the process, so the process is what decides.
    #[tokio::test]
    async fn exited_terminal_wins_over_its_stale_screen() {
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        win.exited = true;
        let ports = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "exited");
    }

    /// The activity a dead terminal last showed cannot still be happening, so it is not reported:
    /// otherwise a frozen subagent tray would keep the quit confirmation armed with nothing to quit.
    #[tokio::test]
    async fn exited_terminal_reports_no_activity_from_its_frozen_screen() {
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        win.exited = true;
        let ports = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([(
                "%1".to_string(),
                "  ⏺ main\n  ◯ general-purpose  作業  1s".to_string(),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        let s = &snap.sessions[0];
        assert_eq!(s.state, "exited");
        assert_eq!(s.running_subagents, Some(0));
        assert!(!s.limited);
    }

    /// A session whose transcript has no assistant reply yet still reports the model Claude Code
    /// published through its statusLine (the new-terminal case).
    #[tokio::test]
    async fn statusline_model_reaches_the_wire_without_a_transcript() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            active_models: HashMap::from([(SID.to_string(), reported("claude-opus-5[1m]", 1_000))]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].model.as_deref(), Some("claude-opus-5[1m]"));
        assert!(snap.sessions[0].usage.is_none());
    }

    /// lsof looks only at the server's own process subtree, where every terminal's shells live.
    #[tokio::test]
    async fn lsof_is_asked_about_the_server_subtree_only() {
        let cwd = "/repos/charlie/app";
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: format!("   50     1 server\n  100    50 -zsh\n  300   100 claude --session-id {SID}\n  700     1 other\n"),
            server_pid: Some(50),
            ..Default::default()
        };
        StatusPoller::new().evaluate(&ports, &config()).await;
        assert_eq!(*ports.lsof_pids.lock().unwrap(), vec![vec![50, 100, 300]]);
    }

    #[tokio::test]
    async fn lsof_is_not_run_without_windows() {
        let ports = FakePorts {
            ps: "   50     1 server\n".to_string(),
            server_pid: Some(50),
            ..Default::default()
        };
        StatusPoller::new().evaluate(&ports, &config()).await;
        assert!(ports.lsof_pids.lock().unwrap().is_empty());
    }

    /// Transcript read progress is kept only for the Claude Sessions of the terminals still listed.
    #[tokio::test]
    async fn status_scans_are_kept_for_the_listed_claude_sessions_only() {
        let cwd = "/repos/charlie/app";
        let ports = FakePorts {
            windows: vec![
                window("@1", "work", vec![pane("%1", 100, 0, cwd)]),
                window("@2", "shell", vec![pane("%2", 200, 0, cwd)]),
            ],
            ps: format!("{}  200    1 -zsh\n", ps_with_claude(100)),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        poller.evaluate(&ports, &config()).await;
        assert_eq!(
            *ports.kept_status_scans.lock().unwrap(),
            vec![vec![(cwd.to_string(), SID.to_string())]]
        );
    }

    /// A report newer than the last reply outranks the transcript: the user switched model and the
    /// transcript still names what answered before the switch.
    #[tokio::test]
    async fn newer_statusline_report_outranks_the_transcript_model() {
        let cwd = "/repos/charlie/app";
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            session_usages: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                transcript_usage(Some("claude-sonnet-5"), 1_000),
            )]),
            active_models: HashMap::from([(SID.to_string(), reported("claude-opus-5", 2_000))]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].model.as_deref(), Some("claude-opus-5"));
    }

    /// A live subagent batch is reported with its done count and the quiet ones, a foreground agent
    /// counting as done once it reported stopping and wrote nothing after; the files are read back to the earlier of the
    /// user's last prompt and the live limit.
    #[tokio::test]
    async fn subagent_batch_progress_is_reported_for_a_live_claude() {
        use zashiki_core::subagent_progress::SubagentRecord;
        let cwd = "/repos/charlie/app";
        let now = 100 * 60_000;
        let rec = |label: &str, finished: bool, last_write_ms: u64| SubagentRecord {
            agent_id: label.to_string(),
            label: Some(label.to_string()),
            finished,
            started_ms: 2_000,
            last_write_ms,
        };
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            session_usages: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                transcript_usage(None, 0),
            )]),
            subagent_records: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                vec![
                    rec("done", true, now - 60_000),
                    rec("stopped", false, now - 3 * 60_000),
                    rec("continued", false, now),
                    rec("quiet", false, now - 5 * 60_000),
                    rec("busy", false, now),
                ],
            )]),
            subagent_stops: HashMap::from([(SID.to_string(), HashMap::from([("stopped".to_string(), 180.0), ("continued".to_string(), 120.0)]))]),
            now_ms: Some(now),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(
            snap.sessions[0].subagent_progress,
            Some(SubagentProgress {
                done: 2,
                total: 5,
                quiet: vec![QuietSubagent { label: Some("quiet".to_string()), quiet_since: now - 5 * 60_000 }],
            })
        );
        assert_eq!(*ports.subagent_record_since.lock().unwrap(), vec![1000]);
    }

    /// Without a statusLine reading (no bridge in place) the transcript model still shows.
    #[tokio::test]
    async fn transcript_model_is_the_fallback() {
        let cwd = "/repos/charlie/app";
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            session_usages: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                transcript_usage(Some("claude-sonnet-5"), 1_000),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].model.as_deref(), Some("claude-sonnet-5"));
        assert_eq!(snap.sessions[0].usage.as_ref().unwrap().session_tokens, 20);
        assert_eq!(snap.sessions[0].usage.as_ref().unwrap().subagent_tokens, 40);
    }

    /// A reply that landed after the last report wins: the bridge stopped reporting and the transcript
    /// is the source that kept up.
    #[tokio::test]
    async fn a_reply_newer_than_the_report_wins() {
        let cwd = "/repos/charlie/app";
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            session_usages: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                transcript_usage(Some("claude-sonnet-5"), 9_000),
            )]),
            active_models: HashMap::from([(SID.to_string(), reported("claude-opus-5", 1_000))]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].model.as_deref(), Some("claude-sonnet-5"));
    }

    /// A pane scrolled back into copy-mode has no decidable state on the first evaluation, yet its
    /// claude is running and reporting, so the model still shows (only the transcript-read material
    /// waits for a decidable state).
    #[tokio::test]
    async fn copy_mode_terminal_still_reports_the_model() {
        let mut scrolled = pane("%1", 100, 0, "/repos/charlie/app");
        scrolled.in_mode = true;
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![scrolled])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            active_models: HashMap::from([(SID.to_string(), reported("claude-opus-5", 1_000))]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "unknown");
        assert_eq!(snap.sessions[0].model.as_deref(), Some("claude-opus-5"));
    }

    /// A terminal with no claude running reports no model, even with a stale statusLine reading for
    /// its sid.
    #[tokio::test]
    async fn no_claude_terminal_reports_no_model() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), "$ ".to_string())]),
            active_models: HashMap::from([(SID.to_string(), reported("claude-opus-5", 1_000))]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].model, None);
    }

    /// A live fd1 output whose task id is a transcript backgroundTaskId is counted as a resident shell.
    #[tokio::test]
    async fn resident_background_shell_sets_shells_running() {
        let cwd = "/repos/charlie/app";
        let lsof = format!("p900\nf1\nn/private/tmp/x/{SID}/tasks/bgtask123.output\n");
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            lsof,
            bg_task_ids: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                HashSet::from(["bgtask123".to_string()]),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].shells_running, Some(1));
    }

    /// A live fd1 output whose task id is NOT a backgroundTaskId (a foreground Bash) is excluded; with
    /// nothing resident the field is omitted (None).
    #[tokio::test]
    async fn foreground_shell_fd_is_not_counted() {
        let cwd = "/repos/charlie/app";
        let lsof = format!("p900\nf1\nn/private/tmp/x/{SID}/tasks/fgtask999.output\n");
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            lsof,
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].shells_running, None);
    }

    /// A Monitor is a tool shell directly under the session's claude whose stdout is a socket; a Bash
    /// tool shell writing to its task output file is not one.
    #[tokio::test]
    async fn monitor_tool_shell_sets_monitors_running() {
        let tool_shell = "/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-abc.sh 2>/dev/null || true && eval 'x' < /dev/null";
        let ps = format!(
            "  100    1 -zsh\n  300 100 claude --session-id {SID}\n  \
             400 300 {tool_shell}\n  410 300 {tool_shell}\n"
        );
        let lsof = format!(
            "p400\nf1\nn->0x53a9e97bc9b28cea\np410\nf1\nn/private/tmp/x/{SID}/tasks/fgtask999.output\n"
        );
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps,
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            lsof,
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].monitors_running, Some(1));
    }

    #[tokio::test]
    async fn cockpit_terminal_without_monitor_omits_monitors_running() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            lsof: "p300\nf1\nn->0x1\n".to_string(),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].monitors_running, None);
    }

    /// Two concurrent vitest runs under the session's claude are counted; an idle session omits the
    /// field (None).
    #[tokio::test]
    async fn vitest_run_in_subtree_sets_vitest_running() {
        let ps = format!(
            "  100    1 -zsh\n  300 100 claude --session-id {SID}\n  \
             400 300 node /repo/packages/a/node_modules/.bin/vitest run\n  \
             410 300 node /repo/packages/b/node_modules/vitest/vitest.mjs run\n"
        );
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps,
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].vitest_running, Some(2));
    }

    #[tokio::test]
    async fn idle_session_omits_vitest_running() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].vitest_running, None);
    }

    /// A capture containing the limit banner puts limited=true on the wire. Orthogonal to the primary state (running).
    #[tokio::test]
    async fn limit_banner_sets_limited_flag_orthogonal_to_state() {
        let cap = format!("{RUN_CAPTURE}\n✗ Claude usage limit reached · /upgrade");
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        let s = &snap.sessions[0];
        assert_eq!(s.state, "running");
        assert!(s.limited);
    }

    /// A capture showing a Claude Code menu/overlay puts menu_open=true on the wire (default markers).
    #[tokio::test]
    async fn menu_overlay_sets_menu_open_flag() {
        let cap = "\n   Select login method\n   1. Claude account\n   2. Console\n".to_string();
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert!(snap.sessions[0].menu_open);
    }

    /// A capture whose latest turn ended on an API error puts api_error=true on the wire.
    #[tokio::test]
    async fn api_error_line_sets_api_error_flag() {
        let cap = "⏺ API Error: Request timed out.\n\n✻ Worked for 12s\n───\n❯ \n───\n".to_string();
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert!(snap.sessions[0].api_error);
    }

    /// api_error survives a copy-mode skip (the capture is history then) and is dropped once the terminal exits.
    #[tokio::test]
    async fn api_error_carries_over_pane_in_mode_and_clears_on_exit() {
        let cap = "⏺ API Error: Request timed out.\n───\n❯ \n───\n".to_string();
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        let ports1 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.clone())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        poller.evaluate(&ports1, &config()).await;

        win.panes[0].in_mode = true;
        let ports2 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::new(),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &config()).await;
        assert!(snap2.sessions[0].api_error);

        win.panes[0].in_mode = false;
        win.exited = true;
        let ports3 = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let (snap3, _) = poller.evaluate(&ports3, &config()).await;
        assert!(!snap3.sessions[0].api_error);
    }

    #[tokio::test]
    async fn idle_footer_agents_view_hint_counts_no_subagent() {
        let cap = "⏺ 待機します。\n───\n❯ \n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent".to_string();
        let win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        let ports = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "idle");
        assert_eq!(snap.sessions[0].running_subagents, Some(0));
    }

    /// The footer pills count background MCP tasks and agents; the counts carry over while the pane
    /// is in copy-mode and drop once the terminal has exited.
    #[tokio::test]
    async fn footer_pills_set_mcp_tasks_and_agents_and_carry_over_pane_in_mode() {
        let cap = "⏺ 待機します。\n───\n❯ \n───\n  ⏵⏵ auto mode on · 2 MCP tasks · 1 agent · ↓ to manage".to_string();
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        let ports1 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.clone())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap1, _) = poller.evaluate(&ports1, &config()).await;
        assert_eq!(snap1.sessions[0].mcp_tasks_running, Some(2));
        assert_eq!(snap1.sessions[0].running_subagents, Some(1));

        win.panes[0].in_mode = true;
        let ports2 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::new(),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &config()).await;
        assert_eq!(snap2.sessions[0].mcp_tasks_running, Some(2));

        win.panes[0].in_mode = false;
        win.exited = true;
        let ports3 = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let (snap3, _) = poller.evaluate(&ports3, &config()).await;
        assert_eq!(snap3.sessions[0].mcp_tasks_running, None);
    }

    /// A background shell that redirects its own output shows only in the footer pill; the larger of
    /// the pill and the task-output count is reported, carried over in copy-mode and dropped on exit.
    #[tokio::test]
    async fn footer_shell_pill_counts_shells_without_a_task_output() {
        let cwd = "/repos/charlie/app";
        let cap = "⏺ 待機します。\n───\n❯ \n───\n  ⏵⏵ auto mode on · 2 shells · ↓ to manage".to_string();
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, cwd)]);
        let ports1 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.clone())]),
            lsof: format!("p900\nf1\nn/private/tmp/x/{SID}/tasks/bgtask123.output\n"),
            bg_task_ids: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                HashSet::from(["bgtask123".to_string()]),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap1, _) = poller.evaluate(&ports1, &config()).await;
        assert_eq!(snap1.sessions[0].shells_running, Some(2));

        win.panes[0].in_mode = true;
        let ports2 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::new(),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &config()).await;
        assert_eq!(snap2.sessions[0].shells_running, Some(2));

        win.panes[0].in_mode = false;
        win.exited = true;
        let ports3 = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let (snap3, _) = poller.evaluate(&ports3, &config()).await;
        assert_eq!(snap3.sessions[0].shells_running, None);
    }

    /// A permission prompt takes the place of the input box and its footer; the shell counted from
    /// the pill is still running behind it.
    #[tokio::test]
    async fn footer_shell_count_holds_while_a_prompt_hides_the_footer() {
        let footer = |pills: &str| format!("⏺ 待機します。\n───\n❯ \n───\n  ⏵⏵ auto mode on{pills}");
        let prompt = "Do you want to proceed?\n❯ 1. Yes\n  2. No".to_string();
        let mut poller = StatusPoller::new();
        let mut shells = Vec::new();
        for capture in [footer(" · 1 shell · ↓ to manage"), prompt, footer("")] {
            let ports = FakePorts {
                windows: vec![window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")])],
                ps: ps_with_claude(100),
                captures: HashMap::from([("%1".to_string(), capture)]),
                ..Default::default()
            };
            shells.push(poller.evaluate(&ports, &config()).await.0.sessions[0].shells_running);
        }
        assert_eq!(shells, [Some(1), Some(1), None]);
    }

    /// A restarted terminal that opens on a prompt has none of the shells its old process showed.
    #[tokio::test]
    async fn footer_shell_count_is_not_held_across_a_restart() {
        let captures = [
            "⏺ 待機します。\n───\n❯ \n───\n  ⏵⏵ auto mode on · 1 shell · ↓ to manage",
            "Do you want to proceed?\n❯ 1. Yes\n  2. No",
        ];
        let mut poller = StatusPoller::new();
        let mut shells = Vec::new();
        for (pid, capture) in [100, 200].into_iter().zip(captures) {
            let ports = FakePorts {
                windows: vec![window("@1", "work", vec![pane("%1", pid, 0, "/repos/charlie/app")])],
                ps: ps_with_claude(pid),
                captures: HashMap::from([("%1".to_string(), capture.to_string())]),
                ..Default::default()
            };
            shells.push(poller.evaluate(&ports, &config()).await.0.sessions[0].shells_running);
        }
        assert_eq!(shells, [Some(1), None]);
    }

    /// Claude Code's last frame, left above the shell prompt after it quits, reports nothing running.
    #[tokio::test]
    async fn footer_pills_left_on_screen_after_claude_quits_count_nothing() {
        let cap = "───\n❯ \n───\n  ⏵⏵ auto mode on · 1 shell · 1 MCP task · 2 agents · ↓ to manage\n$ ".to_string();
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")])],
            captures: HashMap::from([("%1".to_string(), cap)]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].mcp_tasks_running, None);
        assert_eq!(snap.sessions[0].shells_running, None);
        assert_eq!(snap.sessions[0].running_subagents, Some(0));
    }

    /// A window with claude absent is starting while within the startup grace and settles to no_claude once the grace is exceeded.
    /// With poll_sec=8, grace_polls=1, so the first poll is starting → the second is no_claude.
    #[tokio::test]
    async fn absent_sid_starts_within_grace_then_settles_no_claude() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        let mut cfg = config();
        cfg.poll_sec = zashiki_core::session_state::STARTUP_GRACE_SEC; // grace_polls = 1
        let mut poller = StatusPoller::new();
        let (snap1, _) = poller.evaluate(&ports, &cfg).await;
        assert_eq!(snap1.sessions[0].state, "starting");
        assert_eq!(snap1.sessions[0].sid, None);
        let (snap2, _) = poller.evaluate(&ports, &cfg).await;
        assert_eq!(snap2.sessions[0].state, "no_claude");
    }

    /// Transition right after restore/kill: the first time a window that just had claude alive (running) loses its
    /// sid, the grace applies and it becomes starting rather than no_claude (a restore rebuilding windows does not
    /// flip them all to no_claude at once). With poll_sec=8, grace_polls=1.
    #[tokio::test]
    async fn alive_window_losing_claude_shows_starting_on_first_poll() {
        let mut cfg = config();
        cfg.poll_sec = 8.0;
        let mut poller = StatusPoller::new();

        // First poll: claude present, so running.
        let ports1 = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let (snap1, _) = poller.evaluate(&ports1, &cfg).await;
        assert_eq!(snap1.sessions[0].state, "running");

        // Second poll: same window but claude disappeared (restore rebuild / kill transition) → the first no_claude is starting.
        let ports2 = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &cfg).await;
        assert_eq!(snap2.sessions[0].state, "starting");
    }

    /// If restore rebuilds a window that had "already settled as no_claude (streak beyond the grace)" under the same
    /// cockpit_terminal_id but a different pid, the carried-over streak is discarded and the grace is reapplied (it returns to starting).
    /// With poll_sec=8, grace_polls=1.
    #[tokio::test]
    async fn rebuilt_window_resets_grace_even_if_prev_settled_no_claude() {
        let mut cfg = config();
        cfg.poll_sec = zashiki_core::session_state::STARTUP_GRACE_SEC;
        let mut poller = StatusPoller::new();

        // Poll the pid=100 window a few times until it settles to no_claude (1: starting → 2: no_claude settled).
        let dead = |pid: i64| FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", pid, 0, "/repos/charlie/app")],
            )],
            ps: format!("  {pid}    1 -zsh\n"),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        assert_eq!(
            poller.evaluate(&dead(100), &cfg).await.0.sessions[0].state,
            "starting"
        );
        assert_eq!(
            poller.evaluate(&dead(100), &cfg).await.0.sessions[0].state,
            "no_claude"
        );

        // Same cockpit_terminal_id, different pid (= rebuild) with claude not appearing → discard the stale streak and return to starting.
        assert_eq!(
            poller.evaluate(&dead(200), &cfg).await.0.sessions[0].state,
            "starting"
        );
    }

    /// A live claude no longer reachable from the recorded pane pid (a stale pane pid) is recovered via
    /// the last-seen sid because that sid is still in the ps table. Poll 1 traces claude and caches the
    /// sid; polls 2 & 3 keep claude in ps but re-parented off the pane subtree (unreachable by BFS), so
    /// the session reads idle — with the recovered sid surfaced — instead of settling to no_claude.
    #[tokio::test]
    async fn live_claude_untraceable_from_pane_pid_is_recovered_via_ps() {
        let cwd = "/repos/charlie/app";
        let mut cfg = config();
        cfg.poll_sec = 8.0;
        let mut poller = StatusPoller::new();

        let traced = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        assert_eq!(poller.evaluate(&traced, &cfg).await.0.sessions[0].state, "running");

        let untraceable = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: format!("  100    1 -zsh\n  300  999 claude --session-id {SID}\n"),
            captures: HashMap::from([(
                "%1".to_string(),
                "⏺ done.\n╭─╮\n│ ❯ │\n╰─╯\n  ? for shortcuts".to_string(),
            )]),
            ..Default::default()
        };
        let s2 = poller.evaluate(&untraceable, &cfg).await.0.sessions.remove(0);
        assert_eq!(s2.state, "idle");
        assert_eq!(s2.sid.as_deref(), Some(SID));
        assert_eq!(
            poller.evaluate(&untraceable, &cfg).await.0.sessions[0].state,
            "idle"
        );
    }

    /// A genuinely exited claude (its sid absent from ps) is not recovered, so it still settles to
    /// no_claude past the grace — the deliberate surfacing of a dead/failed session is preserved.
    #[tokio::test]
    async fn exited_claude_absent_from_ps_settles_no_claude() {
        let cwd = "/repos/charlie/app";
        let mut cfg = config();
        cfg.poll_sec = zashiki_core::session_state::STARTUP_GRACE_SEC;
        let mut poller = StatusPoller::new();

        let traced = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        assert_eq!(poller.evaluate(&traced, &cfg).await.0.sessions[0].state, "running");

        let exited = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        assert_eq!(
            poller.evaluate(&exited, &cfg).await.0.sessions[0].state,
            "starting"
        );
        assert_eq!(
            poller.evaluate(&exited, &cfg).await.0.sessions[0].state,
            "no_claude"
        );
    }

    /// A window rebuild (new pane pid) retires the remembered sid, so a lingering old claude still in ps
    /// is not recovered onto the rebuilt terminal — it reads starting (grace), not the prior session.
    #[tokio::test]
    async fn rebuilt_window_does_not_recover_prior_sid() {
        let cwd = "/repos/charlie/app";
        let mut cfg = config();
        cfg.poll_sec = 8.0;
        let mut poller = StatusPoller::new();

        let traced = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        assert_eq!(poller.evaluate(&traced, &cfg).await.0.sessions[0].state, "running");

        let rebuilt = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 200, 0, cwd)])],
            ps: format!("  200    1 -zsh\n  300  999 claude --session-id {SID}\n"),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        assert_eq!(
            poller.evaluate(&rebuilt, &cfg).await.0.sessions[0].state,
            "starting"
        );
    }

    #[tokio::test]
    async fn bg_agent_counts_running_subagents() {
        let cap = "  ⏺ main\n  ◯ general-purpose  作業  1s\n  ◯ Explore  調査  2s";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            subagent_ages: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                vec![1.0, 5.0, 100.0],
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running_bg_agent");
        // Within the 30s freshness threshold there are 2 (1.0/5.0); 100.0 is past freshness.
        assert_eq!(snap.sessions[0].running_subagents, Some(2));
    }

    #[tokio::test]
    async fn running_main_with_bg_agent_still_counts_running_subagents() {
        // A live spinner in the bottom window makes detect_state resolve to `running` (isRunning
        // wins over hasBgAgent), yet the background-agent tray is present. The subagent count must
        // survive so the chip does not vanish while the main session is also busy.
        let cap = "✻ Simmering… (esc to interrupt · ctrl+t)\n  ⏺ main\n  ◯ general-purpose  作業  1s\n  ◯ Explore  調査  2s";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            subagent_ages: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                vec![1.0, 5.0],
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running");
        assert_eq!(snap.sessions[0].running_subagents, Some(2));
    }

    #[tokio::test]
    async fn bg_agent_tray_without_a_sid_still_reports_at_least_one_subagent() {
        // detect_state returns RunningBgAgent before the has_claude gate, so a scraped tray with no
        // resolvable sid must still report >=1 subagent; otherwise the count-driven chip would vanish
        // on a genuine bg-agent row (state glyph is a spinner but no subagent chip).
        let cap = "  ⏺ main\n  ◯ general-purpose  作業  1s";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running_bg_agent");
        assert_eq!(snap.sessions[0].sid, None);
        assert_eq!(snap.sessions[0].running_subagents, Some(1));
    }

    /// The tray a finished batch leaves drawn keeps the count at 1 while no agent has reported
    /// stopping — the floor this release is built on.
    #[tokio::test]
    async fn a_tray_left_drawn_keeps_counting_one_until_its_agents_report_stopping() {
        let ports = stale_tray_ports(&[]);
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].running_subagents, Some(1));
    }

    /// Both agents accounted for: the tray is a leftover render and the count reaches 0.
    #[tokio::test]
    async fn a_stop_for_every_transcript_clears_a_tray_left_drawn() {
        let ports = stale_tray_ports(&["a0", "a1"]);
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].running_subagents, Some(0));
    }

    /// The case the count exists for: one agent finished while the other is mid-tool-call and has
    /// not written for minutes. One stop must not take the tray down.
    #[tokio::test]
    async fn one_stop_leaves_a_tray_two_agents_drew_counted() {
        let ports = stale_tray_ports(&["a0"]);
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].running_subagents, Some(1));
    }

    /// Clearing the tray is what produces the `subagent_end` edge the activity feed delivers.
    #[tokio::test]
    async fn clearing_a_tray_left_drawn_emits_the_subagent_end_edge() {
        let mut poller = StatusPoller::new();
        let (before, _) = poller.evaluate(&stale_tray_ports(&[]), &config()).await;
        let (after, _) = poller.evaluate(&stale_tray_ports(&["a0", "a1"]), &config()).await;
        assert_eq!(
            kinds(&detect_activity_transitions(&before, &after, &HashSet::new())),
            vec![NotifyKind::SubagentEnd]
        );
    }

    /// An agent tray on screen over two subagent transcripts that both fell silent ten minutes ago,
    /// with `stopped` naming which of their agents reported stopping.
    fn stale_tray_ports(stopped: &[&str]) -> FakePorts {
        let cap = "  ⏺ main\n  ◯ code-review  Searching for a tool schema  10m 8s";
        FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            subagent_ages: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                vec![600.0, 620.0],
            )]),
            subagent_stops: HashMap::from([(
                SID.to_string(),
                stopped.iter().map(|id| ((*id).to_string(), 600.0)).collect(),
            )]),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn skill_agent_tray_counts_running_subagents_from_capture() {
        let cap = "▶▶ auto mode on (shift+tab to cycle) · ← for agents\n\n○ deep-research  Deep research harness — synthesize a cited report.  22/28 agents done · 2m 31s · ↓ 885.0k tokens";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            // A stale FS scan must be ignored in favor of the tray line's own count.
            subagent_ages: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                vec![1.0],
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running_bg_agent");
        assert_eq!(snap.sessions[0].running_subagents, Some(6));
    }

    #[tokio::test]
    async fn fleet_view_working_counts_sessions_from_capture() {
        let cap = "Claude Code v2.1.191\nOpus 4.8 · ~/workspace/charlie/app\n0 awaiting input · 2 working · 1 completed\n\n› describe a task for a new session";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            // A dashboard terminal has no recorded subagents, so the header count fills in.
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running_bg_agent");
        assert_eq!(snap.sessions[0].running_subagents, Some(2));
    }

    /// A live bg-agent panel keeps its recorded subagent count even when a header-shaped line is
    /// also visible near the top of the same capture (the recorded count outranks the header).
    #[tokio::test]
    async fn bg_agent_panel_count_outranks_fleet_view_header() {
        let cap = "  1 awaiting input · 9 working · 0 completed\n  ⏺ main\n  ◯ general-purpose  作業  1s";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            subagent_ages: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                vec![1.0, 2.0],
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running_bg_agent");
        assert_eq!(snap.sessions[0].running_subagents, Some(2));
    }

    #[tokio::test]
    async fn fleet_view_awaiting_input_maps_to_waiting_input() {
        let cap = "Claude Code v2.1.191\nOpus 4.8 · ~/workspace/charlie/app\n1 awaiting input · 1 working · 0 completed\n\n› describe a task for a new session";
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "waiting_input");
    }

    #[tokio::test]
    async fn idle_falls_back_to_running_on_fresh_user_event() {
        let user_tail = r#"{"type":"user","message":{"content":"作業して"}}"#;
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), "空の待機画面".to_string())]),
            slices: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                Slices {
                    head: user_tail.to_string(),
                    tail: user_tail.to_string(),
                    mtime_age_sec: 1.0,
                },
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running");
    }

    /// A waiting terminal reports the approval its `PermissionRequest` asked for, or else the question
    /// left unanswered in its transcript; a running one reports neither.
    #[tokio::test]
    async fn a_waiting_terminal_reports_what_it_waits_on() {
        use crate::hook_event_store::PendingApproval;
        use crate::protocol::PendingPrompt;
        let cwd = "/repos/charlie/app";
        let tail = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q1","name":"AskUserQuestion","input":{"questions":[{"question":"Table or cards?"}]}}]}}"#;
        let ports_with = |capture: &str, approval: bool| FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), capture.to_string())]),
            slices: HashMap::from([(
                format!("{cwd}\u{0}{SID}"),
                Slices { head: tail.to_string(), tail: tail.to_string(), mtime_age_sec: 1.0 },
            )]),
            approvals: if approval {
                HashMap::from([(
                    SID.to_string(),
                    PendingApproval {
                        tool: "Edit".into(),
                        input: serde_json::json!({"file_path": "/repos/charlie/app/src/migrate.ts"}),
                        at_ms: 0,
                        shown: false,
                    },
                )])
            } else {
                HashMap::new()
            },
            ..Default::default()
        };
        let waiting = "Do you want to make this edit?\n❯ 1. Yes\n  2. No";
        let (snap, _) = StatusPoller::new().evaluate(&ports_with(waiting, true), &config()).await;
        assert_eq!(snap.sessions[0].state, "waiting_input");
        assert_eq!(
            snap.sessions[0].pending_prompt,
            Some(PendingPrompt::Approval { tool: "Edit".into(), target: Some("src/migrate.ts".into()) })
        );
        let (snap, _) = StatusPoller::new().evaluate(&ports_with(waiting, false), &config()).await;
        assert_eq!(snap.sessions[0].pending_prompt, Some(PendingPrompt::Question { text: "Table or cards?".into() }));
        let (snap, _) = StatusPoller::new().evaluate(&ports_with(RUN_CAPTURE, true), &config()).await;
        assert_eq!(snap.sessions[0].pending_prompt, None);
    }

    #[tokio::test]
    async fn idle_stays_idle_when_event_is_stale() {
        let user_tail = r#"{"type":"user","message":{"content":"作業して"}}"#;
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), "空の待機画面".to_string())]),
            slices: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                Slices {
                    head: user_tail.to_string(),
                    tail: user_tail.to_string(),
                    mtime_age_sec: 999.0,
                },
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "idle");
    }

    const WATCHING_CAPTURE: &str =
        "  1 tasks (0 done, 1 open)\n  □ Stand by until the other session finishes\n╭───╮\n│ ❯ │\n╰───╯";

    /// The jsonl fallback's Idle verdict (stale/absent user event) must not erase the on-screen
    /// open-task footer.
    #[tokio::test]
    async fn watching_survives_stale_jsonl_fallback() {
        let user_tail = r#"{"type":"user","message":{"content":"作業して"}}"#;
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), WATCHING_CAPTURE.to_string())]),
            slices: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                Slices {
                    head: user_tail.to_string(),
                    tail: user_tail.to_string(),
                    mtime_age_sec: 999.0,
                },
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "watching");
    }

    /// A fresh user event (the pre-render race right after a prompt) still rescues a watching
    /// scrape to running, the same as an idle one.
    #[tokio::test]
    async fn watching_falls_back_to_running_on_fresh_user_event() {
        let user_tail = r#"{"type":"user","message":{"content":"作業して"}}"#;
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), WATCHING_CAPTURE.to_string())]),
            slices: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                Slices {
                    head: user_tail.to_string(),
                    tail: user_tail.to_string(),
                    mtime_age_sec: 1.0,
                },
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "running");
    }

    fn hook_event(age_sec: f64, event: zashiki_core::session_state::HookEvent) -> HookEventAge {
        HookEventAge { event, age_sec }
    }

    /// A fresh `waiting` hook event promotes an idle scrape to the bell (catching a wizard the scrape missed).
    #[tokio::test]
    async fn fresh_waiting_hook_promotes_idle_scrape_to_waiting() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), "空の待機画面".to_string())]),
            hook_events: HashMap::from([(
                SID.to_string(),
                hook_event(1.0, zashiki_core::session_state::HookEvent::Waiting),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "waiting_input");
    }

    /// A fresh `done` hook event clears a phantom scrape bell (a real-looking numbered answer sitting at
    /// the bottom) to idle.
    #[tokio::test]
    async fn fresh_done_hook_clears_phantom_scrape_bell() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), "❯ 1. Yes\n  2. No".to_string())]),
            hook_events: HashMap::from([(
                SID.to_string(),
                hook_event(1.0, zashiki_core::session_state::HookEvent::Done),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "idle");
    }

    /// A fresh `done` clearing a phantom bell lands on watching, not idle, when the open-task
    /// footer is also on screen (the wizard priority hides the footer from detect_state).
    #[tokio::test]
    async fn fresh_done_hook_with_open_tasks_reads_watching() {
        let cap = "  1 tasks (0 done, 1 open)\n❯ 1. Yes\n  2. No".to_string();
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), cap)]),
            hook_events: HashMap::from([(
                SID.to_string(),
                hook_event(1.0, zashiki_core::session_state::HookEvent::Done),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "watching");
    }

    /// A stale hook event is ignored; the scrape decides (the bell stays for a real bottom wizard).
    #[tokio::test]
    async fn stale_hook_event_lets_scrape_decide() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), "❯ 1. Yes\n  2. No".to_string())]),
            hook_events: HashMap::from([(
                SID.to_string(),
                hook_event(999.0, zashiki_core::session_state::HookEvent::Done),
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].state, "waiting_input");
    }

    fn titled_ports(head: &str) -> FakePorts {
        FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            slices: HashMap::from([(
                format!("/repos/charlie/app\u{0}{SID}"),
                Slices {
                    head: head.to_string(),
                    tail: String::new(),
                    mtime_age_sec: 1.0,
                },
            )]),
            ..Default::default()
        }
    }

    const RESUMED_SID: &str = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f";

    fn resumed_ports(pane_pid: i64, ps: String) -> FakePorts {
        let mut ports = titled_ports(r#"{"type":"ai-title","aiTitle":"起動時の会話"}"#);
        ports.windows[0].panes[0].pid = pane_pid;
        ports.ps = ps;
        ports.slices.insert(
            format!("/repos/charlie/app\u{0}{RESUMED_SID}"),
            Slices {
                head: r#"{"type":"ai-title","aiTitle":"再開した会話"}"#.to_string(),
                tail: String::new(),
                mtime_age_sec: 1.0,
            },
        );
        ports
    }

    /// `ps_with_claude` runs the pane's claude as pid 300.
    const PANE_CLAUDE: i64 = 300;

    fn reporting(mut ports: FakePorts, claude_pid: i64) -> FakePorts {
        ports
            .reported_sessions
            .insert(("@1".to_string(), claude_pid), RESUMED_SID.to_string());
        ports
    }

    fn starting_ports(ps: &str, capture: &str) -> FakePorts {
        FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")])],
            ps: ps.to_string(),
            captures: HashMap::from([("%1".to_string(), capture.to_string())]),
            ..Default::default()
        }
    }

    async fn step_of(poller: &mut StatusPoller, ports: &FakePorts) -> Option<StartupStep> {
        poller.evaluate(ports, &config()).await.0.sessions[0].startup_step
    }

    #[tokio::test]
    async fn a_new_terminal_walks_the_startup_steps_and_never_returns_to_them() {
        let mut poller = StatusPoller::new();
        let shell_only = starting_ports("  100    1 -zsh\n", "");
        assert_eq!(step_of(&mut poller, &shell_only).await, Some(StartupStep::Shell));

        let unreported = starting_ports(&ps_with_claude(100), "");
        assert_eq!(step_of(&mut poller, &unreported).await, Some(StartupStep::Claude));

        let connecting = reporting(starting_ports(&ps_with_claude(100), RUN_CAPTURE), PANE_CLAUDE);
        assert_eq!(step_of(&mut poller, &connecting).await, Some(StartupStep::Connect));

        let ready = reporting(starting_ports(&ps_with_claude(100), ""), PANE_CLAUDE);
        assert_eq!(step_of(&mut poller, &ready).await, None);

        assert_eq!(step_of(&mut poller, &connecting).await, None, "a busy terminal is not starting");
        assert_eq!(step_of(&mut poller, &shell_only).await, None, "nor is one whose claude exited");
    }

    #[tokio::test]
    async fn a_replaced_process_starts_over() {
        let mut poller = StatusPoller::new();
        let ready = reporting(starting_ports(&ps_with_claude(100), ""), PANE_CLAUDE);
        assert_eq!(step_of(&mut poller, &ready).await, None);

        let mut relaunched = starting_ports("  200    1 -zsh\n", "");
        relaunched.windows[0].panes[0].pid = 200;
        assert_eq!(step_of(&mut poller, &relaunched).await, Some(StartupStep::Shell));
    }

    #[tokio::test]
    async fn a_claude_that_never_reports_its_session_is_not_waited_on_forever() {
        let mut poller = StatusPoller::new();
        let unreported = starting_ports(&ps_with_claude(100), "");
        assert_eq!(step_of(&mut poller, &unreported).await, Some(StartupStep::Claude));

        poller.age_claude_seen_for_test(SESSION_REPORT_WAIT);
        assert_eq!(step_of(&mut poller, &unreported).await, None);
    }

    #[tokio::test]
    async fn a_start_that_fails_ends_the_steps() {
        let mut cfg = config();
        cfg.poll_sec = zashiki_core::session_state::STARTUP_GRACE_SEC;
        let mut poller = StatusPoller::new();
        let shell_only = starting_ports("  100    1 -zsh\n", "");
        let (first, _) = poller.evaluate(&shell_only, &cfg).await;
        assert_eq!(first.sessions[0].startup_step, Some(StartupStep::Shell));
        let (settled, _) = poller.evaluate(&shell_only, &cfg).await;
        assert_eq!(settled.sessions[0].state, "no_claude");
        assert_eq!(settled.sessions[0].startup_step, None);
    }

    #[tokio::test]
    async fn the_session_the_pane_claude_reports_replaces_its_launch_sid() {
        let mut poller = StatusPoller::new();
        let (before, _) = poller
            .evaluate(&resumed_ports(100, ps_with_claude(100)), &config())
            .await;
        assert_eq!(before.sessions[0].sid.as_deref(), Some(SID));

        let ports = reporting(resumed_ports(100, ps_with_claude(100)), PANE_CLAUDE);
        let (after, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(after.sessions[0].sid.as_deref(), Some(RESUMED_SID));
        assert_eq!(after.sessions[0].title.as_deref(), Some("再開した会話"));
        assert_eq!(
            ports.remembered_sessions.lock().unwrap().last(),
            Some(&("@1".to_string(), RESUMED_SID.to_string())),
            "the session a relaunch resumes follows it too"
        );
    }

    #[tokio::test]
    async fn a_session_reported_by_another_claude_is_not_the_pane_s() {
        let ps = format!("{}  310  300 claude -p summarize\n", ps_with_claude(100));
        let ports = reporting(resumed_ports(100, ps), 310);
        let (snap, _) = StatusPoller::new().evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].sid.as_deref(), Some(SID));
    }

    #[tokio::test]
    async fn a_pane_that_no_longer_reaches_its_claude_still_follows_what_that_claude_reported() {
        let mut poller = StatusPoller::new();
        poller
            .evaluate(&resumed_ports(100, ps_with_claude(100)), &config())
            .await;

        let stale = format!("  100    1 -zsh\n  300  999 claude --session-id {SID}\n");
        let ports = reporting(resumed_ports(100, stale), PANE_CLAUDE);
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].sid.as_deref(), Some(RESUMED_SID));
    }

    #[tokio::test]
    async fn a_relaunched_claude_does_not_inherit_its_predecessor_s_report() {
        let relaunched = "  200    1 -zsh\n  301  200 claude --resume 0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f\n".to_string();
        let ports = reporting(resumed_ports(200, relaunched), PANE_CLAUDE);
        let (snap, _) = StatusPoller::new().evaluate(&ports, &config()).await;
        assert_eq!(snap.sessions[0].sid.as_deref(), Some(SID));
    }

    #[tokio::test]
    async fn first_prompt_titles_the_session_until_the_ai_title_replaces_it() {
        let prompt = r#"{"type":"user","message":{"content":"最初の依頼だよ"}}"#;
        let key = format!("/repos/charlie/app\u{0}{SID}");
        let mut poller = StatusPoller::new();

        let (snap1, _) = poller.evaluate(&titled_ports(prompt), &config()).await;
        assert_eq!(snap1.sessions[0].title.as_deref(), Some("最初の依頼だよ"));
        assert!(!poller.title_cache.contains_key(&key));

        let with_ai = format!("{prompt}\n{}", r#"{"type":"ai-title","aiTitle":"要約タイトル"}"#);
        let (snap2, _) = poller.evaluate(&titled_ports(&with_ai), &config()).await;
        assert_eq!(snap2.sessions[0].title.as_deref(), Some("要約タイトル"));
        assert!(poller.title_cache.contains_key(&key));
    }

    #[tokio::test]
    async fn pane_in_mode_carries_over_previous_state() {
        // First poll: settle to running via the normal decision and record it in prev_states.
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        let ports1 = FakePorts {
            windows: vec![win.clone()],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap1, _) = poller.evaluate(&ports1, &config()).await;
        assert_eq!(snap1.sessions[0].state, "running");

        // Second poll: even in_mode (capture is an empty string that looks idle), keep the previous running.
        win.panes[0].in_mode = true;
        let ports2 = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::new(),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &config()).await;
        assert_eq!(snap2.sessions[0].state, "running");
    }

    #[tokio::test]
    async fn unchanged_evaluation_reports_not_changed() {
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (_, changed1) = poller.evaluate(&ports, &config()).await;
        let (_, changed2) = poller.evaluate(&ports, &config()).await;
        assert!(changed1);
        assert!(!changed2);
    }

    #[tokio::test]
    async fn orgs_include_repos_roots_and_dedup_session_orgs() {
        let mut cfg = config();
        cfg.repos_roots = vec!["/repos/charlie".to_string(), "/repos/whiskey".to_string()];
        let ports = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &cfg).await;
        // repos.conf order (charlie, whiskey). The session's charlie is not added again.
        assert_eq!(snap.orgs, vec!["charlie".to_string(), "whiskey".to_string()]);
    }

    #[tokio::test]
    async fn window_without_panes_is_skipped() {
        let ports = FakePorts {
            windows: vec![window("@1", "work", vec![])],
            ps: String::new(),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        assert!(snap.sessions.is_empty());
    }

    #[tokio::test]
    async fn sessions_preserve_window_input_order() {
        let ports = FakePorts {
            windows: vec![
                window("@1", "one", vec![pane("%1", 100, 0, "/repos/charlie/a")]),
                window("@2", "two", vec![pane("%2", 200, 0, "/repos/charlie/b")]),
            ],
            ps: "  100    1 -zsh\n  200    1 -zsh\n".to_string(),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap, _) = poller.evaluate(&ports, &config()).await;
        let ids: Vec<&str> = snap.sessions.iter().map(|s| s.cockpit_terminal_id.as_str()).collect();
        assert_eq!(ids, vec!["@1", "@2"]);
    }

    #[tokio::test]
    async fn prev_states_are_pruned_when_window_disappears() {
        let ports1 = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        poller.evaluate(&ports1, &config()).await;
        assert!(poller.prev_states.contains_key("@1"));

        // On the next evaluation after @1 disappears, the previous state is forgotten too (prevents unbounded map growth).
        let ports2 = FakePorts {
            windows: vec![],
            ps: String::new(),
            ..Default::default()
        };
        poller.evaluate(&ports2, &config()).await;
        assert!(poller.prev_states.is_empty());
    }

    #[tokio::test]
    async fn cached_title_survives_without_rereading_slices() {
        let head = r#"{"type":"ai-title","aiTitle":"最初の依頼"}"#;
        let key = format!("/repos/charlie/app\u{0}{SID}");
        let ports1 = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            slices: HashMap::from([(
                key.clone(),
                Slices {
                    head: head.to_string(),
                    tail: String::new(),
                    mtime_age_sec: 1.0,
                },
            )]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (snap1, _) = poller.evaluate(&ports1, &config()).await;
        assert_eq!(snap1.sessions[0].title.as_deref(), Some("最初の依頼"));

        // The second poll provides no slices at all (read_slices returns None even if called), but because it is
        // running and the cache hits, title keeps its previous value.
        let ports2 = FakePorts {
            windows: vec![window(
                "@1",
                "work",
                vec![pane("%1", 100, 0, "/repos/charlie/app")],
            )],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let (snap2, _) = poller.evaluate(&ports2, &config()).await;
        assert_eq!(snap2.sessions[0].title.as_deref(), Some("最初の依頼"));
    }

    fn snap(sessions: Vec<CockpitTerminalInfo>) -> StateSnapshot {
        StateSnapshot {
            sessions,
            orgs: vec![],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
        }
    }

    fn sess(id: &str, subagents: Option<u32>, shells: Option<u32>) -> CockpitTerminalInfo {
        CockpitTerminalInfo {
            cockpit_terminal_id: id.to_string(),
            name: "repo".to_string(),
            org: "org".to_string(),
            repo: "repo".to_string(),
            cwd: None,
            state: "running".to_string(),
            title: Some("題名".to_string()),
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

    fn kinds(events: &[NotifyEvent]) -> Vec<NotifyKind> {
        events.iter().map(|e| e.kind).collect()
    }

    #[test]
    fn transitions_fire_subagent_and_shell_edges_on_the_zero_boundary() {
        let prev = snap(vec![sess("@1", Some(0), Some(1))]);
        let cur = snap(vec![sess("@1", Some(2), Some(0))]);
        let events = detect_activity_transitions(&prev, &cur, &HashSet::new());
        assert_eq!(kinds(&events), vec![NotifyKind::SubagentStart, NotifyKind::ShellEnd]);
        assert_eq!(events[0].name, "repo");
        assert_eq!(events[0].session_title, "題名");
    }

    /// The same rule on the start edge: a descendant that outlived the terminal opening a shell is not
    /// that terminal picking work back up, so it reports nothing either.
    #[test]
    fn an_ended_terminal_fires_no_activity_start() {
        let prev = snap(vec![sess("@1", Some(0), Some(0))]);
        let mut ended = sess("@1", Some(0), Some(2));
        ended.state = "exited".to_string();
        let events = detect_activity_transitions(&prev, &snap(vec![ended]), &HashSet::new());
        assert!(events.is_empty(), "got {:?}", kinds(&events));
    }

    /// A terminal whose process was just replaced — a restart, or the pass that re-launches every
    /// terminal on an account switch — reports no end either. It never passes through `exited`, but
    /// its work was cut off just the same.
    #[test]
    fn a_replaced_terminal_fires_no_activity_end() {
        let prev = snap(vec![sess("@1", Some(2), Some(1))]);
        let cur = snap(vec![sess("@1", Some(0), Some(0))]);
        let replaced = HashSet::from(["@1".to_string()]);
        let events = detect_activity_transitions(&prev, &cur, &replaced);
        assert!(events.is_empty(), "got {:?}", kinds(&events));
    }

    /// The teardown half of a restart counts as a replacement too: the pid has not visibly changed
    /// yet, but the process is on its way out, so the activity going quiet is not it finishing.
    #[tokio::test]
    async fn a_terminal_mid_replacement_is_counted_as_replaced() {
        let mut win = window("@1", "work", vec![pane("%1", 100, 0, "/repos/charlie/app")]);
        win.replacing = true;
        let ports = FakePorts {
            windows: vec![win],
            ps: ps_with_claude(100),
            captures: HashMap::from([("%1".to_string(), RUN_CAPTURE.to_string())]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        poller.evaluate(&ports, &config()).await;
        assert!(poller.replaced_this_round().contains("@1"));
    }

    /// A terminal that ends does not report its background work as finished: it was cut off with the
    /// process, and a completion notification would be acted on as if the work were done.
    #[test]
    fn an_ended_terminal_fires_no_activity_end() {
        let prev = snap(vec![sess("@1", Some(1), Some(1))]);
        let mut ended = sess("@1", Some(0), Some(0));
        ended.state = "exited".to_string();
        let events = detect_activity_transitions(&prev, &snap(vec![ended]), &HashSet::new());
        assert!(events.is_empty(), "got {:?}", kinds(&events));
    }

    /// Quitting claude back to the login shell cuts its background work off just the same, so that
    /// terminal reports no end either — the shell being up does not make the work finished.
    #[test]
    fn a_terminal_that_lost_claude_fires_no_activity_end() {
        let prev = snap(vec![sess("@1", Some(2), Some(1))]);
        let mut lost = sess("@1", Some(0), Some(0));
        lost.state = "no_claude".to_string();
        let events = detect_activity_transitions(&prev, &snap(vec![lost]), &HashSet::new());
        assert!(events.is_empty(), "got {:?}", kinds(&events));
    }

    /// Driven through the poller rather than by hand, because the state the guard sees is not the one
    /// the terminal is in: the poll that first finds claude gone is still inside the startup grace, so
    /// it publishes `starting` - and that is the very poll the counts cross zero on.
    #[tokio::test]
    async fn losing_claude_reports_no_activity_end_on_the_poll_that_sees_it() {
        let cwd = "/repos/charlie/app";
        let running = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: ps_with_claude(100),
            captures: HashMap::from([(
                "%1".to_string(),
                "  ⏺ main\n  ◯ general-purpose  作業  1s".to_string(),
            )]),
            subagent_ages: HashMap::from([(format!("{cwd}\u{0}{SID}"), vec![1.0])]),
            ..Default::default()
        };
        let mut poller = StatusPoller::new();
        let (before, _) = poller.evaluate(&running, &config()).await;
        assert!(
            before.sessions[0].running_subagents.unwrap_or(0) > 0,
            "the terminal should start out with background work"
        );

        let quit = FakePorts {
            windows: vec![window("@1", "work", vec![pane("%1", 100, 0, cwd)])],
            ps: "  100    1 -zsh\n".to_string(),
            captures: HashMap::from([("%1".to_string(), "just a shell".to_string())]),
            ..Default::default()
        };
        let (after, _) = poller.evaluate(&quit, &config()).await;
        assert_eq!(after.sessions[0].state, "starting");
        assert_eq!(after.sessions[0].running_subagents.unwrap_or(0), 0);

        let events = detect_activity_transitions(&before, &after, poller.replaced_this_round());
        assert!(events.is_empty(), "got {:?}", kinds(&events));
    }

    #[test]
    fn transitions_ignore_changes_that_do_not_cross_zero() {
        let prev = snap(vec![sess("@1", Some(1), Some(0))]);
        let cur = snap(vec![sess("@1", Some(3), Some(0))]);
        assert!(detect_activity_transitions(&prev, &cur, &HashSet::new()).is_empty());
    }

    #[test]
    fn transitions_ignore_a_newly_appearing_terminal() {
        let prev = snap(vec![]);
        let cur = snap(vec![sess("@1", Some(2), Some(1))]);
        assert!(detect_activity_transitions(&prev, &cur, &HashSet::new()).is_empty());
    }

    #[test]
    fn transitions_treat_absent_counts_as_zero() {
        let prev = snap(vec![sess("@1", None, None)]);
        let cur = snap(vec![sess("@1", Some(1), None)]);
        assert_eq!(kinds(&detect_activity_transitions(&prev, &cur, &HashSet::new())), vec![NotifyKind::SubagentStart]);
    }
}
