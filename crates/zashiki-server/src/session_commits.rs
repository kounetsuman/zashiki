//! The commits a Claude Session made, for the session commits popover.
//!
//! Two sources are combined. Claude Code records each git commit, push and pull request a Bash call
//! made as the result line's `toolUseResult.gitOperation`; an older transcript without it still has
//! git's own `[branch sha] subject` line in the call's stdout. That record is missing for a quiet
//! `git commit -q` and for a subagent's commits, so the HEAD reflog of every linked worktree the
//! session worked in is read too, from the session's start. A main checkout's reflog is not read:
//! several sessions share it, so only its recorded commits are listed. What a commit holds and whether
//! it was pushed is asked of its repository, read-only.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::git::{ReadOnlyGit, DIFF_MAX_BYTES, DIFF_MAX_LINES};
use crate::protocol::{SessionCommit, SessionPullRequest};

const BASH_TOOL: &str = "Bash";
const AMENDED_KIND: &str = "amended";
const CREATED_ACTION: &str = "created";

/// The most directories one transcript adds to where a session's work is looked for.
const TRANSCRIPT_WORK_DIRS: usize = 64;
/// The most directories a session's work is looked for in, its subagents' included; well above one
/// transcript's share, so the main transcript cannot shut its subagents' directories out.
const WORK_DIRS_CAPACITY: usize = 256;
/// The most linked worktrees whose reflog is read for one session.
const MAX_WORKTREES: usize = 16;
/// The most reflog entries read from one worktree, newest first.
const MAX_REFLOG_ENTRIES: usize = 500;

/// A commit the transcript recorded, the directories its repository may be in, most likely first, and
/// whether it amended the commit before it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedCommit {
    pub sha: String,
    pub branch: Option<String>,
    pub dirs: Vec<PathBuf>,
    pub amended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedPullRequest {
    pub number: u64,
    pub url: String,
}

/// What a transcript recorded of a Claude Session's git work: its commits in the order they were made,
/// the pull request it created last, when it started, and the directories it worked in.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RecordedGitWork {
    pub commits: Vec<RecordedCommit>,
    pub pull_request: Option<RecordedPullRequest>,
    pub started_at_ms: Option<u64>,
    pub work_dirs: Vec<PathBuf>,
}

impl RecordedGitWork {
    /// Adds the directories each subagent transcript worked in, taking one from each in turn, so every
    /// subagent's first directories come before any one subagent's later ones.
    pub fn add_subagent_work_dirs(&mut self, per_subagent: &[Vec<PathBuf>]) {
        let longest = per_subagent.iter().map(Vec::len).max().unwrap_or(0);
        for index in 0..longest {
            let dirs = per_subagent.iter().filter_map(|dirs| dirs.get(index).cloned());
            self.add_work_dirs_up_to(dirs, WORK_DIRS_CAPACITY);
        }
    }

    fn add_work_dirs_up_to(&mut self, dirs: impl IntoIterator<Item = PathBuf>, capacity: usize) {
        for dir in dirs {
            if self.work_dirs.len() >= capacity {
                return;
            }
            if !self.work_dirs.contains(&dir) {
                self.work_dirs.push(dir);
            }
        }
    }
}

struct CommitLine {
    sha: String,
    branch: Option<String>,
    amended: bool,
}

pub fn recorded_git_work(jsonl: &str) -> RecordedGitWork {
    let mut work = RecordedGitWork::default();
    let mut commands: HashMap<String, String> = HashMap::new();
    for line in jsonl.lines() {
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        note_start_and_dirs(&entry, &mut work);
        if !is_main_entry(&entry) {
            continue;
        }
        match entry.get("type").and_then(Value::as_str) {
            Some("assistant") => remember_commands(&entry, &mut commands),
            Some("user") => record_result(&entry, &commands, &mut work),
            _ => {}
        }
    }
    work
}

/// The directories a subagent transcript worked in.
pub fn subagent_work_dirs(jsonl: &str) -> Vec<PathBuf> {
    let mut work = RecordedGitWork::default();
    for entry in jsonl.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()) {
        note_start_and_dirs(&entry, &mut work);
    }
    work.work_dirs
}

fn note_start_and_dirs(entry: &Value, work: &mut RecordedGitWork) {
    if work.started_at_ms.is_none() {
        work.started_at_ms = entry
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(crate::jsonl::parse_iso8601_ms);
    }
    let Some(cwd) = entry.get("cwd").and_then(Value::as_str).filter(|cwd| cwd.starts_with('/')) else {
        return;
    };
    let cwd = PathBuf::from(cwd);
    let mut dirs = vec![cwd.clone()];
    for command in bash_commands(entry) {
        dirs.extend(command_dirs(command, &cwd));
    }
    work.add_work_dirs_up_to(dirs, TRANSCRIPT_WORK_DIRS);
}

fn is_main_entry(entry: &Value) -> bool {
    let flagged = |flag: &str| entry.get(flag).and_then(Value::as_bool) == Some(true);
    !(flagged("isSidechain") || flagged("isMeta") || flagged("isCompactSummary"))
}

fn content_items(entry: &Value) -> &[Value] {
    entry
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Each Bash call of the line, as its id and command.
fn bash_calls(entry: &Value) -> impl Iterator<Item = (&str, &str)> {
    content_items(entry).iter().filter_map(|item| {
        if item.get("type").and_then(Value::as_str) != Some("tool_use")
            || item.get("name").and_then(Value::as_str) != Some(BASH_TOOL)
        {
            return None;
        }
        let id = item.get("id").and_then(Value::as_str)?;
        let command = item.get("input").and_then(|i| i.get("command")).and_then(Value::as_str)?;
        Some((id, command))
    })
}

fn bash_commands(entry: &Value) -> impl Iterator<Item = &str> {
    bash_calls(entry).map(|(_, command)| command)
}

fn remember_commands(entry: &Value, commands: &mut HashMap<String, String>) {
    for (id, command) in bash_calls(entry) {
        commands.insert(id.to_string(), command.to_string());
    }
}

/// The Bash command of the line's only tool result; a line answering several calls cannot tell
/// which one its `toolUseResult` belongs to.
fn command_of<'a>(entry: &Value, commands: &'a HashMap<String, String>) -> Option<&'a str> {
    let mut results = content_items(entry)
        .iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("tool_result"));
    let only = results.next()?;
    if results.next().is_some() {
        return None;
    }
    commands
        .get(only.get("tool_use_id").and_then(Value::as_str)?)
        .map(String::as_str)
}

