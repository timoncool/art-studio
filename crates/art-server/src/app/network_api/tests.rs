use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::needs_network;
use crate::engines::selection::set_selection;

fn local(method: &str, uri: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
    match body {
        Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

async fn call(app: &axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&bytes))))
}

#[test]
fn the_gate_knows_the_routes_that_open_a_connection() {
    assert!(needs_network(&Method::GET, "/catalog/search"));
    assert!(needs_network(&Method::GET, "/assistant/openrouter/models"));
    assert!(!needs_network(&Method::GET, "/assistant/status"));
    assert!(needs_network(&Method::GET, "/assets/abc/updates"));
    assert!(needs_network(&Method::PUT, "/catalog/keys/civitai"));
    assert!(needs_network(&Method::POST, "/updates/install"));
    assert!(needs_network(&Method::POST, "/voice/install"));
    assert!(!needs_network(&Method::GET, "/updates"));
    assert!(!needs_network(&Method::GET, "/assets"));
    assert!(!needs_network(&Method::GET, "/catalog/keys"));
    assert!(!needs_network(&Method::POST, "/catalog/search"));
}

#[tokio::test]
async fn every_route_that_asks_the_network_is_refused_in_the_mode_without_it() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let models_root = state.models_root.clone();
    let app = crate::build_router(state);
    set_selection(&models_root, "offline", "on").unwrap();
    let asked = [
        ("GET", "/catalog/search?source=hf&text=a", None),
        ("GET", "/assistant/openrouter/models", None),
        ("GET", "/catalog/entry?source=hf&id=a", None),
        ("POST", "/catalog/install", Some(json!({}))),
        ("PUT", "/catalog/keys/hf", Some(json!({ "key": "x" }))),
        ("GET", "/assets/abc/updates", None),
        ("POST", "/engine/openrouter/verify", Some(json!({ "key": "x" }))),
        ("PUT", "/engine/openrouter/settings", Some(json!({ "api_key": "sk-or-v1-0123456789abcdef" }))),
        ("POST", "/engine/proxy/test", Some(json!({ "url": "http://127.0.0.1:9" }))),
        ("POST", "/updates/check", None),
        ("POST", "/updates/install", None),
        ("POST", "/engines/components/update", Some(json!({ "id": "sd-engine-vulkan" }))),
    ];
    for (method, uri, body) in asked {
        let (status, answer) = call(&app, local(method, uri, body)).await;
        assert_eq!((status, answer["error"].as_str(), answer["code"].as_str()), (StatusCode::CONFLICT, Some("offline"), Some("offline")), "{method} {uri}: {answer}");
        assert!(answer["detail"].as_str().is_some_and(|words| !words.is_empty() && !words.starts_with("network-")), "{answer}");
    }
}

#[tokio::test]
async fn the_report_names_the_missing_files_and_the_limit() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let models_root = state.models_root.clone();
    let app = crate::build_router(state);
    set_selection(&models_root, "offline", "on").unwrap();
    set_selection(&models_root, "download_limit_kbps", "800").unwrap();
    assert!(crate::engines::selection::is_selection_value("download_limit_kbps", "800"));
    let (status, report) = call(&app, local("GET", "/network", None)).await;
    assert_eq!(status, StatusCode::OK, "{report}");
    assert_eq!((report["offline"].as_bool(), report["limit_kbps"].as_u64()), (Some(true), Some(800)));
    let missing = report["missing"].as_array().unwrap();
    assert!(missing.iter().all(|m| m["files"].as_array().is_some_and(|files| !files.is_empty())), "{report}");
    assert_eq!(report["total_bytes"].as_u64().unwrap(), missing.iter().map(|m| m["bytes"].as_u64().unwrap()).sum::<u64>());
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_mode_and_the_limit_reach_the_running_clients_when_they_are_set() {
    let _held = crate::netpolicy::TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let select = |key: &str, value: &str| local("POST", "/engine/select", Some(json!({ "key": key, "value": value })));
    let (status, _) = call(&app, select("offline", "on")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(crate::netpolicy::following(), "the hub's client resolves no name from now on");
    let (status, _) = call(&app, select("offline", "off")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!crate::netpolicy::following());
    let refused = app.clone().oneshot(select("download_limit_kbps", "100")).await.unwrap();
    assert_eq!(refused.status(), StatusCode::BAD_REQUEST, "a limit under which a piece of a download would time out is refused");
}
