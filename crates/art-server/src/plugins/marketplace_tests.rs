use super::*;
use serde_json::{json, Value};

const ANIMATION: &str = include_str!("../../../art-plugin-animation/plugin.json");

fn fixture() -> Value {
    let manifest: Value = serde_json::from_str(ANIMATION).unwrap();
    let releases = ["windows-x86_64", "linux-x86_64", "macos-aarch64"]
        .into_iter()
        .enumerate()
        .map(|(i, platform)| {
            json!({
                "platform": platform,
                "size": 3,
                "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                "asset_id": format!("animation-{i}"),
            })
        })
        .collect::<Vec<_>>();
    json!({
        "schema_version": 1, "blocked_ids": ["retired-plugin"],
        "entries": [{
            "manifest": manifest, "description": "Animation schedule", "stars": 8,
            "updated_at": "2026-12-02", "tier": "verified", "releases": releases,
        }]
    })
}

fn parse(value: &Value) -> Result<MarketplaceIndex, PluginError> {
    parse_index(&serde_json::to_vec(value).unwrap())
}

#[test]
fn sorts_entries_and_looks_up_the_existing_animation_manifest_by_exact_tuple() {
    let mut value = fixture();
    let mut first = value["entries"][0].clone();
    first["manifest"]["id"] = json!("a-first");
    value["entries"].as_array_mut().unwrap().push(first);
    let index = parse(&value).unwrap();
    let ids = index
        .entries()
        .iter()
        .map(|entry| entry.manifest.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["a-first", "animation"]);
    assert!(index.blocked_ids().contains("retired-plugin"));
    let release = index
        .lookup("animation", "0.1.0", Platform::LinuxX86_64)
        .unwrap();
    assert_eq!(release.metadata().asset_id, "animation-1");
    assert!(release.verify(b"abc".to_vec()).is_ok());
    assert!(matches!(
        release.verify(b"xyz".to_vec()),
        Err(PluginError::Integrity)
    ));
    assert!(matches!(
        release.verify(b"ab".to_vec()),
        Err(PluginError::Integrity)
    ));
    assert!(index
        .lookup("Animation", "0.1.0", Platform::LinuxX86_64)
        .is_none());
    assert!(index
        .lookup("animation", "0.1.1", Platform::LinuxX86_64)
        .is_none());
    assert_eq!(index.entries()[1].tier, MarketplaceTier::Verified);
}

#[test]
fn rejects_duplicate_ids_blocked_ids_platforms_and_asset_ids() {
    let mut duplicate = fixture();
    let other = duplicate["entries"][0].clone();
    duplicate["entries"].as_array_mut().unwrap().push(other);
    assert!(parse(&duplicate)
        .unwrap_err()
        .to_string()
        .contains("duplicate entry id"));

    let mut duplicate = fixture();
    duplicate["blocked_ids"] = json!(["retired-plugin", "retired-plugin"]);
    assert!(parse(&duplicate).is_err());

    let mut duplicate = fixture();
    duplicate["entries"][0]["releases"][1]["platform"] = json!("windows-x86_64");
    assert!(parse(&duplicate)
        .unwrap_err()
        .to_string()
        .contains("duplicate release platform"));

    let mut duplicate = fixture();
    duplicate["entries"][0]["releases"][1]["asset_id"] = json!("animation-0");
    assert!(parse(&duplicate)
        .unwrap_err()
        .to_string()
        .contains("duplicate asset_id"));
}

#[test]
fn refuses_invalid_manifest_or_mismatched_release_platforms() {
    for (field, illegal) in [
        ("id", json!("../invalid")),
        ("version", json!("01.1.0")),
        ("api_version", json!(2)),
        ("platforms", json!(["macos-x86_64"])),
    ] {
        let mut value = fixture();
        value["entries"][0]["manifest"][field] = illegal;
        assert!(parse(&value).is_err(), "{field}");
    }
    let mut value = fixture();
    value["entries"][0]["releases"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    assert!(parse(&value)
        .unwrap_err()
        .to_string()
        .contains("do not match manifest platforms"));
}

#[test]
fn refuses_unknown_fields_and_bounds_index_bytes_and_release_metadata() {
    assert!(parse_index(b"{broken").is_err());
    let mut exactly = serde_json::to_vec(&fixture()).unwrap();
    exactly.resize(MAX_INDEX_BYTES, b' ');
    assert!(parse_index(&exactly).is_ok());
    exactly.push(b' ');
    assert!(parse_index(&exactly)
        .unwrap_err()
        .to_string()
        .contains("exceeds 1 MiB"));
    for (field, illegal) in [
        ("size", json!(MAX_ASSET_BYTES + 1)),
        ("size", json!(0)),
        ("sha256", json!("A".repeat(64))),
        ("sha256", json!("a".repeat(63))),
        ("asset_id", json!("../asset")),
        ("asset_id", json!("x".repeat(65))),
        ("asset_id", json!("Asset")),
        ("url", json!("https://example.org/asset")),
    ] {
        let mut value = fixture();
        value["entries"][0]["releases"][0][field] = illegal;
        assert!(parse(&value).is_err(), "{field}");
    }
    for (field, illegal) in [
        ("schema_version", json!(2)),
        ("blocked_ids", json!(["../bad"])),
        ("extra", json!(false)),
    ] {
        let mut value = fixture();
        value[field] = illegal;
        assert!(parse(&value).is_err(), "{field}");
    }
    let mut value = fixture();
    value["entries"][0]["releases"][0]["size"] = json!(MAX_ASSET_BYTES);
    value["entries"][0]["releases"][0]["asset_id"] = json!("a".repeat(64));
    assert!(parse(&value).is_ok());
}
