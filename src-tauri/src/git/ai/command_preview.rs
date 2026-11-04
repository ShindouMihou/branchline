use super::*;

pub(super) fn command_preview(root: &Path, steps: &[Step]) -> Result<Preview, String> {
    let commands = steps.iter().map(|step| match step {
        Step::Command { program, argv, stdin, timeout_seconds } => Ok(commands::CommandStep {
            program: program.clone(), argv: argv.clone(), stdin: stdin.clone(), timeout_seconds: *timeout_seconds,
        }),
        _ => Err("Submit the whole unchanged command using branchline_propose_command.".to_string()),
    }).collect::<Result<Vec<_>, _>>()?;
    let manifest = commands::preview(root, &commands)?;
    let mut risks = vec![RiskFlag {
        code: "unverified_commands".into(), title: "Approve exact commands".into(),
        detail: "These commands run with your account's permissions. They may change files, history, GitHub settings, or other repositories and may invoke configured hooks, aliases, extensions, and helpers. Branchline checks process outcomes, not their complete effects. Review every argument and input.".into(),
    }];
    let analyses = commands.iter().map(command_details::analyze).collect::<Vec<_>>();
    let details = command_details::inspect_analyzed(root, &analyses).unwrap_or_default();
    let arguments = analyses.iter().flat_map(command_details::argument_commands).collect::<Vec<_>>();
    let pushes = arguments.iter().filter(|words| words.first().is_some_and(|p| p == "git") && words.get(1).is_some_and(|p| p == "push")).collect::<Vec<_>>();
    if pushes.iter().any(|words| words.iter().skip(2).any(|arg| {
        let destination = arg.rsplit(':').next().unwrap_or(arg).trim_start_matches('+').trim_start_matches("refs/heads/");
        matches!(destination, "main" | "master")
    })) {
        risks.push(RiskFlag { code: "primary_branch_argument".into(), title: "Pushing to a primary branch".into(), detail: "A push names main or master as its destination. Review the whole command carefully; this may update a shared primary branch.".into() });
    }
    if arguments.iter().any(|words| words.iter().skip(1).any(|arg| matches!(arg.as_str(), "--force" | "-f" | "--hard" | "--mirror" | "--delete" | "delete") || arg.starts_with("--force-with-lease"))) {
        risks.push(RiskFlag { code: "destructive_command_argument".into(), title: "Potentially destructive command".into(), detail: "The request includes force, deletion, mirror, or hard-reset arguments. Completed effects may be irreversible.".into() });
    }
    let initial_branch = txt(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default();
    let mut mismatch = None;
    for detail in &details {
        if detail.kind != "remote.push" { continue; }
        for target in &detail.push_targets {
            let original = target.source_ref.trim_start_matches('+');
            if original.starts_with("refs/tags/") || target.target_ref.starts_with("refs/tags/") || matches!(original.len(), 40 | 64) && original.bytes().all(|byte| byte.is_ascii_hexdigit()) { continue; }
            let source = original.trim_start_matches("refs/heads/");
            let source = if source == "HEAD" { target.source_branch.as_deref().unwrap_or("") } else { source };
            let destination = target.target_ref.trim_start_matches("refs/heads/");
            if !source.is_empty() && !destination.is_empty() && source != destination {
                mismatch = Some(format!("The push maps {source} to {destination}. These names differ; this does not rename or switch the source branch."));
            }
        }
    }
    if let Some(detail) = mismatch {
        risks.push(RiskFlag { code: "branch_mismatch".into(), title: "Source and destination branches differ".into(), detail });
    }
    let mut preview = Preview {
        root: manifest.root.clone(), git_dir: String::new(), common_dir: String::new(), head: String::new(), branch: initial_branch,
        staged_token: String::new(), patch: String::new(), files: Vec::new(),
        warnings: vec!["The whole command runs unchanged after approval. Shell operators retain their normal behavior. Branchline records the process outcome without independently verifying every effect. Commands may access resources outside this repository. Arguments and input are stored in the private local activity record; output is withheld because it may contain secrets. Interactive commands need noninteractive arguments or standard input.".into()],
        risks, push: None, pull_request: None, fingerprint: String::new(), command_workflow: Some(manifest),
        command_details: details,
        observed_context: Some(observation::collect(root)),
    };
    preview.fingerprint = format!("{:x}", Sha256::digest(serde_json::to_vec(&preview).map_err(|e| e.to_string())?));
    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commit_sources_and_remote_urls_are_not_branch_name_mismatches() {
        let directory = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(directory.path()).status().unwrap().success());
        assert!(std::process::Command::new("git").args(["remote", "add", "origin", "."]).current_dir(directory.path()).status().unwrap().success());
        for script in ["git push origin 4d9bad281e152ab289ef68ca756a3df5de756660:refs/heads/feat/example", "git push https://github.com/example/project.git main", "git push origin refs/tags/v1:refs/tags/v2"] {
            let preview = command_preview(directory.path(), &[Step::Command {program:"shell".into(), argv:vec!["-c".into(),script.into()],stdin:None,timeout_seconds:None}]).unwrap();
            assert!(!preview.risks.iter().any(|risk| risk.code == "branch_mismatch"), "{script}");
        }
        let preview = command_preview(directory.path(), &[Step::Command {program:"shell".into(), argv:vec!["-c".into(),"git push origin branch-a:branch-b".into()],stdin:None,timeout_seconds:None}]).unwrap();
        assert!(preview.risks.iter().any(|risk| risk.code == "branch_mismatch"));
    }
    #[test]
    fn primary_branch_warning_distinguishes_pr_base_from_push_destination() {
        let dir = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(dir.path()).status().unwrap().success());
        let inspect = |script: &str| command_preview(dir.path(), &[Step::Command { program: "shell".into(), argv: vec!["-c".into(), script.into()], stdin: None, timeout_seconds: None }]).unwrap();
        assert!(!inspect("git push origin HEAD:feat/test && gh pr create --base main --head feat/test --title Title --body Description").risks.iter().any(|risk| risk.code == "primary_branch_argument"));
        assert!(inspect("git push origin HEAD:refs/heads/main").risks.iter().any(|risk| risk.code == "primary_branch_argument"));
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn dynamic_checks_do_not_hide_later_literal_primary_branch_arguments() {
        let root = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(root.path()).status().unwrap().success());
        let inspect = |script: &str| command_preview(root.path(), &[Step::Command { program: "shell".into(), argv: vec!["-c".into(), script.into()], stdin: None, timeout_seconds: None }]).unwrap();
        let preview = inspect("test \"$(git rev-parse HEAD)\" = expected && git commit -m Release && git push --atomic origin main");
        assert!(preview.risks.iter().any(|risk| risk.code == "primary_branch_argument"));
        assert!(preview.command_details.iter().any(|detail| detail.message.as_deref() == Some("Release")));
        assert!(!inspect("test \"$(printf '%s' 'git push origin main')\" = expected && git push origin feat/test").risks.iter().any(|risk| risk.code == "primary_branch_argument"));
    }
}

#[cfg(test)]
mod consistency_tests {
    use super::*;

    #[test]
    fn guarded_release_previews_have_identical_cards_risks_and_fingerprints() {
        let root = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(root.path()).status().unwrap().success());
        let script = include_str!("command_details/fixtures/guarded-release.txt");
        let steps = [Step::Command { program: "shell".into(), argv: vec!["-c".into(), script.into()], stdin: None, timeout_seconds: None }];
        let first = command_preview(root.path(), &steps).unwrap();
        assert!(first.risks.iter().any(|risk| risk.code == "primary_branch_argument"));
        for _ in 0..8 {
            let next = command_preview(root.path(), &steps).unwrap();
            assert_eq!(first.fingerprint, next.fingerprint);
            assert_eq!(serde_json::to_value(&first).unwrap(), serde_json::to_value(&next).unwrap());
        }
    }
}
