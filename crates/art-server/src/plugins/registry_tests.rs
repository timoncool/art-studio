use super::*;
use crate::plugins::manifest::{FolderScope, NetworkScope};
use serde_json::json;

const ANIMATION: &str = include_str!("../../../art-plugin-animation/plugin.json");
const PACKAGE: &[u8] = b"opaque synthetic archive";

#[test]
fn contribution_admission_rechecks_current_package_and_registry_state() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let installed = service.install(package(manifest(), PACKAGE)).unwrap();
    let permissions = &installed.manifest.permissions;
    let sha256 = &installed.sha256;
    let stale_sha256 = digest(b"previous archive");
    let contribution = "animation_schedule";
    service
        .enable("animation", permissions, Some(sha256))
        .unwrap();
    assert_eq!(
        service.check_contribution("animation", sha256, contribution),
        Ok(())
    );
    assert_eq!(
        service.check_contribution("uninstalled", sha256, contribution),
        Err(ContributionError::Plugin(PluginError::NotFound))
    );
    assert_eq!(
        service.check_contribution("animation", &stale_sha256, contribution),
        Err(ContributionError::Plugin(PluginError::Changed))
    );
    for name in ["animation", "animation_schedule_extra", "Animation_schedule"] {
        assert_eq!(
            service.check_contribution("animation", sha256, name),
            Err(ContributionError::UndeclaredContribution)
        );
    }

    service.disable("animation").unwrap();
    for pin in [sha256.as_str(), stale_sha256.as_str()] {
        assert_eq!(
            service.check_contribution("animation", pin, contribution),
            Err(ContributionError::Disabled)
        );
    }
    service
        .enable("animation", permissions, Some(sha256))
        .unwrap();
    service
        .open()
        .unwrap()
        .execute(
            "UPDATE plugins SET approved_permissions = NULL WHERE id = ?1",
            ["animation"],
        )
        .unwrap();
    assert_eq!(
        service.check_contribution("animation", sha256, contribution),
        Err(ContributionError::Plugin(PluginError::Scope))
    );
    service
        .enable("animation", permissions, Some(sha256))
        .unwrap();
    service
        .apply_blocklist(&BTreeSet::from(["animation".into()]))
        .unwrap();
    for pin in [sha256.as_str(), stale_sha256.as_str()] {
        assert_eq!(
            service.check_contribution("animation", pin, contribution),
            Err(ContributionError::Plugin(PluginError::Blocked))
        );
    }
    service.uninstall("animation").unwrap();
    assert_eq!(
        service.check_contribution("animation", &stale_sha256, contribution),
        Err(ContributionError::Plugin(PluginError::NotFound))
    );
}

#[test]
fn approval_pin_matches_the_current_package_even_after_same_version_reinstall() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let permissions = manifest().permissions;
    let previous = service.install(package(manifest(), PACKAGE)).unwrap();
    service.uninstall("animation").unwrap();
    let current = service
        .install(package(manifest(), b"replacement archive"))
        .unwrap();
    assert_eq!(current.manifest.version, previous.manifest.version);
    assert_eq!(current.manifest.permissions, previous.manifest.permissions);
    assert_ne!(current.sha256, previous.sha256);

    for (pin, error) in [
        (previous.sha256.as_str(), PluginError::Changed),
        ("ABC", PluginError::InvalidManifest("expected_sha256")),
    ] {
        assert_eq!(
            service
                .enable("animation", &permissions, Some(pin))
                .unwrap_err(),
            error
        );
        let unchanged = service.get("animation").unwrap();
        assert!(!unchanged.enabled);
        assert!(unchanged.approved_permissions.is_none());
    }

    let mut wrong_scope = permissions.clone();
    wrong_scope.processes = !wrong_scope.processes;
    assert_eq!(
        service
            .enable("animation", &wrong_scope, Some(&current.sha256))
            .unwrap_err(),
        PluginError::Scope
    );
    let enabled = service
        .enable("animation", &permissions, Some(&current.sha256))
        .unwrap();
    assert!(enabled.enabled);
    assert_eq!(enabled.approved_permissions.as_ref(), Some(&permissions));

    service.disable("animation").unwrap();
    assert!(
        service
            .enable("animation", &permissions, None)
            .unwrap()
            .enabled
    );
    service
        .apply_blocklist(&BTreeSet::from(["animation".into()]))
        .unwrap();
    for pin in [
        None,
        Some(previous.sha256.as_str()),
        Some(current.sha256.as_str()),
    ] {
        assert_eq!(
            service.enable("animation", &permissions, pin).unwrap_err(),
            PluginError::Blocked
        );
    }
    assert!(!service.get("animation").unwrap().enabled);
}

