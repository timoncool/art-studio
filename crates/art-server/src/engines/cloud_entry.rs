use std::{
    fs::File,
    io::{ErrorKind, Read},
    path::Path,
    sync::Arc,
};

use art_engine_api::{Engine, ModelSet};
use art_engine_cloud::{CloudCatalog, CloudEngine, CloudError, Provider, SpendLedger};
use vs_providers::http::{Http, USER_AGENT};

use super::registry::Entry;

const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;

fn read_catalog(root: &Path) -> Result<Option<CloudCatalog>, CloudError> {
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

pub(crate) fn cloud_estimates(root: &Path) -> Result<Option<Vec<art_engine_cloud::CreateEstimate>>, CloudError> {
    Ok(read_catalog(root)?.map(|catalog| catalog.create_estimates()))
}

pub(super) fn from_profile(root: &Path) -> Result<Option<Entry>, CloudError> {
    let Some(catalog) = read_catalog(root)? else { return Ok(None) };
    let data = root.join("data");
    let client = dub_llm::net::async_builder()
        .user_agent(USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| CloudError::Invalid)?;
    let ledger = Arc::new(SpendLedger::open(&data, 0)?);
    // Stage routing and credentials do not grant a paid handoff.
    let engine = Arc::new(CloudEngine::new(
        catalog,
        Http { client },
        ledger,
        |provider| match provider {
            Provider::Openrouter => {
                crate::platform::credentials::openrouter_api_key().map(|(key, _)| key)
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
    Ok(Some(Entry {
        id: manifest.id,
        engine,
        own_sets,
    }))
}
