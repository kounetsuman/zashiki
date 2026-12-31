use axum::{extract::Query, extract::State, http::StatusCode, response::IntoResponse, response::Response, Json};
use axum::http::{header, HeaderValue};
use serde::Deserialize;

use crate::app_state::AppState;
use crate::media_type::MEDIA_CSP;
use crate::background_tasks::{read_output_facts, task_phase, TaskRecord};
use crate::control_hub::ClaudeSessionSource;
use crate::lsof::LsofAdapter;
use crate::protocol::{
    BackgroundTask, BackgroundTaskKind, BackgroundTaskPhase, BackgroundTasksResponse, CockpitTerminalHistoryResponse, CockpitTerminalLastActivity, CockpitTerminalLastActivityResponse, CockpitTerminalTailResponse,
    SessionCommitsResponse, SessionImagesResponse, SessionLinksResponse, SessionPastedTextsResponse, SessionSearchResponse, SessionStatsResponse, SessionTasksResponse,
};
use crate::session_persist;
use crate::session_search::{search_timelines, MIN_QUERY_CHARS};
use crate::session_stats::is_agent_id;
use crate::user_activity::last_user_activity_ms;
use crate::wire_support::{json_error, parse_json_body, persist_error_response};

#[derive(Deserialize)]
struct SessionsRestoreBody {
    file: Option<String>,
}

/// `POST /api/sessions/save`. Saves all claude sessions in the owned registry to last.tsv + a backup.
pub(crate) async fn sessions_save(State(state): State<AppState>) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let _guard = state.persist_lock.lock().await;
    match session_persist::save_sessions(&control.sessions, state.saves_dir.as_path()).await {
        Ok(out) => Json(serde_json::json!({
            "saved": out.saved,
            "skipped": out.skipped,
            "path": out.path,
        }))
        .into_response(),
        Err(e) => persist_error_response(e),
    }
}

/// `POST /api/sessions/restore`. Rebuilds the owned registry from a save (destructive operations are serialized via persist_lock).
pub(crate) async fn sessions_restore(
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let parsed: SessionsRestoreBody = match parse_json_body(&body) {
        Ok(v) => v,
        Err((status, msg)) => return json_error(status, &msg),
    };
    if let Some(file) = &parsed.file {
        if !session_persist::is_valid_save_filename(file) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "file must be a plain file name in saves/",
            );
        }
    }
    let shell = crate::session_restore::login_shell();
    let settings =
        crate::session_launch::account_usage_settings(control.hub.account_usage_enabled());
    let _guard = state.persist_lock.lock().await;
    match session_persist::restore_sessions(
        &control.sessions,
        state.saves_dir.as_path(),
        parsed.file.as_deref(),
        control.launch_claude,
        &shell,
        settings.as_deref(),
    )
    .await
    {
        Ok(out) => Json(serde_json::json!({
            "restored": out.restored,
            "warnings": out.warnings,
            "backupPath": out.backup_path,
        }))
        .into_response(),
        Err(e) => persist_error_response(e),
    }
}

/// How many screen lines `GET /api/cockpit-terminals/tail` returns.
const TAIL_LINES: usize = 10;

#[derive(Deserialize)]
pub(crate) struct CockpitTerminalQuery {
    id: String,
}

/// `GET /api/cockpit-terminals/last-activity`. When the user last used each owned Cockpit Terminal: a
/// typed key, or a prompt in its Claude Session transcript. PTY output does not count.
pub(crate) async fn cockpit_terminals_last_activity(State(state): State<AppState>) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let sources = control.hub.claude_session_sources();
    control
        .projects
        .keep_prompt_scans(sources.iter().map(|s| (s.cwd.as_str(), s.sid.as_str())));
    let terminals = futures_util::future::join_all(control.sessions.entries().await.into_iter().map(
        |(id, session, _)| {
            let source = sources.iter().find(|s| s.cockpit_terminal_id == id);
            async move {
                let last_prompt_ms = match source {
                    Some(source) => control.projects.last_user_prompt_ms(&source.cwd, &source.sid).await,
                    None => None,
                };
                CockpitTerminalLastActivity {
                    cockpit_terminal_id: id,
                    last_activity_at: last_user_activity_ms(session.spawned_at_ms(), session.last_keystroke_ms(), last_prompt_ms),
                }
            }
        },
    ))
    .await;
    Json(CockpitTerminalLastActivityResponse { terminals }).into_response()
}

/// `GET /api/cockpit-terminals/tail?id=`. The last lines of a Cockpit Terminal's visible screen.
pub(crate) async fn cockpit_terminal_tail(
    State(state): State<AppState>,
    Query(query): Query<CockpitTerminalQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    match control.sessions.get(&query.id).await {
        Some(session) => Json(CockpitTerminalTailResponse {
            lines: session.screen_tail(TAIL_LINES),
        })
        .into_response(),
        None => json_error(StatusCode::NOT_FOUND, "no such cockpit terminal"),
    }
}

#[derive(Deserialize)]
pub(crate) struct LinksQuery {
    id: String,
    details: Option<String>,
}

/// `GET /api/cockpit-terminals/links?id=[&details=1]`. The links seen by the Claude Session running in
/// a Cockpit Terminal (empty until one is detected). `details=1` adds the GitHub titles and states
/// and the other sites' page titles and favicons cached so far, and starts looking up the rest,
/// without waiting for them.
pub(crate) async fn cockpit_terminal_links(
    State(state): State<AppState>,
    Query(query): Query<LinksQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let mut links = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.session_links(&cwd, &sid).await,
        None => Vec::new(),
    };
    if query.details.as_deref() == Some("1") {
        control.github_details.annotate(&mut links);
        control.page_details.annotate(&mut links);
    }
    Json(SessionLinksResponse { links }).into_response()
}

/// `GET /api/cockpit-terminals/images?id=`. The images pasted into or returned to the Claude Session
/// running in a Cockpit Terminal, without their bytes (empty until one is detected).
pub(crate) async fn cockpit_terminal_images(
    State(state): State<AppState>,
    Query(query): Query<CockpitTerminalQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let images = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.session_images(&cwd, &sid).await,
        None => Vec::new(),
    };
    Json(SessionImagesResponse { images }).into_response()
}

/// A transcript entry's images never change, so a thumbnail shown again need not reread the transcript.
const IMAGE_CACHE_CONTROL: &str = "private, max-age=3600";

#[derive(Deserialize)]
pub(crate) struct ImageQuery {
    id: String,
    key: String,
}

/// `GET /api/cockpit-terminals/image?id=&key=` for the Viewer: the bytes of one image the images
/// response listed. They came from the transcript, so they are never sniffed into something else and
/// never run as a page of this origin.
pub(crate) async fn cockpit_terminal_image(
    State(state): State<AppState>,
    Query(query): Query<ImageQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let image = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) if control.sessions.get(&query.id).await.is_some() => {
            control.projects.session_image(&cwd, &sid, &query.key).await
        }
        _ => None,
    };
    let image = image.and_then(|(media_type, bytes)| {
        Some((HeaderValue::from_str(&media_type).ok()?, bytes))
    });
    let mut res = match image {
        Some((content_type, bytes)) => {
            let mut res = bytes.into_response();
            res.headers_mut().insert(header::CONTENT_TYPE, content_type);
            res.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static(IMAGE_CACHE_CONTROL),
            );
            res.headers_mut().insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(MEDIA_CSP),
            );
            res
        }
        None => json_error(StatusCode::NOT_FOUND, "no such image"),
    };
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

