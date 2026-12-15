use apogee_protocol::{DiffLine, DiffResult};
use similar::{ChangeTag, TextDiff};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

const MAX_DIFF_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DIFF_LINES: usize = 2000;

#[derive(Debug, Error)]
pub enum DiffError {
    #[error("path escapes repository boundary")]
    OutsideRepo,
    #[error("refused internal .git path")]
    GitInternalPath,
    #[error("file exceeds 2 MiB inline diff limit")]
    FileTooLarge,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

/// Resolve and validate that `relative_or_abs` stays strictly inside `repo_root` and outside `.git/`.
pub fn resolve_safe_repo_file(repo_root: &Path, target: &Path) -> Result<PathBuf, DiffError> {
    let root = fs::canonicalize(repo_root)?;
    let candidate = if target.is_absolute() {
        target.to_path_buf()
    } else {
        root.join(target)
    };
    let canon = fs::canonicalize(candidate)?;
    if !canon.starts_with(&root) {
        return Err(DiffError::OutsideRepo);
    }
    let rel = canon.strip_prefix(&root).map_err(|_| DiffError::OutsideRepo)?;
    if rel.components().any(|c| c.as_os_str() == ".git") {
        return Err(DiffError::GitInternalPath);
    }
    let meta = fs::metadata(&canon)?;
    if meta.len() > MAX_DIFF_FILE_BYTES {
        return Err(DiffError::FileTooLarge);
    }
    Ok(canon)
}

/// Pure-Rust Myers inline diff (zero `git.exe` subprocesses).
pub fn compute_text_diff(request_id: String, file_path: String, old_text: &str, new_text: &str) -> DiffResult {
    let diff = TextDiff::from_lines(old_text, new_text);
    let mut lines = Vec::new();
    let mut added: u32 = 0;
    let mut removed: u32 = 0;

    for change in diff.iter_all_changes() {
        let tag = match change.tag() {
            ChangeTag::Delete => {
                removed += 1;
                "-"
            }
            ChangeTag::Insert => {
                added += 1;
                "+"
            }
            ChangeTag::Equal => " ",
        };
        if lines.len() < MAX_DIFF_LINES {
            lines.push(DiffLine {
                tag: tag.to_string(),
                old_line: change.old_index().map(|i| (i + 1) as u32),
                new_line: change.new_index().map(|i| (i + 1) as u32),
                content: change.value().trim_end_matches(['\r', '\n']).to_string(),
            });
        }
    }

    DiffResult {
        request_id,
        file_path,
        added,
        removed,
        lines,
        error: None,
    }
}

/// Read current file safely inside `repo_root` and diff against `base_text`.
pub fn compute_repo_file_diff(
    request_id: String,
    repo_root: &Path,
    file_path: &str,
    base_text: &str,
) -> DiffResult {
    match resolve_safe_repo_file(repo_root, Path::new(file_path))
        .and_then(|p| Ok(fs::read_to_string(p)?))
    {
        Ok(current) => compute_text_diff(request_id, file_path.to_string(), base_text, &current),
        Err(err) => DiffResult {
            request_id,
            file_path: file_path.to_string(),
            added: 0,
            removed: 0,
            lines: Vec::new(),
            error: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_clean_myers_diff() {
        let res = compute_text_diff(
            "req-1".into(),
            "src/app.ts".into(),
            "alpha\nbeta\ngamma\n",
            "alpha\nbeta-2\ngamma\ndelta\n",
        );
        assert_eq!(res.added, 2);
        assert_eq!(res.removed, 1);
        assert!(res.error.is_none());
    }
}
