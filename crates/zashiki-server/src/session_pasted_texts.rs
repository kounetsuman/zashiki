//! Texts pasted into a Claude Session, for the pasted texts popover. Claude Code inlines a pasted text
//! into the transcript, so they are read from its prompt history (`history.jsonl`) instead: each entry
//! lists its pastes either with the text inline or with the hash of a file under `paste-cache/`. Only
//! parsing is done here; reading the files is `claude_projects`' job.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::protocol::PastedText;

const PREVIEW_LINES: usize = 2;
const PREVIEW_LINE_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PastedTextSource {
    Inline(String),
    /// The `contentHash` of `paste-cache/<hash>.txt`, already checked to be hex only.
    Cached(String),
}

/// One text paste of a prompt history entry, before its text is read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PastedTextRecord {
    pub key: String,
    pub paste_number: u32,
    /// The `+M lines` Claude Code showed in the prompt's placeholder.
    pub shown_line_count: Option<u32>,
    pub timestamp: u64,
    pub source: PastedTextSource,
}

/// The text pastes of the prompt history so far, per Claude Session id, oldest first.
#[derive(Default)]
pub struct PastedTextScan {
    by_session: HashMap<String, Vec<PastedTextRecord>>,
}

impl PastedTextScan {
    pub fn feed(&mut self, line: &str) {
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            return;
        };
        let Some(sid) = entry.get("sessionId").and_then(Value::as_str) else {
            return;
        };
        let Some(timestamp) = entry.get("timestamp").and_then(Value::as_u64) else {
            return;
        };
        let Some(pastes) = entry.get("pastedContents").and_then(Value::as_object) else {
            return;
        };
        let display = entry.get("display").and_then(Value::as_str).unwrap_or("");
        let records = pastes.iter().filter_map(|(id, paste)| {
            let paste_number = paste_number(id, paste)?;
            if !placeholder_sent(display, paste_number) {
                return None;
            }
            Some(PastedTextRecord {
                key: pasted_text_key(timestamp, paste_number),
                paste_number,
                shown_line_count: shown_line_count(display, paste_number),
                timestamp,
                source: text_source(paste)?,
            })
        });
        let listed = self.by_session.entry(sid.to_string()).or_default();
        for record in records {
            listed.retain(|older| !record.resends(older));
            listed.push(record);
        }
    }

    pub fn of_session(&self, sid: &str) -> Vec<PastedTextRecord> {
        self.by_session.get(sid).cloned().unwrap_or_default()
    }
}

impl PastedTextRecord {
    /// Whether this is `older` sent again: recalling a prompt copies its pastes into the new entry.
    fn resends(&self, older: &PastedTextRecord) -> bool {
        self.paste_number == older.paste_number && self.source == older.source
    }
}

fn pasted_text_key(timestamp: u64, paste_number: u32) -> String {
    format!("{timestamp}:{paste_number}")
}

fn paste_number(id: &str, paste: &Value) -> Option<u32> {
    let from_field = match paste.get("id") {
        Some(Value::Number(n)) => n.as_u64().and_then(|n| u32::try_from(n).ok()),
        Some(Value::String(s)) => s.parse().ok(),
        _ => None,
    };
    from_field.or_else(|| id.parse().ok())
}

fn text_source(paste: &Value) -> Option<PastedTextSource> {
    if paste.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    if let Some(content) = paste.get("content").and_then(Value::as_str) {
        return Some(PastedTextSource::Inline(content.to_string()));
    }
    let hash = paste.get("contentHash").and_then(Value::as_str)?;
    is_hex(hash).then(|| PastedTextSource::Cached(hash.to_string()))
}

fn is_hex(hash: &str) -> bool {
    !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Whether the prompt as sent still holds the paste's placeholder, `[Pasted text #<n>]` or
/// `[Pasted text #<n> +<M> lines]`. Claude Code keeps a paste whose placeholder was deleted before
/// sending, but that text was never sent.
fn placeholder_sent(display: &str, paste_number: u32) -> bool {
    display.contains(&format!("[Pasted text #{paste_number}]"))
        || shown_line_count(display, paste_number).is_some()
}

/// The `M` of `[Pasted text #<n> +<M> lines]` in the prompt as Claude Code displayed it.
fn shown_line_count(display: &str, paste_number: u32) -> Option<u32> {
    let opening = format!("[Pasted text #{paste_number} +");
    let (_, rest) = display.split_once(&opening)?;
    rest.split_once(" lines]")?.0.parse().ok()
}

/// Where a cached paste's text is kept under the Claude config directory.
pub fn paste_cache_file(paste_cache_dir: &Path, hash: &str) -> PathBuf {
    paste_cache_dir.join(format!("{hash}.txt"))
}

/// What the list shows of a text, so a text already seen need not be read again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PastedTextSummary {
    preview: Vec<String>,
    /// Line breaks, but at least one line for a text that is not empty.
    line_count: u32,
}

