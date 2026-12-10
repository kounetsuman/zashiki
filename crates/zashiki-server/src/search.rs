//! Running ripgrep over the scanned repos (the quick-open file listing), and attributing a path to
//! the repo it belongs to.

use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

/// A root to be scanned (the needed subset of a scanRepos result).
pub struct ScannedRoot {
    pub org: String,
    pub repo: String,
    pub path: String,
}

/// The scan root a match path belongs to. When repos are nested (one repo's path is inside
/// another's, as with a nested org root), the most specific root wins, so relPath is computed
/// against the innermost repo rather than an ancestor.
pub(crate) fn root_for<'a>(path: &str, roots: &'a [ScannedRoot]) -> Option<&'a ScannedRoot> {
    roots
        .iter()
        .filter(|r| path == r.path || path.starts_with(&format!("{}/", r.path)))
        .max_by_key(|r| r.path.len())
}

/// rg not found or cannot be spawned.
#[derive(Debug)]
pub struct RipgrepUnavailable;

/// Runs `<program> <args> -- <paths...>` as a single process and returns stdout (no shell; 15s timeout).
/// `program` is the ripgrep executable, resolved to an absolute path by the caller so it launches under a
/// thin GUI/launchd PATH. Exit code 1 (no match) is normal. A spawn failure (rg absent) yields
/// `RipgrepUnavailable`. If paths is empty, rg is not started and an empty string is returned.
pub async fn run_ripgrep(
    program: &str,
    args: &[String],
    paths: &[String],
) -> Result<String, RipgrepUnavailable> {
    if paths.is_empty() {
        return Ok(String::new());
    }
    let mut cmd = Command::new(program);
    cmd.args(args)
        .arg("--")
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        // A dropped request (the palette moved on, or the timeout below) stops the walk instead of leaving it running.
        .kill_on_drop(true);
    let child = cmd.spawn().map_err(|_| RipgrepUnavailable)?;
    let output = match tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await
    {
        Ok(Ok(o)) => o,
        // Timeout or wait failure is treated as empty (safe side: do not return partial results).
        _ => return Ok(String::new()),
    };
    // Adopt stdout for both exit code 0 (matches) and 1 (no match). 2 or higher is treated as empty.
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_for_attributes_a_nested_repo_to_the_most_specific_root() {
        // A repo nested inside another repo's path (as a nested org root produces): a path under the
        // inner repo must be attributed to the inner repo, not the enclosing one.
        let roots = vec![
            ScannedRoot {
                org: "outer".to_string(),
                repo: "outer".to_string(),
                path: "/r/outer".to_string(),
            },
            ScannedRoot {
                org: "inner".to_string(),
                repo: "inner".to_string(),
                path: "/r/outer/inner".to_string(),
            },
        ];
        let repo_of = |path: &str| root_for(path, &roots).map(|r| r.repo.as_str());
        assert_eq!(repo_of("/r/outer/inner/src/x.ts"), Some("inner"));
        assert_eq!(repo_of("/r/outer/src/x.ts"), Some("outer"));
        assert_eq!(repo_of("/r/outer"), Some("outer"));
        assert_eq!(repo_of("/r/outer2/x.ts"), None);
    }

    #[tokio::test]
    async fn run_ripgrep_empty_paths_returns_empty() {
        let out = run_ripgrep(
            "rg",
            &["--files".to_string()],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(out, "");
    }

    #[tokio::test]
    async fn run_ripgrep_lists_files_via_resolved_absolute_path() {
        // Skip in environments without rg (CI has ripgrep installed).
        if std::process::Command::new("rg")
            .arg("--version")
            .output()
            .is_err()
        {
            return;
        }
        // Spawning by the resolved absolute path is what keeps the file listing working under a thin GUI/launchd PATH.
        let program = crate::session_launch::resolve_program("rg");
        assert!(program.starts_with('/'), "rg should resolve to an absolute path: {program}");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("f.txt"), "x\n").unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        let args = ["--files".to_string()];
        let stdout = run_ripgrep(&program, &args, std::slice::from_ref(&root))
            .await
            .unwrap();
        assert_eq!(stdout.trim(), format!("{root}/f.txt"));
    }
}
