//! The conversation a Claude Session shows, read from its transcript newest line first.
//!
//! The transcript also holds lines outside the conversation: branches left behind when a prompt was
//! interrupted and sent again, subagent lines, and retries. The conversation is the chain
//! of `parentUuid` from the newest line, which a compaction breaks and bridges with
//! `logicalParentUuid` or the uuids it preserved.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::Value;

use crate::jsonl::{parse_iso8601_ms, strip_command_tags};
use crate::protocol::{ConversationItem, ConversationItemKind};

const TEXT_MAX_CHARS: usize = 4000;
const TOOL_RESULT_MAX_CHARS: usize = 600;
const TOOL_RESULT_MAX_LINES: usize = 8;
const TOOL_INPUT_MAX_CHARS: usize = 120;
const CLIPPED: &str = "…";
pub(crate) const READ_CHUNK_BYTES: usize = 256 * 1024;

/// The input fields that say what a tool call was about, most telling first.
const TOOL_INPUT_SUMMARY_KEYS: &[&str] = &[
    "command",
    "file_path",
    "notebook_path",
    "path",
    "pattern",
    "url",
    "query",
    "skill",
    "description",
    "prompt",
];

#[derive(Deserialize)]
struct Message<'a> {
    #[serde(borrow, default)]
    id: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    content: Option<&'a RawValue>,
}

#[derive(Deserialize, Default)]
struct PreservedMessages<'a> {
    #[serde(borrow, default, rename = "allUuids")]
    all_uuids: Vec<Cow<'a, str>>,
}

#[derive(Deserialize, Default)]
struct CompactMetadata<'a> {
    #[serde(borrow, default, rename = "preservedMessages")]
    preserved_messages: Option<PreservedMessages<'a>>,
}

#[derive(Deserialize)]
struct Origin<'a> {
    #[serde(borrow, default)]
    kind: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line<'a> {
    #[serde(borrow, default, rename = "type")]
    line_type: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    subtype: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    uuid: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    parent_uuid: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    logical_parent_uuid: Option<Cow<'a, str>>,
    #[serde(default)]
    is_sidechain: bool,
    #[serde(default)]
    is_meta: bool,
    #[serde(default)]
    is_compact_summary: bool,
    #[serde(borrow, default)]
    prompt_source: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    origin: Option<Origin<'a>>,
    #[serde(borrow, default)]
    timestamp: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    message: Option<Message<'a>>,
    #[serde(borrow, default)]
    compact_metadata: Option<CompactMetadata<'a>>,
}

#[derive(Deserialize)]
struct Block<'a> {
    #[serde(borrow, rename = "type")]
    block_type: Cow<'a, str>,
    #[serde(borrow, default)]
    text: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    name: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    input: Option<&'a RawValue>,
    #[serde(borrow, default)]
    content: Option<&'a RawValue>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Prompt,
    Reply,
    ToolResult,
    Other,
}

fn is_compact_boundary(line: &Line) -> bool {
    line.line_type.as_deref() == Some("system") && line.subtype.as_deref() == Some("compact_boundary")
}

/// Whether Claude Code wrote a user line on its own rather than passing on what the user sent.
fn is_written_by_claude_code(line: &Line) -> bool {
    let not_human = line.origin.as_ref().and_then(|o| o.kind.as_deref()).is_some_and(|kind| kind != "human");
    line.is_meta || line.is_compact_summary || not_human || line.prompt_source.as_deref() == Some("system")
}

