//! Session state detection (primarily by screen capture of the conversation pane, with a jsonl
//! fallback). `cargo test` (the `session_state` table tests) is the canonical spec.
//!
//! Because of the zero-dependency policy, the detection regexes (e.g. `❯\s*[0-9]+\.`) are
//! implemented by hand-written scanning. Since the detection input is "screen text",
//! it can be fed to this same pure function from any screen source (e.g. the headless vterm
//! reconstruction).

/// The state of a conversation session (corresponds to the wire `CockpitTerminalState`).
/// `detect_state` never returns `Unknown` (if there is no hint on screen, it returns `Idle`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CockpitTerminalState {
    WaitingInput,
    Running,
    /// The state where the normal spinner has been pushed out and only the bottom bg-agent group
    /// panel remains (the main session is idle enough for the panel to win). The subagent count is
    /// an orthogonal attribute (runningSubagents) that also survives the `Running` state, so it is
    /// not tied to this variant.
    RunningBgAgent,
    Idle,
    /// The turn has ended but the on-screen task list still shows remaining work (the
    /// `N tasks (X done…)` footer with `total > done`): the session is standing by — e.g.
    /// watching another session — and must not read as completed.
    Watching,
    NoClaude,
    /// The terminal's own process has ended, so there is nothing left to type into. `detect_state`
    /// does not return it; the poller reports it from the process itself, ahead of anything the last
    /// screen still shows.
    Exited,
    /// The transient where launch was keyed/spawned but claude has not yet appeared in the process
    /// tree. `detect_state` does not return it; the poller carves it out of `NoClaude` via `apply_startup_grace`.
    Starting,
    Unknown,
}

/// The marker for the running-spinner line (Claude Code's wording).
pub const DEFAULT_RUN_MARKER: &str = "(esc to interrupt";
/// The line-start marker for a bg-agent line.
pub const DEFAULT_BG_AGENT_MARKER: &str = "◯";
/// Line-head markers for the limit-reached renders. Claude Code has three wordings: the lockout
/// banner (`✗ Claude usage limit reached · /upgrade …`), the result line
/// (`⎿ Claude usage limit reached. …`), and the auto-retry banner
/// (`✻ Session limit reached · Retrying in …`).
pub const DEFAULT_LIMIT_MARKERS: &[&str] =
    &["claude usage limit reached", "session limit reached"];

/// Distinctive header phrases of Claude Code's built-in menu/overlay screens (`/login`, `/status`,
/// `/usage`, `/model`, `/mcp`, and the wider settings family). A session showing one of these is
/// sitting in a menu rather than mid-task, so the session list swaps its state glyph for a settings
/// icon. Best-effort defaults matched case-insensitively; extend or replace via `ZK_MENU_MARKERS`
/// when Claude Code's wording changes (the same escape-hatch idea as the run/limit markers).
pub const DEFAULT_MENU_MARKERS: &[&str] = &[
    "Select login method",
    "Claude Code Status",
    "Current week (all models)",
    "Select Model",
    "Manage MCP servers",
];

/// The last 8 non-empty lines = the absorption width for the real layout where 3 input-box lines + a status line sit below the spinner.
const BOTTOM_WINDOW_LINES: usize = 8;

/// The first 8 non-empty lines = the width that covers FleetView's fixed banner area (logo rows plus
/// the version/model lines) above the counts header.
const TOP_WINDOW_LINES: usize = 8;

