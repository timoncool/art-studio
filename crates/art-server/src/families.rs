//! The catalogue of model families and engine builds as data: one versioned document
//! (`docs/components/1/components.json`, signed with the program's updater key, shipped with the build and refreshed
//! from the network without a release) that names the families, their quantizations with every file's address at a
//! revision, size and SHA-256, the parts a model needs, its defaults, licence and access, the sets the program
//! offers, and each engine's releases with their builds by platform and kind of computing. The models (`models.rs`), the names the sites use for a base
//! (`catalog`) and the download manifest (`setup`) read it; what is on this computer, what is missing and which
//! quantization fits the card are computed from it here.

mod compat;
mod doc;
mod minimum;
mod sets;
mod signature;
mod store;
mod view;
mod words;

use std::path::Path;
use std::sync::{Arc, RwLock};

pub(crate) use compat::{of_family as family_compat, of_file as file_compat, of_kind as kind_compat, Runs, State};
#[cfg(test)]
pub(crate) use doc::Earlier;
pub(crate) use doc::{Doc, Family, PartRole, Refused};
pub(crate) use minimum::{complete_model, minimum, Minimum};
pub(crate) use sets::{admit, blocking, files_of, in_use, optional_files, pick, plan, presence, recommended, resident_bytes, union, Disk, Fit, Folder, PartFile, Pick, Presence};
pub(crate) use signature::check as check_signature;
pub(crate) use store::{bare_address, Loaded, Store, Taken, DEFAULT_URL, DEFAULT_URLS};
pub(crate) use view::{overview, Cards};
pub(crate) use words::{purpose, title};

pub(crate) const KREA_STYLE: &str = "image-lora-krea2-style-reference";
pub(crate) const KREA_PROJECTOR: &str = "image-projector-qwen3-vl-4b";

static IN_USE: RwLock<Option<Arc<Store>>> = RwLock::new(None);

/// The store of the process: the one opened on the data folder, else the shipped document.
pub(crate) fn store() -> Arc<Store> {
    if let Some(store) = IN_USE.read().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
        return store.clone();
    }
    IN_USE.write().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert_with(|| Arc::new(Store::shipped())).clone()
}

/// Makes the catalogue kept in the data folder `root` the one of the process.
pub(crate) fn open(root: &Path) {
    *IN_USE.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Arc::new(Store::open(root)));
}

pub(crate) fn current() -> &'static Loaded {
    store().current()
}

pub(crate) fn doc() -> &'static Doc {
    current().doc
}

/// Where the document is refreshed from and whether the network may be asked at all: the slots `families_url`
/// and `offline` of the settings (`models/active.json`).
pub(crate) struct Network {
    pub(crate) url: String,
    pub(crate) offline: bool,
}

impl Network {
    /// The addresses a refresh asks: every published one for the default, else the one of the settings.
    pub(crate) fn urls(&self) -> Vec<String> {
        if self.url == DEFAULT_URL {
            DEFAULT_URLS.iter().map(|url| url.to_string()).collect()
        } else {
            vec![self.url.clone()]
        }
    }
}

/// This computer's platform as the document names builds: `windows-x86_64`, `linux-x86_64`, `macos-aarch64`.
pub(crate) fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}


/// The shape of a family's recipe this program reads, and what a recipe may need from it.
const RECIPE_SCHEMA: u32 = 1;
const RECIPE_NEEDS: &[&str] = &[];

/// Whether this program can run a family by the recipe the catalogue gives it.
pub(crate) fn recipe_supported(recipe: &doc::EngineRecipe) -> bool {
    recipe.schema == RECIPE_SCHEMA && recipe.needs.iter().all(|need| RECIPE_NEEDS.contains(&need.as_str()))
}

pub(crate) fn network(models_root: &Path) -> Network {
    let selection = crate::engines::selection::load_selection(models_root);
    let slot = |key: &str| selection.get(key).and_then(serde_json::Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    Network { url: slot("families_url").filter(|url| *url != "default").unwrap_or(DEFAULT_URL).to_string(), offline: slot("offline") == Some("on") }
}

/// Fetches the document from the address of the settings and takes it when it is acceptable and newer. Blocks
/// on the network: call it off the async runtime.
pub(crate) fn refresh(models_root: &Path) -> Result<Taken, Refused> {
    let network = network(models_root);
    store().refresh(&network.urls(), network.offline, &|url| {
        #[cfg(not(test))]
        let agent = crate::setup::dl_agent().map_err(|error| error.detail)?;
        #[cfg(test)]
        let agent = crate::setup::direct_agent();
        store::get(&agent, url)
    })
}


/// The signature of `text` with the tests' key, which the catalogue checks accept in tests.
#[cfg(test)]
pub(crate) fn test_signature(text: &[u8]) -> String {
    signature::testing::sign(text)
}

#[cfg(test)]
mod tests;
