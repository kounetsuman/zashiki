//! Writes a shell-log line each time Zashiki becomes or stops being the active app, naming the window
//! that last had the keyboard.

use std::ptr::NonNull;
use std::sync::Arc;

use block2::RcBlock;
use objc2_app_kit::{
    NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};

use crate::focus_log::{self, KeyWindow};
use crate::quit_log;

fn observe(name: &NSNotificationName, on_post: impl Fn() + Send + 'static) {
    let block = RcBlock::new(move |_notification: NonNull<NSNotification>| on_post());
    // SAFETY: an AppKit name constant, and a `Send` block since no queue means the posting thread.
    let observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &block,
        )
    };
    // The observer stays registered until the process exits, so it is never released.
    std::mem::forget(observer);
}

/// Calls `on_change(true)` when the app becomes active and `on_change(false)` when it resigns, for
/// the lifetime of the process. Kept free of Tauri so the objc wiring can be exercised without an app.
fn observe_activation(on_change: impl Fn(bool) + Send + Sync + 'static) {
    let on_change = Arc::new(on_change);
    let on_resign = Arc::clone(&on_change);
    // SAFETY: reading AppKit's notification-name constants.
    let (became, resigned) = unsafe {
        (
            NSApplicationDidBecomeActiveNotification,
            NSApplicationDidResignActiveNotification,
        )
    };
    observe(became, move || on_change(true));
    observe(resigned, move || on_resign(false));
}

pub fn log_activation_changes(key_window: Arc<KeyWindow>) {
    observe_activation(move |active| {
        quit_log::log(&focus_log::app_activation(
            active,
            key_window.last().as_deref(),
        ));
    });
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[test]
    fn each_activation_notification_reports_its_direction() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        observe_activation(move |active| sink.lock().unwrap().push(active));

        // SAFETY: posting AppKit's own names to the default center, with no sender object.
        let post = |name: &NSNotificationName| unsafe {
            NSNotificationCenter::defaultCenter().postNotificationName_object(name, None);
        };
        // SAFETY: reading AppKit's notification-name constants.
        unsafe {
            post(NSApplicationDidResignActiveNotification);
            post(NSApplicationDidBecomeActiveNotification);
        }
        // Only the tail is checked: the test process may see real activation changes of its own.
        let seen = seen.lock().unwrap();
        assert!(seen.ends_with(&[false, true]), "{seen:?}");
    }
}
