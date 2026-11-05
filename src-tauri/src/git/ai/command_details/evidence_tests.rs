use super::*;
use std::process::Command;

#[test]
fn readonly_guards_preserve_index_branch_and_body_file_evidence() {
    let root = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    fs::write(root.path().join("selected.txt"), "selected\n").unwrap();
    fs::write(
        root.path().join("pr.md"),
        "## Review\n\nThe actual description.\n",
    )
    .unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "--", "selected.txt"])
        .status()
        .unwrap()
        .success());
    let script="set -eu; test \"$(git symbolic-ref --short HEAD)\" = main && git diff --cached --no-ext-diff --no-textconv --check && git commit -m 'Actual title' && gh pr create --repo demo/project --title Review --head feature --base main --body-file pr.md";
    let step = CommandStep {
        program: "shell".into(),
        argv: vec!["-c".into(), script.into()],
        stdin: None,
        timeout_seconds: None,
    };
    let details = inspect(root.path(), &[step]).unwrap();
    let commit = details.iter().find(|d| d.kind == "commit.create").unwrap();
    assert_eq!(
        commit.files.as_deref(),
        Some(["selected.txt".to_string()].as_slice())
    );
    assert_eq!(commit.source_branch.as_deref(), Some("main"));
    let pr = details.iter().find(|d| d.kind == "pr.create").unwrap();
    assert_eq!(
        pr.body.as_deref(),
        Some("## Review\n\nThe actual description.\n")
    );
    assert!(!Command::new("git")
        .current_dir(root.path())
        .args(["rev-parse", "--verify", "HEAD"])
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn a_same_repository_cd_keeps_evidence_but_does_not_restore_tainted_context() {
    let root = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    fs::write(root.path().join("selected.txt"), "selected").unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["add", "--", "selected.txt"])
        .status()
        .unwrap()
        .success());
    let run = |prefix: &str| {
        inspect(
            root.path(),
            &[CommandStep {
                program: "shell".into(),
                argv: vec!["-c".into(), format!("{prefix} && git commit -m Save")],
                stdin: None,
                timeout_seconds: None,
            }],
        )
        .unwrap()
    };
    let text = format!("cd '{}'", root.path().display());
    let clean = run(&text);
    let commit = clean.iter().find(|d| d.kind == "commit.create").unwrap();
    assert_eq!(
        commit.files.as_deref(),
        Some(["selected.txt".to_string()].as_slice())
    );
    let tainted = run(&format!("eval 'unset GIT_INDEX_FILE' && {text}"));
    assert!(tainted
        .iter()
        .find(|d| d.kind == "commit.create")
        .unwrap()
        .files
        .is_none());
}

#[test]
fn mutating_substitutions_and_redirects_never_become_readonly_guards() {
    let root = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    for prefix in [
        "test \"$(touch must-not-exist)\" = x",
        "test \"$(git symbolic-ref HEAD refs/heads/other)\" = x",
        "test \"$(git symbolic-ref HEAD HEAD)\" = x",
        "test \"${GIT_DIR:=other}\" = x",
        "test x = x > must-not-exist",
        "git diff --quiet",
        "set -- /other",
        "test \"$(git -c alias.x=bad rev-parse HEAD)\" = x",
    ] {
        let details = inspect(
            root.path(),
            &[CommandStep {
                program: "shell".into(),
                argv: vec!["-c".into(), format!("{prefix} && git commit -m Save")],
                stdin: None,
                timeout_seconds: None,
            }],
        )
        .unwrap();
        assert!(
            details
                .iter()
                .find(|d| d.kind == "commit.create")
                .unwrap()
                .files
                .is_none(),
            "{prefix}"
        );
    }
    assert!(!root.path().join("must-not-exist").exists());
}

#[test]
fn readonly_guards_do_not_consume_supplied_pr_input() {
    let root = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    let details=inspect(root.path(),&[CommandStep {program:"shell".into(),argv:vec!["-c".into(),"test \"$(git symbolic-ref --short HEAD)\" = main && gh pr edit 7 --repo demo/project --body-file -".into()],stdin:Some("Actual description".into()),timeout_seconds:None}]).unwrap();
    assert_eq!(
        details
            .iter()
            .find(|d| d.kind == "pr.edit")
            .unwrap()
            .body
            .as_deref(),
        Some("Actual description")
    );
}

#[test]
fn diff_checks_do_not_claim_stdin_that_a_configured_helper_might_consume() {
    let root = tempfile::tempdir().unwrap();
    let details=inspect(root.path(),&[CommandStep {program:"shell".into(),argv:vec!["-c".into(),"git diff --cached --no-ext-diff --no-textconv --check && gh pr edit 7 --body-file -".into()],stdin:Some("Provided body".into()),timeout_seconds:None}]).unwrap();
    assert!(details
        .iter()
        .find(|d| d.kind == "pr.edit")
        .unwrap()
        .body
        .is_none());
}

#[test]
fn cdpath_sensitive_relative_directories_do_not_reuse_starting_repository_evidence() {
    let root = tempfile::tempdir().unwrap();
    assert!(Command::new("git")
        .current_dir(root.path())
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    std::os::unix::fs::symlink(root.path(), root.path().join("here")).unwrap();
    let details = inspect(
        root.path(),
        &[CommandStep {
            program: "shell".into(),
            argv: vec!["-c".into(), "cd here && git commit -m Save".into()],
            stdin: None,
            timeout_seconds: None,
        }],
    )
    .unwrap();
    assert!(details
        .iter()
        .find(|d| d.kind == "commit.create")
        .unwrap()
        .files
        .is_none());
}

#[test]
fn preview_evidence_reads_disable_helpers_and_do_not_change_the_index() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        assert!(Command::new("git")
            .current_dir(root.path())
            .args(args)
            .status()
            .unwrap()
            .success())
    };
    git(&["init", "-q", "-b", "main"]);
    fs::write(root.path().join("file.txt"), "selected").unwrap();
    git(&["add", "--", "file.txt"]);
    let probe = root.path().join("probe");
    fs::write(&probe, "#!/bin/sh\ntouch helper-ran\n").unwrap();
    fs::set_permissions(&probe, fs::Permissions::from_mode(0o755)).unwrap();
    git(&["config", "core.fsmonitor", probe.to_str().unwrap()]);
    git(&["config", "diff.external", probe.to_str().unwrap()]);
    let index = fs::read(root.path().join(".git/index")).unwrap();
    let details = inspect(
        root.path(),
        &[CommandStep {
            program: "shell".into(),
            argv: vec![
                "-c".into(),
                "test \"$(git symbolic-ref --short HEAD)\" = main && git commit -m Save".into(),
            ],
            stdin: None,
            timeout_seconds: None,
        }],
    )
    .unwrap();
    assert_eq!(
        details
            .iter()
            .find(|d| d.kind == "commit.create")
            .unwrap()
            .files
            .as_deref(),
        Some(["file.txt".to_string()].as_slice())
    );
    assert!(!root.path().join("helper-ran").exists());
    assert_eq!(fs::read(root.path().join(".git/index")).unwrap(), index);
}
