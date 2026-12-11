//! Owned-PTY bridge for `/ws/term/<termId>`.
//!
//! Built on the premise that the server is the sole PTY owner and reader (see [`crate::pty_host`]),
//! the browser **subscribes** to a [`PtySession`] in [`crate::session_registry::SessionRegistry`].
//!
//! Characteristics of an owned PTY (because it has multiple subscribers and shares the PTY with the
//! state-detection poller):
//! - **Restore on attach / tab switch is self-contained: a screen+scrollback clear, then the raw
//!   scrollback replay (full history), then the redraw sequence from `screen_formatted()`**. Because
//!   one xterm instance is shared across Cockpit Terminals, the leading clear both leaves a previous
//!   terminal's leaked alternate screen (so the erase and replay land on the normal buffer, else a
//!   leaked alternate buffer swallows the scrollback and the wheel keeps deferring, #308) and wipes the
//!   previous terminal's leftover scrollback deterministically (replacing a client-side `term.clear()`
//!   that used to race with this stream). The redraw then re-asserts the selected terminal's mouse
//!   tracking so another terminal's tracking cannot linger on the shared xterm and swallow the wheel
//!   (#259). The redraw only carries the current screen (the vt100 parser keeps 0 scrollback rows), so
//!   scrollback would be empty after a restart or tab reopen; the raw replay rebuilds the full history
//!   (retained without eviction, and re-enters the alternate screen for an alternate-screen terminal via
//!   its own `?1049h`), and the redraw then overwrites the current screen precisely, including colors and
//!   cursor position. The raw replay may be corrupted at the very start if it begins mid-escape-sequence.
//! - A broadcast `Lagged` recovers automatically by re-subscribing and resending the current screen
//!   (redraw sequence only). We do not resend the raw replay here, to avoid duplicating scrollback
//!   the client already holds.
//! - **Backpressure: never propagate one subscriber's lag to the PTY itself**. A "stop draining out_rx
//!   and let the PTY stall" strategy is not used for an owned PTY (it would drag down
//!   the other subscribers and the poller). While paused we **drain and discard** the broadcast, and
//!   on resume we resend the current screen (`screen_formatted`) to reconcile.
//!
//! The source of truth for behavior is the `tests` at the end of this file (a real axum WS + an echo
//! PTY via `sh -c cat`).

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use tokio::sync::broadcast::error::RecvError;

use crate::control::{trigger_refresh, ControlServices};
use crate::log_report::TerminalOpenSent;
use crate::logs::Side;
use crate::protocol::ClientMessage;
use crate::pty_host::{PtySession, Subscription};
use crate::term_registry::AttachOutcome;

/// UTF-16 code-unit count of an outgoing binary frame (the unit matches the client's term.ack on both
/// ends. ASCII borrows with no allocation, and incomplete UTF-8 degrades symmetrically to the
/// replacement character).
fn utf16_units(data: &[u8]) -> u64 {
    String::from_utf8_lossy(data).encode_utf16().count() as u64
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
}

/// Resize the owned PTY from term.resize (on the control WS, a separate task). Resolves termId to
/// session_id via [`TermRegistry`](crate::term_registry::TermRegistry) and calls [`PtySession::resize`]
/// (syncing the master + vt100 parser; the server is the authority on size). No-op if unregistered or
/// not started. `control.rs`'s `term.resize` calls this function (the tests are the source of truth).
pub async fn resize_owned_term(services: &ControlServices, term_id: &str, cols: u16, rows: u16) {
    let session_id = services.terms.lock().unwrap().session_id(term_id);
    let Some(session_id) = session_id else {
        return;
    };
    if let Some(session) = services.sessions.get(&session_id).await {
        let _ = session.resize_for(&format!("resize {term_id}"), cols, rows);
    }
}

/// Apply the TermEntry's confirmed size to the owned PTY. The client does not send term.resize unless
/// the window size changes after startup, so unless we reflect the real size here on attach / bind, the
/// PTY stays at its startup 80x24 and the TUI's wrapping and display go out of sync. Effectively a no-op
/// if unregistered or unchanged.
fn apply_term_size(session: &PtySession, services: &ControlServices, term_id: &str) {
    if let Some((cols, rows)) = services.terms.lock().unwrap().term_size(term_id) {
        let _ = session.resize_for(&format!("attach {term_id}"), cols, rows);
    }
}

/// Handle one `/ws/term` connection by subscribing to the owned PTY.
/// Upper bound for waiting on a term.select bind when attaching in an unbound state (term.open had no
/// cockpitTerminalId). The client always sends term.select immediately after attach (onOpen), so it is normally
/// bound right away.
const BIND_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// How long a bridge keeps a socket whose session is gone, covering the `term.select` that follows
/// closing the terminal on screen. Capped by the heartbeat, which is the other thing that can release
/// it, so a shortened tick in a test does not wait out a production grace.
const RELEASE_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

pub async fn attach_owned_term(mut socket: WebSocket, term_id: String, services: ControlServices) {
    let outcome = services.terms.lock().unwrap().try_mark_attached(&term_id);
    match outcome {
        AttachOutcome::Missing => {
            close(
                &mut socket,
                4404,
                "unknown termId (send term.open on /ws/control first)",
            )
            .await;
            return;
        }
        AttachOutcome::AlreadyAttached => {
            close(&mut socket, 4409, "termId already attached").await;
            return;
        }
        AttachOutcome::Ready { .. } => {}
    };

    // If unbound (term.open had no cockpitTerminalId), wait for a term.select bind. Once bound, session_id
    // becomes a real sid and `resolve_bound_session` returns Some.
    let (sid, session) = match resolve_bound_session(&mut socket, &term_id, &services).await {
        Some(bound) => bound,
        None => {
            // Not bound within the deadline, or the bind target PTY is gone. Release so the termId does
            // not stay stuck, and close.
            services.terms.lock().unwrap().take_for_teardown(&term_id);
            close(&mut socket, 1011, "no owned pty for terminal").await;
            return;
        }
    };

    run_bridge(&mut socket, &term_id, sid, session, &services).await;
    services.terms.lock().unwrap().take_for_teardown(&term_id);
}

/// Wait until the term registry's session_id is bound (becomes non-empty) and return it with its
/// PtySession. Returns immediately if already bound. None on deadline expiry, when the socket closes, when
/// the term is gone, or if the bind target PTY is absent. The bind comes from either socket; keys sent before it have no
/// terminal to go to and are dropped.
async fn resolve_bound_session(
    socket: &mut WebSocket,
    term_id: &str,
    services: &ControlServices,
) -> Option<(String, Arc<PtySession>)> {
    let deadline = tokio::time::Instant::now() + BIND_WAIT;
    let bind_notify = services.terms.lock().unwrap().bind_notify(term_id)?;
    loop {
        // Build notified() before reading state, so a notify_waiters that arrives in the gap between
        // read and await is not missed (tokio's recommended ordering).
        let notified = bind_notify.notified();
        let session_id = services.terms.lock().unwrap().session_id(term_id)?;
        if !session_id.is_empty() {
            let session = services.sessions.get(&session_id).await?;
            return Some((session_id, session));
        }
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => return None,
            _ = notified => {}
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Binary(frame))) => {
                    if let Some((sid, op_id)) = selection_in(&frame, term_id) {
                        if !record_selection(services, term_id, &sid, op_id.as_deref()) {
                            return None;
                        }
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return None,
                Some(Ok(_)) => {}
            },
        }
    }
}

