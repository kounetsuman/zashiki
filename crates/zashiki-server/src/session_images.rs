//! Images in a Claude Session's transcript, for the session images popover: the ones the user pasted
//! and the ones that came back inside tool results. Only the content string is parsed here; reading
//! the transcript is `claude_projects`' job.

use std::collections::HashMap;
use std::io::{self, BufRead};

use serde_json::Value;

use crate::jsonl::parse_iso8601_ms;
use crate::protocol::{SessionImage, SessionImageTab};

const USER_SOURCE: &str = "user";
const READ_TOOL: &str = "Read";

/// The image types the Viewer can show; any other image is left out of the list and never served.
pub const VIEWABLE_IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp"];

struct ImageBlock<'a> {
    tab: SessionImageTab,
    paste_number: Option<u32>,
    tool_use_id: Option<&'a str>,
    media_type: &'a str,
    data: &'a str,
}

struct ToolCall {
    name: String,
    file_name: Option<String>,
}

/// Every viewable image in a transcript, oldest first, without its bytes, plus where each image's
/// transcript line sits so its bytes can later be read from that line alone.
#[derive(Debug, Default)]
pub struct SessionImageIndex {
    pub images: Vec<SessionImage>,
    lines: HashMap<String, LineSpan>,
}

/// A transcript line's byte range, without its newline.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineSpan {
    pub offset: u64,
    pub len: usize,
}

impl SessionImageIndex {
    /// Where the transcript line holding the image listed under `key` sits.
    pub fn line_of(&self, key: &str) -> Option<LineSpan> {
        let (uuid, _) = key.rsplit_once(':')?;
        self.lines.get(uuid).copied()
    }
}

/// What the line `SessionImageIndex::line_of` pointed at holds for a key.
#[derive(Debug, PartialEq, Eq)]
pub enum LineImage {
    /// The media type and decoded bytes.
    Image(String, Vec<u8>),
    /// The line is the key's entry, but it has no viewable image at that position.
    Missing,
    /// The line is not the key's entry: the transcript changed since it was indexed.
    Stale,
}

/// Indexes the transcript read line by line from `reader`, so it is never held whole.
pub fn index_session_images(mut reader: impl BufRead) -> io::Result<SessionImageIndex> {
    let mut index = SessionImageIndex::default();
    let mut tool_calls: HashMap<String, ToolCall> = HashMap::new();
    let mut line = Vec::new();
    let mut offset: u64 = 0;
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        let span = LineSpan { offset, len: line.strip_suffix(b"\n").unwrap_or(&line).len() };
        offset += read as u64;
        if let Some(entry) = main_entry(&line) {
            index_entry(&entry, span, &mut tool_calls, &mut index);
        }
    }
    Ok(index)
}

/// Every viewable image in the transcript, oldest first, without its bytes.
pub fn session_images(jsonl: &str) -> Vec<SessionImage> {
    index_session_images(jsonl.as_bytes()).map(|index| index.images).unwrap_or_default()
}

fn index_entry(
    entry: &Value,
    span: LineSpan,
    tool_calls: &mut HashMap<String, ToolCall>,
    index: &mut SessionImageIndex,
) {
    match entry.get("type").and_then(Value::as_str) {
        Some("assistant") => remember_tool_calls(entry, tool_calls),
        Some("user") => {
            let Some(uuid) = entry.get("uuid").and_then(Value::as_str) else {
                return;
            };
            let timestamp = entry
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_iso8601_ms);
            let blocks = image_blocks(entry);
            if !blocks.is_empty() {
                index.lines.entry(uuid.to_string()).or_insert(span);
            }
            for (position, block) in blocks.into_iter().enumerate() {
                let call = block.tool_use_id.and_then(|id| tool_calls.get(id));
                let (source, file_name) = match (block.tab, call) {
                    (SessionImageTab::Pasted, _) => (USER_SOURCE.to_string(), None),
                    (SessionImageTab::AiReferenced, Some(call)) => {
                        (call.name.clone(), call.file_name.clone())
                    }
                    (SessionImageTab::AiReferenced, None) => (String::new(), None),
                };
                index.images.push(SessionImage {
                    key: image_key(uuid, position),
                    tab: block.tab,
                    paste_number: block.paste_number,
                    source,
                    file_name,
                    media_type: block.media_type.to_string(),
                    byte_length: decoded_len(block.data),
                    timestamp,
                });
            }
        }
        _ => {}
    }
}