/// A whitespace test that exactly matches ECMAScript's `\s` (WhiteSpace ∪ LineTerminator).
/// It differs from Rust's `char::is_whitespace` (Unicode White_Space) in just two points:
/// NEL (U+0085) is non-whitespace in JS, and BOM/ZWNBSP (U+FEFF) is whitespace in JS. So the
/// whitespace decision is well-defined, the non-empty line check, numbered-line scanning, and
/// trim_start all use this predicate.
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// Removes the leading whitespace prefix using the `\s` set (see `is_js_whitespace`).
fn js_trim_start(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

fn has_non_whitespace(line: &str) -> bool {
    line.chars().any(|c| !is_js_whitespace(c))
}

/// The last 8 non-empty lines (counted by non-empty because the bottom is filled with blank lines right after rendering).
fn bottom_non_empty_lines(capture: &str) -> Vec<&str> {
    let lines: Vec<&str> = capture
        .split('\n')
        .filter(|l| has_non_whitespace(l))
        .collect();
    let start = lines.len().saturating_sub(BOTTOM_WINDOW_LINES);
    lines[start..].to_vec()
}

/// The first 8 non-empty lines (the top counterpart of `bottom_non_empty_lines`).
fn top_non_empty_lines(capture: &str) -> impl Iterator<Item = &str> {
    capture
        .split('\n')
        .filter(|l| has_non_whitespace(l))
        .take(TOP_WINDOW_LINES)
}

/// If `\d+<letter>` matches, returns the position after letter (zero digits does not match; no side effects).
fn match_digits_letter(chars: &[char], start: usize, letter: char) -> Option<usize> {
    let mut i = start;
    while i < chars.len() && chars[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    (chars.get(i) == Some(&letter)).then_some(i + 1)
}

/// Frames Claude Code cycles through at the head of its status line.
const SPINNER_FRAME_HEADS: &[char] = &['·', '✢', '✳', '✶', '✻', '✽', '✱'];

/// The index (in `chars`) of the `…` that ends the status wording when the line opens like Claude
/// Code's status line: a spinner frame, a space, then the wording (`✳ Processing…`,
/// `✻ Compacting conversation…`).
fn status_ellipsis_index(chars: &[char]) -> Option<usize> {
    let frame = skip_ws(chars, 0);
    if !chars.get(frame).is_some_and(|c| SPINNER_FRAME_HEADS.contains(c))
        || !chars.get(frame + 1).is_some_and(|&c| is_js_whitespace(c))
    {
        return None;
    }
    (frame + 1..chars.len()).find(|&i| chars[i] == '…')
}

/// Detects the new UI's live-timer line structurally. Treats a new spinner that lacks the
/// `(esc to interrupt` marker as running, in two shapes:
/// - a timer with a `·`/`↓` separator after any `…` (`✻ …… (8m 10s · ↓ …)`), equivalent to
///   `/…\s*\((?:\d+h\s*)?(?:\d+m\s*)?\d+s[^)]*[·↓]/`;
/// - a timer that closes right after the elapsed time, only right after the status wording of a
///   spinner-headed line (`✳ Processing… (1m 10s)`).
///
/// Natural-language text like `… (ctrl+o…)` or `…(30s)` matches neither.
fn has_live_spinner_timer(line: &str) -> bool {
    let chars: Vec<char> = line.chars().collect();
    let status_ellipsis = status_ellipsis_index(&chars);
    (0..chars.len())
        .filter(|&i| chars[i] == '…')
        .any(|i| matches_timer_after(&chars, i + 1, Some(i) == status_ellipsis))
}

fn matches_timer_after(chars: &[char], start: usize, bare_timer_allowed: bool) -> bool {
    // \s* \(
    let mut i = skip_ws(chars, start);
    if chars.get(i) != Some(&'(') {
        return false;
    }
    i += 1;
    // (?:\d+h\s*)?  (?:\d+m\s*)?
    for unit in ['h', 'm'] {
        if let Some(j) = match_digits_letter(chars, i, unit) {
            i = skip_ws(chars, j);
        }
    }
    // \d+s
    let Some(j) = match_digits_letter(chars, i, 's') else {
        return false;
    };
    i = j;
    if bare_timer_allowed && chars.get(i) == Some(&')') {
        return true;
    }
    // [^)]*[·↓]: true if a separator appears before reaching `)`.
    while let Some(&c) = chars.get(i) {
        if c == ')' {
            return false;
        }
        if c == '·' || c == '↓' {
            return true;
        }
        i += 1;
    }
    false
}

/// Line-head glyphs of Claude Code's pinned todo rows (`□ open item`, `✔ done item`, …).
/// Best-effort defaults: an unlisted glyph merely degrades to the pre-fix behavior (the row counts
/// against the run-detection window), and the list is cheap to extend — the same escape-hatch idea
/// as the run/limit markers.
const TASK_CHECKBOX_HEADS: &[char] = &['□', '☐', '▢', '☑', '☒', '✔', '✓'];

/// Whether a line is a row of Claude Code's pinned todo list — a checkbox-headed row or the
/// `N tasks (…)` footer. Such rows sit between the running spinner and the input box; skipping them
/// lets the spinner re-enter the widened run-detection window (see `bottom_lines_for_run_detection`).
fn is_pinned_task_line(line: &str) -> bool {
    js_trim_start(line).starts_with(|c: char| TASK_CHECKBOX_HEADS.contains(&c))
        || parse_tasks_footer_line(line).is_some()
}

/// The last `BOTTOM_WINDOW_LINES` non-empty lines with the pinned todo rows removed, so a live
/// status line sitting just above a pinned todo list re-enters the window. Dropping the rows can
/// pull an older line into view, so `is_running` requires a spinner shape (not a bare marker
/// substring) on this widened window; limit / bg-agent detection keep the unfiltered
/// `bottom_non_empty_lines`.
fn bottom_lines_for_run_detection(capture: &str) -> Vec<&str> {
    let lines: Vec<&str> = capture
        .split('\n')
        .filter(|l| has_non_whitespace(l) && !is_pinned_task_line(l))
        .collect();
    let start = lines.len().saturating_sub(BOTTOM_WINDOW_LINES);
    lines[start..].to_vec()
}

/// The hint Claude Code puts in its footer, below the input box, only while a turn is running
/// (`⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← 1 agent`).
const FOOTER_INTERRUPT_HINT: &str = "esc to interrupt";

/// Whether the footer (the last non-empty line) shows the interrupt hint. Only meaningful while
/// claude is in the pane: a plain shell may print the phrase on its last line.
fn footer_offers_interrupt(capture: &str) -> bool {
    capture
        .split('\n')
        .rfind(|l| has_non_whitespace(l))
        .is_some_and(|footer| footer.contains(FOOTER_INTERRUPT_HINT))
}

/// Whether a spinner line is visible near the bottom of the pane.
///
/// Two windows are scanned. The plain bottom window (`bottom_non_empty_lines`) keeps the original
/// loose marker match (default `(esc to interrupt`). A pinned todo list can push the live status
/// line above that window, so the todo-skipping window is also scanned — but there a match must be
/// spinner-shaped (the new UI's live timer, or the marker on a line bearing the `…` gerund ellipsis)
/// so a marker merely quoted in history prose sitting above the todos is not misread as running.
pub fn is_running(capture: &str, marker: &str) -> bool {
    bottom_non_empty_lines(capture)
        .iter()
        .any(|line| line.contains(marker))
        || bottom_lines_for_run_detection(capture)
            .iter()
            .any(|line| has_live_spinner_timer(line) || (line.contains('…') && line.contains(marker)))
}

/// Leading glyphs Claude Code renders before the limit text (`✗` banner, `⎿` result lines, and
/// the `· ✢ ✳ ✶ ✻ ✽` spinner frames of the auto-retry banner), plus whitespace and box borders.
/// Deliberately excludes bullet/quote glyphs and the `⏺` response bullet so prose citing the
/// phrase does not match.
fn is_limit_line_decoration(c: char) -> bool {
    is_js_whitespace(c)
        || matches!(
            c,
            '│' | '┃' | '|' | '╎' | '┆' | '✗' | '⎿' | '·' | '✢' | '✳' | '✶' | '✻' | '✽'
        )
}

/// Detects Claude Code's limit-reached renders (`✗ Claude usage limit reached · /upgrade …`,
/// `⎿ Claude usage limit reached. …`, `✻ Session limit reached · Retrying …`) in the last 8
/// non-empty lines. A marker (case-insensitive) must head a line after leading limit decoration is
/// stripped, so the phrase quoted in command output or source code shown on screen does not trip
/// the flag. Orthogonal to the main state (a banner can appear while running). An empty marker
/// list yields false (callers resolve the default).
pub fn is_limit_reached(capture: &str, markers: &[&str]) -> bool {
    let needles = lowercase_needles(markers);
    if needles.is_empty() {
        return false;
    }
    bottom_non_empty_lines(capture)
        .iter()
        .any(|line| head_starts_with(line, &needles, is_limit_line_decoration))
}

/// Lowercased non-empty marker needles for case-insensitive matching (empty result = match nothing).
fn lowercase_needles(markers: &[&str]) -> Vec<String> {
    markers
        .iter()
        .filter(|m| !m.is_empty())
        .map(|m| m.to_lowercase())
        .collect()
}

/// Whether a needle heads the line after stripping the given leading decoration, case-insensitively.
fn head_starts_with(line: &str, needles: &[String], is_decoration: fn(char) -> bool) -> bool {
    let head = line.trim_start_matches(is_decoration).to_lowercase();
    needles.iter().any(|n| head.starts_with(n.as_str()))
}

/// Leading line decoration (whitespace or a box-border/bullet glyph) stripped before a menu marker
/// is tested at the start of a line, so a centered or box-framed overlay title still matches.
fn is_menu_line_decoration(c: char) -> bool {
    is_js_whitespace(c)
        || matches!(
            c,
            '│' | '┃' | '|' | '╎' | '┆' | '>' | '*' | '•' | '·' | '-' | '─'
        )
}

/// Whether one of Claude Code's built-in menu/overlay screens is open, i.e. a marker heads any line
/// of the captured screen (case-insensitive, after stripping leading whitespace/border glyphs).
/// Requiring the marker to head a line — not merely appear anywhere — keeps a phrase quoted
/// mid-sentence in the conversation body from tripping the flag, while still scanning the whole
/// capture (overlays render centered, not pinned to the bottom like the running/limit banners).
/// Orthogonal to the main state — it only overrides the rendered glyph, so it is not folded into
/// `detect_state`. An empty marker list (or all-empty markers) yields false.
pub fn is_menu_open(capture: &str, markers: &[&str]) -> bool {
    let needles = lowercase_needles(markers);
    if needles.is_empty() {
        return false;
    }
    capture
        .split('\n')
        .any(|line| head_starts_with(line, &needles, is_menu_line_decoration))
}

/// The shapes Claude Code renders right after the response bullet of a failed turn
/// (`⏺ API Error: Request timed out.`, `⏺ API Error (Connection error.)`).
const API_ERROR_PREFIXES: &[&str] = &["api error:", "api error ("];

/// The column-0 bullet of an assistant reply. Wrapped continuation lines, `⎿` tool results and pasted
/// prompt lines are indented, so requiring it at column 0 keeps their text from matching.
fn is_response_bullet(c: char) -> bool {
    matches!(c, '⏺' | '●')
}

/// Whether the latest turn ended on an API error: the newest reply line (column-0 bullet) within the
/// last 8 non-empty lines, pinned todo rows skipped, is an `API Error:` render, case-insensitive. A later reply, even a short
/// one, takes over as the newest and clears the flag. Orthogonal to the main state; the client only
/// lets it override an idle glyph, since a running or waiting session has already moved past the error.
pub fn has_api_error(capture: &str) -> bool {
    let window = bottom_lines_for_run_detection(capture);
    let Some(newest_reply) = window.iter().rev().find(|l| l.starts_with(is_response_bullet)) else {
        return false;
    };
    let head = newest_reply
        .trim_start_matches(is_response_bullet)
        .trim_start()
        .to_lowercase();
    API_ERROR_PREFIXES.iter().any(|p| head.starts_with(p))
}

/// Whether the live background-agent panel (`⏺ main` heading directly above line-start `◯ ` agent
/// lines, wraps allowed) is anchored at the bottom of the pane, matched by contiguity from the bottom.
pub fn has_bg_agent(capture: &str, marker: &str) -> bool {
    let lines: Vec<&str> = capture
        .split('\n')
        .filter(|l| has_non_whitespace(l))
        .collect();
    let needle = format!("{marker} ");
    let mut saw_agent = false;
    for line in lines.iter().rev() {
        if line.contains("⏺ main") {
            return saw_agent;
        }
        if js_trim_start(line).starts_with(&needle) {
            saw_agent = true;
        } else if line.starts_with(|c: char| !is_js_whitespace(c)) {
            return false;
        }
    }
    false
}

/// The still-running agent count parsed from the skill/workflow agent-tray progress line
/// (`… N/M agents done · …`) in the bottom window: `total - done` when `total > done`, else `None`
/// (a finished tray must not read as busy).
pub fn skill_agents_running(capture: &str) -> Option<usize> {
    bottom_non_empty_lines(capture)
        .iter()
        .find_map(|line| parse_agents_done(line))
}

/// Scans a line for `<done>/<total>\s+agents?\s+done`, returning `total - done` when `total > done`.
fn parse_agents_done(line: &str) -> Option<usize> {
    let chars: Vec<char> = line.chars().collect();
    (0..chars.len()).find_map(|i| match_agents_done_at(&chars, i))
}

fn match_agents_done_at(chars: &[char], start: usize) -> Option<usize> {
    if start > 0 && chars[start - 1].is_ascii_digit() {
        return None;
    }
    let (done, i) = take_number(chars, start)?;
    if chars.get(i) != Some(&'/') {
        return None;
    }
    let (total, i) = take_number(chars, i + 1)?;
    let i = skip_ws_required(chars, i)?;
    let i = take_ascii(chars, i, "agents").or_else(|| take_ascii(chars, i, "agent"))?;
    let i = skip_ws_required(chars, i)?;
    let i = take_ascii(chars, i, "done")?;
    if chars.get(i).is_some_and(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    (total > done).then(|| total - done)
}

/// Parses a run of ASCII digits from `start`, returning (value, index-after); `None` if no digit.
fn take_number(chars: &[char], start: usize) -> Option<(usize, usize)> {
    let mut i = start;
    let mut val: usize = 0;
    while let Some(d) = chars.get(i).and_then(|c| c.to_digit(10)) {
        val = val.saturating_mul(10).saturating_add(d as usize);
        i += 1;
    }
    (i > start).then_some((val, i))
}

/// The index after the run of whitespace at `start` (`\s*`; `start` itself when there is none).
fn skip_ws(chars: &[char], start: usize) -> usize {
    let mut i = start;
    while i < chars.len() && is_js_whitespace(chars[i]) {
        i += 1;
    }
    i
}

fn skip_ws_required(chars: &[char], start: usize) -> Option<usize> {
    let i = skip_ws(chars, start);
    (i > start).then_some(i)
}

/// Matches the literal ASCII `word` at `start` (case-sensitive), returning the index after it.
fn take_ascii(chars: &[char], start: usize, word: &str) -> Option<usize> {
    let mut i = start;
    for wc in word.chars() {
        if chars.get(i) != Some(&wc) {
            return None;
        }
        i += 1;
    }
    Some(i)
}

/// The session counts parsed from the FleetView dashboard header.
pub struct FleetViewCounts {
    pub awaiting_input: usize,
    pub working: usize,
}

/// Parses the FleetView dashboard header (`N awaiting input · N working · N completed`) from the
/// top window of the capture — the dashboard pins it under the banner, and restricting the scan
/// (like the bottom window does for the run/limit markers) keeps a header quoted lower in a
/// conversation body from matching. The canonical spec is the tests.
pub fn fleet_view_counts(capture: &str) -> Option<FleetViewCounts> {
    top_non_empty_lines(capture).find_map(|line| parse_fleet_view_header(js_trim_start(line)))
}

fn parse_fleet_view_header(line: &str) -> Option<FleetViewCounts> {
    let chars: Vec<char> = line.chars().collect();
    let (awaiting_input, i) = take_number(&chars, 0)?;
    let i = take_worded_segment(&chars, i, "awaiting input")?;
    let i = take_separator_dot(&chars, i)?;
    let (working, i) = take_number(&chars, i)?;
    let i = take_worded_segment(&chars, i, "working")?;
    let i = take_separator_dot(&chars, i)?;
    let (_, i) = take_number(&chars, i)?;
    take_worded_segment(&chars, i, "completed")?;
    Some(FleetViewCounts {
        awaiting_input,
        working,
    })
}

/// Matches `\s+<word>` with a clean word boundary after it (`working` must not match `workingly`,
/// `completed5`, or `completedと`).
fn take_worded_segment(chars: &[char], start: usize, word: &str) -> Option<usize> {
    let i = skip_ws_required(chars, start)?;
    let i = take_ascii(chars, i, word)?;
    if chars.get(i).is_some_and(|c| c.is_alphanumeric()) {
        return None;
    }
    Some(i)
}

/// Matches `\s*·\s*` (the header's segment separator).
fn take_separator_dot(chars: &[char], start: usize) -> Option<usize> {
    let i = skip_ws(chars, start);
    if chars.get(i) != Some(&'·') {
        return None;
    }
    Some(skip_ws(chars, i + 1))
}

/// The remaining task count parsed from the task-list footer
/// (`N tasks (X done[, Y in progress][, Z open])`): `total - done` when `total > done`, else
/// `None` (an all-done footer must not read as busy — the same contract as `skill_agents_running`).
///
/// The footer heads its own line, so a whole line (whitespace on both ends aside) must parse —
/// prose that merely quotes the phrase mid-sentence does not match. The whole capture is scanned
/// bottom-up and the bottom-most footer line decides: the visible task rows and the input box sit
/// between the footer and the pane bottom, so the footer is not confined to the bottom window
/// (the same layout reason `is_menu_open` scans everything), while anything higher on screen is
/// staler than the footer nearest the prompt.
pub fn open_tasks_remaining(capture: &str) -> Option<usize> {
    let (total, done) = capture.split('\n').rev().find_map(parse_tasks_footer_line)?;
    (total > done).then(|| total - done)
}

/// Parses a whole line as `<total> task(s) (<done> done[, <n> <segment>]*)`, returning
/// `(total, done)`. Segment labels beyond `done` are not interpreted (`open` / `in progress`
/// today), so a wording addition in Claude Code does not silently kill the detection. An all-done
/// footer still parses — the caller must see it and stop, not skip past it to a staler line.
fn parse_tasks_footer_line(line: &str) -> Option<(usize, usize)> {
    let trimmed = js_trim_start(line);
    if !trimmed.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let (total, i) = take_number(&chars, 0)?;
    let i = skip_ws_required(&chars, i)?;
    let i = take_ascii(&chars, i, "tasks").or_else(|| take_ascii(&chars, i, "task"))?;
    let i = skip_ws_required(&chars, i)?;
    if chars.get(i) != Some(&'(') {
        return None;
    }
    let (done, i) = take_number(&chars, i + 1)?;
    let i = skip_ws_required(&chars, i)?;
    let mut i = take_ascii(&chars, i, "done")?;
    while chars.get(i) == Some(&',') {
        let j = skip_ws_required(&chars, i + 1)?;
        let (_, j) = take_number(&chars, j)?;
        let j = skip_ws_required(&chars, j)?;
        i = take_segment_label(&chars, j)?;
    }
    if chars.get(i) != Some(&')') || !chars[i + 1..].iter().all(|&c| is_js_whitespace(c)) {
        return None;
    }
    Some((total, done))
}

/// Consumes a segment label (lowercase ASCII words, single spaces between them, e.g. `open`,
/// `in progress`), returning the index after it; `None` when no letter is present.
fn take_segment_label(chars: &[char], start: usize) -> Option<usize> {
    let mut i = start;
    while chars
        .get(i)
        .is_some_and(|c| c.is_ascii_lowercase() || *c == ' ')
    {
        i += 1;
    }
    (i > start).then_some(i)
}

/// The background work Claude Code counts in the pills of its footer, below the input box
/// (`⏵⏵ auto mode on · 1 shell · 1 MCP task · 2 agents · ↓ to manage`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FooterPills {
    pub agents: usize,
    pub mcp_tasks: usize,
    pub shells: usize,
}

/// Reads the footer pills from the lines below the input box's bottom border, so a pill quoted in
/// the conversation above the input box does not count. No border on screen reads as no pills.
/// A segment led by `←` (`← 1 agent`) is the hint that opens the agents view, shown even on an idle
/// session, so it counts nothing.
pub fn footer_pills(capture: &str) -> FooterPills {
    let lines: Vec<&str> = capture.split('\n').collect();
    let Some(border) = lines.iter().rposition(|l| is_input_box_border(l)) else {
        return FooterPills::default();
    };
    let mut pills = FooterPills::default();
    for line in &lines[border + 1..] {
        for segment in line.split(" · ") {
            let segment = js_trim_start(segment);
            if segment.starts_with(AGENTS_VIEW_HINT_ARROW) {
                continue;
            }
            let label = segment.trim_start_matches('↓').trim_matches(is_js_whitespace);
            if let Some(n) = pill_count(label, "agent", "agents") {
                pills.agents += n;
            } else if let Some(n) = pill_count(label, "MCP task", "MCP tasks") {
                pills.mcp_tasks += n;
            } else if let Some(n) = pill_count(label, "shell", "shells") {
                pills.shells += n;
            }
        }
    }
    pills
}

const AGENTS_VIEW_HINT_ARROW: char = '←';

fn is_input_box_border(line: &str) -> bool {
    js_trim_start(line).starts_with(['─', '╰'])
}

/// The count of a whole pill `<n> <singular|plural>`.
fn pill_count(label: &str, singular: &str, plural: &str) -> Option<usize> {
    let (count, noun) = label.split_once(' ')?;
    if count.is_empty() || !count.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if noun != singular && noun != plural {
        return None;
    }
    count.parse().ok()
}

/// Whether the line contains a spot where `❯` is followed (optionally with whitespace) by `[0-9]+.` (`/❯\s*[0-9]+\./`).
fn has_cursor_number(line: &str) -> bool {
    let chars: Vec<char> = line.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c == '❯' && digits_then_dot(&chars[i + 1..], true) {
            return true;
        }
    }
    false
}

/// Whether the line matches `/^\s*(?:❯\s*)?[0-9]+\./` (the count target for choice lines).
fn is_numbered_line(line: &str) -> bool {
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() && is_js_whitespace(chars[i]) {
        i += 1;
    }
    if i < chars.len() && chars[i] == '❯' {
        i += 1;
        while i < chars.len() && is_js_whitespace(chars[i]) {
            i += 1;
        }
    }
    digits_then_dot(&chars[i..], false)
}

/// Whether it matches `\s*[0-9]+\.` (if skip_ws=true, leading whitespace is skipped).
/// Requires that one or more digits are immediately followed by `.`.
fn digits_then_dot(chars: &[char], skip_ws: bool) -> bool {
    let mut i = 0;
    if skip_ws {
        while i < chars.len() && is_js_whitespace(chars[i]) {
            i += 1;
        }
    }
    let start = i;
    while i < chars.len() && chars[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return false; // no digits at all
    }
    chars.get(i) == Some(&'.')
}

/// Whether it is a numbered-choice wizard (awaiting user input): the bottom-most `❯` on screen is a
/// selection cursor over a choice (`❯\s*[0-9]+\.`) and there are two or more `N.` choice lines.
///
/// Anchoring on the *bottom-most* `❯` (rather than scanning the whole capture) is what rejects a
/// phantom bell: a live wizard replaces the input box, so its cursor is the lowest `❯`; an idle or
/// running session always renders the input box below any content, whose bare `❯` prompt is the lowest
/// `❯` — so wizard-like text quoted in the history above the input box does not match.
pub fn is_wizard(capture: &str) -> bool {
    let bottom_cursor_is_choice = capture
        .split('\n')
        .rev()
        .find(|line| line.contains('❯'))
        .is_some_and(|line| has_cursor_number(line));
    if !bottom_cursor_is_choice {
        return false;
    }
    capture
        .split('\n')
        .filter(|line| is_numbered_line(line))
        .count()
        >= 2
}

/// Options for `detect_state`. An empty-string marker falls to the default (like zsh `${VAR:-default}`).
pub struct DetectStateOptions<'a> {
    /// Whether claude (with a sid) is in the process tree of the captured pane.
    pub has_claude: bool,
    pub run_marker: Option<&'a str>,
    pub bg_agent_marker: Option<&'a str>,
}

