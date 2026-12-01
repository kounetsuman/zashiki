//! The image on the macOS clipboard, read the way Claude Code reads it when Ctrl+V or Cmd+V pastes an image.

use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};

#[cfg(target_os = "macos")]
const READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The PNG bytes in `osascript`'s printout of `the clipboard as «class PNGf»` (`«data PNGf89504E…»`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn png_from_osascript(stdout: &[u8]) -> Option<Vec<u8>> {
    const MARKER: &[u8] = b"data PNGf";
    let start = stdout.windows(MARKER.len()).position(|w| w == MARKER)? + MARKER.len();
    let hex: Vec<u8> = stdout[start..]
        .iter()
        .copied()
        .take_while(u8::is_ascii_hexdigit)
        .collect();
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return None;
    }
    hex.chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect()
}

#[cfg(target_os = "macos")]
async fn read_clipboard_png() -> Option<Vec<u8>> {
    let output = tokio::time::timeout(
        READ_TIMEOUT,
        tokio::process::Command::new("/usr/bin/osascript")
            .args(["-e", "the clipboard as «class PNGf»"])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    png_from_osascript(&output.stdout)
}

#[cfg(not(target_os = "macos"))]
async fn read_clipboard_png() -> Option<Vec<u8>> {
    None
}

/// `GET /api/clipboard/image`: the clipboard's image as PNG, or 204 when it holds none.
pub(crate) async fn clipboard_image_read() -> Response {
    let mut res = match read_clipboard_png().await {
        Some(png) => {
            let mut res = Body::from(png).into_response();
            res.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
            res
        }
        None => StatusCode::NO_CONTENT.into_response(),
    };
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_png_bytes_out_of_the_printout() {
        let out = "«data PNGf89504E470D0A1A0A»\n".as_bytes();
        assert_eq!(
            png_from_osascript(out),
            Some(vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        );
    }

    #[test]
    fn has_no_png_without_the_marker_or_with_broken_hex() {
        assert_eq!(png_from_osascript(b""), None);
        assert_eq!(png_from_osascript("«data TIFF4D4D»".as_bytes()), None);
        assert_eq!(png_from_osascript("«data PNGf»".as_bytes()), None);
        assert_eq!(png_from_osascript("«data PNGf89504»".as_bytes()), None);
    }
}
