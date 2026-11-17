use std::time::Duration;

use axum::http::header;
use tower::ServiceExt;

use super::*;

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

fn app(root: &std::path::Path) -> axum::Router {
    crate::build_router(AppState::new(root))
}

#[tokio::test]
async fn wildcards_are_created_found_read_imported_and_deleted_over_http() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, saved) = call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({ "name": "Colors", "values": ["red", "2::blue", "{pale|dark} green"] })))).await;
    assert_eq!((status, saved["name"].as_str(), saved["count"].as_u64(), saved["created"].as_bool()), (StatusCode::OK, Some("colors"), Some(3), Some(true)));
    let (_, listed) = call(&app, local("GET", "/prompts/wildcards?text=PALE", None)).await;
    assert_eq!((listed["total"].as_u64(), listed["wildcards"][0]["name"].as_str()), (Some(1), Some("colors")));
    let (_, one) = call(&app, local("GET", "/prompts/wildcards/one?name=colors", None)).await;
    assert_eq!(one["values"], json!(["red", "2::blue", "{pale|dark} green"]));

    let (status, refused) = call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({ "name": "../x", "values": ["a"] })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("wildcard_bad_name")));
    assert!(refused["detail"].as_str().is_some_and(|detail| !detail.is_empty()));
    let (status, refused) = call(&app, local("GET", "/prompts/wildcards/one?name=ghost", None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("wildcard_not_found")));
    let (status, refused) = call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({ "name": "x", "values": ["fine", "{open"] })))).await;
    assert_eq!((status, refused["error"].as_str(), refused["value_line"].as_u64()), (StatusCode::BAD_REQUEST, Some("wildcard_syntax"), Some(2)));
    let (status, _) = call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({ "name": "x", "values": ["a"], "extra": 1 })))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let from = root.path().join("from");
    std::fs::create_dir_all(&from).unwrap();
    std::fs::write(from.join("cats.txt"), "tabby\nsiamese\n").unwrap();
    std::fs::write(from.join("colors.yaml"), "colors:\n  - teal\n").unwrap();
    let (status, report) = call(&app, local("POST", "/prompts/wildcards/import", Some(json!({ "path": from, "conflict": "keep_both" })))).await;
    assert_eq!(status, StatusCode::OK, "{report}");
    assert_eq!((report["created"].as_array().unwrap().len(), report["renamed"][0]["to"].as_str()), (2, Some("colors-2")));
    let (status, refused) = call(&app, local("POST", "/prompts/wildcards/import", Some(json!({ "path": root.path().join("none") })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("import_not_found")));

    let (_, deleted) = call(&app, local("POST", "/prompts/wildcards/delete", Some(json!({ "names": ["cats", "colors-2", "ghost"] })))).await;
    assert_eq!(deleted["deleted"].as_array().unwrap().len(), 2);
    assert_eq!(deleted["missing"], json!(["ghost"]));
}