/// `GET /api/cockpit-terminals/pasted-texts?id=`. The texts pasted into the Claude Session running in
/// a Cockpit Terminal, without their full text (empty until one is detected).
pub(crate) async fn cockpit_terminal_pasted_texts(
    State(state): State<AppState>,
    Query(query): Query<CockpitTerminalQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let pasted_texts = match control.hub.claude_session_of(&query.id) {
        Some((_, sid)) => control.projects.session_pasted_texts(&sid).await,
        None => Vec::new(),
    };
    Json(SessionPastedTextsResponse { pasted_texts }).into_response()
}

#[derive(Deserialize)]
pub(crate) struct PastedTextQuery {
    id: String,
    key: String,
}

/// `GET /api/cockpit-terminals/pasted-text?id=&key=`: the full text of one paste the pasted texts
/// response listed, as plain text that is never sniffed into something else.
pub(crate) async fn cockpit_terminal_pasted_text(
    State(state): State<AppState>,
    Query(query): Query<PastedTextQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let text = match control.hub.claude_session_of(&query.id) {
        Some((_, sid)) if control.sessions.get(&query.id).await.is_some() => {
            control.projects.session_pasted_text(&sid, &query.key).await
        }
        _ => None,
    };
    let mut res = match text {
        Some(text) => {
            let mut res = text.into_response();
            res.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            );
            res
        }
        None => json_error(StatusCode::NOT_FOUND, "no such pasted text"),
    };
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

/// `GET /api/cockpit-terminals/tasks?id=`. The task list Claude keeps for the Claude Session running in
/// a Cockpit Terminal, in creation order (empty until one is detected).
pub(crate) async fn cockpit_terminal_tasks(
    State(state): State<AppState>,
    Query(query): Query<CockpitTerminalQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let tasks = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.session_tasks(&cwd, &sid).await,
        None => Vec::new(),
    };
    Json(SessionTasksResponse { tasks }).into_response()
}

#[derive(Deserialize)]
pub(crate) struct CommitsQuery {
    id: String,
    details: Option<String>,
}

/// `GET /api/cockpit-terminals/commits?id=[&details=1]`. The commits the Claude Session running in a
/// Cockpit Terminal made that its repositories still have, and the pull request it created (empty
/// until one is detected). `details=1` adds the pull request's title as far as GitHub has been asked,
/// and starts asking, without waiting.
pub(crate) async fn cockpit_terminal_commits(
    State(state): State<AppState>,
    Query(query): Query<CommitsQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let Some((cwd, sid)) = control.hub.claude_session_of(&query.id) else {
        return Json(SessionCommitsResponse { commits: Vec::new(), pull_request: None }).into_response();
    };
    let work = control.projects.session_git_work(&cwd, &sid).await;
    let github = (query.details.as_deref() == Some("1")).then_some(control.github_details.as_ref());
    Json(SessionCommitsResponse {
        commits: control.session_commits.commits(&work).await,
        pull_request: crate::session_commits::pull_request(&work, github),
    })
    .into_response()
}

#[derive(Deserialize)]
pub(crate) struct CommitPatchQuery {
    id: String,
    sha: String,
}

/// `GET /api/cockpit-terminals/commit-patch?id=&sha=`: `git show --stat --patch` of one commit the
/// commits response listed, by its full sha, as plain text that is never sniffed into something else.
pub(crate) async fn cockpit_terminal_commit_patch(
    State(state): State<AppState>,
    Query(query): Query<CommitPatchQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let patch = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid))
            if crate::session_commits::is_sha(&query.sha)
                && control.sessions.get(&query.id).await.is_some() =>
        {
            let work = control.projects.session_git_work(&cwd, &sid).await;
            control.session_commits.patch(&work, &query.sha).await
        }
        _ => None,
    };
    let mut res = match patch {
        Some(patch) => {
            let mut res = patch.into_response();
            res.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            );
            res
        }
        None => json_error(StatusCode::NOT_FOUND, "no such commit"),
    };
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

/// `GET /api/cockpit-terminals/stats?id=`. What the Claude Session running in a Cockpit Terminal did,
/// as events oldest first (empty until one is detected).
pub(crate) async fn cockpit_terminal_stats(
    State(state): State<AppState>,
    Query(query): Query<CockpitTerminalQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let events = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.session_events(&cwd, &sid).await,
        None => Vec::new(),
    };
    Json(SessionStatsResponse { events }).into_response()
}

#[derive(Deserialize)]
pub(crate) struct SearchQuery {
    #[serde(default)]
    q: String,
}

/// `GET /api/cockpit-terminals/search?q=`. The Timeline events of each open Cockpit Terminal's current
/// Claude Session that hold `q`, read as the stats route reads them.
pub(crate) async fn cockpit_terminals_search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if query.q.trim().chars().count() < MIN_QUERY_CHARS {
        return Json(SessionSearchResponse { terminals: Vec::new() }).into_response();
    }
    let sources: Vec<(String, String, String)> = control
        .sessions
        .entries()
        .await
        .into_iter()
        .filter_map(|(id, _, _)| {
            let (cwd, sid) = control.hub.claude_session_of(&id)?;
            Some((id, cwd, sid))
        })
        .collect();
    let timelines = futures_util::future::join_all(sources.into_iter().map(|(id, cwd, sid)| async move {
        (id, control.projects.session_events(&cwd, &sid).await)
    }))
    .await;
    Json(SessionSearchResponse {
        terminals: search_timelines(timelines, &query.q),
    })
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubagentStatsQuery {
    id: String,
    agent_id: String,
}

/// `GET /api/cockpit-terminals/subagent-stats?id=&agentId=`. What one subagent of the Claude Session
/// running in a Cockpit Terminal did, read from its own transcript as it is written, oldest first
/// (empty when there is no such transcript).
pub(crate) async fn cockpit_terminal_subagent_stats(
    State(state): State<AppState>,
    Query(query): Query<SubagentStatsQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if !is_agent_id(&query.agent_id) {
        return json_error(StatusCode::BAD_REQUEST, "invalid agent id");
    }
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let events = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.subagent_events(&cwd, &sid, &query.agent_id).await,
        None => Vec::new(),
    };
    Json(SessionStatsResponse { events }).into_response()
}

const HISTORY_PAGE_ITEMS: usize = 50;
const HISTORY_MAX_PAGE_ITEMS: usize = 500;

#[derive(Deserialize)]
pub(crate) struct HistoryQuery {
    id: String,
    before: Option<usize>,
    limit: Option<usize>,
}

/// The page of `total` items that ends just before `before` (the newest when omitted), and where the
/// next older page ends.
fn history_page(total: usize, before: Option<usize>, limit: Option<usize>) -> (std::ops::Range<usize>, Option<usize>) {
    let end = before.map_or(total, |b| b.min(total));
    let limit = limit.unwrap_or(HISTORY_PAGE_ITEMS).clamp(1, HISTORY_MAX_PAGE_ITEMS);
    let start = end.saturating_sub(limit);
    (start..end, (start > 0).then_some(start))
}

