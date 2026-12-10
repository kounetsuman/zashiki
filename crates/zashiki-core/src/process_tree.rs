//! Parsing of ps output and tree traversal for the claude sid.
//! Running ps is the responsibility of server/infra. This module handles only the ps output string and the tree traversal.

use std::collections::{HashMap, HashSet, VecDeque};

/// Whether this has UUID shape (`8-4-4-4-12` hex with dashes at fixed positions).
fn is_uuid_shape(b: &[u8]) -> bool {
    if b.len() != 36 {
        return false;
    }
    for (i, &c) in b.iter().enumerate() {
        match i {
            8 | 13 | 18 | 23 => {
                if c != b'-' {
                    return false;
                }
            }
            _ => {
                if !c.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    true
}

/// If the start is a UUID, return the 36 characters (trailing characters don't matter).
fn take_uuid_prefix(s: &str) -> Option<&str> {
    let b = s.as_bytes();
    // If the first 36 bytes have UUID shape they're all ASCII, so `s[..36]` is on a char boundary.
    if b.len() >= 36 && is_uuid_shape(&b[..36]) {
        Some(&s[..36])
    } else {
        None
    }
}

/// Read the session id from claude's launch arguments (the UUID following `--session-id` / `--resume` / `-r`,
/// lowercased; None if absent). Follows `(?:--session-id|--resume|-r) +<UUID>`, preferring the first
/// `--session-id` over the first `--resume` / `-r`: a fork (`--resume <source> --fork-session --session-id <own>`)
/// runs as `<own>`.
pub fn sid_from_args(args: &str) -> Option<String> {
    // The `-r` inside `--resume` is followed by `esume`, so `--resume` and `-r` never both match at one position.
    let mut first_resume = None;
    for (i, _) in args.char_indices() {
        let rest = &args[i..];
        if let Some(uuid) = uuid_after_flag(rest, "--session-id") {
            return Some(uuid.to_ascii_lowercase());
        }
        if first_resume.is_none() {
            first_resume = uuid_after_flag(rest, "--resume").or_else(|| uuid_after_flag(rest, "-r"));
        }
    }
    first_resume.map(|uuid| uuid.to_ascii_lowercase())
}

/// The UUID in `<flag> +<UUID>` at the start of `s`.
fn uuid_after_flag<'a>(s: &'a str, flag: &str) -> Option<&'a str> {
    let after = s.strip_prefix(flag)?;
    let trimmed = after.trim_start_matches(' ');
    // ` +` (one or more spaces): at least one must have been consumed.
    if trimmed.len() == after.len() {
        return None;
    }
    take_uuid_prefix(trimmed)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    pub pid: i64,
    pub ppid: i64,
    pub args: String,
}

/// Read the leading run of ASCII digits as an i64 and return the remainder (None if absent).
fn take_digits(s: &str) -> Option<(i64, &str)> {
    let end = s
        .char_indices()
        .take_while(|(_, c)| c.is_ascii_digit())
        .map(|(i, c)| i + c.len_utf8())
        .last();
    let end = end?;
    let (digits, rest) = s.split_at(end);
    digits.parse::<i64>().ok().map(|n| (n, rest))
}

/// Parse the output of `ps -Aww -o pid=,ppid=,args=` (skipping malformed lines).
/// Each valid line matches `^\s*(\d+)\s+(\d+)\s+(.*)$`.
pub fn parse_ps_snapshot(ps_output: &str) -> Vec<ProcessEntry> {
    let mut entries = Vec::new();
    for line in ps_output.split('\n') {
        // ^\s*
        let s = line.trim_start();
        // (\d+)
        let Some((pid, rest)) = take_digits(s) else {
            continue;
        };
        // \s+
        let rest_t = rest.trim_start();
        if rest_t.len() == rest.len() {
            continue;
        }
        // (\d+)
        let Some((ppid, rest2)) = take_digits(rest_t) else {
            continue;
        };
        // \s+
        let rest2_t = rest2.trim_start();
        if rest2_t.len() == rest2.len() {
            continue;
        }
        // (.*)$ — preserve internal whitespace
        entries.push(ProcessEntry {
            pid,
            ppid,
            args: rest2_t.to_string(),
        });
    }
    entries
}

pub struct ProcessMaps {
    /// pid -> sid for claude processes (only those whose arguments contain a UUID).
    pub pid_to_sid: HashMap<i64, String>,
    /// ppid -> list of child pids (in order of appearance).
    pub children_of: HashMap<i64, Vec<i64>>,
    /// pids of running vitest processes (classified by `is_vitest`).
    pub vitest_pids: HashSet<i64>,
    /// pids of claude itself (classified by `is_claude_command`), as opposed to a shell launching it.
    pub claude_pids: HashSet<i64>,
    /// pid -> ppid.
    pub parent_of: HashMap<i64, i64>,
    /// pids of the shells Claude Code runs a Bash or Monitor command in (classified by `is_tool_shell`).
    pub tool_shell_pids: HashSet<i64>,
}

impl ProcessMaps {
    /// Whether a claude process for this sid exists anywhere in the snapshot. Unlike `find_sid_in_tree`
    /// (which walks down from one pane pid), it answers "is this session's claude alive?" even when the
    /// pane pid no longer reaches it.
    pub fn has_sid(&self, sid: &str) -> bool {
        self.pid_to_sid.values().any(|s| s == sid)
    }

    /// The claude launched with this sid, found anywhere in the snapshot (see [`Self::has_sid`]).
    pub fn claude_pid_with_sid(&self, sid: &str) -> Option<i64> {
        self.pid_to_sid
            .iter()
            .find(|(pid, s)| s.as_str() == sid && self.claude_pids.contains(pid))
            .map(|(pid, _)| *pid)
    }
}

/// Whether a ps `args` string is a running vitest *runner* process — the test-runner binary or its
/// entry module, not a worker thread and not a mere mention. A bare `vitest` counts only as the
/// command (the first token, e.g. a global install running `vitest run`); otherwise a token must be
/// a path whose basename is the vitest binary/entry (`…/.bin/vitest`, `…/vitest.mjs`). This rejects a
/// word argument (`rg vitest`), a config path (`vitest.config.ts`), and an editor/grep opening a file
/// inside the vitest package (`nvim …/node_modules/vitest/dist/index.js`). Pool workers run under a
/// generic `tinypool` entry indistinguishable from other uses, so they are not counted; the runner
/// process is the durable per-invocation signal (one per concurrent `vitest run`).
pub fn is_vitest(args: &str) -> bool {
    let mut tokens = args.split_whitespace();
    if let Some(first) = tokens.next() {
        if first == "vitest" || is_vitest_path(first) {
            return true;
        }
    }
    tokens.any(is_vitest_path)
}

fn is_vitest_path(token: &str) -> bool {
    if !token.contains('/') {
        return false;
    }
    let base = token.rsplit('/').next().unwrap_or(token);
    base == "vitest" || base == "vitest.mjs"
}

/// Whether a ps `args` string is claude itself: its command, or the script a `node` command runs, is
/// named `claude`. A shell whose command line merely launches claude (`zsh -lc claude …`) is not.
pub fn is_claude_command(args: &str) -> bool {
    let mut tokens = args.split_whitespace();
    let is_claude = |token: &str| token.rsplit('/').next() == Some("claude");
    match tokens.next() {
        Some(first) if is_claude(first) => true,
        Some(first) if first.rsplit('/').next() == Some("node") => tokens.next().is_some_and(is_claude),
        _ => false,
    }
}

/// Whether a ps `args` string is the shell Claude Code wraps a Bash or Monitor command in, which
/// sources a `shell-snapshots/snapshot-*` file before running the command.
pub fn is_tool_shell(args: &str) -> bool {
    args.contains("/shell-snapshots/snapshot-")
}

/// Build the sid map and the parent-child map from a ps snapshot (non-claude processes are not added to the sid map).
pub fn build_process_maps(entries: &[ProcessEntry]) -> ProcessMaps {
    let mut pid_to_sid = HashMap::new();
    let mut children_of: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut vitest_pids = HashSet::new();
    let mut claude_pids = HashSet::new();
    let mut parent_of = HashMap::new();
    let mut tool_shell_pids = HashSet::new();
    for e in entries {
        if is_claude_command(&e.args) {
            claude_pids.insert(e.pid);
        }
        parent_of.insert(e.pid, e.ppid);
        // case-insensitive match of `claude` in args
        if e.args.to_lowercase().contains("claude") {
            if let Some(sid) = sid_from_args(&e.args) {
                pid_to_sid.insert(e.pid, sid);
            }
        }
        if is_vitest(&e.args) {
            vitest_pids.insert(e.pid);
        }
        if is_tool_shell(&e.args) {
            tool_shell_pids.insert(e.pid);
        }
        children_of.entry(e.ppid).or_default().push(e.pid);
    }
    ProcessMaps {
        pid_to_sid,
        children_of,
        vitest_pids,
        claude_pids,
        parent_of,
        tool_shell_pids,
    }
}

/// BFS iterator over the pids in the subtree rooted at `start` (inclusive), each yielded once.
/// `visited` guards against anomalous ps data (cycles).
struct Subtree<'a> {
    queue: VecDeque<i64>,
    visited: HashSet<i64>,
    children_of: &'a HashMap<i64, Vec<i64>>,
}