/// The image listed under `key`, read from the transcript line `SessionImageIndex::line_of` gave.
pub fn image_in_line(line: &[u8], key: &str) -> LineImage {
    let Some((uuid, position)) = key.rsplit_once(':') else {
        return LineImage::Missing;
    };
    let Some(entry) = main_entry(line).filter(|entry| {
        entry.get("type").and_then(Value::as_str) == Some("user")
            && entry.get("uuid").and_then(Value::as_str) == Some(uuid)
    }) else {
        return LineImage::Stale;
    };
    let blocks = image_blocks(&entry);
    position
        .parse::<usize>()
        .ok()
        .and_then(|position| blocks.get(position))
        .and_then(|block| Some(LineImage::Image(block.media_type.to_string(), decode_base64(block.data)?)))
        .unwrap_or(LineImage::Missing)
}

fn image_key(uuid: &str, index: usize) -> String {
    format!("{uuid}:{index}")
}

fn main_entry(line: &[u8]) -> Option<Value> {
    let entry = serde_json::from_str::<Value>(&String::from_utf8_lossy(line)).ok()?;
    let flagged = |flag: &str| entry.get(flag).and_then(Value::as_bool) == Some(true);
    if flagged("isSidechain") || flagged("isCompactSummary") {
        return None;
    }
    Some(entry)
}

fn content_items(entry: &Value) -> &[Value] {
    entry
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn remember_tool_calls(entry: &Value, tool_calls: &mut HashMap<String, ToolCall>) {
    for item in content_items(entry) {
        if item.get("type").and_then(Value::as_str) != Some("tool_use") {
            continue;
        }
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            continue;
        };
        let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let input = item.get("input");
        let path_field = if name == READ_TOOL { "file_path" } else { "filename" };
        let file_name = input
            .and_then(|i| i.get(path_field))
            .and_then(Value::as_str)
            .and_then(base_name);
        tool_calls.insert(id.to_string(), ToolCall { name, file_name });
    }
}

fn base_name(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

/// The images of a user entry in the order they are keyed: pasted ones paired with `imagePasteIds` by
/// position, and those inside tool results. A meta entry contributes only its pasted images: Claude
/// Code records an image sent with a slash command there, not in the visible prompt.
fn image_blocks(entry: &Value) -> Vec<ImageBlock<'_>> {
    let is_meta = entry.get("isMeta").and_then(Value::as_bool) == Some(true);
    let paste_ids: Vec<Option<u32>> = entry
        .get("imagePasteIds")
        .and_then(Value::as_array)
        .map(|ids| {
            ids.iter()
                .map(|id| id.as_u64().and_then(|n| u32::try_from(n).ok()))
                .collect()
        })
        .unwrap_or_default();
    let mut blocks = Vec::new();
    let mut pasted = 0;
    for item in content_items(entry) {
        match item.get("type").and_then(Value::as_str) {
            Some("image") => {
                let paste_number = paste_ids.get(pasted).copied().flatten();
                pasted += 1;
                if let Some(block) = image_block(item, SessionImageTab::Pasted, paste_number, None) {
                    blocks.push(block);
                }
            }
            Some("tool_result") if !is_meta => {
                let tool_use_id = item.get("tool_use_id").and_then(Value::as_str);
                let Some(results) = item.get("content").and_then(Value::as_array) else {
                    continue;
                };
                let images = results
                    .iter()
                    .filter(|r| r.get("type").and_then(Value::as_str) == Some("image"))
                    .filter_map(|r| image_block(r, SessionImageTab::AiReferenced, None, tool_use_id));
                blocks.extend(images);
            }
            _ => {}
        }
    }
    blocks
}

fn image_block<'a>(
    item: &'a Value,
    tab: SessionImageTab,
    paste_number: Option<u32>,
    tool_use_id: Option<&'a str>,
) -> Option<ImageBlock<'a>> {
    let source = item.get("source")?;
    if source.get("type").and_then(Value::as_str) != Some("base64") {
        return None;
    }
    let media_type = source.get("media_type").and_then(Value::as_str)?;
    if !VIEWABLE_IMAGE_TYPES.contains(&media_type) {
        return None;
    }
    let data = source.get("data").and_then(Value::as_str).filter(|d| is_base64(d))?;
    Some(ImageBlock { tab, paste_number, tool_use_id, media_type, data })
}

