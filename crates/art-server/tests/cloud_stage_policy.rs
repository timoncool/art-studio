use std::{fs, path::PathBuf, process::Command};

use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn request(api: &Router, method: Method, path: &str, payload: Option<Value>) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(payload.map_or_else(Body::empty, |payload| Body::from(payload.to_string())))
        .unwrap();
    let response = api.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 16 * 1024).await.unwrap();
    let parsed = serde_json::from_slice(&body)
        .unwrap_or_else(|_| panic!("{status}: {}", String::from_utf8_lossy(&body)));
    (status, parsed)
}

async fn tool(api: &Router, name: &str, arguments: Value) -> Value {
    let call = json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": arguments },
    });
    let (status, reply) = request(api, Method::POST, "/mcp", Some(call)).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    reply["result"]["structuredContent"].clone()
}

#[tokio::test]
async fn cloud_stage_policy_is_explicit_persistent_and_shared_with_mcp() {
    const TEST_ROOT: &str = "ART_TEST_CLOUD_POLICY_ROOT";
    let Some(root) = std::env::var_os(TEST_ROOT) else {
        // The assembled MCP router is installed once per process.
        let root = tempfile::tempdir().unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "cloud_stage_policy_is_explicit_persistent_and_shared_with_mcp"])
            .env(TEST_ROOT, root.path())
            .env("ART_STUDIO_MODELS_ROOT", root.path().join("models"))
            .env("ART_STUDIO_SECRETS_DIR", root.path().join("secrets"))
            .env("TIMONCOOL_SHARED_DIR", root.path().join("shared"))
            .env("OPENROUTER_API_KEY", "fixture-placeholder")
            .env("STUDIO_TELEMETRY", "0")
            .env_remove("STUDIO_HUB_URL")
            .output()
            .unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    };
    let root = PathBuf::from(root);
    let models = root.join("models");
    let selection = models.join("active.json");
    let policy = root.join("data").join("cloud-stage-policy.json");
    let api = build_router(AppState::new(&root));
    let local = json!({ "mode": "local", "stages": { "create": "local", "edit": "local", "upscale": "local" } });
    let mixed = json!({ "mode": "mixed", "stages": { "create": "local", "edit": "cloud", "upscale": "local" } });
    let cloud = json!({ "mode": "cloud", "stages": { "create": "cloud", "edit": "cloud", "upscale": "cloud" } });
    assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, local.clone()));
    assert!(!policy.exists());

    fs::create_dir_all(&models).unwrap();
    let old_selection = br#"{"run_mode":"cloud"}"#;
    fs::write(&selection, old_selection).unwrap();
    let (status, credentials) = request(&api, Method::GET, "/engine/openrouter/settings", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(credentials["configured"], true);
    assert_eq!(credentials["source"], "environment");
    assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, local.clone()));
    assert_eq!(tool(&api, "cloud_policy_get", json!({})).await, local);
    assert!(!policy.exists());

    let (_, settings) = request(&api, Method::GET, "/engine/settings", None).await;
    assert_eq!(settings["selection"]["run_mode"], "local");
    let (status, error) = request(&api, Method::POST, "/engine/select",
        Some(json!({"key":"run_mode","value":"mixed"}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["error"], "cloud_policy_required");
    assert_eq!(fs::read(&selection).unwrap().as_slice(), old_selection);
    assert!(!policy.exists());

    let legacy = root.join("first-run.json");
    let mixed_local = json!({ "mode": "mixed", "stages": { "create": "local", "edit": "local", "upscale": "local" } });
    let completed_cloud = br#"{"passed":true,"how":"cloud"}"#;
    for (record, expected) in [
        (br#"{"passed":false,"how":"cloud"}"#.as_slice(), &local),
        (br#"{"passed":true,"how":"look_around"}"#.as_slice(), &local),
        (br#"{"passed":true,"how":"future_choice"}"#.as_slice(), &local),
        (br#"{"passed":true}"#.as_slice(), &local),
        (completed_cloud.as_slice(), &cloud),
        (br#"{"passed":true,"how":"mixed"}"#.as_slice(), &mixed_local),
    ] {
        fs::write(&legacy, record).unwrap();
        assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, expected.clone()));
        assert_eq!(&tool(&api, "cloud_policy_get", json!({})).await, expected);
        let (_, settings) = request(&api, Method::GET, "/engine/settings", None).await;
        assert_eq!(settings["selection"]["run_mode"], expected["mode"]);
        assert!(!policy.exists());
        assert_eq!(fs::read(&legacy).unwrap().as_slice(), record);
    }

    let corrupt_legacy = b"{ broken";
    fs::write(&legacy, corrupt_legacy).unwrap();
    let (status, error) = request(&api, Method::GET, "/cloud/policy", None).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{error}");
    assert_eq!(error["error"], "cloud_policy_storage");
    assert!(!policy.exists());
    assert_eq!(fs::read(&legacy).unwrap().as_slice(), corrupt_legacy);
    assert_eq!(request(&api, Method::PUT, "/cloud/policy", Some(cloud.clone())).await, (StatusCode::OK, cloud.clone()));
    let recovered = fs::read(&policy).unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&recovered).unwrap(), cloud);
    assert_eq!(fs::read(&legacy).unwrap().as_slice(), corrupt_legacy);
    assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, cloud.clone()));
    assert_eq!(tool(&api, "cloud_policy_get", json!({})).await, cloud);
    assert_eq!(fs::read(&policy).unwrap(), recovered);

    assert_eq!(request(&api, Method::PUT, "/cloud/policy", Some(mixed.clone())).await, (StatusCode::OK, mixed.clone()));
    assert_eq!(tool(&api, "cloud_policy_get", json!({})).await, mixed);
    let persisted = fs::read(&policy).unwrap();
    assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, mixed.clone()));
    assert_eq!(tool(&api, "cloud_policy_get", json!({})).await, mixed);
    assert_eq!(fs::read(&legacy).unwrap().as_slice(), corrupt_legacy);
    assert_eq!(fs::read(&policy).unwrap(), persisted);

    let mut provider = mixed.clone();
    provider["provider"] = json!("unexpected");
    let (status, refused) = request(&api, Method::POST, "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": { "name": "cloud_policy_set", "arguments": provider },
    }))).await;
    assert_eq!(status, StatusCode::OK, "{refused}");
    assert_eq!(refused["result"]["isError"], true, "{refused}");
    let refusal: Value = serde_json::from_str(refused["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(refusal["error"], "cloud_policy_invalid");
    assert_eq!(fs::read(&policy).unwrap(), persisted);
    let mut unknown_stage = mixed.clone();
    unknown_stage["stages"]["train"] = json!("local");
    let mut unknown_route = mixed.clone();
    unknown_route["stages"]["edit"] = json!("remote");
    let mut incomplete = mixed.clone();
    incomplete["stages"].as_object_mut().unwrap().remove("upscale");
    for invalid in [provider, unknown_stage, unknown_route, incomplete, json!({
        "mode": "local", "stages": { "create": "local", "edit": "cloud", "upscale": "local" },
    }), json!({
        "mode": "cloud", "stages": { "create": "cloud", "edit": "local", "upscale": "cloud" },
    })] {
        let (status, error) = request(&api, Method::PUT, "/cloud/policy", Some(invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
        assert_eq!(error["error"], "cloud_policy_invalid");
        assert_eq!(fs::read(&policy).unwrap(), persisted);
    }
    assert_eq!(tool(&api, "cloud_policy_set", local.clone()).await, local);
    assert_eq!(request(&api, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, local.clone()));
    assert_eq!(tool(&api, "cloud_policy_set", mixed.clone()).await, mixed);
    let (_, settings) = request(&api, Method::GET, "/engine/settings", None).await;
    assert_eq!(settings["selection"]["run_mode"], "mixed");
    assert_eq!(fs::read(&selection).unwrap().as_slice(), old_selection);

    let reopened = build_router(AppState::new(&root));
    assert_eq!(request(&reopened, Method::GET, "/cloud/policy", None).await, (StatusCode::OK, mixed));
    let corrupt = b"{ broken";
    fs::write(&legacy, completed_cloud).unwrap();
    fs::write(&policy, corrupt).unwrap();
    for (method, body) in [(Method::GET, None), (Method::PUT, Some(local))] {
        let (status, error) = request(&reopened, method, "/cloud/policy", body).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{error}");
        assert_eq!(error["error"], "cloud_policy_storage");
        assert_eq!(fs::read(&policy).unwrap().as_slice(), corrupt);
    }
}
