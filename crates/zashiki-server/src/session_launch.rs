//! Launch plan for a new owned session.
//!
//! In owned mode, it is enough to **make the PTY command itself launch claude**
//! (symmetric with the resume in [`crate::session_restore`]). Here we build a pure-data launch plan and
//! map it onto [`crate::pty_host::PtyConfig`] and [`crate::session_registry::SessionMeta`]. The source of
//! truth for behavior is the `tests` at the end.

use portable_pty::CommandBuilder;

use crate::pty_host::PtyConfig;
use crate::session_registry::SessionMeta;

/// Launch plan for a new owned session (pure data; makes it easy to test before building the CommandBuilder).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSessionPlan {
    pub sid: String,
    pub wname: String,
    pub cwd: String,
    pub program: String,
    pub args: Vec<String>,
}

/// Builds a launch plan for a new session from a resolved cwd and claude path (pure function). If
/// `launch_claude` is true, it launches `<claude> --session-id <sid> <claude_args…>` and **falls back to
/// the login shell after it exits** (keeping the pane alive). If false, it launches the login shell
/// directly. The caller passes the cwd and claude path already resolved via [`resolve_cwd`] /
/// [`resolve_claude_program`], and `claude_args` already checked by [`crate::claude_args::refusal`].
#[allow(clippy::too_many_arguments)]
pub fn plan_new_session(
    sid: &str,
    cwd: &str,
    name: &str,
    launch_claude: bool,
    resume_sid: Option<&str>,
    shell: &str,
    claude_program: &str,
    settings: Option<&str>,
    claude_args: &[String],
) -> NewSessionPlan {
    let args = if launch_claude {
        let payload = match resume_sid {
            Some(source) => claude_fork_payload(claude_program, source, sid, settings, claude_args),
            None => claude_launch_payload(
                claude_program,
                &format!("--session-id {}", sid.to_lowercase()),
                settings,
                claude_args,
            ),
        };
        vec!["-lc".to_string(), payload]
    } else {
        vec!["-l".to_string()]
    };
    NewSessionPlan {
        sid: sid.to_lowercase(),
        wname: name.to_string(),
        cwd: cwd.to_string(),
        program: shell.to_string(),
        args,
    }
}

/// Appended to every claude launch payload so the login shell takes over after claude exits (no `exec`
/// replacement of claude itself), keeping the pane alive.
const SHELL_TAKEOVER_TAIL: &str = r#"exec "${SHELL:-/bin/sh}""#;

/// Wrap a string as a single POSIX `sh` argument (single-quoted, embedded quotes escaped).
fn sh_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The user's extra arguments as shell words, each single-quoted and led by a space, so whatever they hold
/// reaches claude as exactly that argument and never as shell syntax.
fn quoted_words(args: &[String]) -> String {
    args.iter().map(|a| format!(" {}", sh_single_quote(a))).collect()
}

/// `--settings` JSON pointing claude's statusLine at this server's `statusline-hook` subcommand (`exe`
/// shell-quoted for claude's own shell).
pub(crate) fn statusline_settings_json(exe: &str) -> String {
    let command = format!("{} statusline-hook", sh_single_quote(exe));
    serde_json::json!({ "statusLine": { "type": "command", "command": command } }).to_string()
}

/// The `--settings` value to inject at launch when account-usage is opted in, else None. Resolved live per
/// launch from the running server binary.
pub fn account_usage_settings(enabled: bool) -> Option<String> {
    enabled
        .then(std::env::current_exe)
        .and_then(Result::ok)
        .map(|p| statusline_settings_json(&p.to_string_lossy()))
}

/// The claude program prefixed with `--settings '<json>'` when injection is active (used in every
/// invocation position so resume/fork fallbacks carry it too).
fn claude_invocation(claude_program: &str, settings: Option<&str>) -> String {
    match settings {
        Some(json) => format!("{claude_program} --settings {}", sh_single_quote(json)),
        None => claude_program.to_string(),
    }
}