fn resolve<'a>(marker: Option<&'a str>, default: &'a str) -> &'a str {
    match marker {
        Some(m) if !m.is_empty() => m,
        _ => default,
    }
}

/// Capture-primary detection that treats the conversation pane's actual screen as authoritative
/// (priority: wizard > running (spinner, or the footer interrupt hint while claude is in the pane) > bg (panel, skill agent-tray, or footer agent pill) > no_claude > fleet-view header > watching > idle).
/// Ordering the fleet-view check after the no_claude return keeps a header left in shell scrollback
/// after claude exits from reading as busy. `Idle` means "no hint on screen", and the caller chains
/// it into the jsonl fallback via `fallback_state`.
pub fn detect_state(capture: &str, opts: &DetectStateOptions) -> CockpitTerminalState {
    if is_wizard(capture) {
        return CockpitTerminalState::WaitingInput;
    }
    if is_running(capture, resolve(opts.run_marker, DEFAULT_RUN_MARKER))
        || (opts.has_claude && footer_offers_interrupt(capture))
    {
        return CockpitTerminalState::Running;
    }
    if has_bg_agent(
        capture,
        resolve(opts.bg_agent_marker, DEFAULT_BG_AGENT_MARKER),
    ) || skill_agents_running(capture).is_some()
        || (opts.has_claude && footer_pills(capture).agents > 0)
    {
        return CockpitTerminalState::RunningBgAgent;
    }
    if !opts.has_claude {
        return CockpitTerminalState::NoClaude;
    }
    if let Some(fleet) = fleet_view_counts(capture) {
        if fleet.awaiting_input > 0 {
            return CockpitTerminalState::WaitingInput;
        }
        if fleet.working > 0 {
            return CockpitTerminalState::RunningBgAgent;
        }
    }
    if open_tasks_remaining(capture).is_some() {
        return CockpitTerminalState::Watching;
    }
    CockpitTerminalState::Idle
}

/// The kind of the last event in the transcript (jsonl).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TranscriptKind {
    User,
    Assistant,
}

/// The last user/assistant event in the transcript (jsonl).
pub struct TranscriptEvent {
    pub kind: TranscriptKind,
    /// Whether the body contains an interruption marker (an Esc interruption remains as a user line).
    pub interrupted: bool,
}

/// The freshness window (seconds): the larger of twice the poll interval or 30 seconds. An invalid
/// poll falls to the default 2 seconds. Shared by the jsonl fallback, the running-subagent count, and
/// the hook-event arbitration so their staleness cutoffs stay in lockstep.
fn fresh_window_sec(poll_sec: f64) -> f64 {
    let poll = if poll_sec.is_finite() && poll_sec > 0.0 {
        poll_sec
    } else {
        2.0
    };
    (2.0 * poll).max(30.0)
}

/// The jsonl fallback for when there is neither a spinner nor a wizard on screen (`Running` or
/// `Idle`). It rescues to running only when the most recent event is a user event (the pre-render
/// race right after sending), and lets a stale, stuck user event fall to idle.
pub fn fallback_state(
    last_event: Option<&TranscriptEvent>,
    mtime_age_sec: Option<f64>,
    poll_sec: f64,
) -> CockpitTerminalState {
    let fresh = matches!(mtime_age_sec, Some(age) if age <= fresh_window_sec(poll_sec));
    match last_event {
        Some(ev) if matches!(ev.kind, TranscriptKind::User) && !ev.interrupted && fresh => {
            CockpitTerminalState::Running
        }
        _ => CockpitTerminalState::Idle,
    }
}

/// Chains the jsonl fallback onto a scrape without a busy hint (`Idle` / `Watching`): a fresh,
/// non-interrupted user event rescues either to `Running` (the pre-render race right after
/// sending); any other verdict keeps the scrape, so the fallback's `Idle` never erases an
/// on-screen open-task footer.
pub fn apply_jsonl_fallback(
    scrape: CockpitTerminalState,
    last_event: Option<&TranscriptEvent>,
    mtime_age_sec: Option<f64>,
    poll_sec: f64,
) -> CockpitTerminalState {
    match fallback_state(last_event, mtime_age_sec, poll_sec) {
        CockpitTerminalState::Running => CockpitTerminalState::Running,
        _ => scrape,
    }
}

/// Promotes a still-`Idle` scrape to `Watching` when a self-paced `/loop` wakeup is pending, so a
/// session sleeping between iterations does not read as completed. Only `Idle` is promoted; any
/// busier verdict (a fresh-user `Running`, an open-task `Watching`) is kept.
pub fn apply_loop_pending(
    scrape: CockpitTerminalState,
    loop_pending: bool,
) -> CockpitTerminalState {
    match scrape {
        CockpitTerminalState::Idle if loop_pending => CockpitTerminalState::Watching,
        other => other,
    }
}

/// The mtime freshness threshold (seconds) for the running-subagent count (the shared freshness rule).
pub fn subagent_fresh_within_sec(poll_sec: f64) -> f64 {
    fresh_window_sec(poll_sec)
}

/// The freshness threshold (seconds) for a recorded hook event to stay authoritative for
/// `resolve_state` (the shared freshness rule). Beyond it, arbitration yields to the screen scrape.
pub fn hook_event_fresh_within_sec(poll_sec: f64) -> f64 {
    fresh_window_sec(poll_sec)
}

/// A Claude Code hook event's authoritative meaning for the waiting-input dimension. Mirrors the wire
/// `HookKind` (the domain cannot depend on the server's protocol type). The canonical spec is `resolve_state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HookEvent {
    /// `Notification` — Claude is waiting for the user.
    Waiting,
    /// `Stop` — the turn ended.
    Done,
    /// `UserPromptSubmit` — the user submitted a prompt.
    Prompt,
    /// `PostToolUse` — a tool ran mid-turn.
    Tool,
}

/// Arbitrates the *waiting-input* dimension between the screen scrape and the last hook event, when a
/// fresh event exists. Only the bell is arbitrated; the scrape keeps authority over running / idle /
/// bg (hooks do not know subagent counts or bg panels). `has_claude=false` preserves the process-truth
/// scrape (`NoClaude` / `Starting`) untouched. A `waiting` event promotes to the bell (catching a
/// wizard the scrape missed); `done` / `prompt` / `tool` clear only a phantom scrape bell (to idle for
/// `done`, running for `prompt` / `tool`). With no fresh event the scrape is returned unchanged.
pub fn resolve_state(
    scrape: CockpitTerminalState,
    last_hook_event: Option<HookEvent>,
    fresh: bool,
    has_claude: bool,
) -> CockpitTerminalState {
    if !has_claude {
        return scrape;
    }
    match last_hook_event.filter(|_| fresh) {
        Some(HookEvent::Waiting) => CockpitTerminalState::WaitingInput,
        Some(HookEvent::Done) if scrape == CockpitTerminalState::WaitingInput => {
            CockpitTerminalState::Idle
        }
        Some(HookEvent::Prompt | HookEvent::Tool) if scrape == CockpitTerminalState::WaitingInput => {
            CockpitTerminalState::Running
        }
        _ => scrape,
    }
}

/// An approximation that counts as running the fresh ones within the threshold, from the list of
/// mtime-elapsed seconds for the subagents jsonl (children, grandchildren, and great-grandchildren recorded flat).
pub fn count_running_subagents(mtime_ages_sec: &[f64], fresh_within_sec: f64) -> usize {
    mtime_ages_sec
        .iter()
        .filter(|&&age| age <= fresh_within_sec)
        .count()
}

/// One background agent's transcript: which agent wrote it, and how long ago it last did.
#[derive(Debug, Clone, PartialEq)]
pub struct SubagentTranscript {
    /// Claude Code's id for the agent, taken from the `agent-<id>.jsonl` filename and matched
    /// against the ids its `SubagentStop` hooks report.
    pub agent_id: String,
    pub age_sec: f64,
}

/// Slack (seconds) on "the stop came after the last write". Claude Code may append a transcript's
/// closing line either side of the hook that reports the agent finished, and both times are floored
/// to whole seconds. An agent that was let carry on past its stop writes again seconds or minutes
/// later, well outside this.
const STOP_ORDERING_SLACK_SEC: f64 = 1.0;

/// Whether an agent's `SubagentStop` came after its transcript's last write, both given as ages.
pub fn stopped_since_last_write(stop_age_sec: f64, write_age_sec: f64) -> bool {
    stop_age_sec <= write_age_sec + STOP_ORDERING_SLACK_SEC
}

/// Whether every background agent this session ever ran has reported stopping and stayed stopped.
///
/// A drawn agent tray is proof of a live agent, so the poller floors the running count at 1 while
/// one is on screen. The tray stays drawn after the agents finish, so that floor never lifts on its
/// own. Claude Code reports each agent's end through its `SubagentStop` hook, naming the agent, and
/// writes one transcript per agent under that same name, so the tray is a leftover render once every
/// transcript names an agent that has reported stopping since it last wrote.
///
/// "Since it last wrote" is what keeps a stop from being taken as final when it was not: another
/// `SubagentStop` hook in the user's settings can send the agent back to work, and the agent goes on
/// writing under the same name. Age otherwise plays no part — leaving a long-silent transcript out
/// of the comparison is the one way this could take down a tray a live agent is still holding, since
/// an agent mid-tool-call writes nothing for minutes and nothing but its own stop tells it apart
/// from one that is finished.
///
/// Every way this can go wrong therefore leaves the tray up:
///
/// - an agent that never reports stopping — Claude Code runs no `SubagentStop` for one ended by a
///   user interrupt, and the hook is dropped outright while the server is down — holds the tray up
///   for the rest of the session, which is how the tray read before any stop was recorded;
/// - so does every transcript written before this server came up, whose stop it could not have heard.
///
/// The one gap left open is momentary: an agent spawned into a session whose earlier agents all
/// stopped has no transcript for a tick or so, and over that tick the tray reads as released.
pub fn all_subagents_stopped(
    transcripts: &[SubagentTranscript],
    stopped_agent_ages_sec: &std::collections::HashMap<String, f64>,
) -> bool {
    !transcripts.is_empty()
        && transcripts.iter().all(|transcript| {
            stopped_agent_ages_sec
                .get(&transcript.agent_id)
                .is_some_and(|stop_age| stopped_since_last_write(*stop_age, transcript.age_sec))
        })
}

