//! How much and how recently the user has used each Cockpit Terminal, and which ones to recommend
//! as a destination. Canonical spec: the tests below.

use std::collections::VecDeque;

/// Something the user did in a Cockpit Terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageKind {
    /// Opened it in the cockpit.
    Focus,
    /// Typed into it.
    Typing,
    /// Pressed Enter in it, which sends a prompt to Claude Code.
    Send,
}

impl UsageKind {
    fn weight(self) -> f64 {
        match self {
            UsageKind::Focus | UsageKind::Typing => 1.0,
            UsageKind::Send => 2.0,
        }
    }
}

const MINUTE_MS: u64 = 60_000;
/// A use this long ago counts half as much as one now.
pub const HALF_LIFE_MS: u64 = 60 * MINUTE_MS;
const FORGET_AFTER_MS: u64 = 24 * 60 * MINUTE_MS;
/// Upper bound on what one terminal keeps, whatever the clock does.
const MAX_ENTRIES: usize = 3 * 24 * 60;
/// How many terminals are recommended.
pub const RECOMMENDED: usize = 5;

/// The uses of one Cockpit Terminal, each kind counted at most once a minute so that a burst of
/// keystrokes weighs the same as one.
#[derive(Debug, Default)]
pub struct UsageLog {
    entries: VecDeque<(UsageKind, u64)>,
}

impl UsageLog {
    pub fn record(&mut self, kind: UsageKind, now_ms: u64) {
        let minute = now_ms / MINUTE_MS;
        let seen = self
            .entries
            .iter()
            .rev()
            .take_while(|(_, at)| *at == minute)
            .any(|(k, _)| *k == kind);
        if !seen {
            self.entries.push_back((kind, minute));
        }
        let oldest_kept = now_ms.saturating_sub(FORGET_AFTER_MS) / MINUTE_MS;
        while self.entries.front().is_some_and(|(_, at)| *at < oldest_kept) || self.entries.len() > MAX_ENTRIES {
            self.entries.pop_front();
        }
    }

    /// Higher for a terminal used more and more recently.
    pub fn score(&self, now_ms: u64) -> f64 {
        self.entries
            .iter()
            .map(|(kind, minute)| (kind, now_ms.saturating_sub(minute * MINUTE_MS)))
            .filter(|(_, age)| *age <= FORGET_AFTER_MS)
            .map(|(kind, age)| kind.weight() * 0.5_f64.powf(age as f64 / HALF_LIFE_MS as f64))
            .sum()
    }
}

/// The terminals to recommend, best first: by score, then by when each was last used, which is all
/// that tells terminals apart once the scores are gone (after zashiki restarts).
pub fn recommend<'a>(terminals: impl IntoIterator<Item = (&'a str, f64, u64)>) -> Vec<String> {
    let mut ranked: Vec<(&str, f64, u64)> = terminals.into_iter().collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(b.2.cmp(&a.2)));
    ranked.into_iter().take(RECOMMENDED).map(|(id, ..)| id.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000 * 24 * 60 * MINUTE_MS;

    fn log(uses: &[(UsageKind, u64)]) -> UsageLog {
        let mut log = UsageLog::default();
        for (kind, at) in uses {
            log.record(*kind, *at);
        }
        log
    }

    #[test]
    fn an_unused_terminal_scores_nothing() {
        assert_eq!(UsageLog::default().score(NOW), 0.0);
    }

    #[test]
    fn a_burst_of_keystrokes_in_one_minute_counts_once() {
        let burst = log(&[(UsageKind::Typing, NOW), (UsageKind::Typing, NOW + 1_000), (UsageKind::Typing, NOW + 30_000)]);
        assert_eq!(burst.score(NOW), log(&[(UsageKind::Typing, NOW)]).score(NOW));
    }

    #[test]
    fn different_kinds_in_one_minute_all_count() {
        let both = log(&[(UsageKind::Typing, NOW), (UsageKind::Send, NOW + 1_000)]);
        assert_eq!(both.score(NOW), 3.0);
    }

    #[test]
    fn sending_counts_more_than_typing_or_opening() {
        assert!(log(&[(UsageKind::Send, NOW)]).score(NOW) > log(&[(UsageKind::Typing, NOW)]).score(NOW));
        assert_eq!(log(&[(UsageKind::Focus, NOW)]).score(NOW), log(&[(UsageKind::Typing, NOW)]).score(NOW));
    }

    #[test]
    fn a_use_counts_half_after_an_hour() {
        let once = log(&[(UsageKind::Typing, NOW)]);
        assert!((once.score(NOW + HALF_LIFE_MS) - 0.5).abs() < 1e-9);
    }

    #[test]
    fn many_older_uses_outweigh_one_fresh_use() {
        let busy: Vec<_> = (1..=10).map(|m| (UsageKind::Typing, NOW - m * MINUTE_MS - HALF_LIFE_MS)).collect();
        assert!(log(&busy).score(NOW) > log(&[(UsageKind::Typing, NOW)]).score(NOW));
    }

    #[test]
    fn uses_older_than_a_day_are_forgotten() {
        let old = log(&[(UsageKind::Send, NOW - FORGET_AFTER_MS - MINUTE_MS), (UsageKind::Focus, NOW)]);
        assert_eq!(old.score(NOW), 1.0);
    }

    #[test]
    fn a_terminal_left_alone_for_a_day_scores_nothing() {
        let once = log(&[(UsageKind::Send, NOW)]);
        assert_eq!(once.score(NOW + FORGET_AFTER_MS + MINUTE_MS), 0.0);
    }

    #[test]
    fn recommends_the_highest_scores_first() {
        let picked = recommend([("a", 1.0, 0), ("b", 3.0, 0), ("c", 2.0, 0)]);
        assert_eq!(picked, ["b", "c", "a"]);
    }

    #[test]
    fn breaks_ties_by_the_last_use() {
        let picked = recommend([("old", 0.0, 100), ("new", 0.0, 200)]);
        assert_eq!(picked, ["new", "old"]);
    }

    #[test]
    fn recommends_at_most_five() {
        let ids = ["a", "b", "c", "d", "e", "f", "g"];
        let picked = recommend(ids.iter().enumerate().map(|(i, id)| (*id, i as f64, 0)));
        assert_eq!(picked, ["g", "f", "e", "d", "c"]);
    }

    #[test]
    fn recommends_nothing_without_terminals() {
        assert!(recommend([]).is_empty());
    }
}
