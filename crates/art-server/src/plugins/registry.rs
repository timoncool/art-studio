use std::collections::BTreeSet;
use std::fmt::Display;
use std::path::PathBuf;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};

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

fn cached_index(connection: &Connection) -> Result<MarketplaceIndex, PluginError> {
    let bytes: Vec<u8> = connection
        .query_row(
            "SELECT document FROM marketplace_cache WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage)?
        .ok_or(PluginError::MarketplaceUnavailable)?;
    parse_index(&bytes).map_err(storage)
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
    Ok(())
}

impl PluginService {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            database: root.join("data").join("plugins.sqlite3"),
        }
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
    pub(crate) fn check_contribution(
        &self,
        id: &str,
        expected_sha256: &str,
        contribution: &str,
    ) -> Result<(), ContributionError> {
        let installed = self.get(id).map_err(ContributionError::Plugin)?;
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
    pub(crate) fn install(&self, package: VerifiedPackage) -> Result<InstalledPlugin, PluginError> {
        self.mutate(|transaction| install_package(transaction, package))
    }

    pub(crate) fn refresh_index(&self, bytes: &[u8]) -> Result<MarketplaceIndex, PluginError> {
        let index = parse_index(bytes)?;
        self.mutate(|transaction| {
            transaction
                .execute(
                    "INSERT INTO marketplace_cache (singleton, document) VALUES (1, ?1)
                 ON CONFLICT(singleton) DO UPDATE SET document = excluded.document",
                    [bytes],
                )
                .map_err(storage)?;
            replace_blocklist(transaction, index.blocked_ids())
        })?;
        Ok(index)
    }

    pub(crate) fn cached_index(&self) -> Result<MarketplaceIndex, PluginError> {
        cached_index(&self.open()?)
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
            let index = cached_index(transaction)?;
            let release = index
                .lookup(id, version, platform)
                .ok_or(PluginError::IndexedReleaseNotFound)?;
            install_package(transaction, release.verify(bytes)?)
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
            let index = cached_index(transaction)?;
            let release = index
                .lookup(id, version, platform)
                .ok_or(PluginError::IndexedReleaseNotFound)?;
            let package = release.verify(bytes)?;
            // A replacement must invalidate the source pin for competing writers.
            if package.sha256 == installed.sha256 {
                return Err(PluginError::Conflict);
            }
            let manifest = serde_json::to_string(&package.manifest).map_err(storage)?;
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
            installed.enabled = true;
            installed.approved_permissions = Some(approved.clone());
            Ok(installed)
        })
    }

    pub(crate) fn disable(&self, id: &str) -> Result<InstalledPlugin, PluginError> {
        check_id(id)?;
        self.mutate(|transaction| {
            let mut installed = get(transaction, id)?.ok_or(PluginError::NotFound)?;
            transaction
                .execute("UPDATE plugins SET enabled = 0 WHERE id = ?1", [id])
                .map_err(storage)?;
            installed.enabled = false;
            Ok(installed)
        })
    }

    pub(crate) fn uninstall(&self, id: &str) -> Result<(), PluginError> {
        check_id(id)?;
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
            Ok(())
        })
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