/// The terminal a binary frame on the term socket selects and the client's id for it, when it is a `term.select` for this term.
/// The client sends it here rather than on the control socket so that it is ordered against the keys
/// typed around it.
fn selection_in(frame: &[u8], term_id: &str) -> Option<(String, Option<String>)> {
    match serde_json::from_slice(frame).ok()? {
        ClientMessage::TermSelect {
            term_id: target,
            cockpit_terminal_id,
            op_id,
        } if target == term_id => Some((cockpit_terminal_id, op_id)),
        _ => None,
    }
}

/// Records a select that arrived on the term socket the way the control socket's `term.select` does.
/// False when the term is no longer registered; the bridge then lets go of the socket so the client
/// reopens, as it does on the control socket's `unknown_term`.
fn record_selection(
    services: &ControlServices,
    term_id: &str,
    sid: &str,
    op_id: Option<&str>,
) -> bool {
    let recorded = services.terms.lock().unwrap().select(term_id, sid, op_id);
    if recorded {
        trigger_refresh(services);
    }
    recorded
}

/// Send one binary frame and charge it against the ack budget. Sends nothing if empty (suppresses
/// wasted frames). Err on send failure; on success returns the pause state after charging.
async fn send_accounted(
    socket: &mut WebSocket,
    services: &ControlServices,
    term_id: &str,
    data: Vec<u8>,
) -> Result<bool, ()> {
    if data.is_empty() {
        return Ok(false);
    }
    let units = utf16_units(&data);
    if socket.send(Message::Binary(data)).await.is_err() {
        return Err(());
    }
    Ok(services.terms.lock().unwrap().on_sent(term_id, units))
}

/// Send the screen restore on attach / tab switch (rebind): raw ring replay (rebuilds scrollback) first,
/// then the current screen's redraw sequence (overwriting colors and cursor position precisely). The raw
/// replay may be corrupted at the start if it begins mid-escape-sequence, but it is the only way to
/// rebuild scrollback in the browser xterm, so it is streamed before the current screen. Err on send
/// failure; on success returns the pause state. Not used for mid-stream recovery on Lagged/resume
/// (resending the raw replay would duplicate scrollback the client already holds; those paths reconcile
/// with the redraw sequence only). The current screen goes out first, in a frame of its own, so the
/// client can show it before the replay arrives.
async fn send_restore(
    socket: &mut WebSocket,
    services: &ControlServices,
    term_id: &str,
    cockpit_terminal_id: &str,
    current_screen: Option<Vec<u8>>,
    replay: Vec<u8>,
    formatted: Vec<u8>,
) -> Result<bool, ()> {
    let mut opening = RESTORE_CLEAR_PREFIX.to_vec();
    opening.extend_from_slice(&current_screen.unwrap_or_default());
    let paused_after_opening = send_accounted(socket, services, term_id, opening).await?;
    let mut head = replay;
    head.extend_from_slice(&crate::pty_host::replay_end_marker(cockpit_terminal_id));
    let paused_after_replay = send_accounted(socket, services, term_id, head).await?;
    let paused_after_screen = send_accounted(socket, services, term_id, formatted).await?;
    Ok(paused_after_opening || paused_after_replay || paused_after_screen)
}

/// Prefix that makes the restore stream self-contained: leave the alternate screen, then cursor home +
/// erase screen + erase scrollback (`CSI ? 1049 l` / `CSI H` / `CSI 2 J` / `CSI 3 J`). Because a single
/// xterm instance is shared across sessions, this wipes the previous session's leftover scrollback
/// deterministically before the raw replay rebuilds this session's history. The leading `?1049l` forces
/// the erase and replay onto the normal buffer: the raw replay carries no scrollback in an alternate
/// buffer, so a leaked alternate screen would otherwise swallow the history and keep the wheel handler
/// deferring. An alternate-screen session re-enters via its own `?1049h` inside the replay.
const RESTORE_CLEAR_PREFIX: &[u8] = b"\x1b[?1049l\x1b[H\x1b[2J\x1b[3J";

/// Forwards input to the pty. A write to a pty whose child is gone fails with EIO, so asking the
/// session directly is a second way for the bridge to notice — it does not wait on the status poller
/// looking. Only the ask is made here: whether the bridge is done reading is left to the output stream
/// closing, which waits for the reader to forward the child's last output.
fn note_dead_pty(term_id: &str, session: &PtySession, data: &[u8]) {
    let Err(e) = session.write_input(data) else {
        return;
    };
    tracing::debug!("zashiki-server: {term_id} への入力を破棄しました: {e}");
    let _ = session.has_exited();
}

/// Starts the countdown to letting go of a term whose session is gone, unless one is already running.
/// Left alone once armed, so a session that stays gone is released on the first grace rather than
/// having it renewed by every heartbeat that finds it still missing.
fn arm_release(at: &mut Option<tokio::time::Instant>, grace: std::time::Duration) {
    if at.is_none() {
        *at = Some(tokio::time::Instant::now() + grace);
    }
}

/// The session a bridge forwards keys to and output from.
struct Bound {
    sid: String,
    session: Arc<PtySession>,
    sub: Subscription,
    /// Set once the session's output stream closes; see the `RecvError::Closed` arm of `run_bridge`.
    ended: bool,
    /// Whether the session can still put earlier output in front of its history.
    history_open: bool,
}

impl Bound {
    /// Subscribes to `session` at the term's size and restores its screen and history on the client.
    /// Err on send failure; on success also returns the pause state after the restore.
    async fn attach(
        socket: &mut WebSocket,
        services: &ControlServices,
        term_id: &str,
        sid: String,
        session: Arc<PtySession>,
    ) -> Result<(Self, bool), ()> {
        let op_id = services.terms.lock().unwrap().take_op_id(term_id);
        let started = Instant::now();
        apply_term_size(&session, services, term_id);
        let mut sub = session.subscribe();
        let replay = std::mem::take(&mut sub.replay);
        let formatted = session.screen_formatted();
        let current_screen = session.current_screen_marker(&sid);
        let snapshot = started.elapsed();
        let replay_bytes = replay.len();
        let sent =
            send_restore(socket, services, term_id, &sid, current_screen, replay, formatted).await;
        let line = TerminalOpenSent::new(
            op_id,
            &sid,
            replay_bytes,
            snapshot,
            started.elapsed().saturating_sub(snapshot),
            sent.is_ok(),
        );
        services.hub.logs().operation(Side::Server, Duration::ZERO, &line);
        let paused = sent?;
        Ok((
            Self {
                sid,
                session,
                sub,
                ended: false,
                history_open: true,
            },
            paused,
        ))
    }
}

/// Whether keys may be written to the bound session after following the client's selection.
enum Followed {
    Bound,
    /// The selected terminal has no session, so there is nothing to type into.
    Missing,
}

