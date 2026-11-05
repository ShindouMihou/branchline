use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, os::unix::process::CommandExt, path::Path, process::{Command, Stdio}, time::Duration};
use wait_timeout::ChildExt;

const LIMIT: u64 = 2_097_152;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StagedFile {
    pub path: String,
    pub status: String,
    pub before_blob: String,
    pub before_mode: String,
    pub index_mode: String,
    pub index_blob: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub repository: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub staged_files: Vec<StagedFile>,
    #[serde(default)]
    pub conflicts: Vec<String>,
    #[serde(default)]
    pub operation: Option<String>,
    pub staged_digest: Option<String>,
    pub warnings: Vec<String>,
}

pub(super) fn read(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command.current_dir(root).process_group(0)
        .args(["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args).env("GIT_NO_LAZY_FETCH", "1").env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0").env("LC_ALL", "C")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_TRACE") { command.env_remove(key); }
    }
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] { command.env_remove(key); }
    let mut child = command.spawn().map_err(|_| "Git observation could not start.")?;
    let pipe = child.stdout.take().ok_or("Git observation output is unavailable.")?;
    let reader = std::thread::spawn(move || { let mut bytes = Vec::new(); pipe.take(LIMIT + 1).read_to_end(&mut bytes).map(|_| bytes) });
    let status = child.wait_timeout(Duration::from_secs(3));
    let status = match status {
        Ok(Some(status)) => status,
        _ => {
            unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
            let _ = child.kill(); let _ = child.wait(); let _ = reader.join();
            return Err("Git observation exceeded its time limit.".into());
        }
    };
    let bytes = reader.join().map_err(|_| "Git observation reader failed.")?.map_err(|_| "Git observation could not read output.")?;
    if bytes.len() as u64 > LIMIT { return Err("Git observation exceeded its output limit; file selection is incomplete.".into()); }
    if !status.success() { return Err("Git observation is unavailable in this repository state.".into()); }
    Ok(bytes)
}

fn text(bytes: Vec<u8>) -> Option<String> {
    String::from_utf8(bytes).ok().map(|s| s.strip_suffix('\n').unwrap_or(&s).to_owned())
}

fn staged(bytes: &[u8]) -> Option<Vec<StagedFile>> {
    let entries = bytes.split(|b| *b == 0).filter(|entry| !entry.is_empty()).collect::<Vec<_>>();
    if entries.len() % 2 != 0 { return None; }
    entries.chunks_exact(2).map(|pair| {
        let header = std::str::from_utf8(pair[0]).ok()?.split_whitespace().collect::<Vec<_>>();
        if header.len() != 5 || !header[0].starts_with(':') { return None; }
        Some(StagedFile { path: std::str::from_utf8(pair[1]).ok()?.into(), status: header[4].into(), before_mode: header[0].trim_start_matches(':').into(), index_mode: header[1].into(), before_blob: header[2].into(), index_blob: header[3].into() })
    }).collect()
}

