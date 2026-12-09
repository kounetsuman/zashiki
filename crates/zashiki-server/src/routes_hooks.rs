use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};

use crate::app_state::{now_ms, AppState};
use crate::control::ControlServices;
use crate::hooks;
use crate::wire_support::{json_error, parse_json_body};

// ---- Claude Code hooks intake REST ----

/// Requests an immediate re-evaluation from the poller and receives the post-evaluation snapshot
/// (None on no response). Used for the mac notification body (session title).
async fn hooks_refresh(control: &ControlServices) -> Option<crate::status_poller::StateSnapshot> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    if control
        .refresh
        .send(crate::control::RefreshRequest { reply: Some(tx) })
        .await
        .is_err()
    {
        return None;
    }
    rx.await.ok()
}

/// Resolves the window for a hook event / focus request from the work window list and the ps snapshot.
/// The window is derived from the owned PTY's SessionRegistry.
async fn hooks_resolve(
    control: &ControlServices,
    sid: Option<&str>,
    cwd: Option<&str>,
) -> Option<hooks::ResolvedWindow> {
    let windows = crate::poller_ports_pty::owned_work_windows(&control.sessions).await;
    let ps = crate::ps::PsAdapter.snapshot().await;
    hooks::resolve_window(sid, cwd, &windows, &ps)
}

/// `POST /api/hooks/event`. refresh -> window resolution -> delivery (notify push / macOS) / accumulation / git.dirty.
/// Does not return 500 even if the window can't be resolved (the hook side is fire-and-forget).
pub(crate) async fn hooks_event(State(state): State<AppState>, body: axum::body::Bytes) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "control not available");
    };
    let req: crate::protocol::HookEventRequest = match parse_json_body(&body) {
        Ok(v) => v,
        Err((status, msg)) => return json_error(status, &msg),
    };

    // Record into the shared store before triggering the re-poll, so the immediate re-evaluation
    // reads it and event-authoritative state applies without waiting for the next tick.
    // The sid names a transcript file the poller will open, so only a UUID is taken as one.
    if let (Some(terminal), Some(sid), Some(hook_parent_pid)) = (
        req.cockpit_terminal_id.as_deref().filter(|s| zashiki_core::save_file::is_uuid_sid(s)),
        req.sid.as_deref().filter(|s| zashiki_core::save_file::is_uuid_sid(s)),
        req.hook_parent_pid,
    ) {
        let ps = crate::ps::PsAdapter.snapshot().await;
        let maps = zashiki_core::process_tree::build_process_maps(
            &zashiki_core::process_tree::parse_ps_snapshot(&ps),
        );
        if let Some(claude_pid) = zashiki_core::process_tree::claude_pid_owning(hook_parent_pid, &maps) {
            control
                .hook_events
                .record_claude_session(&terminal.to_lowercase(), claude_pid, sid, now_ms());
        }
    }
    if let Some(sid) = req.sid.as_deref().filter(|s| !s.is_empty()) {
        match req.kind {
            crate::protocol::HookKind::SubagentEnd => {
                // Two stops cannot be told apart without an agent to name, and an agent tray taken
                // down on a miscount is worse than one left up.
                if let Some(agent_id) = req.agent_id.as_deref().filter(|s| !s.is_empty()) {
                    control
                        .hook_events
                        .record_subagent_end(sid, agent_id, now_ms());
                }
            }
            kind => {
                if let Some(event) = hooks::hook_event_of(kind) {
                    control.hook_events.record(sid, event, now_ms());
                }
            }
        }
    }

    // A stop changes nothing this tick — the agent that just stopped still has the freshest
    // transcript — so it is left to the next poll rather than driving a capture of every pane.
    let snap = match req.kind {
        crate::protocol::HookKind::SubagentEnd => None,
        _ => hooks_refresh(control).await,
    };
    let resolved = match req.kind {
        crate::protocol::HookKind::Waiting | crate::protocol::HookKind::Done => {
            hooks_resolve(control, req.sid.as_deref(), req.cwd.as_deref()).await
        }
        _ => None,
    };
    let snap_title = resolved.as_ref().and_then(|r| {
        snap.as_ref()?
            .sessions
            .iter()
            .find(|s| s.cockpit_terminal_id == r.cockpit_terminal_id)
            .and_then(|s| s.title.clone())
    });
    let actions = hooks::decide(
        req.kind,
        resolved.as_ref(),
        control.notify_mode,
        control.notify_history,
        snap_title,
    );

    if actions.git_dirty {
        control
            .hub
            .broadcast(crate::protocol::ServerMessage::GitDirty {
                cwd: req.cwd.clone(),
            });
    }
    if let Some((kind, cockpit_terminal_id, name)) = actions.record {
        if control.hub.notification_settings().delivers(kind) {
            control.hub.record_activity(
                uuid::Uuid::new_v4().to_string(),
                kind,
                cockpit_terminal_id,
                &name,
                now_ms(),
            );
        }
    }
    if let Some(event) = actions.notify {
        control.hub.notify(event);
    }

    Json(crate::protocol::HookEventResponse {
        ok: true,
        matched: actions.matched,
    })
    .into_response()
}

