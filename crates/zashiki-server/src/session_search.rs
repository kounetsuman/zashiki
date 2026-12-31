//! Finding events in the Timelines of the open Cockpit Terminals' Claude Sessions.

use crate::protocol::{SessionEvent, SessionEventKind, SessionSearchHit, SessionSearchTerminal};

pub const MIN_QUERY_CHARS: usize = 2;
pub const MAX_HITS: usize = 200;

/// The events of each Cockpit Terminal's Timeline whose text or whole text holds `query`, ignoring
/// case. A compaction is never one, as its row does not show its text.
pub fn search_timelines(
    timelines: Vec<(String, Vec<SessionEvent>)>,
    query: &str,
) -> Vec<SessionSearchTerminal> {
    let needle = query.trim().to_lowercase();
    if needle.chars().count() < MIN_QUERY_CHARS {
        return Vec::new();
    }
    let mut started_at = Vec::with_capacity(timelines.len());
    let mut found: Vec<(usize, SessionSearchHit)> = Vec::new();
    for (terminal, (_, events)) in timelines.iter().enumerate() {
        started_at.push(events.first().map_or(0, |event| event.at));
        for (position, event) in events.iter().enumerate() {
            if holds(event, &needle) {
                found.push((terminal, SessionSearchHit { position, event: event.clone() }));
            }
        }
    }
    found.sort_by(|(a_terminal, a), (b_terminal, b)| {
        b.event
            .at
            .cmp(&a.event.at)
            .then(a_terminal.cmp(b_terminal))
            .then(b.position.cmp(&a.position))
    });
    found.truncate(MAX_HITS);

    let mut hits_of: Vec<Vec<SessionSearchHit>> = vec![Vec::new(); timelines.len()];
    for (terminal, hit) in found {
        hits_of[terminal].push(hit);
    }
    let mut terminals: Vec<(u64, SessionSearchTerminal)> = timelines
        .into_iter()
        .zip(hits_of)
        .zip(started_at)
        .filter(|((_, hits), _)| !hits.is_empty())
        .map(|(((cockpit_terminal_id, _), hits), started)| {
            (started, SessionSearchTerminal { cockpit_terminal_id, hits })
        })
        .collect();
    terminals.sort_by(|(a_started, a), (b_started, b)| {
        b_started
            .cmp(a_started)
            .then_with(|| a.cockpit_terminal_id.cmp(&b.cockpit_terminal_id))
    });
    terminals.into_iter().map(|(_, terminal)| terminal).collect()
}

fn holds(event: &SessionEvent, needle: &str) -> bool {
    event.kind != SessionEventKind::Compaction
        && std::iter::once(event.text.as_str())
            .chain(event.full_text.as_deref())
            .any(|text| text.to_lowercase().contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(at: u64, kind: SessionEventKind, text: &str) -> SessionEvent {
        SessionEvent {
            at,
            kind,
            text: text.to_string(),
            full_text: None,
            tool: None,
            target: None,
            domains: vec![],
            via: vec![],
            outcome: None,
            denied_by: None,
            duration_ms: None,
            pre_tokens: None,
            post_tokens: None,
            agent_id: None,
        }
    }

    fn timeline(id: &str, events: Vec<SessionEvent>) -> (String, Vec<SessionEvent>) {
        (id.to_string(), events)
    }

    fn found(terminals: &[SessionSearchTerminal]) -> Vec<(&str, Vec<usize>)> {
        terminals
            .iter()
            .map(|t| {
                (
                    t.cockpit_terminal_id.as_str(),
                    t.hits.iter().map(|hit| hit.position).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn finds_the_events_whose_text_holds_the_query_ignoring_case() {
        let terminals = search_timelines(
            vec![timeline(
                "t1",
                vec![
                    event(1, SessionEventKind::Prompt, "Fix the Login form"),
                    event(2, SessionEventKind::Read, "src/auth.ts"),
                    event(3, SessionEventKind::Command, "pnpm test login"),
                ],
            )],
            "LOGIN",
        );
        assert_eq!(found(&terminals), vec![("t1", vec![2, 0])]);
        assert_eq!(terminals[0].hits[0].event.text, "pnpm test login");
    }

    #[test]
    fn finds_the_query_in_the_whole_text_of_a_cut_row() {
        let mut thought = event(1, SessionEventKind::Thinking, "First check the config.");
        thought.full_text = Some("First check the config.\nThen open acme-api/src/db.rs.".into());
        let terminals = search_timelines(vec![timeline("t1", vec![thought])], "db.rs");
        assert_eq!(found(&terminals), vec![("t1", vec![0])]);
    }

    #[test]
    fn takes_the_query_as_plain_text_not_a_pattern() {
        let terminals = search_timelines(
            vec![timeline(
                "t1",
                vec![
                    event(1, SessionEventKind::Command, "grep -r a.b src"),
                    event(2, SessionEventKind::Command, "grep -r axb src"),
                ],
            )],
            "a.b",
        );
        assert_eq!(found(&terminals), vec![("t1", vec![0])]);
    }

    #[test]
    fn trims_the_query_and_finds_nothing_for_under_two_characters() {
        let events = vec![event(1, SessionEventKind::Prompt, "a b c")];
        assert!(search_timelines(vec![timeline("t1", events.clone())], "  a  ").is_empty());
        assert!(search_timelines(vec![timeline("t1", events.clone())], "").is_empty());
        assert_eq!(found(&search_timelines(vec![timeline("t1", events)], " a b ")), vec![("t1", vec![0])]);
    }

    #[test]
    fn counts_characters_not_bytes_for_the_shortest_query() {
        let events = vec![event(1, SessionEventKind::Prompt, "認証を直して")];
        assert!(search_timelines(vec![timeline("t1", events.clone())], "認").is_empty());
        assert_eq!(found(&search_timelines(vec![timeline("t1", events)], "認証")), vec![("t1", vec![0])]);
    }

    #[test]
    fn never_finds_a_compaction() {
        let terminals = search_timelines(
            vec![timeline("t1", vec![event(1, SessionEventKind::Compaction, "auto")])],
            "auto",
        );
        assert!(terminals.is_empty());
    }

    #[test]
    fn puts_the_conversation_that_started_last_first_and_leaves_out_terminals_without_hits() {
        let terminals = search_timelines(
            vec![
                timeline(
                    "t1",
                    vec![
                        event(10, SessionEventKind::Prompt, "deploy acme-api"),
                        event(90, SessionEventKind::Command, "deploy"),
                    ],
                ),
                timeline("t2", vec![event(20, SessionEventKind::Prompt, "nothing here")]),
                timeline("t3", vec![event(30, SessionEventKind::Prompt, "deploy acme-web")]),
            ],
            "deploy",
        );
        assert_eq!(found(&terminals), vec![("t3", vec![0]), ("t1", vec![1, 0])]);
    }

    #[test]
    fn keeps_the_newest_two_hundred_hits_of_all_terminals() {
        let many = |from: u64| -> Vec<SessionEvent> {
            (0..150).map(|i| event(from + i * 2, SessionEventKind::Command, "cargo test")).collect()
        };
        let terminals = search_timelines(vec![timeline("t1", many(0)), timeline("t2", many(1))], "cargo");
        let total: usize = terminals.iter().map(|t| t.hits.len()).sum();
        assert_eq!(total, MAX_HITS);
        let oldest_kept = terminals.iter().flat_map(|t| &t.hits).map(|hit| hit.event.at).min().unwrap();
        assert_eq!(oldest_kept, 100);
        assert_eq!(found(&terminals)[0].1[0], 149);
    }
}