fn operation(root: &Path) -> Result<String, String> {
    let directory = text(read(root, &["rev-parse", "--absolute-git-dir"])?).ok_or("Git directory could not be decoded.")?;
    for (marker, label) in [("rebase-merge", "rebase"), ("rebase-apply", "rebase / patch application"),
        ("MERGE_HEAD", "merge"), ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert")] {
        match std::fs::symlink_metadata(Path::new(&directory).join(marker)) {
            Ok(_) => return Ok(label.into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err("Git operation state could not be read.".into()),
        }
    }
    Ok("none".into())
}

fn collect_once(root: &Path) -> Snapshot {
    let mut snapshot = Snapshot { repository: root.to_string_lossy().into_owned(), ..Snapshot::default() };
    snapshot.branch = read(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().and_then(text);
    snapshot.head = read(root, &["rev-parse", "--verify", "HEAD"]).ok().and_then(text);
    match read(root, &["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-z"]) {
        Ok(bytes) => match staged(&bytes) {
            Some(files) => { snapshot.staged_digest = Some(format!("{:x}", Sha256::digest(&bytes))); snapshot.staged_files = files; }
            None => snapshot.warnings.push("Staged file metadata could not be decoded completely.".into()),
        },
        Err(error) => snapshot.warnings.push(error),
    }
    snapshot.conflicts = snapshot.staged_files.iter().filter(|file| file.status.starts_with('U')).map(|file| file.path.clone()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    match operation(root) { Ok(value) => snapshot.operation = Some(value), Err(error) => snapshot.warnings.push(error) }
    if snapshot.head.is_none() { snapshot.warnings.push("HEAD could not be resolved; this may be an unborn branch or an unavailable object.".into()); }
    snapshot
}

pub fn collect(root: &Path) -> Snapshot {
    let first = collect_once(root);
    let mut second = collect_once(root);
    if first != second {
        second.staged_digest = None;
        second.warnings.push("Git state changed while it was being observed. This is not a consistent snapshot; refresh before relying on it.".into());
    }
    second
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn git(root: &Path, args: &[&str]) {
        assert!(Command::new("git").current_dir(root).args(args).status().unwrap().success());
    }
    #[test]
    fn observes_unborn_index_blobs_without_changing_index_or_working_files() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path();
        git(root, &["init", "-q", "-b", "main"]);
        fs::write(root.join("a\tfile.txt"), "staged\n").unwrap(); git(root, &["add", "--", "a\tfile.txt"]);
        fs::write(root.join("a\tfile.txt"), "working\n").unwrap();
        let index = fs::read(root.join(".git/index")).unwrap(); let snapshot = collect(root);
        assert_eq!(snapshot.branch.as_deref(), Some("main")); assert!(snapshot.head.is_none());
        assert_eq!(snapshot.staged_files.len(), 1); assert_eq!(snapshot.staged_files[0].path, "a\tfile.txt");
        assert_eq!(snapshot.staged_files[0].status, "A"); assert_ne!(snapshot.staged_files[0].index_blob, "0".repeat(40));
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        assert_eq!(fs::read_to_string(root.join("a\tfile.txt")).unwrap(), "working\n");
        assert_eq!(snapshot, collect(root));
    }
    #[test]
    fn captures_blob_changes_for_the_same_staged_path_and_preserves_detached_head() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path(); git(root, &["init", "-q", "-b", "main"]);
        fs::write(root.join("file.txt"), "first\n").unwrap(); git(root, &["add", "--", "file.txt"]);
        let before = collect(root); fs::write(root.join("file.txt"), "second\n").unwrap(); git(root, &["add", "--", "file.txt"]);
        let after = collect(root); assert_ne!(before.staged_digest, after.staged_digest); assert_ne!(before.staged_files[0].index_blob, after.staged_files[0].index_blob);
        git(root, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]);
        git(root, &["checkout", "--detach", "-q"]); let detached = collect(root);
        assert!(detached.branch.is_none()); assert!(detached.head.is_some()); assert!(detached.staged_files.is_empty()); assert!(detached.warnings.is_empty());
    }
    #[test]
    fn observations_disable_fsmonitor_external_diff_and_textconv_helpers() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap(); let root = directory.path(); git(root, &["init", "-q", "-b", "main"]);
        fs::write(root.join("file.txt"), "first\n").unwrap(); git(root, &["add", "--", "file.txt"]);
        git(root, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"]);
        fs::write(root.join("file.txt"), "second\n").unwrap(); git(root, &["add", "--", "file.txt"]);
        fs::write(root.join("probe"), "#!/bin/sh\ntouch helper-was-run\n").unwrap(); fs::set_permissions(root.join("probe"), fs::Permissions::from_mode(0o755)).unwrap();
        let helper = root.join("probe"); let helper = helper.to_str().unwrap();
        git(root, &["config", "core.fsmonitor", helper]); git(root, &["config", "diff.external", helper]); git(root, &["config", "diff.probe.textconv", helper]);
        fs::write(root.join(".gitattributes"), "*.txt diff=probe\n").unwrap();
        let before = fs::read(root.join(".git/index")).unwrap(); let snapshot = collect(root);
        assert_eq!(snapshot.staged_files.len(), 1); assert!(!root.join("helper-was-run").exists()); assert_eq!(fs::read(root.join(".git/index")).unwrap(), before);
    }
    #[test]
    fn missing_repository_does_not_become_a_verified_empty_index() {
        let directory = tempfile::tempdir().unwrap(); let snapshot = collect(directory.path());
        assert!(snapshot.staged_digest.is_none()); assert!(!snapshot.warnings.is_empty());
    }
    #[test]
    fn rebase_conflicts_are_distinct_from_staged_resolutions() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path();
        git(root, &["init", "-q", "-b", "main"]);
        git(root, &["config", "user.name", "Fixture"]); git(root, &["config", "user.email", "fixture@example.invalid"]);
        fs::write(root.join("file.txt"), "base\n").unwrap(); git(root, &["add", "file.txt"]); git(root, &["commit", "-qm", "base"]);
        git(root, &["checkout", "-qb", "other"]);
        fs::write(root.join("file.txt"), "other\n").unwrap(); git(root, &["add", "file.txt"]); git(root, &["commit", "-qm", "other"]);
        git(root, &["checkout", "-q", "main"]);
        fs::write(root.join("file.txt"), "main\n").unwrap(); git(root, &["add", "file.txt"]); git(root, &["commit", "-qm", "main"]);
        assert!(!Command::new("git").current_dir(root).args(["rebase", "other"]).output().unwrap().status.success());
        let index = fs::read(root.join(".git/index")).unwrap(); let snapshot = collect(root);
        assert_eq!(snapshot.operation.as_deref(), Some("rebase")); assert!(snapshot.branch.is_none());
        assert_eq!(snapshot.conflicts, vec!["file.txt"]);
        assert!(snapshot.staged_files.iter().any(|file| file.status == "U"));
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    }

}
