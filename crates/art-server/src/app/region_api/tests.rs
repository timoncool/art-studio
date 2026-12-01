use art_engine_api::{Pixels, Timings};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request},
    Router,
};
use serde_json::Value;
use tower::ServiceExt;

use super::*;
use crate::{engines::Engines, library::{NewWork, Origin}};

const SIDE: u32 = 128;

fn picture(state: &AppState, source: &Pixels) -> String {
    state.library.add(NewWork {
        image: source.clone(), shared_text: String::new(), recipe: json!({ "model": "mock" }), prompt: "source".into(),
        operation: "create".into(), origin: Origin {
            engine: "mock".into(), engine_version: "test".into(), model: "mock".into(), family: "mock".into(),
            place: "local".into(), seed: 7, settings: Default::default(),
        },
        timings: Timings::default(), parent: None, task: None, project: None, purpose: None,
    }).unwrap().id
}

fn mask(state: &AppState, coverage: impl Fn(u32, u32) -> bool) -> String {
    let image = image::GrayImage::from_fn(SIDE, SIDE, |x, y| image::Luma([if coverage(x, y) { 255 } else { 0 }]));
    let mut png = std::io::Cursor::new(Vec::new());
    image.write_to(&mut png, image::ImageFormat::Png).unwrap();
    state.library.add_input(png.get_ref()).unwrap().id
}

fn rgba(state: &AppState, id: &str) -> Pixels {
    library::read_pixels(&state.library.image(id).unwrap(), 4).unwrap()
}

async fn request(router: &Router, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let request = Request::builder().method(method).uri(path)
        .header(header::HOST, "127.0.0.1:8798").header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string()))).unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_else(|_| panic!("{status}: {}", String::from_utf8_lossy(&body))))
}

async fn call(router: &Router, name: &str, args: Value) -> Value {
    let (status, answer) = request(router, Method::POST, "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": name, "arguments": args}
    }))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["result"]["isError"], false, "{answer}");
    answer["result"]["structuredContent"].clone()
}

#[tokio::test]
async fn http_and_mcp_queue_edits_and_keep_failed_checks_in_a_separate_review_page() {
    const CHILD: &str = "ART_TEST_REGION_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::region_api::tests::http_and_mcp_queue_edits_and_keep_failed_checks_in_a_separate_review_page", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::bare()));
    let router = crate::build_router(state.clone());
    let mut plain = Pixels::filled(SIDE, SIDE, 4, 64);
    plain.data[3] = 21;
    let source = picture(&state, &plain);
    let selection = mask(&state, |x, y| (60..68).contains(&x) && (60..68).contains(&y));
    let body = json!({
        "source_work": source, "mask_input": selection, "operation": "fill",
        "options": {"model":"mock", "strength":1, "steps":1, "seed":7}, "pid":"test-project"
    });
    for (field, value, code) in [
        ("operation", json!("not_a_mode"), "region_invalid"),
        ("mask_input", json!("not-an-input"), "work_not_found"),
        ("options", json!({"model":"mock","strength":1,"unknown":true}), "region_invalid"),
    ] {
        let mut invalid = body.clone();
        invalid[field] = value;
        let (status, error) = request(&router, Method::POST, "/region/edit", Some(invalid)).await;
        assert!(status.is_client_error());
        assert_eq!(error["error"], code, "{error}");
    }
    let mut remove = body.clone();
    remove["operation"] = json!("remove");
    remove["point"] = json!([64, 64]);
    let (status, error) = request(&router, Method::POST, "/region/edit", Some(remove)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["error"], "region_detector_unavailable");
    assert!(state.jobs.list(None).await.is_empty());

    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(body)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let completed = state.jobs.wait(queued["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(completed["status"], "done", "{completed}");
    assert_eq!(completed["kind"], "edit", "{completed}");
    assert_eq!(completed["info"]["source_work"], source);
    let result = &completed["result"];
    assert_eq!(result["status"], "accepted", "{completed}");
    assert_eq!(result["work"], result["work_id"]);
    assert_eq!(result["attempts"][0]["step"], "native_mask");
    let saved = state.library.get(result["work"].as_str().unwrap()).unwrap().work;
    assert_eq!(saved.parent.unwrap().relation, "region_edit");
    assert_eq!(saved.project.as_deref(), Some("test-project"));
    assert_eq!(rgba(&state, &source), plain);
    assert_eq!(rgba(&state, &saved.id).pixel(0, 0), &[64, 64, 64, 21]);

    let mut edge = Pixels::filled(SIDE, SIDE, 4, 255);
    for row in edge.data.chunks_exact_mut(SIDE as usize * 4) {
        for pixel in row.chunks_exact_mut(4).take(65) {
            pixel[..3].fill(0);
        }
    }
    let edge_source = picture(&state, &edge);
    let edge_mask = mask(&state, |x, _| (55..=56).contains(&x));
    let queued = call(&router, "region_edit", json!({
        "source_work": edge_source, "mask_input": edge_mask, "operation": "fill",
        "options":{"model":"mock","strength":1,"steps":1,"seed":7},
        "area":{"expansion":0,"blend":8,"context":"whole"}
    })).await;
    let completed = state.jobs.wait(queued["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(completed["status"], "done", "{completed}");
    assert_eq!(completed["result"]["status"], "to_check", "{completed}");
    let id = completed["result"]["work"].as_str().unwrap();
    assert_eq!(rgba(&state, id), edge);
    let review = state.library.get(id).unwrap().work;
    assert_eq!(review.recipe["review"]["check"], "seamless");
    assert_eq!(review.recipe["review"]["step"], "native_mask");
    assert_eq!(review.recipe["attempts"], completed["result"]["attempts"]);
    let page = call(&router, "region_review_list", json!({"source_work": edge_source, "limit": 10})).await;
    assert_eq!(page["works"].as_array().unwrap().len(), 1);
    assert_eq!(page["works"][0]["id"], id);
    assert_eq!(page["works"][0]["purpose"], REVIEW_PURPOSE);
    let (status, empty) = request(&router, Method::GET, &format!("/region/review?source_work={source}"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty["works"], json!([]));
    let (_, ordinary) = request(&router, Method::GET, "/works", None).await;
    assert_eq!(ordinary["works"].as_array().unwrap().len(), 3);
}
