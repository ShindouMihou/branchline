use super::{cancellation_finished, digest, persist, Client, Journal, Plan};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

const RECENT_FINISHED: usize = 100;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Reference {
    id: String,
    sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredJournal<'a> {
    schema_version: u32,
    enabled: bool,
    auto_open: bool,
    notifications: bool,
    clients: &'a [Client],
    plans: Vec<&'a Plan>,
    archived: Vec<Reference>,
}

pub(super) fn archived_ids(plans: &[Plan]) -> HashSet<&str> {
    let mut finished = plans
        .iter()
        .enumerate()
        .filter(|(_, plan)| cancellation_finished(&plan.status))
        .collect::<Vec<_>>();
    finished.sort_by_key(|(index, plan)| (plan.created_at, *index));
    let count = finished.len().saturating_sub(RECENT_FINISHED);
    finished
        .into_iter()
        .take(count)
        .map(|(_, plan)| plan.id.as_str())
        .collect()
}

fn path(dir: &Path, hash: &str) -> Result<PathBuf, String> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid request archive reference.".into());
    }
    Ok(dir.join(format!("{hash}.json")))
}

fn directory(dir: &Path) -> Result<PathBuf, String> {
    let archive = dir.join("archive-v1");
    if !archive.exists() {
        fs::create_dir(&archive).map_err(|e| format!("Could not create request archive: {e}"))?;
    }
    let metadata = fs::symlink_metadata(&archive).map_err(|e| e.to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Request archive must be a local directory, not a link.".into());
    }
    fs::set_permissions(&archive, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    Ok(archive)
}

fn read(dir: &Path, reference: &Reference) -> Result<Plan, String> {
    let file = path(dir, &reference.sha256)?;
    let metadata = fs::symlink_metadata(&file)
        .map_err(|e| format!("Request archive unavailable; history was not removed: {e}"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Request archive record is not a regular file.".into());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    if digest(&bytes) != reference.sha256 {
        return Err("Request archive integrity check failed; history was not removed.".into());
    }
    let plan: Plan = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Request archive could not be decoded: {e}"))?;
    if plan.id != reference.id || !cancellation_finished(&plan.status) {
        return Err("Request archive identity or state is invalid.".into());
    }
    Ok(plan)
}

pub(super) fn restore(dir: &Path, journal: &mut Journal) -> Result<(), String> {
    if journal.archived.is_empty() {
        return Ok(());
    }
    let archive = directory(dir)?;
    let mut ids = journal
        .plans
        .iter()
        .map(|p| p.id.clone())
        .collect::<HashSet<_>>();
    let mut restored = Vec::with_capacity(journal.archived.len());
    for reference in &journal.archived {
        if !ids.insert(reference.id.clone()) {
            return Err("Duplicate request in journal/archive; no actions will run.".into());
        }
        restored.push(read(&archive, reference)?);
    }
    restored.append(&mut journal.plans);
    restored.sort_by_key(|p| p.created_at);
    journal.plans = restored;
    journal.archived.clear();
    Ok(())
}

pub(super) fn save(dir: &Path, journal: &Journal) -> Result<(), String> {
    let archived = archived_ids(&journal.plans);
    let archive = directory(dir)?;
    let mut references = Vec::with_capacity(archived.len());
    for plan in journal
        .plans
        .iter()
        .filter(|p| archived.contains(p.id.as_str()))
    {
        let bytes = serde_json::to_vec(plan).map_err(|e| e.to_string())?;
        let reference = Reference {
            id: plan.id.clone(),
            sha256: digest(&bytes),
        };
        let file = path(&archive, &reference.sha256)?;
        if file.exists() {
            read(&archive, &reference)?;
        } else {
            persist(&file, plan)?;
        }
        references.push(reference);
    }
    let retained = references
        .iter()
        .map(|r| format!("{}.json", r.sha256))
        .collect::<HashSet<_>>();
    let stored = StoredJournal {
        schema_version: journal.schema_version,
        enabled: journal.enabled,
        auto_open: journal.auto_open,
        notifications: journal.notifications,
        clients: &journal.clients,
        plans: journal
            .plans
            .iter()
            .filter(|p| !archived.contains(p.id.as_str()))
            .collect(),
        archived: references,
    };
    persist(&dir.join("journal-v1.json"), &stored)?;
    if let Ok(entries) = fs::read_dir(&archive) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if let Some(hash) = name.strip_suffix(".json") {
                if path(&archive, hash).is_ok() && !retained.contains(name.as_ref()) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    Ok(())
}
