//! Repo-relative path validation (a decision-oriented pure function). Does not invoke git.
//! `cargo test` is the canonical spec.

/// Whether this is a Windows drive prefix (`^[A-Za-z]:[\\/]`).
fn has_windows_drive_prefix(file: &str) -> bool {
    let b = file.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// Whether the path is safe as a repo-relative path (a pure function guarding against path traversal).
/// Rejects absolute paths, `..`/`.` segments, empty segments, and NUL.
/// Allows a single trailing slash for an untracked directory (`dir/`).
pub fn is_safe_repo_relative_path(file: &str) -> bool {
    if file.is_empty() {
        return false;
    }
    if file.contains('\0') {
        return false;
    }
    if file.starts_with('/') {
        return false;
    }
    if has_windows_drive_prefix(file) {
        return false;
    }
    let trimmed = file.strip_suffix('/').unwrap_or(file);
    if trimmed.is_empty() {
        return false;
    }
    trimmed
        .split('/')
        .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_repo_relative_path_allows() {
        for p in [
            "a.ts",
            "dir/sub/a.ts",
            "newdir/",
            "日本語/ファイル.md",
            "-starts-with-dash.txt",
            "has space.txt",
            "we \"quoted\".txt",
            "line\nbreak.txt",
        ] {
            assert!(is_safe_repo_relative_path(p), "should allow {p:?}");
        }
    }

    #[test]
    fn safe_repo_relative_path_rejects() {
        for p in [
            "",
            "/abs/path.ts",
            "../escape.ts",
            "dir/../../escape.ts",
            "dir/..",
            "..",
            ".",
            "./a.ts",
            "dir//double.ts",
            "nul\0byte.ts",
            "C:\\windows\\path",
        ] {
            assert!(!is_safe_repo_relative_path(p), "should reject {p:?}");
        }
    }
}
