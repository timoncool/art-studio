use std::{
    fs::File,
    io::{ErrorKind, Read},
    path::Path,
    sync::{Arc, Mutex, RwLock, atomic::{AtomicBool, Ordering}},
};

use art_engine_api::{Engine, ModelSet};
use art_engine_cloud::{CloudCatalog, CloudEngine, CloudError, Provider, SpendLedger};
use vs_providers::http::{Http, USER_AGENT};

use super::registry::Entry;
use crate::app::cloud_generation::Session;

impl super::Engines {
    pub(crate) fn cloud_session(&self) -> Option<Arc<Session>> {
        self.cloud.current.read().ok()?.as_ref().map(|registered| registered.session.clone())
    }
}

const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;

pub(crate) fn read_catalog(root: &Path) -> Result<Option<CloudCatalog>, CloudError> {
    let data = root.join("data");
    let snapshot = match File::open(data.join("cloud-catalog.json")) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(CloudError::Invalid),
    };
    let mut bytes = Vec::new();
    snapshot
        .take(MAX_SNAPSHOT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| CloudError::Invalid)?;
    if bytes.len() > MAX_SNAPSHOT_BYTES {
        return Err(CloudError::Invalid);
    }
    CloudCatalog::from_snapshot(&bytes).map(Some)
}

// Use a filtered copy only: the merge path needs the original document, including other providers.
fn visible_catalog(root: &Path) -> Result<Option<CloudCatalog>, CloudError> {
    let Some(mut catalog) = read_catalog(root)? else { return Ok(None) };
    if catalog.families().any(|family| family.id.starts_with("cloud:openrouter:"))
        && crate::platform::credentials::openrouter_source().is_none()
    {
        catalog.replace_openrouter(CloudCatalog::default());
    }
    Ok(Some(catalog))
}

pub(crate) fn cloud_estimates(root: &Path) -> Result<Option<Vec<art_engine_cloud::CreateEstimate>>, CloudError> {
    Ok(visible_catalog(root)?.map(|catalog| catalog.create_estimates()))
}

/// An immutable engine/manifest pair. Old readers may finish inspecting it but
/// cannot authorize a new paid request after a replacement or key revocation.
struct Registered {
    session: Arc<Session>,
    entry: Entry,
    live: Arc<AtomicBool>,
}

#[derive(Default)]
pub(super) struct Slot {
    writers: Mutex<()>,
    current: RwLock<Option<Registered>>,
}

impl Slot {
    pub(super) fn open(root: &Path) -> Self {
        let slot = Self::default();
        if let Err(error) = slot.publish(root, visible_catalog) {
            tracing::warn!(code = error.code(), "[ERROR] the Cloud snapshot could not be registered");
        }
        slot
    }

    pub(super) fn snapshot(&self) -> Option<Entry> {
        let current = self.current.read().unwrap_or_else(|err| err.into_inner());
        current.as_ref().map(|registered| registered.entry.clone())
    }

    // /models asks once per card: don't copy every cloud set for each row.
    pub(super) fn engine(&self, id: &str) -> Option<Arc<dyn Engine>> {
        let current = self.current.read().unwrap_or_else(|err| err.into_inner());
        let entry = &current.as_ref()?.entry;
        (entry.id == id).then(|| Arc::clone(&entry.engine))
    }

    pub(super) fn refresh(&self, root: &Path) -> Result<usize, CloudError> {
        // The publisher has validated the key under its publication lock or
        // removed the revoked provider from the snapshot before refreshing.
        self.publish(root, read_catalog)
    }

    fn publish(
        &self, root: &Path,
        read: fn(&Path) -> Result<Option<CloudCatalog>, CloudError>,
    ) -> Result<usize, CloudError> {
        // Serialize writers only: no registry or local-engine lock over file IO.
        let _writer = self.writers.lock().unwrap_or_else(|err| err.into_inner());
        let next = match read(root)? {
            Some(catalog) if catalog.families().next().is_some() => Some(from_catalog(root, catalog)?),
            _ => None,
        };
        let count = next.as_ref().map_or(0, |registered| registered.entry.own_sets.len());
        self.replace(next);
        Ok(count)
    }