fn base64_value(byte: u8) -> Option<u32> {
    match byte {
        b'A'..=b'Z' => Some(u32::from(byte - b'A')),
        b'a'..=b'z' => Some(u32::from(byte - b'a') + 26),
        b'0'..=b'9' => Some(u32::from(byte - b'0') + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn base64_digits(data: &str) -> impl Iterator<Item = u8> + '_ {
    data.bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .take_while(|b| *b != b'=')
}

/// Whether `data` is standard base64: alphabet digits, then at most two `=`, whitespace anywhere.
fn is_base64(data: &str) -> bool {
    let mut bytes = data.bytes().filter(|b| !b.is_ascii_whitespace());
    let mut digits = 0usize;
    let mut padding = 0usize;
    for byte in bytes.by_ref() {
        if byte == b'=' {
            padding = 1;
            break;
        }
        if base64_value(byte).is_none() {
            return false;
        }
        digits += 1;
    }
    for byte in bytes {
        if byte != b'=' {
            return false;
        }
        padding += 1;
    }
    digits % 4 != 1 && padding <= 2 && (padding == 0 || (digits + padding).is_multiple_of(4))
}

fn decoded_len(data: &str) -> u64 {
    (base64_digits(data).count() as u64) * 3 / 4
}

fn decode_base64(data: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len() * 3 / 4);
    let mut bits: u32 = 0;
    let mut bit_count = 0;
    for byte in base64_digits(data) {
        bits = (bits << 6) | base64_value(byte)?;
        bit_count += 6;
        if bit_count >= 8 {
            bit_count -= 8;
            out.push((bits >> bit_count) as u8);
            bits &= (1 << bit_count) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const PNG_SIGNATURE: &str = "iVBORw0KGgo=";
    const JPEG_HEADER: &str = "/9j/4AAQ";

    fn jsonl(lines: &[Value]) -> String {
        lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")
    }

    fn image(media_type: &str, data: &str) -> Value {
        json!({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}})
    }

    fn pasted(uuid: &str, ids: Value, content: Value) -> Value {
        json!({"type": "user", "uuid": uuid, "timestamp": "2026-12-18T05:11:15.021Z",
            "imagePasteIds": ids, "message": {"role": "user", "content": content}})
    }

    fn tool_use(id: &str, name: &str, input: Value) -> Value {
        json!({"type": "assistant", "uuid": format!("a-{id}"),
            "message": {"role": "assistant", "content": [{"type": "tool_use", "id": id, "name": name, "input": input}]}})
    }

    fn tool_result(uuid: &str, id: &str, content: Value) -> Value {
        json!({"type": "user", "uuid": uuid, "timestamp": "2026-12-18T05:12:00.000Z",
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": id, "content": content}]}})
    }

    fn session_image_bytes(transcript: &str, key: &str) -> Option<(String, Vec<u8>)> {
        let index = index_session_images(transcript.as_bytes()).unwrap();
        let span = index.line_of(key)?;
        let start = usize::try_from(span.offset).unwrap();
        match image_in_line(&transcript.as_bytes()[start..start + span.len], key) {
            LineImage::Image(media_type, bytes) => Some((media_type, bytes)),
            LineImage::Missing | LineImage::Stale => None,
        }
    }

    type Summary<'a> = (&'a str, SessionImageTab, Option<u32>, &'a str, Option<&'a str>);

    fn summary(images: &[SessionImage]) -> Vec<Summary<'_>> {
        images
            .iter()
            .map(|i| (i.key.as_str(), i.tab, i.paste_number, i.source.as_str(), i.file_name.as_deref()))
            .collect()
    }

    #[test]
    fn a_pasted_image_carries_its_paste_number_size_and_time() {
        let images = session_images(&jsonl(&[pasted(
            "u1",
            json!([1]),
            json!([{"type": "text", "text": "[Image #1] look"}, image("image/png", PNG_SIGNATURE)]),
        )]));
        assert_eq!(
            images,
            vec![SessionImage {
                key: "u1:0".into(),
                tab: SessionImageTab::Pasted,
                paste_number: Some(1),
                source: "user".into(),
                file_name: None,
                media_type: "image/png".into(),
                byte_length: 8,
                timestamp: Some(1_797_570_675_021),
            }]
        );
    }

    #[test]
    fn several_images_in_one_message_pair_with_the_paste_ids_in_order() {
        let images = session_images(&jsonl(&[pasted(
            "u1",
            json!([2, 3]),
            json!([image("image/png", PNG_SIGNATURE), {"type": "text", "text": "and"}, image("image/jpeg", JPEG_HEADER)]),
        )]));
        assert_eq!(
            summary(&images),
            vec![
                ("u1:0", SessionImageTab::Pasted, Some(2), "user", None),
                ("u1:1", SessionImageTab::Pasted, Some(3), "user", None),
            ]
        );
    }

    #[test]
    fn an_image_without_a_paste_id_is_listed_without_a_number() {
        let images = session_images(&jsonl(&[
            pasted("u1", json!([4]), json!([image("image/png", PNG_SIGNATURE), image("image/png", PNG_SIGNATURE)])),
            json!({"type": "user", "uuid": "u2", "message": {"content": [image("image/png", PNG_SIGNATURE)]}}),
        ]));
        let numbers: Vec<Option<u32>> = images.iter().map(|i| i.paste_number).collect();
        assert_eq!(numbers, vec![Some(4), None, None]);
        assert_eq!(images[2].timestamp, None);
    }

    #[test]
    fn tool_result_images_are_named_after_the_file_or_the_tool() {
        let images = session_images(&jsonl(&[
            tool_use("t1", "Read", json!({"file_path": "/tmp/shots/before.png"})),
            tool_result("u1", "t1", json!([image("image/png", PNG_SIGNATURE)])),
            tool_use("t2", "mcp__playwright__browser_take_screenshot", json!({"filename": "out/page.png"})),
            tool_result("u2", "t2", json!([{"type": "text", "text": "saved"}, image("image/jpeg", JPEG_HEADER)])),
            tool_use("t3", "mcp__playwright__browser_take_screenshot", json!({})),
            tool_result("u3", "t3", json!([image("image/png", PNG_SIGNATURE)])),
        ]));
        assert_eq!(
            summary(&images),
            vec![
                ("u1:0", SessionImageTab::AiReferenced, None, "Read", Some("before.png")),
                ("u2:0", SessionImageTab::AiReferenced, None, "mcp__playwright__browser_take_screenshot", Some("page.png")),
                ("u3:0", SessionImageTab::AiReferenced, None, "mcp__playwright__browser_take_screenshot", None),
            ]
        );
    }

    #[test]
    fn text_tool_results_and_unviewable_types_are_left_out() {
        let images = session_images(&jsonl(&[
            tool_use("t1", "Read", json!({"file_path": "a.txt"})),
            tool_result("u1", "t1", json!("plain text")),
            pasted("u2", json!([1]), json!([image("image/svg+xml", "PHN2Zz4="), image("image/png", PNG_SIGNATURE)])),
        ]));
        assert_eq!(summary(&images), vec![("u2:0", SessionImageTab::Pasted, None, "user", None)]);
    }

    #[test]
    fn subagent_and_summary_entries_are_skipped() {
        let mut sidechain = pasted("u1", json!([1]), json!([image("image/png", PNG_SIGNATURE)]));
        sidechain["isSidechain"] = json!(true);
        let mut compact = pasted("u3", json!([1]), json!([image("image/png", PNG_SIGNATURE)]));
        compact["isCompactSummary"] = json!(true);
        assert!(session_images(&jsonl(&[sidechain, compact])).is_empty());
    }

    fn skill_invocation(uuid: &str, content: Value) -> Value {
        json!({"type": "user", "isMeta": true, "uuid": uuid, "timestamp": "2026-12-18T05:11:15.021Z",
            "message": {"role": "user", "content": content}})
    }

    #[test]
    fn an_image_pasted_with_a_slash_command_is_listed_from_its_meta_entry() {
        let transcript = jsonl(&[
            json!({"type": "user", "uuid": "u1", "message": {"role": "user", "content": "/review look at this"}}),
            skill_invocation(
                "u2",
                json!([
                    image("image/png", PNG_SIGNATURE),
                    {"type": "text", "text": "Base directory for this skill: somewhere"},
                ]),
            ),
        ]);
        let images = session_images(&transcript);
        assert_eq!(summary(&images), vec![("u2:0", SessionImageTab::Pasted, None, "user", None)]);
        assert_eq!(images[0].timestamp, Some(1_797_570_675_021));
        assert_eq!(
            session_image_bytes(&transcript, "u2:0"),
            Some(("image/png".into(), b"\x89PNG\r\n\x1a\n".to_vec()))
        );
    }

    #[test]
    fn a_meta_entry_keeps_its_paste_number_when_it_has_one() {
        let mut meta = skill_invocation("u1", json!([image("image/png", PNG_SIGNATURE)]));
        meta["imagePasteIds"] = json!([5]);
        assert_eq!(
            summary(&session_images(&jsonl(&[meta]))),
            vec![("u1:0", SessionImageTab::Pasted, Some(5), "user", None)]
        );
    }

    #[test]
    fn a_broken_line_or_block_does_not_hide_the_rest() {
        let content = format!(
            "{{not json\n{}\n{}",
            pasted("u1", json!([1]), json!([{"type": "image"}, {"type": "image", "source": {"type": "url"}}])),
            pasted("u2", json!([2]), json!([image("image/png", PNG_SIGNATURE)])),
        );
        assert_eq!(
            summary(&session_images(&content)),
            vec![("u2:0", SessionImageTab::Pasted, Some(2), "user", None)]
        );
    }

    #[test]
    fn the_bytes_of_a_listed_image_are_decoded() {
        let transcript = jsonl(&[
            pasted("u1", json!([1]), json!([image("image/png", PNG_SIGNATURE), image("image/jpeg", JPEG_HEADER)])),
        ]);
        assert_eq!(
            session_image_bytes(&transcript, "u1:0"),
            Some(("image/png".into(), b"\x89PNG\r\n\x1a\n".to_vec()))
        );
        assert_eq!(
            session_image_bytes(&transcript, "u1:1"),
            Some(("image/jpeg".into(), vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))
        );
        assert_eq!(session_image_bytes(&transcript, "u1:2"), None);
        assert_eq!(session_image_bytes(&transcript, "u9:0"), None);
        assert_eq!(session_image_bytes(&transcript, "garbage"), None);
    }

    #[test]
    fn the_bytes_of_an_unviewable_or_subagent_image_are_not_served() {
        let mut sidechain = pasted("u2", json!([1]), json!([image("image/png", PNG_SIGNATURE)]));
        sidechain["isSidechain"] = json!(true);
        let transcript = jsonl(&[
            pasted("u1", json!([1]), json!([image("image/svg+xml", "PHN2Zz4=")])),
            sidechain,
        ]);
        assert_eq!(session_image_bytes(&transcript, "u1:0"), None);
        assert_eq!(session_image_bytes(&transcript, "u2:0"), None);
    }

    #[test]
    fn an_image_whose_data_is_not_base64_is_left_out() {
        let images = session_images(&jsonl(&[pasted(
            "u1",
            json!([1, 2, 3, 4]),
            json!([
                image("image/png", "iVBO*w0KGgo="),
                image("image/png", "iVBORw0KGgo=x"),
                image("image/png", "iVBORw0KG"),
                image("image/png", PNG_SIGNATURE),
            ]),
        )]));
        assert_eq!(summary(&images), vec![("u1:0", SessionImageTab::Pasted, Some(4), "user", None)]);
        assert_eq!(images[0].byte_length, 8);
    }

    #[test]
    fn the_index_points_each_image_key_at_its_own_line() {
        let first = pasted("u1", json!([1]), json!([image("image/png", PNG_SIGNATURE)])).to_string();
        let text = json!({"type": "assistant", "uuid": "a1", "message": {"content": "no images"}}).to_string();
        let second = pasted("u2", json!([2]), json!([image("image/jpeg", JPEG_HEADER)])).to_string();
        let transcript = format!("{first}\n{text}\r\n{second}");
        let index = index_session_images(transcript.as_bytes()).unwrap();
        let second_offset = (first.len() + 1 + text.len() + 2) as u64;
        assert_eq!(index.line_of("u1:0"), Some(LineSpan { offset: 0, len: first.len() }));
        assert_eq!(index.line_of("u2:0"), Some(LineSpan { offset: second_offset, len: second.len() }));
        assert_eq!(index.line_of("a1:0"), None);
        assert_eq!(index.line_of("u9:0"), None);
    }

    #[test]
    fn a_line_that_is_not_the_keys_entry_is_stale() {
        let line = pasted("u1", json!([1]), json!([image("image/png", PNG_SIGNATURE)])).to_string();
        assert_eq!(image_in_line(line.as_bytes(), "u2:0"), LineImage::Stale);
        assert_eq!(image_in_line(&line.as_bytes()[1..], "u1:0"), LineImage::Stale);
        assert_eq!(image_in_line(line.as_bytes(), "u1:1"), LineImage::Missing);
        assert_eq!(
            image_in_line(line.as_bytes(), "u1:0"),
            LineImage::Image("image/png".into(), b"\x89PNG\r\n\x1a\n".to_vec())
        );
    }

    #[test]
    fn base64_decodes_with_and_without_padding() {
        assert_eq!(decode_base64(""), Some(vec![]));
        assert_eq!(decode_base64("YQ=="), Some(b"a".to_vec()));
        assert_eq!(decode_base64("YWI="), Some(b"ab".to_vec()));
        assert_eq!(decode_base64("YWJj"), Some(b"abc".to_vec()));
        assert_eq!(decode_base64("YWJj\nZA"), Some(b"abcd".to_vec()));
        assert_eq!(decode_base64("Y*=="), None);
        assert_eq!(decoded_len("YWI="), 2);
        assert!(is_base64("YQ==") && is_base64("YWJj\nZA") && is_base64(""));
        assert!(!is_base64("Y*==") && !is_base64("YQ===") && !is_base64("YQ=a") && !is_base64("YWJjZ"));
    }
}
