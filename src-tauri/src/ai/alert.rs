use super::*;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertPlan {
    pub id: String,
    pub digest: String,
    client_name: String,
    repository: String,
    summary: String,
    #[serde(flatten)]
    evidence: AlertEvidence,
    command: String,
    preview_ready: bool,
    pub can_approve: bool,
    pub through: usize,
    pub risks: Vec<String>,
    truncated: bool,
    #[serde(skip)]
    pub review_fingerprint: Option<String>,
}

#[derive(Serialize)]
pub struct AlertStatus {
    pub pending: usize,
    pub plan: Option<AlertPlan>,
}

fn compact_command(steps: &[Step]) -> (String, bool, bool) {
    let [Step::Command {
        program,
        argv,
        stdin,
        ..
    }] = steps
    else {
        return (format!("{} command steps", steps.len()), false, false);
    };
    let [flag, text] = argv.as_slice() else {
        return (program.clone(), false, false);
    };
    if program != "shell" || flag != "-c" {
        return (program.clone(), false, false);
    }
    // A quick decision must show the complete command on its two-line surface.
    let mut chars = text.chars();
    let excerpt: String = chars.by_ref().take(80).collect();
    let truncated = chars.next().is_some();
    let simple = !truncated
        && stdin.is_none()
        && text.is_ascii()
        && !text.chars().any(char::is_control)
        && git::ai::command_details::policy_commands(text).is_some_and(|segments| {
            if segments.len() != 1 {
                return false;
            }
            let args = segments[0].iter().map(String::as_str).collect::<Vec<_>>();
            match args.as_slice() {
                ["git", "status", flags @ ..] => flags
                    .iter()
                    .all(|f| matches!(*f, "--short" | "-s" | "--branch" | "-b")),
                ["git", "branch", "--show-current"] | ["git", "rev-parse", "HEAD"] => true,
                ["git", "add", "--", paths @ ..] => {
                    !paths.is_empty() && paths.iter().all(|p| !p.is_empty())
                }
                ["git", "commit", options @ ..] => {
                    !options.is_empty()
                        && options.len() % 2 == 0
                        && options.chunks_exact(2).all(|pair| {
                            matches!(pair[0], "-m" | "--message") && !pair[1].is_empty()
                        })
                }
                ["git", "push", remote, target]
                | ["git", "push", "-u" | "--set-upstream", remote, target] => {
                    !remote.starts_with('-')
                        && !target.starts_with(['-', '+', ':'])
                        && !target.contains('*')
                }
                ["gh", "pr", action @ ("create" | "edit"), options @ ..] => {
                    let options = if *action == "edit" {
                        let Some((id, rest)) = options.split_first() else {
                            return false;
                        };
                        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_digit()) {
                            return false;
                        }
                        rest
                    } else {
                        options
                    };
                    !options.is_empty()
                        && options.len() % 2 == 0
                        && options.chunks_exact(2).all(|p| {
                            matches!(
                                p[0],
                                "--title"
                                    | "-t"
                                    | "--body"
                                    | "-b"
                                    | "--base"
                                    | "-B"
                                    | "--head"
                                    | "-H"
                                    | "--repo"
                                    | "-R"
                            ) && !p[1].is_empty()
                        })
                }
                _ => false,
            }
        });
    (excerpt, truncated, simple)
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct AlertEvidence {
    operation_title: Option<String>,
    branch: Option<String>,
    impact: Option<String>,
    risk_title: Option<String>,
}