impl Iterator for Subtree<'_> {
    type Item = i64;
    fn next(&mut self) -> Option<i64> {
        while let Some(pid) = self.queue.pop_front() {
            if !self.visited.insert(pid) {
                continue;
            }
            if let Some(kids) = self.children_of.get(&pid) {
                self.queue.extend(kids.iter().copied());
            }
            return Some(pid);
        }
        None
    }
}

/// Walks the processes under `start`, inclusive. A non-positive root yields nothing: pid 0 is not a
/// process but the ppid launchd reports, so rooting a walk there would sweep in the whole machine and
/// attribute a stranger's session to whatever asked.
fn subtree(start: i64, maps: &ProcessMaps) -> Subtree<'_> {
    Subtree {
        queue: if start > 0 {
            VecDeque::from([start])
        } else {
            VecDeque::new()
        },
        visited: HashSet::new(),
        children_of: &maps.children_of,
    }
}

/// The sid of the first claude in the subtree rooted at `start_pid` (None if absent).
pub fn find_sid_in_tree(start_pid: i64, maps: &ProcessMaps) -> Option<String> {
    subtree(start_pid, maps).find_map(|pid| maps.pid_to_sid.get(&pid).cloned())
}

/// The pid of the first claude in the subtree rooted at `start_pid` — the outermost one, so a claude
/// that one launched (`claude -p` from a tool or hook) is not taken for it.
pub fn find_claude_pid_in_tree(start_pid: i64, maps: &ProcessMaps) -> Option<i64> {
    subtree(start_pid, maps).find(|pid| maps.claude_pids.contains(pid))
}

