use super::*;
use axum::body::{to_bytes, Body};
use axum::http::{header, Method, Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

#[tokio::test]
async fn assembled_router_keeps_guards_protocols_methods_and_body_limits() {
    const CHILD: &str = "ART_TEST_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::router::tests::assembled_router_keeps_guards_protocols_methods_and_body_limits",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    // Router assembly installs process-wide tools and journal state; isolate it from other unit tests.
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let api = build_router(state);
    let request = |method, path: &str, body: Body| {
        Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "127.0.0.1:8798")
            .body(body)
            .unwrap()
    };

    for path in ["/health", "/setup/status", "/mcp/status"] {
        let response = api.clone().oneshot(request(Method::GET, path, Body::empty())).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        let value: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
        if path == "/setup/status" {
            assert!(!value["components"].as_array().unwrap().is_empty());
            assert!(value["active"].is_null());
        }
    }
    let mut foreign = request(Method::GET, "/health", Body::empty());
    foreign.headers_mut().insert(header::HOST, "evil.example".parse().unwrap());
    assert_eq!(api.clone().oneshot(foreign).await.unwrap().status(), StatusCode::FORBIDDEN);
    let mut origin = request(Method::POST, "/setup/download", Body::from("{}"));
    origin.headers_mut().insert(header::ORIGIN, "https://evil.example".parse().unwrap());
    assert_eq!(api.clone().oneshot(origin).await.unwrap().status(), StatusCode::FORBIDDEN);
    let mut no_host = Request::builder().uri("/health").body(Body::empty()).unwrap();
    no_host.headers_mut().remove(header::HOST);
    assert_eq!(api.clone().oneshot(no_host).await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(
        api.clone()
            .oneshot(request(Method::POST, "/health", Body::empty()))
            .await
            .unwrap()
            .status(),
        StatusCode::METHOD_NOT_ALLOWED
    );

    let mut preflight = request(Method::OPTIONS, "/setup/download", Body::empty());
    preflight
        .headers_mut()
        .insert(header::ORIGIN, "http://localhost:5173".parse().unwrap());
    preflight
        .headers_mut()
        .insert(header::ACCESS_CONTROL_REQUEST_METHOD, "POST".parse().unwrap());
    let response = api.clone().oneshot(preflight).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "http://localhost:5173");

    for (method, params) in [
        (
            "initialize",
            json!({"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}),
        ),
        ("tools/list", json!({})),
    ] {
        let mut req = request(
            Method::POST,
            "/mcp",
            Body::from(json!({"jsonrpc":"2.0","id":7,"method":method,"params":params}).to_string()),
        );
        req.headers_mut().insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
        let response = api.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let value: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(value["id"], 7);
        assert!(value["error"].is_null(), "{value}");
        if method == "tools/list" {
            assert!(value["result"]["tools"].as_array().unwrap().len() > 50);
        }
    }
    let big = format!("{{\"ids\":[],\"padding\":\"{}\"}}", "x".repeat(3 * 1024 * 1024));
    let mut req = request(Method::POST, "/setup/download", Body::from(big));
    req.headers_mut().insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    let response = api.clone().oneshot(req).await.unwrap();
    assert_eq!(
        response.status(),
        StatusCode::BAD_REQUEST,
        "the regular API keeps its disabled default body limit"
    );
    let value: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(value["code"], "no_ids");
    let mut req = request(Method::POST, "/mcp/window/result", Body::from(vec![b' '; 64 * 1024 * 1024 + 1]));
    req.headers_mut().insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    assert_eq!(api.oneshot(req).await.unwrap().status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(!root.path().join("models/active.json").exists());
}

#[tokio::test]
async fn mock_create_completes_in_the_queue_and_mcp_reads_its_work() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::time::Duration;

    const CHILD: &str = "ART_TEST_ROUTER_MOCK_CREATE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::router::tests::mock_create_completes_in_the_queue_and_mcp_reads_its_work",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("ART_STUDIO_MOCK_ENGINE", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let api = build_router(AppState::new(root.path()));
    let call = |method, path: String, body: Option<Value>| {
        let api = api.clone();
        async move {
            let request = Request::builder().method(method).uri(&path).header(header::HOST, "127.0.0.1:8798");
            let request = match body {
                Some(body) => request.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())),
                None => request.body(Body::empty()),
            };
            let response = api.oneshot(request.unwrap()).await.unwrap();
            let status = response.status();
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            assert_eq!(status, StatusCode::OK, "{path}: {}", String::from_utf8_lossy(&bytes));
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };

    let created = call(
        Method::POST,
        "/tasks".into(),
        Some(json!({ "model": "mock", "prompt": "router mock", "width": 64, "height": 64, "steps": 3, "seed": 5, "count": 1 })),
    )
    .await;
    let task_id = created["id"].as_str().unwrap();
    let queued = created["units"].as_array().unwrap();
    assert_eq!(queued.len(), 1);
    let job_id = queued[0]["job_id"].as_str().unwrap();
    let completed = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let queue = call(Method::GET, "/tasks".into(), None).await;
            let tasks = queue["tasks"].as_array().unwrap();
            assert_eq!(tasks.len(), 1, "{queue}");
            let task = &tasks[0];
            assert_eq!(task["id"], task_id);
            match task["status"].as_str() {
                Some("done") => break task.clone(),
                Some("queued" | "running") => tokio::time::sleep(Duration::from_millis(10)).await,
                _ => panic!("mock task did not finish successfully: {task}"),
            }
        }
    })
    .await
    .expect("mock queue completion timed out");
    let results = completed["units"].as_array().unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["job_id"], job_id);
    assert_eq!(results[0]["status"], "done");
    let work_id = results[0]["work"].as_str().unwrap();

    let mcp = |name, arguments| {
        call(
            Method::POST,
            "/mcp".into(),
            Some(json!({
                "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": name, "arguments": arguments },
            })),
        )
    };
    let work = mcp("work_get", json!({ "id": work_id })).await;
    assert_eq!(work["result"]["isError"], false, "{work}");
    assert_eq!(work["result"]["structuredContent"]["id"], work_id);

    let picture = mcp("work_image", json!({ "id": work_id, "size": "full" })).await;
    assert_eq!(picture["result"]["isError"], false);
    let images: Vec<_> = picture["result"]["content"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["type"] == "image")
        .collect();
    assert_eq!(images.len(), 1);
    let bytes = STANDARD.decode(images[0]["data"].as_str().unwrap()).unwrap();
    let decoded = image::load_from_memory(&bytes).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (64, 64));
}
