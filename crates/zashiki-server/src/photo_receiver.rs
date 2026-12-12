//! Receiving photos sent from a phone over Tailscale and pasting them into a Cockpit Terminal's prompt:
//! which images are accepted, which addresses count as Tailscale, and what is written to the terminal.
//! Canonical spec: the tests below.

use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_IMAGES: usize = 20;
/// Saved images older than this are deleted on the next receive. Claude Code reads an image when it is
/// pasted, so the file only has to outlive the paste.
pub const KEEP_SAVED_FOR: Duration = Duration::from_secs(24 * 60 * 60);
/// The receiver listens on the server's port plus this, so a development instance next to the
/// installed app gets its own receiver port too.
pub const PORT_OFFSET: u16 = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Jpeg,
    Png,
    Gif,
    Webp,
}

impl ImageKind {
    /// The kind the bytes start with. HEIC is not among them: Claude Code does not attach it.
    pub fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            Some(Self::Jpeg)
        } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            Some(Self::Gif)
        } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
            Some(Self::Webp)
        } else {
            None
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Rejection {
    NoImages,
    TooMany,
    TooLarge,
    NotAnImage,
}

/// Checks a whole batch before anything is saved, so one bad image refuses them all.
pub fn check_batch(images: &[Vec<u8>]) -> Result<Vec<ImageKind>, Rejection> {
    if images.is_empty() {
        return Err(Rejection::NoImages);
    }
    if images.len() > MAX_IMAGES {
        return Err(Rejection::TooMany);
    }
    images
        .iter()
        .map(|bytes| {
            if bytes.len() > MAX_IMAGE_BYTES {
                Err(Rejection::TooLarge)
            } else {
                ImageKind::sniff(bytes).ok_or(Rejection::NotAnImage)
            }
        })
        .collect()
}

/// Tailscale's IPv4 range, 100.64.0.0/10.
pub fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}

/// Whether a connection comes from a device on the tailnet: Tailscale's IPv4 range or its IPv6 prefix
/// fd7a:115c:a1e0::/48.
pub fn is_tailscale_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_tailscale_ipv4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_tailscale_ipv4(v4),
            None => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
        },
    }
}

/// The Mac's own Tailscale address among its interfaces. Tailscale's macOS interfaces are `utun`s, so
/// an address in the same range on another interface (a carrier's shared address space) is not it.
pub fn tailscale_address<'a>(
    interfaces: impl IntoIterator<Item = (&'a str, Ipv4Addr)>,
) -> Option<Ipv4Addr> {
    interfaces
        .into_iter()
        .find(|(name, ip)| name.starts_with("utun") && is_tailscale_ipv4(*ip))
        .map(|(_, ip)| ip)
}

/// The Cockpit Terminal typed into most recently; one never typed into ranks by when it started.
pub fn pick_target<'a>(
    terminals: impl IntoIterator<Item = (&'a str, Option<u64>, u64)>,
) -> Option<&'a str> {
    terminals
        .into_iter()
        .max_by_key(|(_, last_keystroke, spawned_at)| (last_keystroke.is_some(), last_keystroke.unwrap_or(*spawned_at)))
        .map(|(id, ..)| id)
}

/// What is written to the terminal: the image paths separated by spaces, inside bracketed-paste markers
/// when the program has turned that mode on (Claude Code attaches a pasted image path as `[Image #n]`).
/// A space ends it so the next thing typed starts a new word; nothing presses Enter.
pub fn paste_input(paths: &[PathBuf], bracketed: bool) -> Vec<u8> {
    let joined = paths
        .iter()
        .map(|p| escape_spaces(&p.to_string_lossy()))
        .collect::<Vec<_>>()
        .join(" ");
    let text = format!("{joined} ");
    if bracketed {
        format!("\x1b[200~{text}\x1b[201~").into_bytes()
    } else {
        text.into_bytes()
    }
}

fn escape_spaces(path: &str) -> String {
    path.replace(' ', "\\ ")
}