/// The nearest claude at or above `pid`: the claude a hook command, or a process it started, belongs to.
pub fn claude_pid_owning(pid: i64, maps: &ProcessMaps) -> Option<i64> {
    let mut current = pid;
    let mut visited = HashSet::new();
    while current > 0 && visited.insert(current) {
        if maps.claude_pids.contains(&current) {
            return Some(current);
        }
        current = *maps.parent_of.get(&current)?;
    }
    None
}

/// Every pid in the subtree rooted at `start_pid` (inclusive).
pub fn pids_in_tree(start_pid: i64, maps: &ProcessMaps) -> Vec<i64> {
    subtree(start_pid, maps).collect()
}

/// The number of vitest processes in the subtree rooted at `start_pid` (inclusive).
pub fn count_vitest_in_tree(start_pid: i64, maps: &ProcessMaps) -> u32 {
    subtree(start_pid, maps)
        .filter(|pid| maps.vitest_pids.contains(pid))
        .count() as u32
}

/// The Monitors `claude_pid` is running: tool shells it spawned directly whose stdout streams back to
/// it (`socket_stdout_pids`). A Bash command's tool shell writes to a task output file instead.
pub fn count_monitors(claude_pid: i64, maps: &ProcessMaps, socket_stdout_pids: &HashSet<i64>) -> u32 {
    maps.children_of
        .get(&claude_pid)
        .map_or(0, |kids| {
            kids.iter()
                .filter(|pid| maps.tool_shell_pids.contains(pid) && socket_stdout_pids.contains(pid))
                .count() as u32
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A terminal whose pid is gone reports 0, and pid 0 is launchd's ppid — walking from it would
    /// return the first claude on the machine.
    #[test]
    fn a_non_positive_root_finds_nothing() {
        let maps = build_process_maps(&parse_ps_snapshot(
            "  100     1 ??  /bin/zsh -lc claude --session-id 579fa8cf-4901-45cb-b9ec-17e229231a37\n",
        ));
        assert_eq!(find_sid_in_tree(0, &maps), None);
        assert_eq!(find_sid_in_tree(-1, &maps), None);
        assert_eq!(count_vitest_in_tree(0, &maps), 0);
        assert_eq!(pids_in_tree(0, &maps), Vec::<i64>::new());
    }

    #[test]
    fn pids_in_tree_lists_the_root_and_every_descendant_only() {
        let maps = build_process_maps(&parse_ps_snapshot(
            "  100     1 server\n  200   100 -zsh\n  300   200 claude\n  400     1 other\n  500   400 child-of-other\n",
        ));
        let mut pids = pids_in_tree(100, &maps);
        pids.sort_unstable();
        assert_eq!(pids, vec![100, 200, 300]);
    }

    const SID: &str = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";

    #[test]
    fn sid_from_session_id() {
        assert_eq!(
            sid_from_args(&format!("claude --session-id {SID}")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_from_resume() {
        assert_eq!(
            sid_from_args(&format!("claude --resume {SID} --continue")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_from_short_r() {
        assert_eq!(
            sid_from_args(&format!("claude -r {SID}")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_uppercase_is_lowercased() {
        assert_eq!(
            sid_from_args(&format!("claude --session-id {}", SID.to_uppercase())),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_none_when_absent() {
        assert_eq!(sid_from_args("claude --continue"), None);
        assert_eq!(sid_from_args(""), None);
    }

    #[test]
    fn sid_prefers_session_id_over_resume() {
        let other = "ffffffff-ffff-ffff-ffff-ffffffffffff";
        assert_eq!(
            sid_from_args(&format!("claude --session-id {SID} --resume {other}")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_of_fork_is_its_own_session_id() {
        let source = "ffffffff-ffff-ffff-ffff-ffffffffffff";
        assert_eq!(
            sid_from_args(&format!("claude --resume {source} --fork-session --session-id {SID}")),
            Some(SID.to_string())
        );
        assert_eq!(
            sid_from_args(&format!("claude -r {source} --fork-session --session-id {SID}")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn sid_of_fork_shell_wrapping_the_launch_payload_is_its_own_session_id() {
        let source = "ffffffff-ffff-ffff-ffff-ffffffffffff";
        let ps = format!(
            "  100     1 /bin/zsh -lc /abs/claude --resume {source} --fork-session --session-id {SID} || /abs/claude --session-id {SID}; exec \"${{SHELL:-/bin/sh}}\"\n\
             \x20 300   100 /abs/claude --resume {source} --fork-session --session-id {SID}\n"
        );
        let maps = build_process_maps(&parse_ps_snapshot(&ps));
        assert_eq!(find_sid_in_tree(100, &maps), Some(SID.to_string()));
    }

    #[test]
    fn sid_takes_first_resume_without_session_id() {
        let other = "ffffffff-ffff-ffff-ffff-ffffffffffff";
        assert_eq!(
            sid_from_args(&format!("claude --resume {SID} -r {other}")),
            Some(SID.to_string())
        );
    }

    #[test]
    fn parse_ps_reads_fields_preserving_arg_spaces() {
        let out = format!(
            "    1     0 /sbin/launchd\n  200     1 zashiki-server --port 8790\n  300   200 claude --session-id {SID}\n"
        );
        assert_eq!(
            parse_ps_snapshot(&out),
            vec![
                ProcessEntry {
                    pid: 1,
                    ppid: 0,
                    args: "/sbin/launchd".to_string()
                },
                ProcessEntry {
                    pid: 200,
                    ppid: 1,
                    args: "zashiki-server --port 8790".to_string()
                },
                ProcessEntry {
                    pid: 300,
                    ppid: 200,
                    args: format!("claude --session-id {SID}"),
                },
            ]
        );
    }

    #[test]
    fn parse_ps_skips_blank_and_garbage() {
        assert_eq!(
            parse_ps_snapshot("\ngarbage line\n"),
            Vec::<ProcessEntry>::new()
        );
    }

    fn tree_maps() -> ProcessMaps {
        let entries = parse_ps_snapshot(&format!(
            "  100    1 -zsh\n  110  100 claude --session-id {SID}\n  120  100 vim\n  200    1 -zsh\n  210  200 node server.js\n  211  210 claude --resume aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeffff"
        ));
        build_process_maps(&entries)
    }

    #[test]
    fn find_direct_child() {
        assert_eq!(find_sid_in_tree(100, &tree_maps()), Some(SID.to_string()));
    }

    #[test]
    fn find_grandchild_via_node() {
        assert_eq!(
            find_sid_in_tree(200, &tree_maps()),
            Some("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeffff".to_string())
        );
    }

    #[test]
    fn claude_command_is_claude_itself_not_a_shell_launching_it() {
        assert!(is_claude_command("/Users/x/.local/bin/claude --settings {} --session-id abc"));
        assert!(is_claude_command("claude -p summarize"));
        assert!(is_claude_command("node /usr/local/lib/node_modules/.bin/claude --resume abc"));
        assert!(!is_claude_command("/bin/zsh -lc /Users/x/.local/bin/claude --session-id abc"));
        assert!(!is_claude_command("rg claude"));
        assert!(!is_claude_command("node server.js"));
    }

    const NESTED: &str = "  100     1 -zsh\n  110   100 /bin/zsh -lc claude --session-id 579fa8cf-4901-45cb-b9ec-17e229231a37\n  120   110 claude --session-id 579fa8cf-4901-45cb-b9ec-17e229231a37\n  130   120 /bin/sh -c notify-event.sh prompt\n  140   120 /bin/zsh -c claude -p summarize\n  150   140 claude -p summarize\n  160   150 bash notify-event.sh prompt\n";

    #[test]
    fn the_terminal_claude_is_the_outermost_claude_under_the_pane() {
        let maps = build_process_maps(&parse_ps_snapshot(NESTED));
        assert_eq!(find_claude_pid_in_tree(100, &maps), Some(120));
    }

    #[test]
    fn a_hook_belongs_to_the_nearest_claude_above_it() {
        let maps = build_process_maps(&parse_ps_snapshot(NESTED));
        assert_eq!(claude_pid_owning(130, &maps), Some(120));
        assert_eq!(claude_pid_owning(160, &maps), Some(150));
        assert_eq!(claude_pid_owning(120, &maps), Some(120));
        assert_eq!(claude_pid_owning(100, &maps), None);
        assert_eq!(claude_pid_owning(999, &maps), None);
    }

    #[test]
    fn find_start_itself_is_claude() {
        assert_eq!(find_sid_in_tree(110, &tree_maps()), Some(SID.to_string()));
    }

    #[test]
    fn find_none_when_no_claude() {
        assert_eq!(find_sid_in_tree(120, &tree_maps()), None);
    }

    #[test]
    fn find_none_for_missing_pid() {
        assert_eq!(find_sid_in_tree(9999, &tree_maps()), None);
    }

    #[test]
    fn has_sid_finds_claude_regardless_of_reachability() {
        let maps = tree_maps();
        assert!(maps.has_sid(SID));
        assert!(maps.has_sid("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeffff"));
        assert!(!maps.has_sid("ffffffff-ffff-ffff-ffff-ffffffffffff"));
    }

    #[test]
    fn build_skips_non_claude_process() {
        let entries = parse_ps_snapshot(&format!("  100    1 some-tool --session-id {SID}\n"));
        let maps = build_process_maps(&entries);
        assert_eq!(find_sid_in_tree(100, &maps), None);
    }

    #[test]
    fn build_halts_on_cyclic_tree() {
        let entries = parse_ps_snapshot("  100  200 -zsh\n  200  100 -zsh\n");
        let maps = build_process_maps(&entries);
        assert_eq!(find_sid_in_tree(100, &maps), None);
    }

    #[test]
    fn is_vitest_matches_the_runner_binary_and_entry() {
        // A global install invoked directly as the command.
        assert!(is_vitest("vitest run"));
        assert!(is_vitest("node /repo/node_modules/.bin/vitest run"));
        assert!(is_vitest("node /repo/node_modules/vitest/vitest.mjs"));
    }

    #[test]
    fn is_vitest_ignores_mere_mentions_and_package_file_reads() {
        assert!(!is_vitest("nvim vitest.config.ts"));
        assert!(!is_vitest("rg vitest"));
        // An editor/grep opening a file inside the vitest package is not a running runner.
        assert!(!is_vitest("nvim /repo/node_modules/vitest/dist/index.js"));
        assert!(!is_vitest("rg foo /repo/node_modules/vitest/dist"));
        // Pool workers run under a generic tinypool entry, not the vitest binary.
        assert!(!is_vitest(
            "node /repo/node_modules/tinypool/dist/entry/process.js"
        ));
        assert!(!is_vitest(""));
    }

    /// A session's subtree with two concurrent vitest runners under claude (e.g. `pnpm -r` fanning
    /// out per package) counts both; the shell above and a git child are not vitest.
    #[test]
    fn count_vitest_walks_the_session_subtree() {
        let maps = build_process_maps(&parse_ps_snapshot(
            "  100    1 -zsh\n  \
             200  100 claude --session-id 0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f\n  \
             300  200 node /repo/packages/a/node_modules/.bin/vitest run\n  \
             310  300 git rev-parse HEAD\n  \
             320  200 node /repo/packages/b/node_modules/vitest/vitest.mjs run\n",
        ));
        assert_eq!(count_vitest_in_tree(100, &maps), 2);
    }

    #[test]
    fn count_vitest_is_zero_for_an_idle_subtree() {
        let maps = build_process_maps(&parse_ps_snapshot(
            "  100    1 -zsh\n  200  100 nvim vitest.config.ts\n",
        ));
        assert_eq!(count_vitest_in_tree(100, &maps), 0);
    }

    /// vitest in a sibling subtree (another session) is not attributed to this pane's subtree.
    #[test]
    fn count_vitest_excludes_other_subtrees() {
        let maps = build_process_maps(&parse_ps_snapshot(
            "  100    1 -zsh\n  \
             200    1 -zsh\n  \
             210  200 node /repo/node_modules/.bin/vitest run\n",
        ));
        assert_eq!(count_vitest_in_tree(100, &maps), 0);
        assert_eq!(count_vitest_in_tree(200, &maps), 1);
    }

    const TOOL_SHELL: &str = "/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-abc.sh 2>/dev/null || true && eval 'tail -f log' < /dev/null";

    fn monitor_maps() -> ProcessMaps {
        build_process_maps(&parse_ps_snapshot(&format!(
            "  300    1 claude --session-id {SID}\n  \
             400  300 {TOOL_SHELL}\n  \
             401  400 tail -f log\n  \
             410  300 {TOOL_SHELL}\n  \
             420  300 /bin/sh -c ~/.claude/hooks/stop.sh\n  \
             430  401 {TOOL_SHELL}\n"
        )))
    }

    #[test]
    fn count_monitors_counts_tool_shells_of_claude_whose_stdout_is_a_socket() {
        let maps = monitor_maps();
        assert_eq!(count_monitors(300, &maps, &HashSet::from([400, 410])), 2);
    }

    /// A Bash command's tool shell writes to a task output file, so it is absent from the socket set.
    #[test]
    fn count_monitors_skips_tool_shells_writing_to_a_file() {
        let maps = monitor_maps();
        assert_eq!(count_monitors(300, &maps, &HashSet::from([400])), 1);
    }

    /// A hook command or a process nested deeper in a Monitor's own tree is not a Monitor of its own.
    #[test]
    fn count_monitors_ignores_non_tool_shells_and_grandchildren() {
        let maps = monitor_maps();
        assert_eq!(count_monitors(300, &maps, &HashSet::from([401, 420, 430])), 0);
    }

    #[test]
    fn count_monitors_is_zero_for_another_claude() {
        let maps = monitor_maps();
        assert_eq!(count_monitors(999, &maps, &HashSet::from([400, 410])), 0);
    }
}