fn manifest() -> PluginManifest {
    let mut manifest: PluginManifest = serde_json::from_str(ANIMATION).unwrap();
    manifest.permissions.network.insert(NetworkScope::Loopback);
    manifest.permissions.folders.insert(FolderScope::PluginData);
    manifest
}

fn package(manifest: PluginManifest, bytes: &[u8]) -> VerifiedPackage {
    VerifiedPackage::verify(manifest, bytes.to_vec(), bytes.len() as u64, &digest(bytes)).unwrap()
}

fn index(version: &str, archive: &[u8], blocked_ids: &[&str]) -> Vec<u8> {
    let mut manifest = manifest();
    manifest.version = version.into();
    manifest.platforms = vec![Platform::LinuxX86_64];
    serde_json::to_vec(&json!({
        "schema_version": 1, "blocked_ids": blocked_ids, "entries": [{
            "manifest": manifest, "description": "Local fixture", "stars": 0, "updated_at": "fixture",
            "tier": "community", "releases": [{
                "platform": "linux-x86_64", "size": archive.len(), "sha256": digest(archive), "asset_id": "animation-linux",
            }],
        }],
    })).unwrap()
}

#[test]
fn indexed_install_requires_cached_exact_verified_release_and_preserves_existing_records() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let install = |version: &str, platform: Platform, bytes: &[u8]| {
        service.install_indexed("animation", version, platform, bytes.to_vec())
    };
    let linux = Platform::LinuxX86_64;
    assert!(matches!(
        service.cached_index(),
        Err(PluginError::MarketplaceUnavailable)
    ));
    assert!(matches!(
        install("0.1.0", linux, PACKAGE),
        Err(PluginError::MarketplaceUnavailable)
    ));
    service
        .refresh_index(&index("0.1.0", PACKAGE, &[]))
        .unwrap();
    assert!(matches!(
        install("0.1.1", linux, PACKAGE),
        Err(PluginError::IndexedReleaseNotFound)
    ));
    assert!(matches!(
        install("0.1.0", Platform::MacosAarch64, PACKAGE),
        Err(PluginError::IndexedReleaseNotFound)
    ));
    assert!(matches!(
        install("0.1.0", linux, b"wrong size"),
        Err(PluginError::Integrity)
    ));
    let wrong = vec![b'x'; PACKAGE.len()];
    assert!(matches!(
        install("0.1.0", linux, &wrong),
        Err(PluginError::Integrity)
    ));
    assert!(service.list().unwrap().is_empty());
    assert!(!install("0.1.0", linux, PACKAGE).unwrap().enabled);
    service
        .enable("animation", &manifest().permissions, None)
        .unwrap();
    assert!(install("0.1.0", linux, PACKAGE).unwrap().enabled);

    service
        .refresh_index(&index("0.1.1", b"new archive", &[]))
        .unwrap();
    assert!(matches!(
        install("0.1.1", linux, b"new archive"),
        Err(PluginError::Conflict)
    ));
    assert_eq!(service.get("animation").unwrap().manifest.version, "0.1.0");
    assert_eq!(service.get("animation").unwrap().sha256, digest(PACKAGE));
}

