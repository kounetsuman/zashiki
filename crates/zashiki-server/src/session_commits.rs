//! The commits a Claude Session made, for the session commits popover. Claude Code records each git
//! commit, push and pull request a Bash call made as the result line's `toolUseResult.gitOperation`;
//! an older transcript without it still has git's own `[branch sha] subject` line in the call's
//! stdout. What the commit holds and whether it was pushed is asked of its repository, read-only.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::git::ReadOnlyGit;
use crate::protocol::{SessionCommit, SessionPullRequest};

const BASH_TOOL: &str = "Bash";
const AMENDED_KIND: &str = "amended";
const CREATED_ACTION: &str = "created";

/// A commit the transcript recorded, and the directories its repository may be in, most likely first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedCommit {
    pub sha: String,
    pub branch: Option<String>,
    pub dirs: Vec<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedPullRequest {
    pub number: u64,
    pub url: String,
}

/// What a transcript recorded of a Claude Session's git work: its commits in the order they were made,
/// with an amended commit replaced by its amendment, and the pull request it created last.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RecordedGitWork {
    pub commits: Vec<RecordedCommit>,
    pub pull_request: Option<RecordedPullRequest>,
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
        let Some(entry) = main_entry(line) else {
            continue;
        };
        match entry.get("type").and_then(Value::as_str) {
            Some("assistant") => remember_commands(&entry, &mut commands),
            Some("user") => record_result(&entry, &commands, &mut work),
            _ => {}
        }
    }
    work
}