/// `POST /api/hooks/statusline`. Receives Claude Code's statusLine payload, which carries two things
/// the transcript cannot give: `rate_limits`, folded into the single account-global reading the footer
/// shows, and the session's model, known from its first render rather than from its first reply.
/// Confluence, not replacement: never fails Claude Code.
pub(crate) async fn hooks_statusline(
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "control not available");
    };
    let json: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return json_error(StatusCode::BAD_REQUEST, "invalid json"),
    };
    if let Some((sid, model)) = crate::hooks::parse_statusline_model(&json) {
        control.session_models.record(&sid, &model, now_ms());
    }
    let matched = match crate::hooks::parse_statusline_limits(&json) {
        Some((_sid, limits)) => {
            let captured_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| d.as_millis() as u64);
            control.hub.publish_rate_limits(limits, captured_at);
            true
        }
        None => false,
    };
    Json(crate::protocol::HookEventResponse { ok: true, matched }).into_response()
}

/// already-connected app brings that session to the front. The response reports whether it
/// resolved (and to which window) so the caller can decide how to raise the native window.
pub(crate) async fn focus_session(
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "control not available");
    };
    let req: crate::protocol::FocusRequest = match parse_json_body(&body) {
        Ok(v) => v,
        Err((status, msg)) => return json_error(status, &msg),
    };

    let cockpit_terminal_id = hooks_resolve(control, req.sid.as_deref(), req.cwd.as_deref())
        .await
        .map(|r| r.cockpit_terminal_id);
    if let Some(cockpit_terminal_id) = cockpit_terminal_id.clone() {
        control
            .hub
            .broadcast(crate::protocol::ServerMessage::Select { cockpit_terminal_id });
    }

    Json(crate::protocol::FocusResponse {
        resolved: cockpit_terminal_id.is_some(),
        cockpit_terminal_id,
    })
    .into_response()
}

// ---- hooks/event REST wiring (owned control + in-process HTTP) ----

#[cfg(test)]
mod hooks_rest_tests {
    const OK_HOST: &str = "127.0.0.1:8790";
    use crate::control::{ConfigView, ControlHub, ControlServices};
    use crate::hooks::{MacNotification, NotifyMode};
    use crate::protocol::ServerMessage;
    use crate::session_registry::SessionRegistry;
    use crate::status_poller::StateSnapshot;
    use crate::term_registry::TermRegistry;
    use crate::{build_router, ServerConfig};
    use axum::body::{to_bytes, Body};
    use axum::http::{Request as HttpRequest, StatusCode};
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;

    type MacLog = Arc<Mutex<Vec<MacNotification>>>;