#[test]
fn an_explicit_replacement_is_atomic_pinned_and_disabled() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let newer = b"new archive";
    let linux = Platform::LinuxX86_64;
    let permissions = manifest().permissions;
    let replace = |version: &str, bytes: &[u8], pin: &str| {
        service.replace_indexed("animation", version, linux, bytes.to_vec(), pin)
    };
    let old_pin = digest(PACKAGE);
    let new_pin = digest(newer);

    service.refresh_index(&index("0.1.0", PACKAGE, &[])).unwrap();
    assert_eq!(
        replace("0.1.0", PACKAGE, &old_pin).unwrap_err(),
        PluginError::NotFound
    );
    service
        .install_indexed("animation", "0.1.0", linux, PACKAGE.to_vec())
        .unwrap();
    service
        .enable("animation", &permissions, Some(&old_pin))
        .unwrap();
    service.refresh_index(&index("0.1.1", newer, &[])).unwrap();
    assert_eq!(
        replace("0.1.1", newer, &old_pin).unwrap_err(),
        PluginError::Conflict
    );
    assert!(service.get("animation").unwrap().enabled);
    service.disable("animation").unwrap();
    service
        .refresh_index(&index("0.1.1", newer, &["animation"]))
        .unwrap();
    assert_eq!(
        replace("0.1.1", newer, &old_pin).unwrap_err(),
        PluginError::Blocked
    );
    service.refresh_index(&index("0.1.1", newer, &[])).unwrap();

    let wrong_digest = vec![b'x'; newer.len()];
    for (bytes, pin, error) in [
        (
            &newer[..],
            "",
            PluginError::InvalidManifest("expected_sha256"),
        ),
        (&newer[..], new_pin.as_str(), PluginError::Changed),
        (PACKAGE, old_pin.as_str(), PluginError::Integrity),
        (
            wrong_digest.as_slice(),
            old_pin.as_str(),
            PluginError::Integrity,
        ),
    ] {
        assert_eq!(replace("0.1.1", bytes, pin).unwrap_err(), error);
    }
    let original = service.get("animation").unwrap();
    assert_eq!(original.manifest.version, "0.1.0");
    assert_eq!(original.sha256, old_pin);
    assert_eq!(original.approved_permissions.as_ref(), Some(&permissions));
    assert!(!original.enabled);

    let barrier = std::sync::Barrier::new(2);
    let upgrade = || {
        barrier.wait();
        replace("0.1.1", newer, &old_pin)
    };
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(&upgrade);
        let second = upgrade();
        (first.join().unwrap(), second)
    });
    let (winner, loser) = if first.is_ok() {
        (first, second)
    } else {
        (second, first)
    };
    assert_eq!(winner.unwrap().sha256, new_pin);
    assert_eq!(loser.unwrap_err(), PluginError::Changed);

    let assert_reopened = |version: &str, bytes: &[u8]| {
        let reopened = PluginService::new(root.path().to_path_buf());
        let installed = reopened.get("animation").unwrap();
        assert_eq!(installed.manifest.version, version);
        assert_eq!(installed.sha256, digest(bytes));
        assert_eq!(installed.size, bytes.len() as u64);
        assert!(!installed.enabled);
        assert!(installed.approved_permissions.is_none());
        let archive: Vec<u8> = reopened
            .open()
            .unwrap()
            .query_row("SELECT archive FROM plugins WHERE id = 'animation'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(archive.as_slice(), bytes);
    };
    assert_reopened("0.1.1", newer);
    assert_eq!(
        replace("0.1.1", newer, &new_pin).unwrap_err(),
        PluginError::Conflict
    );
    assert_eq!(
        replace("0.1.0", PACKAGE, &new_pin).unwrap_err(),
        PluginError::IndexedReleaseNotFound
    );
    assert_reopened("0.1.1", newer);

    service
        .enable("animation", &permissions, Some(&new_pin))
        .unwrap();
    service.disable("animation").unwrap();
    service.refresh_index(&index("0.1.0", PACKAGE, &[])).unwrap();
    replace("0.1.0", PACKAGE, &new_pin).unwrap();
    assert_reopened("0.1.0", PACKAGE);
}

