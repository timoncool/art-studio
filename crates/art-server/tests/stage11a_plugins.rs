use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    response::Response,
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

const ANIMATION: &str = include_str!("../../art-plugin-animation/plugin.json");

async fn send(
    api: &Router,
    method: Method,
    path: &str,
    body: Body,
    origin: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(origin) = origin {
        request = request.header(header::ORIGIN, origin);
    }
    api.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn post(api: &Router, path: &str, value: Value) -> Response {
    send(api, Method::POST, path, Body::from(value.to_string()), None).await
}

async fn payload(response: Response, expected: StatusCode) -> Value {
    assert_eq!(response.status(), expected);
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

fn local_index(manifest: &Value) -> Value {
    let releases = manifest["platforms"].as_array().unwrap().iter().enumerate().map(|(i, platform)| json!({
        "platform": platform, "size": 3, "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "asset_id": format!("animation-{i}"),
    })).collect::<Vec<_>>();
    json!({"schema_version": 1, "blocked_ids": [], "entries": [{
        "manifest": manifest, "description": "Animation fixture", "stars": 0,
        "updated_at": "fixture", "tier": "community", "releases": releases,
    }]})
}

#[tokio::test]
async fn plugin_rest_and_mcp_share_the_local_registry() {
    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let manifest: Value = serde_json::from_str(ANIMATION).unwrap();
    let index = local_index(&manifest);
    let evil = Some("https://foreign.example");

    for (method, path) in [
        (Method::GET, "/plugins"),
        (Method::GET, "/plugins/marketplace"),
        (Method::GET, "/plugins/animation"),
        (Method::POST, "/plugins/manifest/validate"),
        (Method::POST, "/plugins/marketplace/refresh"),
        (Method::POST, "/plugins/install"),
        (Method::POST, "/plugins/animation/enable"),
        (Method::POST, "/plugins/animation/disable"),
        (Method::DELETE, "/plugins/animation"),
    ] {
        assert_eq!(
            send(&api, method, path, Body::from("{}"), evil)
                .await
                .status(),
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    let refresh = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"plugin_marketplace_refresh","arguments":{"index":index}}});
    assert_eq!(
        send(
            &api,
            Method::POST,
            "/mcp",
            Body::from(refresh.to_string()),
            evil
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let batch = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
        "name":"studio_batch","arguments":{"calls":[
            {"name":"studio_status","arguments":{}},
            {"name":"plugin_marketplace_refresh","arguments":{"index":index}}
        ]}
    }});
    assert_eq!(
        send(
            &api,
            Method::POST,
            "/mcp",
            Body::from(batch.to_string()),
            evil
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let market = send(
        &api,
        Method::GET,
        "/plugins/marketplace",
        Body::empty(),
        None,
    )
    .await;
    assert_eq!(
        payload(market, StatusCode::SERVICE_UNAVAILABLE).await["error"],
        "plugins_marketplace_unavailable"
    );
    let absent = post(&api, "/plugins/marketplace/refresh", json!({})).await;
    assert_eq!(
        payload(absent, StatusCode::SERVICE_UNAVAILABLE).await["error"],
        "plugins_marketplace_unavailable"
    );
    assert_eq!(
        payload(
            post(
                &api,
                "/plugins/manifest/validate",
                json!({"manifest":manifest})
            )
            .await,
            StatusCode::OK
        )
        .await["valid"],
        true
    );
    let huge = send(
        &api,
        Method::POST,
        "/plugins/marketplace/refresh",
        Body::from(vec![b' '; 1024 * 1024 + 129]),
        None,
    )
    .await;
    assert_eq!(
        payload(huge, StatusCode::PAYLOAD_TOO_LARGE).await["error"],
        "plugins_invalid"
    );

    let tools = payload(
        post(
            &api,
            "/mcp",
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        )
        .await,
        StatusCode::OK,
    )
    .await;
    let tools = tools["result"]["tools"].as_array().unwrap();
    for name in [
        "plugins_list",
        "plugin_manifest_validate",
        "plugin_marketplace_list",
        "plugin_marketplace_refresh",
        "plugin_install",
        "plugin_get",
        "plugin_uninstall",
        "plugin_enable",
        "plugin_disable",
    ] {
        assert!(
            tools.iter().any(|tool| tool["name"] == name),
            "missing {name}"
        );
    }
    let response = payload(post(&api, "/mcp", refresh).await, StatusCode::OK).await;
    assert_ne!(response["result"]["isError"], true, "{response}");
    let install = |encoded| json!({"id":"animation","version":"0.1.0","platform":"linux-x86_64","archive_base64":encoded});
    let bad = post(&api, "/plugins/install", install("eHl6")).await;
    assert_eq!(
        payload(bad, StatusCode::BAD_REQUEST).await["error"],
        "plugins_integrity"
    );
    let none = send(&api, Method::GET, "/plugins", Body::empty(), None).await;
    assert_eq!(payload(none, StatusCode::OK).await, json!([]));
    let installed = payload(
        post(&api, "/plugins/install", install("YWJj")).await,
        StatusCode::OK,
    )
    .await;
    assert_eq!(installed["enabled"], false);
    assert_eq!(installed["size"], 3);
    assert!(installed.get("archive").is_none());
    assert!(installed.get("archive_base64").is_none());

    let denied = post(
        &api,
        "/plugins/animation/enable",
        json!({
            "approved_permissions":{"network":["loopback"],"folders":[],"processes":false}
        }),
    )
    .await;
    assert_eq!(
        payload(denied, StatusCode::FORBIDDEN).await["error"],
        "plugins_scope"
    );
    let enabled = post(
        &api,
        "/plugins/animation/enable",
        json!({"approved_permissions":manifest["permissions"]}),
    )
    .await;
    assert_eq!(payload(enabled, StatusCode::OK).await["enabled"], true);
    let extra = post(
        &api,
        "/plugins/animation/disable",
        json!({"unexpected": true}),
    )
    .await;
    assert_eq!(
        payload(extra, StatusCode::BAD_REQUEST).await["error"],
        "plugins_invalid"
    );
    assert_eq!(
        send(
            &api,
            Method::DELETE,
            "/plugins/animation",
            Body::empty(),
            None
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
}