fn record_result(entry: &Value, commands: &HashMap<String, String>, work: &mut RecordedGitWork) {
    let Some(result) = entry.get("toolUseResult").filter(|r| r.is_object()) else {
        return;
    };
    let command = command_of(entry, commands);
    let commit = match result.get("gitOperation") {
        Some(operation) => {
            if let Some(pull_request) = created_pull_request(operation) {
                work.pull_request = Some(pull_request);
            }
            operation.get("commit").and_then(|commit| recorded_commit_line(commit, result))
        }
        None => command
            .filter(|command| command.contains("commit"))
            .and_then(|command| {
                let stdout = result.get("stdout").and_then(Value::as_str)?;
                let (branch, sha) = stdout.lines().find_map(commit_summary)?;
                Some(CommitLine { sha, branch, amended: command.contains("--amend") })
            }),
    };
    let Some(commit) = commit else {
        return;
    };
    let cwd = entry.get("cwd").and_then(Value::as_str).map(PathBuf::from);
    let mut dirs: Vec<PathBuf> = command
        .zip(cwd.as_deref())
        .and_then(|(command, cwd)| last_cd_target(command, cwd))
        .into_iter()
        .collect();
    dirs.extend(cwd.filter(|cwd| !dirs.contains(cwd)));
    if dirs.is_empty() {
        return;
    }
    let branch = commit
        .branch
        .or_else(|| entry.get("gitBranch").and_then(Value::as_str).filter(|b| !b.is_empty()).map(str::to_string));
    add_commit(work, RecordedCommit { sha: commit.sha, branch, dirs, amended: commit.amended });
}

fn recorded_commit_line(commit: &Value, result: &Value) -> Option<CommitLine> {
    let sha = commit.get("sha").and_then(Value::as_str).filter(|sha| is_sha(sha))?.to_ascii_lowercase();
    let summary_branch = || {
        let stdout = result.get("stdout").and_then(Value::as_str)?;
        stdout.lines().find_map(commit_summary).and_then(|(branch, _)| branch)
    };
    let branch = commit
        .get("branch")
        .and_then(Value::as_str)
        .filter(|branch| !branch.is_empty())
        .map(str::to_string)
        .or_else(summary_branch);
    let amended = commit.get("kind").and_then(Value::as_str) == Some(AMENDED_KIND);
    Some(CommitLine { sha, branch, amended })
}

fn created_pull_request(operation: &Value) -> Option<RecordedPullRequest> {
    let pr = operation.get("pr")?;
    if pr.get("action").and_then(Value::as_str) != Some(CREATED_ACTION) {
        return None;
    }
    Some(RecordedPullRequest {
        number: pr.get("number").and_then(Value::as_u64).filter(|&number| number > 0)?,
        url: pr.get("url").and_then(Value::as_str).filter(|url| url.starts_with("https://"))?.to_string(),
    })
}

fn add_commit(work: &mut RecordedGitWork, commit: RecordedCommit) {
    if !work.commits.iter().any(|known| same_commit(&known.sha, &commit.sha)) {
        work.commits.push(commit);
    }
}

/// The commits with each amendment in the place of the latest commit before it of the same worktree
/// and branch; `worktrees` holds the worktree of each commit.
fn with_amendments_applied(commits: &[RecordedCommit], worktrees: &[PathBuf]) -> Vec<RecordedCommit> {
    let mut kept: Vec<(&RecordedCommit, &PathBuf)> = Vec::new();
    for (commit, worktree) in commits.iter().zip(worktrees) {
        if commit.amended {
            let replaced = kept.iter().rposition(|(known, known_worktree)| {
                *known_worktree == worktree
                    && (known.branch.is_none() || commit.branch.is_none() || known.branch == commit.branch)
            });
            if let Some(position) = replaced {
                kept.remove(position);
            }
        }
        kept.push((commit, worktree));
    }
    kept.into_iter().map(|(commit, _)| commit.clone()).collect()
}

fn same_commit(a: &str, b: &str) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

pub fn is_sha(text: &str) -> bool {
    (4..=64).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The branch and sha in git's `[main 1a2b3c4] Subject` (or `[main (root-commit) 1a2b3c4]`); a commit
/// on a detached HEAD has no branch.
fn commit_summary(line: &str) -> Option<(Option<String>, String)> {
    let inside = line.strip_prefix('[')?;
    let (inside, subject) = inside.split_once("] ")?;
    if subject.is_empty() {
        return None;
    }
    let words: Vec<&str> = inside.split(' ').collect();
    let (&sha, rest) = words.split_last()?;
    if !is_sha(sha) {
        return None;
    }
    let branch = match rest {
        ["detached", "HEAD"] => None,
        [branch] | [branch, "(root-commit)"] if !branch.is_empty() => Some(branch.to_string()),
        _ => return None,
    };
    Some((branch, sha.to_ascii_lowercase()))
}

/// The words of one simple shell command, with quotes removed; `None` past an unclosed quote.
fn shell_words(command: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = command.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' | '"' => {
                let word = word.get_or_insert_with(String::new);
                loop {
                    match chars.next()? {
                        close if close == c => break,
                        inner => word.push(inner),
                    }
                }
            }
            c if c.is_whitespace() => words.extend(word.take()),
            c => word.get_or_insert_with(String::new).push(c),
        }
    }
    words.extend(word);
    Some(words)
}

/// `path` with `.` and `..` resolved without looking at the disk.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// A directory argument that names a place on its own: not `~`, a variable, or `cd -`.
fn literal_dir(word: &str, base: &Path) -> Option<PathBuf> {
    if word.is_empty() || word.starts_with(['~', '$', '-']) {
        return None;
    }
    Some(normalize(&base.join(word)))
}

enum DirMove {
    Cd(PathBuf),
    GitC(PathBuf),
}

/// The directories a command moves to with `cd`, each resolved against the one before, and the ones it
/// points git at with `git -C`, in order.
fn dir_moves(command: &str, cwd: &Path) -> Vec<DirMove> {
    let mut here = cwd.to_path_buf();
    let mut moves = Vec::new();
    for words in simple_commands(command) {
        match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
            ["cd", dir, ..] => {
                if let Some(dir) = literal_dir(dir, &here) {
                    here = dir.clone();
                    moves.push(DirMove::Cd(dir));
                }
            }
            ["git", "-C", dir, ..] => moves.extend(literal_dir(dir, &here).map(DirMove::GitC)),
            _ => {}
        }
    }
    moves
}

fn command_dirs(command: &str, cwd: &Path) -> impl Iterator<Item = PathBuf> {
    dir_moves(command, cwd).into_iter().map(|dir_move| match dir_move {
        DirMove::Cd(dir) | DirMove::GitC(dir) => dir,
    })
}

/// The directory the command's last `cd` moved to.
fn last_cd_target(command: &str, cwd: &Path) -> Option<PathBuf> {
    dir_moves(command, cwd).into_iter().rev().find_map(|dir_move| match dir_move {
        DirMove::Cd(dir) => Some(dir),
        DirMove::GitC(_) => None,
    })
}

/// The words of each simple command in a list joined by `&&`, `||`, `;`, `|` or a newline.
fn simple_commands(command: &str) -> impl Iterator<Item = Vec<String>> + '_ {
    command
        .split(['\n', ';', '|', '&'])
        .filter_map(|part| shell_words(part.trim().trim_start_matches('(')))
}

const PATCH_CUT_NOTE: &str = "[The rest of this patch is not shown: it is too large.]";