#[test]
fn refresh_replaces_cache_and_blocklist_together_and_survives_reopen() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let approvals = manifest().permissions;
    let linux = Platform::LinuxX86_64;
    service
        .refresh_index(&index("0.1.0", PACKAGE, &["retired"]))
        .unwrap();
    service
        .install_indexed("animation", "0.1.0", linux, PACKAGE.to_vec())
        .unwrap();
    service.enable("animation", &approvals, None).unwrap();
    service
        .refresh_index(&index("0.1.0", PACKAGE, &["animation"]))
        .unwrap();
    assert!(matches!(
        service.refresh_index(b"{invalid"),
        Err(PluginError::InvalidIndex(_))
    ));
    drop(service);

    let reopened = PluginService::new(root.path().to_path_buf());
    let cache = reopened.cached_index().unwrap();
    assert_eq!(cache.blocked_ids(), &BTreeSet::from(["animation".into()]));
    assert!(cache.lookup("animation", "0.1.0", linux).is_some());
    let installed = reopened.get("animation").unwrap();
    assert!(installed.blocked);
    assert!(!installed.enabled);
    assert!(matches!(
        reopened.enable("animation", &approvals, None),
        Err(PluginError::Blocked)
    ));
    assert!(matches!(
        reopened.install_indexed("animation", "0.1.0", linux, PACKAGE.to_vec()),
        Err(PluginError::Blocked)
    ));
    reopened
        .refresh_index(&index("0.1.0", PACKAGE, &[]))
        .unwrap();
    assert!(!reopened.get("animation").unwrap().enabled);
}

#[test]
fn refresh_rolls_back_new_cache_and_blocks_when_disabling_fails() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    service
        .refresh_index(&index("0.1.0", PACKAGE, &["retired"]))
        .unwrap();
    service
        .install_indexed(
            "animation",
            "0.1.0",
            Platform::LinuxX86_64,
            PACKAGE.to_vec(),
        )
        .unwrap();
    service
        .enable("animation", &manifest().permissions, None)
        .unwrap();
    service
        .open()
        .unwrap()
        .execute_batch(
            "
        CREATE TRIGGER reject_disable BEFORE UPDATE OF enabled ON plugins
        WHEN NEW.enabled = 0 BEGIN SELECT RAISE(ABORT, 'fixture'); END;
    ",
        )
        .unwrap();

    assert!(matches!(
        service.refresh_index(&index("0.1.1", PACKAGE, &["animation"])),
        Err(PluginError::Storage(_))
    ));
    let cached = service.cached_index().unwrap();
    assert_eq!(cached.entries()[0].manifest.version, "0.1.0");
    assert_eq!(cached.blocked_ids(), &BTreeSet::from(["retired".into()]));
    let installed = service.get("animation").unwrap();
    assert!(installed.enabled);
    assert!(!installed.blocked);
}

#[test]
fn package_requires_valid_manifest_and_exact_size_and_digest() {
    assert!(matches!(
        VerifiedPackage::verify(
            manifest(),
            PACKAGE.to_vec(),
            PACKAGE.len() as u64 + 1,
            &digest(PACKAGE)
        ),
        Err(PluginError::Integrity)
    ));
    assert!(matches!(
        VerifiedPackage::verify(
            manifest(),
            PACKAGE.to_vec(),
            PACKAGE.len() as u64,
            &digest(b"different")
        ),
        Err(PluginError::Integrity)
    ));
    assert!(matches!(
        VerifiedPackage::verify(manifest(), Vec::new(), 0, &digest(b"")),
        Err(PluginError::Integrity)
    ));
    let mut invalid = manifest();
    invalid.entrypoint.command = "../external".into();
    assert!(matches!(
        VerifiedPackage::verify(
            invalid,
            PACKAGE.to_vec(),
            PACKAGE.len() as u64,
            &digest(PACKAGE)
        ),
        Err(PluginError::InvalidManifest("entrypoint.command"))
    ));
}