/// `text` without the tag pairs Claude Code puts around what was pasted, which the terminal does not draw.
fn without_paste_tags(text: &str) -> Cow<'_, str> {
    static OPENING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"<pasted_content id="([^"]*)">\n?"#).unwrap());
    let mut out = Cow::Borrowed(text);
    for opening in OPENING.captures_iter(text) {
        let closing = format!("</pasted_content id=\"{}\">", &opening[1]);
        if text[opening.get(0).map_or(0, |m| m.end())..].contains(&closing) {
            out = Cow::Owned(out.replacen(&opening[0], "", 1).replacen(&closing, "", 1));
        }
    }
    out
}

/// A prompt as the user typed it: a slash command with what followed it, without the tags around them.
fn typed_prompt(text: &str) -> String {
    let text = without_paste_tags(text);
    let text = text.as_ref();
    static COMMAND: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<command-name>([^<]*)</command-name>").unwrap());
    static ARGS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<command-args>(.*?)</command-args>").unwrap());
    let start = text.trim_start();
    let is_command = start.starts_with("<command-message>") || start.starts_with("<command-name>");
    let Some(command) = COMMAND.captures(text).filter(|_| is_command) else {
        return strip_command_tags(text).trim().to_string();
    };
    let args = ARGS.captures(text).map_or("", |c| c.get(1).map_or("", |m| m.as_str().trim()));
    [command[1].trim(), args].iter().filter(|part| !part.is_empty()).copied().collect::<Vec<_>>().join(" ")
}

fn clip_chars(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => format!("{}{CLIPPED}", &text[..end]),
        None => text.to_string(),
    }
}

fn clip_lines(text: &str, max_lines: usize, max_chars: usize) -> String {
    let mut lines = text.lines();
    let head: Vec<&str> = lines.by_ref().take(max_lines).collect();
    let head = head.join("\n");
    let clipped = clip_chars(&head, max_chars);
    if clipped.len() == head.len() && lines.next().is_some() {
        format!("{head}\n{CLIPPED}")
    } else {
        clipped
    }
}

fn blocks_of(raw: &RawValue) -> Vec<Block<'_>> {
    serde_json::from_str(raw.get()).unwrap_or_default()
}

/// The text and the number of images in a tool result's or prompt's content, a string or blocks.
fn text_and_images(raw: &RawValue) -> (String, u32) {
    if raw.get().starts_with('"') {
        return (serde_json::from_str::<String>(raw.get()).unwrap_or_default(), 0);
    }
    let mut texts = Vec::new();
    let mut images = 0;
    for block in blocks_of(raw) {
        match block.block_type.as_ref() {
            "text" => texts.push(block.text.unwrap_or_default()),
            "image" => images += 1,
            _ => {}
        }
    }
    (texts.join("\n\n"), images)
}

fn tool_input_summary(input: Option<&RawValue>) -> String {
    let Some(Value::Object(fields)) = input.and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok()) else {
        return String::new();
    };
    let text = TOOL_INPUT_SUMMARY_KEYS
        .iter()
        .find_map(|key| fields.get(*key).and_then(Value::as_str))
        .or_else(|| fields.values().find_map(Value::as_str))
        .unwrap_or_default();
    clip_chars(&text.split_whitespace().collect::<Vec<_>>().join(" "), TOOL_INPUT_MAX_CHARS)
}

fn item(kind: ConversationItemKind, text: String, at: Option<u64>) -> ConversationItem {
    ConversationItem { kind, text, tool: None, images: 0, at }
}

