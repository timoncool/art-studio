use super::*;
use crate::plugins::manifest::{FolderScope, NetworkScope};

const ANIMATION: &str = include_str!("../../../art-plugin-animation/plugin.json");
const PACKAGE: &[u8] = b"opaque synthetic archive";

fn manifest() -> PluginManifest {
    let mut manifest: PluginManifest = serde_json::from_str(ANIMATION).unwrap();
    manifest.permissions.network.insert(NetworkScope::Loopback);
    manifest.permissions.folders.insert(FolderScope::PluginData);
    manifest
}

fn package(manifest: PluginManifest, bytes: &[u8]) -> VerifiedPackage {
    VerifiedPackage::verify(manifest, bytes.to_vec(), bytes.len() as u64, &digest(bytes)).unwrap()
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
        .enable("animation", &manifest().permissions)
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
        service.enable("animation", &approvals),
        Err(PluginError::Scope)
    ));
    assert!(!service.get("animation").unwrap().enabled);
    approvals.network.remove(&NetworkScope::Internet);
    approvals.folders.clear();
    assert!(matches!(
        service.enable("animation", &approvals),
        Err(PluginError::Scope)
    ));

    let approvals = manifest().permissions;
    assert!(service.enable("animation", &approvals).unwrap().enabled);
    assert!(!service.disable("animation").unwrap().enabled);
    assert!(service.enable("animation", &approvals).unwrap().enabled);
    service
        .apply_blocklist(&BTreeSet::from([
            "animation".into(),
            "future-plugin".into(),
        ]))
        .unwrap();
    drop(service);

    let reopened = PluginService::new(root.path().to_path_buf());
    assert!(matches!(
        reopened.enable("animation", &approvals),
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
    assert!(reopened.enable("animation", &approvals).unwrap().enabled);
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