/// Moves the bridge onto the terminal the client selected last, if it is not there yet. A select on
/// the control socket lands in the term registry before the bridge wakes for it, so keys must not be
/// written until this has run. `even_if_same_id` also rebinds when a restart has replaced the session
/// behind an unchanged id. Err on send failure.
async fn follow_selection(
    socket: &mut WebSocket,
    services: &ControlServices,
    term_id: &str,
    bound: &mut Bound,
    paused: &mut bool,
    release_at: &mut Option<tokio::time::Instant>,
    even_if_same_id: bool,
) -> Result<Followed, ()> {
    let sid = services
        .terms
        .lock()
        .unwrap()
        .session_id(term_id)
        .unwrap_or_default();
    if sid == bound.sid && !even_if_same_id {
        return Ok(Followed::Bound);
    }
    if sid.is_empty() {
        return Ok(Followed::Missing);
    }
    let Some(next) = services.sessions.get(&sid).await else {
        return Ok(Followed::Missing);
    };
    if sid == bound.sid && Arc::ptr_eq(&next, &bound.session) {
        // Nothing is sent for this opening, so its id must not be left for a later one.
        services.terms.lock().unwrap().take_op_id(term_id);
        return Ok(Followed::Bound);
    }
    let (next_bound, next_paused) = Bound::attach(socket, services, term_id, sid, next).await?;
    *bound = next_bound;
    *paused = next_paused;
    // The term has a session again, so nothing is waiting to be released.
    *release_at = None;
    Ok(Followed::Bound)
}