    pub(super) fn clear(&self) {
        let _writer = self.writers.lock().unwrap_or_else(|err| err.into_inner());
        self.replace(None);
    }

    fn replace(&self, next: Option<Registered>) {
        let mut current = self.current.write().unwrap_or_else(|err| err.into_inner());
        if let Some(old) = current.as_ref() {
            old.live.store(false, Ordering::Release);
        }
        let retired = std::mem::replace(&mut *current, next);
        drop(current);
        drop(retired);
    }
}

fn from_catalog(root: &Path, catalog: CloudCatalog) -> Result<Registered, CloudError> {
    let data = root.join("data");
    let client = dub_llm::net::async_builder()
        .user_agent(USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| CloudError::Invalid)?;
    let ledger = Arc::new(SpendLedger::open(&data, 0)?);
    let live = Arc::new(AtomicBool::new(true));
    let session = Arc::new(Session::new(root, catalog.clone(), client.clone(), live.clone()));
    let key_live = Arc::clone(&live);
    // Stage routing and credentials do not grant a paid handoff.
    let engine = Arc::new(CloudEngine::new(
        catalog,
        Http { client },
        ledger,
        move |provider| match provider {
            Provider::Openrouter => {
                if !key_live.load(Ordering::Acquire) {
                    return None;
                }
                crate::platform::credentials::openrouter_api_key()
                    .filter(|_| key_live.load(Ordering::Acquire))
                    .map(|(key, _)| key)
            }
            _ => None,
        },
    ));
    let manifest = engine.describe();
    let own_sets = manifest
        .families
        .into_iter()
        .map(|family| ModelSet {
            id: family.id.clone(),
            family: family.id,
            parts: Vec::new(),
        })
        .collect();
    let entry = Entry { id: manifest.id, engine, own_sets };
    Ok(Registered { entry, live, session })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engines::Engines, models};
    use serde_json::json;

    const FIRST: &str = "cloud:openrouter:fixture/paint";
    const SECOND: &str = "cloud:openrouter:fixture/ink";

    fn catalog(id: &str, edit: bool) -> Vec<u8> {
        let mut model = json!({
            "name":"Fixture", "description":"", "operations":["create"], "openrouter_uniform_price":true,
            "form":{"provider":"openrouter","id":id,"delivery":"sync","fields":[
                {"key":"prompt","label":"Prompt","type":"text","required":true,"role":"prompt"},
                {"key":"size","label":"Size","type":"select","options":[{"label":"64x64","value":"64x64"}],"role":"aspect"},
                {"key":"seed","label":"Seed","type":"integer","min":0,"max":100,"role":"seed"}
            ],"price":{"rates":[{"unit":"output","amount":0.01}]}},
            "exact_tariff":{"provider":"openrouter","model":id,"usd_per_output":"0.000123"}
        });
        if edit {
            model["operations"] = json!(["edit"]);
            model["form"]["fields"].as_array_mut().unwrap().push(json!({
                "key":"input_references","label":"References","type":"media","media":"image",
                "min":0,"max":1,"list":true,"role":"reference"
            }));
            model["exact_tariff"]["usd_per_input_image"] = json!("0.000001");
        }
        serde_json::to_vec(&json!({"version":2, "models":[model]})).unwrap()
    }

    #[test]
    fn cloud_refresh_replaces_cards_routes_and_caps_without_rebuilding_local_engines() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("data/cloud-catalog.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let engines = Engines::new(root.path());
        let local = engines.entry(art_engine_sdcpp::ENGINE_ID).unwrap();
        assert!(engines.entry("cloud").is_none());
        std::fs::write(&path, catalog("fixture/paint", false)).unwrap();
        assert_eq!(engines.refresh_cloud().unwrap(), 1);
        let first = engines.entry("cloud").unwrap();
        assert!(first.engine.describe().family(FIRST).unwrap().caps.create);
        assert!(models::resolve(&engines, FIRST).unwrap().family.caps.create);
        std::fs::write(&path, b"invalid").unwrap();
        assert!(engines.refresh_cloud().is_err());
        assert!(Arc::ptr_eq(&first.engine, &engines.entry("cloud").unwrap().engine));

        std::fs::write(&path, catalog("fixture/paint", true)).unwrap();
        assert_eq!(engines.refresh_cloud().unwrap(), 1);
        let caps = models::resolve(&engines, FIRST).unwrap().family.caps;
        assert!(caps.edit_by_words && !caps.create);
        assert!(first.engine.describe().family(FIRST).unwrap().caps.create);

        std::fs::write(&path, catalog("fixture/ink", false)).unwrap();
        assert_eq!(engines.refresh_cloud().unwrap(), 1);
        assert!(models::resolve(&engines, FIRST).is_none());
        let cards = models::cards(&engines).into_iter().filter(|card| card.engine == "cloud").collect::<Vec<_>>();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].id, SECOND);

        engines.clear_cloud();
        assert!(engines.entry("cloud").is_none());
        assert!(models::resolve(&engines, SECOND).is_none());
        assert!(Arc::ptr_eq(&local.engine, &engines.entry(art_engine_sdcpp::ENGINE_ID).unwrap().engine));
    }

    #[test]
    fn cancelling_before_cloud_handoff_keeps_the_loaded_local_model() {
        use art_engine_api::{CancelFlag, CancelKind, Operation, Pixels, Progress, Request, Sink};
        use crate::engines::{Model, host::tests::Quiet};

        struct StopOnLoad(CancelFlag);
        impl Sink for StopOnLoad {
            fn progress(&mut self, _: Progress) { self.0.request(CancelKind::Abandon); }
            fn preview(&mut self, _: &Pixels) {}
        }

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("data/cloud-catalog.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let engines = Engines::new(root.path());
        let local = engines.entry(art_engine_mock::ENGINE_ID).unwrap();
        let model = Model::new(local.id.clone(), local.own_sets[0].clone());
        let request = Request::new(&model.set.family, Operation::Create, "fixture", 64, 64, 2, 7);
        engines.run(&model, &request, &CancelFlag::new(), &mut Quiet).unwrap();

        std::fs::write(&path, catalog("fixture/paint", false)).unwrap();
        assert_eq!(engines.refresh_cloud().unwrap(), 1);
        let remote = models::resolve(&engines, FIRST).unwrap();
        let request = Request::new(FIRST, Operation::Create, "fixture", 64, 64, 1, 1);
        let cancel = CancelFlag::new();
        let result = engines.run(&remote.model, &request, &cancel, &mut StopOnLoad(cancel.clone()));
        assert!(matches!(result, Err(art_engine_api::EngineError::Cancelled)));
        engines.clear_cloud();
        assert_eq!(engines.status().loaded.unwrap().set, model.set.id);
        assert!(local.engine.loaded().is_some());
    }

    #[test]
    fn quote_from_snapshot_does_not_open_the_spend_ledger() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("data/cloud-catalog.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let request = art_engine_api::Request::new(FIRST, art_engine_api::Operation::Create, "fixture", 64, 64, 1, 1);
        assert!(read_catalog(root.path()).unwrap().is_none());
        std::fs::write(&path, catalog("fixture/paint", false)).unwrap();
        let snapshot = read_catalog(root.path()).unwrap().unwrap();
        assert_eq!(snapshot.prepare_quote(&request).unwrap().amount_microusd, 123);
        assert!(!root.path().join("data/cloud-spend.json").exists());
    }

    #[test]
    fn missing_snapshot_revokes_previous_registration() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("data/cloud-catalog.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, catalog("fixture/paint", false)).unwrap();
        let slot = Slot::default();
        assert_eq!(slot.refresh(root.path()).unwrap(), 1);
        let retired = Arc::clone(&slot.current.read().unwrap().as_ref().unwrap().live);
        assert!(retired.load(Ordering::Acquire));
        std::fs::remove_file(path).unwrap();
        assert_eq!(slot.refresh(root.path()).unwrap(), 0);
        assert!(!retired.load(Ordering::Acquire));
        assert!(slot.snapshot().is_none());
    }
}
