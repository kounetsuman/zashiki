//! The listener for photos sent from a phone: open only on the Mac's Tailscale address while the
//! `photoReceiver` setting is on, check the token, save the images, and paste them into a Cockpit
//! Terminal. What is accepted and what gets written is decided in [`crate::photo_receiver`].

use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Multipart, Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use secrecy::{ExposeSecret, SecretString};

use crate::control_hub::ControlHub;
use crate::photo_inbox::Pending;
use crate::protocol::{PhotoReceiverState, ServerMessage};
use crate::photo_receiver::{self as rules, Rejection};
use crate::session_registry::SessionRegistry;
use crate::terminal_usage::recommend;

const CHECK_EVERY: Duration = Duration::from_secs(5);

/// The token requests must carry, or None while the receiver is closed. Shared with connections the
/// listener already accepted, so closing the receiver or replacing the token also stops those.
type Accepting = Arc<std::sync::RwLock<Option<SecretString>>>;

#[derive(Clone)]
struct ReceiverState {
    accepting: Accepting,
    hub: Arc<ControlHub>,
    sessions: Arc<SessionRegistry>,
    saved_dir: Arc<PathBuf>,
}

fn router(state: ReceiverState) -> Router {
    Router::new()
        .route("/api/photos", post(receive_photos))
        .layer(DefaultBodyLimit::max(rules::MAX_IMAGES * rules::MAX_IMAGE_BYTES + 1024 * 1024))
        .with_state(state)
}

