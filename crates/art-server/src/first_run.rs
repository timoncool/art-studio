//! The first run: what this computer is, the least it needs on disk to make a picture, how the run was left, and
//! what the program sends out of the computer. A run is passed when what it needs is on disk, or the person went
//! on without it (cloud, mixed, "just look around"); `ready` of the setup status keeps its own meaning: pictures
//! can be made here.

mod privacy;
mod saved;

use std::path::Path;

use serde_json::{json, Value};

use crate::families::{self, Disk, Doc, Fit, Folder, Minimum, PartFile, Presence, Runs};
use crate::setup::{self, DlError};

pub(crate) use privacy::{privacy_table, Inputs as PrivacyInputs};
pub(crate) use saved::{consents, load as saved, update, update_consents, Saved, HOW};

pub(crate) const MEMORY_CONSENT: &str = "memory_weights_to_ram";

pub(crate) fn consent_ids() -> impl Iterator<Item = &'static str> {
    privacy::consent_ids().into_iter().chain([MEMORY_CONSENT])
}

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

/// What the first run installs and makes the first picture with: the least model, or a model that works here and is
/// on disk whole already (`own`), for which only its engine build is owed.
struct Chosen {
    least: Minimum,
    own: Option<Own>,
}

struct Own {
    family: String,
    name: String,
    engine: String,
    files: Vec<PartFile>,
}

impl Chosen {
    fn of(doc: &Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, low_memory: bool) -> Option<Chosen> {
        let least = families::minimum(doc, vram, runs, disk, low_memory)?;
        let own = families::complete_model(doc, vram, runs, disk, Some(&least.family))
            .map(|whole| Own { family: whole.family.id.clone(), name: whole.family.name.clone(), engine: whole.family.engine.clone(), files: whole.files });
        Some(Chosen { least, own })
    }

    /// The files of the model the first picture is made with.
    fn files(&self) -> &[PartFile] {
        self.own.as_ref().map_or(self.least.files.as_slice(), |own| own.files.as_slice())
    }

    fn engine(&self) -> &str {
        self.own.as_ref().map_or(self.least.engine.as_str(), |own| own.engine.as_str())
    }

    fn family(&self) -> &str {
        self.own.as_ref().map_or(self.least.family.as_str(), |own| own.family.as_str())
    }
}

/// The components a first run waits for in the local mode: the engine build and the files of the least model
/// (`families::minimum`). Nothing when pictures are made in the cloud or when the computer cannot run the least
/// model; when a model that works here is on disk whole, only the engine build it runs on.
pub(crate) fn gate_for(doc: &Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, mode: &str, low_memory: bool) -> Vec<String> {
    if mode != "local" {
        return Vec::new();
    }
    let Some(chosen) = Chosen::of(doc, vram, runs, disk, low_memory).filter(|chosen| chosen.least.runs_locally()) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = engine_builds(chosen.engine()).into_iter().map(str::to_string).collect();
    if chosen.own.is_none() {
        ids.extend(chosen.least.files.iter().map(|file| file.id.clone()));
    }
    ids
}

/// The body of the install the first run's download starts: the model on disk when there is one (only its engine
/// build is fetched), else the least model, in its smallest quantization when memory is low.
pub(crate) fn install_target(doc: &Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, low_memory: bool) -> Option<Value> {
    let chosen = Chosen::of(doc, vram, runs, disk, low_memory)?;
    Some(match chosen.own {
        Some(own) => json!({ "family": own.family }),
        None if low_memory => json!({ "family": chosen.least.family, "quant": chosen.least.quant }),
        None => json!({ "family": chosen.least.family }),
    })
}

/// `gate_for` on this computer.
pub(crate) fn gate(root: &Path, models_root: &Path, runs: &dyn Runs, low_memory: bool) -> Vec<String> {
    gate_for(families::doc(), crate::engines::hw::card_memory(), runs, &Folder::new(root), crate::engines::selection::run_mode(models_root), low_memory)
}

/// Whether the first run has to be shown whatever is on disk: pictures are made locally and the computer cannot
/// run the least model, or no set is offered for it. `gate_for` names nothing then, so `ready` alone cannot say it.
pub(crate) fn waits_for_an_exit(doc: &Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, mode: &str, low_memory: bool) -> bool {
    mode == "local" && Chosen::of(doc, vram, runs, disk, low_memory).is_none_or(|chosen| !chosen.least.runs_locally())
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.0}", bytes as f64 / (1u64 << 30) as f64)
}

