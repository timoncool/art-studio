use super::*;
use crate::plugins::PluginService;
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
fn cached_v1_round_trips_optional_metadata_and_rejects_invalid_refreshes() {
    let root = tempfile::tempdir().unwrap();
    let service = PluginService::new(root.path().to_path_buf());
    let legacy = fixture();
    let parsed = parse(&legacy).unwrap();
    assert_eq!(parsed.revision, None);
    assert_eq!(serde_json::to_value(parsed).unwrap(), legacy);

    let refresh_signed = |document: &Value| {
        let bytes = serde_json::to_vec(document).unwrap();
        service.refresh_signed_index(&bytes, &crate::families::test_signature(&bytes))
    };
    let mut zero_revision = legacy.clone();
    zero_revision["revision"] = json!(0);
    for invalid_revision in [&legacy, &zero_revision] {
        assert!(matches!(
            refresh_signed(invalid_revision),
            Err(PluginError::InvalidIndex(detail)) if detail == "a positive signed revision is required"
        ));
    }
    assert!(matches!(service.cached_index(), Err(PluginError::MarketplaceUnavailable)));

    service
        .refresh_index(&serde_json::to_vec(&legacy).unwrap())
        .unwrap();
    let mut first = legacy;
    first["revision"] = json!(1);
    let cached = || serde_json::to_value(service.cached_index().unwrap()).unwrap();
    assert_eq!(cached(), first);

    let raw = "https://raw.githubusercontent.com/owner/plugin/main/screenshot.png";
    let uploaded = "https://user-images.githubusercontent.com/123/screenshot.png";
    let mut extended = first.clone();
    extended["revision"] = json!(2);
    extended["blocked_ids"] = json!(["animation", "retired-plugin"]);
    extended["entries"][0]["tags"] = json!(["animation", "frame-by-frame"]);
    extended["entries"][0]["screenshots"] = json!([raw, uploaded]);
    refresh_signed(&extended).unwrap();
    assert_eq!(cached(), extended);

    let mut conflicting = extended.clone();
    conflicting["blocked_ids"] = first["blocked_ids"].clone();
    for replay in [&first, &conflicting] {
        assert!(matches!(refresh_signed(replay), Err(PluginError::StaleIndex)));
        assert_eq!(cached(), extended);
    }

    for (field, invalid_metadata) in [
        ("tags", json!(null)),
        ("tags", json!([""])),
        ("tags", json!(["bad tag"])),
        ("tags", json!(["a".repeat(33)])),
        (
            "tags",
            json!((0..13).map(|i| format!("tag-{i}")).collect::<Vec<_>>()),
        ),
        ("tags", json!(["animation", "animation"])),
        ("screenshots", json!(null)),
        ("screenshots", json!([123])),
        ("screenshots", json!([raw, raw])),
        (
            "screenshots",
            json!(["http://raw.githubusercontent.com/owner/screenshot.png"]),
        ),
        ("screenshots", json!(["data:image/png;base64,AAAA"])),
        (
            "screenshots",
            json!(["https://raw.githubusercontent.com.example.org/shot.png"]),
        ),
        (
            "screenshots",
            json!(["https://raw.githubusercontent.com@example.org/shot.png"]),
        ),
        (
            "screenshots",
            json!(["https://raw.githubusercontent.com:443/shot.png"]),
        ),
        (
            "screenshots",
            json!(["https://raw.githubusercontent.com/#shot.png"]),
        ),
        ("screenshots", json!([format!("{raw}\n")])),
        ("screenshots", json!([format!("{raw}{}", "я".repeat(1024))])),
        (
            "screenshots",
            json!((0..9)
                .map(|i| format!("{raw}?image={i}"))
                .collect::<Vec<_>>()),
        ),
    ] {
        let mut candidate = extended.clone();
        candidate["revision"] = json!(3);
        candidate["blocked_ids"] = json!([]);
        candidate["entries"][0][field] = invalid_metadata;
        assert!(
            matches!(refresh_signed(&candidate), Err(PluginError::InvalidIndex(_))),
            "{}",
            candidate["entries"][0][field]
        );
        assert_eq!(cached(), extended);
    }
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
