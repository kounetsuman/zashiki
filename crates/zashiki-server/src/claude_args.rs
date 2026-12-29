//! The extra `claude` arguments a user adds to one launch ("New session with options" / "Restart with
//! options"). The client already refuses the same things; this is the check for anything that speaks
//! the protocol directly. Shell safety does not depend on it: each argument is single-quoted on its way
//! into the launch payload ([`crate::session_launch`]).

/// Most extra arguments one launch carries (the client's `CLAUDE_ARGS_MAX_COUNT`).
pub(crate) const CLAUDE_ARGS_MAX_COUNT: usize = 64;
/// Longest single extra argument, in characters (the client's `CLAUDE_ARG_MAX_LENGTH`).
pub(crate) const CLAUDE_ARG_MAX_LEN: usize = 1024;

/// Options Zashiki sets on every launch, and options that print and exit or run the session outside
/// this terminal. The client's `packages/shared/src/claude-args.ts` lists the same ones, and its test
/// reads this list.
const RESERVED_CLAUDE_ARGS: &[&str] = &[
    "--resume",
    "-r",
    "--continue",
    "-c",
    "--session-id",
    "--fork-session",
    "--from-pr",
    "--teleport",
    "--settings",
    "--print",
    "-p",
    "--bg",
    "--background",
    "--cloud",
    "--desktop",
    "--worktree",
    "-w",
    "--tmux",
    "--help",
    "-h",
    "--version",
    "-v",
];

/// The reserved option `arg` is, alone or in its `--option=value` form.
fn reserved_option(arg: &str) -> Option<&'static str> {
    RESERVED_CLAUDE_ARGS.iter().copied().find(|option| {
        arg == *option
            || arg
                .strip_prefix(option)
                .is_some_and(|rest| rest.starts_with('='))
    })
}

/// Why these extra arguments cannot be launched with, or None when they can.
pub(crate) fn refusal(args: &[String]) -> Option<String> {
    if args.len() > CLAUDE_ARGS_MAX_COUNT {
        return Some(format!("more than {CLAUDE_ARGS_MAX_COUNT} claude arguments"));
    }
    if args.iter().any(|a| a.chars().count() > CLAUDE_ARG_MAX_LEN) {
        return Some(format!("a claude argument is longer than {CLAUDE_ARG_MAX_LEN} characters"));
    }
    if args.iter().any(|a| a.contains('\0')) {
        return Some("a claude argument contains a NUL character".to_string());
    }
    args.iter()
        .find_map(|a| reserved_option(a))
        .map(|option| format!("{option} is set by Zashiki or cannot run in a Zashiki terminal"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn ordinary_options_are_accepted() {
        assert_eq!(refusal(&[]), None);
        assert_eq!(refusal(&args(&["--chrome", "--model", "opus", "fix the bug"])), None);
        assert_eq!(refusal(&args(&["--resume-later", "--print-mode", "a b"])), None);
    }

    #[test]
    fn a_reserved_option_is_refused_alone_or_with_a_value() {
        for arg in ["--resume", "-r", "--settings={}", "--session-id=x", "-p", "--worktree=feature"] {
            assert!(refusal(&args(&["--chrome", arg])).is_some(), "{arg}");
        }
        assert!(refusal(&args(&["--resume=abc"])).unwrap().starts_with("--resume "));
    }

    #[test]
    fn oversized_input_is_refused() {
        let many: Vec<String> = (0..=CLAUDE_ARGS_MAX_COUNT).map(|i| format!("a{i}")).collect();
        assert!(refusal(&many).is_some());
        assert_eq!(refusal(&many[..CLAUDE_ARGS_MAX_COUNT]), None);
        // Counted in characters, the way the client counts, not in bytes.
        assert_eq!(refusal(&["あ".repeat(CLAUDE_ARG_MAX_LEN)]), None);
        assert!(refusal(&["x".repeat(CLAUDE_ARG_MAX_LEN + 1)]).is_some());
        assert!(refusal(&args(&["a\0b"])).is_some());
    }
}