/// The patch kept to `DIFF_MAX_LINES` lines; when that or the byte cap (`cut`) shortened it, it ends
/// after its last whole line with `PATCH_CUT_NOTE`.
fn patch_within_limits(patch: &str, cut: bool) -> String {
    let line_cut = patch
        .match_indices('\n')
        .nth(DIFF_MAX_LINES as usize - 1)
        .map(|(index, _)| index + 1)
        .filter(|&end| end < patch.len());
    if line_cut.is_none() && !cut {
        return patch.to_string();
    }
    let within = &patch[..line_cut.unwrap_or(patch.len())];
    let whole_lines = &within[..within.rfind('\n').map_or(0, |index| index + 1)];
    format!("{whole_lines}{PATCH_CUT_NOTE}\n")
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CommitFacts {
    sha: String,
    short_sha: String,
    subject: String,
    timestamp: u64,
    committed_at: u64,
    merge: bool,
    added: u32,
    removed: u32,
}

struct FactsLookup {
    facts: Option<CommitFacts>,
    checked_at: Instant,
}

/// A worktree's root, and whether it is a linked worktree rather than its repository's main checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Worktree {
    root: PathBuf,
    linked: bool,
}

struct WorktreeLookup {
    worktree: Option<Worktree>,
    checked_at: Instant,
}

/// A sha or a directory that did not resolve is asked again after this long: it may come back.
const MISSING_RETRY: Duration = Duration::from_secs(60);
/// The most commits, and the most directories, remembered at once; past it the memory starts over.
const FACTS_CAPACITY: usize = 4096;

/// What git says about each listed commit and which worktree each directory is in. A commit never
/// changes, so its facts are kept; whether it was pushed can change, so it is asked again on every
/// read, and so is each worktree's reflog.
#[derive(Default)]
pub struct SessionCommitsCache {
    facts: Mutex<HashMap<(PathBuf, String), FactsLookup>>,
    worktrees: Mutex<HashMap<PathBuf, WorktreeLookup>>,
}

struct ResolvedCommit {
    branch: Option<String>,
    dir: PathBuf,
    facts: CommitFacts,
}

/// The commits a worktree's reflog shows were made since the session started, oldest first, and the
/// commits that an amendment replaced.
#[derive(Debug, Default, PartialEq, Eq)]
struct ReflogCommits {
    made: Vec<(String, Option<String>)>,
    amended_away: HashSet<String>,
}

impl SessionCommitsCache {
    /// The session's commits that still exist, in the order they were made.
    pub async fn commits(&self, work: &RecordedGitWork) -> Vec<SessionCommit> {
        let resolved = self.resolve(work).await;
        let mut unpushed: HashMap<&Path, HashSet<String>> = HashMap::new();
        for dir in resolved.iter().map(|commit| commit.dir.as_path()) {
            if unpushed.contains_key(dir) {
                continue;
            }
            let shas: Vec<&str> = resolved
                .iter()
                .filter(|commit| commit.dir == dir)
                .map(|commit| commit.facts.sha.as_str())
                .collect();
            unpushed.insert(dir, unpushed_shas(dir, &shas).await);
        }
        let pushed: Vec<bool> = resolved
            .iter()
            .map(|commit| !unpushed[commit.dir.as_path()].contains(&commit.facts.sha))
            .collect();
        resolved
            .into_iter()
            .zip(pushed)
            .map(|(commit, pushed)| SessionCommit {
                pushed,
                sha: commit.facts.sha,
                short_sha: commit.facts.short_sha,
                subject: commit.facts.subject,
                branch: commit.branch,
                timestamp: commit.facts.timestamp,
                added: commit.facts.added,
                removed: commit.facts.removed,
                merge: commit.facts.merge,
            })
            .collect()
    }

    /// `git show --stat --patch` of a commit `commits` lists, by its full sha; a merge shows what it
    /// brought into its first parent. A patch longer than a diff may be is cut at a line, with a note.
    pub async fn patch(&self, work: &RecordedGitWork, sha: &str) -> Option<String> {
        let resolved = self.resolve(work).await;
        let commit = resolved.iter().find(|commit| commit.facts.sha == sha)?;
        let git = ReadOnlyGit::open(&commit.dir).await?;
        let args = ["show", "--stat", "--patch", "--diff-merges=first-parent", "--format=fuller", &commit.facts.sha, "--"];
        let (bytes, cut) = git.stdout_up_to(&args, DIFF_MAX_BYTES).await?;
        Some(patch_within_limits(&String::from_utf8_lossy(&bytes), cut))
    }

    async fn resolve(&self, work: &RecordedGitWork) -> Vec<ResolvedCommit> {
        let mut candidates: Vec<RecordedCommit> = Vec::new();
        let mut amended_away: HashSet<String> = HashSet::new();
        if let Some(started_at_ms) = work.started_at_ms {
            for root in self.linked_worktrees(&work.work_dirs).await {
                let reflog = reflog_commits_of(&root, started_at_ms / 1000).await;
                amended_away.extend(reflog.amended_away);
                candidates.extend(reflog.made.into_iter().map(|(sha, branch)| RecordedCommit {
                    sha,
                    branch,
                    dirs: vec![root.clone()],
                    amended: false,
                }));
            }
        }
        let recorded = self
            .with_amendments_applied(&work.commits)
            .await
            .into_iter()
            .filter(|commit| !amended_away.iter().any(|gone| same_commit(gone, &commit.sha)));
        let mut listed: Vec<RecordedCommit> = Vec::new();
        for commit in recorded.chain(candidates) {
            if !listed.iter().any(|known| same_commit(&known.sha, &commit.sha)) {
                listed.push(commit);
            }
        }
        let mut resolved: Vec<ResolvedCommit> = Vec::new();
        for commit in listed {
            for dir in &commit.dirs {
                if let Some(facts) = self.facts_of(dir, &commit.sha).await {
                    if !resolved.iter().any(|known| known.facts.sha == facts.sha) {
                        resolved.push(ResolvedCommit { branch: commit.branch.clone(), dir: dir.clone(), facts });
                    }
                    break;
                }
            }
        }
        resolved.sort_by_key(|commit| commit.facts.committed_at);
        resolved
    }

    /// The recorded commits with each amendment in the place of the commit it amended, matched by the
    /// worktree its first directory is in, or by that directory when it is in none.
    async fn with_amendments_applied(&self, commits: &[RecordedCommit]) -> Vec<RecordedCommit> {
        let mut worktrees = Vec::with_capacity(commits.len());
        for commit in commits {
            let worktree = match commit.dirs.first() {
                Some(dir) => self.worktree_of(dir).await.map_or_else(|| dir.clone(), |worktree| worktree.root),
                None => PathBuf::new(),
            };
            worktrees.push(worktree);
        }
        with_amendments_applied(commits, &worktrees)
    }

    /// The roots of the linked worktrees among `dirs`, without repeats, as many as `MAX_WORKTREES`.
    async fn linked_worktrees(&self, dirs: &[PathBuf]) -> Vec<PathBuf> {
        let mut roots = Vec::new();
        for dir in dirs {
            if roots.len() >= MAX_WORKTREES {
                break;
            }
            if let Some(Worktree { root, linked: true }) = self.worktree_of(dir).await {
                if !roots.contains(&root) {
                    roots.push(root);
                }
            }
        }
        roots
    }