/// What a line shows in the conversation, and the part it plays there.
fn line_items(line: &Line) -> (Role, Vec<ConversationItem>) {
    let at = line.timestamp.as_deref().and_then(parse_iso8601_ms);
    if is_compact_boundary(line) {
        return (Role::Other, vec![item(ConversationItemKind::Compact, String::new(), at)]);
    }
    let Some(content) = line.message.as_ref().and_then(|m| m.content) else {
        return (Role::Other, Vec::new());
    };
    match line.line_type.as_deref() {
        Some("user") if is_written_by_claude_code(line) => (Role::Other, Vec::new()),
        Some("user") => {
            let blocks = if content.get().starts_with('[') { blocks_of(content) } else { Vec::new() };
            if blocks.iter().any(|b| b.block_type == "tool_result") {
                let results = blocks
                    .iter()
                    .filter(|b| b.block_type == "tool_result")
                    .map(|b| {
                        let (text, images) = b.content.map(text_and_images).unwrap_or_default();
                        ConversationItem {
                            images,
                            ..item(
                                ConversationItemKind::ToolResult,
                                clip_lines(&text, TOOL_RESULT_MAX_LINES, TOOL_RESULT_MAX_CHARS),
                                at,
                            )
                        }
                    })
                    .collect();
                return (Role::ToolResult, results);
            }
            let (text, images) = text_and_images(content);
            let text = typed_prompt(&text);
            if text.is_empty() && images == 0 {
                return (Role::Other, Vec::new());
            }
            let prompt = ConversationItem {
                images,
                ..item(ConversationItemKind::Prompt, clip_chars(&text, TEXT_MAX_CHARS), at)
            };
            (Role::Prompt, vec![prompt])
        }
        Some("assistant") => {
            let items = blocks_of(content)
                .into_iter()
                .filter_map(|block| match block.block_type.as_ref() {
                    "text" => {
                        let text = block.text.unwrap_or_default();
                        (!text.trim().is_empty()).then(|| {
                            item(ConversationItemKind::AssistantText, clip_chars(text.trim(), TEXT_MAX_CHARS), at)
                        })
                    }
                    "tool_use" => Some(ConversationItem {
                        tool: block.name.map(Cow::into_owned),
                        ..item(ConversationItemKind::ToolUse, tool_input_summary(block.input), at)
                    }),
                    _ => None,
                })
                .collect();
            (Role::Reply, items)
        }
        _ => (Role::Other, Vec::new()),
    }
}

/// Items of a line not on the chain itself, kept until it is known whether they belong to it.
struct Held {
    offset: u64,
    uuid: String,
    items: Vec<ConversationItem>,
}

/// A line read before the chain reached it, kept in case a line older than it names it as parent.
struct Passed {
    message_id: Option<String>,
    next: Next,
    held: Held,
}

/// What continues the chain below a line.
enum Next {
    Parent(String),
    /// A compaction: its logical parent if that line was written, else the newest preserved line.
    Compaction { logical: Option<String>, preserved: Vec<String> },
    End,
}

impl Next {
    fn of(line: &Line) -> Self {
        if let Some(parent) = line.parent_uuid.as_deref() {
            return Next::Parent(parent.to_string());
        }
        if !is_compact_boundary(line) {
            return Next::End;
        }
        let preserved = line.compact_metadata.as_ref().and_then(|m| m.preserved_messages.as_ref());
        Next::Compaction {
            logical: line.logical_parent_uuid.as_deref().map(str::to_string),
            preserved: preserved.map(|p| p.all_uuids.iter().map(|u| u.to_string()).collect()).unwrap_or_default(),
        }
    }
}

/// Follows the conversation through transcript lines fed newest first.
#[derive(Default)]
pub(crate) struct ConversationWalk {
    started: bool,
    /// The uuids that continue the chain; the first of them met wins.
    wanted: HashSet<String>,
    /// Where a compaction waiting for its logical parent is, and the lines it preserved.
    preserved_if_no_logical: Option<(u64, Vec<String>)>,
    chain_message_ids: HashSet<String>,
    replies_by_message: HashMap<String, Vec<Held>>,
    results_by_parent: HashMap<String, Vec<Held>>,
    passed: HashMap<String, Passed>,
    found: Vec<(u64, ConversationItem)>,
}