fn main_entry(line: &str) -> Option<Value> {
    let entry = serde_json::from_str::<Value>(line).ok()?;
    let flagged = |flag: &str| entry.get(flag).and_then(Value::as_bool) == Some(true);
    if flagged("isSidechain") || flagged("isMeta") || flagged("isCompactSummary") {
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

fn remember_commands(entry: &Value, commands: &mut HashMap<String, String>) {
    for item in content_items(entry) {
        if item.get("type").and_then(Value::as_str) != Some("tool_use")
            || item.get("name").and_then(Value::as_str) != Some(BASH_TOOL)
        {
            continue;
        }
        let id = item.get("id").and_then(Value::as_str);
        let command = item.get("input").and_then(|i| i.get("command")).and_then(Value::as_str);
        if let (Some(id), Some(command)) = (id, command) {
            commands.insert(id.to_string(), command.to_string());
        }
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
        .and_then(|(command, cwd)| cd_target(command, cwd))
        .into_iter()
        .collect();
    dirs.extend(cwd.filter(|cwd| !dirs.contains(cwd)));
    if dirs.is_empty() {
        return;
    }
    let branch = commit
        .branch
        .or_else(|| entry.get("gitBranch").and_then(Value::as_str).filter(|b| !b.is_empty()).map(str::to_string));
    add_commit(work, RecordedCommit { sha: commit.sha, branch, dirs }, commit.amended);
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
        number: pr.get("number").and_then(Value::as_u64)?,
        url: pr.get("url").and_then(Value::as_str).filter(|url| url.starts_with("https://"))?.to_string(),
    })
}

/// An amendment takes the place of the latest commit of the same repository and branch.
fn add_commit(work: &mut RecordedGitWork, commit: RecordedCommit, amended: bool) {
    if work.commits.iter().any(|known| same_commit(&known.sha, &commit.sha)) {
        return;
    }
    if amended {
        let replaced = work.commits.iter().rposition(|known| {
            known.dirs.first() == commit.dirs.first()
                && (known.branch.is_none() || commit.branch.is_none() || known.branch == commit.branch)
        });
        if let Some(position) = replaced {
            work.commits.remove(position);
        }
    }
    work.commits.push(commit);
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

/// The directory a command such as `cd repo && git commit …` moves to first.
fn cd_target(command: &str, cwd: &Path) -> Option<PathBuf> {
    let rest = command.trim_start().strip_prefix("cd ")?;
    let end = rest.find("&&").or_else(|| rest.find(';'))?;
    let dir = rest[..end].trim();
    let dir = ['"', '\'']
        .iter()
        .find_map(|quote| dir.strip_prefix(*quote).and_then(|d| d.strip_suffix(*quote)))
        .unwrap_or(dir);
    if dir.is_empty() || dir.starts_with('~') || dir.starts_with('$') {
        return None;
    }
    Some(cwd.join(dir))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CommitFacts {
    sha: String,
    short_sha: String,
    subject: String,
    timestamp: u64,
    added: u32,
    removed: u32,
}

struct FactsLookup {
    facts: Option<CommitFacts>,
    checked_at: Instant,
}

/// A sha that did not resolve is asked again after this long: the repository may come back.
const MISSING_RETRY: Duration = Duration::from_secs(60);
/// The most commits remembered at once; past it the memory starts over.
const FACTS_CAPACITY: usize = 4096;

/// What git says about each recorded commit. A commit never changes, so its facts are kept; whether
/// it was pushed can change, so it is asked again on every read.
#[derive(Default)]
pub struct SessionCommitsCache {
    facts: Mutex<HashMap<(PathBuf, String), FactsLookup>>,
}

struct ResolvedCommit<'a> {
    recorded: &'a RecordedCommit,
    dir: &'a Path,
    facts: CommitFacts,
}

impl SessionCommitsCache {
    /// The recorded commits that still exist, in the order they were made.
    pub async fn commits(&self, work: &RecordedGitWork) -> Vec<SessionCommit> {
        let resolved = self.resolve(work).await;
        let mut unpushed: HashMap<&Path, HashSet<String>> = HashMap::new();
        for dir in resolved.iter().map(|commit| commit.dir) {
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
        resolved
            .into_iter()
            .map(|commit| SessionCommit {
                pushed: !unpushed[commit.dir].contains(&commit.facts.sha),
                sha: commit.facts.sha,
                short_sha: commit.facts.short_sha,
                subject: commit.facts.subject,
                branch: commit.recorded.branch.clone(),
                timestamp: commit.facts.timestamp,
                added: commit.facts.added,
                removed: commit.facts.removed,
            })
            .collect()
    }

    /// `git show --stat --patch` of a commit `commits` lists, by its full sha.
    pub async fn patch(&self, work: &RecordedGitWork, sha: &str) -> Option<String> {
        let resolved = self.resolve(work).await;
        let commit = resolved.iter().find(|commit| commit.facts.sha == sha)?;
        let git = ReadOnlyGit::open(commit.dir).await?;
        git.stdout_if_ok(&["show", "--stat", "--patch", "--format=fuller", &commit.facts.sha, "--"])
            .await
    }

    async fn resolve<'a>(&self, work: &'a RecordedGitWork) -> Vec<ResolvedCommit<'a>> {
        let mut resolved = Vec::new();
        for recorded in &work.commits {
            for dir in &recorded.dirs {
                if let Some(facts) = self.facts_of(dir, &recorded.sha).await {
                    resolved.push(ResolvedCommit { recorded, dir, facts });
                    break;
                }
            }
        }
        resolved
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

const FACTS_FORMAT: &str = "--format=%H%x00%h%x00%at%x00%s";

async fn commit_facts(git: &ReadOnlyGit<'_>, sha: &str) -> Option<CommitFacts> {
    let rev = format!("{sha}^{{commit}}");
    let out = git
        .stdout_if_ok(&["log", "-1", FACTS_FORMAT, "--numstat", &rev, "--"])
        .await?;
    parse_commit_facts(&out)
}

/// The first line of `FACTS_FORMAT` and the `--numstat` lines after it, binary files counting as none.
fn parse_commit_facts(out: &str) -> Option<CommitFacts> {
    let mut lines = out.lines();
    let mut head = lines.next()?.splitn(4, '\0');
    let sha = head.next().filter(|sha| is_sha(sha))?.to_string();
    let short_sha = head.next()?.to_string();
    let timestamp = head.next()?.parse::<u64>().ok()?.saturating_mul(1000);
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
    Some(CommitFacts { sha, short_sha, subject, timestamp, added, removed })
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
    fn an_amendment_replaces_the_latest_commit_of_its_repository_and_branch() {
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
        assert_eq!(
            summary(&work).into_iter().map(|(sha, branch, _)| (sha, branch)).collect::<Vec<_>>(),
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
            pull_request: None,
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

    #[tokio::test]
    async fn without_a_remote_nothing_is_pushed() {
        let tmp = tempfile::tempdir().unwrap();
        init_repo(tmp.path());
        let sha = head(tmp.path());
        let work = RecordedGitWork { commits: vec![recorded(&sha, &[tmp.path()])], pull_request: None };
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
        let work = RecordedGitWork { commits: vec![recorded(&listed[..8], &[tmp.path()])], pull_request: None };
        let cache = SessionCommitsCache::default();
        let patch = cache.patch(&work, &listed).await.unwrap();
        assert!(patch.contains("Add b"));
        assert!(patch.contains("b.txt | 1 +"));
        assert!(patch.contains("+bee"));
        assert_eq!(cache.patch(&work, &other).await, None);
        assert_eq!(cache.patch(&work, &listed[..8]).await, None);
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
        let facts = parse_commit_facts("0123456789abcdef0123456789abcdef01234567\x000123456\x001700000000\x00Subject\n\n3\t1\ta.txt\n-\t-\tb.png\n2\t0\tc.txt\n").unwrap();
        assert_eq!((facts.added, facts.removed, facts.timestamp), (5, 1, 1_700_000_000_000));
        assert_eq!(parse_commit_facts(""), None);
    }
}
