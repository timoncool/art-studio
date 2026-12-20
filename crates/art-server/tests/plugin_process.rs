#![cfg(any(
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
))]

use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Request, StatusCode},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tower::ServiceExt;

async fn post(api: &Router, path: &str, body: Value, expected: StatusCode) -> Value {
    let response = api.clone().oneshot(Request::builder()
        .method("POST")
        .uri(path)
        .header(header::HOST, "127.0.0.1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024).await.unwrap();
    assert_eq!(status, expected, "{path}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

async fn invoke_mcp(api: &Router, arguments: Value) -> Value {
    post(api, "/mcp", json!({"jsonrpc": "2.0", "id": "fixture", "method": "tools/call",
        "params": {"name": "plugin_invoke", "arguments": arguments}}), StatusCode::OK).await
}

#[tokio::test]
async fn real_animation_negotiates_and_runs_through_rest_and_mcp() {
    let root = tempfile::tempdir().unwrap();
    let key = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let state = || AppState::new(root.path()).with_marketplace_key(&key.pk.to_base64()).unwrap();
    let api = build_router(state());
    let platform = match std::env::consts::OS {
        "windows" => "windows-x86_64",
        "linux" => "linux-x86_64",
        "macos" => "macos-aarch64",
        os => panic!("test is not configured for {os}"),
    };
    let executable = if let Some(path) = std::env::var_os("ART_STUDIO_TEST_ANIMATION_BIN") {
        PathBuf::from(path)
    } else {
        let bin_name = format!("art-plugin-animation{}", std::env::consts::EXE_SUFFIX);
        std::env::current_exe()
            .ok()
            .and_then(|exe| {
                exe.ancestors()
                    .take(8)
                    .map(|dir| dir.join(&bin_name))
                    .find(|candidate| candidate.is_file())
            })
            .expect(
                "set ART_STUDIO_TEST_ANIMATION_BIN to the absolute Cargo executable path for \
                 art-plugin-animation built from this checkout with the workspace test target and profile",
            )
    };
    assert!(executable.is_absolute(), "ART_STUDIO_TEST_ANIMATION_BIN must be absolute");
    let bytes = std::fs::read(&executable).unwrap_or_else(|error| panic!(
        "cannot read ART_STUDIO_TEST_ANIMATION_BIN at {}: {error}",
        executable.display()
    ));
    let pin: String = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    let mut manifest: Value =
        serde_json::from_str(include_str!("../../art-plugin-animation/plugin.json")).unwrap();
    let wrong_platform = if platform == "linux-x86_64" { "windows-x86_64" } else { "linux-x86_64" };
    manifest["platforms"] = json!([platform, wrong_platform]);
    let permissions = &manifest["permissions"];
    let index = json!({"schema_version": 1, "revision": 1, "blocked_ids": [], "entries": [{
        "manifest": manifest, "description": "Animation", "stars": 0, "updated_at": "fixture",
        "tier": "verified", "releases": [
            {"platform": platform, "sha256": pin, "size": bytes.len(), "asset_id": "animation-native"},
            {"platform": wrong_platform, "sha256": pin, "size": bytes.len(), "asset_id": "animation-foreign"}
        ],
    }]}).to_string();
    let signature = minisign::sign(Some(&key.pk), &key.sk, index.as_bytes(), None, None).unwrap();
    post(&api, "/plugins/marketplace/refresh", json!({
        "index": index, "signature": STANDARD.encode(signature.into_string()),
    }), StatusCode::OK).await;
    let install = |platform| json!({
        "id": "animation", "version": manifest["version"], "platform": platform,
        "archive_base64": STANDARD.encode(&bytes),
    });
    let enable = json!({"expected_sha256": pin, "approved_permissions": permissions});
    let invoke = "/plugins/animation/invoke";
    let parse = json!({
        "expected_sha256": pin, "contribution": "animation_schedule_parse",
        "arguments": {"format": "deforum", "document": {
            "max_frames": 60, "angle": "0:(0), 20:(40), 59:(60)",
            "animation_prompts": {"0":"early", "20":"late"},
        }},
    });
    assert_eq!(post(&api, "/plugins/install", install(wrong_platform), StatusCode::OK).await["enabled"], false);
    post(&api, "/plugins/animation/enable", enable.clone(), StatusCode::OK).await;
    post(&api, invoke, parse.clone(), StatusCode::NOT_FOUND).await;
    assert_eq!(post(&api, "/plugins/install", install(platform), StatusCode::OK).await["enabled"], true);
    post(&api, "/plugins/animation/disable", json!({}), StatusCode::OK).await;
    assert_eq!(post(&api, invoke, parse.clone(), StatusCode::FORBIDDEN).await["error"], "plugins_disabled");
    post(&api, "/plugins/animation/enable", json!({"approved_permissions": permissions}), StatusCode::OK).await;
    assert_eq!(post(&api, invoke, parse.clone(), StatusCode::FORBIDDEN).await["error"], "plugins_approval_pin");
    post(&api, "/plugins/animation/enable", enable, StatusCode::OK).await;
    let studio_default = build_router(AppState::new(root.path()));
    post(&studio_default, invoke, parse.clone(), StatusCode::NOT_FOUND).await;

    let parsed = post(&api, invoke, parse.clone(), StatusCode::OK).await;
    let schedule: Value = serde_json::from_str(parsed["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(schedule["max_frames"], 60);
    let mut alias = parse.clone();
    alias["contribution"] = json!("animation_schedule");
    assert_eq!(post(&api, invoke, alias, StatusCode::OK).await, parsed);

    let restarted = build_router(state());
    let sample = json!({"id": "animation", "expected_sha256": pin,
        "contribution": "animation_schedule_sample", "arguments": {"schedule": schedule, "frame": 20}});
    let sampled = invoke_mcp(&restarted, sample).await;
    assert_eq!(sampled["id"], "fixture");
    assert_eq!(sampled["result"]["isError"], false, "{sampled}");
    let frame: Value = serde_json::from_str(sampled["result"]["structuredContent"]["content"][0]["text"]
        .as_str().unwrap()).unwrap();
    assert_eq!(frame["prompt"], "late");

    let mut malformed = parse.clone();
    malformed["arguments"] = json!({});
    let rpc_error = post(&api, invoke, malformed, StatusCode::BAD_GATEWAY).await;
    assert_eq!(rpc_error["args"]["child_error"]["code"], -32602);
    let mut invalid_document = parse.clone();
    invalid_document["arguments"]["document"]["max_frames"] = json!(0);
    let rejected = post(&api, invoke, invalid_document.clone(), StatusCode::BAD_GATEWAY).await;
    assert_eq!(rejected["error"], "plugins_child_error");
    assert_eq!(rejected["args"]["child_error"]["isError"], true);
    invalid_document["id"] = json!("animation");
    let rejected_mcp = invoke_mcp(&api, invalid_document).await;
    assert_eq!(rejected_mcp["result"]["isError"], true, "{rejected_mcp}");
    let problem: Value = serde_json::from_str(rejected_mcp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(problem, rejected);

    let database = rusqlite::Connection::open(root.path().join("data/plugins.sqlite3")).unwrap();
    database.execute("UPDATE plugins SET archive = zeroblob(length(archive)) WHERE id = 'animation'", []).unwrap();
    assert_eq!(post(&api, invoke, parse, StatusCode::BAD_REQUEST).await["error"], "plugins_integrity");
}