    async fn worktree_of(&self, dir: &Path) -> Option<Worktree> {
        if let Some(lookup) = self.worktrees.lock().ok()?.get(dir) {
            if lookup.worktree.is_some() || lookup.checked_at.elapsed() < MISSING_RETRY {
                return lookup.worktree.clone();
            }
        }
        let worktree = if tokio::fs::metadata(dir).await.is_ok_and(|meta| meta.is_dir()) {
            find_worktree(dir).await
        } else {
            None
        };
        if let Ok(mut cache) = self.worktrees.lock() {
            if cache.len() >= FACTS_CAPACITY {
                cache.clear();
            }
            cache.insert(dir.to_path_buf(), WorktreeLookup { worktree: worktree.clone(), checked_at: Instant::now() });
        }
        worktree
    }

    async fn facts_of(&self, dir: &Path, sha: &str) -> Option<CommitFacts> {
        let key = (dir.to_path_buf(), sha.to_string());
        if let Some(lookup) = self.facts.lock().ok()?.get(&key) {
            if lookup.facts.is_some() || lookup.checked_at.elapsed() < MISSING_RETRY {
                return lookup.facts.clone();
            }
        }
        let facts = match ReadOnlyGit::open(dir).await {
            Some(git) => commit_facts(&git, sha).await,
            None => None,
        };
        if let Ok(mut cache) = self.facts.lock() {
            if cache.len() >= FACTS_CAPACITY {
                cache.clear();
            }
            cache.insert(key, FactsLookup { facts: facts.clone(), checked_at: Instant::now() });
        }
        facts
    }
}

async fn find_worktree(dir: &Path) -> Option<Worktree> {
    let git = ReadOnlyGit::open(dir).await?;
    let out = git
        .stdout_if_ok(&["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"])
        .await?;
    let mut lines = out.lines();
    let (root, git_dir, common_dir) = (lines.next()?, lines.next()?, lines.next()?);
    Some(Worktree { root: PathBuf::from(root), linked: git_dir != common_dir })
}

const REFLOG_FORMAT: &str = "--format=%H%x00%gd%x00%gs%x00%P";

async fn reflog_commits_of(root: &Path, since_sec: u64) -> ReflogCommits {
    let Some(git) = ReadOnlyGit::open(root).await else {
        return ReflogCommits::default();
    };
    let branch = git
        .stdout_if_ok(&["symbolic-ref", "--short", "-q", "HEAD"])
        .await
        .map(|out| out.trim().to_string())
        .filter(|branch| !branch.is_empty());
    let max = format!("--max-count={MAX_REFLOG_ENTRIES}");
    let out = git
        .stdout_if_ok(&["log", "--walk-reflogs", "--date=unix", REFLOG_FORMAT, &max, "HEAD", "--"])
        .await
        .unwrap_or_default();
    parse_reflog(&out, since_sec, branch)
}

struct ReflogEntry<'a> {
    sha: &'a str,
    at_sec: u64,
    action: &'a str,
    message: &'a str,
    parents: usize,
}

fn reflog_entry(line: &str) -> Option<ReflogEntry<'_>> {
    let mut fields = line.splitn(4, '\0');
    let sha = fields.next().filter(|sha| is_sha(sha))?;
    let at_sec = fields.next()?.split_once("@{")?.1.strip_suffix('}')?.parse().ok()?;
    let (action, message) = fields.next()?.split_once(": ").unwrap_or(("", ""));
    let parents = fields.next()?.split_whitespace().count();
    Some(ReflogEntry { sha, at_sec, action, message, parents })
}

/// Whether a reflog entry is HEAD moving onto a commit it just made. A merge or pull made one only when
/// it did not fast-forward.
fn made_a_commit(entry: &ReflogEntry) -> bool {
    match entry.action {
        "commit" | "commit (initial)" | "commit (amend)" | "commit (merge)" | "cherry-pick" | "revert" => true,
        action => (action.starts_with("merge ") || action == "pull" || action.starts_with("pull "))
            && entry.parents > 1,
    }
}

/// The branch a `checkout: moving from <from> to <to>` left, when it was on one.
fn left_branch(entry: &ReflogEntry) -> Option<Option<String>> {
    if entry.action != "checkout" {
        return None;
    }
    let from = entry.message.strip_prefix("moving from ")?.split_once(" to ")?.0;
    Some((!is_sha(from) && !from.is_empty()).then(|| from.to_string()))
}

/// `git log --walk-reflogs` output, newest first, read back to `since_sec`. `branch` is where HEAD is
/// now; walking back past a checkout, a commit was made on the branch that checkout left.
fn parse_reflog(out: &str, since_sec: u64, branch: Option<String>) -> ReflogCommits {
    let entries: Vec<ReflogEntry> = out.lines().filter_map(reflog_entry).collect();
    let mut result = ReflogCommits::default();
    let mut branch = branch;
    for (i, entry) in entries.iter().enumerate() {
        if entry.at_sec < since_sec {
            break;
        }
        if let Some(left) = left_branch(entry) {
            branch = left;
        }
        if !made_a_commit(entry) {
            continue;
        }
        if entry.action == "commit (amend)" {
            result.amended_away.extend(entries.get(i + 1).map(|before| before.sha.to_string()));
        }
        if !result.made.iter().any(|(sha, _)| sha == entry.sha) {
            result.made.push((entry.sha.to_string(), branch.clone()));
        }
    }
    result.made.retain(|(sha, _)| !result.amended_away.contains(sha));
    result.made.reverse();
    result
}

const FACTS_FORMAT: &str = "--format=%H%x00%h%x00%at%x00%ct%x00%P%x00%s";

async fn commit_facts(git: &ReadOnlyGit<'_>, sha: &str) -> Option<CommitFacts> {
    let rev = format!("{sha}^{{commit}}");
    let out = git
        .stdout_if_ok(&["log", "-1", FACTS_FORMAT, "--numstat", "--diff-merges=first-parent", &rev, "--"])
        .await?;
    parse_commit_facts(&out)
}

/// The first line of `FACTS_FORMAT` and the `--numstat` lines after it, binary files counting as none.
/// A merge counts the lines it brought into its first parent.
fn parse_commit_facts(out: &str) -> Option<CommitFacts> {
    let mut lines = out.lines();
    let mut head = lines.next()?.splitn(6, '\0');
    let sha = head.next().filter(|sha| is_sha(sha))?.to_string();
    let short_sha = head.next()?.to_string();
    let timestamp = head.next()?.parse::<u64>().ok()?.saturating_mul(1000);
    let committed_at = head.next()?.parse::<u64>().ok()?;
    let merge = head.next()?.split_whitespace().count() > 1;
    let subject = head.next()?.to_string();
    let (mut added, mut removed) = (0u32, 0u32);
    for line in lines {
        let mut cols = line.split('\t');
        let (Some(a), Some(d), Some(_)) = (cols.next(), cols.next(), cols.next()) else {
            continue;
        };
        added = added.saturating_add(a.parse().unwrap_or(0));
        removed = removed.saturating_add(d.parse().unwrap_or(0));
    }
    Some(CommitFacts { sha, short_sha, subject, timestamp, committed_at, merge, added, removed })
}