fn refuse(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// `POST /api/photos`: one raw image body, or a multipart form whose file parts are the images.
async fn receive_photos(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    State(state): State<ReceiverState>,
    request: Request,
) -> Response {
    if !rules::is_tailscale_peer(peer.ip()) {
        return refuse(StatusCode::FORBIDDEN, "not from the tailnet");
    }
    let presented = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(rules::bearer_token)
        .map(str::to_string);
    if let Err(response) = check_token(&state, presented.as_deref()) {
        return response;
    }
    let images = match read_images(request).await {
        Ok(images) => images,
        Err(response) => return response,
    };
    let kinds = match rules::check_batch(&images) {
        Ok(kinds) => kinds,
        Err(Rejection::NoImages) => return refuse(StatusCode::BAD_REQUEST, "no images"),
        Err(Rejection::TooMany) => return refuse(StatusCode::PAYLOAD_TOO_LARGE, "too many images"),
        Err(Rejection::TooLarge) => return refuse(StatusCode::PAYLOAD_TOO_LARGE, "image too large"),
        Err(Rejection::NotAnImage) => {
            return refuse(StatusCode::UNSUPPORTED_MEDIA_TYPE, "only JPEG, PNG, GIF and WebP")
        }
    };

    // Reading a large upload takes a while; the receiver may have closed or changed its token meanwhile.
    if let Err(response) = check_token(&state, presented.as_deref()) {
        return response;
    }

    let entries: Vec<_> = state
        .sessions
        .entries()
        .await
        .into_iter()
        .filter(|(_, session, _)| !session.has_exited())
        .collect();
    if entries.is_empty() && !state.hub.has_orgs() {
        return refuse(StatusCode::CONFLICT, "no Cockpit Terminal is open or can be opened");
    }

    let saved_dir = state.saved_dir.clone();
    let saved = tokio::task::spawn_blocking(move || save_images(&saved_dir, &images, &kinds)).await;
    let paths = match saved.unwrap_or_else(|e| Err(std::io::Error::other(e))) {
        Ok(paths) => paths,
        Err(e) => {
            tracing::error!("photo receiver: 画像を保存できませんでした: {e}");
            return refuse(StatusCode::INTERNAL_SERVER_ERROR, "could not save the images");
        }
    };
    let now = crate::app_state::now_ms();
    let recommended = recommend(entries.iter().map(|(id, session, _)| {
        let last_use = session.last_keystroke_ms().unwrap_or(session.spawned_at_ms());
        (id.as_str(), session.usage_score(now), last_use)
    }));
    let count = paths.len();
    let delivery_id = state.hub.add_photos(paths, recommended, now);
    tracing::info!("photo receiver: {count} 枚を受け取りました（{delivery_id}）。貼り先が選ばれるのを待ちます");
    (StatusCode::ACCEPTED, Json(serde_json::json!({ "received": count }))).into_response()
}

/// Why photos could not be pasted.
#[derive(Debug, PartialEq, Eq)]
pub enum PasteFailure {
    /// Already pasted or thrown away, from this window or another one.
    Settled,
    TerminalGone,
    WriteFailed,
}

/// Pastes a waiting delivery into a Cockpit Terminal as a paste, without pressing Enter, and settles it.
/// The delivery keeps waiting when the terminal is gone, so the user can pick another one.
pub async fn paste_photos(
    hub: &ControlHub,
    sessions: &SessionRegistry,
    delivery_id: &str,
    cockpit_terminal_id: &str,
) -> Result<usize, PasteFailure> {
    let session = sessions
        .get(cockpit_terminal_id)
        .await
        .filter(|session| !session.has_exited())
        .ok_or(PasteFailure::TerminalGone)?;
    let paths = hub.settle_photos(delivery_id).ok_or(PasteFailure::Settled)?;
    if let Err(e) = session.write_input(&rules::paste_input(&paths, session.bracketed_paste())) {
        tracing::error!("photo receiver: {cockpit_terminal_id} に貼れませんでした: {e}");
        remove_files(&paths);
        return Err(PasteFailure::WriteFailed);
    }
    tracing::info!("photo receiver: {} 枚を {cockpit_terminal_id} に貼りました", paths.len());
    Ok(paths.len())
}

/// How long a new Cockpit Terminal may take to start Claude Code before the photos go back to waiting.
pub const NEW_TERMINAL_READY_WITHIN: Duration = Duration::from_secs(60);

/// Pastes taken photos into a Cockpit Terminal that is still starting, once Claude Code's prompt
/// accepts a paste. Pasted any earlier, the paths would arrive as plain typed text instead of images.
/// The photos go back to waiting when the terminal closes or does not get there in time.
pub async fn paste_when_ready(
    hub: &ControlHub,
    sessions: &SessionRegistry,
    pending: Pending,
    cockpit_terminal_id: &str,
    ready_within: Duration,
) -> bool {
    let deadline = tokio::time::Instant::now() + ready_within;
    let ready = loop {
        let Some(session) = sessions.get(cockpit_terminal_id).await.filter(|s| !s.has_exited()) else {
            break None;
        };
        if session.bracketed_paste() {
            break Some(session);
        }
        if tokio::time::Instant::now() >= deadline {
            break None;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let pasted = ready.is_some_and(|session| {
        session.write_input(&rules::paste_input(pending.paths(), true)).inspect_err(|e| {
            tracing::error!("photo receiver: {cockpit_terminal_id} に貼れませんでした: {e}");
        }).is_ok()
    });
    if pasted {
        tracing::info!("photo receiver: {} 枚を新しい {cockpit_terminal_id} に貼りました", pending.paths().len());
    } else {
        tracing::warn!("photo receiver: 新しい {cockpit_terminal_id} に貼れなかったので、写真を待たせ直します");
        hub.return_photos(pending);
    }
    pasted
}

/// Throws a waiting delivery away along with its saved images.
pub fn discard_photos(hub: &ControlHub, delivery_id: &str) {
    if let Some(paths) = hub.settle_photos(delivery_id) {
        remove_files(&paths);
    }
}

fn remove_files(paths: &[PathBuf]) {
    for path in paths {
        let _ = std::fs::remove_file(path);
    }
}

fn check_token(state: &ReceiverState, presented: Option<&str>) -> Result<(), Response> {
    let accepting = state.accepting.read().unwrap_or_else(|e| e.into_inner());
    let Some(expected) = accepting.as_ref() else {
        return Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "the receiver is off"));
    };
    if presented.is_some_and(|t| rules::tokens_match(t, expected.expose_secret())) {
        Ok(())
    } else {
        Err(refuse(StatusCode::UNAUTHORIZED, "wrong token"))
    }
}

async fn read_images(request: Request) -> Result<Vec<Vec<u8>>, Response> {
    let is_multipart = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("multipart/form-data"));
    let too_large = || refuse(StatusCode::PAYLOAD_TOO_LARGE, "image too large");
    if !is_multipart {
        let body = axum::body::to_bytes(request.into_body(), rules::MAX_IMAGE_BYTES)
            .await
            .map_err(|_| too_large())?;
        return Ok(if body.is_empty() { Vec::new() } else { vec![body.to_vec()] });
    }
    let form_error = |e: axum::extract::multipart::MultipartError| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            too_large()
        } else {
            refuse(StatusCode::BAD_REQUEST, "unreadable form")
        }
    };
    let mut form = Multipart::from_request(request, &())
        .await
        .map_err(|_| refuse(StatusCode::BAD_REQUEST, "unreadable form"))?;
    let mut images = Vec::new();
    while let Some(mut field) = form.next_field().await.map_err(form_error)? {
        if field.file_name().is_none() {
            continue;
        }
        let mut image = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(form_error)? {
            if image.len() + chunk.len() > rules::MAX_IMAGE_BYTES {
                return Err(too_large());
            }
            image.extend_from_slice(&chunk);
        }
        images.push(image);
        if images.len() > rules::MAX_IMAGES {
            break;
        }
    }
    Ok(images)
}

