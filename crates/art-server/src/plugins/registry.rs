use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Display;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::manifest::{valid_id, validate_manifest, PermissionScopes, Platform, PluginManifest};
use super::marketplace::{parse_index, valid_sha256, MarketplaceIndex};
use super::{ContributionError, PluginError};

const MAX_PACKAGE_BYTES: usize = 16 * 1024 * 1024;
const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        manifest TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        archive BLOB NOT NULL,
        approved_permissions TEXT,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
    );
    CREATE TABLE IF NOT EXISTS previous_plugin_packages (
        id TEXT PRIMARY KEY,
        snapshot_id TEXT NOT NULL,
        manifest TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        archive BLOB NOT NULL,
        approved_permissions TEXT
    );
    CREATE TABLE IF NOT EXISTS blocked_plugins (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS marketplace_cache (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        document BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS signed_plugin_packages (
        id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        manifest TEXT NOT NULL,
        platform TEXT NOT NULL,
        publisher TEXT NOT NULL,
        PRIMARY KEY (id, sha256, manifest, platform, publisher)
    );
    CREATE TABLE IF NOT EXISTS marketplace_revision (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        revision INTEGER NOT NULL,
        sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plugin_runtime_pins (
        id TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL
    );
";
const METADATA_QUERY: &str = "
    SELECT p.manifest, p.sha256, length(p.archive), p.approved_permissions, p.enabled,
        EXISTS(SELECT 1 FROM blocked_plugins b WHERE b.id = p.id),
        previous.snapshot_id, previous.sha256, json_extract(previous.manifest, '$.version')
    FROM plugins p LEFT JOIN previous_plugin_packages previous ON previous.id = p.id
";

/// An opaque archive whose length and digest were matched to its expected values.
pub(crate) struct VerifiedPackage {
    manifest: PluginManifest,
    sha256: String,
    archive: Vec<u8>,
}

impl VerifiedPackage {
    pub(crate) fn verify(
        manifest: PluginManifest,
        archive: Vec<u8>,
        expected_size: u64,
        expected_sha256: &str,
    ) -> Result<Self, PluginError> {
        validate_manifest(&manifest)?;
        if archive.is_empty()
            || archive.len() > MAX_PACKAGE_BYTES
            || archive.len() as u64 != expected_size
        {
            return Err(PluginError::Integrity);
        }
        let sha256 = digest(&archive);
        if sha256 != expected_sha256 {
            return Err(PluginError::Integrity);
        }
        Ok(Self {
            manifest,
            sha256,
            archive,
        })
    }
}

#[derive(Debug, Serialize)]
struct PreviousPackage {
    snapshot_id: String,
    sha256: String,
    version: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct InstalledPlugin {
    pub(crate) manifest: PluginManifest,
    pub(crate) sha256: String,
    pub(crate) size: u64,
    pub(crate) approved_permissions: Option<PermissionScopes>,
    pub(crate) enabled: bool,
    pub(crate) blocked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_package: Option<PreviousPackage>,
}

pub(crate) struct PluginService {
    database: PathBuf,
    pub(super) approvals: Mutex<Vec<(String, watch::Sender<()>)>>,
    pub(super) cleanup: Mutex<BTreeMap<uuid::Uuid, (String, super::process::CleanupStatus)>>,
    marketplace_key: Option<(String, minisign_verify::PublicKey)>,
    #[cfg(all(test, target_os = "linux"))]
    pub(super) process_hooks: Mutex<Option<std::sync::Arc<super::process::ProcessHooks>>>,
}

fn storage(error: impl Display) -> PluginError {
    PluginError::Storage(error.to_string())
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn check_id(id: &str) -> Result<(), PluginError> {
    if valid_id(id) {
        Ok(())
    } else {
        Err(PluginError::InvalidManifest("id"))
    }
}

fn decode<T: serde::de::DeserializeOwned>(index: usize, value: &str) -> rusqlite::Result<T> {
    serde_json::from_str(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn metadata(row: &Row<'_>) -> rusqlite::Result<InstalledPlugin> {
    let manifest: String = row.get(0)?;
    let grants: Option<String> = row.get(3)?;
    let previous_package = match row.get::<_, Option<String>>(6)? {
        Some(snapshot_id) => Some(PreviousPackage {
            snapshot_id,
            sha256: row.get(7)?,
            version: row.get(8)?,
        }),
        None => None,
    };
    Ok(InstalledPlugin {
        manifest: decode(0, &manifest)?,
        sha256: row.get(1)?,
        size: row.get(2)?,
        approved_permissions: grants
            .as_deref()
            .map(|grants| decode(3, grants))
            .transpose()?,
        enabled: row.get(4)?,
        blocked: row.get(5)?,
        previous_package,
    })
}

fn get(connection: &Connection, id: &str) -> Result<Option<InstalledPlugin>, PluginError> {
    connection
        .query_row(&format!("{METADATA_QUERY} WHERE p.id = ?1"), [id], metadata)
        .optional()
        .map_err(storage)
}

fn require_disabled_package(
    transaction: &Transaction<'_>,
    id: &str,
    expected_sha256: &str,
) -> Result<InstalledPlugin, PluginError> {
    let installed = get(transaction, id)?.ok_or(PluginError::NotFound)?;
    if installed.blocked {
        return Err(PluginError::Blocked);
    }
    if installed.sha256 != expected_sha256 {
        return Err(PluginError::Changed);
    }
    if installed.enabled {
        return Err(PluginError::Conflict);
    }
    Ok(installed)
}

fn install_package(
    transaction: &Transaction<'_>,
    package: VerifiedPackage,
) -> Result<InstalledPlugin, PluginError> {
    let id = &package.manifest.id;
    if let Some(existing) = get(transaction, id)? {
        if existing.manifest.version == package.manifest.version
            && existing.sha256 == package.sha256
        {
            return Ok(existing);
        }
        return Err(PluginError::Conflict);
    }
    let manifest = serde_json::to_string(&package.manifest).map_err(storage)?;
    transaction
        .execute(
            "INSERT INTO plugins (id, manifest, sha256, archive) VALUES (?1, ?2, ?3, ?4)",
            params![id, manifest, package.sha256, package.archive],
        )
        .map_err(storage)?;
    get(transaction, id)?.ok_or(PluginError::NotFound)
}

fn record_signed_package(
    transaction: &Transaction<'_>,
    id: &str,
    sha256: &str,
    manifest: &str,
    platform: Platform,
    publisher: &str,
) -> Result<(), PluginError> {
    let platform = serde_json::to_string(&platform).map_err(storage)?;
    transaction.execute(
        "INSERT INTO signed_plugin_packages (id, sha256, manifest, platform, publisher)
         VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
        params![id, sha256, manifest, platform, publisher],
    ).map_err(storage)?;
    Ok(())
}

fn replace_blocklist(
    transaction: &Transaction<'_>,
    blocked_ids: &BTreeSet<String>,
) -> Result<(), PluginError> {
    transaction
        .execute("DELETE FROM blocked_plugins", [])
        .map_err(storage)?;
    {
        let mut insert = transaction
            .prepare("INSERT INTO blocked_plugins (id) VALUES (?1)")
            .map_err(storage)?;
        for id in blocked_ids {
            insert.execute([id]).map_err(storage)?;
        }
    }
    transaction.execute(
        "UPDATE plugins SET enabled = 0 WHERE enabled = 1 AND id IN (SELECT id FROM blocked_plugins)", [],
    ).map_err(storage)?;
    transaction.execute(
        "DELETE FROM plugin_runtime_pins WHERE id IN (SELECT id FROM blocked_plugins)", [],
    ).map_err(storage)?;
    Ok(())
}

impl PluginService {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            database: root.join("data").join("plugins.sqlite3"),
            approvals: Mutex::default(),
            cleanup: Mutex::default(),
            marketplace_key: None,
            #[cfg(all(test, target_os = "linux"))]
            process_hooks: Mutex::default(),
        }
    }

    pub(super) fn set_marketplace_key(&mut self, encoded: &str, key: minisign_verify::PublicKey) {
        self.marketplace_key = Some((digest(encoded.as_bytes()), key));
    }

    fn marketplace_publisher(&self) -> &str {
        self.marketplace_key.as_ref().map_or("updater", |(publisher, _)| publisher.as_str())
    }

    fn verify_index(&self, bytes: &[u8], signature: &str) -> Result<MarketplaceIndex, PluginError> {
        if let Some((_, key)) = &self.marketplace_key {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let invalid = |error: &dyn Display| PluginError::InvalidIndex(error.to_string());
            let decoded = STANDARD.decode(signature.trim()).map_err(|error| invalid(&error))?;
            let decoded = std::str::from_utf8(&decoded).map_err(|error| invalid(&error))?;
            let signature = minisign_verify::Signature::decode(decoded)
                .map_err(|error| invalid(&error))?;
            key.verify(bytes, &signature, false).map_err(|error| invalid(&error))?;
            return parse_index(bytes);
        }
        crate::families::check_signature(bytes, signature.as_bytes())
            .map_err(|error| PluginError::InvalidIndex(error.detail))?;
        parse_index(bytes)
    }

    fn read_cache(&self, connection: &Connection) -> Result<MarketplaceIndex, PluginError> {
        let (bytes, revision, sha256): (Vec<u8>, Option<i64>, Option<String>) = connection
            .query_row(
                "SELECT cache.document, accepted.revision, accepted.sha256
                 FROM marketplace_cache cache
                 LEFT JOIN marketplace_revision accepted ON accepted.singleton = cache.singleton
                 WHERE cache.singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(storage)?
            .ok_or(PluginError::MarketplaceUnavailable)?;
        let (document, signature): (String, String) = serde_json::from_slice(&bytes)
            .map_err(|_| PluginError::InvalidIndex("cached snapshot is not signed; refresh it".into()))?;
        let index = self.verify_index(document.as_bytes(), &signature)?;
        if revision.and_then(|value| u64::try_from(value).ok()) != index.revision
            || sha256.as_deref() != Some(digest(document.as_bytes()).as_str())
        {
            return Err(PluginError::InvalidIndex("cached snapshot does not match the accepted revision".into()));
        }
        Ok(index)
    }

    fn open(&self) -> Result<Connection, PluginError> {
        let directory = self
            .database
            .parent()
            .expect("the registry lives under data");
        std::fs::create_dir_all(directory).map_err(storage)?;
        let connection = Connection::open(&self.database).map_err(storage)?;
        connection
            .busy_timeout(Duration::from_millis(250))
            .map_err(storage)?;
        connection.execute_batch(SCHEMA).map_err(storage)?;
        Ok(connection)
    }

    fn mutate<T>(
        &self,
        change: impl FnOnce(&Transaction<'_>) -> Result<T, PluginError>,
    ) -> Result<T, PluginError> {
        let mut connection = self.open()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let result = change(&transaction)?;
        transaction.commit().map_err(storage)?;
        Ok(result)
    }

    pub(crate) fn list(&self) -> Result<Vec<InstalledPlugin>, PluginError> {
        let connection = self.open()?;
        let mut statement = connection
            .prepare(&format!("{METADATA_QUERY} ORDER BY p.id"))
            .map_err(storage)?;
        let rows = statement.query_map([], metadata).map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }

    pub(crate) fn get(&self, id: &str) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        get(&self.open()?, id)?.ok_or(PluginError::NotFound)
    }

    /// Check at point of use; any subsequent execution must stay pinned to this digest.
    fn validate_contribution(
        installed: &InstalledPlugin,
        expected_sha256: &str,
        contribution: &str,
    ) -> Result<(), ContributionError> {
        if installed.blocked {
            return Err(ContributionError::Plugin(PluginError::Blocked));
        }
        if !installed.enabled {
            return Err(ContributionError::Disabled);
        }
        if installed.sha256 != expected_sha256 {
            return Err(ContributionError::Plugin(PluginError::Changed));
        }
        if installed.approved_permissions.as_ref() != Some(&installed.manifest.permissions) {
            return Err(ContributionError::Plugin(PluginError::Scope));
        }
        if !installed
            .manifest
            .contributions
            .iter()
            .any(|name| name.as_str() == contribution)
        {
            return Err(ContributionError::UndeclaredContribution);
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn check_contribution(
        &self,
        id: &str,
        expected_sha256: &str,
        contribution: &str,
    ) -> Result<(), ContributionError> {
        let installed = self.get(id).map_err(ContributionError::Plugin)?;
        Self::validate_contribution(&installed, expected_sha256, contribution)
    }

    pub(super) fn approved_package(
        &self,
        id: &str,
        expected_sha256: &str,
        contribution: &str,
        platform: Platform,
    ) -> Result<(PluginManifest, Vec<u8>), ContributionError> {
        check_id(id).map_err(ContributionError::Plugin)?;
        let mut connection = self.open().map_err(ContributionError::Plugin)?;
        let transaction = connection.transaction().map_err(storage).map_err(ContributionError::Plugin)?;
        let installed = get(&transaction, id)
            .and_then(|installed| installed.ok_or(PluginError::NotFound))
            .map_err(ContributionError::Plugin)?;
        Self::validate_contribution(&installed, expected_sha256, contribution)?;
        let pinned: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM plugin_runtime_pins WHERE id = ?1 AND sha256 = ?2)",
            params![id, expected_sha256],
            |row| row.get(0),
        ).map_err(|error| ContributionError::Plugin(storage(error)))?;
        if !pinned {
            return Err(ContributionError::ApprovalPinRequired);
        }
        let platform = serde_json::to_string(&platform)
            .map_err(|error| ContributionError::Plugin(storage(error)))?;
        let archive: Vec<u8> = transaction.query_row(
            "SELECT p.archive FROM plugins p JOIN signed_plugin_packages signed
             ON signed.id = p.id AND signed.sha256 = p.sha256 AND signed.manifest = p.manifest
             WHERE p.id = ?1 AND signed.platform = ?2 AND signed.publisher = ?3",
            params![id, platform, self.marketplace_publisher()],
            |row| row.get(0),
        ).optional().map_err(|error| ContributionError::Plugin(storage(error)))?
            .ok_or(ContributionError::Plugin(PluginError::IndexedReleaseNotFound))?;
        let package = VerifiedPackage::verify(installed.manifest, archive, installed.size, expected_sha256)
            .map_err(ContributionError::Plugin)?;
        Ok((package.manifest, package.archive))
    }

    #[cfg(test)]
    pub(crate) fn install(&self, package: VerifiedPackage) -> Result<InstalledPlugin, PluginError> {
        self.mutate(|transaction| install_package(transaction, package))
    }

    #[cfg(test)]
    pub(crate) fn refresh_index(&self, bytes: &[u8]) -> Result<MarketplaceIndex, PluginError> {
        parse_index(bytes)?;
        let revision: i64 = self.open()?.query_row(
            "SELECT COALESCE(MAX(revision), 0) + 1 FROM marketplace_revision",
            [],
            |row| row.get(0),
        ).map_err(storage)?;
        let mut document: serde_json::Value = serde_json::from_slice(bytes).map_err(storage)?;
        document["revision"] = serde_json::json!(revision);
        let document = document.to_string();
        let bytes = document.as_bytes();
        self.refresh_signed_index(bytes, &crate::families::test_signature(bytes))
    }

    pub(crate) fn refresh_signed_index(
        &self,
        bytes: &[u8],
        signature: &str,
    ) -> Result<MarketplaceIndex, PluginError> {
        let index = self.verify_index(bytes, signature)?;
        let revision = index.revision.and_then(|revision| i64::try_from(revision).ok())
            .filter(|revision| *revision > 0)
            .ok_or_else(|| PluginError::InvalidIndex("a positive signed revision is required".into()))?;
        let sha256 = digest(bytes);
        let document = std::str::from_utf8(bytes).map_err(storage)?;
        let snapshot = serde_json::to_vec(&(document, signature)).map_err(storage)?;
        let mut approvals = self.approvals.lock().expect("plugin approval lock");
        self.mutate(|transaction| {
            let current: Option<(i64, String)> = transaction.query_row(
                "SELECT revision, sha256 FROM marketplace_revision WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(storage)?;
            if let Some((accepted, accepted_digest)) = current {
                if revision < accepted || (revision == accepted && sha256 != accepted_digest) {
                    return Err(PluginError::StaleIndex);
                }
            }
            transaction.execute(
                "INSERT INTO marketplace_revision (singleton, revision, sha256) VALUES (1, ?1, ?2)
                 ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision, sha256 = excluded.sha256",
                params![revision, sha256],
            ).map_err(storage)?;
            transaction
                .execute(
                    "INSERT INTO marketplace_cache (singleton, document) VALUES (1, ?1)
                 ON CONFLICT(singleton) DO UPDATE SET document = excluded.document",
                    [snapshot],
                )
                .map_err(storage)?;
            replace_blocklist(transaction, index.blocked_ids())
        })?;
        approvals.retain(|(id, _)| !index.blocked_ids().contains(id));
        Ok(index)
    }

    pub(crate) fn cached_index(&self) -> Result<MarketplaceIndex, PluginError> {
        self.read_cache(&self.open()?)
    }

    pub(crate) fn install_indexed(
        &self,
        id: &str,
        version: &str,
        platform: Platform,
        bytes: Vec<u8>,
    ) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        self.mutate(|transaction| {
            // The same write lock serializes index refresh, enable, and indexed install.
            let blocked: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM blocked_plugins WHERE id = ?1)",
                    [id],
                    |row| row.get(0),
                )
                .map_err(storage)?;
            if blocked {
                return Err(PluginError::Blocked);
            }
            let index = self.read_cache(transaction)?;
            let release = index
                .lookup(id, version, platform)
                .ok_or(PluginError::IndexedReleaseNotFound)?;
            let package = release.verify(bytes)?;
            let manifest = serde_json::to_string(&package.manifest).map_err(storage)?;
            record_signed_package(transaction, id, &package.sha256, &manifest, platform, self.marketplace_publisher())?;
            install_package(transaction, package)
        })
    }

    pub(crate) fn replace_indexed(
        &self,
        id: &str,
        version: &str,
        platform: Platform,
        bytes: Vec<u8>,
        expected_sha256: &str,
    ) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        if !valid_sha256(expected_sha256) {
            return Err(PluginError::InvalidManifest("expected_sha256"));
        }
        self.mutate(|transaction| {
            let installed = require_disabled_package(transaction, id, expected_sha256)?;
            let index = self.read_cache(transaction)?;
            let release = index
                .lookup(id, version, platform)
                .ok_or(PluginError::IndexedReleaseNotFound)?;
            let package = release.verify(bytes)?;
            // A replacement must invalidate the source pin for competing writers.
            if package.sha256 == installed.sha256 {
                return Err(PluginError::Conflict);
            }
            let manifest = serde_json::to_string(&package.manifest).map_err(storage)?;
            record_signed_package(transaction, id, &package.sha256, &manifest, platform, self.marketplace_publisher())?;
            let snapshot_id = uuid::Uuid::new_v4().simple().to_string();
            let saved = transaction
                .execute(
                    "INSERT INTO previous_plugin_packages
                        (id, snapshot_id, manifest, sha256, archive, approved_permissions)
                     SELECT id, ?2, manifest, sha256, archive, approved_permissions FROM plugins
                     WHERE id = ?1
                     ON CONFLICT(id) DO UPDATE SET snapshot_id = excluded.snapshot_id,
                        manifest = excluded.manifest, sha256 = excluded.sha256,
                        archive = excluded.archive, approved_permissions = excluded.approved_permissions",
                    params![id, snapshot_id],
                )
                .map_err(storage)?;
            if saved != 1 {
                return Err(storage("plugin rollback snapshot was not saved"));
            }
            let replaced = transaction
                .execute(
                    "UPDATE plugins SET manifest = ?2, sha256 = ?3, archive = ?4,
                        approved_permissions = NULL, enabled = 0 WHERE id = ?1",
                    params![id, manifest, package.sha256, package.archive],
                )
                .map_err(storage)?;
            if replaced != 1 {
                return Err(storage("plugin package was not replaced"));
            }
            get(transaction, id)?.ok_or(PluginError::NotFound)
        })
    }

    pub(crate) fn rollback(
        &self,
        id: &str,
        expected_sha256: &str,
        expected_snapshot_id: &str,
    ) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        if !valid_sha256(expected_sha256) {
            return Err(PluginError::InvalidManifest("expected_sha256"));
        }
        self.mutate(|transaction| {
            let installed = require_disabled_package(transaction, id, expected_sha256)?;
            let previous = installed.previous_package.ok_or(PluginError::NotFound)?;
            if previous.snapshot_id != expected_snapshot_id {
                return Err(PluginError::Changed);
            }
            let restored = transaction
                .execute(
                    "UPDATE plugins SET (manifest, sha256, archive, approved_permissions) =
                        (SELECT manifest, sha256, archive, approved_permissions
                         FROM previous_plugin_packages WHERE id = ?1),
                        enabled = 0 WHERE id = ?1",
                    [id],
                )
                .map_err(storage)?;
            if restored != 1 {
                return Err(storage("previous plugin package was not restored"));
            }
            let consumed = transaction
                .execute("DELETE FROM previous_plugin_packages WHERE id = ?1", [id])
                .map_err(storage)?;
            if consumed != 1 {
                return Err(storage("plugin rollback snapshot was not removed"));
            }
            get(transaction, id)?.ok_or(PluginError::NotFound)
        })
    }

    pub(crate) fn enable(
        &self,
        id: &str,
        approved: &PermissionScopes,
        expected_sha256: Option<&str>,
    ) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        self.mutate(|transaction| {
            let mut installed = get(transaction, id)?.ok_or(PluginError::NotFound)?;
            if installed.blocked {
                return Err(PluginError::Blocked);
            }
            if (installed.manifest.permissions.gpu || approved.gpu) && expected_sha256.is_none() {
                return Err(PluginError::InvalidManifest("expected_sha256"));
            }
            if let Some(expected_sha256) = expected_sha256 {
                if !valid_sha256(expected_sha256) {
                    return Err(PluginError::InvalidManifest("expected_sha256"));
                }
                if expected_sha256 != installed.sha256 {
                    return Err(PluginError::Changed);
                }
            }
            if &installed.manifest.permissions != approved {
                return Err(PluginError::Scope);
            }
            let grants = serde_json::to_string(approved).map_err(storage)?;
            transaction
                .execute(
                    "UPDATE plugins SET enabled = 1, approved_permissions = ?2 WHERE id = ?1",
                    params![id, grants],
                )
                .map_err(storage)?;
            if let Some(pin) = expected_sha256 {
                transaction.execute(
                    "INSERT INTO plugin_runtime_pins (id, sha256) VALUES (?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET sha256 = excluded.sha256",
                    params![id, pin],
                ).map_err(storage)?;
            }
            installed.enabled = true;
            installed.approved_permissions = Some(approved.clone());
            Ok(installed)
        })
    }

    pub(crate) fn disable(&self, id: &str) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        let mut approvals = self.approvals.lock().expect("plugin approval lock");
        let installed = self.mutate(|transaction| {
            let mut installed = get(transaction, id)?.ok_or(PluginError::NotFound)?;
            transaction
                .execute("UPDATE plugins SET enabled = 0 WHERE id = ?1", [id])
                .map_err(storage)?;
            transaction.execute("DELETE FROM plugin_runtime_pins WHERE id = ?1", [id])
                .map_err(storage)?;
            installed.enabled = false;
            Ok(installed)
        })?;
        approvals.retain(|(plugin_id, _)| plugin_id != id);
        Ok(installed)
    }

    pub(crate) fn uninstall(&self, id: &str) -> Result<(), PluginError> {
        check_id(id)?;
        let mut approvals = self.approvals.lock().expect("plugin approval lock");
        self.mutate(|transaction| {
            let removed = transaction
                .execute("DELETE FROM plugins WHERE id = ?1", [id])
                .map_err(storage)?;
            if removed == 0 {
                return Err(PluginError::NotFound);
            }
            transaction
                .execute("DELETE FROM previous_plugin_packages WHERE id = ?1", [id])
                .map_err(storage)?;
            transaction
                .execute("DELETE FROM signed_plugin_packages WHERE id = ?1", [id])
                .map_err(storage)?;
            transaction.execute("DELETE FROM plugin_runtime_pins WHERE id = ?1", [id])
                .map_err(storage)?;
            Ok(())
        })?;
        approvals.retain(|(plugin_id, _)| plugin_id != id);
        Ok(())
    }

    /// Replace the blocklist and disable blocked plugins in the same transaction.
    #[cfg(test)]
    pub(crate) fn apply_blocklist(
        &self,
        blocked_ids: &BTreeSet<String>,
    ) -> Result<(), PluginError> {
        for id in blocked_ids {
            check_id(id)?;
        }
        self.mutate(|transaction| replace_blocklist(transaction, blocked_ids))
    }
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
