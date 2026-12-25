//! How far a session's current batch of subagents has got, and which of them has gone quiet.

/// One subagent as its transcript and metadata files describe it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubagentRecord {
    pub agent_id: String,
    /// The description it was started with, or its name or type when it has none.
    pub label: Option<String>,
    pub finished: bool,
    pub started_ms: u64,
    pub last_write_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuietSubagent {
    pub label: Option<String>,
    pub quiet_since_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubagentProgress {
    pub done: u32,
    pub total: u32,
    /// Longest quiet first.
    pub quiet: Vec<QuietSubagent>,
}

/// An unfinished subagent that has written nothing for this long is taken to be gone (interrupted),
/// not running.
pub const LIVE_WITHIN_MS: u64 = 30 * 60_000;
/// An unfinished, live subagent that has written nothing for longer than this is shown as quiet.
pub const QUIET_AFTER_MS: u64 = 2 * 60_000;
pub const MAX_QUIET: usize = 3;

fn is_live(record: &SubagentRecord, now_ms: u64) -> bool {
    !record.finished && now_ms.saturating_sub(record.last_write_ms) <= LIVE_WITHIN_MS
}

/// The batch is every subagent started since the user's last prompt plus any still live from before it.
/// Nothing is reported while none of them is live: the session row already says the work is done.
pub fn subagent_progress(
    records: &[SubagentRecord],
    now_ms: u64,
    prompt_sent_ms: Option<u64>,
) -> Option<SubagentProgress> {
    if !records.iter().any(|r| is_live(r, now_ms)) {
        return None;
    }
    let batch: Vec<&SubagentRecord> = records
        .iter()
        .filter(|r| is_live(r, now_ms) || prompt_sent_ms.is_some_and(|t| r.started_ms >= t))
        .collect();
    let mut quiet: Vec<QuietSubagent> = batch
        .iter()
        .filter(|r| is_live(r, now_ms) && now_ms.saturating_sub(r.last_write_ms) > QUIET_AFTER_MS)
        .map(|r| QuietSubagent { label: r.label.clone(), quiet_since_ms: r.last_write_ms })
        .collect();
    quiet.sort_by_key(|q| q.quiet_since_ms);
    quiet.truncate(MAX_QUIET);
    Some(SubagentProgress {
        done: batch.iter().filter(|r| r.finished).count() as u32,
        total: batch.len() as u32,
        quiet,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 10_000_000_000;
    const MIN: u64 = 60_000;
    const TURN: u64 = NOW - 20 * MIN;

    fn rec(label: &str, finished: bool, started_ago_min: u64, quiet_min: u64) -> SubagentRecord {
        SubagentRecord {
            agent_id: label.to_string(),
            label: Some(label.to_string()),
            finished,
            started_ms: NOW - started_ago_min * MIN,
            last_write_ms: NOW - quiet_min * MIN,
        }
    }

    #[test]
    fn reports_nothing_without_a_live_subagent() {
        let records = [rec("a", true, 5, 1), rec("b", false, 120, 60)];
        assert_eq!(subagent_progress(&records, NOW, Some(TURN)), None);
        assert_eq!(subagent_progress(&[], NOW, Some(TURN)), None);
    }

    #[test]
    fn counts_the_turns_subagents_done_out_of_all() {
        let records = [
            rec("a", true, 10, 5),
            rec("b", true, 10, 4),
            rec("c", false, 10, 0),
            rec("d", false, 10, 0),
        ];
        let p = subagent_progress(&records, NOW, Some(TURN)).unwrap();
        assert_eq!((p.done, p.total), (2, 4));
        assert!(p.quiet.is_empty());
    }

    #[test]
    fn leaves_out_finished_subagents_from_before_the_turn() {
        let records = [rec("old", true, 40, 30), rec("new", false, 5, 0)];
        let p = subagent_progress(&records, NOW, Some(TURN)).unwrap();
        assert_eq!((p.done, p.total), (0, 1));
    }

    #[test]
    fn keeps_a_live_subagent_from_before_the_turn() {
        let records = [rec("carried", false, 40, 1), rec("new", true, 5, 2)];
        let p = subagent_progress(&records, NOW, Some(TURN)).unwrap();
        assert_eq!((p.done, p.total), (1, 2));
    }

    #[test]
    fn without_a_turn_start_counts_only_the_live_ones() {
        let records = [rec("a", true, 5, 2), rec("b", false, 5, 0)];
        let p = subagent_progress(&records, NOW, None).unwrap();
        assert_eq!((p.done, p.total), (0, 1));
    }

    #[test]
    fn an_unfinished_subagent_silent_past_the_live_limit_is_gone() {
        let records = [rec("gone", false, 15, 31), rec("live", false, 5, 0)];
        let p = subagent_progress(&records, NOW, Some(TURN)).unwrap();
        assert_eq!((p.done, p.total), (0, 2));
        assert!(p.quiet.is_empty());
    }

    #[test]
    fn names_live_subagents_quiet_past_the_limit_longest_first() {
        let records = [
            rec("two", false, 10, 2),
            rec("three", false, 10, 3),
            rec("ten", false, 15, 10),
            rec("five", false, 10, 5),
            rec("four", false, 10, 4),
            rec("done", true, 10, 9),
        ];
        let p = subagent_progress(&records, NOW, Some(TURN)).unwrap();
        let labels: Vec<_> = p.quiet.iter().map(|q| q.label.clone().unwrap()).collect();
        assert_eq!(labels, ["ten", "five", "four"]);
        assert_eq!(p.quiet[0].quiet_since_ms, NOW - 10 * MIN);
    }

    #[test]
    fn exactly_the_quiet_limit_is_not_quiet_yet() {
        let mut r = rec("a", false, 5, 0);
        r.last_write_ms = NOW - QUIET_AFTER_MS;
        let p = subagent_progress(&[r], NOW, Some(TURN)).unwrap();
        assert!(p.quiet.is_empty());
    }
}
