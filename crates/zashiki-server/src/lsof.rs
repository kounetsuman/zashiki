//! lsof snapshot adapter for resident background-shell detection.
//! Returns the raw machine-readable output of `lsof -F pfn -n -P -w -a -d 1 [-p <pids>]`
//! (p=pid / f=fd / n=name, fd1 only, no host/port/user name lookups or warnings).
//! Parsing lives in `crate::shells`. lsof commonly exits non-zero while still emitting valid records
//! (some fds are unreadable), so the exit status is not gated; only a spawn failure falls back to an
//! empty string, i.e. treated as no live background shells.

use tokio::process::Command;

/// lsof CLI adapter.
pub struct LsofAdapter;

const FD1_ARGS: [&str; 8] = ["-F", "pfn", "-n", "-P", "-w", "-a", "-d", "1"];

/// The lsof arguments listing fd1 of `pids` only, without host, port, or user name lookups.
fn fd1_args(pids: &[i64]) -> Vec<String> {
    let pid_list = pids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    FD1_ARGS
        .iter()
        .map(|a| a.to_string())
        .chain(["-p".to_string(), pid_list])
        .collect()
}

impl LsofAdapter {
    /// fd1 of every process on the machine.
    pub async fn fd1_outputs(&self) -> String {
        run_lsof(FD1_ARGS.iter().map(|a| a.to_string()).collect()).await
    }

    /// fd1 of `pids` only (empty, without running lsof, when there are none).
    pub async fn fd1_outputs_of(&self, pids: &[i64]) -> String {
        if pids.is_empty() {
            return String::new();
        }
        run_lsof(fd1_args(pids)).await
    }
}

async fn run_lsof(args: Vec<String>) -> String {
    Command::new("lsof")
        .args(args)
        .output()
        .await
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fd1_args_select_fd1_of_the_given_pids_without_name_lookups() {
        assert_eq!(
            fd1_args(&[100, 200]),
            ["-F", "pfn", "-n", "-P", "-w", "-a", "-d", "1", "-p", "100,200"]
        );
    }

    #[tokio::test]
    async fn fd1_outputs_of_no_pids_is_empty() {
        assert_eq!(LsofAdapter.fd1_outputs_of(&[]).await, "");
    }

    #[tokio::test]
    async fn fd1_outputs_of_lists_only_the_given_pids() {
        let own = i64::from(std::process::id());
        let out = LsofAdapter.fd1_outputs_of(&[own]).await;
        let pids: Vec<&str> = out.lines().filter(|l| l.starts_with('p')).collect();
        assert_eq!(pids, vec![format!("p{own}")]);
    }

    #[tokio::test]
    async fn fd1_outputs_lists_pid_and_fd_records() {
        let out = LsofAdapter.fd1_outputs().await;
        assert!(
            out.lines().any(|l| l.starts_with('p')),
            "lsof -F output should contain pid records"
        );
    }
}
