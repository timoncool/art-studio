//! The engines the program runs. An adapter crate is named here and nowhere else: a new engine is a new crate
//! and one more entry of `build`. The order is the order the window shows them in.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use art_engine_api::{BackendId, Engine, ModelSet};

use super::builds::{self, Build, Settings};
use crate::families::Doc;

/// Where the shipped catalogue puts the engine's builds, under the root: what the tests lay out.
#[cfg(test)]
pub(crate) const SDCPP_CUDA12_DIR: &str = "models/engine/sd-cuda12";
#[cfg(test)]
pub(crate) const SDCPP_VULKAN_DIR: &str = "models/engine/sd-vulkan";

pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) engine: Arc<dyn Engine>,
    /// Model sets the engine brings itself, with no files of the catalogue.
    pub(crate) own_sets: Vec<ModelSet>,
}

/// The test engine is for development and tests: a release build registers it only when asked by the
/// environment, and nothing offers it to a user.
fn test_engine_wanted() -> bool {
    cfg!(debug_assertions) || std::env::var("ART_STUDIO_MOCK_ENGINE").is_ok_and(|value| value == "1")
}

pub(super) fn build(root: &Path) -> Vec<Entry> {
    if let Err(e) = super::builds::apply_pending(root, &|component, settings| super::builds::installed_commit(root, component, settings)) {
        tracing::error!("[ERROR] an engine build was not swapped back, it stays as it is: {e}");
    }
    listed(root)
}

pub(super) fn sdcpp(root: &Path) -> art_engine_sdcpp::SdcppEngine {
    let own = match Settings::load(root) {
        Ok(settings) => settings.folders.get(art_engine_sdcpp::ENGINE_ID).map(|own| (own.backend, PathBuf::from(&own.dir))),
        Err(e) => {
            tracing::error!("[ERROR] the engines' own folders could not be read: {e}");
            None
        }
    };
    let local_dir = own.as_ref().map(|(_, dir)| dir.clone());
    let at = root.to_path_buf();
    // the catalogue in use lists an engine's builds in the order they are tried: the first whose library is on the
    // disk; a person's own folder comes first
    let listing = move || -> Vec<art_engine_sdcpp::Runtime> {
        let catalogue = crate::families::current();
        let mut runtimes: Vec<_> = own.iter()
            .map(|(backend, dir)| own_runtime(&at, *backend, dir, &catalogue.builds))
            .collect();
        runtimes.extend(published_runtimes(&at, catalogue.doc, &crate::families::platform(), &catalogue.builds));
        runtimes
    };
    let runtimes = listing();
    let home = root.to_path_buf();
    let recipes = move || catalogue_recipes(&home);
    let models_root = crate::app::models_root(root);
    let data = root.to_path_buf();
    let local_batch = [std::sync::OnceLock::new(), std::sync::OnceLock::new()];
    art_engine_sdcpp::SdcppEngine::new(runtimes).listing(Arc::new(listing)).recipes(Arc::new(recipes))
        .protocol_for(super::compat::protocol_for)
        .preview_settings(Arc::new(move || super::selection::preview_settings(&models_root)))
        .permits_recipe(|family, commit| permits_recipe(crate::families::doc(), family, commit))
        .batch_probe(Arc::new(move |runtime, extended| {
            if Some(&runtime.dir) == local_dir.as_ref() {
                // A change of the user's engine folder takes effect at the next restart.
                return *local_batch[extended as usize].get_or_init(|| super::runtime::probe_joint_batch(&data, extended));
            }
            let Ok(settings) = Settings::load(&data) else { return 1 };
            let catalogue = crate::families::current();
            catalogue.builds.iter()
                .filter(|build| build.engine == art_engine_sdcpp::ENGINE_ID && build.backend == runtime.backend)
                .filter(|build| builds::runtime_installation(catalogue.doc, &crate::families::platform(), build, &data, &settings)
                    .is_ok_and(|(dir, _)| dir == runtime.dir))
                .filter_map(|build| builds::installed_commit(&data, build.component, &settings))
                .filter(|commit| super::compat::is_accepted(commit))
                .filter(|commit| !extended || art_engine_sdcpp::extended_image_batch(commit))
                .map(|commit| art_engine_sdcpp::joint_batch_limit(&commit)).next().unwrap_or(1)
        }))
}