/// Compares the presented token with the expected one without stopping at the first difference.
pub fn tokens_match(presented: &str, expected: &str) -> bool {
    let (a, b) = (presented.as_bytes(), expected.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The token in an `Authorization: Bearer <token>` header value. The scheme is case-insensitive, as
/// in HTTP.
pub fn bearer_token(header: &str) -> Option<&str> {
    let (scheme, token) = header.split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("Bearer") && !token.is_empty()).then_some(token)
}

/// Saved images in `dir` last modified before `now - KEEP_SAVED_FOR`.
pub fn stale_images(dir: &Path, now: SystemTime) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|e| {
            e.metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age > KEEP_SAVED_FOR)
        })
        .map(|e| e.path())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_the_four_kinds_claude_code_attaches() {
        assert_eq!(ImageKind::sniff(&[0xff, 0xd8, 0xff, 0xe0, 0]), Some(ImageKind::Jpeg));
        assert_eq!(ImageKind::sniff(b"\x89PNG\r\n\x1a\n...."), Some(ImageKind::Png));
        assert_eq!(ImageKind::sniff(b"GIF89a...."), Some(ImageKind::Gif));
        assert_eq!(ImageKind::sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some(ImageKind::Webp));
    }

    #[test]
    fn refuses_heic_text_and_truncated_headers() {
        assert_eq!(ImageKind::sniff(b"\0\0\0\x18ftypheic"), None);
        assert_eq!(ImageKind::sniff(b"hello"), None);
        assert_eq!(ImageKind::sniff(b"RIFF\0\0\0\0WAVE"), None);
        assert_eq!(ImageKind::sniff(&[0xff, 0xd8]), None);
        assert_eq!(ImageKind::sniff(b""), None);
    }

    #[test]
    fn one_bad_image_refuses_the_whole_batch() {
        let jpeg = vec![0xff, 0xd8, 0xff, 0xe0];
        assert_eq!(check_batch(&[jpeg.clone(), b"text".to_vec()]), Err(Rejection::NotAnImage));
        let mut big = jpeg.clone();
        big.resize(MAX_IMAGE_BYTES + 1, 0);
        assert_eq!(check_batch(&[jpeg.clone(), big]), Err(Rejection::TooLarge));
        assert_eq!(check_batch(&vec![jpeg.clone(); MAX_IMAGES + 1]), Err(Rejection::TooMany));
        assert_eq!(check_batch(&[]), Err(Rejection::NoImages));
        assert_eq!(check_batch(&vec![jpeg; MAX_IMAGES]).map(|k| k.len()), Ok(MAX_IMAGES));
    }

    #[test]
    fn tailscale_ipv4_is_100_64_slash_10() {
        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 64, 0, 1)));
        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 127, 255, 254)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 63, 0, 1)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 128, 0, 1)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(192, 168, 1, 10)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::LOCALHOST));
    }

    #[test]
    fn tailscale_peers_include_its_ipv6_prefix_and_mapped_ipv4() {
        assert!(is_tailscale_peer("100.101.5.12".parse().unwrap()));
        assert!(is_tailscale_peer("fd7a:115c:a1e0::1".parse().unwrap()));
        assert!(is_tailscale_peer("::ffff:100.101.5.12".parse().unwrap()));
        assert!(!is_tailscale_peer("fd7a:115c:a1e1::1".parse().unwrap()));
        assert!(!is_tailscale_peer("192.168.1.20".parse().unwrap()));
        assert!(!is_tailscale_peer("::1".parse().unwrap()));
    }

    #[test]
    fn the_mac_address_is_the_tailscale_range_on_a_utun() {
        let found = tailscale_address([
            ("lo0", Ipv4Addr::LOCALHOST),
            ("en0", Ipv4Addr::new(100, 70, 1, 2)),
            ("en0", Ipv4Addr::new(192, 168, 1, 10)),
            ("utun4", Ipv4Addr::new(100, 101, 5, 12)),
        ]);
        assert_eq!(found, Some(Ipv4Addr::new(100, 101, 5, 12)));
        assert_eq!(tailscale_address([("en0", Ipv4Addr::new(192, 168, 1, 10))]), None);
        assert_eq!(tailscale_address([("utun2", Ipv4Addr::new(10, 8, 0, 2))]), None);
    }

    #[test]
    fn target_is_the_terminal_typed_into_last() {
        assert_eq!(pick_target([("a", Some(10), 1), ("b", Some(30), 2), ("c", None, 99)]), Some("b"));
    }

    #[test]
    fn untyped_terminals_rank_below_typed_ones_then_by_start() {
        assert_eq!(pick_target([("a", None, 5), ("b", Some(1), 1)]), Some("b"));
        assert_eq!(pick_target([("a", None, 5), ("b", None, 9)]), Some("b"));
        assert_eq!(pick_target(std::iter::empty()), None);
    }

    #[test]
    fn paste_is_one_bracketed_paste_of_paths_without_enter() {
        let paths = [PathBuf::from("/tmp/a.jpg"), PathBuf::from("/tmp/b.png")];
        assert_eq!(paste_input(&paths, true), b"\x1b[200~/tmp/a.jpg /tmp/b.png \x1b[201~".to_vec());
        assert_eq!(paste_input(&paths, false), b"/tmp/a.jpg /tmp/b.png ".to_vec());
        assert!(!paste_input(&paths, true).contains(&b'\r'));
    }

    #[test]
    fn spaces_in_a_path_are_escaped() {
        let paths = [PathBuf::from("/tmp/my photos/a.jpg")];
        assert_eq!(paste_input(&paths, false), b"/tmp/my\\ photos/a.jpg ".to_vec());
    }

    #[test]
    fn tokens_must_match_exactly() {
        assert!(tokens_match("abc123", "abc123"));
        assert!(!tokens_match("abc124", "abc123"));
        assert!(!tokens_match("abc12", "abc123"));
        assert!(!tokens_match("", "abc123"));
    }

    #[test]
    fn bearer_token_reads_the_authorization_header() {
        assert_eq!(bearer_token("Bearer abc"), Some("abc"));
        assert_eq!(bearer_token("bearer abc"), Some("abc"));
        assert_eq!(bearer_token("Bearer "), None);
        assert_eq!(bearer_token("Basic abc"), None);
        assert_eq!(bearer_token("abc"), None);
    }

    #[test]
    fn stale_images_are_the_ones_older_than_a_day() {
        let dir = std::env::temp_dir().join(format!("zk-photo-stale-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.jpg");
        std::fs::write(&file, b"x").unwrap();
        let now = SystemTime::now();
        assert!(stale_images(&dir, now).is_empty());
        assert_eq!(stale_images(&dir, now + KEEP_SAVED_FOR + Duration::from_secs(60)), vec![file]);
        assert!(stale_images(&dir.join("missing"), now).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
