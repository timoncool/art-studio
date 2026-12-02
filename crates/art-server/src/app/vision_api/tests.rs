use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{build_router, library::tests::new_work, AppState};

async fn request(router: &Router, method: Method, path: &str, body: Value) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn assembled_router_serves_fixture_and_mcp_without_a_listener() {
    const CHILD: &str = "ART_TEST_VISION_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::vision_api::tests::assembled_router_serves_fixture_and_mcp_without_a_listener", "--nocapture"])
            .env(CHILD, "1")
            .env("ART_STUDIO_MOCK_ENGINE", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let source = state.library.add(new_work("vision fixture", 255)).unwrap().id;
    let admission = state.vision.admission.clone();
    let router = build_router(state);
    let (status, body) = request(&router, Method::GET, "/vision/status", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({"backend":"fixture","points":true,"text":true,"background":true,"depth":true}));

    let (status, project) = request(&router, Method::POST, "/projects", json!({"name":"Vision fixture"})).await;
    assert_eq!(status, StatusCode::OK, "{project}");
    let pid = project["id"].as_str().expect("project id");
    let positive = json!({"x":0,"y":0,"label":"positive"});
    let (status, selected) = request(&router, Method::POST, "/vision/select", json!({"source_work":source,"points":[positive]})).await;
    assert_eq!(status, StatusCode::OK, "{selected}");
    assert_eq!(selected["masks"][0]["bounds"], json!({"x":0,"y":0,"width":1,"height":1}));
    assert_eq!(selected["union_input_id"], selected["masks"][0]["input_id"]);

    let (status, background) = request(&router, Method::POST, "/vision/background", json!({"source_work":source,"mode":"precise"})).await;
    assert_eq!(status, StatusCode::OK, "{background}");
    assert_ne!(background["union_input_id"], selected["union_input_id"]);
    for cached in [false, true] {
        let (status, depth) = request(&router, Method::POST, "/vision/depth", json!({"source_work":source,"pid":pid})).await;
        assert_eq!(status, StatusCode::OK, "{depth}");
        assert_eq!(depth["cached"], cached);
    }
    for (path, body, expected, code) in [
        ("/vision/select", json!({"source_work":source,"box":null}), StatusCode::BAD_REQUEST, "vision_invalid"),
        ("/vision/text", json!({"source_work":source,"text":"cat","graph":"secret"}), StatusCode::BAD_REQUEST, "vision_invalid"),
        ("/vision/text", json!({"source_work":"unknown","text":"cat"}), StatusCode::NOT_FOUND, "work_not_found"),
        ("/vision/depth", json!({"source_work":source,"pid":"unknown"}), StatusCode::NOT_FOUND, "project_not_found"),
    ] {
        let (status, body) = request(&router, Method::POST, path, body).await;
        assert_eq!(status, expected, "{body}");
        assert_eq!(body["error"], code, "{body}");
    }
    let held = admission.try_acquire_many(admission.available_permits() as u32).unwrap();
    let (status, busy) = request(&router, Method::POST, "/vision/text", json!({"source_work":source,"text":"cat"})).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(busy["error"], "vision_busy");
    drop(held);

    let (status, listed) = request(&router, Method::POST, "/mcp", json!({
        "jsonrpc":"2.0","id":1,"method":"tools/list","params":{}
    })).await;
    assert_eq!(status, StatusCode::OK);
    let tools = listed["result"]["tools"].as_array().unwrap();
    for (name, read_only) in [("vision_status", true), ("vision_select", false), ("vision_text", false), ("vision_background", false), ("vision_depth", false)] {
        let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
        assert_eq!(tool["annotations"]["readOnlyHint"], read_only);
    }
    let (status, called) = request(&router, Method::POST, "/mcp", json!({
        "jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"vision_text","arguments":{"source_work":source,"text":"cat"}}
    })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(called["result"]["isError"], false, "{called}");
    assert_eq!(called["result"]["structuredContent"]["union_input_id"], selected["union_input_id"], "{called}");
}
