//! Opens the macOS share sheet (AirDrop, Messages, Notes, …) for a piece of text.

use std::cell::RefCell;
use std::ffi::c_void;
use std::path::PathBuf;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{
    define_class, msg_send, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{
    NSSharingService, NSSharingServiceNameSendViaAirDrop, NSSharingServicePicker,
    NSSharingServicePickerDelegate, NSView,
};
use objc2_foundation::{
    NSArray, NSObject, NSObjectProtocol, NSPoint, NSRect, NSRectEdge, NSSize, NSString, NSURL,
};

/// Where the share sheet points: the button's rect in WebView CSS pixels (top-left origin).
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Anchor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// AppKit keeps neither the picker nor its delegate alive while the popover is up.
struct Open {
    picker: Retained<NSSharingServicePicker>,
    _airdrop: Option<Retained<AirDropAsFile>>,
}

thread_local! {
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
    // AirDrop's send window outlives the handler that starts it.
    static SENDING: RefCell<Option<Retained<NSSharingService>>> = const { RefCell::new(None) };
}

/// Converts a top-left-origin rect into `view`'s coordinates, which put the origin bottom-left
/// unless the view is flipped.
fn anchor_rect(anchor: Anchor, view_height: f64, flipped: bool) -> NSRect {
    let y = if flipped {
        anchor.y
    } else {
        view_height - anchor.y - anchor.height
    };
    NSRect::new(
        NSPoint::new(anchor.x, y),
        NSSize::new(anchor.width, anchor.height),
    )
}

/// The text as a percent-encoded link when it is nothing but one web link, which every service,
/// AirDrop included, accepts as a URL. Encoded here because NSURL before macOS 14 rejects
/// non-ASCII characters.
fn web_link(text: &str) -> Option<String> {
    let link = text.trim();
    if link.contains(char::is_whitespace) {
        return None;
    }
    let url = tauri::Url::parse(link).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.into())
}

const FILE_NAME_CHARS: usize = 40;