impl ConversationWalk {
    /// `offset` is where the line starts in the file; lines must come in decreasing offsets.
    pub(crate) fn feed(&mut self, offset: u64, bytes: &[u8]) {
        let Ok(line) = serde_json::from_slice::<Line>(bytes) else {
            return;
        };
        let Some(uuid) = line.uuid.as_deref() else {
            return;
        };
        if line.is_sidechain {
            return;
        }
        if !self.started {
            self.started = true;
            self.wanted.insert(uuid.to_string());
        }
        let (role, items) = line_items(&line);
        let message_id = line.message.as_ref().and_then(|m| m.id.as_deref()).map(str::to_string);
        let held = |items| Held { offset, uuid: uuid.to_string(), items };
        if self.wanted.contains(uuid) {
            self.join_chain(Passed { message_id, next: Next::of(&line), held: held(items) }, false);
            return;
        }
        let unclaimed = match (role, message_id.as_deref(), line.parent_uuid.as_deref()) {
            _ if items.is_empty() => items,
            (Role::Reply, Some(id), _) if self.chain_message_ids.contains(id) => {
                self.keep_with_results(held(items));
                Vec::new()
            }
            (Role::Reply, Some(id), _) => {
                self.replies_by_message.entry(id.to_string()).or_default().push(held(items));
                Vec::new()
            }
            (Role::ToolResult, _, Some(parent)) => {
                self.results_by_parent.entry(parent.to_string()).or_default().push(held(items));
                Vec::new()
            }
            _ => items,
        };
        let passed = Passed { message_id, next: Next::of(&line), held: held(unclaimed) };
        self.passed.insert(uuid.to_string(), passed);
    }

    /// Adds a line to the chain, then any lines read earlier that continue it. With `all_read`, every
    /// line of the transcript has been fed, so a compaction's logical parent is known to be missing.
    fn join_chain(&mut self, mut line: Passed, all_read: bool) {
        loop {
            self.wanted.clear();
            self.preserved_if_no_logical = None;
            if let Some(id) = line.message_id {
                for reply in self.replies_by_message.remove(&id).unwrap_or_default() {
                    self.keep_with_results(reply);
                }
                self.chain_message_ids.insert(id);
            }
            let offset = line.held.offset;
            self.keep_with_results(line.held);
            let below = match line.next {
                Next::Parent(parent) => self.passed.remove(&parent).or_else(|| {
                    self.wanted.insert(parent);
                    None
                }),
                Next::Compaction { logical, preserved } if all_read => {
                    let logical = logical.filter(|uuid| self.passed_before(uuid, offset));
                    let below = logical.or_else(|| self.newest_passed_before(&preserved, offset));
                    below.and_then(|uuid| self.passed.remove(&uuid))
                }
                Next::Compaction { logical: Some(logical), preserved } if !self.passed.contains_key(&logical) => {
                    self.wanted.insert(logical);
                    self.preserved_if_no_logical = Some((offset, preserved));
                    None
                }
                Next::Compaction { preserved, .. } => {
                    self.wanted.extend(preserved);
                    None
                }
                Next::End => None,
            };
            let Some(below) = below else {
                return;
            };
            line = below;
        }
    }

    fn passed_before(&self, uuid: &str, offset: u64) -> bool {
        self.passed.get(uuid).is_some_and(|p| p.held.offset < offset)
    }

    fn newest_passed_before(&self, uuids: &[String], offset: u64) -> Option<String> {
        uuids
            .iter()
            .filter_map(|uuid| self.passed.get(uuid).map(|p| (p.held.offset, uuid)))
            .filter(|(at, _)| *at < offset)
            .max_by_key(|(at, _)| *at)
            .map(|(_, uuid)| uuid.clone())
    }

    fn keep_with_results(&mut self, held: Held) {
        let results = self.results_by_parent.remove(&held.uuid).unwrap_or_default();
        for kept in std::iter::once(held).chain(results) {
            self.found.extend(kept.items.into_iter().map(|item| (kept.offset, item)));
        }
    }

    /// The conversation, oldest first.
    pub(crate) fn finish(mut self) -> Vec<ConversationItem> {
        if let Some((offset, preserved)) = self.preserved_if_no_logical.take() {
            let below = self.newest_passed_before(&preserved, offset);
            if let Some(below) = below.and_then(|uuid| self.passed.remove(&uuid)) {
                self.join_chain(below, true);
            }
        }
        self.found.sort_by_key(|(offset, _)| *offset);
        self.found.into_iter().map(|(_, item)| item).collect()
    }
}