/// The `minimum` of the report: what the run installs, and what is still owed for it. When a model that works here
/// is on disk (`models_ready`), `files` are the files of that model (what it lacks of its default parts is owed with
/// the engine build, none of it holds the run back) and `picture_family` names it.
fn minimum_view(doc: &Doc, chosen: &Chosen, builds: Vec<Value>, build_bytes: u64, gated: bool) -> Value {
    let least = &chosen.least;
    let name = doc.family(&least.family).map_or(least.family.as_str(), |family| family.name.as_str());
    let model_terms = doc.family(chosen.family()).map(|family| json!({
        "id": family.id,
        "name": family.name,
        "licence": family.licence,
        "access": family.access,
        "original_access": family.original_access,
    }));
    let models_owed: u64 = chosen.files().iter().filter(|file| file.presence == Presence::Missing).map(|file| file.bytes).sum();
    json!({
        "set": least.set,
        "family": least.family,
        "name": name,
        "model_terms": model_terms,
        "quant": least.quant,
        "fit": least.fit,
        "files": chosen.files(),
        "builds": builds,
        "models_ready": chosen.own.is_some(),
        "picture_family": chosen.family(),
        "picture_name": chosen.own.as_ref().map_or(name, |own| own.name.as_str()),
        "missing_bytes": models_owed + build_bytes,
        "gated": gated,
    })
}

/// The first run's account of this computer: the card, the set and the least model with its files and sizes, how
/// well it runs here and the ways out of a computer that cannot run it.
pub(crate) fn report(doc: &Doc, machine: &Machine, runs: &dyn Runs, root: &Path, mode: &str, kept: &Saved, free_bytes: Option<u64>) -> Value {
    let disk = Folder::new(root);
    let set = families::recommended(doc, machine.vram, runs);
    let chosen = Chosen::of(doc, machine.vram, runs, &disk, kept.low_memory);
    let least = chosen.as_ref().map(|chosen| &chosen.least);
    let verdict = match least {
        None => "cannot",
        Some(least) if !least.runs_locally() => "cannot",
        Some(_) if machine.vram == 0 => "slow",
        Some(_) => "ready",
    };
    let card = machine.gpu_name.clone().unwrap_or_default();
    let family_name = |id: &str| doc.family(id).map_or_else(|| id.to_string(), |family| family.name.clone());
    let reason = match (least, set) {
        (None, _) => t!("first-run-no-set"),
        (Some(least), _) if !least.runs_locally() => t!("first-run-too-small", card = card.clone(), gb = gigabytes(machine.vram), model = family_name(&least.family)),
        (Some(_), Some(set)) if machine.vram == 0 && !card.is_empty() => t!("first-run-card-memory-unknown", card = card.clone(), set = set.name.clone()),
        (Some(_), Some(set)) if machine.vram == 0 => t!("first-run-no-card", set = set.name.clone()),
        (Some(_), Some(set)) => {
            let models: Vec<String> = set.families.iter().map(|id| family_name(id)).collect();
            // a set of one model of its own name is named once
            if models.len() == 1 && models[0] == set.name {
                t!("first-run-found-one", card = card.clone(), gb = gigabytes(machine.vram), set = set.name.clone())
            } else {
                t!("first-run-found", card = card.clone(), gb = gigabytes(machine.vram), set = set.name.clone(), models = models.join(", "))
            }
        }
        (Some(_), None) => t!("first-run-no-set"),
    };
    let exits: &[&str] = if verdict == "cannot" { &["cloud", "look_around", "check_again"] } else { &["look_around"] };
    let manifest = setup::manifest();
    let builds: Vec<Value> = chosen
        .iter()
        .flat_map(|chosen| engine_builds(chosen.engine()))
        .filter_map(|id| manifest.iter().find(|component| component.id == id))
        .map(|component| {
            let status = setup::component_status(root, component);
            json!({ "id": component.id, "name": component.name, "bytes": component.size, "installed": status.installed })
        })
        .collect();
    let build_bytes: u64 = builds.iter().filter(|build| build["installed"] == json!(false)).filter_map(|build| build["bytes"].as_u64()).sum();
    let gated = !gate_for(doc, machine.vram, runs, &disk, mode, kept.low_memory).is_empty();
    let minimum = chosen.as_ref().map(|chosen| minimum_view(doc, chosen, builds, build_bytes, gated));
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
    update(root, |kept| {
        kept.passed = true;
        kept.how = Some(how.to_string());
    })
}

/// Records the low-memory choice: the first model is then the smallest quantization.
pub(crate) fn set_low_memory(root: &Path, on: bool) -> Result<Saved, DlError> {
    update(root, |kept| kept.low_memory = on)
}

#[cfg(test)]
mod tests;