#[tokio::test]
async fn the_final_text_and_the_ways_of_a_prompt_are_answered_and_a_fault_says_where() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({ "name": "animal", "values": ["cat", "dog", "fox"] })))).await;
    let ask = json!({ "prompt": "a __animal__ {big|small} # note", "seed": 5 });
    let (status, first) = call(&app, local("POST", "/prompts/compose", Some(ask.clone()))).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let (_, again) = call(&app, local("POST", "/prompts/compose", Some(ask))).await;
    assert_eq!(first, again, "a seed makes one text");
    assert_eq!(first["template"], "a __animal__ {big|small}");
    let (_, fresh) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "a plain kite" })))).await;
    assert_eq!((fresh["prompt"].as_str(), fresh["template"].is_null(), fresh["seed"].is_u64()), (Some("a plain kite"), true, true));

    let (_, ways) = call(&app, local("POST", "/prompts/variants", Some(json!({ "prompt": "a __animal__ {big|small}", "first": 4 })))).await;
    assert_eq!((ways["total"].as_u64(), ways["capped"].as_bool()), (Some(6), Some(false)));
    assert_eq!(ways["variants"][0], json!({ "n": 1, "prompt": "a cat big" }));
    assert_eq!(ways["variants"].as_array().unwrap().len(), 4);
    let (_, drawn) = call(&app, local("POST", "/prompts/variants", Some(json!({ "prompt": "a __animal__", "mode": "random", "count": 5, "seed": 3 })))).await;
    assert_eq!((drawn["variants"].as_array().unwrap().len(), drawn["total"].as_u64()), (5, Some(3)));
    let (status, _) = call(&app, local("POST", "/prompts/variants", Some(json!({ "prompt": "x", "mode": "some" })))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, refused) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "ab\ncd {e|f" })))).await;
    assert_eq!((status, refused["error"].as_str(), refused["position"].as_u64(), refused["line"].as_u64(), refused["column"].as_u64()), (StatusCode::BAD_REQUEST, Some("prompt_unclosed"), Some(6), Some(2), Some(4)));
    let (status, refused) = call(&app, local("POST", "/tasks/plan", Some(json!({ "model": "mock", "prompt": "a {red|__missing__}" })))).await;
    assert_eq!((status, refused["error"].as_str(), refused["name"].as_str()), (StatusCode::BAD_REQUEST, Some("wildcard_unknown"), Some("missing")));
    let (status, refused) = call(&app, local("POST", "/tasks", Some(json!({ "model": "mock", "prompt": "x", "styles": ["nothing"] })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("style_not_found")));
    let (_, jobs) = call(&app, local("GET", "/jobs", None)).await;
    assert!(jobs.as_array().is_none_or(|jobs| jobs.is_empty()) || jobs["jobs"].as_array().is_none_or(|jobs| jobs.is_empty()), "{jobs}");

    let (_, random) = call(&app, local("GET", "/prompts/random?lang=fr&count=3", None)).await;
    assert_eq!((random["language"].as_str(), random["prompts"].as_array().unwrap().len(), random["syntax"].as_array().unwrap().len()), (Some("fr"), 3, 3));
    let (status, _) = call(&app, local("GET", "/prompts/random?lang=xx", None)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_style_is_made_liked_put_around_a_prompt_and_deleted_and_the_shipped_ones_stay() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (_, all) = call(&app, local("GET", "/prompts/styles", None)).await;
    assert_eq!(all["styles"].as_array().unwrap().len(), 18);
    let (status, made) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "Ink", "prompt": "ink drawing of {prompt}", "negative": "color", "params": { "steps": 2 } })))).await;
    assert_eq!(status, StatusCode::OK, "{made}");
    let id = made["id"].as_str().unwrap().to_string();
    let (_, text) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "a kite", "negative": "blur", "styles": [id], "seed": 1 })))).await;
    assert_eq!((text["prompt"].as_str(), text["negative"].as_str(), text["template"].as_str()), (Some("ink drawing of a kite"), Some("blur, color"), Some("a kite")));

    let (_, liked) = call(&app, local("PATCH", &format!("/prompts/styles/{id}"), Some(json!({ "favorite": true })))).await;
    assert_eq!(liked["favorite"], true);
    let (_, favorites) = call(&app, local("GET", "/prompts/styles?favorites=1", None)).await;
    assert_eq!(favorites["styles"].as_array().unwrap().len(), 1);
    let (status, refused) = call(&app, local("PATCH", "/prompts/styles/builtin-anime", Some(json!({ "name": "x" })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("style_builtin")));
    let (status, refused) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "ink", "prompt": "x" })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::CONFLICT, Some("style_name_taken")));
    let (status, refused) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "L", "prompt": "x", "loras": [{ "asset": "a" }] })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("style_loras_unsupported")));
    let (status, refused) = call(&app, local("GET", &format!("/prompts/styles/{id}/cover"), None)).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("no_cover")));

    let (status, _) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "From nothing", "prompt": "x", "from_work": "nothing" })))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (_, exported) = call(&app, local("GET", "/prompts/styles/export?format=json", None)).await;
    assert_eq!((exported["count"].as_u64(), exported["format"].as_str()), (Some(1), Some("json")));
    let (status, _) = call(&app, local("DELETE", &format!("/prompts/styles/{id}"), None)).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(&app, local("GET", &format!("/prompts/styles/{id}"), None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_preview_of_a_style_is_rendered_by_the_normal_path_and_becomes_its_cover() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, started) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(json!({ "model": "mock", "width": 64, "height": 64, "steps": 2, "seed": 4 })))).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["task"]["recipe"]["styles"], json!(["builtin-anime"]));
    assert!(started["task"]["recipe"]["prompt"].as_str().unwrap().contains("lighthouse"));
    let mut covered = false;
    for _ in 0..400 {
        let (_, style) = call(&app, local("GET", "/prompts/styles/builtin-anime", None)).await;
        if style["has_cover"] == true {
            assert!(style.get("preview_job").is_none());
            assert_eq!(style["cover"]["model"], "mock");
            assert!(style["cover"]["subject"].as_str().unwrap().contains("lighthouse"));
            covered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(covered, "the cover was not kept");
    let response = app.clone().oneshot(local("GET", "/prompts/styles/builtin-anime/cover", None)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert!(image::load_from_memory(&bytes).is_ok(), "the cover is a picture");

    let (status, refused) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(json!({ "model": "nothing" })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_model")));
    let (status, _) = call(&app, local("POST", "/prompts/styles/ghost/preview", Some(json!({ "model": "mock" })))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
