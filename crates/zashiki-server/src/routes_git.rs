use axum::{
    extract::State,
    http::StatusCode,
    response::IntoResponse,
    response::Response,
    Json,
};
use serde::Deserialize;

use crate::app_state::{resolve_editor, spawn_editor, AppState};
use crate::git;
use crate::wire_support::{guard_file_action, guard_file_path, json_error, json_ok, parse_json_body};

pub(crate) async fn git_open(State(state): State<AppState>, body: axum::body::Bytes) -> Response {
    let (repo_path, file) = match guard_file_action(&state, &body).await {
        Err((status, msg)) => return json_error(status, &msg),
        Ok(v) => v,
    };
    // open only: reject deleted files and symlinks pointing outside the repo (blocking canonicalize runs under spawn_blocking).
    let (rp, f) = (repo_path.clone(), file.clone());
    let rejected = tokio::task::spawn_blocking(move || git::reject_open_target(&rp, &f))
        .await
        .unwrap_or(None);
    if let Some((status, msg)) = rejected {
        return json_error(status, &msg);
    }
    match state.open_file.clone() {
        Some(open) => open(repo_path, file),
        None => {
            let control = state.control.as_ref();
            let configured = control.and_then(|c| c.hub.editor_command());
            let editor = resolve_editor(configured.as_deref(), state.editor.as_str());
            if spawn_editor(editor, &repo_path, &file).is_err() {
                if let Some(control) = control {
                    control.hub.record_boundary_failure(
                        crate::notifications::BoundaryFailure::EditorFailed,
                        crate::now_ms(),
                    );
                }
            }
        }
    }
    json_ok()
}

#[derive(Deserialize)]
struct GitDiffBody {
    #[serde(rename = "repoPath")]
    repo_path: Option<String>,
    file: Option<String>,
    #[serde(default)]
    staged: bool,
    #[serde(default)]
    untracked: bool,
}

pub(crate) async fn git_diff(State(state): State<AppState>, body: axum::body::Bytes) -> Response {
    let parsed: GitDiffBody = match parse_json_body(&body) {
        Err((status, msg)) => return json_error(status, &msg),
        Ok(v) => v,
    };
    let (Some(repo_path), Some(file)) = (parsed.repo_path, parsed.file) else {
        return json_error(StatusCode::BAD_REQUEST, "request failed schema validation");
    };
    if let Err((status, msg)) = guard_file_path(&state, &repo_path, &file).await {
        return json_error(status, &msg);
    }
    let payload = git::diff(
        std::path::Path::new(&repo_path),
        &file,
        parsed.staged,
        parsed.untracked,
    )
    .await;
    Json(payload).into_response()
}

#[cfg(test)]
mod git_file_rest_tests {
    use crate::{build_router, OpenFile, ServerConfig};
    use axum::body::{to_bytes, Body};
    use axum::http::{Request as HttpRequest, StatusCode};
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;

    const OK_HOST: &str = "127.0.0.1:8790";

    async fn request(
        app: axum::Router,
        uri: &str,
        host: Option<&str>,
        extra: &[(&str, &str)],
    ) -> (StatusCode, String) {
        let mut builder = HttpRequest::builder().uri(uri);
        if let Some(h) = host {
            builder = builder.header("host", h);
        }
        for (k, v) in extra {
            builder = builder.header(*k, *v);
        }
        let resp = app
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("run git");
        assert!(status.success(), "git {args:?} failed");
    }

    fn init_repo(p: &Path) {
        std::fs::create_dir_all(p).unwrap();
        git(p, &["init", "-q", "-b", "main"]);
        git(p, &["config", "user.email", "test@example.com"]);
        git(p, &["config", "user.name", "zashiki test"]);
        git(p, &["config", "commit.gpgsign", "false"]);
        std::fs::write(p.join("base.txt"), "base\n").unwrap();
        git(p, &["add", "base.txt"]);
        git(p, &["commit", "-q", "-m", "init"]);
    }

    struct Fixture {
        _root: tempfile::TempDir,
        repo_a: String,
        outside: String,
        conf: std::path::PathBuf,
        opened: Arc<Mutex<Vec<(String, String)>>>,
    }