/// Names the file AirDrop delivers after the text's first line, which is what the receiver sees.
fn file_name(text: &str) -> String {
    let first_line = text.lines().map(str::trim).find(|line| !line.is_empty());
    let stem: String = first_line
        .unwrap_or_default()
        .chars()
        .map(|c| {
            if c == '/' || c == ':' || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .take(FILE_NAME_CHARS)
        .collect();
    let stem = stem.trim().trim_start_matches('.');
    format!("{}.txt", if stem.is_empty() { "zashiki" } else { stem })
}

/// Holds one file at a time: the previous share's file is dropped when the next one is written.
fn share_dir() -> PathBuf {
    std::env::temp_dir().join("zashiki-share")
}

fn write_share_file(text: &str) -> std::io::Result<PathBuf> {
    let dir = share_dir();
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(file_name(text));
    std::fs::write(&path, text)?;
    Ok(path)
}

fn send_via_airdrop(text: &str) {
    let Some(airdrop) =
        NSSharingService::sharingServiceNamed(unsafe { NSSharingServiceNameSendViaAirDrop })
    else {
        return;
    };
    let Ok(path) = write_share_file(text) else {
        return;
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let items = NSArray::from_retained_slice(&[Retained::into_super(Retained::into_super(url))]);
    // SAFETY: a file URL conforms to NSPasteboardWriting, which is what the service requires.
    unsafe { airdrop.performWithItems(&items) };
    SENDING.with(|slot| *slot.borrow_mut() = Some(airdrop));
}

struct AirDropIvars {
    service: Retained<NSSharingService>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and this class does not implement Drop.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = AirDropIvars]
    /// Offers AirDrop for plain text, which AirDrop only takes as a file: it replaces the picker's own
    /// AirDrop where there is one and goes first otherwise.
    struct AirDropAsFile;

    // SAFETY: NSObjectProtocol has no safety requirements.
    unsafe impl NSObjectProtocol for AirDropAsFile {}

    // SAFETY: NSSharingServicePickerDelegate has no safety requirements.
    unsafe impl NSSharingServicePickerDelegate for AirDropAsFile {
        // SAFETY: the signature matches the protocol.
        #[unsafe(method_id(sharingServicePicker:sharingServicesForItems:proposedSharingServices:))]
        fn services(
            &self,
            _picker: &NSSharingServicePicker,
            _items: &NSArray,
            proposed: &NSArray<NSSharingService>,
        ) -> Retained<NSArray<NSSharingService>> {
            let airdrop = &self.ivars().service;
            let mut services = proposed.to_vec();
            match services
                .iter()
                .position(|service| service.title() == airdrop.title())
            {
                Some(native) => services[native] = airdrop.clone(),
                None => services.insert(0, airdrop.clone()),
            }
            NSArray::from_retained_slice(&services)
        }
    }
);

impl AirDropAsFile {
    /// `None` when the system has no AirDrop service to borrow the title and icon from.
    fn new(text: &str, mtm: MainThreadMarker) -> Option<Retained<Self>> {
        // SAFETY: a built-in service name constant.
        let airdrop =
            NSSharingService::sharingServiceNamed(unsafe { NSSharingServiceNameSendViaAirDrop })?;
        let text = text.to_owned();
        let handler = RcBlock::new(move || send_via_airdrop(&text));
        let service = NSSharingService::initWithTitle_image_alternateImage_handler(
            NSSharingService::alloc(),
            &airdrop.title(),
            &airdrop.image(),
            None,
            &handler,
        );
        let this = Self::alloc(mtm).set_ivars(AirDropIvars { service });
        // SAFETY: NSObject's init.
        Some(unsafe { msg_send![super(this), init] })
    }
}

/// Shows the share sheet above `anchor`. Must run on the main thread with `webview` pointing at the
/// window's WKWebView.
pub fn show(webview: *mut c_void, text: &str, anchor: Anchor) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    if webview.is_null() {
        return;
    }
    // SAFETY: Tauri hands over the live WKWebView (an NSView) on the main thread, checked above.
    let view: &NSView = unsafe { &*webview.cast::<NSView>() };
    let flipped = view.isFlipped();
    let rect = anchor_rect(anchor, view.bounds().size.height, flipped);
    let link = web_link(text).and_then(|link| NSURL::URLWithString(&NSString::from_str(&link)));
    let item: Retained<AnyObject> = match &link {
        Some(url) => Retained::into_super(Retained::into_super(url.clone())),
        None => Retained::into_super(Retained::into_super(NSString::from_str(text))),
    };
    let items = NSArray::from_retained_slice(&[item]);
    // SAFETY: NSString and NSURL conform to NSPasteboardWriting, which the picker requires of items.
    let picker =
        unsafe { NSSharingServicePicker::initWithItems(NSSharingServicePicker::alloc(), &items) };
    let airdrop = match link {
        Some(_) => None,
        None => AirDropAsFile::new(text, mtm),
    };
    if let Some(delegate) = &airdrop {
        picker.setDelegate(Some(ProtocolObject::from_ref(&**delegate)));
    }
    let above = if flipped {
        NSRectEdge::MinY
    } else {
        NSRectEdge::MaxY
    };
    if let Some(previous) = OPEN.with(|slot| slot.borrow_mut().take()) {
        close(&previous.picker);
    }
    picker.showRelativeToRect_ofView_preferredEdge(rect, view, above);
    OPEN.with(|slot| {
        *slot.borrow_mut() = Some(Open {
            picker,
            _airdrop: airdrop,
        })
    });
}

/// `close` only exists from macOS 13, and the app still launches on older systems.
fn close(picker: &NSSharingServicePicker) {
    if picker.respondsToSelector(sel!(close)) {
        picker.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUTTON: Anchor = Anchor {
        x: 10.0,
        y: 20.0,
        width: 30.0,
        height: 40.0,
    };

    #[test]
    fn a_flipped_view_keeps_the_top_left_origin() {
        let rect = anchor_rect(BUTTON, 500.0, true);
        assert_eq!((rect.origin.x, rect.origin.y), (10.0, 20.0));
        assert_eq!((rect.size.width, rect.size.height), (30.0, 40.0));
    }

    #[test]
    fn an_unflipped_view_measures_from_the_bottom() {
        let rect = anchor_rect(BUTTON, 500.0, false);
        assert_eq!(rect.origin.y, 500.0 - 20.0 - 40.0);
    }

    #[test]
    fn one_web_link_is_shared_as_a_link() {
        assert_eq!(
            web_link("  https://example.com/watch?v=1&t=2s\n").as_deref(),
            Some("https://example.com/watch?v=1&t=2s")
        );
        assert_eq!(
            web_link("http://example.com").as_deref(),
            Some("http://example.com/")
        );
    }

    #[test]
    fn a_link_with_non_ascii_characters_is_encoded() {
        assert_eq!(
            web_link("https://ja.wikipedia.org/wiki/東京").as_deref(),
            Some("https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC")
        );
    }

    #[test]
    fn anything_else_is_shared_as_text() {
        assert_eq!(web_link("see https://example.com"), None);
        assert_eq!(web_link("https://a.example https://b.example"), None);
        assert_eq!(web_link("file:///etc/hosts"), None);
        assert_eq!(web_link("example.com"), None);
        assert_eq!(web_link(""), None);
    }

    #[test]
    fn the_file_is_named_after_the_first_line() {
        assert_eq!(file_name("\n  hello world\nsecond"), "hello world.txt");
        assert_eq!(file_name("a/b: c"), "a-b- c.txt");
    }

    #[test]
    fn a_long_first_line_is_cut() {
        assert_eq!(
            file_name(&"あ".repeat(100)),
            format!("{}.txt", "あ".repeat(40))
        );
    }

    #[test]
    fn a_name_that_cannot_be_a_file_falls_back() {
        assert_eq!(file_name("   \n\n"), "zashiki.txt");
        assert_eq!(file_name("..."), "zashiki.txt");
    }
}