/// The main loop: subscribe -> initial restore (raw ring replay + redraw sequence) -> then run
/// live/input/backpressure/heartbeat. Because an owned PTY's attach target can be swapped on a tab switch
/// (term.select), watch for session_id changes via `bind_notify`; on change, re-subscribe to the new PTY
/// and resend scrollback + the current screen.
async fn run_bridge(
    socket: &mut WebSocket,
    term_id: &str,
    sid: String,
    session: Arc<PtySession>,
    services: &ControlServices,
) {
    let (mut bound, mut paused) = match Bound::attach(socket, services, term_id, sid, session).await
    {
        Ok(attached) => attached,
        Err(()) => return,
    };

    let mut heartbeat = tokio::time::interval_at(
        tokio::time::Instant::now() + services.heartbeat,
        services.heartbeat,
    );
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut alive = true;
    // When to let go of a term whose session is gone; see `arm_release`.
    let mut release_at: Option<tokio::time::Instant> = None;
    let release_grace = RELEASE_GRACE.min(services.heartbeat);

    let resume_notify = services
        .terms
        .lock()
        .unwrap()
        .resume_notify(term_id)
        .unwrap_or_else(|| Arc::new(tokio::sync::Notify::new()));
    let bind_notify = services
        .terms
        .lock()
        .unwrap()
        .bind_notify(term_id)
        .unwrap_or_else(|| Arc::new(tokio::sync::Notify::new()));

    loop {
        let release_deadline = release_at;
        tokio::select! {
            // Nothing is waiting to be released unless a deadline is armed, so this arm idles forever.
            _ = async move {
                match release_deadline {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending::<()>().await,
                }
            } => break,
            _ = heartbeat.tick() => {
                // A restart swaps the PTY without changing the session id, so `bind_notify` stays
                // quiet. The reconnect notice normally brings the client back at once; this is the
                // backstop for a client that missed it, so an ended term is never stuck for good.
                // Checked whatever state the bridge is in: the stream closing is the usual way a
                // replacement is noticed, but a descendant holding the pty slave open can keep the
                // reader — and so the stream — alive indefinitely, and this is the only other path.
                //
                // Read from the term rather than the local copy: the client may have selected another
                // terminal since, and judging a closed terminal by the sid this bridge happens to hold
                // would drop a socket that is about to be rebound.
                let current_sid = services
                    .terms
                    .lock()
                    .unwrap()
                    .session_id(term_id)
                    .unwrap_or_default();
                {
                    // An empty binding means the term itself is gone — `term.close` took its entry —
                    // and reaches the release path below, since no session is registered under "".
                    match services.sessions.get(&current_sid).await {
                        // Out of the registry: the terminal was closed, not restarted. Released after
                        // the grace rather than at once, because closing the terminal on screen removes
                        // it before the client's `term.select` for the next one arrives — dropping the
                        // socket in that gap is the reconnect-and-replay this bridge stays open to
                        // avoid.
                        None => arm_release(&mut release_at, release_grace),
                        Some(current) if !Arc::ptr_eq(&current, &bound.session) => {
                            release_at = None;
                            match Bound::attach(socket, services, term_id, current_sid, current).await {
                                Ok((next_bound, next_paused)) => {
                                    bound = next_bound;
                                    paused = next_paused;
                                }
                                Err(()) => break,
                            }
                        }
                        Some(_) => release_at = None,
                    }
                }
                if !alive {
                    break;
                }
                alive = false;
                if socket.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
            // Always drain live output (even while paused, drain and discard = never stall the PTY itself).
            live = bound.sub.receiver.recv(), if !bound.ended => match live {
                Ok(chunk) => {
                    if paused {
                        // Discard while paused. On resume, resend the current screen to reconcile (the
                        // resume branch below).
                        continue;
                    }
                    let units = utf16_units(&chunk);
                    if socket.send(Message::Binary(chunk.to_vec())).await.is_err() {
                        break;
                    }
                    paused = services.terms.lock().unwrap().on_sent(term_id, units);
                }
                // A lagging subscriber's drop -> recover automatically by re-subscribing and resending
                // the current screen (redraw sequence). Take a receiver-only resubscribe: the raw
                // replay is not resent here (it would duplicate scrollback the client holds), so cloning
                // the full unbounded history via subscribe() would be pure waste under the lock.
                Err(RecvError::Lagged(_)) => {
                    bound.sub.receiver = bound.session.resubscribe();
                    if !paused {
                        let formatted = bound.session.screen_formatted();
                        if !formatted.is_empty() {
                            let units = utf16_units(&formatted);
                            if socket.send(Message::Binary(formatted)).await.is_err() {
                                break;
                            }
                            paused = services.terms.lock().unwrap().on_sent(term_id, units);
                        }
                    }
                }
                // The session behind this term is gone. Hold the socket either way: closing it sends the
                // client into a reconnect loop that blanks the pane and re-replays the whole scrollback,
                // even when the user is simply switching to another terminal — the `term.select` that
                // follows rebinds this bridge in place. Staying attached also keeps the last screen
                // readable and lets a restart hand this term a live PTY again. A bridge whose session
                // really is gone for good — out of the registry — is released once the grace runs out.
                // A terminal whose process ended on its own closes its stream too and stays registered,
                // so the stream closing cannot be the signal on its own.
                Err(RecvError::Closed) => {
                    bound.ended = true;
                    let current_sid = services
                        .terms
                        .lock()
                        .unwrap()
                        .session_id(term_id)
                        .unwrap_or_default();
                    if services.sessions.get(&current_sid).await.is_none() {
                        arm_release(&mut release_at, release_grace);
                    }
                }
            },
            // Output from before a restart was put in front of the history: replay it all again so the
            // client's scrollback holds it.
            replaced = bound.sub.history_replaced.changed(), if bound.history_open => {
                if replaced.is_err() {
                    bound.history_open = false;
                    continue;
                }
                let (sid, session) = (bound.sid.clone(), Arc::clone(&bound.session));
                match Bound::attach(socket, services, term_id, sid, session).await {
                    Ok((next_bound, next_paused)) => {
                        bound = next_bound;
                        paused = next_paused;
                    }
                    Err(()) => break,
                }
            }
            // ack has progressed to the low watermark and a resume was signaled -> re-read shared state.
            // On resume, resend the current screen to recover the output discarded while paused (screen
            // reconciliation).
            _ = resume_notify.notified() => {
                let now_paused = services.terms.lock().unwrap().is_paused(term_id);
                if paused && !now_paused {
                    let formatted = bound.session.screen_formatted();
                    if !formatted.is_empty() {
                        let units = utf16_units(&formatted);
                        if socket.send(Message::Binary(formatted)).await.is_err() {
                            break;
                        }
                        paused = services.terms.lock().unwrap().on_sent(term_id, units);
                        continue;
                    }
                }
                paused = now_paused;
            }
            // A tab switch (term.select) swapped the attach-target sid. Re-selecting the same id after a
            // restart is the user asking for the new session back, so that rebinds too instead of
            // waiting out the heartbeat.
            _ = bind_notify.notified() => {
                if follow_selection(socket, services, term_id, &mut bound, &mut paused, &mut release_at, true)
                    .await
                    .is_err()
                {
                    break;
                }
            }
            incoming = socket.recv() => {
                let keys = match incoming {
                    Some(Ok(Message::Binary(frame))) => {
                        alive = true;
                        if let Some((sid, op_id)) = selection_in(&frame, term_id) {
                            if !record_selection(services, term_id, &sid, op_id.as_deref()) {
                                break;
                            }
                            if follow_selection(socket, services, term_id, &mut bound, &mut paused, &mut release_at, true)
                                .await
                                .is_err()
                            {
                                break;
                            }
                            continue;
                        }
                        frame
                    }
                    // The frame type the client actually sends for keystrokes.
                    Some(Ok(Message::Text(text))) => {
                        alive = true;
                        text.into_bytes()
                    }
                    Some(Ok(Message::Pong(_))) => {
                        alive = true;
                        continue;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => continue,
                    Some(Err(_)) => break,
                };
                match follow_selection(socket, services, term_id, &mut bound, &mut paused, &mut release_at, false).await {
                    Err(()) => break,
                    Ok(Followed::Missing) => {
                        tracing::debug!("zashiki-server: {term_id} の選択先が無いため入力を破棄しました");
                    }
                    // Nothing to type into once the session has ended, and a pty master whose child is
                    // gone answers a write with EIO. Dropping the keystroke keeps the bridge alive:
                    // ending it here is what put the client in a reconnect loop, and latching `ended`
                    // on a write error would be a state whose exit condition is stricter than its
                    // entry. The stream closing is what marks a session ended — which can lag the
                    // child's death by a poll, so a failure here is logged rather than lost.
                    Ok(Followed::Bound) => {
                        if !bound.ended {
                            note_dead_pty(term_id, &bound.session, &keys);
                        }
                    }
                }
            }
        }
    }
    // The PTY itself is shared with other subscribers/the poller, so we do not kill it here.
    // The subscribe/receiver are released when sub is dropped. Stopping the PtySession is
    // SessionRegistry::remove's job.
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::control::{ConfigView, ControlHub, HEARTBEAT_INTERVAL};
    use crate::pty_host::PtyConfig;
    use crate::session_registry::SessionRegistry;
    use crate::status_poller::StateSnapshot;
    use crate::term_registry::{TermEntry, TermRegistry};
    use portable_pty::CommandBuilder;
    use std::collections::BTreeMap;
    use std::sync::Mutex;
    use std::time::Duration;

    fn empty_snapshot() -> StateSnapshot {
        StateSnapshot {
            sessions: Vec::new(),
            orgs: Vec::new(),
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
        }
    }

    fn sh_cfg(script: &str) -> PtyConfig {
        let mut cmd = CommandBuilder::new("sh");
        cmd.arg("-c");
        cmd.arg(script);
        cmd.env("TERM", "xterm-256color");
        PtyConfig::new(cmd)
    }

    pub(crate) fn cat_cfg() -> PtyConfig {
        let mut cmd = CommandBuilder::new("sh");
        cmd.arg("-c");
        cmd.arg("cat");
        cmd.env("TERM", "xterm-256color");
        PtyConfig::new(cmd)
    }

    /// cat with tty ECHO disabled (stops immediate echo of input so only cat's stdout is the output
    /// source). Used in the scrollback replay test to decide "output has fully drained" deterministically.
    fn noecho_cat_cfg() -> PtyConfig {
        let mut cmd = CommandBuilder::new("sh");
        cmd.arg("-c");
        cmd.arg("stty -echo; cat");
        cmd.env("TERM", "xterm-256color");
        PtyConfig::new(cmd)
    }

    /// Build services holding a term.open'd term and an owned PTY started for that session_id.
    pub(crate) async fn services_with_pty(term_id: &str, session_id: &str, cfg: PtyConfig) -> ControlServices {
        services_with_pty_sized(term_id, session_id, cfg, 80, 24).await
    }

    /// TermEntry-size variant of `services_with_pty` (verifies real-size reflection on attach).
    async fn services_with_pty_sized(
        term_id: &str,
        session_id: &str,
        cfg: PtyConfig,
        cols: u32,
        rows: u32,
    ) -> ControlServices {
        let (refresh, rx) = tokio::sync::mpsc::channel(8);
        drop(rx);
        let sessions = Arc::new(SessionRegistry::new());
        sessions.create(session_id.to_string(), cfg).await.unwrap();
        let terms = Arc::new(Mutex::new(TermRegistry::new()));
        terms
            .lock()
            .unwrap()
            .commit(TermEntry::new(term_id.to_string(), session_id.to_string(), cols, rows));
        ControlServices {
            hub: ControlHub::new(ConfigView::default(), vec![], empty_snapshot()),
            refresh,
            repos: crate::repos::shared_repos(vec![], Default::default(), Default::default()),
            launch_claude: false,
            terms,
            sessions,
            hook_events: Arc::new(crate::hook_event_store::HookEventStore::new()),
            session_models: Arc::new(crate::session_model_store::SessionModelStore::new()),
            projects: Arc::new(crate::claude_projects::ClaudeProjectsAdapter::new(std::env::temp_dir())),
            github_details: Arc::default(),
            page_details: Arc::default(),
            heartbeat: HEARTBEAT_INTERVAL,
            notify_mode: crate::hooks::NotifyMode::Web,
            notify_history: true,
            mac_notify: std::sync::Arc::new(|_| {}),
            config_path: None,
            claude_settings: None,
            app_version: None,
        }
    }

    /// Minimal router wiring attach_owned_term to a real WS without going through build_router (token
    /// verification is out of scope).
    fn router(services: ControlServices) -> axum::Router {
        use axum::extract::{Path, State, WebSocketUpgrade};
        use axum::routing::get;
        axum::Router::new()
            .route(
                "/ws/term/:term_id",
                get(
                    |ws: WebSocketUpgrade,
                     Path(term_id): Path<String>,
                     State(services): State<ControlServices>| async move {
                        ws.on_upgrade(move |socket| attach_owned_term(socket, term_id, services))
                    },
                ),
            )
            .with_state(services)
    }

    async fn serve(services: ControlServices) -> u16 {
        let app = router(services);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        port
    }

    type Ws = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    async fn connect_term(port: u16, term_id: &str) -> Ws {
        let url = format!("ws://127.0.0.1:{port}/ws/term/{term_id}");
        tokio_tungstenite::connect_async(&url).await.unwrap().0
    }

    /// Read and accumulate until binary containing `needle` arrives (or timeout).
    async fn recv_until(ws: &mut Ws, needle: &str, timeout_ms: u64) -> String {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let mut acc: Vec<u8> = Vec::new();
        let fut = async {
            while !String::from_utf8_lossy(&acc).contains(needle) {
                match ws.next().await {
                    Some(Ok(TMsg::Binary(b))) => acc.extend_from_slice(&b),
                    Some(Ok(_)) => continue,
                    _ => break,
                }
            }
        };
        let _ = tokio::time::timeout(Duration::from_millis(timeout_ms), fut).await;
        String::from_utf8_lossy(&acc).into_owned()
    }

    #[tokio::test]
    async fn input_is_echoed_back_over_ws() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        ws.send(TMsg::Binary("ping-42\n".into())).await.unwrap();
        let seen = recv_until(&mut ws, "ping-42", 3000).await;
        assert!(seen.contains("ping-42"), "input not echoed to WS: {seen:?}");
    }

    /// A term whose session is torn down stays attached rather than being closed. Closing it would put
    /// the client into a reconnect loop that re-replays the same screen; staying keeps that screen
    /// readable until a restart hands the term a live PTY.
    #[tokio::test]
    async fn session_teardown_leaves_the_term_attached() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        let sessions = services.sessions.clone();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        ws.send(TMsg::Binary("before\n".into())).await.unwrap();
        let _ = recv_until(&mut ws, "before", 3000).await;

        tokio::task::spawn_blocking(move || session.shutdown())
            .await
            .unwrap();

        // Typing into the frozen pane must not end the bridge: the pty master answers with EIO, and
        // breaking here would reopen the reconnect loop. Text is the frame the client sends for
        // keystrokes, so that is what this has to exercise.
        ws.send(TMsg::Text("after-end\n".into())).await.unwrap();
        ws.send(TMsg::Binary("after-end-binary\n".into()))
            .await
            .unwrap();
        let after = recv_until(&mut ws, "never-sent", 500).await;
        assert!(!after.contains("never-sent"));

        // Still attached from the server's side: rebinding to a live session resumes output, which it
        // could not do if the bridge had gone away.
        sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        tokio::time::sleep(Duration::from_millis(150)).await;
        ws.send(TMsg::Binary("on-two\n".into())).await.unwrap();
        assert!(
            recv_until(&mut ws, "on-two", 3000).await.contains("on-two"),
            "the bridge should have survived the input sent while ended"
        );
    }

    #[tokio::test]
    async fn missing_term_closes_4404() {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        // A termId that was not term.open'd gets close(4404) on the first frame.
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let port = serve(services).await;
        let mut ws = connect_term(port, "nope").await;
        match ws.next().await.expect("frame").expect("ws ok") {
            TMsg::Close(Some(frame)) => assert_eq!(u16::from(frame.code), 4404),
            other => panic!("expected close 4404, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn second_attach_closes_4409() {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let port = serve(services).await;
        let _first = connect_term(port, "t1").await;
        // Wait until the first attach calls mark_attached.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let mut second = connect_term(port, "t1").await;
        match second.next().await.expect("frame").expect("ws ok") {
            TMsg::Close(Some(frame)) => assert_eq!(u16::from(frame.code), 4409),
            other => panic!("expected close 4409, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn initial_replay_sends_screen_restore_sequence() {
        // Draw characters on the screen beforehand -> on first attach they are restored via the redraw
        // sequence (screen_formatted).
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        session.write_input(b"HELLO-REPLAY\n").unwrap();
        // Wait until the output is reflected in the vt100 screen.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(session.screen_contents().contains("HELLO-REPLAY"));

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        // The first frame contains the redraw sequence and visible characters arrive (redraw sequence,
        // not raw replay).
        let seen = recv_until(&mut ws, "HELLO-REPLAY", 3000).await;
        assert!(
            seen.contains("HELLO-REPLAY"),
            "initial screen restore missing: {seen:?}"
        );
    }

    #[tokio::test]
    async fn initial_restore_leaves_alternate_screen_before_replay() {
        // A previous terminal's leaked alternate screen on the shared xterm would make the raw replay
        // rebuild into a buffer that has no scrollback; the restore must exit it before the replay so
        // history and wheel scrolling survive (#308).
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        session.write_input(b"HELLO-REPLAY\n").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let seen = recv_until(&mut ws, "HELLO-REPLAY", 3000).await;
        let exit_alt = seen
            .find("\u{1b}[?1049l")
            .expect("restore must leave the alternate screen");
        let replay = seen.find("HELLO-REPLAY").unwrap();
        assert!(
            exit_alt < replay,
            "alt-screen exit must precede the replay: {seen:?}"
        );
    }

    #[tokio::test]
    async fn initial_replay_restores_scrollback_history() {
        // Past output that scrolled off the current screen (scrollback) arrives via raw ring replay on
        // first attach. The vt100 parser keeps 0 scrollback rows, so screen_formatted() only shows the
        // current screen; without also sending the raw replay, scrollback would be empty after a restart
        // or tab reopen and you could not scroll.
        //
        // Disable tty ECHO so only cat's stdout is the output source, and then wait until "the ring stops
        // growing" to capture cat's drain completion deterministically. Attaching without waiting for
        // this lets cat's delayed stdout arrive as live after subscribe, so the marker could sneak in
        // even without the raw replay and produce a false negative.
        let services = services_with_pty("t1", "sess-1", noecho_cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        // Draw a unique marker first, then stream over 24 lines to push it off the current screen.
        session.write_input(b"SCROLLBACK-MARKER\n").unwrap();
        for i in 0..60 {
            session
                .write_input(format!("filler-{i}\n").as_bytes())
                .unwrap();
        }
        // Wait until the ring contains filler-59 and does not grow for one polling interval (= cat has
        // fully drained and no more live output follows). Peek at the ring snapshot via subscribe().replay.
        let mut prev_len = 0usize;
        for _ in 0..300 {
            let snap = session.subscribe().replay;
            let s = String::from_utf8_lossy(&snap);
            if s.contains("filler-59") && snap.len() == prev_len {
                break;
            }
            prev_len = snap.len();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            session.screen_contents().contains("filler-59"),
            "output not flushed: last line not on screen"
        );
        assert!(
            !session.screen_contents().contains("SCROLLBACK-MARKER"),
            "marker must have scrolled off current screen"
        );
        // The current screen's redraw sequence alone has no marker (= unrecoverable without the raw
        // replay).
        let formatted = String::from_utf8_lossy(&session.screen_formatted()).into_owned();
        assert!(
            !formatted.contains("SCROLLBACK-MARKER"),
            "formatted screen unexpectedly contains scrolled-off marker: {formatted:?}"
        );

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let seen = recv_until(&mut ws, "SCROLLBACK-MARKER", 3000).await;
        assert!(
            seen.contains("SCROLLBACK-MARKER"),
            "scrollback history not replayed on attach: {seen:?}"
        );
    }

    #[tokio::test]
    async fn initial_restore_starts_by_clearing_stale_scrollback() {
        // B2: the restore stream is self-contained. It begins by erasing the client's screen and
        // scrollback (CSI 3 J) so a previous session's leftover scrollback in the shared xterm cannot
        // linger or race with the replay; the raw replay then rebuilds this session's history. This is
        // why the client no longer clears the terminal itself on a tab switch.
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        session.write_input(b"HELLO-CLEAR\n").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(session.screen_contents().contains("HELLO-CLEAR"));

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let seen = recv_until(&mut ws, "HELLO-CLEAR", 3000).await;
        let clear = seen
            .find("\u{1b}[3J")
            .expect("restore must begin by erasing scrollback (CSI 3 J)");
        let content = seen.find("HELLO-CLEAR").expect("restored content missing");
        assert!(
            clear < content,
            "scrollback clear must precede restored content: {seen:?}"
        );
    }

    #[tokio::test]
    async fn restore_opens_with_the_current_screen_in_a_frame_of_its_own() {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        session.write_input(b"HELLO-NOW\n").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let expected_screen = session.current_screen_marker("sess-1").unwrap();

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let first = match ws.next().await.expect("frame").expect("ws ok") {
            TMsg::Binary(b) => b.to_vec(),
            other => panic!("expected the restore, got {other:?}"),
        };
        let mut expected = RESTORE_CLEAR_PREFIX.to_vec();
        expected.extend_from_slice(&expected_screen);
        assert_eq!(first, expected, "{:?}", String::from_utf8_lossy(&first));
        let rest = recv_until(&mut ws, "\u{1b}]7790;end;sess-1\u{7}", 3000).await;
        assert!(rest.contains("HELLO-NOW"), "the replay follows: {rest:?}");
    }

    #[tokio::test]
    async fn initial_restore_ends_the_replay_before_redrawing_the_screen() {
        // The replay is rebuilt at the sizes its output was written at; the client returns to its own
        // size on the end marker, which must come after the replayed output so the redraw lands there.
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        session.write_input(b"HELLO-END\n").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;

        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let seen = recv_until(&mut ws, "\u{1b}]7790;end;sess-1\u{7}", 3000).await;
        let end = seen
            .find("\u{1b}]7790;end;sess-1\u{7}")
            .expect("restore must end the replay, naming the terminal replayed");
        let replayed = seen.find("HELLO-END").expect("replayed output missing");
        assert!(replayed < end, "end marker must follow the replay: {seen:?}");
    }

    #[tokio::test]
    async fn a_view_attached_before_earlier_output_is_restored_replays_it() {
        const ID: &str = "0e455e66-55ea-4d4a-aa44-59940f422495";
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(format!("{ID}.out")), "EARLIER-RUN\r\n").unwrap();
        let mut cfg = sh_cfg("printf 'a plain shell\\n'; sleep 30");
        cfg.saved_output = crate::saved_output::SavedOutput::new(dir.path(), ID);
        let services = services_with_pty("t1", ID, cfg).await;
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let seen = recv_until(&mut ws, "EARLIER-RUN", 6000).await;
        let restart = seen
            .rfind(std::str::from_utf8(RESTORE_CLEAR_PREFIX).unwrap())
            .expect("a restore");
        assert!(seen[restart..].contains("EARLIER-RUN"), "{seen:?}");
    }

    #[tokio::test]
    async fn resize_owned_term_updates_pty_screen_size() {
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        assert_eq!(session.screen_size(), (24, 80));
        resize_owned_term(&services, "t1", 100, 40).await;
        assert_eq!(session.screen_size(), (40, 100));
        // An unregistered termId is a no-op (does not panic).
        resize_owned_term(&services, "nope", 10, 10).await;
    }

    /// Deterministically verify the core of Lagged recovery (the redraw sequence resent on re-subscribe
    /// restores the latest screen). A real broadcast's Lagged firing is unstable, depending on chunk
    /// granularity and reader timing, so this focuses on the correctness of the recovery payload (the
    /// `screen_formatted()` sent by `run_bridge`'s Lagged and resume branches). The property that the
    /// live path survives crossing a Lagged reduces to the correctness of this payload.
    #[tokio::test]
    async fn recovery_redraw_reconstructs_current_screen() {
        let session = PtySession::spawn(cat_cfg()).unwrap();
        // Draw multiple lines + decoration (underline SGR) on the screen, then check they are restored
        // via the redraw sequence.
        session.write_input(b"line-one\n").unwrap();
        session.write_input(b"\x1b[4mUNDERLINED-FINAL\x1b[0m\n").unwrap();
        for _ in 0..100 {
            if session.screen_contents().contains("UNDERLINED-FINAL") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(session.screen_contents().contains("UNDERLINED-FINAL"));

        // Recovery procedure: take the current screen's redraw sequence and feed it to a fresh vt100
        // parser to reproduce the current screen.
        let formatted = session.screen_formatted();
        assert!(!formatted.is_empty(), "redraw sequence must be non-empty");
        let mut replay = vt100::Parser::new(24, 80, 0);
        replay.process(&formatted);
        assert!(
            replay.screen().contents().contains("UNDERLINED-FINAL"),
            "recovered screen missing final content: {:?}",
            replay.screen().contents()
        );
        // Unlike the raw replay, the start is not corrupted mid-escape-sequence = the cursor position
        // also matches.
        assert_eq!(
            replay.screen().cursor_position(),
            session.cursor_position(),
            "redraw must restore cursor position"
        );
    }

    /// Attaching an owned term.open with no cockpitTerminalId (unbound = empty session_id) does not close
    /// immediately; after a term.select-equivalent bind (rebind_session), it connects to the PTY and echo
    /// flows.
    #[tokio::test]
    async fn attach_unbound_then_bind_streams_pty() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        // Register an unbound term (session_id=""). The PTY exists at sess-1 but is unbound.
        let services = services_with_pty("t1", "", cat_cfg()).await;
        services
            .sessions
            .create("sess-1".to_string(), cat_cfg())
            .await
            .unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        // Unbound right after attach. Not closed even after a short wait (no 4404/1011 arrives).
        tokio::time::sleep(Duration::from_millis(200)).await;
        // Bind via a control-equivalent term.select.
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-1"));

        // After binding, input echo flows (= connected to the real PTY).
        ws.send(TMsg::Binary("bound-echo\n".into())).await.unwrap();
        let seen = recv_until(&mut ws, "bound-echo", 3000).await;
        assert!(seen.contains("bound-echo"), "bind 後に PTY へ繋がらない: {seen:?}");
    }

    /// Owned tab switch: rebinding to a different sid during attach re-subscribes to the new PTY and the
    /// new PTY's input echo flows (swapping one PTY = one window).
    #[tokio::test]
    async fn rebind_reattaches_to_new_pty() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        // Initially connected to sess-1.
        ws.send(TMsg::Binary("on-one\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "on-one", 3000).await.contains("on-one"));

        // Swap to sess-2 -> run_bridge re-subscribes via bind_notify.
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        tokio::time::sleep(Duration::from_millis(150)).await;

        // Subsequent input is echoed by sess-2 (a different PTY). Both PTYs are `cat` so the content
        // matches, but the new marker arriving = confirmation that we stay bidirectionally connected to
        // the PTY after the switch.
        ws.send(TMsg::Binary("on-two\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "on-two", 3000).await.contains("on-two"));
    }

    /// The case #416 is about: the terminal's own process ends, nobody tears it down, and the user
    /// types into the frozen pane. The bridge must hold — a write to the dead master fails with EIO,
    /// and breaking there is what put the client in a reconnect loop.
    #[tokio::test]
    async fn a_terminal_that_ends_on_its_own_keeps_its_term_attached() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", sh_cfg("exit 0")).await;
        let sessions = services.sessions.clone();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        tokio::time::sleep(Duration::from_millis(200)).await;

        ws.send(TMsg::Text("into-the-void\n".into())).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;

        // Still attached: a restart can hand this term a live PTY again.
        sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        tokio::time::sleep(Duration::from_millis(150)).await;
        ws.send(TMsg::Text("alive-again\n".into())).await.unwrap();
        assert!(
            recv_until(&mut ws, "alive-again", 3000)
                .await
                .contains("alive-again"),
            "the bridge should have survived input sent to a terminal that ended on its own"
        );
    }

    /// And it survives past the grace that releases a closed terminal: an ended terminal stays
    /// registered so a restart can reach it, and letting go would put the client into the very
    /// blank-and-replay loop the bridge stays attached to avoid.
    #[tokio::test]
    async fn a_terminal_that_ends_on_its_own_outlasts_the_release_grace() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let mut services = services_with_pty("t1", "sess-1", sh_cfg("exit 0")).await;
        // Long enough that only the release grace could end this bridge.
        services.heartbeat = Duration::from_secs(600);
        let sessions = services.sessions.clone();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        // The poller asking closes the stream of a session whose child is gone.
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(sessions.get("sess-1").await.unwrap().has_exited());
        tokio::time::sleep(RELEASE_GRACE + Duration::from_millis(500)).await;

        sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        tokio::time::sleep(Duration::from_millis(150)).await;
        ws.send(TMsg::Text("alive-again\n".into())).await.unwrap();
        assert!(
            recv_until(&mut ws, "alive-again", 3000)
                .await
                .contains("alive-again"),
            "the bridge should not have been released while its terminal was still registered"
        );
    }

    /// Closing the terminal on screen and switching to another must not drop the socket: the client
    /// would blank the pane and replay the whole scrollback on reconnect, for what is just a switch.
    #[tokio::test]
    async fn closing_the_shown_terminal_keeps_the_socket_for_the_next_one() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let sessions = services.sessions.clone();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        ws.send(TMsg::Text("on-one\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "on-one", 3000).await.contains("on-one"));

        // The shown terminal is closed, and the client selects another one on the same term.
        sessions.remove("sess-1").await;
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));

        // The rebind is asynchronous, so keep offering input until the new session answers.
        let mut echoed = false;
        for _ in 0..20 {
            ws.send(TMsg::Text("on-two\n".into())).await.unwrap();
            if recv_until(&mut ws, "on-two", 250).await.contains("on-two") {
                echoed = true;
                break;
            }
        }
        assert!(
            echoed,
            "the same socket should carry the newly selected terminal"
        );
    }

    /// A terminal removed from the registry is gone for good, so the bridge lets go rather than holding
    /// the socket and that session's scrollback forever.
    #[tokio::test]
    async fn removing_the_bound_session_releases_the_bridge() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        // The stream closing does not end the bridge on its own, because the same thing happens when
        // the user merely switches terminals. Shortened here so the test does not wait out a
        // production tick.
        let mut services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services.heartbeat = Duration::from_millis(50);
        let sessions = services.sessions.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        ws.send(TMsg::Binary("hello\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "hello", 3000).await.contains("hello"));

        sessions.remove("sess-1").await;

        // The socket closes on its own once the heartbeat sees the session is gone.
        use futures_util::StreamExt;
        let closed = tokio::time::timeout(Duration::from_millis(3000), async {
            loop {
                match ws.next().await {
                    Some(Ok(_)) => continue,
                    _ => return true,
                }
            }
        })
        .await;
        assert_eq!(closed, Ok(true), "the bridge should release the socket");
    }

    /// And it lets go on its own grace rather than on the heartbeat: waiting for a tick would leave the
    /// pane rendering a dead screen and swallowing input for up to a minute of production interval.
    #[tokio::test]
    async fn a_removed_session_releases_the_bridge_without_waiting_for_a_heartbeat() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let mut services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services.heartbeat = Duration::from_secs(600);
        let sessions = services.sessions.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        ws.send(TMsg::Binary("hello\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "hello", 3000).await.contains("hello"));

        sessions.remove("sess-1").await;

        use futures_util::StreamExt;
        let closed = tokio::time::timeout(RELEASE_GRACE + Duration::from_millis(2000), async {
            loop {
                match ws.next().await {
                    Some(Ok(_)) => continue,
                    _ => return true,
                }
            }
        })
        .await;
        assert_eq!(closed, Ok(true), "the bridge should not wait for a heartbeat");
    }

    /// The client reuses one term slot for every Cockpit Terminal, so switching away from one that
    /// ended must restore live output. Otherwise closing a terminal silences the one selected next.
    #[tokio::test]
    async fn rebind_after_the_bound_session_ended_restores_output() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let first = services.sessions.get("sess-1").await.unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        ws.send(TMsg::Binary("on-one\n".into())).await.unwrap();
        assert!(recv_until(&mut ws, "on-one", 3000).await.contains("on-one"));

        // The bound session ends, then the client selects another terminal on the same term.
        tokio::task::spawn_blocking(move || first.shutdown())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        tokio::time::sleep(Duration::from_millis(150)).await;

        ws.send(TMsg::Binary("on-two\n".into())).await.unwrap();
        assert!(
            recv_until(&mut ws, "on-two", 3000).await.contains("on-two"),
            "output from the newly bound session should reach the client"
        );
    }

    /// Attaching a term with a TermEntry real size (120x40) resizes the PTY from its startup 80x24 to the
    /// TermEntry size (no resize message needed).
    #[tokio::test]
    async fn attach_resizes_pty_to_term_entry_size() {
        let services = services_with_pty_sized("t1", "sess-1", cat_cfg(), 120, 40).await;
        let session = services.sessions.get("sess-1").await.unwrap();
        assert_eq!(session.screen_size(), (24, 80));
        let port = serve(services).await;
        let mut _ws = connect_term(port, "t1").await;
        for _ in 0..100 {
            if session.screen_size() == (40, 120) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(
            session.screen_size(),
            (40, 120),
            "attach で PTY が TermEntry サイズ(120x40)へ resize されない"
        );
    }

    /// Attach an unbound term -> after binding via rebind_session, the bind-target PTY is resized to the
    /// TermEntry size.
    #[tokio::test]
    async fn bind_resizes_new_pty_to_term_entry_size() {
        let services = services_with_pty_sized("t1", "", cat_cfg(), 120, 40).await;
        services
            .sessions
            .create("sess-1".to_string(), cat_cfg())
            .await
            .unwrap();
        let session = services.sessions.get("sess-1").await.unwrap();
        assert_eq!(session.screen_size(), (24, 80));
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut _ws = connect_term(port, "t1").await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-1"));
        for _ in 0..100 {
            if session.screen_size() == (40, 120) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(
            session.screen_size(),
            (40, 120),
            "bind 後に PTY が TermEntry サイズ(120x40)へ resize されない"
        );
    }

    /// Swapping to a different sid during attach also aligns the swap-target PTY to the TermEntry size
    /// (size stays consistent after a tab switch).
    #[tokio::test]
    async fn rebind_resizes_switched_pty_to_term_entry_size() {
        let services = services_with_pty_sized("t1", "sess-1", cat_cfg(), 120, 40).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let session2 = services.sessions.get("sess-2").await.unwrap();
        assert_eq!(session2.screen_size(), (24, 80));
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut _ws = connect_term(port, "t1").await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(terms.lock().unwrap().rebind_session("t1", "sess-2"));
        for _ in 0..100 {
            if session2.screen_size() == (40, 120) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(
            session2.screen_size(),
            (40, 120),
            "張り替え先 PTY が TermEntry サイズ(120x40)へ resize されない"
        );
    }

    fn select_frame(term_id: &str, sid: &str) -> tokio_tungstenite::tungstenite::Message {
        let json =
            serde_json::json!({"t": "term.select", "termId": term_id, "cockpitTerminalId": sid});
        tokio_tungstenite::tungstenite::Message::Binary(json.to_string().into_bytes())
    }

    fn history(session: &PtySession) -> String {
        String::from_utf8_lossy(&session.subscribe().replay).into_owned()
    }

    /// Waits until `marker` shows up in `to`'s output, then checks it never reached `not_to`.
    async fn assert_routed(marker: &str, to: &PtySession, not_to: &PtySession) {
        for _ in 0..100 {
            if history(to).contains(marker) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            history(to).contains(marker),
            "{marker} did not reach the selected terminal"
        );
        assert!(
            !history(not_to).contains(marker),
            "{marker} reached the terminal being left"
        );
    }

    /// A select sent on the term socket orders against the keys around it, so keys typed right after
    /// switching cannot overtake the switch the way they can across two sockets.
    #[tokio::test]
    async fn keys_sent_right_after_a_select_on_the_term_socket_reach_the_selected_terminal() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let one = services.sessions.get("sess-1").await.unwrap();
        let two = services.sessions.get("sess-2").await.unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        ws.send(select_frame("t1", "sess-2")).await.unwrap();
        ws.send(TMsg::Text("to-two\n".into())).await.unwrap();
        assert_routed("to-two", &two, &one).await;
        assert!(
            !history(&two).contains("term.select"),
            "the select must not be typed"
        );
        assert_eq!(
            terms.lock().unwrap().session_id("t1").as_deref(),
            Some("sess-2")
        );

        ws.send(select_frame("t1", "sess-1")).await.unwrap();
        ws.send(TMsg::Text("back-to-one\n".into())).await.unwrap();
        assert_routed("back-to-one", &one, &two).await;
    }

    /// Opening a terminal is one line in operations.log, under the id the client's select carried.
    #[tokio::test]
    async fn a_switch_is_logged_once_under_the_clients_id() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let dir = tempfile::tempdir().unwrap();
        let (logs, guards) =
            crate::logging::open_side_logs(dir.path(), Default::default(), None, None);
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services.sessions.create("sess-2".to_string(), cat_cfg()).await.unwrap();
        services.hub.set_logs(logs);
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        for (session, op_id) in [("sess-2", "op-2"), ("sess-2", "op-same"), ("sess-1", "op-1")] {
            let select = serde_json::json!({
                "t": "term.select", "termId": "t1", "cockpitTerminalId": session, "opId": op_id,
            });
            ws.send(TMsg::Binary(select.to_string().into_bytes())).await.unwrap();
        }
        let logged = || std::fs::read_to_string(dir.path().join("operations.log")).unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !logged().contains("op-1") {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the last switch is logged");
        drop(guards);

        let lines: Vec<serde_json::Value> =
            logged().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let opened: Vec<_> = lines
            .iter()
            .map(|l| (l["cockpitTerminalId"].as_str().unwrap(), l["opId"].as_str()))
            .collect();
        assert_eq!(
            opened,
            [("sess-1", None), ("sess-2", Some("op-2")), ("sess-1", Some("op-1"))],
            "a select of the terminal already attached sends nothing, so it is not logged"
        );
        assert!(terms.lock().unwrap().take_op_id("t1").is_none());
    }

    /// The select on the control socket has landed and the key is already waiting when the bridge next
    /// looks: the key still goes to the selected terminal. The bridge is held on the term registry while
    /// output it is forwarding is being accounted, so both are pending at once; which one it then
    /// takes first is up to `select!`, hence the repetition.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[allow(clippy::await_holding_lock)]
    async fn keys_arriving_while_the_bridge_rebinds_reach_the_selected_terminal() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .sessions
            .create("sess-2".to_string(), cat_cfg())
            .await
            .unwrap();
        let one = services.sessions.get("sess-1").await.unwrap();
        let two = services.sessions.get("sess-2").await.unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        tokio::time::sleep(Duration::from_millis(200)).await;

        for i in 0..20 {
            let (sid, from, to) = if i % 2 == 0 {
                ("sess-2", &one, &two)
            } else {
                ("sess-1", &two, &one)
            };
            let held = terms.lock().unwrap();
            from.write_input(format!("busy-{i}\n").as_bytes()).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            let mut held = held;
            assert!(held.rebind_session("t1", sid));
            let marker = format!("key-{i}-");
            ws.send(TMsg::Text(format!("{marker}\n"))).await.unwrap();
            std::thread::sleep(Duration::from_millis(100));
            drop(held);
            assert_routed(&marker, to, from).await;
        }
    }

    /// Keys selected for a terminal that no longer exists are dropped rather than typed into the one
    /// being left.
    #[tokio::test]
    async fn keys_for_a_selected_terminal_that_is_gone_are_dropped() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let one = services.sessions.get("sess-1").await.unwrap();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        ws.send(select_frame("t1", "sess-gone")).await.unwrap();
        ws.send(TMsg::Text("lost-key\n".into())).await.unwrap();
        ws.send(select_frame("t1", "sess-1")).await.unwrap();
        ws.send(TMsg::Text("kept-key\n".into())).await.unwrap();
        for _ in 0..100 {
            if history(&one).contains("kept-key") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(history(&one).contains("kept-key"));
        assert!(!history(&one).contains("lost-key"));
    }

    /// A term opened before any terminal was selected is bound by a select on its own socket, too.
    #[tokio::test]
    async fn attach_unbound_then_select_on_the_term_socket_streams_pty() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message as TMsg;
        let services = services_with_pty("t1", "", cat_cfg()).await;
        services
            .sessions
            .create("sess-1".to_string(), cat_cfg())
            .await
            .unwrap();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;

        ws.send(select_frame("t1", "sess-1")).await.unwrap();
        ws.send(TMsg::Text("bound-echo\n".into())).await.unwrap();
        let seen = recv_until(&mut ws, "bound-echo", 3000).await;
        assert!(
            seen.contains("bound-echo"),
            "a select on the term socket should bind it: {seen:?}"
        );
    }

    /// A select for a term that is no longer registered lets go of the socket, so the client reopens
    /// instead of typing into a term that has nowhere to send keys.
    #[tokio::test]
    async fn a_select_for_a_term_that_is_gone_releases_the_socket() {
        use futures_util::{SinkExt, StreamExt};
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services.sessions.create("sess-2".to_string(), cat_cfg()).await.unwrap();
        let terms = services.terms.clone();
        let port = serve(services).await;
        let mut ws = connect_term(port, "t1").await;
        let _ = recv_until(&mut ws, "\u{1b}]7790;end;sess-1\u{7}", 3000).await;

        terms.lock().unwrap().take_for_teardown("t1");
        ws.send(select_frame("t1", "sess-2")).await.unwrap();

        let closed = tokio::time::timeout(Duration::from_millis(3000), async {
            loop {
                match ws.next().await {
                    Some(Ok(_)) => continue,
                    _ => return true,
                }
            }
        })
        .await;
        assert_eq!(closed, Ok(true), "the bridge should let go of a term that is gone");
    }
}
