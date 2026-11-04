use super::*;

#[test]
fn changed_staged_blob_requires_review_even_when_the_path_is_unchanged() {
    let (_directory, broker, credential, repo) = fixture();
    git(&repo, &["add", "--", "first.txt"]);
    let plan = propose(&broker, &credential, "observed-index-drift", &[&["commit", "-m", "Fixture"]]);
    fs::write(repo.join("first.txt"), "different staged content\n").unwrap();
    git(&repo, &["add", "--", "first.txt"]);
    let result = Broker::native(&broker, approval(&plan, 1, true, true));
    assert!(result.is_err());
    let current = wait(&broker, &plan);
    assert_eq!(current.status, "needs_review");
    assert!(current.issue.unwrap().contains("Staged contents / blob IDs"));
    assert!(current.execution.iter().all(|step| step.commands.is_empty()));
}

#[test]
fn opaque_preview_observes_the_index_without_evaluating_the_requested_shell() {
    let (_directory, broker, credential, repo) = fixture();
    git(&repo, &["add", "--", "first.txt"]);
    let script = r#"test "$(touch must-not-exist; git branch --show-current)" = main && git commit -m Fixture"#;
    let plan = broker.lock().unwrap().tool(&credential, "branchline_propose_command", json!({"schemaVersion":1,"idempotencyKey":"observation-only","repositoryPath":repo,"command":script,"explanation":{"summary":"Fixture","reason":"Test read-only evidence","impact":"Fixture commit","uncertainties":["Dynamic guard"]}})).unwrap();
    assert!(!repo.join("must-not-exist").exists());
    assert_eq!(plan["preview"]["observedContext"]["branch"], "main");
    assert_eq!(plan["preview"]["observedContext"]["stagedFiles"][0]["path"], "first.txt");
    assert_eq!(plan["status"], "ready");
    assert!(plan["approval"].is_null());
}

#[test]
fn failed_shell_retains_observed_partial_effects_without_claiming_verification() {
    let (_directory, broker, credential, repo) = fixture();
    let plan = broker.lock().unwrap().tool(&credential, "branchline_propose_command", json!({"schemaVersion":1,"idempotencyKey":"observed-failure","repositoryPath":repo,"command":"git add -- first.txt; exit 7","explanation":{"summary":"Fixture","reason":"Test partial effects","impact":"Stage a fixture file, then exit","uncertainties":[]}})).unwrap();
    broker.lock().unwrap().tool(&credential, "branchline_request_review", json!({"planId":plan["id"]})).unwrap();
    Broker::native(&broker, approval(&plan, 1, true, true)).unwrap();
    let finished = wait(&broker, &plan);
    assert_eq!(finished.status, "failed");
    let result = finished.execution[0].result.as_ref().unwrap();
    assert_eq!(result["exitCode"], 7);
    assert_eq!(result["effectsVerified"], false);
    assert_eq!(result["localBefore"]["stagedFiles"].as_array().unwrap().len(), 0);
    assert_eq!(result["localAfter"]["stagedFiles"][0]["path"], "first.txt");
}