/// Calls `on_line` with each line's start offset and bytes, last line first, reading `chunk_bytes` at a
/// time. A line spanning chunks is put together once, when its start is reached.
pub(crate) fn read_lines_backward<R: Read + Seek>(
    reader: &mut R,
    chunk_bytes: usize,
    mut on_line: impl FnMut(u64, &[u8]),
) -> io::Result<()> {
    let mut pos = reader.seek(SeekFrom::End(0))?;
    let mut buf = vec![0u8; chunk_bytes.max(1)];
    // The later parts of the line whose start is not read yet, latest part first.
    let mut tail_parts: Vec<Vec<u8>> = Vec::new();
    let mut emit = |offset: u64, head: &[u8], tail_parts: &mut Vec<Vec<u8>>| {
        if tail_parts.is_empty() {
            if !head.is_empty() {
                on_line(offset, head);
            }
            return;
        }
        let mut line = Vec::with_capacity(head.len() + tail_parts.iter().map(Vec::len).sum::<usize>());
        line.extend_from_slice(head);
        for part in tail_parts.drain(..).rev() {
            line.extend_from_slice(&part);
        }
        on_line(offset, &line);
    };
    while pos > 0 {
        let n = (buf.len() as u64).min(pos) as usize;
        pos -= n as u64;
        reader.seek(SeekFrom::Start(pos))?;
        reader.read_exact(&mut buf[..n])?;
        let chunk = &buf[..n];
        let mut end = n;
        for newline in memchr::memrchr_iter(b'\n', chunk) {
            emit(pos + newline as u64 + 1, &chunk[newline + 1..end], &mut tail_parts);
            end = newline;
        }
        if end > 0 {
            tail_parts.push(chunk[..end].to_vec());
        }
    }
    emit(0, &[], &mut tail_parts);
    Ok(())
}

