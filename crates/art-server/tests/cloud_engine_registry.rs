use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};

use art_server::{build_router, net, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tower::ServiceExt;

const MODEL: &str = "cloud:openrouter:fixture/paint";

async fn call(
    api: &Router,
    method: Method,
    path: &str,
    payload: Option<Value>,
) -> (StatusCode, Value) {
    let response = api
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::HOST, "127.0.0.1:8798")
                .header(header::CONTENT_TYPE, "application/json")
                .body(payload.map_or_else(Body::empty, |payload| Body::from(payload.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| panic!("{status}: {}", String::from_utf8_lossy(&bytes)));
    (status, body)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_snapshot_registers_remote_catalog_and_offline_plan() {
    const ROOT_ENV: &str = "ART_TEST_CLOUD_ENGINE_REGISTRY_ROOT";
    let Some(root) = std::env::var_os(ROOT_ENV) else {
        for configured in [false, true] {
            let fixture = tempfile::tempdir().unwrap();
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "local_snapshot_registers_remote_catalog_and_offline_plan",
                ])
                .env(ROOT_ENV, fixture.path())
                .env("ART_STUDIO_MODELS_ROOT", fixture.path().join("models"))
                .env("ART_STUDIO_SECRETS_DIR", fixture.path().join("secrets"))
                .env("TIMONCOOL_SHARED_DIR", fixture.path().join("shared"))
                .env("STUDIO_TELEMETRY", "0")
                .env("OPENROUTER_API_KEY", if configured { "offline-fixture" } else { "" })
                .env_remove("STUDIO_HUB_URL")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
        }
        return;
    };
    let root = PathBuf::from(root);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let snapshot = json!({"version":1,"models":[{
        "name":"Fixture","description":"","operations":["create"],"openrouter_uniform_price":true,
        "form":{"provider":"openrouter","id":"fixture/paint","delivery":"sync","fields":[
            {"key":"prompt","label":"Prompt","type":"text","max_length":40,"required":true,"role":"prompt"},
            {"key":"size","label":"Size","type":"select","options":[{"label":"64x64","value":"64x64"}],"role":"aspect"},
            {"key":"seed","label":"Seed","type":"integer","min":0,"max":100,"role":"seed"}
        ],"price":{"rates":[{"unit":"output","amount":0.01}]}}
    }]});
    fs::write(
        data.join("cloud-catalog.json"),
        serde_json::to_vec(&snapshot).unwrap(),
    )
    .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    net::set(net::ProxySettings {
        mode: net::ProxyMode::Custom,
        address: Some(format!("http://{}", listener.local_addr().unwrap())),
        kind: net::ProxyKind::Http,
    });
    let accepted = Arc::new(AtomicUsize::new(0));
    let proxy = tokio::spawn({
        let accepted = accepted.clone();
        async move {
            while listener.accept().await.is_ok() {
                accepted.fetch_add(1, Ordering::Relaxed);
            }
        }
    });

    let api = build_router(AppState::new(&root));
    let (status, policy) = call(&api, Method::GET, "/cloud/policy", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(policy["mode"], "local");
    let (status, keys) = call(&api, Method::GET, "/engine/openrouter/settings", None).await;
    assert_eq!(status, StatusCode::OK);
    let configured = std::env::var("OPENROUTER_API_KEY").is_ok_and(|value| value == "offline-fixture");
    assert_eq!(keys["configured"], configured);
    let (status, engines) = call(&api, Method::GET, "/engines", None).await;
    assert_eq!(status, StatusCode::OK);
    let manifests = engines["engines"].as_array().unwrap();
    assert!(manifests.iter().any(|engine| engine["place"] == "local"));
    let remotes: Vec<_> = manifests
        .iter()
        .filter(|engine| engine["place"] == "cloud")
        .collect();
    if !configured {
        assert!(remotes.is_empty());
        let (status, cards) = call(&api, Method::GET, "/models", None).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!cards["models"].as_array().unwrap().iter().any(|card| card["id"] == MODEL));
        let (status, estimates) = call(&api, Method::GET, "/cloud/estimates", None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(estimates["estimates"], json!([]));
        assert_eq!(accepted.load(Ordering::Relaxed), 0);
        proxy.abort();
        return;
    }
    assert_eq!(remotes.len(), 1);
    assert_eq!(remotes[0]["backends"][0]["id"], "remote");
    assert_eq!(remotes[0]["families"][0]["id"], MODEL);
    let (status, cards) = call(&api, Method::GET, "/models", None).await;
    assert_eq!(status, StatusCode::OK);
    let card = cards["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|card| card["id"] == MODEL)
        .unwrap();
    assert_eq!(card["place"], "cloud");
    assert_eq!(card["caps"]["create"], true);
    // /models supplements engine capabilities with the effective batch limit.
    let mut expected = remotes[0]["families"][0]["caps"].clone();
    expected["batch_size"] = json!(1);
    assert_eq!(card["caps"], expected);
    let mut recipe =
        json!({"model":MODEL,"prompt":"fixture","width":64,"height":64,"steps":1,"seed":17});
    let (status, plan) = call(&api, Method::POST, "/tasks/plan", Some(recipe.clone())).await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    assert_eq!(plan["plan"]["strategy"], "remote");
    assert_eq!(plan["plan"]["vram_bytes"], 0);
    recipe["model"] = json!("cloud:openrouter:fixture/obsolete");
    let (status, refused) = call(&api, Method::POST, "/tasks/plan", Some(recipe)).await;
    assert!(status.is_client_error(), "{refused}");
    assert_eq!(accepted.load(Ordering::Relaxed), 0);
    proxy.abort();
}