/// Which of `shas` no remote-tracking branch contains, in one git call. When git cannot answer,
/// every one counts as not pushed.
async fn unpushed_shas(dir: &Path, shas: &[&str]) -> HashSet<String> {
    let all = || shas.iter().map(|sha| sha.to_string()).collect();
    let Some(git) = ReadOnlyGit::open(dir).await else {
        return all();
    };
    let has_remote = git
        .stdout_if_ok(&["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/"])
        .await
        .is_some_and(|out| !out.trim().is_empty());
    if !has_remote {
        return all();
    }
    let mut args = vec!["rev-list"];
    args.extend_from_slice(shas);
    args.extend(["--not", "--remotes", "--"]);
    match git.stdout_if_ok(&args).await {
        Some(out) => {
            let unreached: HashSet<&str> = out.lines().collect();
            shas.iter().filter(|sha| unreached.contains(*sha)).map(|sha| sha.to_string()).collect()
        }
        None => all(),
    }
}

/// The pull request a work recorded, with the title GitHub gave it as far as it has been looked up.
pub fn pull_request(
    work: &RecordedGitWork,
    github: Option<&crate::github_details::GithubDetailsCache>,
) -> Option<SessionPullRequest> {
    let recorded = work.pull_request.as_ref()?;
    let title = github.and_then(|github| {
        let mut links = [crate::session_links::link_to(&recorded.url)];
        github.annotate(&mut links);
        let [link] = links;
        link.github.and_then(|g| g.title)
    });
    Some(SessionPullRequest { number: recorded.number, url: recorded.url.clone(), title })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{git, init_repo};
    use serde_json::json;

    const CWD: &str = "/work/app";

    fn bash_call(id: &str, command: &str) -> String {
        json!({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": id, "name": "Bash", "input": {"command": command}}
        ]}})
        .to_string()
    }

    fn bash_result(id: &str, tool_use_result: Value) -> String {
        json!({"type": "user", "cwd": CWD, "gitBranch": "main", "toolUseResult": tool_use_result, "message": {"content": [
            {"type": "tool_result", "tool_use_id": id, "content": "ok"}
        ]}})
        .to_string()
    }

    fn commit_op(id: &str, command: &str, commit: Value) -> [String; 2] {
        [
            bash_call(id, command),
            bash_result(id, json!({"stdout": "", "gitOperation": {"commit": commit}})),
        ]
    }

    fn work_of(lines: &[String]) -> RecordedGitWork {
        recorded_git_work(&lines.join("\n"))
    }

    fn summary(work: &RecordedGitWork) -> Vec<(&str, Option<&str>, Vec<&str>)> {
        work.commits
            .iter()
            .map(|c| {
                (
                    c.sha.as_str(),
                    c.branch.as_deref(),
                    c.dirs.iter().map(|d| d.to_str().unwrap()).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn git_operation_commits_are_listed_in_order_with_their_branch() {
        let work = work_of(&[
            commit_op("b1", "git commit -m a", json!({"sha": "aaaa111", "kind": "committed", "branch": "feature/x"})).as_slice(),
            &commit_op("b2", "git commit -m b", json!({"sha": "BBBB222", "kind": "committed"})),
        ]
        .concat());
        assert_eq!(
            summary(&work),
            vec![("aaaa111", Some("feature/x"), vec![CWD]), ("bbbb222", Some("main"), vec![CWD])]
        );
    }

    #[test]
    fn a_push_alone_records_no_commit_and_the_last_created_pull_request_is_kept() {
        let pr = |id: &str, number: u64, action: &str, url: Option<&str>| {
            let mut pr = json!({"number": number, "action": action});
            if let Some(url) = url {
                pr["url"] = json!(url);
            }
            [bash_call(id, "gh pr"), bash_result(id, json!({"gitOperation": {"push": {"branch": "x"}, "pr": pr}}))]
        };
        let work = work_of(&[
            pr("p1", 1, "created", Some("https://github.com/o/r/pull/1")).as_slice(),
            &pr("p2", 2, "created", Some("https://github.com/o/r/pull/2")),
            &pr("p3", 3, "merged", Some("https://github.com/o/r/pull/3")),
            &pr("p4", 4, "created", None),
            &pr("p6", 0, "created", Some("https://github.com/o/r/pull/0")),
            &pr("p5", 5, "created", Some("javascript:alert(1)")),
        ]
        .concat());
        assert!(work.commits.is_empty());
        assert_eq!(
            work.pull_request,
            Some(RecordedPullRequest { number: 2, url: "https://github.com/o/r/pull/2".into() })
        );
    }

    #[test]
    fn stdout_is_read_when_the_operation_was_not_recorded() {
        let stdout = |text: &str| json!({"stdout": text});
        let work = work_of(&[
            bash_call("b1", "git commit -m one"),
            bash_result("b1", stdout("[feature/y 1a2b3c4] One\n 1 file changed")),
            bash_call("b2", "git commit -m root"),
            bash_result("b2", stdout("[main (root-commit) 5d6e7f8] Root")),
            bash_call("b3", "git commit -m detached"),
            bash_result("b3", stdout("[detached HEAD 9a9a9a9] Detached")),
            bash_call("b4", "git log --oneline"),
            bash_result("b4", stdout("[main deadbee] Not a commit made here")),
            bash_call("b5", "git commit -m nothing"),
            bash_result("b5", stdout("nothing to commit, working tree clean")),
        ]);
        assert_eq!(
            summary(&work),
            vec![
                ("1a2b3c4", Some("feature/y"), vec![CWD]),
                ("5d6e7f8", Some("main"), vec![CWD]),
                ("9a9a9a9", Some("main"), vec![CWD]),
            ]
        );
    }

    #[test]
    fn an_amendment_replaces_the_latest_commit_of_its_worktree_and_branch() {
        let work = work_of(&[
            commit_op("b1", "git commit -m a", json!({"sha": "aaaa111", "kind": "committed", "branch": "x"})).as_slice(),
            &commit_op("b2", "git commit -m b", json!({"sha": "bbbb222", "kind": "committed", "branch": "y"})),
            &commit_op("b3", "cd /work/lib && git commit -m c", json!({"sha": "cccc333", "kind": "committed", "branch": "x"})),
            &[
                bash_call("b4", "git commit --amend --no-edit"),
                bash_result("b4", json!({"stdout": "[x dddd444] A again", "gitOperation": {"commit": {"sha": "dddd444", "kind": "amended"}}})),
            ],
        ]
        .concat());
        assert_eq!(work.commits.iter().map(|c| c.amended).collect::<Vec<_>>(), vec![false, false, false, true]);
        let first_dirs: Vec<PathBuf> = work.commits.iter().map(|c| c.dirs[0].clone()).collect();
        let applied = with_amendments_applied(&work.commits, &first_dirs);
        assert_eq!(
            applied.iter().map(|c| (c.sha.as_str(), c.branch.as_deref())).collect::<Vec<_>>(),
            vec![("bbbb222", Some("y")), ("cccc333", Some("x")), ("dddd444", Some("x"))]
        );
    }

    #[test]
    fn a_commit_recorded_twice_is_listed_once() {
        let work = work_of(&[
            commit_op("b1", "git commit -m a", json!({"sha": "aaaa1111", "kind": "committed"})).as_slice(),
            &commit_op("b2", "git show", json!({"sha": "aaaa111", "kind": "committed"})),
        ]
        .concat());
        assert_eq!(work.commits.len(), 1);
    }

    #[test]
    fn a_cd_before_the_commit_is_tried_before_the_line_cwd() {
        let commit = json!({"sha": "aaaa111", "kind": "committed"});
        let work = work_of(&[
            commit_op("b1", "cd /work/lib && git commit -m a", commit.clone()).as_slice(),
            &commit_op("b2", "cd 'sub dir'; git commit -m a2", json!({"sha": "bbbb222", "kind": "committed"})),
            &commit_op("b3", "cd ~/elsewhere && git commit", json!({"sha": "cccc333", "kind": "committed"})),
            &commit_op("b4", "cd /work/app && git commit", json!({"sha": "dddd444", "kind": "committed"})),
        ]
        .concat());
        let dirs: Vec<Vec<&str>> = summary(&work).into_iter().map(|(_, _, dirs)| dirs).collect();
        assert_eq!(
            dirs,
            vec![vec!["/work/lib", CWD], vec!["/work/app/sub dir", CWD], vec![CWD], vec![CWD]]
        );
    }

    #[test]
    fn sidechain_meta_compact_and_bad_lines_are_skipped() {
        let mut lines: Vec<String> = commit_op("b1", "git commit", json!({"sha": "aaaa111", "kind": "committed"})).to_vec();
        for (n, flag) in ["isSidechain", "isMeta", "isCompactSummary"].iter().enumerate() {
            for line in commit_op(&format!("x{n}"), "git commit", json!({"sha": format!("bbbb22{n}"), "kind": "committed"})) {
                let mut entry: Value = serde_json::from_str(&line).unwrap();
                entry[flag] = json!(true);
                lines.push(entry.to_string());
            }
        }
        lines.extend([
            "not json".to_string(),
            "{\"type\":\"user\",\"toolUseResult\":".to_string(),
            bash_result("none", json!("Error: a string result")),
            bash_result("none", json!({"gitOperation": {"commit": {"sha": "not-hex", "kind": "committed"}}})),
            json!({"type": "user", "toolUseResult": {"gitOperation": {"commit": {"sha": "eeee555"}}}}).to_string(),
        ]);
        assert_eq!(summary(&work_of(&lines)), vec![("aaaa111", Some("main"), vec![CWD])]);
    }

    fn line_in(cwd: &str, timestamp: &str, commands: &[&str]) -> String {
        let calls: Vec<Value> = commands
            .iter()
            .enumerate()
            .map(|(n, command)| json!({"type": "tool_use", "id": format!("c{n}"), "name": "Bash", "input": {"command": command}}))
            .collect();
        json!({"type": "assistant", "cwd": cwd, "timestamp": timestamp, "message": {"content": calls}}).to_string()
    }

    fn dirs_of(work_dirs: &[PathBuf]) -> Vec<&str> {
        work_dirs.iter().map(|d| d.to_str().unwrap()).collect()
    }

    #[test]
    fn the_session_starts_at_its_first_timestamp_and_works_in_each_cwd_and_cd_target() {
        let work = work_of(&[
            "{\"type\":\"summary\"}".to_string(),
            line_in("/work/app", "2026-01-02T03:04:05.678Z", &["cd ../lib && git status", "cd \"my dir\"; cd ./sub; ls"]),
            line_in("/work/app", "2026-01-02T04:00:00.000Z", &["cd ~/x && ls", "cd $HOME", "cd -", "git -C ../other commit -q -m x"]),
            line_in("/work/acme-1", "2026-01-02T05:00:00.000Z", &["(cd ../../top && make)", "cd 'unclosed"]),
        ]);
        assert_eq!(work.started_at_ms, Some(1_767_323_045_678));
        assert_eq!(
            dirs_of(&work.work_dirs),
            vec!["/work/app", "/work/lib", "/work/app/my dir", "/work/app/my dir/sub", "/work/other", "/work/acme-1", "/top"]
        );
    }

    #[test]
    fn a_subagent_transcript_gives_the_directories_it_worked_in() {
        let mut line: Value = serde_json::from_str(&line_in("/work/acme-2", "2026-01-02T03:04:05Z", &["cd /work/acme-3 && git commit -q -m x"])).unwrap();
        line["isSidechain"] = json!(true);
        assert_eq!(dirs_of(&subagent_work_dirs(&line.to_string())), vec!["/work/acme-2", "/work/acme-3"]);
    }

    #[test]
    fn the_directories_a_transcript_and_a_session_work_in_are_capped() {
        let lines: Vec<String> = (0..TRANSCRIPT_WORK_DIRS + 5)
            .map(|n| line_in(&format!("/work/{n}"), "2026-01-02T03:04:05Z", &[]))
            .collect();
        let mut work = work_of(&lines);
        assert_eq!(work.work_dirs.len(), TRANSCRIPT_WORK_DIRS);
        let subagents: Vec<Vec<PathBuf>> = (0..WORK_DIRS_CAPACITY)
            .map(|n| vec![PathBuf::from(format!("/sub/{n}")), PathBuf::from("/work/0")])
            .collect();
        work.add_subagent_work_dirs(&subagents);
        assert_eq!(work.work_dirs.len(), WORK_DIRS_CAPACITY);
    }

    #[test]
    fn each_subagent_s_first_directory_comes_before_any_subagent_s_later_ones() {
        let mut work = RecordedGitWork::default();
        work.add_subagent_work_dirs(&[
            vec![PathBuf::from("/a/1"), PathBuf::from("/a/2"), PathBuf::from("/a/3")],
            vec![PathBuf::from("/b/1"), PathBuf::from("/a/1")],
        ]);
        assert_eq!(dirs_of(&work.work_dirs), vec!["/a/1", "/b/1", "/a/2", "/a/3"]);
    }

    fn reflog_line(sha: char, at: u64, subject: &str, parents: usize) -> String {
        let sha = sha.to_string().repeat(40);
        format!("{sha}\0HEAD@{{{at}}}\0{subject}\0{}", vec!["0".repeat(40); parents].join(" "))
    }

    #[test]
    fn the_reflog_lists_the_commits_made_since_the_start_on_the_branch_they_were_made_on() {
        let out = [
            reflog_line('9', 190, "merge side: Merge made by the 'ort' strategy.", 2),
            reflog_line('8', 180, "merge main: Fast-forward", 1),
            reflog_line('7', 170, "rebase (finish): returning to refs/heads/feat", 1),
            reflog_line('6', 160, "reset: moving to HEAD~1", 1),
            reflog_line('5', 150, "checkout: moving from side to feat", 1),
            reflog_line('4', 140, "revert: Revert \"b\"", 1),
            reflog_line('3', 130, "commit (amend): b again", 1),
            reflog_line('2', 120, "commit: b", 1),
            reflog_line('1', 110, "cherry-pick: a", 1),
            reflog_line('0', 90, "commit: before the session", 1),
        ]
        .join("\n");
        let reflog = parse_reflog(&out, 100, Some("feat".into()));
        let made: Vec<(char, Option<&str>)> =
            reflog.made.iter().map(|(sha, branch)| (sha.chars().next().unwrap(), branch.as_deref())).collect();
        assert_eq!(made, vec![('1', Some("side")), ('3', Some("side")), ('4', Some("side")), ('9', Some("feat"))]);
        assert_eq!(reflog.amended_away, HashSet::from(["2".repeat(40)]));
        assert_eq!(parse_reflog("", 0, None), ReflogCommits::default());
    }

    // ---- git ----

    fn commit_file(repo: &Path, name: &str, text: &str, message: &str) -> String {
        std::fs::write(repo.join(name), text).unwrap();
        git(repo, &["add", name]);
        git(repo, &["commit", "-q", "-m", message]);
        head(repo)
    }

    fn head(repo: &Path) -> String {
        let out = std::process::Command::new("git").arg("-C").arg(repo).args(["rev-parse", "HEAD"]).output().unwrap();
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    }

    fn recorded(sha: &str, dirs: &[&Path]) -> RecordedCommit {
        RecordedCommit {
            sha: sha.to_string(),
            branch: Some("main".into()),
            dirs: dirs.iter().map(|d| d.to_path_buf()).collect(),
            amended: false,
        }
    }

    #[tokio::test]
    async fn commits_carry_their_facts_and_whether_a_remote_branch_has_them() {
        let tmp = tempfile::tempdir().unwrap();
        let (repo, remote) = (tmp.path().join("repo"), tmp.path().join("remote.git"));
        std::fs::create_dir_all(&repo).unwrap();
        init_repo(&repo);
        git(tmp.path(), &["init", "-q", "--bare", "remote.git"]);
        git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
        let pushed = commit_file(&repo, "a.txt", "one\ntwo\n", "Add a");
        git(&repo, &["push", "-q", "origin", "main"]);
        let local = commit_file(&repo, "a.txt", "one\nthree\nfour\n", "Change a");
        let elsewhere = tmp.path().join("not-a-repo");
        std::fs::create_dir_all(&elsewhere).unwrap();

        let work = RecordedGitWork {
            commits: vec![
                recorded(&pushed[..9], &[&elsewhere, &repo]),
                recorded(&local[..7], &[&repo]),
                recorded("0123456789", &[&repo]),
            ],
            ..Default::default()
        };
        let cache = SessionCommitsCache::default();
        let commits = cache.commits(&work).await;
        let summary: Vec<_> = commits
            .iter()
            .map(|c| (c.sha.as_str(), c.subject.as_str(), c.added, c.removed, c.pushed))
            .collect();
        assert_eq!(
            summary,
            vec![(pushed.as_str(), "Add a", 2, 0, true), (local.as_str(), "Change a", 2, 1, false)]
        );
        assert_eq!(commits[1].short_sha, local[..commits[1].short_sha.len()]);
        assert!(commits[0].timestamp > 1_600_000_000_000);
        assert_eq!(commits[0].branch.as_deref(), Some("main"));

        git(&repo, &["push", "-q", "origin", "main"]);
        assert!(cache.commits(&work).await.iter().all(|c| c.pushed));
    }

    const SESSION_START_SEC: u64 = 1_700_000_000;

    /// git with its committer (and so its reflog) time set `offset` seconds after the session start.
    fn git_at(dir: &Path, offset: i64, args: &[&str]) {
        let at = SESSION_START_SEC as i64 + offset;
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_COMMITTER_DATE", format!("{at} +0000"))
            .env("GIT_AUTHOR_DATE", format!("{at} +0000"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?} failed");
    }

    fn commit_at(dir: &Path, offset: i64, name: &str, message: &str, quiet_args: &[&str]) -> String {
        std::fs::write(dir.join(name), message).unwrap();
        git_at(dir, offset, &["add", name]);
        let mut args = vec!["commit", "-q", "-m", message];
        args.extend_from_slice(quiet_args);
        git_at(dir, offset, &args);
        head(dir)
    }

    /// A main checkout and a linked worktree of it on `feat`, with a side branch made before the session.
    fn main_and_worktree(tmp: &Path) -> (PathBuf, PathBuf) {
        let (main, worktree) = (tmp.join("acme"), tmp.join("acme-1-feat"));
        std::fs::create_dir_all(&main).unwrap();
        init_repo(&main);
        git_at(&main, -300, &["worktree", "add", "-q", "-b", "feat", worktree.to_str().unwrap()]);
        git_at(&worktree, -200, &["checkout", "-q", "-b", "side"]);
        commit_at(&worktree, -190, "side.txt", "Side", &[]);
        git_at(&worktree, -180, &["checkout", "-q", "feat"]);
        commit_at(&worktree, -100, "early.txt", "Before the session", &[]);
        (main, worktree)
    }

    fn session(dirs: &[&Path], commits: Vec<RecordedCommit>) -> RecordedGitWork {
        RecordedGitWork {
            commits,
            pull_request: None,
            started_at_ms: Some(SESSION_START_SEC * 1000),
            work_dirs: dirs.iter().map(|d| d.to_path_buf()).collect(),
        }
    }

    #[tokio::test]
    async fn a_linked_worktree_lists_what_its_reflog_shows_was_committed_since_the_session_started() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, worktree) = main_and_worktree(tmp.path());
        let quiet = commit_at(&worktree, 10, "a.txt", "Quiet", &[]);
        let amended_away = commit_at(&worktree, 20, "b.txt", "To be amended", &[]);
        git_at(&worktree, 30, &["commit", "-q", "--amend", "-m", "Amended"]);
        git_at(&worktree, 40, &["merge", "-q", "--no-ff", "--no-edit", "side"]);
        let merge = head(&worktree);
        git_at(&worktree, 45, &["reset", "-q", "--hard", "HEAD"]);
        let recorded_on_main = commit_at(&main, 50, "c.txt", "Recorded on main", &[]);
        let unrecorded_on_main = commit_at(&main, 60, "d.txt", "Not recorded on main", &[]);
        let missing = tmp.path().join("removed");

        let work = session(
            &[&missing, &main, &worktree.join("sub-not-there"), &worktree],
            vec![recorded(&recorded_on_main, &[&main]), recorded(&amended_away[..10], &[&worktree])],
        );
        let cache = SessionCommitsCache::default();
        let commits = cache.commits(&work).await;
        let listed: Vec<(&str, Option<&str>)> =
            commits.iter().map(|c| (c.subject.as_str(), c.branch.as_deref())).collect();
        assert_eq!(
            listed,
            vec![
                ("Quiet", Some("feat")),
                ("Amended", Some("feat")),
                ("Merge branch 'side' into feat", Some("feat")),
                ("Recorded on main", Some("main")),
            ]
        );
        assert_eq!(commits[0].sha, quiet);
        assert_eq!(commits[2].sha, merge);
        assert_eq!(commits.iter().map(|c| c.merge).collect::<Vec<_>>(), vec![false, false, true, false]);
        assert_eq!((commits[2].added, commits[2].removed), (1, 0));
        assert!(cache.patch(&work, &merge).await.unwrap().contains("+Side"));
        assert!(cache.patch(&work, &quiet).await.unwrap().contains("Quiet"));
        assert_eq!(cache.patch(&work, &unrecorded_on_main).await, None);
        assert_eq!(cache.patch(&work, &amended_away).await, None);
    }

    #[tokio::test]
    async fn a_subagent_s_worktree_is_read_after_the_main_transcript_worked_in_many_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, worktree) = main_and_worktree(tmp.path());
        let by_subagent = commit_at(&worktree, 10, "a.txt", "By a subagent", &[]);
        let lines: Vec<String> = (0..TRANSCRIPT_WORK_DIRS + 10)
            .map(|n| {
                let dir = main.join(format!("dir-{n}"));
                line_in(dir.to_str().unwrap(), "2023-11-14T22:13:20Z", &["git -C ../other status"])
            })
            .collect();
        let mut work = recorded_git_work(&lines.join("\n"));
        assert_eq!(work.started_at_ms, Some(SESSION_START_SEC * 1000));
        work.add_subagent_work_dirs(&[vec![worktree.clone()]]);
        let shas: Vec<String> = SessionCommitsCache::default().commits(&work).await.into_iter().map(|c| c.sha).collect();
        assert_eq!(shas, vec![by_subagent]);
    }

    #[tokio::test]
    async fn without_a_start_or_a_linked_worktree_only_recorded_commits_are_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, worktree) = main_and_worktree(tmp.path());
        commit_at(&worktree, 10, "a.txt", "Quiet", &[]);
        let recorded_on_main = commit_at(&main, 20, "c.txt", "Recorded on main", &[]);
        let cache = SessionCommitsCache::default();

        let mut work = session(&[&worktree], vec![recorded(&recorded_on_main, &[&main])]);
        work.started_at_ms = None;
        let subjects: Vec<String> = cache.commits(&work).await.into_iter().map(|c| c.subject).collect();
        assert_eq!(subjects, vec!["Recorded on main"]);

        let work = session(&[&main], Vec::new());
        assert!(cache.commits(&work).await.is_empty());
    }

    #[tokio::test]
    async fn an_amendment_from_another_directory_of_the_same_checkout_replaces_the_commit() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        let sub = repo.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        init_repo(&repo);
        let first = commit_file(&repo, "a.txt", "one\n", "Add a");
        git(&repo, &["commit", "-q", "--amend", "-m", "Add a again"]);
        let amendment = head(&repo);
        let amending = RecordedCommit { amended: true, ..recorded(&amendment, &[&repo]) };
        let work = RecordedGitWork { commits: vec![recorded(&first, &[&sub]), amending], ..Default::default() };
        let shas: Vec<String> = SessionCommitsCache::default().commits(&work).await.into_iter().map(|c| c.sha).collect();
        assert_eq!(shas, vec![amendment]);
    }

    #[tokio::test]
    async fn without_a_remote_nothing_is_pushed() {
        let tmp = tempfile::tempdir().unwrap();
        init_repo(tmp.path());
        let sha = head(tmp.path());
        let work = RecordedGitWork { commits: vec![recorded(&sha, &[tmp.path()])], pull_request: None, ..Default::default() };
        let commits = SessionCommitsCache::default().commits(&work).await;
        assert_eq!(commits.len(), 1);
        assert!(!commits[0].pushed);
    }

    #[tokio::test]
    async fn a_patch_is_served_only_for_a_listed_commit() {
        let tmp = tempfile::tempdir().unwrap();
        init_repo(tmp.path());
        let listed = commit_file(tmp.path(), "b.txt", "bee\n", "Add b");
        let other = commit_file(tmp.path(), "c.txt", "sea\n", "Add c");
        let work = RecordedGitWork { commits: vec![recorded(&listed[..8], &[tmp.path()])], pull_request: None, ..Default::default() };
        let cache = SessionCommitsCache::default();
        let patch = cache.patch(&work, &listed).await.unwrap();
        assert!(patch.contains("Add b"));
        assert!(patch.contains("b.txt | 1 +"));
        assert!(patch.contains("+bee"));
        assert_eq!(cache.patch(&work, &other).await, None);
        assert_eq!(cache.patch(&work, &listed[..8]).await, None);
    }

    #[tokio::test]
    async fn a_patch_larger_than_a_diff_may_be_is_cut_at_a_line_with_a_note() {
        let tmp = tempfile::tempdir().unwrap();
        init_repo(tmp.path());
        let line = "x".repeat(1023);
        let text = format!("{line}\n").repeat((DIFF_MAX_BYTES / 1024 + 10) as usize);
        let sha = commit_file(tmp.path(), "big.txt", &text, "Add big");
        let work = RecordedGitWork { commits: vec![recorded(&sha, &[tmp.path()])], ..Default::default() };
        let patch = SessionCommitsCache::default().patch(&work, &sha).await.unwrap();
        assert!(patch.len() as u64 <= DIFF_MAX_BYTES + PATCH_CUT_NOTE.len() as u64 + 1);
        assert!(patch.contains("Add big"));
        let mut lines = patch.lines().rev();
        assert_eq!(lines.next(), Some(PATCH_CUT_NOTE));
        assert_eq!(lines.next(), Some(format!("+{line}").as_str()));
    }

    #[test]
    fn a_patch_with_too_many_lines_is_cut_with_a_note_and_a_short_one_is_kept_whole() {
        let long = "+a\n".repeat(DIFF_MAX_LINES as usize + 5);
        let cut = patch_within_limits(&long, false);
        assert_eq!(cut.lines().count(), DIFF_MAX_LINES as usize + 1);
        assert_eq!(cut.lines().last(), Some(PATCH_CUT_NOTE));
        let exact = "+a\n".repeat(DIFF_MAX_LINES as usize);
        assert_eq!(patch_within_limits(&exact, false), exact);
        assert_eq!(patch_within_limits("+a\n+b", true), format!("+a\n{PATCH_CUT_NOTE}\n"));
    }

    #[tokio::test]
    async fn the_pull_request_carries_its_title_once_github_answered() {
        use crate::github_details::{GithubDetails, GithubDetailsCache};
        use crate::protocol::GithubState;
        let github = GithubDetailsCache::with_fetch(
            std::sync::Arc::new(|_| {
                Box::pin(async {
                    Some(GithubDetails { title: "Add commits".into(), state: GithubState::Open, is_pull_request: true })
                })
            }),
            std::sync::Arc::new(Instant::now),
        );
        let work = RecordedGitWork {
            commits: Vec::new(),
            pull_request: Some(RecordedPullRequest { number: 7, url: "https://github.com/o/r/pull/7".into() }),
            ..Default::default()
        };
        let without_details = pull_request(&work, None).unwrap();
        assert_eq!((without_details.number, without_details.title), (7, None));
        let mut title = None;
        for _ in 0..100 {
            title = pull_request(&work, Some(&github)).and_then(|pr| pr.title);
            if title.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(title.as_deref(), Some("Add commits"));
        assert_eq!(pull_request(&RecordedGitWork::default(), Some(&github)), None);
    }

    #[test]
    fn numstat_totals_skip_binary_files() {
        let facts = parse_commit_facts("0123456789abcdef0123456789abcdef01234567\x000123456\x001700000000\x001700000001\x00aaaa111\x00Subject\n\n3\t1\ta.txt\n-\t-\tb.png\n2\t0\tc.txt\n").unwrap();
        assert_eq!((facts.added, facts.removed, facts.timestamp), (5, 1, 1_700_000_000_000));
        assert!(!facts.merge);
        let merge = parse_commit_facts("0123456789abcdef0123456789abcdef01234567\x000123456\x001700000000\x001700000001\x00aaaa111 bbbb222\x00Merge\n").unwrap();
        assert!(merge.merge);
        assert_eq!(parse_commit_facts(""), None);
    }
}
