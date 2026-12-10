//! Where a terminal's saved output meets what `claude --resume` redraws after a restart.
//!
//! The resumed process reprints the tail of the conversation below its banner, and that tail is already
//! at the end of the saved output. The saved output is cut at the line where the first redrawn message
//! last appears in it, so the two join without repeating. The rules mirror the History View's
//! (`conversation-seam.ts` in the client), applied to raw output rather than rendered rows.

/// The longest prefix of a message compared; enough to tell messages apart without depending on where
/// a long line wrapped.
const NEEDLE_CHARS: usize = 40;
/// Shorter starts (`OK.`) could match an older message, which would leave a gap.
const MIN_NEEDLE_CHARS: usize = 8;
/// The first needle locates the cut; the second confirms the match is followed by the same message.
pub const NEEDLES_WANTED: usize = 2;

const REPLY_BULLETS: [char; 2] = ['⏺', '●'];
const PROMPT_MARKERS: [char; 2] = ['>', '❯'];
const MARKDOWN_MARKS: [char; 5] = ['*', '`', '#', '_', '~'];

/// A line of output with its escape sequences removed, and the byte where it starts.
struct Line {
    text: String,
    start: usize,
    /// Ended by a newline, so nothing more will be added to it.
    complete: bool,
}

/// Splits raw terminal output into text lines, dropping escape sequences and carriage returns.
fn lines(bytes: &[u8]) -> Vec<Line> {
    let mut out = Vec::new();
    let mut text = String::new();
    let mut start = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            0x1b => i = skip_escape(bytes, i),
            b'\n' => {
                out.push(Line {
                    text: std::mem::take(&mut text),
                    start,
                    complete: true,
                });
                i += 1;
                start = i;
            }
            b if b < 0x20 || b == 0x7f => i += 1,
            _ => {
                let len = utf8_len(bytes[i]);
                match std::str::from_utf8(bytes.get(i..i + len).unwrap_or_default()) {
                    Ok(s) => {
                        text.push_str(s);
                        i += len;
                    }
                    Err(_) => i += 1,
                }
            }
        }
    }
    out.push(Line {
        text,
        start,
        complete: false,
    });
    out
}

fn utf8_len(first: u8) -> usize {
    match first {
        0xf0..=0xf7 => 4,
        0xe0..=0xef => 3,
        0xc0..=0xdf => 2,
        _ => 1,
    }
}

/// The index just past the escape sequence starting at `at` (CSI, OSC/DCS-style strings, or a single
/// character), or the end of `bytes` when it is cut off.
fn skip_escape(bytes: &[u8], at: usize) -> usize {
    let Some(&kind) = bytes.get(at + 1) else {
        return bytes.len();
    };
    match kind {
        b'[' => bytes[at + 2..]
            .iter()
            .position(|b| (0x40..=0x7e).contains(b))
            .map_or(bytes.len(), |p| at + 2 + p + 1),
        b']' | b'P' | b'X' | b'^' | b'_' => {
            let mut j = at + 2;
            while j < bytes.len() {
                if bytes[j] == 0x07 {
                    return j + 1;
                }
                if bytes[j] == 0x1b && bytes.get(j + 1) == Some(&b'\\') {
                    return j + 2;
                }
                j += 1;
            }
            bytes.len()
        }
        b'(' | b')' | b'*' | b'+' | b'#' => (at + 3).min(bytes.len()),
        _ => at + 2,
    }
}

fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && !MARKDOWN_MARKS.contains(c))
        .collect()
}

/// The text after a message marker, or None when the line does not start a prompt or a reply. A tool
/// call (`Read(…)`) or a folded run of them is not a message.
fn message_start(line: &str) -> Option<&str> {
    let marker = line.chars().next()?;
    if !REPLY_BULLETS.contains(&marker) && !PROMPT_MARKERS.contains(&marker) {
        return None;
    }
    let rest = line[marker.len_utf8()..].strip_prefix(' ')?;
    if REPLY_BULLETS.contains(&marker) && (is_tool_header(rest) || is_folded_tools(rest)) {
        return None;
    }
    Some(rest)
}

fn is_tool_header(rest: &str) -> bool {
    let name_len = rest
        .find(|c: char| !(c.is_alphanumeric() || "_.:-".contains(c)))
        .unwrap_or(rest.len());
    name_len > 0 && rest[name_len..].starts_with('(')
}

