//! The catalogue of model families as data: one versioned document (`catalog/families.json`, shipped with the
//! build and refreshed from the network without a release) that names the families, their quantizations with
//! every file's address at a revision, size and SHA-256, the parts a model needs, its defaults, licence and
//! access, and the sets the program offers. The models (`models.rs`), the names the sites use for a base
//! (`catalog`) and the download manifest (`setup`) read it; what is on this computer, what is missing and which
//! quantization fits the card are computed from it here.

mod compat;
mod doc;
mod minimum;
mod sets;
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
pub(crate) use sets::{admit, blocking, files_of, format_of, in_use, pick, plan, presence, read_outdated, recommended, resident_bytes, union, Disk, Fit, Folder, PartFile, Pick, Presence};
pub(crate) use store::{bare_address, Loaded, Store, Taken, DEFAULT_URL};
pub(crate) use view::{overview, Cards};
pub(crate) use words::{purpose, title};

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

pub(crate) fn network(models_root: &Path) -> Network {
    let selection = crate::engines::selection::load_selection(models_root);
    let slot = |key: &str| selection.get(key).and_then(serde_json::Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    Network { url: slot("families_url").filter(|url| *url != "default").unwrap_or(DEFAULT_URL).to_string(), offline: slot("offline") == Some("on") }
}

/// Fetches the document from the address of the settings and takes it when it is acceptable and newer. Blocks
/// on the network: call it off the async runtime.
pub(crate) fn refresh(models_root: &Path) -> Result<Taken, Refused> {
    let network = network(models_root);
    store().refresh(&network.url, network.offline, &|url| {
        #[cfg(not(test))]
        let agent = crate::setup::dl_agent().map_err(|error| error.detail)?;
        #[cfg(test)]
        let agent = crate::setup::direct_agent();
        store::get(&agent, url)
    })
}

#[cfg(test)]
mod tests;