impl PastedTextSummary {
    pub fn of(text: &str) -> Self {
        let line_breaks = u32::try_from(text.matches('\n').count()).unwrap_or(u32::MAX);
        Self {
            preview: text
                .lines()
                .take(PREVIEW_LINES)
                .map(|line| line.chars().take(PREVIEW_LINE_CHARS).collect())
                .collect(),
            line_count: if text.is_empty() { 0 } else { line_breaks.max(1) },
        }
    }
}

/// The list item for a paste whose text is summarized by `summary`. The line count follows Claude
/// Code's placeholder, which counts line breaks; without one, a text that has no line break still
/// counts as one line.
pub fn pasted_text(record: &PastedTextRecord, summary: &PastedTextSummary) -> PastedText {
    PastedText {
        key: record.key.clone(),
        paste_number: record.paste_number,
        line_count: record.shown_line_count.unwrap_or(summary.line_count),
        preview: summary.preview.clone(),
        timestamp: record.timestamp,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SID: &str = "s-1";

    fn entry(sid: &str, timestamp: u64, display: &str, pastes: Value) -> String {
        json!({"display": display, "pastedContents": pastes, "timestamp": timestamp,
            "project": "/work/repo", "sessionId": sid})
        .to_string()
    }

    fn item(record: &PastedTextRecord, text: &str) -> PastedText {
        pasted_text(record, &PastedTextSummary::of(text))
    }

    fn scan(lines: &[String]) -> PastedTextScan {
        let mut scan = PastedTextScan::default();
        for line in lines {
            scan.feed(line);
        }
        scan
    }

    fn record(key: &str, paste_number: u32, shown: Option<u32>, timestamp: u64, source: PastedTextSource) -> PastedTextRecord {
        PastedTextRecord { key: key.into(), paste_number, shown_line_count: shown, timestamp, source }
    }

    #[test]
    fn inline_and_cached_pastes_are_both_recorded() {
        let scan = scan(&[
            entry(SID, 100, "see [Pasted text #1 +2 lines]",
                json!({"1": {"id": 1, "type": "text", "content": "a\nb\nc"}})),
            entry(SID, 200, "and [Pasted text #2 +40 lines]",
                json!({"2": {"id": 2, "type": "text", "contentHash": "c4a03e39ee465b9d"}})),
        ]);
        assert_eq!(
            scan.of_session(SID),
            vec![
                record("100:1", 1, Some(2), 100, PastedTextSource::Inline("a\nb\nc".into())),
                record("200:2", 2, Some(40), 200, PastedTextSource::Cached("c4a03e39ee465b9d".into())),
            ]
        );
    }

    #[test]
    fn a_paste_whose_placeholder_was_deleted_before_sending_is_left_out() {
        let scan = scan(&[entry(
            SID,
            100,
            "kept [Pasted text #2] and [Pasted text #3 +1 lines], not #1 nor [Pasted text #10]",
            json!({
                "1": {"id": 1, "type": "text", "content": "deleted"},
                "2": {"id": 2, "type": "text", "content": "short"},
                "3": {"id": 3, "type": "text", "content": "a\nb"},
            }),
        )]);
        let numbers: Vec<u32> = scan.of_session(SID).iter().map(|r| r.paste_number).collect();
        assert_eq!(numbers, vec![2, 3]);
    }

    #[test]
    fn a_prompt_sent_again_lists_its_pastes_once_at_the_newest_time() {
        let inline = json!({"1": {"id": 1, "type": "text", "content": "same"}});
        let cached = json!({"2": {"id": 2, "type": "text", "contentHash": "ab12"}});
        let scan = scan(&[
            entry(SID, 100, "[Pasted text #1]", inline.clone()),
            entry(SID, 200, "[Pasted text #2 +3 lines]", cached.clone()),
            entry(SID, 300, "again [Pasted text #1]", inline),
            entry(SID, 400, "again [Pasted text #2 +3 lines]", cached),
            entry(SID, 500, "[Pasted text #1]", json!({"1": {"id": 1, "type": "text", "content": "other"}})),
            entry("s-2", 600, "[Pasted text #1]", json!({"1": {"id": 1, "type": "text", "content": "same"}})),
        ]);
        let keys: Vec<String> = scan.of_session(SID).into_iter().map(|r| r.key).collect();
        assert_eq!(keys, vec!["300:1", "400:2", "500:1"]);
        assert_eq!(scan.of_session("s-2").len(), 1);
    }

    #[test]
    fn other_sessions_and_other_paste_types_are_left_out() {
        let scan = scan(&[
            entry("s-2", 100, "[Pasted text #1]", json!({"1": {"id": 1, "type": "text", "content": "theirs"}})),
            entry(SID, 200, "[Image #1]", json!({"1": {"id": 1, "type": "image", "content": "iVBORw0KGgo="}})),
        ]);
        assert!(scan.of_session(SID).is_empty());
        assert_eq!(scan.of_session("s-2").len(), 1);
        assert!(scan.of_session("s-3").is_empty());
    }

    #[test]
    fn the_paste_number_comes_from_the_id_as_a_number_or_a_string_or_from_the_key() {
        let scan = scan(&[entry(
            SID,
            100,
            "[Pasted text #3] [Pasted text #4] [Pasted text #5]",
            json!({
                "3": {"id": "3", "type": "text", "content": "x"},
                "4": {"type": "text", "content": "y"},
                "5": {"id": 5, "type": "text", "content": "z"},
            }),
        )]);
        let numbers: Vec<u32> = scan.of_session(SID).iter().map(|r| r.paste_number).collect();
        assert_eq!(numbers, vec![3, 4, 5]);
    }

    #[test]
    fn a_hash_that_is_not_hex_is_rejected() {
        let scan = scan(&[entry(
            SID,
            100,
            "[Pasted text #1] [Pasted text #2] [Pasted text #3]",
            json!({
                "1": {"id": 1, "type": "text", "contentHash": "../../secret"},
                "2": {"id": 2, "type": "text", "contentHash": ""},
                "3": {"id": 3, "type": "text", "contentHash": "abc123"},
            }),
        )]);
        let numbers: Vec<u32> = scan.of_session(SID).iter().map(|r| r.paste_number).collect();
        assert_eq!(numbers, vec![3]);
    }

    #[test]
    fn a_bad_line_or_an_entry_without_a_session_or_time_does_not_hide_the_rest() {
        let pastes = json!({"1": {"id": 1, "type": "text", "content": "x"}});
        let scan = scan(&[
            "{not json".to_string(),
            json!({"display": "", "pastedContents": pastes, "timestamp": 100}).to_string(),
            json!({"display": "", "pastedContents": pastes, "sessionId": SID}).to_string(),
            json!({"display": "", "pastedContents": "nope", "timestamp": 100, "sessionId": SID}).to_string(),
            entry(SID, 300, "[Pasted text #1]", pastes.clone()),
        ]);
        let keys: Vec<String> = scan.of_session(SID).into_iter().map(|r| r.key).collect();
        assert_eq!(keys, vec!["300:1"]);
    }

    #[test]
    fn the_shown_line_count_is_read_from_the_placeholder_of_that_paste() {
        assert_eq!(shown_line_count("a [Pasted text #1 +5 lines] b [Pasted text #2 +12 lines]", 2), Some(12));
        assert_eq!(shown_line_count("[Pasted text #1]", 1), None);
        assert_eq!(shown_line_count("[Pasted text #12 +3 lines]", 1), None);
        assert_eq!(shown_line_count("no placeholder", 1), None);
    }

    #[test]
    fn the_list_item_counts_line_breaks_when_no_placeholder_says_otherwise() {
        let counted = item(&record("1:1", 1, None, 1, PastedTextSource::Inline(String::new())), "a\nb\nc\n");
        assert_eq!(counted.line_count, 3);
        let shown = item(&record("1:1", 1, Some(9), 1, PastedTextSource::Inline(String::new())), "a\nb");
        assert_eq!(shown.line_count, 9);
    }

    #[test]
    fn a_text_without_a_line_break_counts_as_one_line_when_no_placeholder_says_otherwise() {
        let unshown = |text: &str| {
            item(&record("1:1", 1, None, 1, PastedTextSource::Inline(String::new())), text).line_count
        };
        assert_eq!(unshown("one line"), 1);
        assert_eq!(unshown("a\nb"), 1);
        assert_eq!(unshown("a\nb\nc"), 2);
        assert_eq!(unshown(""), 0);
    }

    #[test]
    fn the_preview_is_the_first_two_lines_capped_in_length() {
        let long = "あ".repeat(250);
        let capped = item(
            &record("7:2", 2, None, 7, PastedTextSource::Inline(String::new())),
            &format!("{long}\r\nsecond\nthird"),
        );
        assert_eq!(
            capped,
            PastedText {
                key: "7:2".into(),
                paste_number: 2,
                line_count: 2,
                preview: vec!["あ".repeat(200), "second".into()],
                timestamp: 7,
            }
        );
        let single = item(&record("7:3", 3, None, 7, PastedTextSource::Inline(String::new())), "one");
        assert_eq!(single.preview, vec!["one".to_string()]);
    }

    #[test]
    fn a_cached_paste_lives_under_its_hash() {
        assert_eq!(
            paste_cache_file(Path::new("/c/paste-cache"), "abc1"),
            PathBuf::from("/c/paste-cache/abc1.txt")
        );
    }
}
