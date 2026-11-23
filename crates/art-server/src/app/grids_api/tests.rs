use axum::body::Body;
use axum::http::{header, Request};
use tower::ServiceExt;

use super::*;

fn local(method: &str, uri: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
    match body {
        Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(local(method, uri, body)).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&bytes))))
}

fn order(axes: Value) -> Value {
    json!({ "base": { "model": "mock", "prompt": "a red fox", "width": 64, "height": 64, "steps": 3 }, "axes": axes })
}

fn two_by_two() -> Value {
    order(json!([{ "kind": "value", "field": "steps", "values": [2, 3] }, { "kind": "replace", "find": "red", "values": ["blue"] }]))
}

async fn until_done(app: &axum::Router, id: &str) -> Value {
    for _ in 0..1000 {
        let (_, grid) = call(app, "GET", &format!("/grids/{id}"), None).await;
        if grid["live"] == false {
            return grid;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("grid {id} did not finish");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_grid_is_planned_queued_stopped_and_removed_through_its_routes() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    call(&app, "POST", "/queue/pause", Some(json!({}))).await;

    let (status, plan) = call(&app, "POST", "/grids/plan", Some(two_by_two())).await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    assert_eq!((plan["cells"].as_u64(), plan["model_loads"].as_u64()), (Some(4), Some(1)));
    assert_eq!(plan["labels"], json!([["2", "3"], ["red", "blue"]]));
    assert!(plan["seed"].is_u64());

    let (status, wrong) = call(&app, "POST", "/grids/plan", Some(order(json!([{ "kind": "value", "field": "colour", "values": [1] }])))).await;
    assert_eq!((status, wrong["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_field")));
    assert!(wrong["detail"].as_str().unwrap().contains("colour"));
    let (status, cell) = call(&app, "POST", "/grids", Some(order(json!([{ "kind": "model", "values": ["mock", "no-such-model"] }])))).await;
    assert_eq!((status, cell["error"].as_str(), cell["cell"].as_u64()), (StatusCode::BAD_REQUEST, Some("cell_refused"), Some(2)), "{cell}");
    let (_, tasks) = call(&app, "GET", "/tasks", None).await;
    assert_eq!(tasks["tasks"].as_array().unwrap().len(), 0, "a refused grid queues nothing");
    let (_, grids) = call(&app, "GET", "/grids", None).await;
    assert_eq!(grids["grids"], json!([]));

    let (status, grid) = call(&app, "POST", "/grids", Some(two_by_two())).await;
    assert_eq!(status, StatusCode::OK, "{grid}");
    let id = grid["id"].as_str().unwrap().to_string();
    assert_eq!(grid["cells"].as_array().unwrap().len(), 4);
    assert!(grid["cells"].as_array().unwrap().iter().all(|cell| cell["status"] == "queued" && cell["task"].is_string()));
    let task = grid["cells"][0]["task"].as_str().unwrap();
    let (_, one) = call(&app, "GET", &format!("/tasks/{task}"), None).await;
    assert_eq!((one["grid"].as_str(), one["count"].as_u64()), (Some(id.as_str()), Some(1)));
    let (_, grids) = call(&app, "GET", "/grids", None).await;
    assert_eq!(grids["grids"][0]["cells"], 4);

    let (status, busy) = call(&app, "DELETE", &format!("/grids/{id}"), None).await;
    assert_eq!((status, busy["error"].as_str()), (StatusCode::CONFLICT, Some("grid_running")));
    let (status, stopped) = call(&app, "POST", &format!("/grids/{id}/stop"), Some(json!({ "when": "now" }))).await;
    assert_eq!(status, StatusCode::OK, "{stopped}");
    assert!(stopped["cells"].as_array().unwrap().iter().all(|cell| cell["status"] == "cancelled"), "{stopped}");
    assert_eq!(stopped["live"], false);
    let (status, removed) = call(&app, "DELETE", &format!("/grids/{id}"), None).await;
    assert_eq!((status, removed["removed"].as_bool()), (StatusCode::OK, Some(true)));
    let (status, gone) = call(&app, "GET", &format!("/grids/{id}"), None).await;
    assert_eq!((status, gone["error"].as_str()), (StatusCode::NOT_FOUND, Some("grid_not_found")));
    let (status, _) = call(&app, "GET", "/grids/..%2Fsecret", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn every_cell_of_a_grid_ends_with_its_work() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let (status, grid) = call(&app, "POST", "/grids", Some(two_by_two())).await;
    assert_eq!(status, StatusCode::OK, "{grid}");
    let done = until_done(&app, grid["id"].as_str().unwrap()).await;
    let cells = done["cells"].as_array().unwrap();
    assert!(cells.iter().all(|cell| cell["status"] == "done" && cell["work"].is_string()), "{done}");
    let seeds: Vec<&Value> = cells.iter().map(|cell| &cell["seed"]).collect();
    assert!(seeds.windows(2).all(|pair| pair[0] == pair[1]), "every cell shares the seed: {seeds:?}");
    let (_, work) = call(&app, "GET", &format!("/works/{}", cells[3]["work"].as_str().unwrap()), None).await;
    assert_eq!((work["recipe"]["steps"].as_u64(), work["recipe"]["prompt"].as_str()), (Some(3), Some("a blue fox")), "{work}");

    let id = grid["id"].as_str().unwrap();
    let response = app.clone().oneshot(local("GET", &format!("/grids/{id}/picture"), None)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let picture = image::load_from_memory(&bytes).unwrap();
    // two columns and two rows of 64-pixel works, the row labels beside them and the headers above
    assert!(picture.width() > 2 * 64 + 160 && picture.height() > 2 * 64, "{}x{}", picture.width(), picture.height());
    let (status, wrong) = call(&app, "GET", &format!("/grids/{id}/picture?page=1"), None).await;
    assert_eq!((status, wrong["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_page")));
    let (status, saved) = call(&app, "POST", &format!("/grids/{id}/picture"), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let kept = saved["work"]["id"].as_str().unwrap();
    let (_, kept) = call(&app, "GET", &format!("/works/{kept}"), None).await;
    assert_eq!((kept["width"].as_u64(), kept["recipe"]["grid"].as_str()), (Some(u64::from(picture.width())), Some(id)), "{kept}");
}