/// The engines of `build` as the folders hold them now, without swapping back a build a rollback waits for: what
/// a question about the engines asks while they may be running.
pub(super) fn listed(root: &Path) -> Vec<Entry> {
    let mut all = vec![Entry {
        id: art_engine_sdcpp::ENGINE_ID.to_string(),
        engine: super::runtime::wrap(root, Arc::new(sdcpp(root))),
        own_sets: Vec::new(),
    }];
    if test_engine_wanted() {
        let step = Duration::from_millis(if cfg!(test) { 2 } else { 160 });
        all.push(Entry {
            id: art_engine_mock::ENGINE_ID.to_string(),
            engine: Arc::new(art_engine_mock::MockEngine::new(step)),
            own_sets: vec![art_engine_mock::MockEngine::set()],
        });
    }
    match super::cloud_entry::from_profile(root) {
        Ok(Some(entry)) => all.push(entry),
        Ok(None) => {}
        Err(error) => tracing::warn!(code = error.code(), "[ERROR] the Cloud snapshot could not be registered"),
    }
    all
}

/// Whether a build of an engine of the list computes on a card.
pub(super) fn any_on_a_card(entries: &[Entry]) -> bool {
    entries.iter().any(|entry| super::arbiter::computes_on_a_card(&entry.engine.describe()))
}

pub(super) fn published_runtimes(root: &Path, doc: &Doc, platform: &str, published: &[Build]) -> Vec<art_engine_sdcpp::Runtime> {
    let settings = match Settings::load(root) {
        Ok(settings) => settings,
        Err(e) => {
            tracing::error!("[ERROR] published engine runtimes are not listed because the engines' settings could not be read: {e}");
            return Vec::new();
        }
    };
    published.iter()
        .filter(|build| build.engine == art_engine_sdcpp::ENGINE_ID)
        .filter_map(|build| match builds::runtime_installation(doc, platform, build, root, &settings) {
            Ok((dir, beside)) => Some(art_engine_sdcpp::Runtime { backend: build.backend, dir, beside }),
            Err(e) => {
                tracing::error!("[ERROR] published engine runtime is not listed: {e}");
                None
            }
        })
        .collect()
}

fn own_runtime(root: &Path, backend: BackendId, dir: &Path, published: &[Build]) -> art_engine_sdcpp::Runtime {
    // a folder of the person's own takes the runtimes the published build of its kind of computing takes
    let beside = published
        .iter()
        .find(|build| build.engine == art_engine_sdcpp::ENGINE_ID && build.backend == backend)
        .map(|build| build.beside.iter().map(|folder| root.join(folder)).collect())
        .unwrap_or_default();
    art_engine_sdcpp::Runtime { backend, dir: dir.to_path_buf(), beside }
}


// Local batch builds descend from the published c-3 release (verified with
// git merge-base --is-ancestor). Only use its position for recipe ordering;
// library identity and protocol validation still use the real commit.
fn recipe_baseline(commit: &str) -> &str {
    if art_engine_sdcpp::joint_batch_revision(commit) { "a5bbabb" } else { commit }
}

fn permits_recipe(doc: &Doc, family: &str, commit: &str) -> bool {
    let id = art_engine_sdcpp::ENGINE_ID;
    let Some(recipe) = doc.families.iter().find(|row| row.engine == id && row.id == family).and_then(|row| row.recipe.as_ref()) else {
        return true;
    };
    let Some(engine) = doc.engines.get(id) else { return false };
    let version = if engine.releases.iter().any(|r| commit.starts_with(&r.version)) {
        commit
    } else {
        recipe_baseline(commit)
    };
    let mut matches = engine.releases.iter().enumerate().filter(|(_, release)| version.starts_with(&release.version));
    let Some((index, release)) = matches.next() else { return recipe.min_release.is_none() && art_engine_sdcpp::pinned_protocol(commit).is_some() };
    if version != commit && art_engine_sdcpp::pinned_protocol(commit) != Some(release.protocol.as_str()) {
        return false;
    }
    if matches.next().is_some() || release.withdrawn || !builds::protocols(id).contains(&release.protocol.as_str()) {
        return false;
    }
    recipe.min_release.as_ref().is_none_or(|minimum| engine.releases[index..].iter().any(|row| &row.version == minimum))
}

