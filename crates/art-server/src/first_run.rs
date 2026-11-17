//! The first run: what this computer is, the least it needs on disk to make a picture, how the run was left, and
//! what the program sends out of the computer. A run is passed when what it needs is on disk, or the person went
//! on without it (cloud, mixed, "just look around"); `ready` of the setup status keeps its own meaning: pictures
//! can be made here.

mod privacy;
mod saved;

use std::path::Path;

use serde_json::{json, Value};

use crate::families::{self, Doc, Fit, Folder, Minimum, Runs};
use crate::setup::{self, DlError};

pub(crate) use privacy::{consent_ids, privacy_table, Inputs as PrivacyInputs};
pub(crate) use saved::{consents, load as saved, store, store_consents, Saved, HOW};

/// What the computer is, as the rule needs it: injected, so nothing here reads the hardware.
pub(crate) struct Machine {
    pub(crate) gpu_name: Option<String>,
    pub(crate) vram: u64,
    pub(crate) ram: u64,
}

/// The engine builds a model of `engine` runs on that this build can download.
fn engine_builds(engine: &str) -> Vec<&'static str> {
    let listed = setup::manifest();
    crate::models::engine_downloads(engine).into_iter().filter(|id| listed.iter().any(|component| component.id == *id)).collect()
}

/// The components a first run waits for in the local mode: the engine build and the files of the least model
/// (`families::minimum`). Nothing when pictures are made in the cloud, when the computer cannot run the least
/// model, or, for the files, when a model that works here is on disk already.
pub(crate) fn gate_for(doc: &Doc, vram: u64, runs: &dyn Runs, root: &Path, mode: &str, low_memory: bool) -> Vec<String> {
    if mode != "local" {
        return Vec::new();
    }
    let disk = Folder::new(root);
    let Some(least) = families::minimum(doc, vram, runs, &disk, low_memory).filter(Minimum::runs_locally) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = engine_builds(&least.engine).into_iter().map(str::to_string).collect();
    if !families::any_complete(doc, vram, runs, &disk) {
        ids.extend(least.files.iter().map(|file| file.id.clone()));
    }
    ids
}

/// `gate_for` on this computer.
pub(crate) fn gate(root: &Path, models_root: &Path, runs: &dyn Runs, low_memory: bool) -> Vec<String> {
    gate_for(families::doc(), crate::engines::hw::total_vram(), runs, root, crate::engines::selection::run_mode(models_root), low_memory)
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.0}", bytes as f64 / (1u64 << 30) as f64)
}

/// The first run's account of this computer: the card, the set and the least model with its files and sizes, how
/// well it runs here and the ways out of a computer that cannot run it.
pub(crate) fn report(doc: &Doc, machine: &Machine, runs: &dyn Runs, root: &Path, mode: &str, kept: &Saved, free_bytes: Option<u64>) -> Value {
    let disk = Folder::new(root);
    let set = families::recommended(doc, machine.vram, runs);
    let least = families::minimum(doc, machine.vram, runs, &disk, kept.low_memory);
    let verdict = match &least {
        None => "cannot",
        Some(least) if !least.runs_locally() => "cannot",
        Some(_) if machine.vram == 0 => "slow",
        Some(_) => "ready",
    };
    let card = machine.gpu_name.clone().unwrap_or_default();
    let family_name = |id: &str| doc.family(id).map_or_else(|| id.to_string(), |family| family.name.clone());
    let reason = match (&least, set) {
        (None, _) => t!("first-run-no-set"),
        (Some(least), _) if !least.runs_locally() => t!("first-run-too-small", card = card.clone(), gb = gigabytes(machine.vram), model = family_name(&least.family)),
        (Some(_), Some(set)) if machine.vram == 0 => t!("first-run-no-card", set = set.name.clone()),
        (Some(_), Some(set)) => t!(
            "first-run-found",
            card = card.clone(),
            gb = gigabytes(machine.vram),
            set = set.name.clone(),
            models = set.families.iter().map(|id| family_name(id)).collect::<Vec<_>>().join(", ")
        ),
        (Some(_), None) => t!("first-run-no-set"),
    };
    let exits: &[&str] = if verdict == "cannot" { &["cloud", "look_around", "check_again"] } else { &["look_around"] };
    let manifest = setup::manifest();
    let builds: Vec<Value> = least
        .iter()
        .flat_map(|least| engine_builds(&least.engine))
        .filter_map(|id| manifest.iter().find(|component| component.id == id))
        .map(|component| {
            let status = setup::component_status(root, component);
            json!({ "id": component.id, "name": component.name, "bytes": component.size, "installed": status.installed })
        })
        .collect();
    let build_bytes: u64 = builds.iter().filter(|build| build["installed"] == json!(false)).filter_map(|build| build["bytes"].as_u64()).sum();
    let minimum = least.as_ref().map(|least| {
        json!({
            "set": least.set,
            "family": least.family,
            "name": family_name(&least.family),
            "quant": least.quant,
            "fit": least.fit,
            "files": least.files,
            "builds": builds,
            "missing_bytes": least.bytes_missing() + build_bytes,
            "gated": !gate_for(doc, machine.vram, runs, root, mode, kept.low_memory).is_empty(),
        })
    });
    json!({
        "passed": kept.passed,
        "how": kept.how,
        "low_memory": kept.low_memory,
        "mode": mode,
        "gpu": { "name": machine.gpu_name, "vram_bytes": machine.vram },
        "ram_bytes": machine.ram,
        "verdict": verdict,
        "reason": reason,
        "exits": exits,
        "recommended_set": set.map(|set| set.id.clone()),
        "minimum": minimum,
        "free_bytes": free_bytes,
        "fit": least.as_ref().map(|least| least.fit).unwrap_or(Fit::NoCard),
    })
}

/// Records how the first run was left.
pub(crate) fn finish(root: &Path, how: &str) -> Result<Saved, DlError> {
    if !HOW.contains(&how) {
        return Err(DlError::new("bad_request", t!("engine-bad-request", field = "how".to_string(), detail = HOW.join(", "))));
    }
    let mut kept = saved(root)?;
    kept.passed = true;
    kept.how = Some(how.to_string());
    store(root, &kept)?;
    Ok(kept)
}

/// Records the low-memory choice: the first model is then the smallest quantization.
pub(crate) fn set_low_memory(root: &Path, on: bool) -> Result<Saved, DlError> {
    let mut kept = saved(root)?;
    kept.low_memory = on;
    store(root, &kept)?;
    Ok(kept)
}

#[cfg(test)]
mod tests;