fn label(value: &str, limit: usize) -> String {
    let mut chars = value.chars().map(|c| match c {
        c if c.is_control() => ' ',
        '\u{061c}'
        | '\u{200e}'
        | '\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2066}'..='\u{2069}' => '�',
        _ => c,
    });
    let mut result: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

fn impact(detail: &git::ai::command_details::Detail) -> Option<String> {
    let value = match detail.kind.as_str() {
        "commit.create" => {
            let projected = detail.evidence_kind == "projected";
            match (detail.files.as_deref()?, projected) {
                ([], true) => "0 projected commit files".into(),
                ([path], true) => format!("Projected commit file: {}", label(path, 76)),
                (files, true) => format!(
                    "{} projected commit files · {}",
                    files.len(),
                    label(&files[0], 64)
                ),
                ([], false) => "0 staged files".into(),
                ([path], false) => format!("Staged file: {}", label(path, 86)),
                (files, false) => {
                    format!("{} staged files · {}", files.len(), label(&files[0], 70))
                }
            }
        }
        "index.stage" => match detail.files.as_deref()? {
            [] => "0 files in preview".into(),
            [path] => format!("File to stage: {}", label(path, 85)),
            paths => format!(
                "{} files to stage, including {}",
                paths.len(),
                label(&paths[0], 65)
            ),
        },
        "remote.push" if !detail.push_targets_incomplete => {
            let remote = label(detail.remote.as_deref()?, 48);
            match detail.push_targets.as_slice() {
                [] => format!("Remote {remote}"),
                [target] => format!("{remote} → {}", label(&target.target_ref, 64)),
                targets => format!("{remote} · {} targets", targets.len()),
            }
        }
        "pr.create" => match (detail.head_branch.as_deref(), detail.base_branch.as_deref()) {
            (Some(head), Some(base)) => format!("{} → {}", label(head, 44), label(base, 44)),
            (_, Some(base)) => format!("Base {}", label(base, 64)),
            _ => label(detail.repository.as_deref()?, 100),
        },
        "pr.edit" => {
            let target = detail.pull_request_target.as_deref()?;
            let repo = detail.repository.as_deref().unwrap_or("");
            if target.bytes().all(|c| c.is_ascii_digit()) {
                format!("{}#{target}", label(repo, 64))
            } else {
                label(target, 100)
            }
        }
        _ => label(
            detail
                .target_branch
                .as_deref()
                .or(detail.stash_ref.as_deref())
                .or(detail.tag.as_deref())
                .or(detail.repository.as_deref())?,
            100,
        ),
    };
    Some(label(&value, 100))
}

impl AlertEvidence {
    fn from_preview(preview: &Preview) -> Self {
        let mut count = 0;
        let highest = preview
            .risks
            .iter()
            .filter(|r| r.code != "unverified_commands")
            .inspect(|_| count += 1)
            .max_by_key(|r| match r.code.as_str() {
                "destructive_command_argument" => 3,
                "primary_branch_argument" => 2,
                _ => 1,
            });
        let risk_title = highest.map(|risk| {
            if count == 1 {
                label(&risk.title, 64)
            } else {
                format!("{} (+{})", label(&risk.title, 56), count - 1)
            }
        });
        let details = &preview.command_details;
        let actions = details.iter().filter(|d| d.kind != "details_unavailable");
        let action_count = actions.clone().count();
        let (operation_title, impact) = match actions.clone().next() {
            None => (None, None),
            Some(one) if action_count == 1 => (Some(label(&one.title, 80)), impact(one)),
            Some(first) => {
                let primary = actions
                    .clone()
                    .find(|d| d.kind != "context.directory")
                    .unwrap_or(first);
                (
                    Some(format!(
                        "{} + {} more",
                        label(&primary.title, 64),
                        action_count - 1
                    )),
                    None,
                )
            }
        };
        // Match the full review's commandContext: a starting branch cannot identify
        // the target after a directory override or in an entirely opaque command.
        let overrides_directory = details
            .iter()
            .find(|d| d.command_index == 0)
            .is_some_and(|d| {
                d.working_directory.as_ref().is_some_and(|dir| {
                    d.kind != "context.directory"
                        || d.evidence_kind != "current_snapshot"
                        || dir != &preview.root
                })
            });
        let branch = (!preview.branch.is_empty()
            && !overrides_directory
            && (details.is_empty() || action_count > 0))
            .then(|| label(&preview.branch, 72));
        Self {
            operation_title,
            branch,
            impact,
            risk_title,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertSummary {
    steps: Vec<SummaryStep>,
    omitted_steps: usize,
    unclassified_steps: usize,
    pub review: Option<CommandReview>,
}

#[derive(Serialize)]
pub struct CommandReview {
    command: String,
    stdin: Option<String>,
    pub risks: Vec<git::ai::RiskFlag>,
    #[serde(skip)]
    pub fingerprint: String,
}

impl CommandReview {
    fn from_plan(steps: &[Step], preview: &Preview) -> Option<Self> {
        preview.command_workflow.as_ref()?;
        let [Step::Command { program, argv, stdin, .. }] = steps else { return None };
        let [flag, command] = argv.as_slice() else { return None };
        if program != "shell" || flag != "-c" {
            return None;
        }
        Some(Self {
            command: command.clone(),
            stdin: stdin.clone(),
            risks: preview.risks.clone(),
            fingerprint: preview.fingerprint.clone(),
        })
    }
}

#[derive(Serialize)]
struct SummaryStep {
    title: String,
    detail: String,
}

impl AlertSummary {
    fn from_preview(preview: Option<&Preview>) -> Self {
        let details = preview
            .map(|p| p.command_details.as_slice())
            .unwrap_or_default();
        let unclassified_steps = details
            .iter()
            .filter(|step| step.kind == "details_unavailable")
            .count();
        let steps: Vec<_> = details
            .iter()
            .filter(|step| step.kind != "details_unavailable")
            .take(8)
            .map(|step| {
                let subject = step
                    .pull_request_title
                    .as_deref()
                    .or(step.release_title.as_deref())
                    .or(step.message.as_deref().and_then(|m| m.lines().next()))
                    .or(step.working_directory.as_deref())
                    .filter(|value| !value.is_empty())
                    .map(|value| label(value, 110));
                let target = impact(step);
                let detail = match (subject, target) {
                    (Some(s), Some(t)) if s != t => format!("{s} · {t}"),
                    (Some(s), _) | (_, Some(s)) => s,
                    _ => label(&step.evidence, 180),
                };
                SummaryStep {
                    title: label(&step.title, 80),
                    detail,
                }
            })
            .collect();
        Self {
            omitted_steps: details.len() - unclassified_steps - steps.len(),
            unclassified_steps,
            review: None,
            steps,
        }
    }
}

impl Broker {
    pub fn alert_summary(&self, id: &str, digest: &str) -> Result<AlertSummary, String> {
        let plan = self
            .journal
            .plans
            .iter()
            .find(|p| {
                self.journal.enabled
                    && p.id == id
                    && p.digest == digest
                    && p.status == "pending_review"
                    && self
                        .journal
                        .clients
                        .iter()
                        .any(|c| c.id == p.client_id && c.active)
            })
            .ok_or("This request changed or is no longer waiting.")?;
        let preview = plan.preview.as_ref();
        let mut summary = AlertSummary::from_preview(preview);
        summary.review = preview.and_then(|p| CommandReview::from_plan(&plan.steps, p));
        Ok(summary)
    }

    pub fn alert_status(&self, ids: &mut Vec<String>, selected: Option<&str>) -> AlertStatus {
        use std::collections::{HashMap, HashSet};
        let active = self
            .journal
            .clients
            .iter()
            .filter(|c| c.active)
            .map(|c| c.id.as_str())
            .collect::<HashSet<_>>();
        let pending = self
            .journal
            .plans
            .iter()
            .filter(|p| {
                self.journal.enabled
                    && p.status == "pending_review"
                    && active.contains(p.client_id.as_str())
            })
            .map(|p| (p.id.as_str(), p))
            .collect::<HashMap<_, _>>();
        ids.retain(|id| pending.contains_key(id.as_str()));
        let plan = selected
            .and_then(|id| ids.iter().find(|p| p.as_str() == id))
            .or_else(|| ids.first())
            .and_then(|id| pending.get(id.as_str()))
            .map(|p| {
                let (command, truncated, simple) = compact_command(&p.steps);
                let risks = p
                    .preview
                    .iter()
                    .flat_map(|v| &v.risks)
                    .map(|r| r.code.clone())
                    .collect::<Vec<_>>();
                AlertPlan {
                    id: p.id.clone(),
                    digest: p.digest.clone(),
                    client_name: p.client_name.clone(),
                    repository: p.repository.clone(),
                    summary: label(&p.explanation.summary, 160),
                    evidence: p
                        .preview
                        .as_ref()
                        .map(AlertEvidence::from_preview)
                        .unwrap_or_default(),
                    command,
                    truncated,
                    preview_ready: p.preview.is_some(),
                    review_fingerprint: p.preview.as_ref().map(|preview| preview.fingerprint.clone()),
                    through: p.steps.len(),
                    can_approve: simple
                        && p.preview
                            .as_ref()
                            .is_some_and(|v| v.command_workflow.is_some())
                        && risks.iter().all(|code| code == "unverified_commands"),
                    risks,
                }
            });
        AlertStatus {
            pending: ids.len(),
            plan,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inspect(text: &str, input: Option<&str>) -> (String, bool, bool) {
        compact_command(&[Step::Command {
            program: "shell".into(),
            argv: vec!["-c".into(), text.into()],
            stdin: input.map(str::to_owned),
            timeout_seconds: None,
        }])
    }

    #[test]
    fn alert_details_come_from_native_git_evidence_and_expose_specific_risks() {
        let dir = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git")
            .args(["init", "-q", "-b", "feature"])
            .current_dir(dir.path())
            .status()
            .unwrap()
            .success());
        assert!(std::process::Command::new("git")
            .args(["remote", "add", "origin", "."])
            .current_dir(dir.path())
            .status()
            .unwrap()
            .success());
        std::fs::write(dir.path().join("hello.txt"), "hello").unwrap();
        let evidence = |text: &str| {
            let steps = [Step::Command {
                program: "shell".into(),
                argv: vec!["-c".into(), text.into()],
                stdin: None,
                timeout_seconds: None,
            }];
            AlertEvidence::from_preview(&git::ai::preview(dir.path(), &steps).unwrap())
        };
        let stage = evidence("git add -- hello.txt");
        assert_eq!(stage.operation_title.as_deref(), Some("Stage changes"));
        assert_eq!(stage.impact.as_deref(), Some("File to stage: hello.txt"));
        assert_eq!(stage.branch.as_deref(), Some("feature"));
        assert!(stage.risk_title.is_none());
        let mixed = evidence("git add -- hello.txt && git branchline-unknown-operation");
        assert_eq!(mixed.operation_title.as_deref(), Some("Stage changes"));
        assert_eq!(mixed.impact, stage.impact);
        let opaque = evidence("git branchline-unknown-one && git branchline-unknown-two");
        assert!(opaque.operation_title.is_none());
        assert!(opaque.branch.is_none());
        assert!(evidence("cd /other && git add -- hello.txt")
            .branch
            .is_none());
        let staged_then_committed = git::ai::preview(
            dir.path(),
            &[Step::Command {
                program: "shell".into(),
                argv: vec![
                    "-c".into(),
                    "git add -- hello.txt && git commit -m save".into(),
                ],
                stdin: None,
                timeout_seconds: None,
            }],
        )
        .unwrap();
        let summary = AlertSummary::from_preview(Some(&staged_then_committed));
        assert!(summary.steps[1]
            .detail
            .contains("Projected commit file: hello.txt"));
        let push = evidence("git push origin feature:main");
        assert_eq!(push.impact.as_deref(), Some("origin → main"));
        assert!(push.risk_title.unwrap().contains("primary branch"));
        assert!(evidence("git push --force origin main")
            .risk_title
            .unwrap()
            .contains("destructive"));
        assert_eq!(
            evidence("gh pr edit 2 --repo owner/repo --title title")
                .impact
                .as_deref(),
            Some("owner/repo#2")
        );
        assert!(evidence("git add -- hello.txt && git commit -m hello")
            .impact
            .is_none());
        assert_eq!(label("aaaaaaaaa😀😀", 10), "aaaaaaaaa😀…");
    }

    #[test]
    fn expanded_approval_review_preserves_the_entire_shell_input_and_risks() {
        let root = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(root.path())
            .status().unwrap().success());
        let script = format!("git diff --cached --check && gh pr edit 1 --title '{}' --body-file -", "x".repeat(90));
        let steps = [Step::Command {
            program: "shell".into(), argv: vec!["-c".into(), script.clone()],
            stdin: Some("## Body\nTwo lines\n".into()), timeout_seconds: None,
        }];
        let mut preview = git::ai::preview(root.path(), &steps).unwrap();
        let review = CommandReview::from_plan(&steps, &preview).unwrap();
        assert_eq!(review.command, script);
        assert_eq!(review.stdin.as_deref(), Some("## Body\nTwo lines\n"));
        assert_eq!(serde_json::to_value(&review.risks).unwrap(), serde_json::to_value(&preview.risks).unwrap());
        assert!(review.risks.iter().any(|risk| risk.code == "unverified_commands"));
        assert!(compact_command(&steps).1);
        assert!(!compact_command(&steps).2);
        preview.command_workflow = None;
        assert!(CommandReview::from_plan(&steps, &preview).is_none());
    }

    #[test]
    fn expanded_alert_lists_ordered_preview_steps_without_command_bodies() {
        let dir = tempfile::tempdir().unwrap();
        assert!(std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(dir.path())
            .status()
            .unwrap()
            .success());
        let commands = (1..=10)
            .map(|n| {
                format!(
                    "gh pr edit {n} --repo owner/project --title 'Edit {n}' --body 'private body'"
                )
            })
            .collect::<Vec<_>>()
            .join(" && ");
        let preview = git::ai::preview(
            dir.path(),
            &[Step::Command {
                program: "shell".into(),
                argv: vec![
                    "-c".into(),
                    format!(
                        "{} && {commands}",
                        vec!["git branchline-unknown-operation"; 11].join(" && ")
                    ),
                ],
                stdin: None,
                timeout_seconds: None,
            }],
        )
        .unwrap();
        let evidence = AlertEvidence::from_preview(&preview);
        assert_eq!(
            evidence.operation_title.as_deref(),
            Some("Update pull request + 9 more")
        );
        let summary = AlertSummary::from_preview(Some(&preview));
        assert_eq!(summary.steps.len(), 8);
        assert_eq!(summary.omitted_steps, 2);
        assert_eq!(summary.unclassified_steps, 11);
        assert_eq!(summary.steps[0].detail, "Edit 1 · owner/project#1");
        assert_eq!(summary.steps[7].detail, "Edit 8 · owner/project#8");
        assert!(!serde_json::to_string(&summary)
            .unwrap()
            .contains("private body"));
        assert!(AlertSummary::from_preview(None).steps.is_empty());
    }

    #[test]
    fn quick_decisions_require_a_single_fully_visible_literal_operation() {
        for text in [
            "git add -- example.txt",
            "git commit -m 'Clean layout'",
            "git push origin feature",
            "gh pr edit 23 --title 'Short title'",
        ] {
            assert!(inspect(text, None).2, "{text}");
        }
        for text in [
            "git commit -F /tmp/message",
            "gh pr edit 2 --body-file /tmp/body",
            "git push --force origin main",
            "git push origin $target",
            "git add -- a && git commit -m x",
            "git commit -m 'one\ntwo'",
        ] {
            assert!(!inspect(text, None).2, "{text}");
        }
        assert!(!inspect("git commit -m msg", Some("more")).2);
        let (excerpt, truncated, eligible) =
            inspect(&format!("git commit -m {}", "x".repeat(100)), None);
        assert_eq!(excerpt.len(), 80);
        assert!(truncated && !eligible);
    }
}