    fn empty_snapshot() -> StateSnapshot {
        StateSnapshot {
            sessions: vec![],
            orgs: vec![],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
        }
    }

    fn services(hub: Arc<ControlHub>, mode: NotifyMode, mac_log: MacLog) -> ControlServices {
        services_with_registry(hub, mode, mac_log, Arc::new(SessionRegistry::new()))
    }

    fn services_with_registry(
        hub: Arc<ControlHub>,
        mode: NotifyMode,
        mac_log: MacLog,
        sessions: Arc<SessionRegistry>,
    ) -> ControlServices {
        let (refresh, rx) = tokio::sync::mpsc::channel(8);
        drop(rx);
        let mac_notify: crate::hooks::MacNotify =
            Arc::new(move |n| mac_log.lock().unwrap().push(n));
        hub.set_notifier(mode, mac_notify.clone());
        ControlServices {
            hub,
            refresh,
            repos: crate::repos::shared_repos(vec![], Default::default(), Default::default()),
            launch_claude: false,
            terms: Arc::new(std::sync::Mutex::new(TermRegistry::new())),
            sessions,
            hook_events: Arc::new(crate::hook_event_store::HookEventStore::new()),
            session_models: Arc::new(crate::session_model_store::SessionModelStore::new()),
            projects: Arc::new(crate::claude_projects::ClaudeProjectsAdapter::new(std::env::temp_dir())),
            github_details: Arc::default(),
            page_details: Arc::default(),
            heartbeat: crate::control::HEARTBEAT_INTERVAL,
            notify_mode: mode,
            notify_history: true,
            mac_notify,
            config_path: None,
            claude_settings: None,
            app_version: None,
        }
    }

