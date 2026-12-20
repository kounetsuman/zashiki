//! The shell-log lines that show which window had the keyboard, when Zashiki stopped or started
//! being the active app, and why a window went away. They let a lost foreground be traced after the
//! fact: whether Zashiki gave up the key window first (and why), or another app took over.
//! Free of AppKit so every wording is unit-tested on Linux.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::webview::PageLoadEvent;

/// Why the page asked for a pop-out window to close.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PopOutCloseReason {
    /// Return was chosen in the pop-out (its button or its menu).
    Returned,
    /// A `state.sync` arrived without the pop-out's Cockpit Terminal.
    TerminalGone,
    /// Return was chosen for the terminal from the main window.
    ReturnedFromMain,
}

/// Which window last had the keyboard, so an activation change can name it. Unfocusing keeps the
/// name: AppKit may post "resigned active" after the window has already lost focus.
#[derive(Default)]
pub struct KeyWindow(Mutex<Option<String>>);

impl KeyWindow {
    pub fn record(&self, label: &str, focused: bool) {
        if focused {
            *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(label.to_string());
        }
    }

    pub fn last(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// The reasons the page gave for pop-outs it asked to close, until each window is destroyed.
#[derive(Default)]
pub struct PendingPopOutCloses(Mutex<HashMap<String, PopOutCloseReason>>);

impl PendingPopOutCloses {
    pub fn insert(&self, label: String, reason: PopOutCloseReason) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label, reason);
    }

    pub fn take(&self, label: &str) -> Option<PopOutCloseReason> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label)
    }
}

pub fn window_focus(label: &str, focused: bool) -> String {
    let change = if focused { "focused" } else { "unfocused" };
    format!("window {label} {change}")
}

pub fn app_activation(active: bool, last_key_window: Option<&str>) -> String {
    let change = if active {
        "app became active"
    } else {
        "app resigned active"
    };
    match last_key_window {
        Some(label) => format!("{change} (last key window: {label})"),
        None => format!("{change} (no window has had the keyboard yet)"),
    }
}

/// A close the page did not ask for came from the window itself: its close button, or the page
/// closing its own window when asking the shell failed.
pub fn pop_out_closed(label: &str, reason: Option<PopOutCloseReason>, quitting: bool) -> String {
    let why = match (quitting, reason) {
        (true, _) => "the app is quitting",
        (false, Some(PopOutCloseReason::Returned)) => "Return chosen in the pop-out",
        (false, Some(PopOutCloseReason::TerminalGone)) => "its terminal is gone",
        (false, Some(PopOutCloseReason::ReturnedFromMain)) => "Return chosen in the main window",
        (false, None) => "closed by the window itself (its close button)",
    };
    format!("pop-out {label} closed: {why}")
}

pub fn page_load(label: &str, event: PageLoadEvent) -> String {
    let change = match event {
        PageLoadEvent::Started => "started loading a page",
        PageLoadEvent::Finished => "finished loading a page",
    };
    format!("window {label} {change}")
}

pub fn web_content_process_terminated(label: &str) -> String {
    format!("window {label}: the WebKit web content process ended; reloading")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_changes_name_the_window() {
        assert_eq!(window_focus("main", true), "window main focused");
        assert_eq!(
            window_focus("popout-4032", false),
            "window popout-4032 unfocused"
        );
    }

    #[test]
    fn the_key_window_survives_unfocusing_and_follows_the_next_focus() {
        let key = KeyWindow::default();
        assert_eq!(key.last(), None);
        key.record("main", true);
        key.record("main", false);
        assert_eq!(key.last().as_deref(), Some("main"));
        key.record("popout-4032", true);
        assert_eq!(key.last().as_deref(), Some("popout-4032"));
    }

    #[test]
    fn activation_changes_name_the_last_key_window() {
        assert_eq!(
            app_activation(false, Some("main")),
            "app resigned active (last key window: main)"
        );
        assert_eq!(
            app_activation(true, None),
            "app became active (no window has had the keyboard yet)"
        );
    }

    #[test]
    fn a_closed_pop_out_says_why() {
        let cases = [
            (
                Some(PopOutCloseReason::Returned),
                false,
                "Return chosen in the pop-out",
            ),
            (
                Some(PopOutCloseReason::TerminalGone),
                false,
                "its terminal is gone",
            ),
            (
                Some(PopOutCloseReason::ReturnedFromMain),
                false,
                "Return chosen in the main window",
            ),
            (
                None,
                false,
                "closed by the window itself (its close button)",
            ),
            (
                Some(PopOutCloseReason::Returned),
                true,
                "the app is quitting",
            ),
        ];
        for (reason, quitting, why) in cases {
            assert_eq!(
                pop_out_closed("popout-4032", reason, quitting),
                format!("pop-out popout-4032 closed: {why}")
            );
        }
    }

    #[test]
    fn a_reason_is_used_once_and_only_for_its_window() {
        let pending = PendingPopOutCloses::default();
        pending.insert("popout-4032".to_string(), PopOutCloseReason::TerminalGone);
        assert_eq!(pending.take("popout-4033"), None);
        assert_eq!(
            pending.take("popout-4032"),
            Some(PopOutCloseReason::TerminalGone)
        );
        assert_eq!(pending.take("popout-4032"), None);
    }

    #[test]
    fn close_reasons_arrive_in_the_pages_camel_case() {
        let parse = |s: &str| serde_json::from_str::<PopOutCloseReason>(s).unwrap();
        assert_eq!(parse("\"returned\""), PopOutCloseReason::Returned);
        assert_eq!(parse("\"terminalGone\""), PopOutCloseReason::TerminalGone);
        assert_eq!(
            parse("\"returnedFromMain\""),
            PopOutCloseReason::ReturnedFromMain
        );
    }

    #[test]
    fn page_loads_and_web_content_ends_name_the_window() {
        assert_eq!(
            page_load("main", PageLoadEvent::Started),
            "window main started loading a page"
        );
        assert_eq!(
            page_load("main", PageLoadEvent::Finished),
            "window main finished loading a page"
        );
        assert_eq!(
            web_content_process_terminated("main"),
            "window main: the WebKit web content process ended; reloading"
        );
    }
}