fn is_folded_tools(rest: &str) -> bool {
    rest.trim_end().ends_with("(ctrl+o to expand)")
}

fn is_banner(line: &str) -> bool {
    line.find("Claude Code v")
        .is_some_and(|i| line[i + "Claude Code v".len()..].starts_with(|c: char| c.is_ascii_digit()))
}

/// A message found in output: its normalised start and the byte of its first line.
struct Message {
    needle: String,
    start: usize,
}

/// The messages in `lines`, in order. A message continues on the indented lines below its first one.
/// Only messages whose first line is complete are returned.
fn messages(lines: &[Line]) -> Vec<Message> {
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if !line.complete {
            continue;
        }
        let Some(first) = message_start(&line.text) else {
            continue;
        };
        let mut text = first.to_string();
        for next in &lines[i + 1..] {
            if !next.text.starts_with(char::is_whitespace) || next.text.trim().is_empty() {
                break;
            }
            text.push_str(&next.text);
        }
        let needle: String = normalize(&text).chars().take(NEEDLE_CHARS).collect();
        if needle.chars().count() >= MIN_NEEDLE_CHARS {
            out.push(Message {
                needle,
                start: line.start,
            });
        }
    }
    out
}

/// Whether `output` leaves the terminal in the alternate screen (a full-screen program still open).
pub fn ends_in_alternate_screen(output: &[u8]) -> bool {
    const SWITCHES: [(&[u8], bool); 6] = [
        (b"\x1b[?1049h", true),
        (b"\x1b[?1049l", false),
        (b"\x1b[?1047h", true),
        (b"\x1b[?1047l", false),
        (b"\x1b[?47h", true),
        (b"\x1b[?47l", false),
    ];
    SWITCHES
        .iter()
        .filter_map(|(seq, on)| {
            output
                .windows(seq.len())
                .rposition(|w| w == *seq)
                .map(|at| (at, *on))
        })
        .max_by_key(|(at, _)| *at)
        .is_some_and(|(_, on)| on)
}

/// Whether `output` prints anything visible, as opposed to only setting the terminal up.
pub fn has_text(output: &[u8]) -> bool {
    lines(output).iter().any(|l| !l.text.trim().is_empty())
}

/// Whether `output` has drawn Claude Code's banner, after which a redraw may still be coming.
pub fn has_banner(output: &[u8]) -> bool {
    lines(output).iter().any(|l| l.complete && is_banner(&l.text))
}

/// The starts of the first messages a resumed process drew below its banner, first drawn first. Fewer
/// than [`NEEDLES_WANTED`] while the redraw has not got that far (or never will).
pub fn redraw_needles(output: &[u8]) -> Vec<String> {
    let lines = lines(output);
    let Some(banner) = lines.iter().position(|l| l.complete && is_banner(&l.text)) else {
        return Vec::new();
    };
    messages(&lines[banner + 1..])
        .into_iter()
        .take(NEEDLES_WANTED)
        .map(|m| m.needle)
        .collect()
}

