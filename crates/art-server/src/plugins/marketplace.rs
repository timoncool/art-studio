use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::manifest::{valid_id, validate_manifest, Platform, PluginManifest};
use super::registry::VerifiedPackage;
use super::PluginError;

pub(crate) const MAX_INDEX_BYTES: usize = 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TAGS: usize = 12;
const MAX_TAG_BYTES: usize = 32;
const MAX_SCREENSHOTS: usize = 8;
const MAX_SCREENSHOT_URL_BYTES: usize = 2048;
const SCREENSHOT_SOURCES: [&str; 2] = [
    "https://raw.githubusercontent.com/",
    "https://user-images.githubusercontent.com/",
];

#[derive(Debug, Serialize)]
pub(crate) struct MarketplaceIndex {
    schema_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) revision: Option<u64>,
    entries: Vec<MarketplaceEntry>,
    blocked_ids: BTreeSet<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexDocument {
    schema_version: u32,
    revision: Option<u64>,
    entries: Vec<MarketplaceEntry>,
    blocked_ids: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MarketplaceEntry {
    pub(crate) manifest: PluginManifest,
    pub(crate) description: String,
    pub(crate) stars: u64,
    pub(crate) updated_at: String,
    pub(crate) tier: MarketplaceTier,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) screenshots: Vec<String>,
    pub(crate) releases: Vec<MarketplaceRelease>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MarketplaceTier {
    Community,
    Verified,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MarketplaceRelease {
    pub(crate) platform: Platform,
    pub(crate) size: u64,
    pub(crate) sha256: String,
    pub(crate) asset_id: String,
}

/// A release found through an already validated index.
pub(crate) struct IndexedRelease<'a> {
    manifest: &'a PluginManifest,
    release: &'a MarketplaceRelease,
}

impl<'a> IndexedRelease<'a> {
    #[cfg(test)]
    pub(crate) fn metadata(&self) -> &'a MarketplaceRelease {
        self.release
    }

    pub(crate) fn verify(&self, archive: Vec<u8>) -> Result<VerifiedPackage, PluginError> {
        VerifiedPackage::verify(
            self.manifest.clone(),
            archive,
            self.release.size,
            &self.release.sha256,
        )
    }
}

impl MarketplaceIndex {
    #[cfg(test)]
    pub(crate) fn entries(&self) -> &[MarketplaceEntry] {
        &self.entries
    }

    pub(crate) fn blocked_ids(&self) -> &BTreeSet<String> {
        &self.blocked_ids
    }

    pub(crate) fn lookup(
        &self,
        id: &str,
        version: &str,
        platform: Platform,
    ) -> Option<IndexedRelease<'_>> {
        let index = self
            .entries
            .binary_search_by(|entry| entry.manifest.id.as_str().cmp(id))
            .ok()?;
        let entry = &self.entries[index];
        if entry.manifest.version != version {
            return None;
        }
        let release = entry
            .releases
            .iter()
            .find(|release| release.platform == platform)?;
        Some(IndexedRelease {
            manifest: &entry.manifest,
            release,
        })
    }
}

fn invalid(detail: impl Into<String>) -> PluginError {
    PluginError::InvalidIndex(detail.into())
}

fn valid_asset_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

pub(super) fn valid_sha256(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn validate_entry(entry: &MarketplaceEntry) -> Result<(), PluginError> {
    let manifest = &entry.manifest;
    validate_manifest(manifest)
        .map_err(|error| invalid(format!("entry {}: {error}", manifest.id)))?;
    let mut tags = BTreeSet::new();
    if entry.tags.len() > MAX_TAGS
        || entry
            .tags
            .iter()
            .any(|tag| tag.len() > MAX_TAG_BYTES || !valid_id(tag) || !tags.insert(tag.as_str()))
    {
        return Err(invalid(format!("entry {} has invalid tags", manifest.id)));
    }
    let mut screenshots = BTreeSet::new();
    if entry.screenshots.len() > MAX_SCREENSHOTS
        || entry.screenshots.iter().any(|url| {
            url.len() > MAX_SCREENSHOT_URL_BYTES
                || !SCREENSHOT_SOURCES.iter().any(|&source| {
                    url.strip_prefix(source)
                        .is_some_and(|path| !path.is_empty() && !path.starts_with(['?', '#']))
                })
                || url
                    .chars()
                    .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\')
                || !screenshots.insert(url.as_str())
        })
    {
        return Err(invalid(format!(
            "entry {} has invalid screenshots",
            manifest.id
        )));
    }
    let mut platforms = BTreeSet::new();
    let mut assets = BTreeSet::new();
    for release in &entry.releases {
        if !platforms.insert(release.platform) {
            return Err(invalid(format!(
                "entry {} has a duplicate release platform",
                manifest.id
            )));
        }
        if !valid_asset_id(&release.asset_id) || !assets.insert(release.asset_id.as_str()) {
            return Err(invalid(format!(
                "entry {} has an invalid or duplicate asset_id",
                manifest.id
            )));
        }
        if !valid_sha256(&release.sha256) || !(1..=MAX_ASSET_BYTES).contains(&release.size) {
            return Err(invalid(format!(
                "entry {} has an invalid release size or SHA-256",
                manifest.id
            )));
        }
    }
    if platforms != manifest.platforms.iter().copied().collect() {
        return Err(invalid(format!(
            "entry {} releases do not match manifest platforms",
            manifest.id
        )));
    }
    Ok(())
}

/// Decode and fully validate the supplied local index bytes before making the index available.
pub(crate) fn parse_index(bytes: &[u8]) -> Result<MarketplaceIndex, PluginError> {
    if bytes.len() > MAX_INDEX_BYTES {
        return Err(invalid("index exceeds 1 MiB"));
    }
    let IndexDocument {
        schema_version,
        revision,
        mut entries,
        blocked_ids,
    } = serde_json::from_slice(bytes).map_err(|error| invalid(error.to_string()))?;
    if schema_version != 1 {
        return Err(invalid("schema_version must be 1"));
    }
    let mut blocked = BTreeSet::new();
    for id in blocked_ids {
        if !valid_id(&id) || !blocked.insert(id) {
            return Err(invalid("invalid or duplicate blocked id"));
        }
    }
    for entry in &entries {
        validate_entry(entry)?;
    }
    entries.sort_unstable_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    if let Some(duplicate) = entries
        .windows(2)
        .find(|pair| pair[0].manifest.id == pair[1].manifest.id)
    {
        return Err(invalid(format!(
            "duplicate entry id {}",
            duplicate[0].manifest.id
        )));
    }
    Ok(MarketplaceIndex {
        schema_version,
        revision,
        entries,
        blocked_ids: blocked,
    })
}

#[cfg(test)]
#[path = "marketplace_tests.rs"]
mod tests;
