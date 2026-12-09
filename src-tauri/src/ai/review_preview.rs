use super::*;

// A single worker bounds Git fan-out during a burst. Never hold the broker lock during Git I/O.
pub(super) fn schedule(shared: &Shared) {
    let Ok(mut broker) = shared.lock() else { return };
    if broker.preview_worker_running || !broker.journal.plans.iter().any(waiting) {
        return;
    }
    broker.preview_worker_running = true;
    let shared = shared.clone();
    std::thread::spawn(move || run(shared));
}

fn waiting(plan: &Plan) -> bool {
    plan.status == "pending_review" && plan.preview.is_none()
}

fn run(shared: Shared) {
    loop {
        let (id, root, steps) = {
            let Ok(mut broker) = shared.lock() else { return };
            let Some(plan) = broker.journal.plans.iter().find(|p| waiting(p)) else {
                let Broker { auto_candidates, journal, .. } = &mut *broker;
                auto_candidates.retain(|id| journal.plans.iter().any(|p| p.id == *id && p.status == "pending_review"));
                broker.preview_worker_running = false;
                return;
            };
            (plan.id.clone(), plan.repository.clone(), plan.steps.clone())
        };
        let result = git::ai::preview(Path::new(&root), &steps);
        let Ok(mut broker) = shared.lock() else { return };
        let Ok(plan) = broker.plan_mut(&id) else { continue };
        if !waiting(plan) {
            continue;
        }
        match result {
            Ok(preview) => {
                plan.digest = digest(&serde_json::to_vec(&(&plan.input_digest, &plan.client_id, &plan.repository, &preview.fingerprint)).expect("strings serialize"));
                plan.preview = Some(preview);
            }
            Err(reason) => {
                plan.status = "blocked".into();
                plan.issue = Some(reason);
            }
        }
        let automatic = broker.auto_candidates.contains(&id);
        if let Err(error) = broker.save() {
            if let Ok(plan) = broker.plan_mut(&id) {
                plan.preview = None;
                plan.status = "blocked".into();
                plan.issue = Some(format!("Could not save the review details: {error}"));
            }
        }
        let changed = broker.alert_changed.clone();
        drop(broker);
        if let Some(changed) = changed { changed(&id); }
        if automatic {
            auto_approval::dispatch(&shared, &id);
        }
    }
}