/// The byte of `saved` to keep up to: the start of the line where the first needle's message last
/// appears with the second needle's message somewhere after it. None when the needles do not match,
/// so the caller keeps everything (an overlap is better than a gap).
pub fn cut_offset(saved: &[u8], needles: &[String]) -> Option<usize> {
    let (first, rest) = needles.split_first()?;
    let messages = messages(&lines(saved));
    let followed = |i: usize| {
        rest.iter().all(|needle| {
            messages[i + 1..]
                .iter()
                .any(|m| m.needle.starts_with(needle.as_str()))
        })
    };
    (0..messages.len())
        .rev()
        .find(|&i| messages[i].needle.starts_with(first.as_str()) && followed(i))
        .map(|i| messages[i].start)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BANNER: &str = "\x1b[38;5;174m╭─── Claude Code v2.1.332 ───╮\x1b[0m\r\n";

    fn needles(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn needles_are_the_first_messages_below_the_banner() {
        let out = format!(
            "{BANNER}\r\n❯ please refactor the parser\r\n\r\n⏺ Read(src/parser.rs)\r\n⏺ \x1b[1mDone\x1b[0m — the parser now streams its input.\r\n"
        );
        assert_eq!(
            redraw_needles(out.as_bytes()),
            needles(&["pleaserefactortheparser", "Done—theparsernowstreamsitsinput."])
        );
    }

    #[test]
    fn the_banner_is_found_once_its_line_is_complete() {
        assert!(has_banner(BANNER.as_bytes()));
        assert!(!has_banner("╭─── Claude Code v2".as_bytes()));
        assert!(!has_banner(b"$ a plain shell\r\n"));
    }

    #[test]
    fn nothing_is_drawn_before_the_banner_or_from_an_unfinished_line() {
        assert!(redraw_needles("❯ a message before any banner\r\n".as_bytes()).is_empty());
        let out = format!("{BANNER}❯ a message still being drawn");
        assert!(redraw_needles(out.as_bytes()).is_empty());
    }

    #[test]
    fn a_message_continues_on_its_indented_lines() {
        let out = format!("{BANNER}⏺ The first part of a long\r\n  reply that wrapped\r\n");
        assert_eq!(
            redraw_needles(out.as_bytes()),
            needles(&["Thefirstpartofalongreplythatwrapped"])
        );
    }

    #[test]
    fn an_indented_quote_inside_a_message_does_not_start_one() {
        let out = format!("{BANNER}❯ fix\r\n  > quoted mail text here\r\n⏺ The fix is in place now\r\n");
        assert_eq!(
            redraw_needles(out.as_bytes()),
            needles(&["fix>quotedmailtexthere", "Thefixisinplacenow"])
        );
    }

    #[test]
    fn the_last_screen_switch_says_where_the_output_ended() {
        assert!(!ends_in_alternate_screen(b"plain output\r\n"));
        assert!(ends_in_alternate_screen(b"$ vim\r\n\x1b[?1049h\x1b[Hfile"));
        assert!(!ends_in_alternate_screen(b"\x1b[?1049hfile\x1b[?1049l$ "));
        assert!(ends_in_alternate_screen(b"\x1b[?1049l\x1b[?47hless"));
    }

    #[test]
    fn only_printed_text_counts_as_text() {
        assert!(!has_text(b"\x1b[?2004h\x1b[?25l\x1b]0;title\x07\r\n"));
        assert!(has_text(b"\x1b[1mLast login\x1b[0m\r\n"));
    }

    #[test]
    fn short_messages_and_folded_tools_are_not_needles() {
        let out = format!("{BANNER}⏺ OK.\r\n⏺ Read 3 files (ctrl+o to expand)\r\n⏺ A real reply here\r\n");
        assert_eq!(redraw_needles(out.as_bytes()), needles(&["Arealreplyhere"]));
    }

    #[test]
    fn the_cut_is_at_the_last_place_the_redraw_starts() {
        let saved = "❯ first question here\r\n⏺ first answer here\r\n❯ second question here\r\n⏺ second answer here\r\n";
        let cut = cut_offset(
            saved.as_bytes(),
            &needles(&["secondquestionhere", "secondanswerhere"]),
        )
        .unwrap();
        assert_eq!(
            &saved[..cut],
            "❯ first question here\r\n⏺ first answer here\r\n"
        );
    }

    #[test]
    fn a_repeated_message_is_matched_where_the_next_one_follows() {
        let saved = "❯ continue please\r\n⏺ answer one here\r\n❯ continue please\r\n";
        let cut = cut_offset(
            saved.as_bytes(),
            &needles(&["continueplease", "answeronehere"]),
        )
        .unwrap();
        assert_eq!(cut, 0);
    }

    #[test]
    fn a_message_redrawn_while_streaming_is_cut_at_its_last_drawing() {
        let saved = "❯ question here\r\n⏺ partial answ\x1b[2K\x1b[1A\r⏺ partial answer here\r\n⏺ partial answer here and more\r\n";
        let cut = cut_offset(saved.as_bytes(), &needles(&["partialanswerhere"])).unwrap();
        assert_eq!(&saved[cut..], "⏺ partial answer here and more\r\n");
    }

    #[test]
    fn no_match_or_no_needles_keeps_everything() {
        let saved = "❯ something else entirely\r\n".as_bytes();
        assert_eq!(cut_offset(saved, &needles(&["notinthesaved"])), None);
        assert_eq!(cut_offset(saved, &[]), None);
    }

    #[test]
    fn escape_sequences_split_across_text_do_not_hide_a_message() {
        let saved = "\x1b]0;title\x07⏺ \x1b[38;2;1;2;3mcolou\x1b[0mred reply text\r\n";
        assert_eq!(cut_offset(saved.as_bytes(), &needles(&["colouredreplytext"])), Some(0));
    }
}