fn save_images(
    dir: &Path,
    images: &[Vec<u8>],
    kinds: &[rules::ImageKind],
) -> std::io::Result<Vec<PathBuf>> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    for stale in rules::stale_images(dir, SystemTime::now()) {
        let _ = std::fs::remove_file(stale);
    }
    let mut saved = Vec::with_capacity(images.len());
    for (bytes, kind) in images.iter().zip(kinds) {
        let path = dir.join(format!("{}.{}", uuid::Uuid::new_v4(), kind.extension()));
        let written = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .and_then(|mut f| std::io::Write::write_all(&mut f, bytes));
        if let Err(e) = written {
            for path in &saved {
                let _ = std::fs::remove_file(path);
            }
            return Err(e);
        }
        saved.push(path);
    }
    Ok(saved)
}

/// The IPv4 addresses on this machine's interfaces, by interface name.
fn interface_ipv4s() -> Vec<(String, Ipv4Addr)> {
    let mut found = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list we only read and then free with freeifaddrs.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return found;
        }
        let mut cursor = head;
        while !cursor.is_null() {
            let entry = &*cursor;
            if !entry.ifa_addr.is_null() && i32::from((*entry.ifa_addr).sa_family) == libc::AF_INET {
                let addr = &*(entry.ifa_addr as *const libc::sockaddr_in);
                let name = std::ffi::CStr::from_ptr(entry.ifa_name).to_string_lossy().into_owned();
                found.push((name, Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr))));
            }
            cursor = entry.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    found
}

/// The receiver's token, made on first use and kept with mode 0600 so the phone's Shortcut keeps
/// working across restarts. Separate from the app token, which opens the whole API.
fn receiver_token(path: &Path) -> std::io::Result<String> {
    if let Ok(existing) = std::fs::read_to_string(path) {
        let existing = existing.trim();
        if !existing.is_empty() {
            return Ok(existing.to_string());
        }
    }
    let token = crate::token::generate_token()?;
    crate::token::write_token_file(path, &token)?;
    Ok(token)
}

/// Replaces the receiver's token, so a phone set up with the old one can no longer send.
fn renew_receiver_token(path: &Path) -> std::io::Result<()> {
    crate::token::write_token_file(path, &crate::token::generate_token()?)
}

struct Running {
    address: Ipv4Addr,
    token: String,
    task: tokio::task::JoinHandle<()>,
}

/// Renews the token when asked, and keeps retrying after a failure: until a renewal succeeds, the
/// returned problem keeps the receiver closed so the token that may have been seen stops working.
fn renew_token_if_asked(path: &Path, requested: bool, problem: Option<String>) -> Option<String> {
    if !requested && problem.is_none() {
        return None;
    }
    renew_receiver_token(path)
        .err()
        .map(|e| format!("合言葉を作り直せなかったので受け取りを止めています（{}）: {e}", path.display()))
}

/// Returns once the listening socket is closed, so the same port can be bound again at once.
async fn close_receiver(running: Running) {
    running.task.abort();
    let _ = running.task.await;
}

