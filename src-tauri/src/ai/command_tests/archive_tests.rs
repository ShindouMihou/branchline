use super::*;

fn history(broker: &Shared, count: usize) -> Plan {
    let mut b = broker.lock().unwrap();
    let base = b.journal.plans[0].clone();
    b.journal.plans.clear();
    for i in 0..count {
        let mut plan = base.clone();
        plan.id = format!("history-{i}");
        plan.idempotency_key = format!("history-{i}");
        plan.created_at = i as u64;
        plan.status = "succeeded".into();
        b.journal.plans.push(plan);
    }
    b.save().unwrap();
    base
}

#[test]
fn completed_history_archives_and_never_blocks_new_requests_or_result_lookup() {
    let (dir, broker, credential, repo) = fixture();
    propose(&broker, &credential, "base", &[&["status", "--short"]]);
    history(&broker, 125);
    let disk: Journal =
        serde_json::from_slice(&fs::read(dir.path().join("broker/journal-v1.json")).unwrap())
            .unwrap();
    assert_eq!(disk.plans.len(), 100);
    assert_eq!(disk.archived.len(), 25);
    let result = broker
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_get_plan",
            json!({"planId":"history-0"}),
        )
        .unwrap();
    assert_eq!(result["status"], "succeeded");
    let registered = Broker::native(
        &broker,
        Native::Register {
            name: "Other fixture client".into(),
            root: repo.to_string_lossy().into_owned(),
            content: false,
            provider: None,
        },
    )
    .unwrap();
    let other: Credential =
        serde_json::from_slice(&fs::read(registered["credentialFile"].as_str().unwrap()).unwrap())
            .unwrap();
    assert!(broker
        .lock()
        .unwrap()
        .tool(&other, "branchline_get_plan", json!({"planId":"history-0"}))
        .is_err());
    let waiting = wait::run(
        &broker,
        &credential,
        json!({"planId":"history-0","timeoutMs":0}),
    )
    .unwrap();
    assert_eq!(waiting["status"], "succeeded");
    assert_eq!(waiting["terminal"], true);
    let fresh = propose(&broker, &credential, "new", &[&["status", "--short"]]);
    assert_eq!(fresh["status"], "ready");
    assert!(fresh["approval"].is_null());
    let state = Broker::native(
        &broker,
        Native::Status {
            plan_id: Some("history-0".into()),
        },
    )
    .unwrap();
    assert_eq!(state["plans"].as_array().unwrap().len(), 126);
    assert_eq!(state["selectedPlan"]["id"], "history-0");
    assert_eq!(
        state["plans"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "history-0")
            .unwrap()["archived"],
        true
    );
    let file = dir.path().join("export.json");
    Broker::native(
        &broker,
        Native::Export {
            plan_id: "history-0".into(),
            path: file.to_string_lossy().into(),
        },
    )
    .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap()["id"],
        "history-0"
    );
    let mut restored: Journal =
        serde_json::from_slice(&fs::read(dir.path().join("broker/journal-v1.json")).unwrap())
            .unwrap();
    archive::restore(&dir.path().join("broker"), &mut restored).unwrap();
    assert_eq!(restored.plans.len(), 126);
    assert_eq!(
        restored
            .plans
            .iter()
            .filter(|p| p.id == "history-0")
            .count(),
        1
    );
    assert_eq!(
        fs::metadata(dir.path().join("broker/archive-v1"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
}

#[test]
fn live_requests_are_never_archived_and_only_live_requests_use_capacity() {
    let (_dir, broker, credential, _) = fixture();
    propose(&broker, &credential, "base", &[&["status", "--short"]]);
    let base = history(&broker, 125);
    {
        let mut b = broker.lock().unwrap();
        for i in 0..100 {
            let mut plan = base.clone();
            plan.id = format!("live-{i}");
            plan.idempotency_key = plan.id.clone();
            plan.status = ["ready", "pending_review", "approved", "running"][i % 4].into();
            b.journal.plans.push(plan);
        }
        b.save().unwrap();
        let error = b
            .tool(
                &credential,
                "branchline_propose_plan",
                input("limited", &[&["status"]]),
            )
            .unwrap_err();
        assert!(error.contains("100 unfinished requests"));
        b.plan_mut("live-0").unwrap().status = "cancelled".into();
    }
    propose(
        &broker,
        &credential,
        "capacity-freed",
        &[&["status", "--short"]],
    );
}

#[test]
fn archive_write_failures_preserve_the_previous_journal_and_clear_is_transactional() {
    let (dir, broker, credential, _) = fixture();
    propose(&broker, &credential, "base", &[&["status", "--short"]]);
    history(&broker, 105);
    let root = dir.path().join("broker");
    let journal = root.join("journal-v1.json");
    let previous = fs::read(&journal).unwrap();
    fs::remove_file(&journal).unwrap();
    fs::create_dir(&journal).unwrap();
    assert!(Broker::native(&broker, Native::ClearActivity { confirmed: true }).is_err());
    assert_eq!(broker.lock().unwrap().journal.plans.len(), 105);
    assert_eq!(fs::read_dir(root.join("archive-v1")).unwrap().count(), 5);
    fs::remove_dir(&journal).unwrap();
    fs::write(&journal, &previous).unwrap();
    let mut disk: Journal = serde_json::from_slice(&previous).unwrap();
    archive::restore(&root, &mut disk).unwrap();
    assert_eq!(disk.plans.len(), 105);
    assert_eq!(
        Broker::native(&broker, Native::ClearActivity { confirmed: true }).unwrap()["cleared"],
        105
    );
    assert_eq!(fs::read_dir(root.join("archive-v1")).unwrap().count(), 0);
    assert!(broker
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_get_plan",
            json!({"planId":"history-0"})
        )
        .is_err());
}

#[test]
fn archive_integrity_and_identity_are_checked_without_executing_history() {
    let (dir, broker, credential, _) = fixture();
    propose(&broker, &credential, "base", &[&["status", "--short"]]);
    history(&broker, 101);
    let root = dir.path().join("broker");
    let journal = fs::read(root.join("journal-v1.json")).unwrap();
    let entry = fs::read_dir(root.join("archive-v1"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(entry, b"{}").unwrap();
    let mut disk: Journal = serde_json::from_slice(&journal).unwrap();
    assert!(archive::restore(&root, &mut disk)
        .unwrap_err()
        .contains("integrity"));
    assert_eq!(fs::read(root.join("journal-v1.json")).unwrap(), journal);
}

#[test]
fn migration_and_restart_preserve_archived_idempotency_and_never_restore_authority() {
    let (dir, broker, credential, _) = fixture();
    let initial = propose(&broker, &credential, "original", &[&["status", "--short"]]);
    let base = history(&broker, 101);
    {
        let mut b = broker.lock().unwrap();
        let archived = b.plan_mut("history-0").unwrap();
        archived.id = base.id.clone();
        archived.idempotency_key = base.idempotency_key.clone();
        archived.input_digest = base.input_digest.clone();
        b.save().unwrap();
    }
    let root = dir.path().join("broker");
    let mut journal: Journal =
        serde_json::from_slice(&fs::read(root.join("journal-v1.json")).unwrap()).unwrap();
    archive::restore(&root, &mut journal).unwrap();
    recover(&mut journal);
    let restart = dir.path().join("restarted");
    fs::create_dir(&restart).unwrap();
    journal.schema_version = 3;
    persist(&restart.join("journal-v1.json"), &journal).unwrap();
    let second = Broker::start(restart.clone()).unwrap();
    let again = second
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_propose_plan",
            input("original", &[&["status", "--short"]]),
        )
        .unwrap();
    assert_eq!(again["id"], initial["id"]);
    assert_eq!(again["status"], "succeeded");
    assert!(Broker::native(&second, approval(&initial, 1, true, true)).is_err());
    let mismatched = second
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_propose_plan",
            input("original", &[&["status"]]),
        )
        .unwrap_err();
    assert!(mismatched.contains("different plan"));
    let disk: Journal =
        serde_json::from_slice(&fs::read(restart.join("journal-v1.json")).unwrap()).unwrap();
    assert_eq!(disk.schema_version, JOURNAL_SCHEMA);
    assert_eq!(disk.archived.len(), 1);
    for entry in fs::read_dir(restart.join("archive-v1")).unwrap() {
        assert_eq!(
            entry.unwrap().metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn archive_failure_does_not_commit_new_proposals_or_delete_previous_history() {
    let (dir, broker, credential, _) = fixture();
    propose(&broker, &credential, "base", &[&["status", "--short"]]);
    history(&broker, 101);
    let root = dir.path().join("broker");
    let previous = fs::read(root.join("journal-v1.json")).unwrap();
    fs::rename(root.join("archive-v1"), root.join("archive-kept")).unwrap();
    fs::write(root.join("archive-v1"), b"not a directory").unwrap();
    assert!(broker
        .lock()
        .unwrap()
        .tool(
            &credential,
            "branchline_propose_plan",
            input("failed-save", &[&["status"]])
        )
        .is_err());
    assert_eq!(broker.lock().unwrap().journal.plans.len(), 101);
    assert_eq!(fs::read(root.join("journal-v1.json")).unwrap(), previous);
    fs::remove_file(root.join("archive-v1")).unwrap();
    fs::rename(root.join("archive-kept"), root.join("archive-v1")).unwrap();
    let fresh = propose(&broker, &credential, "failed-save", &[&["status"]]);
    assert!(fresh["approval"].is_null());
}