/// `GET /api/cockpit-terminals/history?id=[&before=][&limit=]`. A page of the conversation of the
/// Claude Session running in a Cockpit Terminal, read from its transcript, oldest first. Items are
/// numbered from the first, so `nextBefore` keeps pointing at the same item while the conversation
/// grows.
pub(crate) async fn cockpit_terminal_history(
    State(state): State<AppState>,
    Query(query): Query<HistoryQuery>,
) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    if control.sessions.get(&query.id).await.is_none() {
        return json_error(StatusCode::NOT_FOUND, "no such cockpit terminal");
    }
    let items = match control.hub.claude_session_of(&query.id) {
        Some((cwd, sid)) => control.projects.conversation(&cwd, &sid).await,
        None => Default::default(),
    };
    let (page, next_before) = history_page(items.len(), query.before, query.limit);
    Json(CockpitTerminalHistoryResponse {
        items: items[page].to_vec(),
        next_before,
    })
    .into_response()
}

/// `GET /api/background-tasks`. The background Bash tasks of every Cockpit Terminal's most recent
/// Claude Session, running or not.
pub(crate) async fn background_tasks(State(state): State<AppState>) -> Response {
    let Some(control) = state.control.as_ref() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session services not available",
        );
    };
    let sources = control.hub.claude_session_sources();
    control
        .projects
        .keep_background_task_scans(sources.iter().map(|s| (s.cwd.as_str(), s.sid.as_str())));
    let mut found: Vec<(ClaudeSessionSource, TaskRecord)> = Vec::new();
    for source in sources {
        for record in control.projects.background_tasks(&source.cwd, &source.sid).await {
            found.push((source.clone(), record));
        }
    }
    let alive: std::collections::HashSet<(String, String)> = if found.iter().any(|(_, r)| r.end.is_none()) {
        crate::shells::parse_lsof_fd_outputs(&LsofAdapter.fd1_outputs().await)
            .into_iter()
            .map(|o| (o.sid, o.task_id))
            .collect()
    } else {
        Default::default()
    };
    let tasks = tokio::task::spawn_blocking(move || {
        found
            .into_iter()
            .map(|(source, record)| {
                // An MCP task runs inside Claude Code and does not outlive it.
                let process_alive = match record.launch.kind {
                    BackgroundTaskKind::Shell => alive.contains(&(source.sid.clone(), record.launch.task_id.clone())),
                    BackgroundTaskKind::Mcp => source.claude_alive,
                };
                background_task_of(source, record, process_alive)
            })
            .collect()
    })
    .await
    .unwrap_or_default();
    Json(BackgroundTasksResponse { tasks }).into_response()
}

fn background_task_of(source: ClaudeSessionSource, record: TaskRecord, process_alive: bool) -> BackgroundTask {
    let phase = task_phase(record.end.is_some(), process_alive, source.claude_alive);
    let facts = record
        .launch
        .output_path
        .as_deref()
        .map(|p| read_output_facts(std::path::Path::new(p), phase == BackgroundTaskPhase::Running))
        .unwrap_or_default();
    let (last_line, last_line_repeats) = facts.last_line.map_or((None, 0), |(l, n)| (Some(l), n));
    let end = record.end;
    BackgroundTask {
        cockpit_terminal_id: source.cockpit_terminal_id,
        org: source.org,
        repo: source.repo,
        cwd: source.cwd,
        sid: source.sid,
        title: source.title,
        task_id: record.launch.task_id,
        kind: record.launch.kind,
        description: record.launch.description,
        command: record.launch.command,
        started_at: record.launch.started_at_ms,
        phase,
        end_status: end.as_ref().map(|e| e.status.clone()),
        exit_code: end.as_ref().and_then(|e| e.exit_code),
        ended_at: end.and_then(|e| e.ended_at_ms),
        output_modified_at: facts.modified_at_ms,
        last_line,
        last_line_repeats,
    }
}

#[derive(Deserialize)]
pub(crate) struct FaviconQuery {
    origin: String,
}

/// `GET /api/session-links/favicon?origin=` for `<img>`: a favicon the links response has offered,
/// served only from the cache. The bytes come from another site, so they are never sniffed into
/// something else and never run as a page of this origin.
pub(crate) async fn session_link_favicon(
    State(state): State<AppState>,
    Query(query): Query<FaviconQuery>,
) -> Response {
    let cached = state
        .control
        .as_ref()
        .and_then(|control| control.page_details.favicon(&query.origin))
        .and_then(|favicon| {
            let content_type = HeaderValue::from_str(&favicon.content_type).ok()?;
            Some((content_type, favicon))
        });
    let mut res = match cached {
        Some((content_type, favicon)) => {
            let mut res = favicon.bytes.clone().into_response();
            res.headers_mut().insert(header::CONTENT_TYPE, content_type);
            res.headers_mut().insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(MEDIA_CSP),
            );
            res
        }
        None => json_error(StatusCode::NOT_FOUND, "no favicon cached"),
    };
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

// ---- session save/restore REST wiring (owned registry + in-process HTTP) ----

#[cfg(test)]
mod sessions_persist_rest_tests {
    use super::history_page;
    use crate::control::{ConfigView, ControlHub, ControlServices};
    use crate::github_details::{GithubDetails, GithubDetailsCache};
    use crate::page_details::{Favicon, PageDetails, PageDetailsCache};
    use crate::protocol::GithubState;
    use crate::session_launch::{plan_new_session, plan_to_config};
    use crate::session_registry::{SessionMeta, SessionRegistry};
    use crate::status_poller::StateSnapshot;
    use crate::term_registry::TermRegistry;
    use crate::{build_router, ServerConfig};
    use axum::body::{to_bytes, Body};
    use axum::http::{Request as HttpRequest, StatusCode};
    use std::collections::BTreeMap;
    use std::sync::Arc;
    use tower::ServiceExt;

    const OK_HOST: &str = "127.0.0.1:8790";

    fn empty_snapshot() -> StateSnapshot {
        StateSnapshot {
            sessions: vec![],
            orgs: vec![],
            org_colors: BTreeMap::new(),
            org_aliases: BTreeMap::new(),
        }
    }

    /// Owned services without a poller (the persist handlers only look at sessions and launch_claude,
    /// so the rest can be bogus).
    fn services(sessions: Arc<SessionRegistry>) -> ControlServices {
        services_seeing(sessions, empty_snapshot(), std::env::temp_dir())
    }

    fn services_seeing(
        sessions: Arc<SessionRegistry>,
        snapshot: StateSnapshot,
        projects_root: std::path::PathBuf,
    ) -> ControlServices {
        let (refresh, rx) = tokio::sync::mpsc::channel(8);
        drop(rx);
        ControlServices {
            hub: ControlHub::new(ConfigView::default(), vec![], snapshot),
            refresh,
            repos: crate::repos::shared_repos(vec![], Default::default(), Default::default()),
            launch_claude: true,
            terms: Arc::new(std::sync::Mutex::new(TermRegistry::new())),
            sessions,
            hook_events: Arc::new(crate::hook_event_store::HookEventStore::new()),
            session_models: Arc::new(crate::session_model_store::SessionModelStore::new()),
            projects: Arc::new(crate::claude_projects::ClaudeProjectsAdapter::new(projects_root)),
            github_details: Arc::default(),
            page_details: Arc::default(),
            session_commits: Arc::default(),
            heartbeat: crate::control::HEARTBEAT_INTERVAL,
            notify_mode: crate::hooks::NotifyMode::Web,
            notify_history: true,
            mac_notify: std::sync::Arc::new(|_| {}),
            config_path: None,
            claude_settings: None,
            app_version: None,
        }
    }

