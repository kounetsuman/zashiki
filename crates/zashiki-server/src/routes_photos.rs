//! `/api/photos/*`: thumbnails of the photo shelf's images and the paths to paste for the chosen ones,
//! which take only a plain file name in the watched folder's current listing, and the paths to paste
//! for files dropped on a terminal, which take only absolute paths to existing regular files.

use std::path::{Path, PathBuf};

use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::app_state::AppState;
use crate::photo_shelf::{self, PrepareError};
use crate::wire_support::{json_error, json_error_with_code};

#[derive(Deserialize)]
pub(crate) struct ThumbnailQuery {
    name: String,
}

#[derive(Deserialize)]
pub(crate) struct PrepareBody {
    names: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct PrepareDroppedBody {
    paths: Vec<String>,
}

#[derive(Serialize)]
struct PrepareDroppedResponse {
    paths: Vec<String>,
    skipped: usize,
}

#[derive(Serialize)]
struct PrepareResponse {
    paths: Vec<String>,
}

fn watched_folder(state: &AppState) -> Option<PathBuf> {
    let control = state.control.as_ref()?;
    Some(photo_shelf::resolve_folder(
        &control.hub.photo_folder(),
        &photo_shelf::home_dir(),
    ))
}

fn unavailable() -> Response {
    json_error(StatusCode::SERVICE_UNAVAILABLE, "photo shelf not available")
}

/// `GET /api/photos/thumbnail?name=`: a small JPEG of one listed image.
pub(crate) async fn photo_thumbnail(
    State(state): State<AppState>,
    Query(query): Query<ThumbnailQuery>,
) -> Response {
    match watched_folder(&state) {
        Some(dir) => thumbnail_response(&dir, &query.name, &photo_shelf::temp_folder()).await,
        None => unavailable(),
    }
}

async fn thumbnail_response(dir: &Path, name: &str, temp: &Path) -> Response {
    let mut res = match photo_shelf::thumbnail(dir, name, temp).await {
        Some(jpeg) => {
            let mut res = jpeg.into_response();
            let headers = res.headers_mut();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            headers.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(crate::media_type::MEDIA_CSP),
            );
            res
        }
        None => json_error(StatusCode::NOT_FOUND, "no such photo"),
    };
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

/// `POST /api/photos/prepare` `{names}`: the paths to paste for the listed images, in the same order
/// (HEIC/HEIF converted to JPEG in zashiki's temporary folder).
pub(crate) async fn photos_prepare(
    State(state): State<AppState>,
    body: axum::body::Bytes,
) -> Response {
    match watched_folder(&state) {
        Some(dir) => prepare_response(&dir, &body, &photo_shelf::temp_folder()).await,
        None => unavailable(),
    }
}

fn invalid_body() -> Response {
    json_error_with_code(StatusCode::BAD_REQUEST, "invalid request body", "invalid_body")
}

fn path_strings(paths: &[PathBuf]) -> Vec<String> {
    paths.iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

fn paths_response(prepared: Result<Vec<PathBuf>, PrepareError>) -> Response {
    match prepared {
        Ok(paths) => Json(PrepareResponse { paths: path_strings(&paths) }).into_response(),
        Err(e) => prepare_error_response(e),
    }
}

fn prepare_error_response(error: PrepareError) -> Response {
    match error {
        PrepareError::NotListed(_) => {
            json_error_with_code(StatusCode::NOT_FOUND, "no such photo", "not_listed")
        }
        PrepareError::InvalidPath(_) => {
            json_error_with_code(StatusCode::BAD_REQUEST, "invalid path", "invalid_path")
        }
        PrepareError::ConversionFailed(_) => json_error_with_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not convert the photo",
            "conversion_failed",
        ),
    }
}

async fn prepare_response(dir: &Path, body: &[u8], temp: &Path) -> Response {
    let Ok(req) = serde_json::from_slice::<PrepareBody>(body) else {
        return invalid_body();
    };
    paths_response(photo_shelf::prepare(dir, &req.names, temp).await)
}

/// `POST /api/photos/prepare-dropped` `{paths}`: `{paths, skipped}`, the paths to paste for items dropped
/// on a terminal in the same order (HEIC/HEIF converted to JPEG in zashiki's temporary folder, other
/// files unchanged) and how many were left out for not being regular files.
pub(crate) async fn photos_prepare_dropped(body: axum::body::Bytes) -> Response {
    prepare_dropped_response(&body, &photo_shelf::temp_folder()).await
}

async fn prepare_dropped_response(body: &[u8], temp: &Path) -> Response {
    let Ok(req) = serde_json::from_slice::<PrepareDroppedBody>(body) else {
        return invalid_body();
    };
    match photo_shelf::prepare_dropped(&req.paths, temp).await {
        Ok(dropped) => Json(PrepareDroppedResponse {
            paths: path_strings(&dropped.paths),
            skipped: dropped.skipped,
        })
        .into_response(),
        Err(e) => prepare_error_response(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    async fn body_of(res: Response) -> (StatusCode, String) {
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    #[tokio::test]
    async fn prepare_returns_the_paths_in_the_order_asked() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.png"), b"x").unwrap();
        std::fs::write(dir.path().join("b.jpg"), b"x").unwrap();
        let (status, body) =
            body_of(prepare_response(dir.path(), br#"{"names":["b.jpg","a.png"]}"#, temp.path()).await).await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            json["paths"],
            serde_json::json!([
                dir.path().join("b.jpg").to_string_lossy(),
                dir.path().join("a.png").to_string_lossy()
            ])
        );
    }

    #[tokio::test]
    async fn prepare_and_thumbnail_refuse_names_outside_the_listing() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.png"), b"x").unwrap();
        std::fs::write(dir.path().join("notes.txt"), b"x").unwrap();
        for name in ["../a.png", "notes.txt", "/etc/hosts", "missing.jpg"] {
            let body = serde_json::json!({ "names": ["a.png", name] }).to_string();
            let (status, text) = body_of(prepare_response(dir.path(), body.as_bytes(), temp.path()).await).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{name}");
            assert!(text.contains("not_listed"), "{text}");
            let (status, _) = body_of(thumbnail_response(dir.path(), name, temp.path()).await).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{name}");
        }
        let (status, _) = body_of(prepare_response(dir.path(), b"{", temp.path()).await).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn prepare_dropped_returns_the_paths_and_skipped_count_or_refuses_a_bad_path() {
        let dir = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.pdf"), b"x").unwrap();
        let pdf = dir.path().join("a.pdf").to_string_lossy().into_owned();
        let folder = dir.path().to_string_lossy().into_owned();
        let body = serde_json::json!({ "paths": [folder, pdf] }).to_string();
        let (status, text) = body_of(prepare_dropped_response(body.as_bytes(), temp.path()).await).await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json, serde_json::json!({ "paths": [pdf], "skipped": 1 }));

        let body = serde_json::json!({ "paths": [pdf, "a.pdf"] }).to_string();
        let (status, text) = body_of(prepare_dropped_response(body.as_bytes(), temp.path()).await).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(text.contains("invalid_path"), "{text}");
        let (status, _) = body_of(prepare_dropped_response(b"{", temp.path()).await).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
}