/// The conversation recorded in a transcript, oldest first.
pub(crate) fn conversation<R: Read + Seek>(reader: &mut R, chunk_bytes: usize) -> io::Result<Vec<ConversationItem>> {
    let mut walk = ConversationWalk::default();
    read_lines_backward(reader, chunk_bytes, |offset, bytes| walk.feed(offset, bytes))?;
    Ok(walk.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    use serde_json::json;

    fn transcript(lines: &[Value]) -> String {
        lines.iter().map(|l| format!("{l}\n")).collect()
    }

    fn conversation_of(text: &str) -> Vec<ConversationItem> {
        conversation(&mut Cursor::new(text.as_bytes().to_vec()), 7).unwrap()
    }

    fn texts(items: &[ConversationItem]) -> Vec<&str> {
        items.iter().map(|i| i.text.as_str()).collect()
    }

    fn prompt(uuid: &str, parent: Option<&str>, text: &str) -> Value {
        json!({"type": "user", "uuid": uuid, "parentUuid": parent, "message": {"role": "user", "content": text}})
    }

    fn reply(uuid: &str, parent: &str, message_id: &str, text: &str) -> Value {
        json!({"type": "assistant", "uuid": uuid, "parentUuid": parent,
            "message": {"id": message_id, "content": [{"type": "text", "text": text}]}})
    }

    fn tool_call(uuid: &str, parent: &str, message_id: &str, command: &str) -> Value {
        json!({"type": "assistant", "uuid": uuid, "parentUuid": parent,
            "message": {"id": message_id, "content": [{"type": "tool_use", "id": format!("call-{uuid}"), "name": "Bash", "input": {"command": command}}]}})
    }

    fn tool_result(uuid: &str, parent: &str, output: &str) -> Value {
        json!({"type": "user", "uuid": uuid, "parentUuid": parent,
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "x", "content": output}]}})
    }

    fn compact_boundary(uuid: &str, logical: Option<&str>, preserved: &[&str]) -> Value {
        json!({"type": "system", "subtype": "compact_boundary", "uuid": uuid, "parentUuid": null,
            "logicalParentUuid": logical, "compactMetadata": {"preservedMessages": {"allUuids": preserved}}})
    }

    #[test]
    fn the_conversation_runs_from_the_first_prompt_to_the_newest_line_oldest_first() {
        let text = transcript(&[
            prompt("p1", None, "first"),
            reply("a1", "p1", "m1", "answer"),
            json!({"type": "last-prompt", "leafUuid": "a1"}),
            prompt("p2", Some("a1"), "second"),
            reply("a2", "p2", "m2", "later answer"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["first", "answer", "second", "later answer"]);
    }

    #[test]
    fn subagent_lines_newer_than_the_conversation_do_not_become_its_tip() {
        let text = transcript(&[
            prompt("p1", None, "first"),
            reply("a1", "p1", "m1", "answer"),
            json!({"type": "assistant", "uuid": "s1", "parentUuid": "s0", "isSidechain": true,
                "message": {"id": "ms", "content": [{"type": "text", "text": "subagent"}]}}),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["first", "answer"]);
    }

    #[test]
    fn a_branch_left_behind_by_an_interrupted_prompt_is_not_shown() {
        let text = transcript(&[
            prompt("p1", None, "first"),
            reply("a1", "p1", "m1", "answer"),
            prompt("p2", Some("a1"), "abandoned"),
            reply("a2", "p2", "m2", "abandoned answer"),
            prompt("p3", Some("a1"), "sent again"),
            reply("a3", "p3", "m3", "new answer"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["first", "answer", "sent again", "new answer"]);
    }

    #[test]
    fn parallel_tool_calls_and_their_results_are_shown_but_not_what_hangs_below_them() {
        let text = transcript(&[
            prompt("p1", None, "run both"),
            tool_call("c1", "p1", "m1", "ls"),
            tool_call("c2", "c1", "m1", "pwd"),
            tool_result("r1", "c1", "ls output"),
            reply("x1", "r1", "mx", "left behind"),
            tool_result("r2", "c2", "pwd output"),
            reply("a1", "r2", "m2", "done"),
        ]);
        let items = conversation_of(&text);
        assert_eq!(texts(&items), vec!["run both", "ls", "pwd", "ls output", "pwd output", "done"]);
        assert_eq!(items[1].kind, ConversationItemKind::ToolUse);
        assert_eq!(items[1].tool.as_deref(), Some("Bash"));
        assert_eq!(items[3].kind, ConversationItemKind::ToolResult);
    }

    #[test]
    fn a_parent_written_after_its_child_does_not_cut_the_conversation_short() {
        let text = transcript(&[
            prompt("p1", None, "first"),
            reply("a1", "p1", "m1", "answer"),
            prompt("p2", Some("f1"), "second"),
            json!({"type": "system", "subtype": "scheduled_task_fire", "uuid": "f1", "parentUuid": "a1"}),
            reply("a2", "p2", "m2", "later answer"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["first", "answer", "second", "later answer"]);
    }

    #[test]
    fn parents_pointing_at_each_other_end_the_walk() {
        let text = transcript(&[
            prompt("p1", None, "unreachable"),
            json!({"type": "system", "subtype": "scheduled_task_fire", "uuid": "f1", "parentUuid": "p2"}),
            prompt("p2", Some("f2"), "second"),
            json!({"type": "system", "subtype": "scheduled_task_fire", "uuid": "f2", "parentUuid": "f1"}),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["second"]);
    }

    #[test]
    fn a_compaction_continues_through_its_logical_parent() {
        let text = transcript(&[
            prompt("p1", None, "before"),
            reply("a1", "p1", "m1", "old answer"),
            compact_boundary("b1", Some("a1"), &[]),
            prompt("p2", Some("b1"), "after"),
        ]);
        let items = conversation_of(&text);
        assert_eq!(texts(&items), vec!["before", "old answer", "", "after"]);
        assert_eq!(items[2].kind, ConversationItemKind::Compact);
    }

    #[test]
    fn a_compaction_continues_through_its_logical_parent_even_when_preserved_lines_come_after_it() {
        let text = transcript(&[
            prompt("p1", None, "before"),
            reply("a1", "p1", "m1", "old answer"),
            prompt("p8", Some("a1"), "left behind"),
            reply("a8", "p8", "m8", "left behind answer"),
            compact_boundary("b1", Some("a1"), &["p8", "a8"]),
            prompt("p2", Some("b1"), "after"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["before", "old answer", "", "after"]);
    }

    #[test]
    fn a_compaction_whose_logical_parent_was_never_written_continues_through_the_latest_preserved_line() {
        let text = transcript(&[
            prompt("p1", None, "before"),
            reply("a1", "p1", "m1", "kept"),
            prompt("p9", Some("a1"), "never shown"),
            compact_boundary("b1", Some("missing"), &["p1", "a1"]),
            prompt("p2", Some("b1"), "after"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["before", "kept", "", "after"]);
    }

    #[test]
    fn a_compaction_pointing_forward_neither_loops_nor_stops_the_walk() {
        let text = transcript(&[
            prompt("p1", None, "before"),
            reply("a1", "p1", "m1", "kept"),
            compact_boundary("b1", Some("p2"), &["a1"]),
            prompt("p2", Some("b1"), "after"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["before", "kept", "", "after"]);
    }

    #[test]
    fn images_become_a_count_and_long_text_and_tool_output_are_cut() {
        let long_text = "x".repeat(TEXT_MAX_CHARS + 10);
        let output: String = (1..=20).map(|n| format!("line {n}\n")).collect();
        let text = transcript(&[
            json!({"type": "user", "uuid": "p1", "parentUuid": null, "message": {"role": "user", "content": [
                {"type": "text", "text": "look"},
                {"type": "image", "source": {"type": "base64", "data": "AAAA"}},
            ]}}),
            reply("a1", "p1", "m1", &long_text),
            tool_call("c1", "a1", "m2", "cat"),
            json!({"type": "user", "uuid": "r1", "parentUuid": "c1", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "x", "content": [
                    {"type": "text", "text": output},
                    {"type": "image", "source": {"type": "base64", "data": "AAAA"}},
                ]},
            ]}}),
        ]);
        let items = conversation_of(&text);
        assert_eq!((items[0].text.as_str(), items[0].images), ("look", 1));
        assert_eq!(items[1].text.chars().count(), TEXT_MAX_CHARS + 1);
        assert!(items[1].text.ends_with(CLIPPED));
        assert_eq!(items[3].images, 1);
        assert_eq!(items[3].text.lines().count(), TOOL_RESULT_MAX_LINES + 1);
        assert!(items[3].text.ends_with(CLIPPED));
    }

    #[test]
    fn records_claude_code_writes_on_its_own_are_not_prompts() {
        let text = transcript(&[
            prompt("p1", None, "hello"),
            json!({"type": "user", "uuid": "m1", "parentUuid": "p1", "isMeta": true, "message": {"role": "user", "content": "caveat"}}),
            json!({"type": "user", "uuid": "s1", "parentUuid": "m1", "isCompactSummary": true, "message": {"role": "user", "content": "summary"}}),
            prompt("c1", Some("s1"), "<command-name>/model</command-name><command-message>model</command-message>"),
            prompt("o1", Some("c1"), "<local-command-stdout>Set model</local-command-stdout>"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["hello", "/model"]);
    }

    #[test]
    fn a_slash_command_prompt_keeps_what_was_typed_after_it() {
        let text = transcript(&[
            prompt("c1", None, "<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>5m check CI</command-args>"),
            prompt("c2", Some("c1"), "<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>"),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["/loop 5m check CI", "/clear"]);
    }

    #[test]
    fn a_pasted_prompt_is_shown_without_the_tags_around_it() {
        let pasted = "\n\n<pasted_content id=\"7f72\">\nfix the login\nplease\n</pasted_content id=\"7f72\">\n";
        let mixed = "look:\n<pasted_content id=\"1\">\na\n</pasted_content id=\"1\">\nand\n<pasted_content id=\"2\">\nb\n</pasted_content id=\"2\">";
        let quoted = "what is <pasted_content id=\"9\"> for?";
        let text = transcript(&[
            prompt("p1", None, pasted),
            prompt("p2", Some("p1"), mixed),
            prompt("p3", Some("p2"), quoted),
        ]);
        assert_eq!(
            texts(&conversation_of(&text)),
            vec!["fix the login\nplease", "look:\na\n\nand\nb", quoted]
        );
    }

    #[test]
    fn a_prompt_quoting_a_command_tag_is_kept_whole() {
        let typed = "why does this line show up?\n{\"content\":\"<command-name>/loop</command-name><command-args>5m</command-args>\"}";
        let text = transcript(&[prompt("p1", None, typed)]);
        assert_eq!(texts(&conversation_of(&text)), vec![strip_command_tags(typed).trim()]);
        assert!(conversation_of(&text)[0].text.starts_with("why does this line show up?"));
    }

    #[test]
    fn notices_claude_code_sends_in_the_user_s_place_are_not_prompts() {
        let notice = "<task-notification><task-id>t1</task-id><status>completed</status></task-notification>";
        let text = transcript(&[
            prompt("p1", None, "hello"),
            json!({"type": "user", "uuid": "n1", "parentUuid": "p1", "promptSource": "system",
                "origin": {"kind": "task-notification"}, "message": {"role": "user", "content": notice}}),
            json!({"type": "user", "uuid": "n2", "parentUuid": "n1", "promptSource": "system",
                "message": {"role": "user", "content": "scheduled check"}}),
            json!({"type": "user", "uuid": "n3", "parentUuid": "n2", "origin": {"kind": "task-notification"},
                "message": {"role": "user", "content": notice}}),
            json!({"type": "user", "uuid": "p2", "parentUuid": "n3", "origin": {"kind": "human"},
                "message": {"role": "user", "content": "typed by hand"}}),
        ]);
        assert_eq!(texts(&conversation_of(&text)), vec!["hello", "typed by hand"]);
    }

    #[test]
    fn a_line_far_longer_than_a_chunk_is_read_whole() {
        let huge = "y".repeat(3 * READ_CHUNK_BYTES);
        let text = transcript(&[prompt("p1", None, &huge), reply("a1", "p1", "m1", "short")]);
        let items = conversation(&mut Cursor::new(text.into_bytes()), 4096).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items[0].text.starts_with("yyy"));
        assert_eq!(items[1].text, "short");
    }

    #[test]
    fn lines_come_newest_first_with_where_they_start() {
        let mut lines = Vec::new();
        read_lines_backward(&mut Cursor::new(b"ab\ncdefg\n\nh".to_vec()), 3, |offset, bytes| {
            lines.push((offset, String::from_utf8(bytes.to_vec()).unwrap()));
        })
        .unwrap();
        assert_eq!(lines, vec![(10, "h".to_string()), (3, "cdefg".to_string()), (0, "ab".to_string())]);
    }

    #[test]
    fn a_tool_call_is_summarised_on_one_line() {
        let call = json!({"type": "assistant", "uuid": "c1", "parentUuid": null, "message": {"id": "m", "content": [
            {"type": "tool_use", "id": "t", "name": "Read", "input": {"file_path": "/a/b.rs", "limit": 3}},
            {"type": "tool_use", "id": "u", "name": "Other", "input": {"n": 1, "note": "first\n  string"}},
        ]}});
        let items = conversation_of(&transcript(&[call]));
        assert_eq!(texts(&items), vec!["/a/b.rs", "first string"]);
    }
}
