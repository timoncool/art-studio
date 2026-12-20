//! A checkpoint is checked by the engine at load time. Other files work, install without running (with
//! the reason), or it is not supported and an install is refused. "Works" is what the engines of this build say,
//! never what the document claims.

use serde::Serialize;

use super::doc::{Doc, Family, Set};
use super::words;
use crate::catalog::Kind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State {
    Works,
    CheckOnLoad,
    InstallsWontRun,
    NotSupported,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Compat {
    pub(crate) state: State,
    /// `works`, `family_not_enabled`, `no_set`, `no_recipe`, `lora_not_enabled`, `own_files_not_used`,
    /// `multipart_gguf`, `format`.
    pub(crate) reason: &'static str,
    pub(crate) text: String,
}

/// What the engines of this build run.
pub(crate) trait Runs {
    /// Effective defaults from the adapter, including corrections for older catalogue recipes.
    fn profile(&self, _engine: &str, _family: &str) -> Option<&art_engine_api::Defaults> {
        None
    }
    /// Whether an engine offers the family.
    fn family(&self, family: &str) -> bool;
    /// Whether the family takes LoRAs through its engine.
    fn lora(&self, family: &str) -> bool;
    /// Whether an engine offers the standalone upscaler operation (ESRGAN/MoSR assets).
    fn upscale(&self) -> bool {
        false
    }
}

fn said(state: State, reason: &'static str, name: &str) -> Compat {
    Compat { state, reason, text: words::state(reason, name) }
}

pub(crate) fn of_family(family: &Family, runs: &dyn Runs) -> Compat {
    match () {
        _ if family.variants.is_empty() => said(State::InstallsWontRun, "no_set", &family.name),
        _ if runs.family(&family.id) => said(State::Works, "works", &family.name),
        // a family the catalogue brings with its recipe: this program cannot read the recipe, or the engine on the
        // disk is older than the recipe needs
        _ if family.recipe.as_ref().is_some_and(|recipe| !super::recipe_supported(recipe)) => said(State::InstallsWontRun, "needs_program_update", &family.name),
        _ if family.recipe.is_some() => said(State::InstallsWontRun, "needs_engine_update", &family.name),
        _ => said(State::InstallsWontRun, "family_not_enabled", &family.name),
    }
}


/// A set works when every model of it works; else it is said as its first model that does not.
pub(crate) fn of_set(doc: &Doc, set: &Set, runs: &dyn Runs) -> Compat {
    let members = set.families.iter().filter_map(|id| doc.family(id)).map(|family| of_family(family, runs));
    match members.clone().find(|compat| compat.state != State::Works) {
        Some(compat) => compat,
        None if members.count() == 0 => said(State::InstallsWontRun, "no_set", &set.name),
        None => said(State::Works, "works", &set.name),
    }
}

/// `name-00001-of-00003.gguf`: a model cut into parts, which the engine does not put together.
fn is_multipart(name: &str) -> bool {
    let Some(stem) = name.to_ascii_lowercase().strip_suffix(".gguf").map(str::to_string) else { return false };
    let mut words = stem.rsplit('-');
    let number = |word: Option<&str>| word.is_some_and(|word| word.len() == 5 && word.chars().all(|c| c.is_ascii_digit()));
    number(words.next()) && words.next() == Some("of") && number(words.next())
}

/// A kind of file bound to `family` (the program's family, none when it has none), whatever its name.
pub(crate) fn of_kind(doc: &Doc, kind: Kind, family: Option<&str>, runs: &dyn Runs) -> Compat {
    if kind == Kind::Upscaler && runs.upscale() {
        return said(State::Works, "works", "");
    }
    let weights = matches!(kind, Kind::Checkpoint | Kind::Lora | Kind::Vae);
    match (kind, family.and_then(|id| doc.family(id))) {
        _ if !weights => said(State::InstallsWontRun, "own_files_not_used", ""),
        (Kind::Checkpoint, _) => said(State::CheckOnLoad, "check_on_load", ""),
        (_, None) => said(State::InstallsWontRun, "no_recipe", ""),
        (_, Some(family)) if !runs.family(&family.id) => said(State::InstallsWontRun, "family_not_enabled", &family.name),
        (Kind::Lora, Some(family)) if runs.lora(&family.id) => said(State::Works, "works", &family.name),
        (Kind::Lora, Some(family)) => said(State::InstallsWontRun, "lora_not_enabled", &family.name),
        (_, Some(family)) => said(State::InstallsWontRun, "own_files_not_used", &family.name),
    }
}

/// A file of a site or of the folders: what its name rules out first, then what its kind and family allow.
pub(crate) fn of_file(doc: &Doc, name: &str, kind: Kind, family: Option<&str>, runs: &dyn Runs) -> Compat {
    let weights = matches!(kind, Kind::Checkpoint | Kind::Lora | Kind::Vae);
    let read = name.rsplit_once('.').is_some_and(|(_, extension)| matches!(extension.to_ascii_lowercase().as_str(), "gguf" | "safetensors" | "sft"));
    match () {
        _ if is_multipart(name) => said(State::NotSupported, "multipart_gguf", name),
        _ if kind == Kind::Upscaler && name.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("onnx")) => {
            said(State::NotSupported, "format", name)
        }
        _ if weights && !read => said(State::NotSupported, "format", name),
        _ => of_kind(doc, kind, family, runs),
    }
}