/// The claude launch payload passed to `sh -lc` (pure function; used for a new session). So that the shell
/// survives after claude exits, it does not replace via `exec` but falls back to the shell at the end.
/// Pass a resolved absolute path as `claude_program` so it launches even with a thin PATH. `own_args` is
/// Zashiki's own shell text; `extra` is the user's, quoted here.
pub(crate) fn claude_launch_payload(
    claude_program: &str,
    own_args: &str,
    settings: Option<&str>,
    extra: &[String],
) -> String {
    let claude = claude_invocation(claude_program, settings);
    let extra = quoted_words(extra);
    format!(r#"{claude} {own_args}{extra}; {SHELL_TAKEOVER_TAIL}"#)
}

/// The resume payload passed to `sh -lc` (pure function). Tries `--resume <sid>`, and if that exits non-zero
/// (e.g. the conversation no longer exists, which makes resume fail to start), falls back to a fresh session
/// with the **same sid** so the pane keeps its identity instead of dropping to a bare shell. The fallback can
/// only run where that sid has no conversation under the resolved cwd, since claude scopes session ids per
/// project directory and rejects one the directory already holds; a resume that fails in its own directory
/// therefore does drop to the shell. `sid` must already be validated as a UUID by the caller. Pass a resolved
/// absolute path as `claude_program` for a thin PATH.
pub(crate) fn claude_resume_payload(
    claude_program: &str,
    sid: &str,
    settings: Option<&str>,
    extra: &[String],
) -> String {
    let sid = sid.to_lowercase();
    let claude = claude_invocation(claude_program, settings);
    let extra = quoted_words(extra);
    format!(
        r#"{claude} --resume {sid}{extra} || {claude} --session-id {sid}{extra}; {SHELL_TAKEOVER_TAIL}"#
    )
}

/// The fork payload passed to `sh -lc` (pure function; used when duplicating a session). Forks `source_sid`
/// into `own_sid` (`--fork-session` under a pinned `--session-id`), falling back to a fresh session under
/// `own_sid` on resume failure. Both sids must already be validated as UUIDs by the caller.
pub(crate) fn claude_fork_payload(
    claude_program: &str,
    source_sid: &str,
    own_sid: &str,
    settings: Option<&str>,
    extra: &[String],
) -> String {
    let source = source_sid.to_lowercase();
    let own = own_sid.to_lowercase();
    let claude = claude_invocation(claude_program, settings);
    let extra = quoted_words(extra);
    format!(
        r#"{claude} --resume {source} --fork-session --session-id {own}{extra} || {claude} --session-id {own}{extra}; {SHELL_TAKEOVER_TAIL}"#
    )
}

/// A working directory that falls back to `$HOME` (or /tmp if unset) when cwd is not an existing directory.
/// If we spawn with a non-existent cwd, the child dies immediately (on macOS the spawn itself succeeds) and
/// the work is silently lost, so we resolve it before spawning.
pub fn resolve_cwd(cwd: &str) -> String {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    resolve_cwd_with(cwd, &home)
}

/// The pure-function core of [`resolve_cwd`] (inject `home` for testing).
pub(crate) fn resolve_cwd_with(cwd: &str, home: &str) -> String {
    if !cwd.is_empty() && std::path::Path::new(cwd).is_dir() {
        cwd.to_string()
    } else {
        home.to_string()
    }
}

/// PATH plus the typical install locations a thin GUI/launchd PATH tends to omit
/// (`/opt/homebrew/bin`, `~/.local/bin`, …), searched in that order.
pub(crate) fn program_search_dirs() -> Vec<String> {
    let mut dirs: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    if let Ok(home) = std::env::var("HOME") {
        for d in [
            format!("{home}/.claude/local"),
            format!("{home}/.local/bin"),
            "/opt/homebrew/bin".to_string(),
            "/usr/local/bin".to_string(),
        ] {
            dirs.push(d);
        }
    }
    dirs
}

/// Resolves the absolute path of `name` from PATH and typical install locations (thin GUI/launchd PATH).
/// `None` means it was found nowhere, letting the caller surface a boundary warning; [`resolve_program`]
/// keeps the launch-anyway fallback for callers that just need a command string.
pub fn resolve_program_path(name: &str) -> Option<String> {
    find_program_in(&program_search_dirs(), name)
}

/// Resolves the absolute path of `name`, falling back to `name` itself when not found so a launch is still
/// attempted under a thin PATH (unchanged behavior). Use [`resolve_program_path`] to detect the fallback.
pub fn resolve_program(name: &str) -> String {
    resolve_program_path(name).unwrap_or_else(|| name.to_string())
}

pub fn resolve_claude_program() -> String {
    resolve_program("claude")
}

/// Looks for an executable `name` in `dirs` and returns the first absolute path (pure function).
pub(crate) fn find_program_in(dirs: &[String], name: &str) -> Option<String> {
    dirs.iter()
        .map(|dir| std::path::Path::new(dir).join(name))
        .find(|candidate| is_executable_file(candidate))
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg(unix)]
pub(crate) fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
pub(crate) fn is_executable_file(path: &std::path::Path) -> bool {
    path.is_file()
}

/// Names the Cockpit Terminal to the claude launched in it. Claude Code passes its environment on to
/// its hooks, so `hooks/notify-event.sh` can say which terminal a hook came from.
pub const COCKPIT_TERMINAL_ENV: &str = "ZK_COCKPIT_TERMINAL_ID";

/// The environment every Cockpit Terminal process starts with. A terminal is named only when its id
/// is a sid, which is what every terminal that runs claude is keyed by.
pub(crate) fn terminal_env(cmd: &mut CommandBuilder, cockpit_terminal_id: &str) {
    cmd.env("TERM", "xterm-256color");
    if zashiki_core::save_file::is_uuid_sid(cockpit_terminal_id) {
        cmd.env(COCKPIT_TERMINAL_ENV, cockpit_terminal_id.to_lowercase());
    } else {
        cmd.env_remove(COCKPIT_TERMINAL_ENV);
    }
}

/// Builds a [`PtyConfig`] from the launch plan (same shape as [`crate::session_restore::plan_to_config`]).
pub fn plan_to_config(plan: &NewSessionPlan) -> PtyConfig {
    let mut cmd = CommandBuilder::new(&plan.program);
    for arg in &plan.args {
        cmd.arg(arg);
    }
    cmd.cwd(&plan.cwd);
    terminal_env(&mut cmd, &plan.sid);
    PtyConfig::new(cmd)
}

/// Builds a [`SessionMeta`] for registry registration from the launch plan (cwd recovers the org, wname the display name).
pub fn plan_to_meta(plan: &NewSessionPlan) -> SessionMeta {
    SessionMeta {
        cwd: plan.cwd.clone(),
        wname: plan.wname.clone(),
        claude_session: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SID: &str = "1B4E28BA-2FA1-11D2-883F-0016D3CCA427";

    #[test]
    fn launch_claude_starts_claude_then_keeps_shell() {
        let plan = plan_new_session(SID, "/repos/charlie", "charlie", true, None, "/bin/zsh", "/abs/claude", None, &[]);
        assert_eq!(plan.program, "/bin/zsh");
        // Launch claude with a resolved absolute path and fall back to the shell after it exits (no exec replacement).
        assert_eq!(
            plan.args,
            vec![
                "-lc".to_string(),
                format!(
                    r#"/abs/claude --session-id {}; exec "${{SHELL:-/bin/sh}}""#,
                    SID.to_lowercase()
                ),
            ]
        );
        assert_eq!(plan.cwd, "/repos/charlie");
        assert_eq!(plan.wname, "charlie");
        // The sid is kept lowercased (to prevent arbitrary strings from creeping in and to unify notation).
        assert_eq!(plan.sid, SID.to_lowercase());
    }

    #[test]
    fn resume_payload_falls_back_to_fresh_session_with_same_sid() {
        assert_eq!(
            claude_resume_payload("/abs/claude", SID, None, &[]),
            format!(
                r#"/abs/claude --resume {sid} || /abs/claude --session-id {sid}; exec "${{SHELL:-/bin/sh}}""#,
                sid = SID.to_lowercase()
            ),
        );
    }

    const OWN_SID: &str = "2C5F39CB-3EB2-42E3-994E-1127E4DDB538";

    #[test]
    fn fork_payload_forks_source_and_falls_back_to_own_sid() {
        assert_eq!(
            claude_fork_payload("/abs/claude", SID, OWN_SID, None, &[]),
            format!(
                r#"/abs/claude --resume {source} --fork-session --session-id {own} || /abs/claude --session-id {own}; exec "${{SHELL:-/bin/sh}}""#,
                source = SID.to_lowercase(),
                own = OWN_SID.to_lowercase(),
            ),
        );
    }

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_new_session_adds_each_extra_option_single_quoted_after_its_own() {
        let extra = strings(&["--chrome", "--model", "opus"]);
        let plan = plan_new_session(SID, "/repos/charlie", "charlie", true, None, "/bin/zsh", "/abs/claude", None, &extra);
        assert_eq!(
            plan.args[1],
            format!(
                r#"/abs/claude --session-id {} '--chrome' '--model' 'opus'; exec "${{SHELL:-/bin/sh}}""#,
                SID.to_lowercase()
            ),
        );
    }

    #[test]
    fn resume_and_fork_pass_the_extra_options_to_both_attempts() {
        let extra = strings(&["--chrome"]);
        let sid = SID.to_lowercase();
        assert_eq!(
            claude_resume_payload("/abs/claude", SID, None, &extra),
            format!(
                r#"/abs/claude --resume {sid} '--chrome' || /abs/claude --session-id {sid} '--chrome'; exec "${{SHELL:-/bin/sh}}""#
            ),
        );
        let own = OWN_SID.to_lowercase();
        assert_eq!(
            claude_fork_payload("/abs/claude", SID, OWN_SID, None, &extra),
            format!(
                r#"/abs/claude --resume {sid} --fork-session --session-id {own} '--chrome' || /abs/claude --session-id {own} '--chrome'; exec "${{SHELL:-/bin/sh}}""#
            ),
        );
    }

    #[test]
    fn extra_options_follow_the_injected_settings() {
        let settings = statusline_settings_json("/abs/z-server");
        let launch = claude_launch_payload("/abs/claude", "--session-id x", Some(&settings), &strings(&["--chrome"]));
        assert!(launch.starts_with(&format!(
            "/abs/claude --settings {} --session-id x '--chrome';",
            sh_single_quote(&settings)
        )));
    }

    /// Nothing typed into the field can reach the shell as syntax: each word arrives at the program as
    /// the one argument it was, whatever quotes, separators or substitutions it holds.
    #[cfg(unix)]
    #[test]
    fn each_extra_option_reaches_the_program_as_one_argument() {
        let extra = strings(&["a b", "it's", "'", r#""q""#, "$(echo hi)", "`id`", "; echo pwned", "x\\y", "", "$HOME"]);
        let script = format!("printf '%s|'{}", quoted_words(&extra));
        let out = std::process::Command::new("/bin/sh").arg("-c").arg(&script).output().unwrap();
        let expected: String = extra.iter().map(|a| format!("{a}|")).collect();
        assert_eq!(String::from_utf8(out.stdout).unwrap(), expected);
    }

    #[test]
    fn statusline_settings_json_targets_the_hook_with_a_shell_quoted_exe() {
        let json = statusline_settings_json("/Applications/Zashiki.app/z server");
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["statusLine"]["type"], "command");
        assert_eq!(
            v["statusLine"]["command"],
            "'/Applications/Zashiki.app/z server' statusline-hook"
        );
    }

    #[test]
    fn injects_settings_before_flags_in_every_claude_invocation() {
        let settings = statusline_settings_json("/abs/z-server");
        let launch = claude_launch_payload("/abs/claude", "--session-id x", Some(&settings), &[]);
        assert!(launch.starts_with(&format!("/abs/claude --settings {} --session-id x", sh_single_quote(&settings))));

        let resume = claude_resume_payload("/abs/claude", SID, Some(&settings), &[]);
        assert_eq!(resume.matches("--settings").count(), 2);
    }

    #[test]
    fn account_usage_settings_is_none_when_opted_out() {
        assert!(account_usage_settings(false).is_none());
    }

    #[test]
    fn plan_with_resume_sid_forks_into_a_new_terminal() {
        let plan = plan_new_session(
            OWN_SID,
            "/repos/charlie",
            "charlie",
            true,
            Some(SID),
            "/bin/zsh",
            "/abs/claude",
            None,
            &[],
        );
        assert_eq!(
            plan.args,
            vec![
                "-lc".to_string(),
                claude_fork_payload("/abs/claude", SID, OWN_SID, None, &[]),
            ]
        );
        assert_eq!(plan.sid, OWN_SID.to_lowercase());
    }

    #[test]
    fn without_launch_claude_runs_login_shell_only() {
        let plan = plan_new_session(SID, "/repos/x", "x", false, None, "/bin/sh", "/abs/claude", None, &[]);
        assert_eq!(plan.args, vec!["-l".to_string()]);
    }

    #[test]
    fn meta_carries_cwd_and_wname() {
        let plan = plan_new_session(SID, "/repos/charlie", "charlie", true, None, "/bin/sh", "claude", None, &[]);
        assert_eq!(
            plan_to_meta(&plan),
            SessionMeta {
                cwd: "/repos/charlie".to_string(),
                wname: "charlie".to_string(),
                claude_session: None,
            }
        );
    }

    #[test]
    fn payload_keeps_shell_after_claude_exits() {
        // No exec replacement; it falls back to $SHELL at the end (the session survives after claude exits).
        let p = claude_launch_payload("claude", "--resume abc", None, &[]);
        assert_eq!(p, r#"claude --resume abc; exec "${SHELL:-/bin/sh}""#);
        assert!(!p.starts_with("exec claude"));
    }

    #[test]
    fn resolve_cwd_falls_back_to_home_when_missing() {
        // An existing directory is kept as-is; if it does not exist, fall back to home.
        assert_eq!(resolve_cwd_with("/", "/home/x"), "/");
        assert_eq!(
            resolve_cwd_with("/definitely/missing/zzz", "/home/x"),
            "/home/x"
        );
        assert_eq!(resolve_cwd_with("", "/home/x"), "/home/x");
    }

    /// Verify on a real PTY that keeping the shell around actually works: swap the claude stand-in for
    /// `true`, which exits immediately, and check that the shell still responds to input afterward (the PTY survives).
    #[cfg(unix)]
    #[tokio::test]
    async fn keep_shell_survives_claude_exit_on_real_pty() {
        use crate::pty_host::PtySession;
        use std::time::Duration;

        // With claude_program set to `true` (exits 0 immediately), the payload is `true --session-id ...; exec $SHELL`.
        let plan = plan_new_session(SID, "/", "x", true, None, "/bin/sh", "true", None, &[]);
        let session = PtySession::spawn(plan_to_config(&plan)).unwrap();
        // Wait until `true` exits and it falls back to `exec $SHELL`.
        tokio::time::sleep(Duration::from_millis(400)).await;
        // Writing to the surviving shell makes the echo appear on screen (= the session is alive).
        session.write_input(b"echo SHELL-ALIVE\n").unwrap();
        let alive = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if session.screen_contents().contains("SHELL-ALIVE") {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap_or(false);
        assert!(alive, "shell should survive after claude(true) exits");
    }

    /// Prints the terminal id the launched process sees, standing in for claude passing it to a hook.
    #[cfg(unix)]
    async fn terminal_id_seen_by(config: crate::pty_host::PtyConfig) -> String {
        use std::time::Duration;
        let session = crate::pty_host::PtySession::spawn(config).unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let screen = session.screen_contents();
                if let Some(rest) = screen.split("tid=").nth(1) {
                    if rest.contains('.') {
                        return rest.split('.').next().unwrap_or_default().to_string();
                    }
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap_or_default()
    }

    #[cfg(unix)]
    const PRINT_TERMINAL_ID: &str = r#"printf 'tid=%s.' "$ZK_COCKPIT_TERMINAL_ID""#;

    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_or_resumed_terminal_names_itself_to_the_process_it_launches() {
        let new_plan = NewSessionPlan {
            sid: SID.to_string(),
            wname: "x".to_string(),
            cwd: "/".to_string(),
            program: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), PRINT_TERMINAL_ID.to_string()],
        };
        assert_eq!(terminal_id_seen_by(plan_to_config(&new_plan)).await, SID.to_lowercase());

        let resume_plan = crate::session_restore::ResumePlan {
            cockpit_terminal_id: SID.to_lowercase(),
            program: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), PRINT_TERMINAL_ID.to_string()],
            cwd: "/".to_string(),
        };
        assert_eq!(
            terminal_id_seen_by(crate::session_restore::plan_to_config(&resume_plan)).await,
            SID.to_lowercase()
        );

    }

    #[test]
    fn a_terminal_without_a_sid_drops_an_inherited_terminal_id() {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.env(COCKPIT_TERMINAL_ENV, "inherited");
        terminal_env(&mut cmd, "shell:0:x");
        assert_eq!(cmd.get_env(COCKPIT_TERMINAL_ENV), None);

        terminal_env(&mut cmd, SID);
        assert_eq!(
            cmd.get_env(COCKPIT_TERMINAL_ENV).and_then(|v| v.to_str()),
            Some(SID.to_lowercase().as_str())
        );
    }

    #[test]
    fn resolve_program_path_is_none_for_unresolvable_and_resolve_program_falls_back() {
        // A name that exists in no search dir stays unresolved; the string form falls back to the bare name
        // (so a launch is still attempted), which is exactly the "fell back" signal callers warn on.
        let bogus = "zashiki-definitely-not-a-real-binary-xyz";
        assert_eq!(resolve_program_path(bogus), None);
        assert_eq!(resolve_program(bogus), bogus);
    }

    #[test]
    fn find_program_in_returns_first_executable() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("claude");
        std::fs::write(&bin, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let dirs = vec![
            "/definitely/missing/zzz".to_string(),
            dir.path().to_string_lossy().into_owned(),
        ];
        assert_eq!(find_program_in(&dirs, "claude"), Some(bin.to_string_lossy().into_owned()));
        assert_eq!(find_program_in(&dirs, "nope-xyz"), None);
    }
}