/// The length of the startup grace (seconds). The width to absorb everything between spawning the pty
/// and claude appearing in the process tree: a login shell's profile as well as claude's own cold
/// start. Reporting `no_claude` early is not merely cosmetic — that state is what offers a restart, and
/// a restart lands on the launch that was still on its way.
pub const STARTUP_GRACE_SEC: f64 = 20.0;

/// Converts the startup grace into a number of polls (`STARTUP_GRACE_SEC` divided by `poll_sec`,
/// rounded up, minimum 1). An invalid poll falls to the default 2 seconds (the same rule as `fallback_state`).
pub fn startup_grace_polls(poll_sec: f64) -> u32 {
    let poll = if poll_sec.is_finite() && poll_sec > 0.0 {
        poll_sec
    } else {
        2.0
    };
    ((STARTUP_GRACE_SEC / poll).ceil() as u32).max(1)
}

/// Distinguishes the transient right after startup (claude not yet detectable in the process tree)
/// from `NoClaude`. Even if `detect_state` returns `NoClaude`, if the number of polls since
/// no_claude began to be consecutive (`no_claude_polls`; 1 on the first) is within the grace, it
/// falls to `Starting`. If claude still does not appear after the grace, it is finalized as
/// `NoClaude` (so as not to hide a resume failure = a permanent no_claude). Anything other than
/// `NoClaude` is returned as is (even if a live claude disappears, the caller re-counts from
/// streak=1 if the previous state was live, so here we purely look only at "is this an early no_claude").
pub fn apply_startup_grace(
    detected: CockpitTerminalState,
    no_claude_polls: u32,
    grace_polls: u32,
) -> CockpitTerminalState {
    if matches!(detected, CockpitTerminalState::NoClaude) && no_claude_polls <= grace_polls {
        CockpitTerminalState::Starting
    } else {
        detected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The real environment is not read; the fixtures are fixed inputs.
    const CAP_RUN: &str =
        "古い履歴行\n✻ Simmering… (esc to interrupt · ctrl+t)\n╭───╮\n│ ❯ │\n╰───╯";
    const CAP_MARKER_AT_8TH: &str = "(esc to interrupt)\n1行\n2行\n3行\n4行\n5行\n6行\n7行";
    const CAP_MARKER_AT_9TH_HISTORY_QUOTE: &str =
        "引用: (esc to interrupt を検出する話\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n8行";
    const CAP_SHORT_RUN: &str = "a\n(esc to interrupt)";
    const CAP_RUN_TODOS_PINNED: &str = "✻ Grooving… (5m 30s · ↓ 22.7k tokens)\n  □ material-input pure module + tests\n  □ refactor actions.ts\n  □ update register-form.tsx\n  □ verify (test/typecheck/lint/budget)\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_RUN_MANY_TODOS_PINNED: &str = "✻ Grooving… (5m 30s · ↓ 22.7k tokens)\n  ✔ done a\n  ✔ done b\n  □ open c\n  □ open d\n  □ open e\n  □ open f\n  □ open g\n  □ open h\n  □ open i\n  □ open j\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_RUN_EXPANDED_SPINNER_TODOS: &str = "✻ Cogitating… (esc to interrupt · ctrl+t to hide todos · 123s · ↓ 2.3k tokens)\n  □ open a\n  □ open b\n  □ open c\n  □ open d\n  □ open e\n  □ open f\n  □ open g\n  □ open h\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_IDLE_MARKER_QUOTE_ABOVE_TODOS: &str = "引用: (esc to interrupt を検出する話\n  □ open a\n  □ open b\n  □ open c\n  □ open d\n  □ open e\n  □ open f\n  □ open g\n  □ open h\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_BG: &str = "✻ Waiting for 1 background agent to finish\n\n───\n❯\n───\n  1.4Mトークン/回\n  ⏵⏵ bypass ... ← for agents\n\n  ⏺ main\n  ◯ general-purpose  作業  29s · ↓ 9.7k tokens";
    const CAP_BG_MULTI: &str = "  ⏺ main\n  ◯ general-purpose  A  1s\n  ◯ Explore  B  2s";
    const CAP_BG_MANY_AGENTS: &str = "✻ Waiting for 8 background agents to finish… (ctrl+t to view)\n╭──────────────────────────────────────╮\n│ ❯                                     │\n╰──────────────────────────────────────╯\n  ⏵⏵ bypass permissions\n  ⏺ main\n  ◯ general-purpose  探索1  9s · ↓ 1.2k tokens\n  ◯ Explore  探索2  8s · ↓ 1.1k tokens\n  ◯ Explore  探索3  8s\n  ◯ general-purpose  探索4  7s\n  ◯ Explore  探索5  6s\n  ◯ Explore  探索6  5s\n  ◯ general-purpose  探索7  4s\n  ◯ Explore  探索8  3s";
    const CAP_BG_WRAPPED_OVERFLOW: &str = "✻ Waiting for 4 background agents to finish… (ctrl+t to view)\n╭──────────────────────────────────────╮\n│ ❯                                     │\n╰──────────────────────────────────────╯\n  ⏺ main\n  ◯ general-purpose  session_state の検出ロジックと既存テストの依存を洗い出す\n    長い説明  9s · ↓ 3.1k tokens\n  ◯ Explore  client 側の状態アイコン描画経路を確認する説明が折り返されて\n    いる  7s · ↓ 2.0k tokens\n  ◯ Explore  server の status_poller の組み立てを追う説明も折り返されて\n    いる  5s · ↓ 1.4k tokens\n  ◯ general-purpose  jsonl 解析の last event 判定を確認する  3s";
    const CAP_BG_STALE_SCROLLED: &str = "  ⏺ main\n  ◯ general-purpose  A  9s\n⏺ 調査が完了しました。\n╭──────────────────────────────────────╮\n│ ❯                                     │\n╰──────────────────────────────────────╯\n  ? for shortcuts";
    const CAP_BG_INPUT_BOX: &str =
        "✻ Brewed for 1m\n───\n❯ これは ◯ について\n───\n  token\n  ⏵⏵ bypass ... ← for agents";
    const CAP_BG_HEADING_BUT_INLINE_CIRCLE: &str =
        "  ⏺ main\n  作業中です ◯ 印について\n───\n❯\n───";
    const CAP_BG_RADIO: &str = "質問？\n● はい\n◯ いいえ\n◯ 常に許可";
    const CAP_BG_HISTORY_QUOTE: &str =
        "過去メッセージ ◯ を含む\n✻ Brewed for 1m\n───\n❯\n───\n  token\n  ⏵⏵ bypass ... ← for agents";
    const CAP_BG_SHORT: &str = "  ⏺ main\n  ◯ x";
    const CAP_SKILL_TRAY: &str = "▶▶ auto mode on (shift+tab to cycle) · ← for agents\n\n○ deep-research  Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report.  22/28 agents done · 2m 31s · ↓ 885.0k tokens";
    const CAP_SKILL_TRAY_ALL_DONE: &str = "▶▶ auto mode on (shift+tab to cycle) · ← for agents\n\n○ deep-research  Deep research harness — synthesize a cited report.  28/28 agents done · 3m 4s · ↓ 1.1M tokens";
    const CAP_SKILL_TRAY_QUOTED_IN_HISTORY: &str = "⏺ 過去ログに \"22/28 agents done\" と出ていた話\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n8行";
    const CAP_FLEET_WORKING: &str = "Claude Code v2.1.191\nOpus 4.8 · ~/workspace/charlie/app\n0 awaiting input · 1 working · 0 completed\n\nWorking\n✳ notification-toggles  マージして撤収して · →\n\nType a task to start another session. Each appears as a row — open any to see its work.\n\n› describe a task for a new session\n  enter to open · space to reply · ctrl+x to delete · ? for shortcuts";
    const CAP_FLEET_AWAITING: &str = "Claude Code v2.1.191\nOpus 4.8 · ~/workspace/charlie/app\n1 awaiting input · 1 working · 2 completed\n\n› describe a task for a new session";
    const CAP_FLEET_ALL_DONE: &str = "Claude Code v2.1.191\nOpus 4.8 · ~/workspace/charlie/app\n0 awaiting input · 0 working · 3 completed\n\n› describe a task for a new session";
    const CAP_FLEET_QUOTED_IN_HISTORY: &str = "⏺ ログに \"0 awaiting input · 1 working · 0 completed\" と出ていた話\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n8行";
    const CAP_FLEET_QUOTED_BELOW_TOP_WINDOW: &str = "⏺ 会話の本文\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n  1 awaiting input · 2 working · 3 completed\n───\n❯\n───";
    const CAP_TASKS_OPEN: &str = "⏺ 別セッションの完了を待ちます。\n\n  1 tasks (0 done, 1 open)\n  □ Stand by, then review/test/PR #279 after other session finishes\n\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_TASKS_ALL_DONE: &str = "⏺ 完了しました。\n\n  3 tasks (3 done, 0 open)\n  ✔ 済みタスク\n╭───╮\n│ ❯ │\n╰───╯\n  ? for shortcuts";
    const CAP_TASKS_IN_PROGRESS: &str = "⏺ 一段落。\n\n  3 tasks (1 done, 1 in progress, 1 open)\n╭───╮\n│ ❯ │\n╰───╯";
    const CAP_TASKS_QUOTED_IN_HISTORY: &str =
        "⏺ 過去ログに \"5 tasks (2 done, 3 open)\" と出ていた話\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n8行";
    const CAP_TASKS_WITH_SPINNER: &str =
        "✻ Simmering… (esc to interrupt · ctrl+t)\n  1 tasks (0 done, 1 open)\n╭───╮\n│ ❯ │\n╰───╯";
    const CAP_TASKS_WITH_WIZARD: &str = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n  1 tasks (0 done, 1 open)";
    const CAP_TASKS_FOOTER_ABOVE_BOTTOM_WINDOW: &str = "⏺ 待機します。\n\n  5 tasks (2 done, 3 open)\n  ✔ 済み1\n  ✔ 済み2\n  □ 残り1\n  □ 残り2\n  □ 残り3\n\n╭───╮\n│ ❯ │\n╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
    const CAP_WIZARD_TWO_CHOICE: &str = "❯ 1. Yes\n  2. No";
    const CAP_WIZARD_SINGLE: &str = "❯ 1. Yes";
    const CAP_WIZARD_WITH_MARKER: &str =
        "Do you want to proceed?\n❯ 1. Yes\n  2. No\n✻ Simmering… (esc to interrupt · ctrl+t)";
    const CAP_NUMBERED_LIST_NO_CURSOR: &str = "手順:\n1. ビルドする\n2. テストする\n───\n❯\n───";
    const CAP_IDLE_PLAIN: &str = "待機画面";
    const CAP_SHELL_ONLY: &str = "~/workspace/charlie % ls\nREADME.md\n~/workspace/charlie %";
    const CAP_IDLE_80: &str = "⏺ 完了しました。テストは全て green です。\n\n╭──────────────────────────────────────────────────────────────────────────────╮\n│ ❯                                                                            │\n╰──────────────────────────────────────────────────────────────────────────────╯\n  ? for shortcuts";
    const CAP_RUN_80_WRAPPED_TAIL: &str = "⏺ Bash(pnpm build && pnpm lint && pnpm test)\n  ⎿  Running…\n\n✻ Cogitating… (esc to interrupt · ctrl+t to hide todos · 123s · ↓ 2.3k tokens ·\nesc to undo)\n\n╭──────────────────────────────────────────────────────────────────────────────╮\n│ ❯                                                                            │\n╰──────────────────────────────────────────────────────────────────────────────╯";
    const CAP_WIZARD_80_WRAPPED_OPTION: &str = "Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again for pnpm build && pnpm lint && pnpm test commands\n     in /Users/kilo/workspace/kilo/zashiki";
    const CAP_WIZARD_80_WRAP_STARTS_WITH_NUMBER: &str = "Do you want to proceed?\n❯ 1. Yes, and remember this choice for the current session and also for version\n2. 0 of the config file\n  2. No, and tell Claude what to do differently (esc)";
    const CAP_IDLE_80_WITH_OLD_SPINNER_QUOTE: &str = "⏺ ログに \"✻ Simmering… (esc to interrupt · ctrl+t)\" と出ていたのは実行中の表示\n  です。検出ロジックは末尾 8 非空行だけを見ます。\n\n⏺ 修正が完了しました。\n  1行目の説明\n  2行目の説明\n  3行目の説明\n\n╭──────────────────────────────────────────────────────────────────────────────╮\n│ ❯                                                                            │\n╰──────────────────────────────────────────────────────────────────────────────╯\n  ? for shortcuts";
    const CAP_BG_80_FULL: &str = "⏺ サブエージェントに調査を委譲しました。\n\n✻ Waiting for 1 background agent to finish… (ctrl+t to view)\n\n╭──────────────────────────────────────────────────────────────────────────────╮\n│ ❯                                                                            │\n╰──────────────────────────────────────────────────────────────────────────────╯\n  1.4M トークン/回 · ⏵⏵ bypass permissions\n\n  ⏺ main\n  ◯ general-purpose  zashiki の設計調査と既存実装の依存関係の洗い出しをする長い\n    説明が折り返されている  29s · ↓ 9.7k tokens";

    fn with_trailing_blanks(base: &str, n: usize) -> String {
        format!("{base}{}", "\n".repeat(n))
    }

    fn claude() -> DetectStateOptions<'static> {
        DetectStateOptions {
            has_claude: true,
            run_marker: None,
            bg_agent_marker: None,
        }
    }

    fn no_claude() -> DetectStateOptions<'static> {
        DetectStateOptions {
            has_claude: false,
            run_marker: None,
            bg_agent_marker: None,
        }
    }

    // ---- detectState table tests ----

    #[test]
    fn running_spinner_in_bottom_window() {
        assert_eq!(detect_state(CAP_RUN, &claude()), CockpitTerminalState::Running);
    }

    #[test]
    fn running_ignores_trailing_blank_lines() {
        assert_eq!(
            detect_state(&with_trailing_blanks(CAP_RUN, 8), &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn marker_at_8th_line_is_running() {
        assert_eq!(
            detect_state(CAP_MARKER_AT_8TH, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn marker_at_9th_line_is_idle() {
        assert_eq!(
            detect_state(CAP_MARKER_AT_9TH_HISTORY_QUOTE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn running_detected_in_short_capture() {
        assert_eq!(
            detect_state(CAP_SHORT_RUN, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn running_spinner_survives_pinned_todo_list() {
        assert_eq!(
            detect_state(CAP_RUN_TODOS_PINNED, &claude()),
            CockpitTerminalState::Running
        );
        assert_eq!(
            detect_state(CAP_RUN_MANY_TODOS_PINNED, &claude()),
            CockpitTerminalState::Running
        );
        assert_eq!(
            detect_state(CAP_RUN_EXPANDED_SPINNER_TODOS, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn idle_marker_quote_above_pinned_todos_is_not_running() {
        assert!(!is_running(CAP_IDLE_MARKER_QUOTE_ABOVE_TODOS, DEFAULT_RUN_MARKER));
        assert_eq!(
            detect_state(CAP_IDLE_MARKER_QUOTE_ABOVE_TODOS, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn bg_panel_is_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn bg_panel_trailing_blanks_running_bg_agent() {
        assert_eq!(
            detect_state(&with_trailing_blanks(CAP_BG, 3), &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn bg_multi_agents_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG_MULTI, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn bg_many_agents_push_heading_out_of_window_still_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG_MANY_AGENTS, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn bg_wrapped_agents_overflow_still_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG_WRAPPED_OVERFLOW, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn bg_stale_panel_scrolled_above_input_box_is_idle() {
        assert_eq!(
            detect_state(CAP_BG_STALE_SCROLLED, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn bg_short_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG_SHORT, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    const CAP_FOOTER_PILLS: &str = "⏺ 待機します。\n\n───\n❯\n───\n  ⏵⏵ auto mode on · 1 MCP task · 2 agents · ↓ to manage";
    const CAP_FOOTER_MCP_ONLY: &str = "⏺ 待機します。\n\n───\n❯\n───\n  ⏵⏵ auto mode on · 3 MCP tasks · ↓ to manage";

    #[test]
    fn footer_pills_count_agents_and_mcp_tasks() {
        assert_eq!(footer_pills(CAP_FOOTER_PILLS), FooterPills { agents: 2, mcp_tasks: 1, shells: 0 });
        assert_eq!(footer_pills(CAP_FOOTER_MCP_ONLY), FooterPills { agents: 0, mcp_tasks: 3, shells: 0 });
        assert_eq!(footer_pills("───\n❯\n───\n  ⏵⏵ auto mode on · 3 shells · ↓ to manage").shells, 3);
        assert_eq!(footer_pills("╰───╯\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"), FooterPills::default());
    }

    const CAP_IDLE_AGENTS_VIEW_HINT: &str = "⏺ 待機します。\n\n───\n❯\n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent";

    #[test]
    fn footer_agents_view_hint_is_not_a_running_agent() {
        assert_eq!(footer_pills(CAP_IDLE_AGENTS_VIEW_HINT), FooterPills::default());
        assert_eq!(
            footer_pills("───\n❯\n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← 1 agent").agents,
            0
        );
        assert_eq!(
            footer_pills("───\n❯\n───\n  ⏵⏵ auto mode on · 1 shell · ← 2 agents · ↓ to manage"),
            FooterPills { agents: 0, mcp_tasks: 0, shells: 1 }
        );
        assert_eq!(detect_state(CAP_IDLE_AGENTS_VIEW_HINT, &claude()), CockpitTerminalState::Idle);
    }

    #[test]
    fn footer_pills_ignore_pills_quoted_above_the_input_box() {
        let quoted = "⏺ the footer said · 1 MCP task · 1 agent · 1 shell · here\n───\n❯\n───\n  ⏵⏵ auto mode on";
        assert_eq!(footer_pills(quoted), FooterPills::default());
        assert_eq!(footer_pills("· 1 MCP task · 1 agent ·"), FooterPills::default());
        // A pill is a whole segment: prose around the count does not match.
        assert_eq!(footer_pills("───\n  · about 1 agent · 2 MCP tasks left"), FooterPills::default());
    }

    #[test]
    fn footer_agent_pill_is_running_bg_agent() {
        assert_eq!(detect_state(CAP_FOOTER_PILLS, &claude()), CockpitTerminalState::RunningBgAgent);
        assert_eq!(detect_state(CAP_FOOTER_MCP_ONLY, &claude()), CockpitTerminalState::Idle);
        let gone = DetectStateOptions { has_claude: false, run_marker: None, bg_agent_marker: None };
        assert_eq!(detect_state(CAP_FOOTER_PILLS, &gone), CockpitTerminalState::NoClaude);
    }

    #[test]
    fn skill_agent_tray_is_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_SKILL_TRAY, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn skill_agent_tray_all_done_is_idle() {
        assert_eq!(
            detect_state(CAP_SKILL_TRAY_ALL_DONE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn skill_agent_tray_quoted_in_history_is_idle() {
        assert_eq!(
            detect_state(CAP_SKILL_TRAY_QUOTED_IN_HISTORY, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn skill_agents_running_parses_still_running_count() {
        assert_eq!(skill_agents_running(CAP_SKILL_TRAY), Some(6));
        assert_eq!(skill_agents_running(CAP_SKILL_TRAY_ALL_DONE), None);
        assert_eq!(skill_agents_running("1/1 agent done"), None);
        assert_eq!(skill_agents_running("0/3 agents done"), Some(3));
        assert_eq!(skill_agents_running("no agents here"), None);
        assert_eq!(skill_agents_running("3/2 agents done"), None);
        assert_eq!(skill_agents_running("22/28 agentsdone"), None);
        assert_eq!(skill_agents_running("22/28 agent done"), Some(6));
        assert_eq!(skill_agents_running("22/28 agents done · 2m 31s"), Some(6));
        assert_eq!(skill_agents_running("22/28 agents doneness reached"), None);
    }

    #[test]
    fn fleet_view_working_is_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_FLEET_WORKING, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn fleet_view_awaiting_input_is_waiting_input() {
        assert_eq!(
            detect_state(CAP_FLEET_AWAITING, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn fleet_view_all_completed_is_idle() {
        assert_eq!(
            detect_state(CAP_FLEET_ALL_DONE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn open_tasks_footer_at_idle_is_watching() {
        assert_eq!(
            detect_state(CAP_TASKS_OPEN, &claude()),
            CockpitTerminalState::Watching
        );
    }

    #[test]
    fn tasks_all_done_is_idle() {
        assert_eq!(
            detect_state(CAP_TASKS_ALL_DONE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn task_in_progress_counts_as_watching() {
        assert_eq!(
            detect_state(CAP_TASKS_IN_PROGRESS, &claude()),
            CockpitTerminalState::Watching
        );
    }

    // Enough task rows + the input box push the footer past the bottom window; the whole-capture
    // scan still finds it.
    #[test]
    fn tasks_footer_above_bottom_window_is_watching() {
        assert_eq!(
            detect_state(CAP_TASKS_FOOTER_ABOVE_BOTTOM_WINDOW, &claude()),
            CockpitTerminalState::Watching
        );
    }

    #[test]
    fn tasks_footer_quoted_in_history_is_idle() {
        assert_eq!(
            detect_state(CAP_TASKS_QUOTED_IN_HISTORY, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn running_wins_over_open_tasks_footer() {
        assert_eq!(
            detect_state(CAP_TASKS_WITH_SPINNER, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn wizard_wins_over_open_tasks_footer() {
        assert_eq!(
            detect_state(CAP_TASKS_WITH_WIZARD, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn fleet_view_header_without_claude_is_no_claude() {
        assert_eq!(
            detect_state(CAP_FLEET_WORKING, &no_claude()),
            CockpitTerminalState::NoClaude
        );
    }

    #[test]
    fn open_tasks_footer_without_claude_is_no_claude() {
        assert_eq!(
            detect_state(CAP_TASKS_OPEN, &no_claude()),
            CockpitTerminalState::NoClaude
        );
    }

    #[test]
    fn fleet_view_header_quoted_in_history_is_idle() {
        assert_eq!(
            detect_state(CAP_FLEET_QUOTED_IN_HISTORY, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn open_tasks_remaining_parses_footer_variants() {
        assert_eq!(open_tasks_remaining("1 tasks (0 done, 1 open)"), Some(1));
        assert_eq!(open_tasks_remaining("  1 task (0 done, 1 open)"), Some(1));
        assert_eq!(
            open_tasks_remaining("3 tasks (1 done, 1 in progress, 1 open)"),
            Some(2)
        );
        // An unknown segment label must not kill the detection (Claude Code wording additions).
        assert_eq!(open_tasks_remaining("5 tasks (2 done, 3 skipped)"), Some(3));
        // All done (or a corrupt done >= total) must not read as busy.
        assert_eq!(open_tasks_remaining("3 tasks (3 done)"), None);
        assert_eq!(open_tasks_remaining("3 tasks (3 done, 0 open)"), None);
        assert_eq!(open_tasks_remaining("3 tasks (5 done)"), None);
        // The footer owns its whole line: mid-sentence quotes and trailing prose do not match.
        assert_eq!(open_tasks_remaining("status: 15 tasks (2 done) remain"), None);
        assert_eq!(open_tasks_remaining("15 tasks (2 done) remain"), None);
        assert_eq!(open_tasks_remaining("8 tasks (mostly done)"), None);
        assert_eq!(open_tasks_remaining("12 tasks (3 done"), None);
        assert_eq!(open_tasks_remaining("tasks (2 done)"), None);
        assert_eq!(open_tasks_remaining("2 tasksdone (1 done)"), None);
    }

    // The bottom-most footer decides; an all-done footer must not be skipped in favor of a
    // staler open footer above it.
    #[test]
    fn bottom_most_tasks_footer_is_authoritative() {
        assert_eq!(
            open_tasks_remaining("5 tasks (2 done, 3 open)\n3 tasks (3 done)"),
            None
        );
        assert_eq!(
            open_tasks_remaining("3 tasks (3 done)\n5 tasks (2 done, 3 open)"),
            Some(3)
        );
    }

    #[test]
    fn fleet_view_header_below_top_window_is_idle() {
        assert_eq!(
            detect_state(CAP_FLEET_QUOTED_BELOW_TOP_WINDOW, &claude()),
            CockpitTerminalState::Idle
        );
        assert!(fleet_view_counts(CAP_FLEET_QUOTED_BELOW_TOP_WINDOW).is_none());
    }

    #[test]
    fn fleet_view_counts_parses_header_line() {
        let counts = fleet_view_counts(CAP_FLEET_WORKING).expect("header should parse");
        assert_eq!(counts.awaiting_input, 0);
        assert_eq!(counts.working, 1);
        let counts = fleet_view_counts("12 awaiting input · 34 working · 56 completed").unwrap();
        assert_eq!(counts.awaiting_input, 12);
        assert_eq!(counts.working, 34);
        // Only a whitespace-indented header line matches; quotes and bullets do not.
        assert!(fleet_view_counts("  1 awaiting input · 2 working · 3 completed").is_some());
        assert!(fleet_view_counts("- 1 awaiting input · 2 working · 3 completed").is_none());
        assert!(fleet_view_counts("⏺ 1 awaiting input · 2 working · 3 completed").is_none());
        // All three segments are required, with clean boundaries after each word.
        assert!(fleet_view_counts("1 working · 2 completed").is_none());
        assert!(fleet_view_counts("1 awaiting input · 2 working").is_none());
        assert!(fleet_view_counts("1 awaiting inputs · 2 working · 3 completed").is_none());
        assert!(fleet_view_counts("1 awaiting input · 2 workingly · 3 completed").is_none());
        assert!(fleet_view_counts("1 awaiting input · 2 working · 3 completedX").is_none());
        assert!(fleet_view_counts("1 awaiting input · 2 working · 3 completed5").is_none());
        assert!(fleet_view_counts("1 awaiting input · 2 working · 3 completedと表示").is_none());
    }

    #[test]
    fn bg_inline_circle_in_input_box_is_idle() {
        assert_eq!(
            detect_state(CAP_BG_INPUT_BOX, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn bg_heading_but_inline_circle_is_idle() {
        assert_eq!(
            detect_state(CAP_BG_HEADING_BUT_INLINE_CIRCLE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn bg_radio_without_heading_is_idle() {
        assert_eq!(detect_state(CAP_BG_RADIO, &claude()), CockpitTerminalState::Idle);
    }

    #[test]
    fn bg_history_quote_is_idle() {
        assert_eq!(
            detect_state(CAP_BG_HISTORY_QUOTE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn wizard_two_choice_is_waiting_input() {
        assert_eq!(
            detect_state(CAP_WIZARD_TWO_CHOICE, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn wizard_single_choice_is_idle() {
        assert_eq!(
            detect_state(CAP_WIZARD_SINGLE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn wizard_wins_over_spinner() {
        assert_eq!(
            detect_state(CAP_WIZARD_WITH_MARKER, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn numbered_list_without_cursor_is_not_wizard() {
        assert_eq!(
            detect_state(CAP_NUMBERED_LIST_NO_CURSOR, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn no_hint_with_claude_is_idle() {
        assert_eq!(detect_state(CAP_IDLE_PLAIN, &claude()), CockpitTerminalState::Idle);
    }

    #[test]
    fn no_hint_without_claude_is_no_claude() {
        assert_eq!(
            detect_state(CAP_SHELL_ONLY, &no_claude()),
            CockpitTerminalState::NoClaude
        );
    }

    #[test]
    fn empty_capture_with_claude_is_idle() {
        assert_eq!(detect_state("", &claude()), CockpitTerminalState::Idle);
    }

    #[test]
    fn empty_capture_without_claude_is_no_claude() {
        assert_eq!(detect_state("", &no_claude()), CockpitTerminalState::NoClaude);
    }

    #[test]
    fn wizard_wins_over_claude_detection() {
        assert_eq!(
            detect_state(CAP_WIZARD_TWO_CHOICE, &no_claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn wide_idle_is_idle() {
        assert_eq!(detect_state(CAP_IDLE_80, &claude()), CockpitTerminalState::Idle);
    }

    #[test]
    fn wide_wrapped_spinner_tail_is_running() {
        assert_eq!(
            detect_state(CAP_RUN_80_WRAPPED_TAIL, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn wide_wrapped_option_is_waiting_input() {
        assert_eq!(
            detect_state(CAP_WIZARD_80_WRAPPED_OPTION, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn wide_wrap_starting_with_number_stays_waiting_input() {
        assert_eq!(
            detect_state(CAP_WIZARD_80_WRAP_STARTS_WITH_NUMBER, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn wide_old_spinner_quote_out_of_window_is_idle() {
        assert_eq!(
            detect_state(CAP_IDLE_80_WITH_OLD_SPINNER_QUOTE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn wide_bg_full_screen_is_running_bg_agent() {
        assert_eq!(
            detect_state(CAP_BG_80_FULL, &claude()),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn run_marker_is_overridable() {
        let cap = "✻ 走行中 [RUNNING-NOW]\n❯ ";
        assert_eq!(detect_state(cap, &claude()), CockpitTerminalState::Idle);
        assert_eq!(
            detect_state(
                cap,
                &DetectStateOptions {
                    has_claude: true,
                    run_marker: Some("[RUNNING-NOW]"),
                    bg_agent_marker: None,
                }
            ),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn bg_marker_is_overridable() {
        let cap = "  ⏺ main\n  ● general-purpose  作業  1s";
        assert_eq!(detect_state(cap, &claude()), CockpitTerminalState::Idle);
        assert_eq!(
            detect_state(
                cap,
                &DetectStateOptions {
                    has_claude: true,
                    run_marker: None,
                    bg_agent_marker: Some("●"),
                }
            ),
            CockpitTerminalState::RunningBgAgent
        );
    }

    #[test]
    fn empty_marker_falls_back_to_default() {
        assert_eq!(
            detect_state(
                "待機画面",
                &DetectStateOptions {
                    has_claude: true,
                    run_marker: Some(""),
                    bg_agent_marker: Some(""),
                }
            ),
            CockpitTerminalState::Idle
        );
    }

    // ---- isRunning / hasBgAgent / isWizard unit tests ----

    #[test]
    fn is_running_false_without_marker() {
        assert!(!is_running(CAP_IDLE_PLAIN, "(esc to interrupt"));
    }

    #[test]
    fn is_running_true_for_new_ui_live_timer() {
        let m = DEFAULT_RUN_MARKER;
        assert!(is_running(
            "✻ Razzle-dazzling… (8m 10s · ↓ 34.3k tokens)",
            m
        ));
        assert!(is_running("✽ Skedaddling… (1m 58s · ↓ 5.1k tokens)", m));
        assert!(is_running(
            "✢ Whirring… (2m 14s · ↓ 5.5k tokens · thought for 2s)",
            m
        ));
        assert!(is_running("✻ Cogitating… (123s · ↓ 2.3k tokens)", m));
    }

    #[test]
    fn is_running_true_when_spinner_pushed_up_by_pinned_todos() {
        let m = DEFAULT_RUN_MARKER;
        assert!(is_running(CAP_RUN_TODOS_PINNED, m));
        assert!(is_running(CAP_RUN_MANY_TODOS_PINNED, m));
        assert!(is_running(CAP_RUN_EXPANDED_SPINNER_TODOS, m));
    }

    #[test]
    fn is_running_false_for_completed_for_duration_lines() {
        let m = DEFAULT_RUN_MARKER;
        assert!(!is_running("✻ Worked for 5m 42s", m));
        assert!(!is_running("✻ Sautéed for 1m 10s", m));
        assert!(!is_running("✻ Brewed for 1m", m));
    }

    #[test]
    fn is_running_false_for_non_timer_paren_after_ellipsis() {
        assert!(!is_running(
            "⏺ Reading 1 file… (ctrl+o to expand)",
            DEFAULT_RUN_MARKER
        ));
    }

    #[test]
    fn is_running_false_for_ns_without_separator() {
        let m = DEFAULT_RUN_MARKER;
        assert!(!is_running("処理は… (30s で完了しました)", m));
        assert!(!is_running("ログに (30s) と表示された", m));
        assert!(!is_running("完了… (5s)ago", m));
    }

    const CAP_RUN_BARE_TIMER_FOOTER_INTERRUPT: &str = "⏺ 応答\n  ⎿ 結果\n\n✳ Processing… (1m 10s)\n\n───\n❯\n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← 1 agent";
    const CAP_IDLE_INTERRUPT_QUOTED_ABOVE_INPUT: &str = "⏺ footer に esc to interrupt と出る話\n───\n❯\n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";

    #[test]
    fn running_with_bare_timer_and_interrupt_hint_in_footer() {
        assert_eq!(
            detect_state(CAP_RUN_BARE_TIMER_FOOTER_INTERRUPT, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn is_running_true_for_spinner_headed_bare_timer() {
        let m = DEFAULT_RUN_MARKER;
        assert!(is_running("✳ Processing… (1m 10s)", m));
        assert!(is_running("✻ Cogitating… (5s)", m));
        assert!(is_running("✶ Thinking… (1h 2m 3s)", m));
        assert!(is_running("· Razzle-dazzling… (12s)", m));
        assert!(is_running("✻ Compacting conversation… (1m 10s)", m));
    }

    #[test]
    fn is_running_false_for_bare_timer_without_spinner_head() {
        let m = DEFAULT_RUN_MARKER;
        assert!(!is_running("⏺ Processing… (1m 10s)", m));
        assert!(!is_running("  ログを見ると Processing… (1m 10s) と出ていた", m));
        assert!(!is_running("* Retrying… (30s)", m));
        assert!(!is_running("✻ Noting… the log said Done… (30s)", m));
    }

    const CAP_FOOTER_INTERRUPT_ONLY: &str = "⏺ 応答\n───\n❯\n───\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← 1 agent";

    #[test]
    fn interrupt_hint_in_footer_is_running_while_claude_is_in_the_pane() {
        assert_eq!(
            detect_state(CAP_FOOTER_INTERRUPT_ONLY, &claude()),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn interrupt_hint_on_a_shell_last_line_is_not_running() {
        let shell = DetectStateOptions {
            has_claude: false,
            run_marker: None,
            bg_agent_marker: None,
        };
        assert_eq!(
            detect_state("$ tail -f app.log\nhit esc to interrupt", &shell),
            CockpitTerminalState::NoClaude
        );
    }

    #[test]
    fn interrupt_hint_quoted_above_input_box_is_idle() {
        assert_eq!(
            detect_state(CAP_IDLE_INTERRUPT_QUOTED_ABOVE_INPUT, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn has_bg_agent_requires_line_start_and_trailing_space() {
        assert!(!has_bg_agent("  ⏺ main\n  ◯x詰めた行", "◯"));
        assert!(has_bg_agent("  ⏺ main\n  ◯ x", "◯"));
    }

    // ---- is_limit_reached (limit banner detection) ----

    const CAP_LIMIT: &str = "⏺ 直前の応答\n✗ Claude usage limit reached · /upgrade to increase your limit\n╭───╮\n│ ❯ │\n╰───╯";
    const CAP_LIMIT_RETRY: &str = "✳ Session limit reached  Retrying in 20m (6:30pm) · attempt 1/15\n╭───╮\n│ ❯ │\n╰───╯";
    const CAP_LIMIT_HISTORY_QUOTE: &str =
        "過去ログ: Claude usage limit reached の話\n1行\n2行\n3行\n4行\n5行\n6行\n7行\n8行";
    const CAP_RUN_WITH_USAGE_STATUS: &str = "✻ Razzle-dazzling… (8m 10s · ↓ 34.3k tokens)\n───\n❯\n───\n  15% usage/5h(-13m) | 46% usage/week";

    #[test]
    fn limit_reached_detects_lockout_banner() {
        assert!(is_limit_reached(CAP_LIMIT, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_detects_session_retry_banner() {
        assert!(is_limit_reached(CAP_LIMIT_RETRY, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_is_case_insensitive() {
        assert!(is_limit_reached(
            "✗ Claude Usage Limit Reached",
            DEFAULT_LIMIT_MARKERS
        ));
    }

    #[test]
    fn limit_reached_ignores_history_quote_outside_bottom_window() {
        assert!(!is_limit_reached(
            CAP_LIMIT_HISTORY_QUOTE,
            DEFAULT_LIMIT_MARKERS
        ));
    }

    #[test]
    fn limit_reached_ignores_quoted_marker_mid_line_in_bottom_window() {
        let cap = "⏺ 出力\n  \"limitReached\": \"Usage limit reached\",\n  the phrase Session limit reached appears quoted\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_false_for_usage_percent_status_line() {
        assert!(!is_limit_reached(
            CAP_RUN_WITH_USAGE_STATUS,
            DEFAULT_LIMIT_MARKERS
        ));
    }

    #[test]
    fn limit_reached_empty_markers_never_match() {
        assert!(!is_limit_reached(CAP_LIMIT, &[]));
        assert!(!is_limit_reached(CAP_LIMIT, &[""]));
    }

    #[test]
    fn limit_reached_marker_is_overridable_with_line_head_semantics() {
        let cap = "RATE_CAP_HIT · resets 3am\n───\n❯\n───";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
        assert!(is_limit_reached(cap, &["rate_cap_hit"]));
        assert!(!is_limit_reached(
            "quoted \"RATE_CAP_HIT\" mid line",
            &["rate_cap_hit"]
        ));
    }

    #[test]
    fn limit_reached_ignores_quoted_marker_in_bottom_window() {
        let cap = "⏺ Bash(cat en.json)\n  \"limitReached\": \"Usage limit reached\",\n… +96 lines (ctrl+o to expand)\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_ignores_source_code_shown_on_screen() {
        let cap = "⏺ Bash(rg DEFAULT_LIMIT_MARKER)\n33:pub const DEFAULT_LIMIT_MARKER: &str = \"claude usage limit reached\";\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_ignores_bullet_prose_citing_the_phrase() {
        let cap = "⏺ 説明\n- Claude usage limit reached means the 5-hour window is exhausted\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_ignores_response_bullet_prose_starting_with_the_phrase() {
        let cap = "⏺ Claude usage limit reached is the message shown when the window is exhausted\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(!is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_detects_box_framed_banner() {
        let cap = "⏺ 直前の応答\n│ ✗ Claude usage limit reached · /upgrade │\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    #[test]
    fn limit_reached_detects_result_line_render() {
        let cap = "⏺ 応答\n⎿  Claude usage limit reached. Your limit will reset at 7pm (Asia/Tokyo).\n╭───╮\n│ ❯ │\n╰───╯";
        assert!(is_limit_reached(cap, DEFAULT_LIMIT_MARKERS));
    }

    // ---- is_menu_open (Claude Code menu/overlay detection) ----

    #[test]
    fn menu_open_detects_marker_at_indented_line_head() {
        let cap = "\n   Select login method\n   1. Claude account\n   2. Anthropic Console\n";
        assert!(is_menu_open(cap, DEFAULT_MENU_MARKERS));
    }

    #[test]
    fn menu_open_detects_marker_behind_box_border() {
        assert!(is_menu_open("│ Claude Code Status         │", DEFAULT_MENU_MARKERS));
    }

    #[test]
    fn menu_open_ignores_failure_glyph_prefixed_line() {
        assert!(!is_menu_open(
            "✗ Claude Code Status check failed",
            DEFAULT_MENU_MARKERS
        ));
    }

    #[test]
    fn menu_open_is_case_insensitive() {
        assert!(is_menu_open("  claude code status", DEFAULT_MENU_MARKERS));
    }

    #[test]
    fn menu_open_false_for_marker_quoted_mid_sentence_in_body() {
        let cap = "⏺ Run /model to open the Select Model menu\n───\n❯\n───";
        assert!(!is_menu_open(cap, DEFAULT_MENU_MARKERS));
    }

    #[test]
    fn menu_open_false_for_ordinary_conversation() {
        let cap = "⏺ 完了しました。\n╭───╮\n│ ❯ │\n╰───╯\n  ? for shortcuts";
        assert!(!is_menu_open(cap, DEFAULT_MENU_MARKERS));
    }

    #[test]
    fn menu_open_empty_marker_list_never_matches() {
        assert!(!is_menu_open("Select login method", &[]));
    }

    #[test]
    fn menu_open_ignores_empty_markers_in_the_list() {
        assert!(!is_menu_open("Select login method", &[""]));
    }

    #[test]
    fn menu_open_markers_are_overridable() {
        let cap = "│ CUSTOM MENU OPEN │";
        assert!(!is_menu_open(cap, DEFAULT_MENU_MARKERS));
        assert!(is_menu_open(cap, &["CUSTOM MENU OPEN"]));
    }

    // ---- has_api_error (a turn that ended on an API error) ----

    const CAP_API_ERROR: &str = "❯ 他にも広げて\n\n⏺ API Error: Your computer went to sleep mid-response. The response above may be incomplete.\n\n✻ Sautéed for 5m 19s · done 4:54 PM\n\n───\n❯ \n───\n  ? for shortcuts";

    #[test]
    fn api_error_detects_bulleted_error_line_at_the_bottom() {
        assert!(has_api_error(CAP_API_ERROR));
    }

    #[test]
    fn api_error_detected_above_a_pinned_todo_list() {
        let cap = "⏺ API Error: Request timed out.\n\n  5 tasks (2 done, 3 open)\n  ✔ one\n  ✔ two\n  □ three\n  □ four\n  □ five\n───\n❯ \n───\n  ? for shortcuts";
        assert!(has_api_error(cap));
    }

    #[test]
    fn api_error_detects_parenthesized_render() {
        assert!(has_api_error("● API Error (Connection error.)\n───\n❯\n───"));
    }

    #[test]
    fn api_error_is_case_insensitive() {
        assert!(has_api_error("⏺ api error: Request timed out.\n───\n❯\n───"));
    }

    #[test]
    fn api_error_false_for_phrase_quoted_mid_sentence() {
        let cap = "⏺ The log shows an API Error: 529 from yesterday.\n───\n❯\n───";
        assert!(!has_api_error(cap));
    }

    #[test]
    fn api_error_false_for_phrase_wrapped_onto_a_continuation_line() {
        let cap = "⏺ The frontend is showing an\n  API Error: 401 because the token expired.\n───\n❯\n───";
        assert!(!has_api_error(cap));
    }

    #[test]
    fn api_error_false_for_a_reply_that_merely_starts_with_the_words() {
        let cap = "⏺ API errors are retried by the client with backoff.\n───\n❯\n───";
        assert!(!has_api_error(cap));
    }

    #[test]
    fn api_error_false_for_tool_output_or_a_pasted_prompt() {
        let tool = "⏺ Bash(curl localhost:3000/health)\n  ⎿  API Error: upstream unavailable\n───\n❯\n───";
        let pasted = "❯ fix this:\n  API Error: 401 Unauthorized\n───\n❯\n───";
        assert!(!has_api_error(tool));
        assert!(!has_api_error(pasted));
    }

    #[test]
    fn api_error_false_once_a_short_retry_replies_within_the_window() {
        let cap = "⏺ API Error: Request timed out.\n\n✻ Worked for 12s\n\n❯ continue\n\n⏺ Done.\n\n───\n❯ \n───\n  ? for shortcuts";
        assert!(!has_api_error(cap));
    }

    #[test]
    fn api_error_false_once_a_later_turn_pushes_it_out_of_the_bottom_window() {
        let later = "\n❯ retry\n  1\n  2\n  3\n  4\n  5\n───\n❯\n───";
        assert!(!has_api_error(&format!("{CAP_API_ERROR}{later}")));
    }

    #[test]
    fn api_error_false_for_ordinary_conversation() {
        let cap = "⏺ 完了しました。\n╭───╮\n│ ❯ │\n╰───╯\n  ? for shortcuts";
        assert!(!has_api_error(cap));
    }

    #[test]
    fn is_wizard_counts_cursor_line_itself() {
        assert!(is_wizard("❯ 1. Yes\n  2. No"));
    }

    // A regression for the whitespace test aligned with JS's \s (the two points where it differs from Rust's default is_whitespace).
    #[test]
    fn js_whitespace_bom_is_space_nel_is_not() {
        // BOM (U+FEFF) is JS's \s -> treated as whitespace. It skips over the char right after ❯ as whitespace and reaches "1.".
        assert!(is_wizard("❯\u{FEFF}1. Yes\n  2. No"));
        assert!(has_bg_agent("  ⏺ main\n\u{FEFF}◯ x", "◯"));
        // NEL (U+0085) is not JS's \s -> treated as non-whitespace. The char right after ❯ is not a digit, so it does not match.
        assert!(!is_wizard("❯\u{0085}1. Yes\n  2. No"));
        assert!(!has_bg_agent("  ⏺ main\n\u{0085}◯ x", "◯"));
        // A line with only a BOM is treated as blank (the /\S/ equivalent is false), and a line with only a NEL is treated as non-empty.
        assert!(!has_non_whitespace("\u{FEFF}"));
        assert!(has_non_whitespace("\u{0085}"));
    }

    // ---- fallbackState ----

    fn user(interrupted: bool) -> TranscriptEvent {
        TranscriptEvent {
            kind: TranscriptKind::User,
            interrupted,
        }
    }

    #[test]
    fn fallback_user_fresh_is_running() {
        assert_eq!(
            fallback_state(Some(&user(false)), Some(5.0), 2.0),
            CockpitTerminalState::Running
        );
    }

    #[test]
    fn fallback_interrupted_user_is_idle() {
        assert_eq!(
            fallback_state(Some(&user(true)), Some(5.0), 2.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_stale_user_is_idle() {
        assert_eq!(
            fallback_state(Some(&user(false)), Some(120.0), 2.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_assistant_is_idle() {
        let ev = TranscriptEvent {
            kind: TranscriptKind::Assistant,
            interrupted: false,
        };
        assert_eq!(
            fallback_state(Some(&ev), Some(5.0), 2.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_no_event_is_idle() {
        assert_eq!(fallback_state(None, Some(5.0), 2.0), CockpitTerminalState::Idle);
    }

    #[test]
    fn fallback_unknown_mtime_is_idle() {
        assert_eq!(
            fallback_state(Some(&user(false)), None, 2.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_freshness_boundary_poll_2() {
        assert_eq!(
            fallback_state(Some(&user(false)), Some(30.0), 2.0),
            CockpitTerminalState::Running
        );
        assert_eq!(
            fallback_state(Some(&user(false)), Some(31.0), 2.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_freshness_boundary_poll_20() {
        assert_eq!(
            fallback_state(Some(&user(false)), Some(40.0), 20.0),
            CockpitTerminalState::Running
        );
        assert_eq!(
            fallback_state(Some(&user(false)), Some(41.0), 20.0),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn fallback_invalid_poll_defaults_to_2() {
        assert_eq!(
            fallback_state(Some(&user(false)), Some(30.0), 0.0),
            CockpitTerminalState::Running
        );
        assert_eq!(
            fallback_state(Some(&user(false)), Some(31.0), -1.0),
            CockpitTerminalState::Idle
        );
        assert_eq!(
            fallback_state(Some(&user(false)), Some(30.0), f64::NAN),
            CockpitTerminalState::Running
        );
    }

    // ---- apply_jsonl_fallback (fallback chained onto a hint-less scrape) ----

    #[test]
    fn jsonl_fallback_rescues_idle_and_watching_to_running_on_fresh_user_event() {
        for s in [CockpitTerminalState::Idle, CockpitTerminalState::Watching] {
            assert_eq!(
                apply_jsonl_fallback(s, Some(&user(false)), Some(5.0), 2.0),
                CockpitTerminalState::Running
            );
        }
    }

    #[test]
    fn jsonl_fallback_keeps_the_scrape_otherwise() {
        for s in [CockpitTerminalState::Idle, CockpitTerminalState::Watching] {
            assert_eq!(apply_jsonl_fallback(s, Some(&user(false)), Some(120.0), 2.0), s);
            assert_eq!(apply_jsonl_fallback(s, Some(&user(true)), Some(5.0), 2.0), s);
            assert_eq!(apply_jsonl_fallback(s, None, Some(5.0), 2.0), s);
            assert_eq!(apply_jsonl_fallback(s, Some(&user(false)), None, 2.0), s);
        }
    }

    // ---- apply_loop_pending (pending self-paced /loop wakeup keeps a session off "completed") ----

    #[test]
    fn loop_pending_promotes_idle_to_watching() {
        assert_eq!(
            apply_loop_pending(CockpitTerminalState::Idle, true),
            CockpitTerminalState::Watching
        );
    }

    #[test]
    fn loop_pending_false_keeps_idle() {
        assert_eq!(
            apply_loop_pending(CockpitTerminalState::Idle, false),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn loop_pending_never_downgrades_a_busy_scrape() {
        for s in [
            CockpitTerminalState::Running,
            CockpitTerminalState::RunningBgAgent,
            CockpitTerminalState::WaitingInput,
            CockpitTerminalState::Watching,
            CockpitTerminalState::NoClaude,
        ] {
            assert_eq!(apply_loop_pending(s, true), s);
        }
    }

    // ---- subagents counting ----

    #[test]
    fn subagent_fresh_within_sec_is_max_of_double_poll_and_30() {
        assert_eq!(subagent_fresh_within_sec(2.0), 30.0);
        assert_eq!(subagent_fresh_within_sec(20.0), 40.0);
    }

    #[test]
    fn subagent_fresh_within_sec_falls_back_to_2_on_invalid_poll() {
        assert_eq!(subagent_fresh_within_sec(0.0), 30.0);
        assert_eq!(subagent_fresh_within_sec(-1.0), 30.0);
        assert_eq!(subagent_fresh_within_sec(f64::NAN), 30.0);
    }

    #[test]
    fn count_running_subagents_counts_fresh_within_threshold() {
        assert_eq!(count_running_subagents(&[1.0, 5.0, 29.0, 30.0], 30.0), 4);
        assert_eq!(count_running_subagents(&[31.0, 60.0, 120.0], 30.0), 0);
    }

    #[test]
    fn count_running_subagents_boundary_is_inclusive() {
        assert_eq!(count_running_subagents(&[30.0, 31.0], 30.0), 1);
    }

    #[test]
    fn count_running_subagents_counts_all_fresh_regardless_of_depth() {
        assert_eq!(
            count_running_subagents(&[2.0, 3.0, 4.0, 100.0, 5.0], 30.0),
            4
        );
    }

    #[test]
    fn count_running_subagents_empty_is_zero() {
        assert_eq!(count_running_subagents(&[], 30.0), 0);
    }

    // -- scraped tray vs. recorded subagent stops --

    fn transcripts(entries: &[(&str, f64)]) -> Vec<SubagentTranscript> {
        entries
            .iter()
            .map(|(agent_id, age_sec)| SubagentTranscript {
                agent_id: (*agent_id).to_string(),
                age_sec: *age_sec,
            })
            .collect()
    }

    /// Agents that reported stopping, each with how long ago. A stop older than the transcript's own
    /// age came before that transcript's last write.
    fn stopped(entries: &[(&str, f64)]) -> std::collections::HashMap<String, f64> {
        entries
            .iter()
            .map(|(agent_id, age_sec)| ((*agent_id).to_string(), *age_sec))
            .collect()
    }

    #[test]
    fn tray_stands_while_an_agent_has_not_reported_stopping() {
        let t = transcripts(&[("a1", 120.0)]);
        assert!(!all_subagents_stopped(&t, &stopped(&[])));
    }

    #[test]
    fn tray_is_released_once_every_agent_has_reported_stopping() {
        let t = transcripts(&[("a1", 120.0), ("a2", 200.0)]);
        assert!(all_subagents_stopped(
            &t,
            &stopped(&[("a1", 120.0), ("a2", 200.0)])
        ));
    }

    /// The case this exists for: one agent finished while the other is mid-tool-call and has not
    /// written for minutes.
    #[test]
    fn one_stop_does_not_release_a_tray_two_agents_drew() {
        let t = transcripts(&[("a1", 120.0), ("a2", 130.0)]);
        assert!(!all_subagents_stopped(&t, &stopped(&[("a1", 120.0)])));
    }

    /// Matching by name, not by number: one agent's stop cannot stand in for another's.
    #[test]
    fn a_stop_from_one_agent_does_not_cover_another() {
        let t = transcripts(&[("live", 120.0), ("finished", 900.0)]);
        assert!(!all_subagents_stopped(&t, &stopped(&[("finished", 900.0)])));
    }

    /// A stop from an agent that never wrote a transcript cannot release anything either.
    #[test]
    fn a_stop_without_a_transcript_does_not_cover_a_live_agent() {
        let t = transcripts(&[("live", 120.0)]);
        assert!(!all_subagents_stopped(&t, &stopped(&[("never-wrote", 10.0)])));
    }

    #[test]
    fn tray_stands_with_no_transcript_to_account_for() {
        assert!(!all_subagents_stopped(&[], &stopped(&[("a1", 10.0)])));
    }

    /// An agent sent back to work by another `SubagentStop` hook writes again after the stop zashiki
    /// recorded, and its tray must not come down on the strength of that stop.
    #[test]
    fn a_stop_the_agent_outlived_does_not_release_the_tray() {
        let t = transcripts(&[("a1", 40.0)]);
        assert!(!all_subagents_stopped(&t, &stopped(&[("a1", 600.0)])));
    }

    /// The closing line of a transcript can land either side of the hook, within a second.
    #[test]
    fn the_stop_and_the_closing_line_may_arrive_in_either_order() {
        let t = transcripts(&[("a1", 120.0)]);
        assert!(all_subagents_stopped(&t, &stopped(&[("a1", 121.0)])));
        assert!(!all_subagents_stopped(&t, &stopped(&[("a1", 122.0)])));
    }

    /// However long a transcript has been silent, its own stop is all that releases it: silence is
    /// what a long tool call and a finished agent have in common.
    #[test]
    fn silence_alone_never_releases_a_transcript() {
        let day_old = transcripts(&[("a1", 86400.0)]);
        assert!(!all_subagents_stopped(&day_old, &stopped(&[])));
        assert!(all_subagents_stopped(&day_old, &stopped(&[("a1", 86400.0)])));
    }

    // -- startup grace --

    #[test]
    fn startup_grace_polls_scales_and_floors_at_one() {
        // STARTUP_GRACE_SEC(20) divided by poll, rounded up.
        assert_eq!(startup_grace_polls(2.0), 10);
        assert_eq!(startup_grace_polls(20.0), 1);
        // ceil(20/3)=7.
        assert_eq!(startup_grace_polls(3.0), 7);
        // Even for a long poll, grant at least 1 poll of grace.
        assert_eq!(startup_grace_polls(100.0), 1);
        // An invalid poll falls to the default 2 seconds (ceil(20/2)=10).
        assert_eq!(startup_grace_polls(0.0), 10);
        assert_eq!(startup_grace_polls(-1.0), 10);
    }

    #[test]
    fn startup_grace_maps_early_no_claude_to_starting() {
        // Within the grace (from the first poll to the boundary) is Starting.
        assert_eq!(
            apply_startup_grace(CockpitTerminalState::NoClaude, 1, 3),
            CockpitTerminalState::Starting
        );
        assert_eq!(
            apply_startup_grace(CockpitTerminalState::NoClaude, 3, 3),
            CockpitTerminalState::Starting
        );
        // Exceeding the grace is finalized as NoClaude (does not hide a resume failure).
        assert_eq!(
            apply_startup_grace(CockpitTerminalState::NoClaude, 4, 3),
            CockpitTerminalState::NoClaude
        );
    }

    #[test]
    fn startup_grace_leaves_non_no_claude_states_untouched() {
        for s in [
            CockpitTerminalState::Running,
            CockpitTerminalState::RunningBgAgent,
            CockpitTerminalState::Idle,
            CockpitTerminalState::Watching,
            CockpitTerminalState::WaitingInput,
            CockpitTerminalState::Unknown,
        ] {
            assert_eq!(apply_startup_grace(s, 1, 3), s);
        }
    }

    // ---- is_wizard bottom-anchored (phantom-bell fix) ----

    // Wizard-like text quoted in the history body, with the live idle input box below it. A
    // whole-capture scan misfires as waiting_input; anchoring on the bottom-most `❯` (the bare input
    // prompt) does not.
    const CAP_WIZARD_HISTORY_QUOTE_THEN_IDLE: &str = "過去ログ: ❯ 1. Yes\n  2. No\n⏺ 承知しました。\n╭───╮\n│ ❯ │\n╰───╯\n  ? for shortcuts";

    // A tall 5-option prompt whose selected `❯ 1.` cursor sits far above the bottom (wrapped options +
    // a footer). A fixed bottom-line window would push the cursor out and drop the bell.
    const CAP_WIZARD_TALL_CURSOR_ABOVE_WINDOW: &str = "Do you want to proceed?\n❯ 1. Yes\n  2. Option two wraps to a\n     continuation line\n  3. Option three wraps to a\n     continuation line\n  4. Option four wraps to a\n     continuation line\n  5. No, and tell Claude what to do differently (esc)\n  ? for shortcuts";

    // A running session whose output happens to quote a numbered choice, with the input box (running
    // spinner keeps it) as the bottom-most `❯`.
    const CAP_RUN_WITH_QUOTED_CHOICE: &str = "⏺ 例: ❯ 1. Yes\n  2. No のような選択肢\n✻ Simmering… (esc to interrupt · ctrl+t)\n╭───╮\n│ ❯ │\n╰───╯";

    #[test]
    fn wizard_quoted_in_history_is_not_waiting_input() {
        assert!(!is_wizard(CAP_WIZARD_HISTORY_QUOTE_THEN_IDLE));
        assert_eq!(
            detect_state(CAP_WIZARD_HISTORY_QUOTE_THEN_IDLE, &claude()),
            CockpitTerminalState::Idle
        );
    }

    #[test]
    fn wizard_still_detected_when_choices_sit_at_the_bottom() {
        assert!(is_wizard(CAP_WIZARD_WITH_MARKER));
        assert!(is_wizard(CAP_WIZARD_80_WRAPPED_OPTION));
    }

    #[test]
    fn wizard_detected_when_cursor_pushed_far_above_the_bottom() {
        assert!(is_wizard(CAP_WIZARD_TALL_CURSOR_ABOVE_WINDOW));
        assert_eq!(
            detect_state(CAP_WIZARD_TALL_CURSOR_ABOVE_WINDOW, &claude()),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn quoted_choice_above_the_input_box_is_not_waiting_input() {
        assert!(!is_wizard(CAP_RUN_WITH_QUOTED_CHOICE));
        assert_eq!(
            detect_state(CAP_RUN_WITH_QUOTED_CHOICE, &claude()),
            CockpitTerminalState::Running
        );
    }

    // ---- resolve_state (event-authoritative arbitration) ----

    #[test]
    fn hook_event_fresh_within_sec_matches_shared_rule() {
        assert_eq!(hook_event_fresh_within_sec(2.0), 30.0);
        assert_eq!(hook_event_fresh_within_sec(20.0), 40.0);
        assert_eq!(hook_event_fresh_within_sec(0.0), 30.0);
    }

    #[test]
    fn resolve_without_event_is_scrape() {
        for s in [
            CockpitTerminalState::Idle,
            CockpitTerminalState::Watching,
            CockpitTerminalState::Running,
            CockpitTerminalState::RunningBgAgent,
            CockpitTerminalState::WaitingInput,
        ] {
            assert_eq!(resolve_state(s, None, true, true), s);
        }
    }

    #[test]
    fn resolve_stale_event_is_scrape() {
        assert_eq!(
            resolve_state(CockpitTerminalState::Idle, Some(HookEvent::Waiting), false, true),
            CockpitTerminalState::Idle
        );
        assert_eq!(
            resolve_state(CockpitTerminalState::WaitingInput, Some(HookEvent::Done), false, true),
            CockpitTerminalState::WaitingInput
        );
    }

    #[test]
    fn resolve_fresh_waiting_promotes_to_bell() {
        for s in [
            CockpitTerminalState::Idle,
            CockpitTerminalState::Watching,
            CockpitTerminalState::Running,
            CockpitTerminalState::RunningBgAgent,
        ] {
            assert_eq!(
                resolve_state(s, Some(HookEvent::Waiting), true, true),
                CockpitTerminalState::WaitingInput
            );
        }
    }

    #[test]
    fn resolve_fresh_done_clears_phantom_bell_to_idle() {
        assert_eq!(
            resolve_state(CockpitTerminalState::WaitingInput, Some(HookEvent::Done), true, true),
            CockpitTerminalState::Idle
        );
    }

    // The Stop hook only says the turn ended; it must not flip a watching scrape (open tasks
    // still on screen) to idle.
    #[test]
    fn resolve_fresh_done_keeps_watching() {
        assert_eq!(
            resolve_state(CockpitTerminalState::Watching, Some(HookEvent::Done), true, true),
            CockpitTerminalState::Watching
        );
    }

    #[test]
    fn resolve_fresh_prompt_or_tool_clears_phantom_bell_to_running() {
        for ev in [HookEvent::Prompt, HookEvent::Tool] {
            assert_eq!(
                resolve_state(CockpitTerminalState::WaitingInput, Some(ev), true, true),
                CockpitTerminalState::Running
            );
        }
    }

    #[test]
    fn resolve_non_waiting_events_leave_a_non_bell_scrape_untouched() {
        // done/prompt/tool clear only a phantom bell; a scrape that is not WaitingInput is kept as-is.
        for ev in [HookEvent::Done, HookEvent::Prompt, HookEvent::Tool] {
            assert_eq!(
                resolve_state(CockpitTerminalState::Running, Some(ev), true, true),
                CockpitTerminalState::Running
            );
            assert_eq!(
                resolve_state(CockpitTerminalState::RunningBgAgent, Some(ev), true, true),
                CockpitTerminalState::RunningBgAgent
            );
            assert_eq!(
                resolve_state(CockpitTerminalState::Watching, Some(ev), true, true),
                CockpitTerminalState::Watching
            );
        }
    }

    #[test]
    fn resolve_without_claude_preserves_process_truth() {
        for s in [CockpitTerminalState::NoClaude, CockpitTerminalState::Starting] {
            assert_eq!(resolve_state(s, Some(HookEvent::Waiting), true, false), s);
        }
    }
}

