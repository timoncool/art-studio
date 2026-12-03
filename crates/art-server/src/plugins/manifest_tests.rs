use serde_json::{json, Value};

use super::*;

const ANIMATION: &str = include_str!("../../../art-plugin-animation/plugin.json");

fn fixture() -> Value {
    serde_json::from_str(ANIMATION).unwrap()
}

#[test]
fn accepts_the_unchanged_animation_manifest() {
    let manifest: PluginManifest = serde_json::from_str(ANIMATION).unwrap();
    validate_manifest(&manifest).unwrap();
    assert_eq!(serde_json::to_value(manifest).unwrap(), fixture());
}

#[test]
fn canonicalizes_permission_sets_and_rejects_unknown_duplicate_or_missing_scopes() {
    let approved: PermissionScopes = serde_json::from_value(json!({
        "network": ["loopback", "internet"],
        "folders": ["projects_read", "plugin_data"],
        "processes": true,
    }))
    .unwrap();
    let declared: PermissionScopes = serde_json::from_value(json!({
        "network": ["internet", "loopback"],
        "folders": ["plugin_data", "projects_read"],
        "processes": true,
    }))
    .unwrap();
    assert_eq!(approved, declared);
    for invalid in [
        json!({"network": ["loopback", "loopback"], "folders": [], "processes": false}),
        json!({"network": ["external"], "folders": [], "processes": false}),
        json!({"network": [], "folders": ["hidden"], "processes": false}),
        json!({"network": [], "folders": ["Hidden"], "processes": false}),
        json!({"network": [], "folders": [], "processes": false, "microphone": true}),
        json!({"network": [], "folders": []}),
    ] {
        assert!(serde_json::from_value::<PermissionScopes>(invalid).is_err());
    }
}

#[test]
fn rejects_missing_unknown_or_mistyped_manifest_fields() {
    for field in fixture().as_object().unwrap().keys() {
        let mut value = fixture();
        value.as_object_mut().unwrap().remove(field);
        assert!(
            serde_json::from_value::<PluginManifest>(value).is_err(),
            "accepted missing {field}"
        );
    }
    for (field, changed) in [
        ("unknown", json!(true)),
        ("requires_gpu", json!("false")),
        ("repository", json!(42)),
        ("platforms", json!(["macos-x86_64"])),
        ("ui", json!("iframe")),
        (
            "entrypoint",
            json!({"command": "animation", "args": [], "path": "hidden"}),
        ),
    ] {
        let mut value = fixture();
        value[field] = changed;
        assert!(
            serde_json::from_value::<PluginManifest>(value).is_err(),
            "accepted invalid {field}"
        );
    }
}

#[test]
fn validates_identifiers_versions_platforms_contributions_and_bounds() {
    let original: PluginManifest = serde_json::from_str(ANIMATION).unwrap();
    let mut valid = original.clone();
    valid.id = "a".repeat(64);
    valid.name = "я".repeat(128);
    valid.author = "é".repeat(128);
    valid.version = "4294967295.0.9".into();
    valid.repository = Some("https://example.org/project?tab=readme#about".into());
    valid.entrypoint.args = vec!["a".repeat(1024); 64];
    validate_manifest(&valid).unwrap();

    for (field, changed) in [
        ("id", json!("a".repeat(65))),
        ("id", json!("Invalid_ID")),
        ("id", json!("double--dash")),
        ("version", json!("01.0.0")),
        ("version", json!("1.2.3-rc1")),
        ("version", json!("4294967296.0.0")),
        ("schema_version", json!(2)),
        ("api_version", json!(0)),
        ("name", json!("я".repeat(129))),
        ("name", json!(" \n ")),
        ("author", json!("")),
        ("repository", json!("http://example.org/project")),
        ("repository", json!("https:example.org/project")),
        ("repository", json!("https://user:pass@example.org/project")),
        ("license", json!("MIT\u{0000}")),
        ("platforms", json!([])),
        ("platforms", json!(["linux-x86_64", "linux-x86_64"])),
        ("contributions", json!(["animation-schedule"])),
        (
            "contributions",
            json!(["animation_schedule", "animation_schedule"]),
        ),
    ] {
        let mut value = fixture();
        value[field] = changed;
        let manifest = serde_json::from_value(value).unwrap();
        assert_eq!(
            validate_manifest(&manifest),
            Err(PluginError::InvalidManifest(field))
        );
    }
    for args in [
        vec!["a".repeat(1025)],
        vec!["".into(); 65],
        vec!["bad\u{0000}".into()],
    ] {
        let mut manifest = original.clone();
        manifest.entrypoint.args = args;
        assert_eq!(
            validate_manifest(&manifest),
            Err(PluginError::InvalidManifest("entrypoint.args"))
        );
    }
}

#[test]
fn executable_display_name_is_a_portable_single_segment() {
    let mut manifest: PluginManifest = serde_json::from_str(ANIMATION).unwrap();
    for invalid in [
        "",
        ".",
        "..",
        "../animation",
        "folder/animation",
        "folder\\animation",
        "\\\\host\\tool.exe",
        "C:tool.exe",
        "C:\\tool.exe",
        "tool.exe:stream",
        "tool.",
        "tool ",
        "tool\n",
        "con",
        "con.Exe",
        "nUL.txt",
        "cOm1.exe",
        "LPT9.TXT",
        "COM¹.exe",
        "CONIN$.exe",
        "LPT2 .exe",
    ] {
        manifest.entrypoint.command = invalid.into();
        assert_eq!(
            validate_manifest(&manifest),
            Err(PluginError::InvalidManifest("entrypoint.command")),
            "{invalid:?}"
        );
    }
    for command in [
        "art-plugin-animation",
        "art-plugin-animation.exe",
        "Animation Tool",
        "COM10.exe",
    ] {
        manifest.entrypoint.command = command.into();
        validate_manifest(&manifest).unwrap();
    }
}
