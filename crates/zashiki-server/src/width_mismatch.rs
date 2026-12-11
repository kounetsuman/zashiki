//! Logs what each side took a terminal's size to be when its program draws wider than its view.

use crate::control::ControlServices;
use crate::protocol::{SentTermSize, WidthMismatchStage, WidthMismatchTried};

/// What the client saw. `fit_cols` is what its area holds, None when it cannot be measured.
#[derive(Debug)]
pub struct ClientReading {
    pub stage: WidthMismatchStage,
    pub tried: WidthMismatchTried,
    pub view_cols: u32,
    pub view_rows: u32,
    pub fit_cols: Option<u32>,
    pub sizes: Vec<SentTermSize>,
}

/// What the server knows of the same terminal. Sizes are `(cols, rows)`.
#[derive(Debug, Default)]
struct ServerReading {
    cockpit_terminal_id: String,
    /// The size held for each view of the terminal, by term id.
    views: Vec<(String, u32, u32)>,
    /// The size the program reads from its PTY.
    pty: Option<(u16, u16)>,
    pty_resizes: Vec<String>,
}

async fn read(services: &ControlServices, term_id: &str) -> ServerReading {
    let (cockpit_terminal_id, views) = {
        let terms = services.terms.lock().unwrap();
        let id = terms.session_id(term_id).unwrap_or_default();
        let views = terms.sizes_for_session(&id);
        (id, views)
    };
    let session = services.sessions.get(&cockpit_terminal_id).await;
    ServerReading {
        cockpit_terminal_id,
        views,
        pty: session.as_ref().and_then(|s| s.pty_size()),
        pty_resizes: session.map(|s| s.recent_resizes()).unwrap_or_default(),
    }
}

pub async fn log(services: &ControlServices, term_id: &str, client: ClientReading) {
    let server = read(services, term_id).await;
    tracing::warn!(
        stage = ?client.stage,
        tried = ?client.tried,
        term = ?term_id,
        cockpit_terminal = ?server.cockpit_terminal_id,
        view = ?(client.view_cols, client.view_rows),
        fit_cols = ?client.fit_cols,
        pty = ?server.pty,
        held_for_views = ?server.views,
        client_sizes = ?client.sizes,
        pty_resizes = ?server.pty_resizes,
        "a terminal's program and its view disagree on the width"
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::term_attach_pty::{
        resize_owned_term,
        tests::{cat_cfg, services_with_pty},
    };
    use crate::term_registry::TermEntry;

    #[tokio::test]
    async fn reads_every_view_the_pty_and_the_resizes_that_led_there() {
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        services
            .terms
            .lock()
            .unwrap()
            .commit(TermEntry::new("t2".into(), "sess-1".into(), 189, 50));
        resize_owned_term(&services, "t2", 189, 50).await;
        resize_owned_term(&services, "t1", 189, 50).await;

        let reading = read(&services, "t1").await;

        assert_eq!(reading.cockpit_terminal_id, "sess-1");
        assert_eq!(
            reading.views,
            [("t1".to_string(), 80, 24), ("t2".to_string(), 189, 50)]
        );
        assert_eq!(reading.pty, Some((189, 50)));
        assert_eq!(reading.pty_resizes.len(), 2, "{:?}", reading.pty_resizes);
        assert!(reading.pty_resizes[0].starts_with("spawn 80x24"));
        assert!(reading.pty_resizes[1].starts_with("resize t2 189x50"));
        assert!(reading.pty_resizes[1].contains("again: resize t1"));
    }

    #[tokio::test]
    async fn an_unknown_term_reads_as_empty() {
        let services = services_with_pty("t1", "sess-1", cat_cfg()).await;
        let reading = read(&services, "nope").await;
        assert!(reading.views.is_empty());
        assert_eq!(reading.pty, None);
    }
}
