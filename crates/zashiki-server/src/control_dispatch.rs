use axum::extract::ws::WebSocket;
use tokio::sync::oneshot;
use zashiki_core::terminal_size::clamp_terminal_size;

use crate::control::{to_text, ControlServices, RefreshRequest};
use crate::control_hub::ControlHub;
use crate::control_session::{handle_session_new, handle_session_restart};
use crate::control_term::handle_term_open;
use crate::protocol::{ClientMessage, ServerMessage};

/// Parses received text as a ClientMessage and dispatches it. Return value = whether the
/// connection should continue. session.new/close and term.* come later (valid but
/// unhandled ones are no-ops).
pub(crate) async fn handle_client_message(
    socket: &mut WebSocket,
    services: &ControlServices,
    text: &str,
) -> bool {
    let msg = match serde_json::from_str::<ClientMessage>(text) {
        Ok(msg) => msg,
        Err(_) => {
            return report_error(socket, &services.hub, "invalid_message", "invalid client message")
                .await;
        }
    };
    match msg {
        // Manual refresh: re-evaluate immediately and always return state.sync to the requester, even if nothing changed.
        ClientMessage::StateRefresh => {
            request_refresh(services).await;
            let reply = services.hub.current_state_sync();
            socket.send(to_text(&reply)).await.is_ok()
        }
        // Remove only dismissible notifications, and broadcast notifications.sync to all connections if anything changed.
        ClientMessage::NotificationDismiss { id } => {
            services.hub.dismiss_notification(&id);
            true
        }
        ClientMessage::PhotosPaste { delivery_id, cockpit_terminal_id } => {
            use crate::photo_receiver_server::{paste_photos, PasteFailure};
            match paste_photos(&services.hub, &services.sessions, &delivery_id, &cockpit_terminal_id).await {
                Ok(_) | Err(PasteFailure::Settled) => true,
                Err(PasteFailure::TerminalGone) => {
                    reply_refusal(socket, "photos_terminal_gone", "the Cockpit Terminal is closed").await
                }
                Err(PasteFailure::WriteFailed) => {
                    reply_refusal(socket, "photos_paste_failed", "could not paste the photos").await
                }
            }
        }
        ClientMessage::PhotosPasteNew { delivery_id, org } => {
            use crate::control_session::{open_cockpit_terminal, org_root, NewTerminalFailure};
            use crate::photo_receiver_server::{paste_when_ready, NEW_TERMINAL_READY_WITHIN};
            // Refused before the photos are taken, so the dialog stays open to show why.
            if org_root(services, &org).is_none() {
                return reply_refusal(socket, "photos_unknown_org", "the org is not in repos.conf").await;
            }
            let Some(pending) = services.hub.take_photos(&delivery_id) else {
                // Another window got them first. Answered so this window stops waiting for a new terminal.
                return reply_refusal(socket, "photos_taken", "the photos were already pasted or discarded").await;
            };
            match open_cockpit_terminal(services, &org, None).await {
                Ok(cockpit_terminal_id) => {
                    let (hub, sessions) = (services.hub.clone(), services.sessions.clone());
                    tokio::spawn(async move {
                        paste_when_ready(&hub, &sessions, pending, &cockpit_terminal_id, NEW_TERMINAL_READY_WITHIN)
                            .await
                    });
                    true
                }
                Err(failure) => {
                    services.hub.return_photos(pending);
                    match failure {
                        NewTerminalFailure::UnknownOrg => {
                            reply_refusal(socket, "photos_unknown_org", "the org is not in repos.conf").await
                        }
                        NewTerminalFailure::Create(err) => fail_session_create(socket, services, &err).await,
                    }
                }
            }
        }
        ClientMessage::PhotosDiscard { delivery_id } => {
            crate::photo_receiver_server::discard_photos(&services.hub, &delivery_id);
            true
        }
        // Persist the SETTINGS language change to config.json. Rather than trusting the client's
        // zod validation, the server side also allow-list validates ja/en (defense in depth).
        // After writing, deliver to all connections immediately and reliably via publish_config,
        // without depending on the watch's mtime lag or dropped events.
        ClientMessage::ConfigUpdate { language } => {
            if language != "ja" && language != "en" {
                return report_error(
                    socket,
                    &services.hub,
                    "invalid_language",
                    &format!("未対応の言語です: {language}"),
                )
                .await;
            }
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_language(path, &language) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the account-usage opt-in and broadcast config.sync (like the language change). Takes
        // effect on the next launched claude via the launch-time --settings injection.
        ClientMessage::ConfigSetAccountUsage { enabled } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_account_usage(path, enabled) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the photo receiver switch, then wake the receiver so SETTINGS shows the result at once.
        ClientMessage::ConfigSetPhotoReceiver { enabled } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_photo_receiver(path, enabled) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
                services.hub.wake_photo_receiver();
            }
            true
        }
        ClientMessage::PhotosRegenerateToken => {
            services.hub.renew_photo_token();
            true
        }
        // Persist the memo opt-in and broadcast config.sync (like the account-usage change).
        ClientMessage::ConfigSetMemoEnabled { enabled } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_memo_enabled(path, enabled) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the external editor command and broadcast config.sync (like the language change).
        // Not allow-listed: the value reaches Command::new as ZK_EDITOR already does. A blank clears it.
        ClientMessage::ConfigSetEditor { editor } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_editor(path, editor.trim()) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the status-footer severity thresholds and broadcast config.sync (like the language
        // change). The written value is re-read, so read_config's clamp is the authoritative sanitizer.
        ClientMessage::ConfigSetFooterThresholds { footer_thresholds } => {
            if let Some(path) = &services.config_path {
                if let Err(e) =
                    crate::config::write_config_footer_thresholds(path, &footer_thresholds)
                {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the per-category notification switches and broadcast config.sync (like the
        // footer-thresholds change). The written value is re-read, so read_config is authoritative.
        ClientMessage::ConfigSetNotifications { notifications } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_notifications(path, &notifications) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the dashboard page and broadcast config.sync (like the notification-switches change).
        // The written value is re-read, so read_config's trim is the authoritative sanitizer.
        ClientMessage::ConfigSetDashboard { dashboard } => {
            if let Some(path) = &services.config_path {
                if let Err(e) = crate::config::write_config_dashboard(path, &dashboard) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the Viewer file-size limits and broadcast config.sync (like the dashboard change).
        // The written value is re-read, so read_config's range check is the authoritative sanitizer.
        ClientMessage::ConfigSetFileSizeLimits { file_size_limits } => {
            if let Some(path) = &services.config_path {
                if let Err(e) =
                    crate::config::write_config_file_size_limits(path, &file_size_limits)
                {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the clamped share of memory for background terminals and broadcast config.sync.
        ClientMessage::ConfigSetLiveTerminalMemoryPercent { live_terminal_memory_percent } => {
            if let Some(path) = &services.config_path {
                let percent = crate::protocol::LiveTerminalMemoryPercent::clamped(
                    live_terminal_memory_percent,
                );
                if let Err(e) =
                    crate::config::write_config_live_terminal_memory_percent(path, percent)
                {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        // Persist the clamped log file size and broadcast config.sync, which applies it.
        ClientMessage::ConfigSetLogFileMaxMb { log_file_max_mb } => {
            if let Some(path) = &services.config_path {
                let max = crate::protocol::LogFileMaxMb::clamped(log_file_max_mb);
                if let Err(e) = crate::config::write_config_log_file_max_mb(path, max) {
                    return report_error(
                        socket,
                        &services.hub,
                        "config_write_failed",
                        &format!("config の書き込みに失敗しました: {e}"),
                    )
                    .await;
                }
                services.hub.publish_config(crate::config::read_config(path));
            }
            true
        }
        ClientMessage::LogReport { records, dropped } => {
            crate::log_report::write(services.hub.logs(), &records, dropped);
            true
        }
        // Install/remove zashiki's Claude Code integration in ~/.claude/settings.json, then broadcast
        // the fresh status to every connection.
        ClientMessage::HooksRegister => apply_hooks_change(socket, services, true).await,
        ClientMessage::HooksUnregister => apply_hooks_change(socket, services, false).await,
        // On-demand "Check for updates" (SETTINGS): run the check now (ignoring the background egress
        // flag — explicit user intent) and reply with the outcome so the UI can show feedback. A newer
        // version also flows to all clients as a notification via run_manual_check.
        ClientMessage::UpdateCheck => {
            use crate::protocol::UpdateCheckStatus;
            use crate::update_checker::CheckOutcome;
            let result = match &services.app_version {
                Some(current) => {
                    match crate::update_checker::run_manual_check(&services.hub, current).await {
                        CheckOutcome::Newer { version, .. } => ServerMessage::UpdateCheckResult {
                            status: UpdateCheckStatus::Available,
                            version: Some(version),
                        },
                        CheckOutcome::UpToDate => ServerMessage::UpdateCheckResult {
                            status: UpdateCheckStatus::UpToDate,
                            version: None,
                        },
                        CheckOutcome::Failed => ServerMessage::UpdateCheckResult {
                            status: UpdateCheckStatus::Error,
                            version: None,
                        },
                    }
                }
                None => ServerMessage::UpdateCheckResult {
                    status: UpdateCheckStatus::Error,
                    version: None,
                },
            };
            socket.send(to_text(&result)).await.is_ok()
        }
        // Long-running: swap the bundle + relaunch off the WS loop, reporting progress via update.status
        // broadcasts. app_version being set marks the desktop-shell context (gates swap vs open-page).
        ClientMessage::UpdatePerform => {
            let hub = services.hub.clone();
            let running = services.app_version.clone();
            tokio::spawn(async move { crate::self_update::perform_update(hub, running).await });
            true
        }
        // Re-read the signed-in account and broadcast account.status. When asked, first restart every
        // running Cockpit Terminal so a switched account reaches the already-running claude processes
        // too (the client only sets restart_sessions after confirming, and only when sessions exist).
        ClientMessage::AccountRefresh { restart_sessions } => {
            if restart_sessions {
                crate::control_account::restart_all_for_account(services).await;
            }
            let claude = crate::session_launch::resolve_claude_program();
            let status = crate::account_status::read_account_status(&claude).await;
            services.hub.publish_account_status(status);
            true
        }
        // Sign in / out run off the WS loop: the browser OAuth can take a while. Each broadcasts a fresh
        // account.status once the claude command exits.
        ClientMessage::AccountLogin => {
            let hub = services.hub.clone();
            tokio::spawn(async move { crate::control_account::run_account_login(hub).await });
            true
        }
        ClientMessage::AccountLogout => {
            let hub = services.hub.clone();
            tokio::spawn(async move { crate::control_account::run_account_logout(hub).await });
            true
        }
        // Re-scan the machine for Claude Code CLI installs and broadcast a fresh runtime.info. Runs off
        // the WS loop since it spawns `claude --version` per candidate.
        ClientMessage::RuntimeQuery => {
            let hub = services.hub.clone();
            tokio::spawn(async move { hub.publish_runtime_info(crate::runtime_info::gather().await) });
            true
        }
        // Update the active native install via `claude update`, reporting progress via
        // runtime.update.status and re-scanning on completion.
        ClientMessage::RuntimeUpdate => {
            let hub = services.hub.clone();
            tokio::spawn(async move { crate::runtime_update::run_runtime_update(hub).await });
            true
        }
        ClientMessage::CockpitTerminalNew { org, resume_sid } => {
            handle_session_new(socket, services, &org, resume_sid.as_deref()).await
        }
        // close aggregates killpg + reap + deregistration + deleting the kept output, and is idempotent
        // even when absent (the bool is discarded).
        ClientMessage::CockpitTerminalClose { cockpit_terminal_id } => {
            crate::control_session::close_cockpit_terminal(services, &cockpit_terminal_id).await;
            true
        }
        ClientMessage::CockpitTerminalRestart { cockpit_terminal_id } => {
            handle_session_restart(socket, services, &cockpit_terminal_id).await
        }
        ClientMessage::CockpitTerminalReorder { order } => {
            services.sessions.set_order(order).await;
            trigger_refresh(services);
            true
        }
        ClientMessage::TermOpen {
            term_id,
            cockpit_terminal_id,
            cols,
            rows,
            op_id,
        } => {
            handle_term_open(socket, services, term_id, cockpit_terminal_id, cols, rows, op_id).await
        }
        // Hold the finalized size and, if currently attached, propagate it to the PTY as well (no-op if not attached).
        ClientMessage::TermResize {
            term_id,
            cols: reported_cols,
            rows: reported_rows,
        } => {
            let (cols, rows, _) = clamp_terminal_size(reported_cols, reported_rows);
            if services
                .terms
                .lock()
                .unwrap()
                .set_size(&term_id, cols, rows)
            {
                services.sessions.note_view_size(reported_cols, reported_rows);
                crate::term_attach_pty::resize_owned_term(
                    services,
                    &term_id,
                    cols as u16,
                    rows as u16,
                )
                .await;
                true
            } else {
                send_unknown_term(socket, &term_id).await
            }
        }
        // Since switching the view changes the window size and visible content, re-evaluate immediately after select.
        // For owned, 1 PTY = 1 window. cockpitTerminalId is the session_id of the switch-target PTY, so
        // rebind that term's registry session_id so that subsequent resize/attach look up the new PTY.
        ClientMessage::TermSelect { term_id, cockpit_terminal_id, op_id } => {
            if let Some(session) = services.sessions.get(&cockpit_terminal_id).await {
                session.note_focus();
            }
            if services
                .terms
                .lock()
                .unwrap()
                .select(&term_id, &cockpit_terminal_id, op_id.as_deref())
            {
                trigger_refresh(services);
                true
            } else {
                send_unknown_term(socket, &term_id).await
            }
        }
        ClientMessage::TermClose { term_id } => {
            let entry = services.terms.lock().unwrap().take_for_teardown(&term_id);
            match entry {
                // The PTY lifecycle is owned by the SessionRegistry on the CockpitTerminalClose side, so
                // here we only tear down the term registry (no double-free).
                Some(_) => true,
                None => send_unknown_term(socket, &term_id).await,
            }
        }
        // An ack to an already-closed term is a normal case (no-op). If present, update the flow state.
        ClientMessage::TermAck { term_id, bytes } => {
            services.terms.lock().unwrap().apply_ack(&term_id, bytes);
            true
        }
        ClientMessage::TermWidthMismatch {
            term_id,
            stage,
            tried,
            view_cols,
            view_rows,
            fit_cols,
            sizes,
        } => {
            let reading = crate::width_mismatch::ClientReading {
                stage,
                tried,
                view_cols,
                view_rows,
                fit_cols,
                sizes,
            };
            crate::width_mismatch::log(services, &term_id, reading).await;
            true
        }
    }
}

/// Registers or unregisters zashiki's integration in ~/.claude/settings.json and broadcasts the
/// resulting hooks.status. A write failure returns an error dialog and leaves the file untouched.
async fn apply_hooks_change(socket: &mut WebSocket, services: &ControlServices, register: bool) -> bool {
    let Some(paths) = services.claude_settings.as_ref() else {
        return report_error(socket, &services.hub, "hooks_unavailable", "settings path is not available").await;
    };
    let result = if register {
        crate::claude_settings_io::apply_register(paths)
    } else {
        crate::claude_settings_io::apply_unregister(paths)
    };
    match result {
        Ok(status) => {
            services.hub.publish_hooks_status(status);
            true
        }
        Err(e) => {
            report_error(
                socket,
                &services.hub,
                "hooks_write_failed",
                &format!("~/.claude/settings.json の書き込みに失敗しました: {e}"),
            )
            .await
        }
    }
}

/// An immediate re-evaluation after a mutation (fire-and-forget; reflected to all connections via broadcast).
/// Never waits for room in the queue, so a busy poller cannot stall the control socket: a full queue
/// already holds evaluations that start after this mutation and will reflect it.
pub(crate) fn trigger_refresh(services: &ControlServices) {
    let _ = services.refresh.try_send(RefreshRequest { reply: None });
}

/// Returns `{t:"error"}` (for the ErrorDialog) to the requester while also enqueuing the error
/// notification globally and delivering it to all connections. The id is
/// unique per occurrence (randomUUID).
pub(crate) async fn report_error(socket: &mut WebSocket, hub: &ControlHub, code: &str, message: &str) -> bool {
    hub.record_error(uuid::Uuid::new_v4().to_string(), code, message, crate::now_ms());
    let msg = ServerMessage::Error {
        code: code.to_string(),
        message: message.to_string(),
    };
    socket.send(to_text(&msg)).await.is_ok()
}

/// Answers the requester with `{t:"error"}` without enqueuing a notification. For a refusal that is
/// about this one request — the user needs the answer, but nobody needs a red row about it later.
pub(crate) async fn reply_refusal(socket: &mut WebSocket, code: &str, message: &str) -> bool {
    let msg = ServerMessage::Error {
        code: code.to_string(),
        message: message.to_string(),
    };
    socket.send(to_text(&msg)).await.is_ok()
}

async fn send_internal_error(
    socket: &mut WebSocket,
    hub: &ControlHub,
    err: &impl std::fmt::Display,
) -> bool {
    report_error(socket, hub, "internal", &err.to_string()).await
}

/// The client reattaches on its own when this names its term, so it is a refusal, not a notification.
pub(crate) async fn send_unknown_term(socket: &mut WebSocket, term_id: &str) -> bool {
    reply_refusal(socket, "unknown_term", &format!("termId {term_id} is not open")).await
}

/// Returns a creation failure to the requester. If it stems from PTY exhaustion, enqueue a single
/// dedicated sticky warning that prompts action rather than a generic error notification
/// (record_pty_exhaustion aggregates via a fixed id). The dialog is always returned.
pub(crate) async fn fail_session_create(
    socket: &mut WebSocket,
    services: &ControlServices,
    err: &impl std::fmt::Display,
) -> bool {
    let message = err.to_string();
    if crate::notifications::is_pty_exhaustion(&message) {
        services.hub.record_pty_exhaustion(crate::now_ms());
        let msg = ServerMessage::Error {
            code: "internal".to_string(),
            message,
        };
        return socket.send(to_text(&msg)).await.is_ok();
    }
    send_internal_error(socket, &services.hub, err).await
}

/// Requests an immediate re-evaluation from the poller and waits until it has run (returns at once if
/// the path is down). The hub's state.sync afterwards is the pass plus any terminal created since.
pub(crate) async fn request_refresh(services: &ControlServices) {
    let (tx, rx) = oneshot::channel();
    if services
        .refresh
        .send(RefreshRequest { reply: Some(tx) })
        .await
        .is_ok()
    {
        let _ = rx.await;
    }
}