    fn app(services: ControlServices) -> axum::Router {
        build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            control: Some(services),
            ..Default::default()
        })
    }

    async fn send(app: axum::Router, method: &str, body: &str) -> (StatusCode, String) {
        send_to(app, method, "/api/hooks/event?token=t", body).await
    }

    async fn send_to(
        app: axum::Router,
        method: &str,
        uri: &str,
        body: &str,
    ) -> (StatusCode, String) {
        let req = HttpRequest::builder()
            .method(method)
            .uri(uri)
            .header("host", OK_HOST)
            .header("x-zashiki-token", "t")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn wrong_method_returns_405() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let (s, _) = send(
            app(services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            "GET",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED);
    }

    #[tokio::test]
    async fn tool_broadcasts_git_dirty_and_matched_false() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let (s, b) = send(
            app(services(hub.clone(), NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            "POST",
            r#"{"kind":"tool"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""matched":false"#), "body: {b}");
        // The git.dirty that triggers a git-panel refetch flows to all connections; no cwd here.
        assert!(matches!(rx.try_recv(), Ok(ServerMessage::GitDirty { cwd: None })));
    }

    /// A tool hook carrying a cwd forwards it on git.dirty so a client can scope its refetch to the
    /// owning repo.
    #[tokio::test]
    async fn tool_forwards_cwd_on_git_dirty() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let (s, _) = send(
            app(services(hub.clone(), NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            "POST",
            r#"{"kind":"tool","cwd":"/repos/repo-a"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(matches!(
            rx.try_recv(),
            Ok(ServerMessage::GitDirty { cwd }) if cwd.as_deref() == Some("/repos/repo-a")
        ));
    }

    /// Every hook event carrying a sid is recorded into the shared store (the poller's event source),
    /// independent of whether it resolved to a window. A sid-less event records nothing.
    #[tokio::test]
    async fn hook_event_with_sid_is_recorded_into_store() {
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let services = services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])));
        let store = services.hook_events.clone();
        let (s, _) = send(app(services), "POST", &format!(r#"{{"kind":"tool","sid":"{sid}"}}"#)).await;
        assert_eq!(s, StatusCode::OK);
        let got = store.get(sid, crate::app_state::now_ms()).expect("event recorded");
        assert_eq!(got.event, zashiki_core::session_state::HookEvent::Tool);
    }

    /// The statusLine payload's model is recorded into the shared store (the poller's model source)
    /// even when the payload carries no rate limits yet, which is how it arrives on a session's first
    /// renders.
    #[tokio::test]
    async fn statusline_model_is_recorded_into_store() {
        let sid = "579FA8CF-4901-45CB-B9EC-17E229231A37";
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let services = services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])));
        let store = services.session_models.clone();
        let (s, _) = send_to(
            app(services),
            "POST",
            "/api/hooks/statusline?token=t",
            &format!(r#"{{"session_id":"{sid}","model":{{"id":"claude-opus-5[1m]"}}}}"#),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let got = store.get(sid, crate::app_state::now_ms()).expect("model recorded");
        assert_eq!(got.model, "claude-opus-5[1m]");
    }

    #[tokio::test]
    async fn hook_event_without_sid_records_nothing() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let services = services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])));
        let store = services.hook_events.clone();
        let (s, _) = send(app(services), "POST", r#"{"kind":"waiting","cwd":"/nope"}"#).await;
        assert_eq!(s, StatusCode::OK);
        assert!(store.get("579fa8cf-4901-45cb-b9ec-17e229231a37", crate::app_state::now_ms()).is_none());
    }

    #[tokio::test]
    async fn waiting_without_resolvable_window_is_not_matched() {
        // Empty registry -> window can't be resolved -> resolve None -> matched=false, no delivery
        // (returns 200 rather than 500 even when unresolvable = the hook is fire-and-forget).
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mac_log: MacLog = Arc::new(Mutex::new(vec![]));
        let (s, b) = send(
            app(services(hub, NotifyMode::Both, mac_log.clone())),
            "POST",
            r#"{"kind":"waiting","cwd":"/nope"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""ok":true"#) && b.contains(r#""matched":false"#), "body: {b}");
        assert!(mac_log.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn prompt_is_accepted_and_not_matched() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let (s, b) = send(
            app(services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            "POST",
            r#"{"kind":"prompt"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""matched":false"#), "body: {b}");
    }

    /// A `SubagentStop` dates the stop for the poller and nothing else: it does not become the sid's
    /// last hook event (which would displace the waiting/done reading the bell arbitration needs),
    /// and it delivers no notification of its own — the poller owns that edge, from the count.
    #[tokio::test]
    async fn subagent_end_records_a_stop_and_leaves_the_last_event_alone() {
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let services = services(hub, NotifyMode::Both, Arc::new(Mutex::new(vec![])));
        let store = services.hook_events.clone();
        store.record(sid, zashiki_core::session_state::HookEvent::Waiting, 1);
        let (s, b) = send(
            app(services),
            "POST",
            &format!(r#"{{"kind":"subagent_end","sid":"{sid}","agent_id":"a374587f5bbaaf161"}}"#),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""matched":false"#), "body: {b}");
        assert_eq!(
            store
                .stopped_subagent_ages_sec(sid, crate::app_state::now_ms())
                .len(),
            1
        );
        assert_eq!(
            store.get(sid, crate::app_state::now_ms()).unwrap().event,
            zashiki_core::session_state::HookEvent::Waiting
        );
        while let Ok(msg) = rx.try_recv() {
            assert!(
                !matches!(msg, ServerMessage::Notify { .. }),
                "subagent_end must not notify on its own"
            );
        }
    }

    /// A process whose command is named `claude`, standing in for the claude a hook runs under.
    /// It waits on its stdin, so it exits once the returned Child is dropped.
    #[cfg(unix)]
    fn spawn_stand_in_claude() -> std::process::Child {
        use std::os::unix::process::CommandExt;
        // The Rust coreutils on ubuntu-26.04 refuse to run under a name other than their own.
        std::process::Command::new("/bin/sh")
            .arg0("claude")
            .env_clear()
            .args(["-c", "read _"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_hook_from_a_cockpit_terminal_records_the_session_of_the_claude_that_fired_it() {
        let terminal = "11111111-2222-4333-8444-555555555555";
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let mut claude = spawn_stand_in_claude();
        let claude_pid = claude.id() as i64;
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let services = services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])));
        let store = services.hook_events.clone();
        let app = app(services);
        let post = |sid: &str, terminal: &str, pid: i64| {
            format!(r#"{{"kind":"prompt","sid":"{sid}","cockpit_terminal_id":"{terminal}","hook_parent_pid":{pid}}}"#)
        };

        let (s, _) = send(app.clone(), "POST", &post(sid, &terminal.to_uppercase(), claude_pid)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(store.reported_claude_session(terminal, claude_pid).as_deref(), Some(sid));

        let other = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";
        send(app.clone(), "POST", &post("../../etc/passwd", terminal, claude_pid)).await;
        send(app.clone(), "POST", &post(other, "shell:0:x", claude_pid)).await;
        assert_eq!(
            store.reported_claude_session(terminal, claude_pid).as_deref(),
            Some(sid),
            "a non-UUID sid or terminal is not taken"
        );

        let not_under_claude = i64::from(i32::MAX);
        send(app, "POST", &post(other, terminal, not_under_claude)).await;
        assert!(store.reported_claude_session(terminal, not_under_claude).is_none());

        claude.kill().ok();
        claude.wait().ok();
    }

    /// `/resume` moves the claude to another session; its `session_start` is what lets the terminal
    /// follow before the next prompt, without standing in for any state event or notification.
    #[tokio::test]
    async fn a_session_start_moves_the_terminal_to_the_resumed_session_and_nothing_else() {
        let terminal = "11111111-2222-4333-8444-555555555555";
        let resumed = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let mut claude = spawn_stand_in_claude();
        let claude_pid = claude.id() as i64;
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mac_log = Arc::new(Mutex::new(vec![]));
        let services = services(hub, NotifyMode::Web, mac_log.clone());
        let store = services.hook_events.clone();

        let (s, _) = send(
            app(services),
            "POST",
            &format!(r#"{{"kind":"session_start","sid":"{resumed}","cockpit_terminal_id":"{terminal}","hook_parent_pid":{claude_pid}}}"#),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(store.reported_claude_session(terminal, claude_pid).as_deref(), Some(resumed));
        assert!(store.get(resumed, crate::app_state::now_ms()).is_none());
        assert!(mac_log.lock().unwrap().is_empty());

        claude.kill().ok();
        claude.wait().ok();
    }

    /// A Claude Code that reports no agent leaves the stop uncounted rather than counted as an
    /// anonymous one, which would let two stops from one agent release a tray two agents drew.
    #[tokio::test]
    async fn a_stop_without_an_agent_is_not_counted() {
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let services = services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])));
        let store = services.hook_events.clone();
        let (s, _) = send(
            app(services),
            "POST",
            &format!(r#"{{"kind":"subagent_end","sid":"{sid}"}}"#),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            store
                .stopped_subagent_ages_sec(sid, crate::app_state::now_ms())
                .len(),
            0
        );
    }

    #[tokio::test]
    async fn invalid_kind_is_bad_request() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let (s, _) = send(
            app(services(hub, NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            "POST",
            r#"{"kind":"bogus"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    /// Places an owned session in the registry, resolves by cwd match -> matched=true, notify push, and mac
    /// fire (verifies over HTTP that notification delivery works for owned sessions and that the wiring holds).
    #[cfg(unix)]
    #[tokio::test]
    async fn owned_waiting_matches_by_cwd_and_delivers() {
        use crate::session_launch::{plan_new_session, plan_to_config};
        use crate::session_registry::SessionMeta;

        let sessions = Arc::new(SessionRegistry::new());
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let plan = plan_new_session(sid, "/tmp", "repo-a", false, None, "/bin/sh", "claude", None);
        sessions
            .create_with_meta(
                sid.to_string(),
                plan_to_config(&plan),
                SessionMeta {
                    cwd: "/tmp".to_string(),
                    wname: "repo-a".to_string(),
                    claude_session: None,
                },
            )
            .await
            .unwrap();

        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let mac_log: MacLog = Arc::new(Mutex::new(vec![]));
        // Both does both push+mac regardless of clientCount (makes the wiring verification deterministic).
        let svc =
            services_with_registry(hub.clone(), NotifyMode::Both, mac_log.clone(), sessions.clone());
        let (s, b) = send(app(svc), "POST", r#"{"kind":"waiting","cwd":"/tmp"}"#).await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""matched":true"#), "body: {b}");

        // The notify push ({t:"notify",...}) flows to all connections.
        let mut saw_notify = false;
        while let Ok(msg) = rx.try_recv() {
            if let ServerMessage::Notify { title, kind, .. } = msg {
                assert_eq!(title, "repo-a");
                assert_eq!(kind, crate::protocol::NotifyKind::Waiting);
                saw_notify = true;
            }
        }
        assert!(saw_notify, "notify broadcast expected");
        // Both also emits a mac notification (the body is empty since there's no snap; the title is the window name).
        {
            let macs = mac_log.lock().unwrap();
            assert_eq!(macs.len(), 1);
            assert_eq!(macs[0].title, "repo-a");
        }
        for id in sessions.list().await {
            sessions.remove(&id).await;
        }
    }

    async fn send_focus(app: axum::Router, body: &str) -> (StatusCode, String) {
        let req = HttpRequest::builder()
            .method("POST")
            .uri("/api/focus?token=t")
            .header("host", OK_HOST)
            .header("x-zashiki-token", "t")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn focus_unresolved_returns_resolved_false_and_broadcasts_nothing() {
        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let (s, b) = send_focus(
            app(services(hub.clone(), NotifyMode::Web, Arc::new(Mutex::new(vec![])))),
            r#"{"cwd":"/nope"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""resolved":false"#), "body: {b}");
        assert!(rx.try_recv().is_err(), "no select expected when unresolved");
    }

    /// Resolving a focus request by cwd broadcasts a `select` for the owned window and
    /// echoes the resolved cockpitTerminalId (so a clicked notification can select the session).
    #[cfg(unix)]
    #[tokio::test]
    async fn focus_resolved_broadcasts_select_with_cockpit_terminal_id() {
        use crate::session_launch::{plan_new_session, plan_to_config};
        use crate::session_registry::SessionMeta;

        let sessions = Arc::new(SessionRegistry::new());
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let plan = plan_new_session(sid, "/tmp", "repo-a", false, None, "/bin/sh", "claude", None);
        sessions
            .create_with_meta(
                sid.to_string(),
                plan_to_config(&plan),
                SessionMeta {
                    cwd: "/tmp".to_string(),
                    wname: "repo-a".to_string(),
                    claude_session: None,
                },
            )
            .await
            .unwrap();

        let hub = ControlHub::new(ConfigView::default(), vec![], empty_snapshot());
        let mut rx = hub.subscribe();
        let svc = services_with_registry(
            hub.clone(),
            NotifyMode::Web,
            Arc::new(Mutex::new(vec![])),
            sessions.clone(),
        );
        let (s, b) = send_focus(app(svc), r#"{"cwd":"/tmp"}"#).await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""resolved":true"#), "body: {b}");
        assert!(b.contains(&format!(r#""cockpitTerminalId":"{sid}""#)), "body: {b}");

        let mut saw_select = false;
        while let Ok(msg) = rx.try_recv() {
            if let ServerMessage::Select { cockpit_terminal_id } = msg {
                assert_eq!(cockpit_terminal_id, sid);
                saw_select = true;
            }
        }
        assert!(saw_select, "select broadcast expected");
        for id in sessions.list().await {
            sessions.remove(&id).await;
        }
    }
}
