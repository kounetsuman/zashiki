//! The paths of the files last dragged on this Mac. The main window's own drag-drop handler is off
//! (it would swallow the page's drag events), so a drop reaches the page only as files without paths;
//! the system drag pasteboard still holds the dragged files' paths after the drop.

#[cfg(target_os = "macos")]
pub fn last_dragged_paths() -> Vec<String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag, NSPasteboardTypeFileURL};
    use objc2_foundation::NSURL;

    // SAFETY: both are immutable AppKit constants.
    let (drag, file_url) = unsafe { (NSPasteboardNameDrag, NSPasteboardTypeFileURL) };
    let Some(items) = NSPasteboard::pasteboardWithName(drag).pasteboardItems() else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| item.stringForType(file_url))
        .filter_map(|url| NSURL::URLWithString(&url))
        .filter(|url| url.isFileURL())
        .filter_map(|url| url.path())
        .map(|path| path.to_string())
        .collect()
}

#[cfg(not(target_os = "macos"))]
pub fn last_dragged_paths() -> Vec<String> {
    Vec::new()
}