    fn app(dir: &std::path::Path, sessions: Arc<SessionRegistry>) -> axum::Router {
        build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            control: Some(services(sessions)),
            saves_dir: Some(dir.to_path_buf()),
            ..Default::default()
        })
    }

    async fn send(app: axum::Router, method: &str, uri: &str, body: &str) -> (StatusCode, String) {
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
    async fn save_empty_registry_returns_409_with_code() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, b) = send(app(dir.path(), sessions), "POST", "/api/sessions/save?token=t", "").await;
        assert_eq!(s, StatusCode::CONFLICT);
        // PersistError responses carry a `code` (drop-in contract).
        assert!(b.contains(r#""code":"save_empty""#), "body: {b}");
    }

    #[tokio::test]
    async fn restore_missing_file_returns_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "POST", "/api/sessions/restore?token=t", "{}").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn restore_empty_file_returns_422() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("last.tsv"), "").unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "POST", "/api/sessions/restore?token=t", "{}").await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn restore_bad_filename_returns_400() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(
            app(dir.path(), sessions),
            "POST",
            "/api/sessions/restore?token=t",
            r#"{"file":"../escape.tsv"}"#,
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn wrong_method_returns_405() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/sessions/save?token=t", "").await;
        assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn restore_happy_returns_camelcase_body() {
        let dir = tempfile::tempdir().unwrap();
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        std::fs::write(
            dir.path().join("last.tsv"),
            format!("1\talpha\t/tmp\t{sid}\n"),
        )
        .unwrap();
        let sessions = Arc::new(SessionRegistry::new());

        let (s, b) = send(
            app(dir.path(), sessions.clone()),
            "POST",
            "/api/sessions/restore?token=t",
            "{}",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        // Enforce the camelCase contract of the response body (restored / warnings / backupPath) at the HTTP layer.
        assert!(b.contains(r#""restored":1"#), "body: {b}");
        assert!(b.contains(r#""warnings":[]"#), "body: {b}");
        // Since the pre-restore registry is empty, backupPath is null (camelCase, nullified).
        assert!(b.contains(r#""backupPath":null"#), "body: {b}");

        for id in sessions.list().await {
            sessions.remove(&id).await;
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn save_happy_writes_last_and_returns_body() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let sid = "579fa8cf-4901-45cb-b9ec-17e229231a37";
        let plan = plan_new_session(sid, "/tmp", "alpha", false, None, "/bin/sh", "claude", None, &[]);
        sessions
            .create_with_meta(
                sid.to_string(),
                plan_to_config(&plan),
                SessionMeta {
                    cwd: "/tmp".to_string(),
                    wname: "alpha".to_string(),
                    claude_session: None,
                },
            )
            .await
            .unwrap();

        let (s, b) = send(
            app(dir.path(), sessions.clone()),
            "POST",
            "/api/sessions/save?token=t",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains(r#""saved":1"#), "body: {b}");
        assert!(b.contains(r#""skipped":[]"#), "body: {b}");
        assert!(std::fs::read_to_string(dir.path().join("last.tsv"))
            .unwrap()
            .contains(sid));

        for id in sessions.list().await {
            sessions.remove(&id).await;
        }
    }

    async fn sessions_running(script: &str) -> Arc<SessionRegistry> {
        let sessions = Arc::new(SessionRegistry::new());
        let mut cmd = portable_pty::CommandBuilder::new("sh");
        cmd.arg("-c");
        cmd.arg(script);
        cmd.env("TERM", "xterm-256color");
        sessions
            .create("t1".to_string(), crate::pty_host::PtyConfig::new(cmd))
            .await
            .unwrap();
        sessions
    }

    #[tokio::test]
    async fn last_activity_lists_each_terminal_with_its_epoch_ms() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            app(dir.path(), sessions.clone()),
            "GET",
            "/api/cockpit-terminals/last-activity",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        let terminals = body["terminals"].as_array().unwrap();
        assert_eq!(terminals.len(), 1);
        assert_eq!(terminals[0]["cockpitTerminalId"], "t1");
        assert!(terminals[0]["lastActivityAt"].as_u64().unwrap() > 1_600_000_000_000);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn tail_returns_the_last_screen_lines() {
        let dir = tempfile::tempdir().unwrap();
        let sessions =
            sessions_running("for i in $(seq 1 15); do echo line-$i; done; sleep 5").await;
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        let (s, b) = send(
            app(dir.path(), sessions.clone()),
            "GET",
            "/api/cockpit-terminals/tail?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        let lines: Vec<&str> = body["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| l.as_str().unwrap())
            .collect();
        let expected: Vec<String> = (6..=15).map(|i| format!("line-{i}")).collect();
        assert_eq!(lines, expected);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn tail_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(
            app(dir.path(), sessions),
            "GET",
            "/api/cockpit-terminals/tail?id=missing",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    const LINKS_CWD: &str = "/Users/test/workspace/org/repo";
    const LINKS_SID: &str = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";

    fn snapshot_with_claude(cockpit_terminal_id: &str, sid: Option<&str>) -> StateSnapshot {
        let info = serde_json::from_value(serde_json::json!({
            "cockpitTerminalId": cockpit_terminal_id,
            "name": "repo",
            "org": "org",
            "repo": "repo",
            "cwd": LINKS_CWD,
            "state": "idle",
            "title": null,
            "sid": sid,
            "active": true,
        }))
        .unwrap();
        StateSnapshot {
            sessions: vec![info],
            ..empty_snapshot()
        }
    }

    fn links_app(
        dir: &std::path::Path,
        sessions: Arc<SessionRegistry>,
        snapshot: StateSnapshot,
        projects_root: &std::path::Path,
    ) -> axum::Router {
        links_app_looking_up(dir, sessions, snapshot, projects_root, Arc::default())
    }

    fn links_app_fetching_pages(
        dir: &std::path::Path,
        sessions: Arc<SessionRegistry>,
        snapshot: StateSnapshot,
        projects_root: &std::path::Path,
        page_details: Arc<PageDetailsCache>,
    ) -> axum::Router {
        let mut services = services_seeing(sessions, snapshot, projects_root.to_path_buf());
        services.page_details = page_details;
        build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            control: Some(services),
            saves_dir: Some(dir.to_path_buf()),
            ..Default::default()
        })
    }

    fn links_app_looking_up(
        dir: &std::path::Path,
        sessions: Arc<SessionRegistry>,
        snapshot: StateSnapshot,
        projects_root: &std::path::Path,
        github_details: Arc<GithubDetailsCache>,
    ) -> axum::Router {
        let mut services = services_seeing(sessions, snapshot, projects_root.to_path_buf());
        services.github_details = github_details;
        build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            control: Some(services),
            saves_dir: Some(dir.to_path_buf()),
            ..Default::default()
        })
    }

    #[tokio::test]
    async fn links_lists_the_claude_sessions_links_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let project_dir = projects
            .path()
            .join(crate::jsonl::claude_project_dir_name(LINKS_CWD));
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::write(
            project_dir.join(format!("{LINKS_SID}.jsonl")),
            r#"{"type":"user","message":{"content":"https://github.com/o/r/pull/7/files"}}"#,
        )
        .unwrap();
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            links_app(
                dir.path(),
                sessions.clone(),
                snapshot_with_claude("t1", Some(LINKS_SID)),
                projects.path(),
            ),
            "GET",
            "/api/cockpit-terminals/links?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"links": [{
                "url": "https://github.com/o/r/pull/7",
                "tab": "conversation",
                "kind": "pr",
                "source": "user",
                "github": {"owner": "o", "repo": "r", "number": 7},
            }]})
        );
        sessions.shutdown_all().await;
    }

    fn write_links_transcript(projects: &std::path::Path, line: &str) {
        let project_dir = projects.join(crate::jsonl::claude_project_dir_name(LINKS_CWD));
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::write(project_dir.join(format!("{LINKS_SID}.jsonl")), line).unwrap();
    }

    #[tokio::test]
    async fn last_activity_of_a_claude_session_is_its_last_prompt_not_the_spawn() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(
            projects.path(),
            concat!(
                r#"{"type":"user","timestamp":"2026-11-09T01:00:00Z","message":{"content":"fix it"}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-11-09T01:05:00Z","message":{"content":[{"type":"text","text":"done"}]}}"#,
                "\n",
            ),
        );
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/last-activity", "").await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(body["terminals"][0]["lastActivityAt"], 1_794_186_000_000u64);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn links_carry_github_titles_only_when_details_are_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(
            projects.path(),
            r#"{"type":"user","message":{"content":"https://github.com/o/r/pull/7"}}"#,
        );
        let lookups = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&lookups);
        let github_details = Arc::new(GithubDetailsCache::with_fetch(
            Arc::new(move |_| {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Box::pin(async {
                    Some(GithubDetails {
                        title: "Add links".into(),
                        state: GithubState::Merged,
                        is_pull_request: true,
                    })
                })
            }),
            Arc::new(std::time::Instant::now),
        ));
        let sessions = sessions_running("sleep 5").await;
        let app = links_app_looking_up(
            dir.path(),
            sessions.clone(),
            snapshot_with_claude("t1", Some(LINKS_SID)),
            projects.path(),
            github_details,
        );
        let github_of = |body: &str| {
            serde_json::from_str::<serde_json::Value>(body).unwrap()["links"][0]["github"].clone()
        };

        let (_, plain) = send(app.clone(), "GET", "/api/cockpit-terminals/links?id=t1", "").await;
        assert_eq!(github_of(&plain), serde_json::json!({"owner": "o", "repo": "r", "number": 7}));
        assert_eq!(lookups.load(std::sync::atomic::Ordering::SeqCst), 0);

        let detailed_uri = "/api/cockpit-terminals/links?id=t1&details=1";
        let (_, first) = send(app.clone(), "GET", detailed_uri, "").await;
        assert_eq!(github_of(&first)["title"], serde_json::Value::Null);
        let mut found = serde_json::Value::Null;
        for _ in 0..100 {
            let (_, body) = send(app.clone(), "GET", detailed_uri, "").await;
            found = github_of(&body);
            if found.get("title").is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            found,
            serde_json::json!({"owner": "o", "repo": "r", "number": 7, "title": "Add links", "state": "merged"})
        );
        assert_eq!(lookups.load(std::sync::atomic::Ordering::SeqCst), 1);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn background_tasks_lists_launches_and_ends_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let launch = |tu: &str, task: &str| {
            [
                serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tu, "name": "Bash",
                    "input": {"command": "make ci", "description": "Run CI", "run_in_background": true}}]}}).to_string(),
                serde_json::json!({"type": "user", "timestamp": "2026-11-19T07:51:33.778Z",
                    "message": {"content": [{"type": "tool_result", "tool_use_id": tu, "content": "started"}]},
                    "toolUseResult": {"backgroundTaskId": task}}).to_string(),
            ]
            .join("\n")
        };
        let notice = serde_json::json!({"type": "attachment", "timestamp": "2026-11-19T07:52:00.000Z", "attachment": {
            "type": "queued_command", "commandMode": "task-notification",
            "prompt": "<task-notification>\n<task-id>b2</task-id>\n<status>failed</status>\n<summary>failed with exit code 3</summary>\n</task-notification>"}}).to_string();
        let mcp = serde_json::json!({"type": "user", "timestamp": "2026-11-19T07:53:00.000Z", "message": {"content": [{
            "type": "tool_result", "tool_use_id": "tu3", "content": [{"type": "text",
                "text": "MCP tool \"browser/evaluate\" is still running after 120s. It was moved to the background as task k1 and keeps running."}]}]}}).to_string();
        write_links_transcript(
            projects.path(),
            &format!("{}\n{}\n{notice}\n{mcp}\n", launch("tu1", "b1"), launch("tu2", "b2")),
        );
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let (s, b) = send(app, "GET", "/api/background-tasks", "").await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        let task = |i: usize, key: &str| body["tasks"][i][key].clone();
        assert_eq!(task(0, "taskId"), "b1");
        assert_eq!(task(0, "cockpitTerminalId"), "t1");
        assert_eq!(task(0, "description"), "Run CI");
        assert_eq!(task(0, "command"), "make ci");
        assert_eq!(task(0, "startedAt"), 1_795_074_693_778u64);
        assert_eq!(task(0, "lastLineRepeats"), 0);
        assert_ne!(task(0, "phase"), "running");
        assert_eq!(task(1, "phase"), "ended");
        assert_eq!(task(1, "endStatus"), "failed");
        assert_eq!(task(1, "exitCode"), 3);
        assert_eq!(task(1, "endedAt"), 1_795_074_720_000u64);
        assert_eq!(task(0, "kind"), "shell");
        assert_eq!(task(2, "kind"), "mcp");
        assert_eq!(task(2, "taskId"), "k1");
        assert_eq!(task(2, "command"), "browser/evaluate");
        assert_eq!(task(2, "description"), "");
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn links_of_a_terminal_without_a_claude_session_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            links_app(
                dir.path(),
                sessions.clone(),
                snapshot_with_claude("t1", None),
                projects.path(),
            ),
            "GET",
            "/api/cockpit-terminals/links?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"links":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn links_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(
            app(dir.path(), sessions),
            "GET",
            "/api/cockpit-terminals/links?id=missing",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    const PASTED_PNG_LINE: &str = r#"{"type":"user","uuid":"u1","timestamp":"2026-12-18T05:11:15.021Z","imagePasteIds":[1],"message":{"content":[{"type":"text","text":"[Image #1]"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}}"#;

    #[tokio::test]
    async fn images_list_the_claude_sessions_images_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), PASTED_PNG_LINE);
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/images?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"images": [{
                "key": "u1:0",
                "tab": "pasted",
                "pasteNumber": 1,
                "source": "user",
                "mediaType": "image/png",
                "byteLength": 8,
                "timestamp": 1_797_570_675_021u64,
            }]})
        );
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn images_of_a_terminal_without_a_claude_session_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", None), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/images?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"images":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn images_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/cockpit-terminals/images?id=missing", "").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn an_image_is_served_as_inert_bytes_of_its_media_type() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), PASTED_PNG_LINE);
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let req = HttpRequest::builder()
            .uri("/api/cockpit-terminals/image?id=t1&key=u1%3A0&token=t")
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let headers = resp.headers();
        assert_eq!(headers[axum::http::header::CONTENT_TYPE], "image/png");
        assert_eq!(headers[axum::http::header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(
            headers[axum::http::header::CONTENT_SECURITY_POLICY],
            crate::media_type::MEDIA_CSP
        );
        assert_eq!(headers[axum::http::header::CACHE_CONTROL], "private, max-age=3600");
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert_eq!(&bytes[..], b"\x89PNG\r\n\x1a\n");

        for uri in [
            "/api/cockpit-terminals/image?id=t1&key=u1%3A1",
            "/api/cockpit-terminals/image?id=t1&key=other%3A0",
            "/api/cockpit-terminals/image?id=missing&key=u1%3A0",
        ] {
            let (s, _) = send(app.clone(), "GET", uri, "").await;
            assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
        }
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn the_image_route_needs_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let req = HttpRequest::builder()
            .uri("/api/cockpit-terminals/image?id=t1&key=u1%3A0")
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app(dir.path(), sessions).oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    /// A Claude config directory whose prompt history holds one paste into `LINKS_SID`.
    fn claude_config_with_a_paste() -> tempfile::TempDir {
        let config = tempfile::tempdir().unwrap();
        let line = serde_json::json!({
            "display": "see [Pasted text #2 +2 lines]",
            "pastedContents": {"2": {"id": 2, "type": "text", "content": "first\nsecond\nthird"}},
            "timestamp": 1_797_570_675_021u64,
            "sessionId": LINKS_SID,
        });
        std::fs::write(config.path().join("history.jsonl"), format!("{line}\n")).unwrap();
        config
    }

    #[tokio::test]
    async fn pasted_texts_list_the_claude_sessions_pastes_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let config = claude_config_with_a_paste();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), &config.path().join("projects"));
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/pasted-texts?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"pastedTexts": [{
                "key": "1797570675021:2",
                "pasteNumber": 2,
                "lineCount": 2,
                "preview": ["first", "second"],
                "timestamp": 1_797_570_675_021u64,
            }]})
        );
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn pasted_texts_of_a_terminal_without_a_claude_session_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let config = claude_config_with_a_paste();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", None), &config.path().join("projects"));
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/pasted-texts?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"pastedTexts":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn pasted_texts_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/cockpit-terminals/pasted-texts?id=missing", "").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_pasted_text_is_served_in_full_as_plain_text() {
        let dir = tempfile::tempdir().unwrap();
        let config = claude_config_with_a_paste();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), &config.path().join("projects"));
        let req = HttpRequest::builder()
            .uri("/api/cockpit-terminals/pasted-text?id=t1&key=1797570675021%3A2&token=t")
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let headers = resp.headers();
        assert_eq!(headers[axum::http::header::CONTENT_TYPE], "text/plain; charset=utf-8");
        assert_eq!(headers[axum::http::header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert_eq!(&bytes[..], b"first\nsecond\nthird");

        for uri in [
            "/api/cockpit-terminals/pasted-text?id=t1&key=1797570675021%3A3",
            "/api/cockpit-terminals/pasted-text?id=t1&key=garbage",
            "/api/cockpit-terminals/pasted-text?id=missing&key=1797570675021%3A2",
        ] {
            let (s, _) = send(app.clone(), "GET", uri, "").await;
            assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
        }
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn the_pasted_text_route_needs_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let req = HttpRequest::builder()
            .uri("/api/cockpit-terminals/pasted-text?id=t1&key=1%3A1")
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app(dir.path(), sessions).oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    const TASK_LINES: &str = concat!(
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c1","name":"TaskCreate","input":{"subject":"Run the tests","activeForm":"Running the tests"}}]}}"#,
        "\n",
        r#"{"type":"user","toolUseResult":{"task":{"id":"1","subject":"Run the tests"}},"message":{"content":[{"type":"tool_result","tool_use_id":"c1","content":"Task #1 created successfully: Run the tests"}]}}"#,
        "\n",
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c2","name":"TaskCreate","input":{"subject":"Fix the lint"}}]}}"#,
        "\n",
        r#"{"type":"user","toolUseResult":{"task":{"id":"2","subject":"Fix the lint"}},"message":{"content":[{"type":"tool_result","tool_use_id":"c2","content":"Task #2 created successfully: Fix the lint"}]}}"#,
        "\n",
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"u1","name":"TaskUpdate","input":{"taskId":"1","status":"in_progress"}}]}}"#,
        "\n",
        r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"u1","content":"Updated task #1 status"}]}}"#,
    );

    #[tokio::test]
    async fn tasks_list_the_claude_sessions_task_list_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), TASK_LINES);
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/tasks?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"tasks": [
                {"id": "1", "subject": "Run the tests", "activeForm": "Running the tests", "status": "in_progress"},
                {"id": "2", "subject": "Fix the lint", "status": "pending"},
            ]})
        );
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn tasks_of_a_terminal_without_a_claude_session_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", None), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/tasks?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"tasks":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn tasks_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/cockpit-terminals/tasks?id=missing", "").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    /// A repository with one commit, and the transcript lines that recorded it and created a pull request.
    fn committed_repo(repo: &std::path::Path) -> (String, String) {
        crate::git::tests::init_repo(repo);
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(["log", "-1", "--format=%H%x00%h"])
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        let (sha, short) = text.trim().split_once('\0').unwrap();
        let lines = [
            serde_json::json!({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "git commit -m init"}}]}}),
            serde_json::json!({"type": "user", "cwd": repo, "message": {"content": [{"type": "tool_result", "tool_use_id": "b1", "content": "ok"}]},
                "toolUseResult": {"stdout": "", "gitOperation": {"commit": {"sha": &sha[..9], "kind": "committed", "branch": "main"}}}}),
            serde_json::json!({"type": "user", "cwd": repo, "message": {"content": [{"type": "tool_result", "tool_use_id": "b2", "content": "ok"}]},
                "toolUseResult": {"stdout": "", "gitOperation": {"pr": {"number": 7, "url": "https://github.com/o/r/pull/7", "action": "created"}}}}),
        ];
        let jsonl = lines.iter().map(|l| l.to_string()).collect::<Vec<_>>().join("\n");
        (format!("{sha}|{short}"), jsonl)
    }

    #[tokio::test]
    async fn commits_list_the_claude_sessions_commits_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let (shas, jsonl) = committed_repo(repo.path());
        let (sha, short) = shas.split_once('|').unwrap();
        write_links_transcript(projects.path(), &jsonl);
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/commits?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        let mut body: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert!(body["commits"][0]["timestamp"].as_u64().unwrap() > 0);
        body["commits"][0]["timestamp"] = serde_json::json!(0);
        assert_eq!(
            body,
            serde_json::json!({
                "commits": [{"sha": sha, "shortSha": short, "subject": "init", "branch": "main",
                    "timestamp": 0, "added": 1, "removed": 0, "pushed": false, "merge": false}],
                "pullRequest": {"number": 7, "url": "https://github.com/o/r/pull/7"},
            })
        );
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn commit_patch_serves_only_a_listed_commit_as_plain_text() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let (shas, jsonl) = committed_repo(repo.path());
        let (sha, short) = shas.split_once('|').unwrap();
        write_links_transcript(projects.path(), &jsonl);
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", Some(LINKS_SID)), projects.path());
        let req = HttpRequest::builder()
            .uri(format!("/api/cockpit-terminals/commit-patch?id=t1&sha={sha}"))
            .header("host", OK_HOST)
            .header("x-zashiki-token", "t")
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[axum::http::header::CONTENT_TYPE], "text/plain; charset=utf-8");
        assert_eq!(resp.headers()[axum::http::header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        let text = String::from_utf8(to_bytes(resp.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap();
        assert!(text.contains("+base"));

        for uri in [
            format!("/api/cockpit-terminals/commit-patch?id=t1&sha={short}"),
            "/api/cockpit-terminals/commit-patch?id=t1&sha=0123456789abcdef0123456789abcdef01234567".to_string(),
            "/api/cockpit-terminals/commit-patch?id=t1&sha=HEAD".to_string(),
            format!("/api/cockpit-terminals/commit-patch?id=missing&sha={sha}"),
        ] {
            let (s, _) = send(app.clone(), "GET", &uri, "").await;
            assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
        }
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn commits_of_a_terminal_without_a_claude_session_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let app = links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", None), projects.path());
        let (s, b) = send(app, "GET", "/api/cockpit-terminals/commits?id=t1", "").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"commits":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn commits_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/cockpit-terminals/commits?id=missing", "").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn stats_list_the_claude_sessions_events_in_wire_shape() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(
            projects.path(),
            &format!(
                r#"{{"type":"assistant","timestamp":"2000-01-01T00:00:00Z","message":{{"content":[{{"type":"tool_use","id":"t","name":"Read","input":{{"file_path":"{LINKS_CWD}/src/a.rs"}}}}]}}}}"#
            ),
        );
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            links_app(
                dir.path(),
                sessions.clone(),
                snapshot_with_claude("t1", Some(LINKS_SID)),
                projects.path(),
            ),
            "GET",
            "/api/cockpit-terminals/stats?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&b).unwrap(),
            serde_json::json!({"events": [{
                "at": 946_684_800_000u64,
                "kind": "read",
                "text": "src/a.rs",
                "tool": "Read",
                "target": "src/a.rs",
            }]})
        );
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn stats_of_a_terminal_without_a_claude_session_are_empty() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            links_app(
                dir.path(),
                sessions.clone(),
                snapshot_with_claude("t1", None),
                projects.path(),
            ),
            "GET",
            "/api/cockpit-terminals/stats?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"events":[]}"#);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn stats_of_an_unknown_terminal_are_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(
            app(dir.path(), sessions),
            "GET",
            "/api/cockpit-terminals/stats?id=missing",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn stats_without_session_services_are_503() {
        let (s, _b) = send(
            build_router(ServerConfig {
                expected_token: Some(secrecy::SecretString::new("t".to_string())),
                ..Default::default()
            }),
            "GET",
            "/api/cockpit-terminals/stats?id=t1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
    }

    async fn search(snapshot: StateSnapshot, projects: &std::path::Path, uri: &str) -> (StatusCode, serde_json::Value) {
        let dir = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(links_app(dir.path(), sessions.clone(), snapshot, projects), "GET", uri, "").await;
        sessions.shutdown_all().await;
        (s, serde_json::from_str(&b).unwrap())
    }

    fn search_transcript() -> String {
        [
            r#"{"type":"user","timestamp":"2000-01-01T00:00:00Z","message":{"content":"deploy acme-api"}}"#,
            r#"{"type":"assistant","timestamp":"2000-01-01T00:00:01Z","message":{"content":[{"type":"tool_use","id":"t","name":"Bash","input":{"command":"make Deploy"}}]}}"#,
        ]
        .join("\n")
    }

    #[tokio::test]
    async fn search_lists_each_open_terminals_hits_with_their_timeline_positions_in_wire_shape() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), &search_transcript());
        let (s, body) = search(
            snapshot_with_claude("t1", Some(LINKS_SID)),
            projects.path(),
            "/api/cockpit-terminals/search?q=deploy",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(body["terminals"].as_array().unwrap().len(), 1);
        assert_eq!(body["terminals"][0]["cockpitTerminalId"], "t1");
        let hits = body["terminals"][0]["hits"].as_array().unwrap();
        assert_eq!(
            hits.iter().map(|hit| (hit["position"].as_u64().unwrap(), hit["event"]["text"].as_str().unwrap())).collect::<Vec<_>>(),
            vec![(1, "make Deploy"), (0, "deploy acme-api")]
        );
        assert_eq!(hits[0]["event"]["kind"], "command");
        assert_eq!(hits[0]["event"]["at"], 946_684_801_000u64);
    }

    #[tokio::test]
    async fn search_with_a_short_or_missing_query_finds_nothing() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), &search_transcript());
        for uri in ["/api/cockpit-terminals/search?q=%20d%20", "/api/cockpit-terminals/search"] {
            let (s, body) = search(snapshot_with_claude("t1", Some(LINKS_SID)), projects.path(), uri).await;
            assert_eq!(s, StatusCode::OK);
            assert_eq!(body, serde_json::json!({"terminals": []}));
        }
    }

    #[tokio::test]
    async fn search_leaves_out_terminals_without_a_claude_session_and_ones_not_open() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), &search_transcript());
        let (_, body) = search(snapshot_with_claude("t1", None), projects.path(), "/api/cockpit-terminals/search?q=deploy").await;
        assert_eq!(body, serde_json::json!({"terminals": []}));
        let (_, body) = search(snapshot_with_claude("t2", Some(LINKS_SID)), projects.path(), "/api/cockpit-terminals/search?q=deploy").await;
        assert_eq!(body, serde_json::json!({"terminals": []}));
    }

    #[tokio::test]
    async fn search_without_session_services_is_503() {
        let (s, _b) = send(
            build_router(ServerConfig {
                expected_token: Some(secrecy::SecretString::new("t".to_string())),
                ..Default::default()
            }),
            "GET",
            "/api/cockpit-terminals/search?q=deploy",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
    }

    fn write_subagent_transcript(projects: &std::path::Path, rel: &str, content: &str) {
        let path = projects
            .join(crate::jsonl::claude_project_dir_name(LINKS_CWD))
            .join(LINKS_SID)
            .join("subagents")
            .join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    async fn subagent_stats(snapshot: StateSnapshot, projects: &std::path::Path, query: &str) -> (StatusCode, String) {
        let dir = tempfile::tempdir().unwrap();
        let sessions = sessions_running("sleep 5").await;
        let answer = send(
            links_app(dir.path(), sessions.clone(), snapshot, projects),
            "GET",
            &format!("/api/cockpit-terminals/subagent-stats?{query}"),
            "",
        )
        .await;
        sessions.shutdown_all().await;
        answer
    }

    #[tokio::test]
    async fn subagent_stats_list_the_agents_own_events_in_wire_shape() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), "");
        write_subagent_transcript(
            projects.path(),
            "nested/agent-a_1-b.jsonl",
            &format!(
                r#"{{"type":"assistant","isSidechain":true,"timestamp":"2000-01-01T00:00:00Z","message":{{"content":[{{"type":"tool_use","id":"t","name":"Read","input":{{"file_path":"{LINKS_CWD}/src/a.rs"}}}}]}}}}"#
            ),
        );
        let (s, b) = subagent_stats(
            snapshot_with_claude("t1", Some(LINKS_SID)),
            projects.path(),
            "id=t1&agentId=a_1-b",
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&b).unwrap(),
            serde_json::json!({"events": [{
                "at": 946_684_800_000u64,
                "kind": "read",
                "text": "src/a.rs",
                "tool": "Read",
                "target": "src/a.rs",
            }]})
        );
    }

    #[tokio::test]
    async fn subagent_stats_of_an_agent_without_a_transcript_are_empty() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), "");
        for snapshot in [snapshot_with_claude("t1", Some(LINKS_SID)), snapshot_with_claude("t1", None)] {
            let (s, b) = subagent_stats(snapshot, projects.path(), "id=t1&agentId=missing").await;
            assert_eq!(s, StatusCode::OK);
            assert_eq!(b, r#"{"events":[]}"#);
        }
    }

    #[tokio::test]
    async fn subagent_stats_take_only_letters_digits_hyphens_and_underscores_as_an_agent_id() {
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), "");
        for agent_id in ["", "..%2Fx", "a%2Fb", "a.b", "a%20b", "%C3%A9"] {
            let (s, _b) = subagent_stats(
                snapshot_with_claude("t1", Some(LINKS_SID)),
                projects.path(),
                &format!("id=t1&agentId={agent_id}"),
            )
            .await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{agent_id}");
        }
        let (s, _b) = subagent_stats(snapshot_with_claude("t1", Some(LINKS_SID)), projects.path(), "id=t1").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn subagent_stats_of_an_unknown_terminal_are_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(
            app(dir.path(), sessions),
            "GET",
            "/api/cockpit-terminals/subagent-stats?id=missing&agentId=a1",
            "",
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    fn history_transcript(prompts: usize) -> String {
        (0..prompts)
            .map(|n| {
                let parent = if n == 0 { "null".to_string() } else { format!(r#""p{}""#, n - 1) };
                format!(
                    r#"{{"type":"user","uuid":"p{n}","parentUuid":{parent},"timestamp":"2000-01-01T00:00:00Z","message":{{"role":"user","content":"prompt {n}"}}}}"#
                ) + "\n"
            })
            .collect()
    }

    async fn history(uri: &str, sid: Option<&str>, transcript: &str) -> (StatusCode, serde_json::Value) {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(projects.path(), transcript);
        let sessions = sessions_running("sleep 5").await;
        let (s, b) = send(
            links_app(dir.path(), sessions.clone(), snapshot_with_claude("t1", sid), projects.path()),
            "GET",
            uri,
            "",
        )
        .await;
        sessions.shutdown_all().await;
        (s, serde_json::from_str(&b).unwrap())
    }

    #[tokio::test]
    async fn history_returns_the_newest_page_of_the_conversation_in_wire_shape() {
        let (s, body) =
            history("/api/cockpit-terminals/history?id=t1&limit=2", Some(LINKS_SID), &history_transcript(3)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            body,
            serde_json::json!({
                "items": [
                    {"kind": "prompt", "text": "prompt 1", "at": 946_684_800_000u64},
                    {"kind": "prompt", "text": "prompt 2", "at": 946_684_800_000u64},
                ],
                "nextBefore": 1,
            })
        );
    }

    #[tokio::test]
    async fn history_pages_back_to_the_first_prompt() {
        let (_, body) = history(
            "/api/cockpit-terminals/history?id=t1&before=1&limit=50",
            Some(LINKS_SID),
            &history_transcript(3),
        )
        .await;
        assert_eq!(body["items"][0]["text"], "prompt 0");
        assert_eq!(body["items"].as_array().unwrap().len(), 1);
        assert_eq!(body["nextBefore"], serde_json::Value::Null);
    }

    #[tokio::test]
    async fn history_of_a_terminal_without_a_claude_session_is_empty() {
        let (s, body) = history("/api/cockpit-terminals/history?id=t1", None, &history_transcript(3)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(body, serde_json::json!({"items": [], "nextBefore": null}));
    }

    #[tokio::test]
    async fn history_of_an_unknown_terminal_is_404() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let (s, _b) = send(app(dir.path(), sessions), "GET", "/api/cockpit-terminals/history?id=missing", "").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_history_page_is_clamped_to_the_conversation() {
        assert_eq!(history_page(10, None, None), (0..10, None));
        assert_eq!(history_page(120, None, None), (70..120, Some(70)));
        assert_eq!(history_page(120, Some(500), Some(10)), (110..120, Some(110)));
        assert_eq!(history_page(120, Some(30), Some(10_000)), (0..30, None));
        assert_eq!(history_page(120, Some(30), Some(0)), (29..30, Some(29)));
    }

    fn example_pages() -> Arc<PageDetailsCache> {
        Arc::new(PageDetailsCache::with_fetch(
            Arc::new(|_| {
                Box::pin(async {
                    Some(PageDetails {
                        title: Some("Example Domain".into()),
                        favicon_origin: "https://example.com".into(),
                        favicon_url: url::Url::parse("https://example.com/favicon.ico").ok(),
                    })
                })
            }),
            Arc::new(|_| {
                Box::pin(async {
                    Some(Arc::new(Favicon {
                        content_type: "image/png".into(),
                        bytes: b"PNGBYTES".to_vec(),
                    }))
                })
            }),
            Arc::new(std::time::Instant::now),
        ))
    }

    #[tokio::test]
    async fn links_carry_a_page_title_and_favicon_once_fetched_and_the_favicon_is_served() {
        let dir = tempfile::tempdir().unwrap();
        let projects = tempfile::tempdir().unwrap();
        write_links_transcript(
            projects.path(),
            r#"{"type":"user","message":{"content":"see https://example.com/page"}}"#,
        );
        let sessions = sessions_running("sleep 5").await;
        let app = links_app_fetching_pages(
            dir.path(),
            sessions.clone(),
            snapshot_with_claude("t1", Some(LINKS_SID)),
            projects.path(),
            example_pages(),
        );
        let favicon_uri = "/api/session-links/favicon?origin=https%3A%2F%2Fexample.com";
        let (before, _) = send(app.clone(), "GET", favicon_uri, "").await;
        assert_eq!(before, StatusCode::NOT_FOUND);

        let (_, plain) = send(app.clone(), "GET", "/api/cockpit-terminals/links?id=t1", "").await;
        let plain: serde_json::Value = serde_json::from_str(&plain).unwrap();
        assert_eq!(plain["links"][0].get("pageTitle"), None);

        let mut link = serde_json::Value::Null;
        for _ in 0..100 {
            let detailed_uri = "/api/cockpit-terminals/links?id=t1&details=1";
            let (_, body) = send(app.clone(), "GET", detailed_uri, "").await;
            link = serde_json::from_str::<serde_json::Value>(&body).unwrap()["links"][0].clone();
            if link.get("faviconOrigin").is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(link["pageTitle"], "Example Domain");
        assert_eq!(link["faviconOrigin"], "https://example.com");

        let req = HttpRequest::builder()
            .uri(format!("{favicon_uri}&token=t"))
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let headers = resp.headers();
        assert_eq!(headers[axum::http::header::CONTENT_TYPE], "image/png");
        assert_eq!(headers[axum::http::header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(
            headers[axum::http::header::CONTENT_SECURITY_POLICY],
            crate::media_type::MEDIA_CSP
        );
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert_eq!(&bytes[..], b"PNGBYTES");

        let (other_origin, _) = send(
            app,
            "GET",
            "/api/session-links/favicon?origin=https%3A%2F%2Fexample.org",
            "",
        )
        .await;
        assert_eq!(other_origin, StatusCode::NOT_FOUND);
        sessions.shutdown_all().await;
    }

    #[tokio::test]
    async fn the_favicon_route_needs_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = Arc::new(SessionRegistry::new());
        let req = HttpRequest::builder()
            .uri("/api/session-links/favicon?origin=https%3A%2F%2Fexample.com")
            .header("host", OK_HOST)
            .body(Body::empty())
            .unwrap();
        let resp = app(dir.path(), sessions).oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }
}
