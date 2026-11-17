//! The models the program can make pictures with: each is a set of files and the engine that runs it, shown as
//! a card. A set comes from the catalogue below (files the downloads put on the disk) or from the engine
//! itself (the test engine, which has no files).

use std::path::Path;

use art_engine_api::{Capabilities, Defaults, EngineManifest, Family, ModelPart, ModelSet, ParamSpec, Place, Role, SizeRule, Unavailable};
use serde::Serialize;

use crate::engines::{Engines, Entry, Model};

/// A model as the window shows it and as a recipe names it (`id`).
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Card {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) engine_name: String,
    pub(crate) family: String,
    pub(crate) place: Place,
    /// Why the model cannot run on this computer now, as a code with its detail; absent when it can.
    pub(crate) unavailable: Option<Unavailable>,
    /// The downloads the model consists of, by their ids in the manifest of downloads.
    pub(crate) components: Vec<String>,
    pub(crate) caps: Capabilities,
    pub(crate) defaults: Defaults,
    pub(crate) size: SizeRule,
    pub(crate) params: Vec<ParamSpec>,
}

/// A model resolved for a run.
#[derive(Clone, Debug)]
pub(crate) struct Resolved {
    pub(crate) model: Model,
    pub(crate) family: Family,
    pub(crate) place: Place,
    pub(crate) engine_version: String,
}

/// A model of the catalogue: its files under the root, as the downloads name them, and the downloads it
/// consists of. A file another program of the studios already has keeps that program's name and place.
struct Listed {
    id: &'static str,
    name: &'static str,
    engine: &'static str,
    family: &'static str,
    /// The role of a file, the engine's slot when the role alone does not name it, the path under the root.
    parts: &'static [(Role, &'static str, &'static str)],
    components: &'static [&'static str],
}

const CATALOGUE: &[Listed] = &[Listed {
    id: "krea2-turbo",
    name: "Krea 2 Turbo",
    engine: art_engine_sdcpp::ENGINE_ID,
    family: "krea2-turbo",
    parts: &[
        (Role::Diffusion, "", "models/image/krea2-turbo-Q4_K_M.gguf"),
        (Role::TextEncoder, "", "models/image/qwen3-vl-4b-abliterated-Q4_K_M.gguf"),
        (Role::Vae, "", "models/image/wan_2.1_vae.safetensors"),
    ],
    components: &["image-krea2-turbo", "image-encoder-qwen3-vl-4b", "image-vae-wan21"],
}, Listed {
    id: "flux3-klein",
    name: "FLUX.3 Image Klein",
    engine: art_engine_sdcpp::ENGINE_ID,
    family: "flux3-klein",
    parts: &[
        (Role::Diffusion, "", "models/image/flux-3-image-klein-Q4_K_M.gguf"),
        (Role::TextEncoder, "", "models/image/qwen3-vl-4b-abliterated-Q4_K_M.gguf"),
        (Role::Vae, "", "models/image/flux2-vae.safetensors"),
        (Role::PreviewDecoder, "", "models/image/taef2.safetensors"),
    ],
    components: &["image-flux3-klein", "image-encoder-qwen3-vl-4b", "image-vae-flux2", "image-tae-flux2"],
}];

/// The downloads of the engine build a listed model runs on at this computer, ahead of the model's own. The
/// CUDA 12 build is taken when the manifest of downloads has it and the card is an NVIDIA one the build and the
/// driver run on (`hw::cuda_build`; a card the CUDA 13 build would take runs the CUDA 12 one too, which is the only
/// one there is); else the Vulkan build, which runs on any card with a driver.
fn engine_downloads(engine: &str) -> Vec<&'static str> {
    let listed: Vec<&str> = crate::setup::manifest().iter().map(|component| component.id).collect();
    engine_downloads_for(engine, &listed, crate::engines::hw::gpu_report().cuda_build.is_some())
}

fn engine_downloads_for(engine: &str, listed: &[&str], runs_cuda: bool) -> Vec<&'static str> {
    if engine != art_engine_sdcpp::ENGINE_ID {
        return Vec::new();
    }
    if listed.contains(&"sd-engine-cuda12") && runs_cuda {
        vec!["sd-engine-cuda12", "cuda12-runtime"]
    } else {
        vec!["sd-engine-vulkan"]
    }
}

fn engine_unavailable(manifest: &EngineManifest) -> Option<Unavailable> {
    match manifest.usable_backend() {
        Some(_) => None,
        None => manifest.backends.iter().find_map(|backend| backend.unavailable.clone()),
    }
}

fn card(id: &str, name: &str, manifest: &EngineManifest, family: &Family, unavailable: Option<Unavailable>, components: &[&str]) -> Card {
    Card {
        id: id.to_string(),
        name: name.to_string(),
        engine: manifest.id.clone(),
        engine_name: manifest.name.clone(),
        family: family.id.clone(),
        place: manifest.place,
        unavailable,
        components: components.iter().map(|component| component.to_string()).collect(),
        caps: family.caps.clone(),
        defaults: family.defaults.clone(),
        size: family.size.clone(),
        params: family.params.clone(),
    }
}

