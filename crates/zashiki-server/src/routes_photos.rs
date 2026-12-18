//! `/api/photos/*`: thumbnails of the photo shelf's images and the paths to paste for the chosen ones.
//! Both take only a plain file name that is in the watched folder's current listing.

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

async fn prepare_response(dir: &Path, body: &[u8], temp: &Path) -> Response {
    let Ok(req) = serde_json::from_slice::<PrepareBody>(body) else {
        return json_error_with_code(StatusCode::BAD_REQUEST, "invalid request body", "invalid_body");
    };
    match photo_shelf::prepare(dir, &req.names, temp).await {
        Ok(paths) => Json(PrepareResponse {
            paths: paths.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
        })
        .into_response(),
        Err(PrepareError::NotListed(_)) => {
            json_error_with_code(StatusCode::NOT_FOUND, "no such photo", "not_listed")
        }
        Err(PrepareError::ConversionFailed(_)) => json_error_with_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not convert the photo",
            "conversion_failed",
        ),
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
}
