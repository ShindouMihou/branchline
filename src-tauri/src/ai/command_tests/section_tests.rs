use super::*;

#[test]
fn section_notes_remain_bound_to_one_whole_request_and_never_authorize_it() {
    let (_dir, broker, credential, repo) = fixture();
    let command = "git add -- first.txt && git status --short";
    let request = json!({"schemaVersion":1,"repositoryPath":repo,"idempotencyKey":"sections",
        "command":command,"explanation":{"summary":"Stage selected work","reason":"Prepare the change","impact":"Stage first.txt and inspect status","uncertainties":[],
        "sections":[{"title":"Stage","command":"git add -- first.txt","explanation":"Select first.txt for a later commit."},{"title":"Check","command":"git status --short","explanation":"Inspect status after staging succeeds."}]}});
    let plan = broker
        .lock()
        .unwrap()
        .tool(&credential, "branchline_propose_command", request.clone())
        .unwrap();
    assert_eq!(plan["requestedSteps"].as_array().unwrap().len(), 1);
    assert_eq!(plan["requestedSteps"][0]["argv"][1], command);
    assert!(plan["approval"].is_null());
    assert!(git(&repo, &["diff", "--cached", "--name-only"]).is_empty());
    let mut revised = request.clone();
    revised["explanation"]["sections"][0]["explanation"] = json!("Changed interpretation");
    assert!(broker
        .lock()
        .unwrap()
        .tool(&credential, "branchline_propose_command", revised)
        .unwrap_err()
        .contains("different plan"));
    broker
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_request_review",
            json!({"planId":plan["id"]}),
        )
        .unwrap();
    let pending = broker
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_get_plan",
            json!({"planId":plan["id"]}),
        )
        .unwrap();
    assert_eq!(pending["status"], "pending_review");
    assert!(pending["approval"].is_null());
    Broker::native(&broker, approval(&plan, 1, true, true)).unwrap();
    let result = wait(&broker, &plan);
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.explanation.sections.len(), 2);
    assert_eq!(
        git(&repo, &["diff", "--cached", "--name-only"]),
        "first.txt"
    );
    let mut mismatched = request;
    mismatched["idempotencyKey"] = json!("bad-sections");
    mismatched["explanation"]["sections"][0]["command"] = json!("git push origin main");
    let count = broker.lock().unwrap().journal.plans.len();
    assert!(broker
        .lock()
        .unwrap()
        .tool(&credential, "branchline_propose_command", mismatched)
        .unwrap_err()
        .contains("Section 1"));
    assert_eq!(broker.lock().unwrap().journal.plans.len(), count);
}