#[test]
fn install_is_disabled_and_duplicate_is_idempotent_across_reopen() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    assert!(!root.path().join("data").exists());
    let installed = service.install(package(manifest(), PACKAGE)).unwrap();
    assert!(!installed.enabled);
    assert!(!installed.blocked);
    assert!(installed.approved_permissions.is_none());
    assert_eq!(installed.size, PACKAGE.len() as u64);
    assert_eq!(installed.sha256, digest(PACKAGE));
    assert!(serde_json::to_value(&installed)
        .unwrap()
        .get("archive")
        .is_none());
    service
        .enable("animation", &manifest().permissions, None)
        .unwrap();
    drop(service);

    let reopened = PluginService::new(root.path().to_path_buf());
    let mut conflicting_metadata = manifest();
    conflicting_metadata.name = "Replacement metadata".into();
    let installed = reopened
        .install(package(conflicting_metadata, PACKAGE))
        .unwrap();
    assert!(installed.enabled);
    assert_eq!(installed.manifest.name, "Animation");
    assert_eq!(installed.approved_permissions, Some(manifest().permissions));
    let mut next = manifest();
    next.version = "0.1.1".into();
    assert!(matches!(
        reopened.install(package(next, PACKAGE)),
        Err(PluginError::Conflict)
    ));
    assert!(matches!(
        reopened.install(package(manifest(), b"changed archive")),
        Err(PluginError::Conflict)
    ));
    assert_eq!(reopened.list().unwrap().len(), 1);
    assert_eq!(reopened.get("animation").unwrap().sha256, digest(PACKAGE));
}

#[test]
fn requires_exact_permissions_and_reopens_disabled_blocked_records() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let mut approvals = manifest().permissions;
    service.install(package(manifest(), PACKAGE)).unwrap();
    approvals.network.insert(NetworkScope::Internet);
    assert!(matches!(
        service.enable("animation", &approvals, None),
        Err(PluginError::Scope)
    ));
    assert!(!service.get("animation").unwrap().enabled);
    approvals.network.remove(&NetworkScope::Internet);
    approvals.folders.clear();
    assert!(matches!(
        service.enable("animation", &approvals, None),
        Err(PluginError::Scope)
    ));

    let approvals = manifest().permissions;
    assert!(
        service
            .enable("animation", &approvals, None)
            .unwrap()
            .enabled
    );
    assert!(!service.disable("animation").unwrap().enabled);
    assert!(
        service
            .enable("animation", &approvals, None)
            .unwrap()
            .enabled
    );
    service
        .apply_blocklist(&BTreeSet::from([
            "animation".into(),
            "future-plugin".into(),
        ]))
        .unwrap();
    drop(service);

    let reopened = PluginService::new(root.path().to_path_buf());
    assert!(matches!(
        reopened.enable("animation", &approvals, None),
        Err(PluginError::Blocked)
    ));
    let blocked = reopened.get("animation").unwrap();
    assert!(blocked.blocked);
    assert!(!blocked.enabled);
    let mut future = manifest();
    future.id = "future-plugin".into();
    assert!(reopened.install(package(future, PACKAGE)).unwrap().blocked);
    assert!(matches!(
        reopened.apply_blocklist(&BTreeSet::from(["../bad".into()])),
        Err(PluginError::InvalidManifest("id"))
    ));
    assert!(reopened.get("animation").unwrap().blocked);
    reopened.apply_blocklist(&BTreeSet::new()).unwrap();
    assert!(!reopened.get("animation").unwrap().enabled);
    assert!(
        reopened
            .enable("animation", &approvals, None)
            .unwrap()
            .enabled
    );
}

#[test]
fn uninstall_removes_only_the_registry_record_and_preserves_the_blocklist() {
    let root = tempfile::tempdir().unwrap();
    let caller_file = root.path().join("caller-copy.zip");
    std::fs::write(&caller_file, PACKAGE).unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    service
        .install(package(manifest(), &std::fs::read(&caller_file).unwrap()))
        .unwrap();
    let mut other = manifest();
    other.id = "unrelated".into();
    service.install(package(other, PACKAGE)).unwrap();
    service
        .apply_blocklist(&BTreeSet::from(["animation".into()]))
        .unwrap();
    service.uninstall("animation").unwrap();
    assert_eq!(std::fs::read(&caller_file).unwrap(), PACKAGE);
    assert!(matches!(
        service.get("animation"),
        Err(PluginError::NotFound)
    ));
    assert_eq!(service.list().unwrap()[0].manifest.id, "unrelated");
    assert!(
        service
            .install(package(manifest(), PACKAGE))
            .unwrap()
            .blocked
    );
}