    fn fixture() -> Fixture {
        let root = tempfile::tempdir().unwrap();
        let base = root.path();
        let repo_a = base.join("org1/repo-a");
        let outside = base.join("outside");
        init_repo(&repo_a);
        init_repo(&outside);
        std::fs::create_dir_all(repo_a.join("src")).unwrap();
        std::fs::write(repo_a.join("README.md"), "# hello\n").unwrap();
        std::fs::write(repo_a.join("src/app.ts"), "export {}\n").unwrap();
        let conf = base.join("repos.conf");
        std::fs::write(&conf, format!("{}\n", base.join("org1").display())).unwrap();
        Fixture {
            repo_a: repo_a.to_string_lossy().into_owned(),
            outside: outside.to_string_lossy().into_owned(),
            conf,
            opened: Arc::new(Mutex::new(Vec::new())),
            _root: root,
        }
    }

    fn app(fx: &Fixture) -> axum::Router {
        let opened = fx.opened.clone();
        let open_file: OpenFile = Arc::new(move |repo_path, file| {
            opened.lock().unwrap().push((repo_path, file));
        });
        build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            repos_conf: Some(fx.conf.clone()),
            open_file: Some(open_file),
            // Small so that 413 can be verified cheaply.
            file_max_bytes: Some(32),
            ..Default::default()
        })
    }

    async fn post(app: axum::Router, uri: &str, body: &str) -> (StatusCode, String) {
        let req = HttpRequest::builder()
            .method("POST")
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
    async fn open_injects_and_rejects_escape() {
        let fx = fixture();
        let (s, _) = post(
            app(&fx),
            "/api/git/open?token=t",
            &format!(r#"{{"repoPath":"{}","file":"base.txt"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            fx.opened.lock().unwrap().as_slice(),
            &[(fx.repo_a.clone(), "base.txt".to_string())]
        );

        // A nonexistent file is 404
        let (s, _) = post(
            app(&fx),
            "/api/git/open?token=t",
            &format!(r#"{{"repoPath":"{}","file":"no-such.txt"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);

        // A symlink outside the repo is 400 and open is not called
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", Path::new(&fx.repo_a).join("sneaky"))
                .unwrap();
            let before = fx.opened.lock().unwrap().len();
            let (s, _) = post(
                app(&fx),
                "/api/git/open?token=t",
                &format!(r#"{{"repoPath":"{}","file":"sneaky"}}"#, fx.repo_a),
            )
            .await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            assert_eq!(fx.opened.lock().unwrap().len(), before);
        }
    }

    #[tokio::test]
    async fn diff_happy_shapes_and_guards() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("base.txt"), "base\nmore\n").unwrap();

        // A changed tracked file returns both versions and line counts.
        let (s, b) = post(
            app(&fx),
            "/api/git/diff?token=t",
            &format!(r#"{{"repoPath":"{}","file":"base.txt"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let v: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(v["oldText"], "base\n");
        assert_eq!(v["newText"], "base\nmore\n");
        assert_eq!(v["binary"], false);
        assert_eq!(v["tooLarge"], false);

        // An untracked file diffs as all-new.
        std::fs::write(Path::new(&fx.repo_a).join("fresh.txt"), "n\n").unwrap();
        let (s, b) = post(
            app(&fx),
            "/api/git/diff?token=t",
            &format!(
                r#"{{"repoPath":"{}","file":"fresh.txt","untracked":true}}"#,
                fx.repo_a
            ),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        let v: serde_json::Value = serde_json::from_str(&b).unwrap();
        assert_eq!(v["oldText"], "");
        assert_eq!(v["newText"], "n\n");

        // Path traversal is 400 and a repo outside the scan is 403.
        let (s, _) = post(
            app(&fx),
            "/api/git/diff?token=t",
            &format!(r#"{{"repoPath":"{}","file":"../repo-b/base.txt"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _) = post(
            app(&fx),
            "/api/git/diff?token=t",
            &format!(r#"{{"repoPath":"{}","file":"base.txt"}}"#, fx.outside),
        )
        .await;
        assert_eq!(s, StatusCode::FORBIDDEN);

        // A missing file field is 400.
        let (s, _) = post(
            app(&fx),
            "/api/git/diff?token=t",
            &format!(r#"{{"repoPath":"{}"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn routing_unknown_405_and_401() {
        let fx = fixture();
        // An unknown endpoint is 404
        let (s, _) = post(app(&fx), "/api/git/nope?token=t", "{}").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
        // GET /api/git/diff (wrong method) is 405
        let (s, _) = request(app(&fx), "/api/git/diff?token=t", Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED);
        // No token is 401
        let (s, _) = request(app(&fx), "/api/git/diff", Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }

    // ---- /api/file ----

    async fn read(app: axum::Router, repo_path: &str, file: &str) -> (StatusCode, String) {
        let q = format!(
            "/api/file?token=t&repoPath={}&file={}",
            urlencoding(repo_path),
            urlencoding(file)
        );
        request(app, &q, Some(OK_HOST), &[]).await
    }

    fn urlencoding(s: &str) -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    }

    #[tokio::test]
    async fn file_read_happy_and_errors() {
        let fx = fixture();
        let (s, b) = read(app(&fx), &fx.repo_a, "README.md").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, "# hello\n");

        // Nonexistent -> 404
        let (s, _) = read(app(&fx), &fx.repo_a, "nope.txt").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
        // Directory -> 400 not a file
        let (s, b) = read(app(&fx), &fx.repo_a, "src").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert_eq!(b, r#"{"error":"not a file"}"#);
        // .. is 400 unsafe
        let (s, _) = read(app(&fx), &fx.repo_a, "../base.txt").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        // A repoPath outside the allowlist is 403 (the org1 directory itself)
        let org1 = Path::new(&fx.repo_a).parent().unwrap().to_string_lossy();
        let (s, _) = read(app(&fx), &org1, "README.md").await;
        assert_eq!(s, StatusCode::FORBIDDEN);
        // Exceeding maxBytes is 413
        std::fs::write(Path::new(&fx.repo_a).join("big.txt"), "x".repeat(100)).unwrap();
        let (s, _) = read(app(&fx), &fx.repo_a, "big.txt").await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn file_read_over_the_cap_is_413_with_the_file_size() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("big.txt"), "x".repeat(100)).unwrap();
        let (s, b) = read(app(&fx), &fx.repo_a, "big.txt").await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(
            b,
            r#"{"error":"file too large to open in the viewer","size":100,"maxBytes":32}"#
        );
    }

    #[tokio::test]
    async fn file_read_limit_lowers_the_cap_but_never_raises_it() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("big.txt"), "x".repeat(100)).unwrap();
        let with_limit = |file: &str, limit: &str| {
            format!(
                "/api/file?token=t&repoPath={}&file={file}&limit={limit}",
                urlencoding(&fx.repo_a)
            )
        };
        // README.md is 8 bytes: refused under limit=4, read under limit=8.
        let (s, b) = request(app(&fx), &with_limit("README.md", "4"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
        assert!(b.contains(r#""size":8"#), "{b}");
        assert!(b.contains(r#""maxBytes":32"#), "{b}"); // the maximum, not the limit
        let (s, b) = request(app(&fx), &with_limit("README.md", "8"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, "# hello\n");
        // A limit above the cap (32 here) does not let a larger file through.
        let (s, _) = request(app(&fx), &with_limit("big.txt", "1000"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
        let (s, _) = request(app(&fx), &with_limit("README.md", "lots"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn file_read_follows_the_live_maximum_from_config() {
        use crate::control::{ConfigView, ControlHub, ControlServices};
        use crate::protocol::FileSizeLimits;
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("big.txt"), "x".repeat(100)).unwrap();
        let config = |max_bytes| ConfigView {
            file_size_limits: FileSizeLimits { confirm_bytes: 16, max_bytes },
            ..Default::default()
        };
        let hub = ControlHub::new(
            config(32),
            vec![],
            crate::status_poller::StateSnapshot {
                sessions: vec![],
                orgs: vec![],
                org_colors: Default::default(),
                org_aliases: Default::default(),
            },
        );
        let live = build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            repos_conf: Some(fx.conf.clone()),
            control: Some(ControlServices::around_hub(hub.clone())),
            ..Default::default()
        });
        let (s, b) = read(live.clone(), &fx.repo_a, "big.txt").await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
        assert!(b.contains(r#""size":100"#), "{b}");
        let (s, _) = read(live.clone(), &fx.repo_a, "README.md").await;
        assert_eq!(s, StatusCode::OK);

        hub.publish_config(config(100));
        let (s, b) = read(live, &fx.repo_a, "big.txt").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b.len(), 100);
    }

    #[tokio::test]
    async fn file_read_decodes_with_the_encoding_param() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("sjis.tsv"), b"\x96\xbc\x91\x4f\n").unwrap();
        let query = |encoding: &str| {
            format!(
                "/api/file?token=t&repoPath={}&file=sjis.tsv&encoding={encoding}",
                urlencoding(&fx.repo_a)
            )
        };
        let (s, b) = request(app(&fx), &query("shift_jis"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, "名前\n");
        // Every value of TEXT_ENCODINGS (packages/shared/src/files.ts) is accepted.
        for encoding in ["utf8", "shift_jis", "euc_jp"] {
            let (s, _) = request(app(&fx), &query(encoding), Some(OK_HOST), &[]).await;
            assert_eq!(s, StatusCode::OK, "{encoding}");
        }
        let (s, b) = request(app(&fx), &query("latin9"), Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert_eq!(b, r#"{"error":"unknown encoding"}"#);
    }

    async fn read_with(
        app: axum::Router,
        repo_path: &str,
        file: &str,
        if_none_match: Option<&str>,
    ) -> (StatusCode, axum::http::HeaderMap, String) {
        let q = format!(
            "/api/file?token=t&repoPath={}&file={}",
            urlencoding(repo_path),
            urlencoding(file)
        );
        let mut builder = HttpRequest::builder().uri(&q).header("host", OK_HOST);
        if let Some(tag) = if_none_match {
            builder = builder.header("if-none-match", tag);
        }
        let resp = app
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, headers, String::from_utf8(bytes.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn file_read_is_not_resent_while_the_version_the_client_has_is_current() {
        let fx = fixture();
        let (s, h, b) = read_with(app(&fx), &fx.repo_a, "README.md", None).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, "# hello\n");
        assert_eq!(h["content-type"], "text/plain; charset=utf-8");
        assert_eq!(h["cache-control"], "no-store");
        let tag = h["etag"].to_str().unwrap().to_string();

        let (s, h, b) = read_with(app(&fx), &fx.repo_a, "README.md", Some(&tag)).await;
        assert_eq!(s, StatusCode::NOT_MODIFIED);
        assert_eq!(b, "");
        assert_eq!(h["etag"].to_str().unwrap(), tag);

        let readme = Path::new(&fx.repo_a).join("README.md");
        std::fs::write(&readme, "# changed\n").unwrap();
        filetime::set_file_mtime(&readme, filetime::FileTime::from_unix_time(1_000_000, 0)).unwrap();
        let (s, h, b) = read_with(app(&fx), &fx.repo_a, "README.md", Some(&tag)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, "# changed\n");
        assert_ne!(h["etag"].to_str().unwrap(), tag);
    }

    #[tokio::test]
    async fn file_read_streams_a_file_larger_than_one_chunk_whole() {
        let fx = fixture();
        let app = build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            repos_conf: Some(fx.conf.clone()),
            ..Default::default()
        });
        let content = "0123456789abcdef".repeat(20_000);
        std::fs::write(Path::new(&fx.repo_a).join("long.txt"), &content).unwrap();
        let (s, b) = read(app, &fx.repo_a, "long.txt").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, content);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn file_read_symlink_escape_is_400() {
        let fx = fixture();
        let root = Path::new(&fx.repo_a).parent().unwrap().parent().unwrap();
        std::fs::write(root.join("secret.txt"), "TOP SECRET\n").unwrap();
        std::os::unix::fs::symlink(root.join("secret.txt"), Path::new(&fx.repo_a).join("escape.txt"))
            .unwrap();
        let (s, _) = read(app(&fx), &fx.repo_a, "escape.txt").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    // ---- /api/media ----

    async fn media_req(
        app: axum::Router,
        repo_path: &str,
        file: &str,
        extra: &[(&str, &str)],
    ) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let q = format!(
            "/api/media?token=t&repoPath={}&file={}",
            urlencoding(repo_path),
            urlencoding(file)
        );
        let mut builder = HttpRequest::builder().uri(&q).header("host", OK_HOST);
        for (k, v) in extra {
            builder = builder.header(*k, *v);
        }
        let resp = app
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, headers, bytes.to_vec())
    }

    #[tokio::test]
    async fn media_read_serves_bytes_with_content_type() {
        let fx = fixture();
        let png = [0x89u8, b'P', b'N', b'G', 1, 2, 3, 4, 5, 6];
        std::fs::write(Path::new(&fx.repo_a).join("logo.png"), png).unwrap();
        let (s, h, body) = media_req(app(&fx), &fx.repo_a, "logo.png", &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(h.get("content-type").unwrap(), "image/png");
        assert_eq!(body, png);
    }

    /// Range requests must return 206 so `<video>` can seek without buffering the whole file.
    #[tokio::test]
    async fn media_read_supports_range_requests() {
        let fx = fixture();
        let data: Vec<u8> = (0..20u8).collect();
        std::fs::write(Path::new(&fx.repo_a).join("clip.mp4"), &data).unwrap();
        let (s, h, body) =
            media_req(app(&fx), &fx.repo_a, "clip.mp4", &[("range", "bytes=0-3")]).await;
        assert_eq!(s, StatusCode::PARTIAL_CONTENT);
        assert_eq!(h.get("content-range").unwrap(), "bytes 0-3/20");
        assert_eq!(h.get("content-type").unwrap(), "video/mp4");
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(
            h.get("content-security-policy").unwrap(),
            crate::media_type::MEDIA_CSP
        );
        assert_eq!(body, vec![0, 1, 2, 3]);
    }

    #[tokio::test]
    async fn media_read_leaves_bodyless_not_modified_responses_untyped() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("logo.png"), [1u8, 2, 3]).unwrap();
        let (s, h, body) = media_req(
            app(&fx),
            &fx.repo_a,
            "logo.png",
            &[("if-modified-since", "Fri, 01 Jan 2100 00:00:00 GMT")],
        )
        .await;
        assert_eq!(s, StatusCode::NOT_MODIFIED);
        assert!(body.is_empty());
        assert!(h.get("content-type").is_none());
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
    }

    /// A media file above the text max still streams (no size cap), unlike /api/file which 413s.
    #[tokio::test]
    async fn media_read_streams_files_above_the_text_limit() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("big.mp4"), vec![7u8; 100]).unwrap();
        let (s, _, body) = media_req(app(&fx), &fx.repo_a, "big.mp4", &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(body.len(), 100);
    }

    #[tokio::test]
    async fn media_read_rejects_missing_directory_and_outside_allowlist() {
        let fx = fixture();
        let (s, h, _) = media_req(app(&fx), &fx.repo_a, "nope.png", &[]).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
        std::fs::create_dir_all(Path::new(&fx.repo_a).join("shots.png")).unwrap();
        let (s, h, _) = media_req(app(&fx), &fx.repo_a, "shots.png", &[]).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
        let org1 = Path::new(&fx.repo_a).parent().unwrap().to_string_lossy();
        let (s, h, _) = media_req(app(&fx), &org1, "logo.png", &[]).await;
        assert_eq!(s, StatusCode::FORBIDDEN);
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
    }

    #[tokio::test]
    async fn media_read_rejects_files_that_are_not_image_video_or_pdf() {
        let fx = fixture();
        let repo = Path::new(&fx.repo_a);
        std::fs::write(repo.join("page.html"), "<script>alert(1)</script>").unwrap();
        std::fs::write(repo.join("app.js"), "alert(1)").unwrap();
        std::fs::write(repo.join("LICENSE"), "MIT").unwrap();
        for file in ["page.html", "app.js", "LICENSE", "README.md"] {
            let (s, h, _) = media_req(app(&fx), &fx.repo_a, file, &[]).await;
            assert_eq!(s, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{file}");
            assert_eq!(h.get("content-type").unwrap(), "application/json", "{file}");
            assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff", "{file}");
        }
    }

    #[tokio::test]
    async fn media_read_fixes_the_content_type_and_sends_nosniff_and_a_sandbox_csp() {
        let fx = fixture();
        let repo = Path::new(&fx.repo_a);
        std::fs::write(repo.join("icon.svg"), "<svg><script>alert(1)</script></svg>").unwrap();
        std::fs::write(repo.join("SHOT.JPG"), [0xffu8, 0xd8, 0xff]).unwrap();
        for (file, content_type) in [("icon.svg", "image/svg+xml"), ("SHOT.JPG", "image/jpeg")] {
            let (s, h, _) = media_req(app(&fx), &fx.repo_a, file, &[]).await;
            assert_eq!(s, StatusCode::OK, "{file}");
            assert_eq!(h.get("content-type").unwrap(), content_type, "{file}");
            assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff", "{file}");
            let csp = h.get("content-security-policy").unwrap().to_str().unwrap();
            assert!(csp.split(';').any(|d| d.trim() == "sandbox"), "{file}: {csp}");
            assert!(csp.contains("default-src 'none'"), "{file}: {csp}");
        }
    }

    #[tokio::test]
    async fn media_keeps_its_own_policy_while_the_client_pages_are_served() {
        let fx = fixture();
        let repo = Path::new(&fx.repo_a);
        std::fs::write(repo.join("icon.svg"), "<svg></svg>").unwrap();
        std::fs::write(repo.join("doc.pdf"), b"%PDF-1.4").unwrap();
        let dist = tempfile::tempdir().unwrap();
        let app = build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            repos_conf: Some(fx.conf.clone()),
            client_dist: Some(dist.path().to_path_buf()),
            ..Default::default()
        });
        let (s, h, _) = media_req(app.clone(), &fx.repo_a, "icon.svg", &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            h.get("content-security-policy").unwrap(),
            crate::media_type::MEDIA_CSP
        );
        let (s, h, _) = media_req(app, &fx.repo_a, "doc.pdf", &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert!(h.get("content-security-policy").is_none());
    }

    /// The sandbox CSP is left off PDFs because it could stop the WebView's built-in PDF viewer.
    #[tokio::test]
    async fn media_read_serves_pdf_with_nosniff_and_without_a_sandbox() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("doc.pdf"), b"%PDF-1.4").unwrap();
        let (s, h, _) = media_req(app(&fx), &fx.repo_a, "doc.pdf", &[]).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(h.get("content-type").unwrap(), "application/pdf");
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
        assert!(h.get("content-security-policy").is_none());
    }

    #[tokio::test]
    async fn media_read_requires_token() {
        let fx = fixture();
        std::fs::write(Path::new(&fx.repo_a).join("logo.png"), [1u8, 2, 3]).unwrap();
        let q = format!(
            "/api/media?repoPath={}&file=logo.png",
            urlencoding(&fx.repo_a)
        );
        let (s, _) = request(app(&fx), &q, Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn clipboard_image_requires_token() {
        let fx = fixture();
        let (s, _) = request(app(&fx), "/api/clipboard/image", Some(OK_HOST), &[]).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn file_write_happy_and_errors() {
        let fx = fixture();
        let (s, b) = post(
            app(&fx),
            "/api/file?token=t",
            &format!(
                r#"{{"repoPath":"{}","file":"src/app.ts","content":"export const x = 1\n"}}"#,
                fx.repo_a
            ),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, r#"{"ok":true}"#);
        assert_eq!(
            std::fs::read_to_string(Path::new(&fx.repo_a).join("src/app.ts")).unwrap(),
            "export const x = 1\n"
        );

        // Missing content is 400
        let (s, _) = post(
            app(&fx),
            "/api/file?token=t",
            &format!(r#"{{"repoPath":"{}","file":"README.md"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);

        // .. is 400 and does not write
        let (s, _) = post(
            app(&fx),
            "/api/file?token=t",
            &format!(r#"{{"repoPath":"{}","file":"../base.txt","content":"HACKED\n"}}"#, fx.repo_a),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);

        // Content exceeding maxBytes is 413
        let (s, _) = post(
            app(&fx),
            "/api/file?token=t",
            &format!(r#"{{"repoPath":"{}","file":"README.md","content":"{}"}}"#, fx.repo_a, "y".repeat(100)),
        )
        .await;
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);

        // A repoPath outside the allowlist is 403
        let org1 = Path::new(&fx.repo_a).parent().unwrap().to_string_lossy();
        let (s, _) = post(
            app(&fx),
            "/api/file?token=t",
            &format!(r#"{{"repoPath":"{}","file":"README.md","content":"x"}}"#, org1),
        )
        .await;
        assert_eq!(s, StatusCode::FORBIDDEN);
    }

    /// content = exactly FILE_WRITE_MAX_BYTES (+ the JSON envelope) still returns 200. With axum's default
    /// 2MiB body limit it would be 413 at the transport layer, but /api/file raises the limit to the cap+64KiB.
    #[tokio::test]
    async fn file_write_at_max_bytes_succeeds() {
        let fx = fixture();
        let max = crate::file::FILE_WRITE_MAX_BYTES;
        let app = build_router(ServerConfig {
            expected_token: Some(secrecy::SecretString::new("t".to_string())),
            repos_conf: Some(fx.conf.clone()),
            file_max_bytes: Some(max),
            ..Default::default()
        });
        let content = "a".repeat(max as usize);
        let body = format!(
            r#"{{"repoPath":"{}","file":"README.md","content":"{}"}}"#,
            fx.repo_a, content
        );
        let (s, _) = post(app, "/api/file?token=t", &body).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            std::fs::read_to_string(Path::new(&fx.repo_a).join("README.md"))
                .unwrap()
                .len(),
            max as usize
        );
    }
}
