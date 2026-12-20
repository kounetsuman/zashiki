//! What the client may have logged (`log.report`), and the server's own operations. A record is
//! refused when it holds anything the schema does not name: `operations.log` takes ids, numbers and
//! fixed words only.

use std::time::Duration;

use serde::{Deserialize, Deserializer, Serialize};

use crate::logs::{Logs, Side};

const MAX_ID_CHARS: usize = 64;
const MAX_ERROR_CHARS: usize = 500;

/// An id, never free text: what it may hold is what makes ids (`@1`, a UUID).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct LogId(String);

impl LogId {
    pub fn parse(id: &str) -> Option<Self> {
        let is_id = !id.is_empty()
            && id.len() <= MAX_ID_CHARS
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.:@%".contains(c));
        is_id.then(|| Self(id.to_string()))
    }
}

impl<'de> Deserialize<'de> for LogId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let id = String::deserialize(deserializer)?;
        Self::parse(&id).ok_or_else(|| serde::de::Error::custom("not an id"))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    ago_ms: u64,
    entry: Entry,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Entry {
    Operation(ClientOperation),
    Error(ClientError),
    BlankTerminal(BlankTerminal),
    OutputNotReceived(OutputNotReceived),
    OutputNotWritten(OutputNotWritten),
    Input(Box<Input>),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op")]
enum ClientOperation {
    #[serde(rename = "terminal.open")]
    Open(TerminalOpen),
    #[serde(rename = "terminal.start")]
    Start(TerminalStart),
    #[serde(rename = "terminal.input")]
    Input(TerminalInput),
}

#[derive(Serialize)]
enum TerminalOpenOp {
    #[serde(rename = "terminal.open")]
    TerminalOpen,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Cause {
    First,
    Switch,
    Reconnect,
    HistoryReplaced,
    KeepLive,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Shown,
    Left,
    Disconnected,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TerminalOpen {
    op_id: LogId,
    cockpit_terminal_id: LogId,
    total_ms: u64,
    outcome: Outcome,
    cause: Cause,
    kept_live: bool,
    replay_chars: u64,
    size_changes: u64,
    pull_backs: u64,
    rows: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_byte_ms: Option<u64>,
    parse_ms: u64,
    resize_ms: u64,
    blocked_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    settle_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    draw_ms: Option<u64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum StartOutcome {
    Ready,
    Failed,
    Closed,
    Timeout,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum StartCause {
    New,
    Duplicate,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TerminalStart {
    op_id: LogId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cockpit_terminal_id: Option<LogId>,
    total_ms: u64,
    outcome: StartOutcome,
    cause: StartCause,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    listed_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shell_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    connect_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ready_ms: Option<u64>,
    blocked_ms: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum InputOutcome {
    Ended,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TerminalInput {
    op_id: LogId,
    cockpit_terminal_id: LogId,
    total_ms: u64,
    outcome: InputOutcome,
    keys: u64,
    measured: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arrive_p50_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arrive_p90_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arrive_max_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    echo_p50_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    echo_p90_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    echo_max_ms: Option<u64>,
    blocked_ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClientError {
    message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BlankTerminal {
    cockpit_terminal_id: LogId,
    cols: u64,
    rows: u64,
    written_chars: u64,
    replaying: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AwaitedAfter {
    Attach,
    Switch,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OutputNotReceived {
    cockpit_terminal_id: LogId,
    after: AwaitedAfter,
    waited_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OutputNotWritten {
    cockpit_terminal_id: LogId,
    waited_ms: u64,
    unwritten_chars: u64,
    queued_steps: u64,
    xterm_writes: u64,
    #[serde(default)]
    xterm_unparsed: Option<u64>,
    replaying: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    at: String,
    event: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_code: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    is_composing: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    data_length: Option<u64>,
    value_length: u64,
    value_tail: String,
    selection_start: Option<u64>,
    selection_end: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    related_target: Option<String>,
}

/// Writes what the client reports. `dropped` is how many records it let go of while disconnected.
pub fn write(logs: &Logs, records: &[serde_json::Value], dropped: u32) {
    if dropped > 0 {
        tracing::warn!(
            dropped,
            "the client let go of log records while disconnected"
        );
    }
    let mut refused = 0_u32;
    for record in records {
        match Record::deserialize(record) {
            Ok(record) => write_record(logs, record),
            Err(_) => refused += 1,
        }
    }
    // Not what was refused, nor why: either could quote the text the schema keeps out.
    if refused > 0 {
        tracing::warn!(refused, "log records from the client were refused");
    }
}

fn write_record(logs: &Logs, Record { ago_ms, entry }: Record) {
    match entry {
        Entry::Operation(operation) => {
            logs.operation(Side::Client, Duration::from_millis(ago_ms), &operation)
        }
        Entry::Error(ClientError { message }) => {
            let message: String = message.chars().take(MAX_ERROR_CHARS).collect();
            tracing::warn!(ago_ms, ?message, "uncaught error in the client");
        }
        Entry::BlankTerminal(blank) => tracing::warn!(
            ago_ms,
            cockpit_terminal = %blank.cockpit_terminal_id.0,
            cols = blank.cols,
            rows = blank.rows,
            written_chars = blank.written_chars,
            replaying = blank.replaying,
            "a terminal on screen is blank although it was written output"
        ),
        Entry::OutputNotReceived(awaited) => tracing::warn!(
            ago_ms,
            cockpit_terminal = %awaited.cockpit_terminal_id.0,
            after = ?awaited.after,
            waited_ms = awaited.waited_ms,
            "a terminal's history did not arrive after it was attached or switched to"
        ),
        Entry::OutputNotWritten(stuck) => tracing::warn!(
            ago_ms,
            cockpit_terminal = %stuck.cockpit_terminal_id.0,
            waited_ms = stuck.waited_ms,
            unwritten_chars = stuck.unwritten_chars,
            queued_steps = stuck.queued_steps,
            xterm_writes = stuck.xterm_writes,
            xterm_unparsed = ?stuck.xterm_unparsed,
            replaying = stuck.replaying,
            "output that arrived is not being written to the terminal"
        ),
        Entry::Input(input) => logs.input(&input),
    }
}

/// The server's line for one opening of a terminal: sending its history to the client.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOpenSent {
    op: TerminalOpenOp,
    #[serde(skip_serializing_if = "Option::is_none")]
    op_id: Option<LogId>,
    cockpit_terminal_id: String,
    total_ms: u64,
    outcome: SentOutcome,
    replay_bytes: u64,
    snapshot_ms: u64,
    send_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum SentOutcome {
    Sent,
    Disconnected,
}

impl TerminalOpenSent {
    pub fn new(
        op_id: Option<LogId>,
        cockpit_terminal_id: &str,
        replay_bytes: usize,
        snapshot: Duration,
        send: Duration,
        sent: bool,
    ) -> Self {
        let ms = |d: Duration| d.as_millis() as u64;
        Self {
            op: TerminalOpenOp::TerminalOpen,
            op_id,
            cockpit_terminal_id: cockpit_terminal_id.to_string(),
            total_ms: ms(snapshot + send),
            outcome: if sent {
                SentOutcome::Sent
            } else {
                SentOutcome::Disconnected
            },
            replay_bytes: replay_bytes as u64,
            snapshot_ms: ms(snapshot),
            send_ms: ms(send),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn lines(path: &std::path::Path) -> Vec<Value> {
        std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    /// The lines of (operations.log, input.log) after `write`.
    pub(crate) fn logged(write: impl FnOnce(&Logs)) -> (Vec<Value>, Vec<Value>) {
        let dir = tempfile::tempdir().unwrap();
        let (logs, guards) = crate::logging::open_side_logs(
            dir.path(),
            crate::logs::LogSizeLimit::default(),
            Some("1.2.3".to_string()),
            None,
        );
        write(&logs);
        drop(logs);
        drop(guards);
        (
            lines(&dir.path().join("operations.log")),
            lines(&dir.path().join("input.log")),
        )
    }

    fn open() -> Value {
        json!({
            "kind": "operation", "op": "terminal.open", "opId": "op-1", "cockpitTerminalId": "@1",
            "totalMs": 1800, "outcome": "shown", "cause": "switch", "keptLive": false,
            "replayChars": 2_700_000, "sizeChanges": 12, "pullBacks": 3, "rows": 9000,
            "firstByteMs": 4, "parseMs": 200, "resizeMs": 50, "blockedMs": 900,
            "settleMs": 150, "drawMs": 30,
        })
    }

    fn with(mut entry: Value, key: &str, value: Value) -> Value {
        entry[key] = value;
        entry
    }

    fn report(logs: &Logs, entry: Value) {
        write(logs, &[json!({ "agoMs": 5, "entry": entry })], 0);
    }

    #[test]
    fn operations_log_switched_off_takes_no_lines_until_it_is_on_again() {
        let (operations, _) = logged(|logs| {
            report(logs, with(open(), "opId", json!("op-1")));
            logs.set_operations_log_enabled(false);
            report(logs, with(open(), "opId", json!("op-2")));
            logs.set_operations_log_enabled(true);
            report(logs, with(open(), "opId", json!("op-3")));
        });
        let ids: Vec<_> = operations.iter().map(|line| line["opId"].clone()).collect();
        assert_eq!(ids, [json!("op-1"), json!("op-3")]);
    }

    #[test]
    fn an_opening_is_one_line_stamped_with_when_and_which_version() {
        let (operations, input) = logged(|logs| report(logs, open()));
        assert_eq!(operations.len(), 1);
        let line = &operations[0];
        assert_eq!(line["version"], "1.2.3");
        assert_eq!(line["side"], "client");
        assert_eq!(line["op"], "terminal.open");
        assert_eq!(line["parseMs"], 200);
        assert!(line["at"].as_str().unwrap().ends_with('Z'));
        assert!(input.is_empty());
    }

    #[test]
    fn every_operation_line_carries_the_machine_load_at_one_decimal() {
        let (operations, _) = logged(|logs| report(logs, open()));
        let load = operations[0]["loadAvg"].as_f64().expect("loadAvg");
        assert!(load >= 0.0);
        assert_eq!((load * 10.0).round() / 10.0, load);
    }

    #[test]
    fn an_opening_left_before_its_end_has_no_waits() {
        let mut entry = with(open(), "outcome", json!("left"));
        for key in ["firstByteMs", "settleMs", "drawMs"] {
            entry.as_object_mut().unwrap().remove(key);
        }
        let (operations, _) = logged(|logs| report(logs, entry));
        assert_eq!(operations[0]["outcome"], "left");
        assert!(operations[0].get("settleMs").is_none());
    }

    #[test]
    fn a_record_with_free_text_or_an_unknown_field_is_refused() {
        for entry in [
            with(open(), "title", json!("x")),
            with(open(), "outcome", json!("secret")),
            with(open(), "cause", json!("secret")),
            with(open(), "op", json!("secret")),
            with(open(), "opId", json!("rm -rf /")),
            with(open(), "cockpitTerminalId", json!("/Users/alice/api")),
            with(open(), "opId", json!("a".repeat(65))),
            with(open(), "rows", json!("many")),
            json!({ "kind": "other" }),
        ] {
            let (operations, input) = logged(|logs| report(logs, entry.clone()));
            assert!(operations.is_empty() && input.is_empty(), "{entry}");
        }
    }

    fn start() -> Value {
        json!({
            "kind": "operation", "op": "terminal.start", "opId": "op-2", "cockpitTerminalId": "@2",
            "totalMs": 1700, "outcome": "ready", "cause": "new", "listedMs": 40, "shellMs": 40,
            "claudeMs": 600, "connectMs": 1200, "readyMs": 1700, "blockedMs": 300,
        })
    }

    fn typing() -> Value {
        json!({
            "kind": "operation", "op": "terminal.input", "opId": "op-3", "cockpitTerminalId": "@1",
            "totalMs": 4000, "outcome": "ended", "keys": 12, "measured": 5,
            "arriveP50Ms": 30, "arriveP90Ms": 80, "arriveMaxMs": 90,
            "echoP50Ms": 35, "echoP90Ms": 90, "echoMaxMs": 120, "blockedMs": 50,
        })
    }

    #[test]
    fn the_start_of_a_terminal_and_a_run_of_typing_are_logged_as_sent() {
        let unlisted = {
            let mut entry = with(start(), "outcome", json!("timeout"));
            let fields = entry.as_object_mut().unwrap();
            fields.remove("cockpitTerminalId");
            fields.remove("listedMs");
            entry
        };
        for entry in [start(), unlisted, typing()] {
            let (operations, _) = logged(|logs| report(logs, entry.clone()));
            assert_eq!(operations.len(), 1, "{entry}");
            for (key, value) in entry.as_object().unwrap() {
                if key != "kind" {
                    assert_eq!(&operations[0][key], value, "{key}");
                }
            }
        }
    }

    #[test]
    fn a_start_or_typing_with_anything_unnamed_is_refused() {
        for entry in [
            with(start(), "outcome", json!("slow")),
            with(start(), "replayChars", json!(1)),
            with(typing(), "data", json!("ls")),
            with(typing(), "outcome", json!("ready")),
            with(typing(), "op", json!("terminal.other")),
        ] {
            let (operations, _) = logged(|logs| report(logs, entry.clone()));
            assert!(operations.is_empty(), "{entry}");
        }
    }

    #[test]
    fn output_not_received_or_not_written_is_read_and_free_text_in_it_refused() {
        let read = |entry: Value| Record::deserialize(json!({ "agoMs": 5, "entry": entry })).is_ok();
        let not_received = json!({
            "kind": "output_not_received", "cockpitTerminalId": "@1", "after": "switch",
            "waitedMs": 10_000,
        });
        let not_written = json!({
            "kind": "output_not_written", "cockpitTerminalId": "@1", "waitedMs": 10_000,
            "unwrittenChars": 20_000, "queuedSteps": 3, "xtermWrites": 1, "replaying": true,
        });
        assert!(read(not_received.clone()));
        assert!(read(not_written.clone()));
        assert!(read(with(not_written.clone(), "xtermUnparsed", json!(0))));
        assert!(!read(with(not_received, "after", json!("secret"))));
        assert!(!read(with(not_written, "title", json!("x"))));
    }

    #[test]
    fn a_refused_record_does_not_take_the_others_with_it() {
        let (operations, _) = logged(|logs| {
            write(
                logs,
                &[
                    json!({ "agoMs": 5, "entry": with(open(), "x", json!(1)) }),
                    json!({ "agoMs": 5, "entry": open() }),
                ],
                0,
            )
        });
        assert_eq!(operations.len(), 1);
    }

    #[test]
    fn typed_input_goes_to_its_own_file() {
        let (operations, input) = logged(|logs| {
            report(
                logs,
                json!({
                    "kind": "input", "at": "2026-01-01T00:00:00.000Z", "event": "sent", "data": "a",
                    "dataLength": 1, "valueLength": 1, "valueTail": "a",
                    "selectionStart": 1, "selectionEnd": null,
                }),
            )
        });
        assert!(operations.is_empty());
        assert_eq!(input[0]["data"], "a");
        assert_eq!(input[0]["version"], "1.2.3");
    }

    #[test]
    fn a_focus_move_is_written_with_both_of_its_sides() {
        let (_, input) = logged(|logs| {
            report(
                logs,
                json!({
                    "kind": "input", "at": "2026-01-01T00:00:00.000Z", "event": "focusout",
                    "valueLength": 0, "valueTail": "", "selectionStart": null, "selectionEnd": null,
                    "target": "textarea.xterm-helper-textarea in terminal slot",
                    "relatedTarget": "button.session-org-new",
                }),
            )
        });
        assert_eq!(input[0]["target"], "textarea.xterm-helper-textarea in terminal slot");
        assert_eq!(input[0]["relatedTarget"], "button.session-org-new");
    }

    #[test]
    fn the_servers_line_carries_the_id_the_client_gave() {
        let (operations, _) = logged(|logs| {
            let line = TerminalOpenSent::new(
                LogId::parse("op-1"),
                "@1",
                42,
                Duration::from_millis(3),
                Duration::from_millis(4),
                true,
            );
            logs.operation(Side::Server, Duration::ZERO, &line);
        });
        let line = &operations[0];
        assert_eq!(line["side"], "server");
        assert_eq!(line["opId"], "op-1");
        assert_eq!(line["outcome"], "sent");
        assert_eq!(line["replayBytes"], 42);
        assert_eq!(
            (&line["snapshotMs"], &line["sendMs"], &line["totalMs"]),
            (&json!(3), &json!(4), &json!(7))
        );
    }
}