/// Keeps the receiver open exactly while `photoReceiver` is on and the Mac has a Tailscale address,
/// listening on that address only, and reopens it when the address or the token changes.
pub fn spawn_photo_receiver(
    hub: Arc<ControlHub>,
    sessions: Arc<SessionRegistry>,
    token_path: PathBuf,
    port: u16,
) -> tokio::task::JoinHandle<()> {
    let saved_dir = Arc::new(std::env::temp_dir().join("zashiki-photos"));
    let accepting: Accepting = Arc::default();
    tokio::spawn(async move {
        let mut running: Option<Running> = None;
        let mut last_problem: Option<String> = None;
        let mut renewal_problem: Option<String> = None;
        loop {
            let renewal_requested = hub.take_photo_token_renewal();
            renewal_problem = renew_token_if_asked(&token_path, renewal_requested, renewal_problem);
            let enabled = hub.photo_receiver_enabled();
            if !enabled {
                last_problem = None;
            }
            let mut status = if enabled { PhotoReceiverState::Failed } else { PhotoReceiverState::Off };
            let wanted = if enabled {
                match rules::tailscale_address(interface_ipv4s().iter().map(|(n, ip)| (n.as_str(), *ip))) {
                    Some(_) if renewal_problem.is_some() => Err(renewal_problem.clone().unwrap_or_default()),
                    Some(address) => match receiver_token(&token_path) {
                        Ok(token) => Ok(Some((address, token))),
                        Err(e) => Err(format!("合言葉を用意できませんでした（{}）: {e}", token_path.display())),
                    },
                    None => {
                        status = PhotoReceiverState::NoTailscale;
                        Err("Tailscale のアドレスが見つからないので受け取りを止めています".to_string())
                    }
                }
            } else {
                Ok(None)
            };
            let wanted = match wanted {
                Ok(w) => w,
                Err(problem) => {
                    if last_problem.as_deref() != Some(&problem) {
                        tracing::info!("photo receiver: {problem}");
                        last_problem = Some(problem);
                    }
                    None
                }
            };
            let unchanged = match (&running, &wanted) {
                (Some(r), Some((address, token))) => r.address == *address && r.token == *token && !r.task.is_finished(),
                (None, None) => true,
                _ => false,
            };
            if !unchanged {
                *accepting.write().unwrap_or_else(|e| e.into_inner()) = None;
                if let Some(r) = running.take() {
                    let address = r.address;
                    close_receiver(r).await;
                    tracing::info!("photo receiver: {address}:{port} を閉じました");
                }
                if let Some((address, token)) = wanted {
                    match tokio::net::TcpListener::bind((address, port)).await {
                        Ok(listener) => {
                            *accepting.write().unwrap_or_else(|e| e.into_inner()) =
                                Some(SecretString::new(token.clone()));
                            let app = router(ReceiverState {
                                accepting: accepting.clone(),
                                hub: hub.clone(),
                                sessions: sessions.clone(),
                                saved_dir: saved_dir.clone(),
                            });
                            let task = tokio::spawn(async move {
                                let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await;
                            });
                            tracing::info!("photo receiver: {address}:{port} で受け取りを始めました");
                            last_problem = None;
                            running = Some(Running { address, token, task });
                        }
                        Err(e) => {
                            let problem = format!("{address}:{port} を開けませんでした: {e}");
                            if last_problem.as_deref() != Some(&problem) {
                                tracing::warn!("photo receiver: {problem}");
                                last_problem = Some(problem);
                            }
                        }
                    }
                }
            }
            hub.publish_photo_receiver(match &running {
                Some(r) => ServerMessage::PhotosReceiver {
                    state: PhotoReceiverState::Open,
                    url: Some(rules::receiver_url(r.address, port)),
                    token: Some(r.token.clone()),
                },
                None => ServerMessage::PhotosReceiver { state: status, url: None, token: None },
            });
            tokio::select! {
                () = tokio::time::sleep(CHECK_EVERY) => {}
                () = hub.photo_receiver_woken() => {}
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ServerMessage;
    use axum::body::Body;
    use axum::http::Request as HttpRequest;
    use tower::ServiceExt;

    const TOKEN: &str = "secret-token";
    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

    fn state(dir: &Path) -> ReceiverState {
        state_with_orgs(dir, vec![])
    }

    fn state_with_orgs(dir: &Path, orgs: Vec<String>) -> ReceiverState {
        ReceiverState {
            accepting: Arc::new(std::sync::RwLock::new(Some(SecretString::new(TOKEN.to_string())))),
            hub: ControlHub::new(
                Default::default(),
                vec![],
                crate::status_poller::StateSnapshot {
                    sessions: vec![],
                    orgs,
                    org_colors: Default::default(),
                    org_aliases: Default::default(),
                },
            ),
            sessions: Arc::new(SessionRegistry::new()),
            saved_dir: Arc::new(dir.to_path_buf()),
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zk-photo-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    async fn send(state: ReceiverState, peer: &str, auth: Option<&str>, body: &[u8]) -> StatusCode {
        let mut req = HttpRequest::post("/api/photos").header(header::CONTENT_TYPE, "image/jpeg");
        if let Some(auth) = auth {
            req = req.header(header::AUTHORIZATION, auth);
        }
        let mut req = req.body(Body::from(body.to_vec())).unwrap();
        req.extensions_mut().insert(ConnectInfo(peer.parse::<SocketAddr>().unwrap()));
        router(state).oneshot(req).await.unwrap().status()
    }

    #[tokio::test]
    async fn refuses_a_peer_outside_the_tailnet_even_with_the_token() {
        let dir = temp_dir("peer");
        let status = send(state(&dir), "192.168.1.20:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn refuses_a_missing_or_wrong_token_and_saves_nothing() {
        let dir = temp_dir("token");
        assert_eq!(send(state(&dir), "100.101.5.12:5000", None, JPEG).await, StatusCode::UNAUTHORIZED);
        assert_eq!(
            send(state(&dir), "100.101.5.12:5000", Some("Bearer wrong"), JPEG).await,
            StatusCode::UNAUTHORIZED
        );
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn a_closed_receiver_refuses_requests_on_connections_it_already_accepted() {
        let dir = temp_dir("closed");
        let state = state(&dir);
        *state.accepting.write().unwrap() = None;
        let status = send(state, "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn an_upload_still_arriving_when_the_receiver_closes_is_refused() {
        let dir = temp_dir("midway");
        let state = state(&dir);
        let _terminal = state.sessions.create("@t", cat_terminal()).await.unwrap();
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(2);
        let body = Body::from_stream(tokio_stream_from(rx));
        let mut req = HttpRequest::post("/api/photos")
            .header(header::CONTENT_TYPE, "image/jpeg")
            .header(header::AUTHORIZATION, "Bearer secret-token")
            .body(body)
            .unwrap();
        req.extensions_mut().insert(ConnectInfo("100.101.5.12:5000".parse::<SocketAddr>().unwrap()));
        let response = tokio::spawn(router(state.clone()).oneshot(req));
        tx.send(Ok(JPEG[..3].to_vec())).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        *state.accepting.write().unwrap() = None;
        tx.send(Ok(JPEG[3..].to_vec())).await.unwrap();
        drop(tx);
        assert_eq!(response.await.unwrap().unwrap().status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(!dir.exists());
        state.sessions.shutdown_all().await;
    }

    fn tokio_stream_from(
        mut rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, std::io::Error>>,
    ) -> impl futures_util::Stream<Item = Result<Vec<u8>, std::io::Error>> {
        futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
    }

    #[tokio::test]
    async fn a_replaced_token_refuses_the_old_one() {
        let dir = temp_dir("replaced");
        let state = state(&dir);
        *state.accepting.write().unwrap() = Some(SecretString::new("new-token".to_string()));
        let status = send(state, "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn a_raw_body_over_the_image_limit_is_refused() {
        let dir = temp_dir("big");
        let mut big = JPEG.to_vec();
        big.resize(rules::MAX_IMAGE_BYTES + 1, 0);
        let status = send(state(&dir), "100.101.5.12:5000", Some("Bearer secret-token"), &big).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn a_cut_off_form_is_reported_as_unreadable_not_too_large() {
        let dir = temp_dir("cutoff");
        let body = b"--B\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"a.jpg\"\r\n\r\n\xff\xd8\xff";
        let mut req = HttpRequest::post("/api/photos")
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=B")
            .header(header::AUTHORIZATION, "Bearer secret-token")
            .body(Body::from(body.to_vec()))
            .unwrap();
        req.extensions_mut().insert(ConnectInfo("100.101.5.12:5000".parse::<SocketAddr>().unwrap()));
        let res = router(state(&dir)).oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn an_empty_body_is_reported_as_no_images() {
        let dir = temp_dir("empty");
        let status = send(state(&dir), "100.101.5.12:5000", Some("Bearer secret-token"), b"").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn refuses_anything_but_an_image() {
        let dir = temp_dir("kind");
        let status = send(state(&dir), "100.101.5.12:5000", Some("Bearer secret-token"), b"#!/bin/sh").await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn refuses_when_no_cockpit_terminal_is_open() {
        let dir = temp_dir("none");
        let status = send(state(&dir), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(!dir.exists());
    }

    fn cat_terminal() -> crate::pty_host::PtyConfig {
        let mut cmd = portable_pty::CommandBuilder::new("cat");
        cmd.env("TERM", "xterm-256color");
        crate::pty_host::PtyConfig::new(cmd)
    }

    async fn screen_shows(session: &crate::pty_host::PtySession, needle: &str) -> bool {
        for _ in 0..60 {
            if session.screen_contents().contains(needle) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    fn only_delivery(state: &ReceiverState) -> crate::protocol::PhotoDelivery {
        let [_, _, _, _, _, _, _, ServerMessage::PhotosSync { deliveries }, _] = state.hub.connect_messages() else {
            unreachable!()
        };
        assert_eq!(deliveries.len(), 1);
        deliveries.into_iter().next().unwrap()
    }

    #[tokio::test]
    async fn received_photos_wait_with_the_most_used_terminals_recommended_first() {
        let dir = temp_dir("wait");
        let state = state(&dir);
        let _quiet = state.sessions.create("@quiet", cat_terminal()).await.unwrap();
        let typed = state.sessions.create("@typed", cat_terminal()).await.unwrap();
        typed.write_input(b"x").unwrap();

        let status = send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::ACCEPTED);

        let delivery = only_delivery(&state);
        assert_eq!(delivery.image_count, 1);
        assert_eq!(delivery.recommended, ["@typed", "@quiet"]);
        let saved: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
        assert_eq!(saved, [state.hub.photo_image(&delivery.delivery_id, 0).unwrap()]);
        tokio::time::sleep(Duration::from_millis(100)).await;
        let name = saved[0].file_name().unwrap().to_string_lossy().into_owned();
        assert!(!typed.screen_contents().contains(&name));

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn pastes_a_waiting_delivery_into_the_chosen_terminal_once() {
        let dir = temp_dir("paste");
        let state = state(&dir);
        let chosen = state.sessions.create("@chosen", cat_terminal()).await.unwrap();
        let other = state.sessions.create("@other", cat_terminal()).await.unwrap();
        send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        let delivery = only_delivery(&state);
        let image = state.hub.photo_image(&delivery.delivery_id, 0).unwrap();
        let name = image.file_name().unwrap().to_string_lossy().into_owned();

        let pasted = paste_photos(&state.hub, &state.sessions, &delivery.delivery_id, "@chosen").await;
        assert_eq!(pasted, Ok(1));
        assert!(screen_shows(&chosen, &name).await);
        assert!(!other.screen_contents().contains(&name));
        assert!(state.hub.photo_paths(&delivery.delivery_id).is_none());
        assert!(image.exists());

        let again = paste_photos(&state.hub, &state.sessions, &delivery.delivery_id, "@other").await;
        assert_eq!(again, Err(PasteFailure::Settled));

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_delivery_keeps_waiting_when_the_chosen_terminal_is_gone() {
        let dir = temp_dir("gone");
        let state = state(&dir);
        let _terminal = state.sessions.create("@t", cat_terminal()).await.unwrap();
        send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        let delivery = only_delivery(&state);

        let pasted = paste_photos(&state.hub, &state.sessions, &delivery.delivery_id, "closed-terminal").await;
        assert_eq!(pasted, Err(PasteFailure::TerminalGone));
        assert!(state.hub.photo_paths(&delivery.delivery_id).is_some());

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn exiting_terminal() -> crate::pty_host::PtyConfig {
        crate::pty_host::PtyConfig::new(portable_pty::CommandBuilder::new("true"))
    }

    async fn wait_until_exited(session: &crate::pty_host::PtySession) {
        for _ in 0..100 {
            if session.has_exited() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the terminal did not exit");
    }

    #[tokio::test]
    async fn refuses_when_every_terminal_has_exited_and_no_org_is_set_up() {
        let dir = temp_dir("exited");
        let state = state(&dir);
        let exited = state.sessions.create("@exited", exiting_terminal()).await.unwrap();
        wait_until_exited(&exited).await;
        let status = send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(!dir.exists());
        state.sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn photos_wait_with_nothing_recommended_when_no_terminal_is_open_but_one_can_be() {
        let dir = temp_dir("no-terminal");
        let state = state_with_orgs(&dir, vec!["acme".into()]);
        let status = send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        assert_eq!(status, StatusCode::ACCEPTED);
        assert!(only_delivery(&state).recommended.is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_delivery_keeps_waiting_when_the_chosen_terminal_has_exited() {
        let dir = temp_dir("chosen-exited");
        let state = state(&dir);
        let _open = state.sessions.create("@open", cat_terminal()).await.unwrap();
        let exited = state.sessions.create("@exited", exiting_terminal()).await.unwrap();
        wait_until_exited(&exited).await;
        send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        let delivery = only_delivery(&state);

        let pasted = paste_photos(&state.hub, &state.sessions, &delivery.delivery_id, "@exited").await;
        assert_eq!(pasted, Err(PasteFailure::TerminalGone));
        assert!(state.hub.photo_paths(&delivery.delivery_id).is_some());

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn discarding_a_delivery_deletes_its_images() {
        let dir = temp_dir("discard");
        let state = state(&dir);
        let _terminal = state.sessions.create("@t", cat_terminal()).await.unwrap();
        send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        let delivery = only_delivery(&state);
        let image = state.hub.photo_image(&delivery.delivery_id, 0).unwrap();

        discard_photos(&state.hub, &delivery.delivery_id);
        assert!(!image.exists());
        assert!(state.hub.photo_paths(&delivery.delivery_id).is_none());

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_multipart_form_pastes_every_file_part_in_one_paste() {
        let dir = temp_dir("form");
        let state = state(&dir);
        let terminal = state.sessions.create("@t", cat_terminal()).await.unwrap();
        let png: &[u8] = b"\x89PNG\r\n\x1a\nxx";
        let mut body = Vec::new();
        for (name, bytes) in [("a.jpg", JPEG), ("b.png", png)] {
            body.extend_from_slice(
                format!("--B\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"{name}\"\r\n\r\n").as_bytes(),
            );
            body.extend_from_slice(bytes);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(b"--B\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhi\r\n--B--\r\n");
        let mut req = HttpRequest::post("/api/photos")
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=B")
            .header(header::AUTHORIZATION, "Bearer secret-token")
            .body(Body::from(body))
            .unwrap();
        req.extensions_mut().insert(ConnectInfo("100.101.5.12:5000".parse::<SocketAddr>().unwrap()));
        let res = router(state.clone()).oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::ACCEPTED);

        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        let delivery = only_delivery(&state);
        assert_eq!(delivery.image_count, 2);
        paste_photos(&state.hub, &state.sessions, &delivery.delivery_id, "@t").await.unwrap();
        assert!(screen_shows(&terminal, ".png").await);
        assert!(terminal.screen_contents().contains(".jpg"));

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_each_image_with_its_extension_and_mode_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("save");
        let png = b"\x89PNG\r\n\x1a\nxx".to_vec();
        let paths = save_images(
            &dir,
            &[JPEG.to_vec(), png],
            &[rules::ImageKind::Jpeg, rules::ImageKind::Png],
        )
        .unwrap();
        assert_eq!(paths.len(), 2);
        assert!(paths[0].extension().unwrap() == "jpg" && paths[1].extension().unwrap() == "png");
        assert_eq!(std::fs::read(&paths[0]).unwrap(), JPEG);
        let mode = std::fs::metadata(&paths[0]).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_receiver_token_is_made_once_and_kept() {
        let dir = temp_dir("rtoken");
        let path = dir.join("photo-receiver.token");
        let first = receiver_token(&path).unwrap();
        assert_eq!(first.len(), 48);
        assert_eq!(receiver_token(&path).unwrap(), first);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Starts like Claude Code: busy for a moment, then turns on bracketed paste and reads input.
    fn starting_terminal(ready_after: &str) -> crate::pty_host::PtyConfig {
        let mut cmd = portable_pty::CommandBuilder::new("sh");
        cmd.args(["-c", &format!("sleep {ready_after}; printf '\\033[?2004h'; exec cat")]);
        cmd.env("TERM", "xterm-256color");
        crate::pty_host::PtyConfig::new(cmd)
    }

    async fn taken_delivery(state: &ReceiverState) -> (String, Pending, String) {
        send(state.clone(), "100.101.5.12:5000", Some("Bearer secret-token"), JPEG).await;
        let delivery = only_delivery(state);
        let image = state.hub.photo_image(&delivery.delivery_id, 0).unwrap();
        let name = image.file_name().unwrap().to_string_lossy().into_owned();
        let pending = state.hub.take_photos(&delivery.delivery_id).unwrap();
        (delivery.delivery_id, pending, name)
    }

    #[tokio::test]
    async fn a_new_terminal_gets_the_photos_only_once_its_prompt_accepts_a_paste() {
        let dir = temp_dir("new-ready");
        let state = state(&dir);
        let _other = state.sessions.create("@other", cat_terminal()).await.unwrap();
        let (_, pending, name) = taken_delivery(&state).await;
        let fresh = state.sessions.create("@new", starting_terminal("0.5")).await.unwrap();

        let hub = state.hub.clone();
        let sessions = state.sessions.clone();
        let pasting = tokio::spawn(async move {
            paste_when_ready(&hub, &sessions, pending, "@new", Duration::from_secs(10)).await
        });
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(!fresh.screen_contents().contains(&name));
        assert!(pasting.await.unwrap());
        assert!(screen_shows(&fresh, &name).await);

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn photos_wait_again_under_the_same_id_when_the_new_terminal_never_gets_ready() {
        let dir = temp_dir("new-slow");
        let state = state(&dir);
        let _other = state.sessions.create("@other", cat_terminal()).await.unwrap();
        let (delivery_id, pending, _) = taken_delivery(&state).await;
        assert!(state.hub.photo_paths(&delivery_id).is_none());
        let _slow = state.sessions.create("@new", starting_terminal("30")).await.unwrap();

        let pasted = paste_when_ready(&state.hub, &state.sessions, pending, "@new", Duration::from_millis(300)).await;
        assert!(!pasted);
        assert_eq!(only_delivery(&state).delivery_id, delivery_id);
        assert!(state.hub.photo_image(&delivery_id, 0).unwrap().exists());

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn photos_wait_again_when_the_new_terminal_closes_while_starting() {
        let dir = temp_dir("new-closed");
        let state = state(&dir);
        let _other = state.sessions.create("@other", cat_terminal()).await.unwrap();
        let (delivery_id, pending, _) = taken_delivery(&state).await;
        let exited = state.sessions.create("@new", exiting_terminal()).await.unwrap();
        wait_until_exited(&exited).await;

        let pasted = paste_when_ready(&state.hub, &state.sessions, pending, "@new", Duration::from_secs(10)).await;
        assert!(!pasted);
        assert_eq!(only_delivery(&state).delivery_id, delivery_id);

        state.sessions.shutdown_all().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_renewal_keeps_the_receiver_closed_and_is_retried_until_it_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo-receiver.token");
        let first = receiver_token(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();

        let problem = renew_token_if_asked(&path, true, None);
        assert!(problem.is_some());
        let problem = renew_token_if_asked(&path, false, problem);
        assert!(problem.is_some());

        std::fs::remove_dir(&path).unwrap();
        assert_eq!(renew_token_if_asked(&path, false, problem), None);
        assert_ne!(receiver_token(&path).unwrap(), first);
        assert_eq!(renew_token_if_asked(&path, false, None), None);
    }

    #[tokio::test]
    async fn a_closed_receiver_frees_its_port_for_the_next_listener_at_once() {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, axum::Router::new().into_make_service()).await;
        });
        tokio::task::yield_now().await;

        close_receiver(Running { address: Ipv4Addr::LOCALHOST, token: String::new(), task }).await;
        assert!(tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.is_ok());
    }

    #[test]
    fn a_renewed_token_replaces_the_one_the_phone_was_set_up_with() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo-receiver.token");
        let first = receiver_token(&path).unwrap();
        assert_eq!(receiver_token(&path).unwrap(), first);
        renew_receiver_token(&path).unwrap();
        let second = receiver_token(&path).unwrap();
        assert_ne!(second, first);
        assert!(!second.is_empty());
    }

    #[test]
    fn the_receiver_status_is_broadcast_only_when_it_changes() {
        let dir = temp_dir("status");
        let state = state(&dir);
        let mut rx = state.hub.subscribe();
        let open = ServerMessage::PhotosReceiver {
            state: PhotoReceiverState::NoTailscale,
            url: None,
            token: None,
        };
        state.hub.publish_photo_receiver(open.clone());
        state.hub.publish_photo_receiver(open.clone());
        assert_eq!(rx.try_recv().unwrap(), open);
        assert!(rx.try_recv().is_err());
        assert_eq!(state.hub.connect_messages()[8], open);
    }
}