/// The families of the catalogue in use the engine runs by their recipe: a recipe this program reads, verified
/// through the adapter, whose oldest release of the engine is not newer than a build on the disk.
pub(crate) fn catalogue_recipes(root: &Path) -> Vec<art_engine_sdcpp::CatalogueRecipe> {
    let doc = crate::families::doc();
    let settings = super::builds::Settings::load(root).unwrap_or_default();
    let installed: Vec<_> = super::builds::builds()
        .iter()
        .filter(|build| build.engine == art_engine_sdcpp::ENGINE_ID)
        .filter_map(|build| super::builds::installed_commit(root, build.component, &settings))
        .collect();
    doc.families
        .iter()
        .filter(|family| family.engine == art_engine_sdcpp::ENGINE_ID)
        .filter_map(|family| {
            let recipe = family.recipe.as_ref().filter(|recipe| crate::families::recipe_supported(recipe))?;
            if recipe.min_release.is_some() && !installed.iter().any(|commit| permits_recipe(doc, &family.id, commit)) {
                return None;
            }
            let verified = serde_json::from_value(recipe.verified.clone()).ok()?;
            Some(art_engine_sdcpp::CatalogueRecipe { spec: recipe.spec.clone(), verified })
        })
        .collect()
}

/// Whether `dir` holds the library of the engine `engine` for `backend`; the reason when it does not.
pub(crate) fn probe_folder(root: &Path, engine: &str, backend: BackendId, dir: &Path) -> Result<(), art_engine_api::Unavailable> {
    if engine != art_engine_sdcpp::ENGINE_ID {
        return Err(art_engine_api::Unavailable { code: "engine_not_registered".into(), detail: engine.to_string() });
    }
    let probe = art_engine_sdcpp::SdcppEngine::new(vec![own_runtime(root, backend, dir, builds::builds())]).protocol_for(super::compat::protocol_for);
    match probe.describe().backends.into_iter().find_map(|found| found.unavailable) {
        Some(reason) => Err(reason),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_batch_build_inherits_only_verified_recipe_floor() {
        let mut doc = crate::families::doc().clone();
        let id = "ideogram4-6";
        assert!(permits_recipe(&doc, id, "3e73864"));
        assert!(permits_recipe(&doc, id, "e018b8b"));
        assert!(!permits_recipe(&doc, id, "e018b8b0"));
        assert!(!permits_recipe(&doc, id, "3e738640"));
        assert!(!permits_recipe(&doc, id, "532d2c1"));
        let engine = doc.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap();
        let mut future = engine.releases[0].clone();
        future.version = "c0ffee1".into();
        engine.releases.insert(0, future);
        let recipe = doc.families.iter_mut().find(|f| f.id == id).unwrap().recipe.as_mut().unwrap();
        recipe.min_release = Some("c0ffee1".into());
        assert!(!permits_recipe(&doc, id, "3e73864"));
        assert!(!permits_recipe(&doc, id, "e018b8b"));
        doc.families.iter_mut().find(|f| f.id == id).unwrap().recipe.as_mut().unwrap().min_release = Some("a5bbabb".into());
        doc.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap().releases.iter_mut().find(|r| r.version == "a5bbabb").unwrap().withdrawn = true;
        assert!(!permits_recipe(&doc, id, "3e73864"));
        assert!(!permits_recipe(&doc, id, "e018b8b"));
    }

    #[test]
    fn a_new_recipe_checks_the_loaded_dll_not_a_newer_install_on_another_backend() {
        let mut doc = crate::families::doc().clone();
        let family = doc.families.iter_mut().find(|row| row.recipe.is_some()).unwrap();
        let id = family.id.clone();
        family.recipe.as_mut().unwrap().min_release = Some("c0ffee1".into());
        let engine = doc.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap();
        let older = engine.releases[0].version.clone();
        let mut next = engine.releases[0].clone();
        next.version = "c0ffee1".into();
        next.protocol = "sdcpp-c-3".into();
        engine.releases.insert(0, next);
        assert!(!permits_recipe(&doc, &id, &older));
        assert!(!permits_recipe(&doc, &id, "c0ff"));
        assert!(permits_recipe(&doc, &id, "c0ffee1234"));
        doc.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap().releases[0].withdrawn = true;
        assert!(!permits_recipe(&doc, &id, "c0ffee1"));
    }

    #[test]
    fn every_engine_is_registered_under_the_id_it_describes_itself_with() {
        let mut seen = std::collections::HashSet::new();
        for entry in build(Path::new("no-such-root")) {
            assert_eq!(entry.engine.describe().id, entry.id);
            assert!(seen.insert(entry.id.clone()), "{} is registered twice", entry.id);
        }
    }


    #[test]
    fn the_selected_local_cuda13_runtime_gates_joint_pictures_without_loading_weights() {
        use art_engine_api::{Operation, Request};
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("my-cuda13");
        std::fs::create_dir(&local).unwrap();
        for name in ["stable-diffusion.dll", "libstable-diffusion.dylib", "libstable-diffusion.so"] {
            std::fs::write(local.join(name), b"").unwrap();
        }
        let mut settings = Settings::default();
        settings.folders.insert(art_engine_sdcpp::ENGINE_ID.into(), builds::OwnFolder {
            backend: BackendId::Cuda13,
            dir: local.display().to_string(),
        });
        settings.save(root.path()).unwrap();
        for supported in [false, true] {
            let expected = local.clone();
            let engine = sdcpp(root.path()).batch_probe(Arc::new(move |runtime, extended| {
                if extended { return 1; }
                assert_eq!(runtime.dir, expected);
                assert_eq!(runtime.backend, BackendId::Cuda13);
                if supported { 64 } else { 1 }
            }));
            for id in ["flux3-klein", "qwen-image-21", "qwen-image-21-turbo"] {
                let mut request = Request::new(id, Operation::Create, "a cabin", 1024, 1024, 16, 19);
                assert_eq!(engine.supports_batch(&request), supported, "{id}");
                request.sampler = Some("dpm++2m".into());
                assert_eq!(engine.supports_batch(&request), supported);
                request.sampler = Some("euler_a".into());
                assert!(!engine.supports_batch(&request));
                request.sampler = Some("euler".into());
                request.operation = Operation::Edit;
                assert!(!engine.supports_batch(&request));
            }
            let other = Request::new("krea2-turbo", Operation::Create, "a cabin", 1024, 1024, 8, 19);
            assert!(!engine.supports_batch(&other));
        }
    }

    #[test]
    fn a_build_computes_on_a_card_once_its_library_is_on_disk() {
        let root = tempfile::tempdir().unwrap();
        assert!(!any_on_a_card(&build(root.path())), "no engine library: the test engine computes on nothing that is a card");
        let Some(card_build) = crate::families::Store::shipped()
            .current()
            .builds
            .iter()
            .find(|build| build.backend != BackendId::Cpu)
        else {
            return;
        };
        let dir = root.path().join(card_build.dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["stable-diffusion.dll", "libstable-diffusion.dylib", "libstable-diffusion.so"] {
            std::fs::write(dir.join(name), b"").unwrap();
        }
        assert!(any_on_a_card(&build(root.path())), "a GPU engine build counts as computing on a card once present on disk");
    }

    #[test]
    fn an_engine_s_own_sets_are_of_families_it_knows() {
        for entry in build(Path::new("no-such-root")) {
            let manifest = entry.engine.describe();
            for set in &entry.own_sets {
                assert!(manifest.family(&set.family).is_some(), "{}: {} is not a family of {}", set.id, set.family, entry.id);
            }
        }
    }
}