fn resolved(manifest: &EngineManifest, family: &Family, set: ModelSet) -> Resolved {
    Resolved { model: Model { engine: manifest.id.clone(), set }, family: family.clone(), place: manifest.place, engine_version: manifest.version.clone() }
}

fn of_entry(entry: &Entry) -> Vec<(Card, Resolved)> {
    let manifest = entry.engine.describe();
    let unavailable = engine_unavailable(&manifest);
    entry
        .own_sets
        .iter()
        .filter_map(|set| {
            let family = manifest.family(&set.family)?;
            Some((card(&set.id, &family.name, &manifest, family, unavailable.clone(), &[]), resolved(&manifest, family, set.clone())))
        })
        .collect()
}

fn of_listed(listed: &Listed, engines: &Engines, root: &Path) -> Option<(Card, Resolved)> {
    let entry = engines.entries().iter().find(|entry| entry.id == listed.engine)?;
    let manifest = entry.engine.describe();
    let family = manifest.family(listed.family)?;
    let mut missing: Vec<String> = listed.parts.iter().filter(|(_, _, file)| !root.join(file).is_file()).map(|(_, _, file)| file.to_string()).collect();
    // The engine's library is a download of the model like its weights: without it the model is not installed.
    let engine = engine_unavailable(&manifest);
    if let Some(reason) = engine.as_ref().filter(|reason| reason.code == "engine_library_missing") {
        missing.push(reason.detail.clone());
    }
    let unavailable = if missing.is_empty() { engine } else { Some(Unavailable { code: "not_installed".into(), detail: missing.join(", ") }) };
    let set = ModelSet {
        id: listed.id.to_string(),
        family: listed.family.to_string(),
        parts: listed.parts.iter().map(|(role, slot, file)| ModelPart { role: *role, slot: slot.to_string(), path: root.join(file) }).collect(),
    };
    let mut components = engine_downloads(listed.engine);
    components.extend_from_slice(listed.components);
    Some((card(listed.id, listed.name, &manifest, family, unavailable, &components), resolved(&manifest, family, set)))
}

fn all(engines: &Engines) -> Vec<(Card, Resolved)> {
    let root = engines.root();
    CATALOGUE.iter().filter_map(|listed| of_listed(listed, engines, root)).chain(engines.entries().iter().flat_map(of_entry)).collect()
}

pub(crate) fn cards(engines: &Engines) -> Vec<Card> {
    all(engines).into_iter().map(|(card, _)| card).collect()
}

/// The model a recipe names; `None` when there is no such model.
pub(crate) fn resolve(engines: &Engines, id: &str) -> Option<Resolved> {
    all(engines).into_iter().find(|(card, _)| card.id == id).map(|(_, resolved)| resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_card_resolves_to_its_engine_and_family() {
        let engines = Engines::bare();
        let cards = cards(&engines);
        assert!(cards.iter().any(|card| card.engine == art_engine_mock::ENGINE_ID), "the test engine brings a model in tests");
        for card in cards {
            let resolved = resolve(&engines, &card.id).unwrap();
            assert_eq!((resolved.model.engine, resolved.family.id), (card.engine, card.family));
        }
        assert!(resolve(&engines, "no-such-model").is_none());
    }

    #[test]
    fn a_listed_model_whose_files_are_not_on_the_disk_says_what_is_missing() {
        let engines = Engines::bare();
        let card = cards(&engines).into_iter().find(|card| card.id == "krea2-turbo").unwrap();
        let unavailable = card.unavailable.unwrap();
        assert_eq!(unavailable.code, "not_installed");
        assert!(unavailable.detail.contains("krea2-turbo-Q4_K_M.gguf"));
        assert!(!card.components.is_empty());
    }

    #[test]
    fn the_catalogue_names_engines_families_and_downloads_that_exist() {
        let engines = Engines::bare();
        let downloads: Vec<&str> = crate::setup::manifest().iter().map(|component| component.id).collect();
        let mut seen = std::collections::HashSet::new();
        for listed in CATALOGUE {
            assert!(seen.insert(listed.id), "{} is listed twice", listed.id);
            assert!(of_listed(listed, &engines, engines.root()).is_some(), "{}: no engine {} or no family {}", listed.id, listed.engine, listed.family);
            for component in listed.components {
                assert!(downloads.contains(component), "{}: {component} is not in the manifest of downloads", listed.id);
            }
            if cfg!(windows) {
                for component in engine_downloads(listed.engine) {
                    assert!(downloads.contains(&component), "{}: {component} is not in the manifest of downloads", listed.id);
                }
            }
        }
    }

    #[test]
    fn an_nvidia_card_the_cuda_build_runs_on_takes_it_and_every_other_card_takes_vulkan() {
        let with_cuda = ["sd-engine-vulkan", "sd-engine-cuda12", "cuda12-runtime"];
        let id = art_engine_sdcpp::ENGINE_ID;
        assert_eq!(engine_downloads_for(id, &with_cuda, true), ["sd-engine-cuda12", "cuda12-runtime"]);
        assert_eq!(engine_downloads_for(id, &with_cuda, false), ["sd-engine-vulkan"]);
        assert_eq!(engine_downloads_for(id, &["sd-engine-vulkan"], true), ["sd-engine-vulkan"]);
        assert!(engine_downloads_for("another", &with_cuda, true).is_empty());
    }
}
