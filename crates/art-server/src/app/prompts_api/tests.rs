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
    assert_eq!(first["style_ranges"], json!({ "prompt": [], "negative": [] }));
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
    assert!(refused.get("style_ranges").is_none());
    let (status, refused) = call(&app, local("POST", "/tasks/plan", Some(json!({ "model": "mock", "prompt": "a {red|__missing__}" })))).await;
    assert_eq!((status, refused["error"].as_str(), refused["name"].as_str()), (StatusCode::BAD_REQUEST, Some("wildcard_unknown"), Some("missing")));
    let (status, refused) = call(&app, local("POST", "/tasks", Some(json!({ "model": "mock", "prompt": "x", "styles": ["nothing"] })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("style_not_found")));
    let (_, jobs) = call(&app, local("GET", "/jobs", None)).await;
    assert_eq!(jobs["jobs"].as_array().map(Vec::len), Some(0), "{jobs}");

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
    assert_eq!(text["style_ranges"], json!({ "prompt": [[0, 14]], "negative": [[6, 11]] }));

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
async fn compose_marks_expanded_style_words_by_their_utf16_origin() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, ink) = call(&app, local("POST", "/prompts/styles", Some(json!({
        "name": "Ink suffix", "prompt": "{prompt}, ink", "negative": "{prompt}, blur"
    })))).await;
    assert_eq!(status, StatusCode::OK, "{ink}");
    let request = json!({ "prompt": "😀 ink", "negative": "blur", "styles": [ink["id"]], "seed": 41 });
    let (status, text) = call(&app, local("POST", "/prompts/compose", Some(request.clone()))).await;
    assert_eq!(status, StatusCode::OK, "{text}");
    assert_eq!(text, json!({
        "seed": 41, "prompt": "😀 ink, ink", "negative": "blur, blur", "template": "😀 ink",
        "style_ranges": { "prompt": [[8, 11]], "negative": [[6, 10]] }
    }));
    let (status, answer) = call(&app, local("POST", "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "prompt_compose", "arguments": request }
    })))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    let composed: Value = serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(composed, text);

    let (status, wildcard) = call(&app, local("PUT", "/prompts/wildcards/one", Some(json!({
        "name": "accent", "values": ["${t}彩"]
    })))).await;
    assert_eq!(status, StatusCode::OK, "{wildcard}");
    let (status, style) = call(&app, local("POST", "/prompts/styles", Some(json!({
        "name": "Dynamic", "prompt": "{prompt}, ${tone={𝄞墨|𝄢彩}}${tone}\t\r\n__accent(t=光)__, {prompt}",
        "negative": "{prompt}, , __accent(t=暗)__"
    })))).await;
    assert_eq!(status, StatusCode::OK, "{style}");
    let request = json!({
        "prompt": "𝄞ink # note", "negative": "ぼけ𝄞", "styles": [style["id"]]
    });
    for (seed, tone) in [(41, "𝄞墨"), (42, "𝄢彩")] {
        let mut request = request.clone();
        request["seed"] = json!(seed);
        let (status, text) = call(&app, local("POST", "/prompts/compose", Some(request))).await;
        assert_eq!(status, StatusCode::OK, "{text}");
        assert_eq!(text, json!({
            "seed": seed, "prompt": format!("𝄞ink, {tone}\n光彩, 𝄞ink"), "negative": "ぼけ𝄞, 暗彩",
            "template": "𝄞ink", "style_ranges": { "prompt": [[7, 13]], "negative": [[6, 8]] }
        }));
    }

    let path = root.path().join("data/prompts/styles.json");
    let mut stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let stored_style = stored["styles"].as_array_mut().unwrap().iter_mut()
        .find(|stored_style| stored_style["id"] == style["id"]).unwrap();
    stored_style["prompt"] = json!("{prompt}, {open");
    std::fs::write(path, serde_json::to_vec(&stored).unwrap()).unwrap();
    let (status, refused) = call(&app, local("POST", "/prompts/compose", Some(request))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
    assert_eq!(refused["error"], "style_syntax");
    assert_eq!(refused["inner"]["code"], "prompt_unclosed");
    for field in ["prompt", "negative", "template", "style_ranges"] {
        assert!(refused.get(field).is_none(), "{refused}");
    }
}

#[tokio::test]
async fn style_update_notices_distinguish_metadata_from_composition() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, style) = call(&app, local("POST", "/prompts/styles", Some(json!({
        "name": "Ink", "prompt": "{prompt}, ink", "negative": "blur",
        "params": { "steps": 20, "guidance": 3 }
    })))).await;
    assert_eq!(status, StatusCode::OK, "{style}");
    let id = style["id"].as_str().unwrap();
    let route = format!("/prompts/styles/{id}");
    let request = json!({ "prompt": "ink", "styles": [id], "seed": 41 });
    let (status, before) = call(&app, local("POST", "/prompts/compose", Some(request.clone()))).await;
    assert_eq!(status, StatusCode::OK, "{before}");
    assert_eq!(before["style_ranges"]["prompt"], json!([[5, 8]]));

    let mut events = crate::app::subscribe_events();
    let (status, renamed) = call(&app, local("PATCH", &route, Some(json!({
        "name": "Ink renamed", "prompt": " {prompt}, ink ", "negative": "blur",
        "params": { "steps": 20, "guidance": 3 }
    })))).await;
    assert_eq!(status, StatusCode::OK, "{renamed}");
    assert_eq!(renamed["name"], "Ink renamed");
    assert_eq!(renamed["prompt"], style["prompt"]);
    assert!(renamed.get("composition").is_none(), "{renamed}");

    for params in [json!({ "steps": 25, "guidance": 3.0 }), json!({ "steps": 25, "guidance": 1 })] {
        let (status, updated) = call(&app, local("PATCH", &route, Some(json!({ "params": params })))).await;
        assert_eq!(status, StatusCode::OK, "{updated}");
    }
    let (status, edited) = call(&app, local("PATCH", &route, Some(json!({ "prompt": "ink, {prompt}" })))).await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    let (status, after) = call(&app, local("POST", "/prompts/compose", Some(request))).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    assert_eq!(after["prompt"], before["prompt"]);
    assert_eq!(after["style_ranges"]["prompt"], json!([[0, 3]]));

    let builtin = "builtin-ink-drawing";
    let (status, liked) = call(&app, local("POST", "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "style_update", "arguments": { "id": builtin, "favorite": true } }
    })))).await;
    assert_eq!(status, StatusCode::OK, "{liked}");
    let liked: Value = serde_json::from_str(liked["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(liked["id"], builtin);
    assert_eq!(liked["builtin"], true);
    assert_eq!(liked["favorite"], true);

    let mut custom_notices = Vec::new();
    let mut builtin_notices = Vec::new();
    while let Ok(event) = events.try_recv() {
        let event: Value = serde_json::from_str(&event).unwrap();
        if event["changed"] == "styles" && event["style"] == id {
            custom_notices.push(event["composition"].clone());
        }
        if event["changed"] == "styles" && event["style"] == builtin && event.get("preview").is_none() {
            builtin_notices.push(event["composition"].clone());
        }
    }
    assert_eq!(custom_notices, vec![json!(false), json!(false), json!(true), json!(true)]);
    assert_eq!(builtin_notices, vec![json!(false)]);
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
    let (_, listed) = call(&app, local("GET", "/works", None)).await;
    assert_eq!(listed["works"], json!([]), "a style preview is not in the person's library list: {listed}");
    let (_, listed) = call(&app, local("GET", "/works?purpose=all", None)).await;
    assert_eq!((listed["works"].as_array().map(Vec::len), listed["works"][0]["purpose"].as_str()), (Some(1), Some("style_preview")), "{listed}");
    let (status, _) = call(&app, local("GET", "/works?purpose=x", None)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, refused) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(json!({ "model": "nothing" })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_model")));
    let (status, _) = call(&app, local("POST", "/prompts/styles/ghost/preview", Some(json!({ "model": "mock" })))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

fn app_without_negative(root: &std::path::Path) -> axum::Router {
    let mut state = AppState::new(root);
    state.engines = std::sync::Arc::new(crate::engines::Engines::bare_with(crate::engines::testing::without_negative()));
    crate::build_router(state)
}

async fn work_of_job(app: &axum::Router, job: &str) -> String {
    for _ in 0..400 {
        let (_, snapshot) = call(app, local("GET", &format!("/jobs/{job}"), None)).await;
        if snapshot["status"] == "done" {
            return snapshot["result"]["work"].as_str().unwrap().to_string();
        }
        assert!(!matches!(snapshot["status"].as_str(), Some("error" | "cancelled")), "{snapshot}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("job {job} did not end");
}

#[tokio::test]
async fn compose_variants_and_task_use_the_same_effective_guidance_for_negatives() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let mut style_ids = Vec::new();
    for (name, cfg) in [("Single", 1.0), ("Double", 2.0)] {
        let (status, style) = call(&app, local("POST", "/prompts/styles", Some(json!({
            "name": name, "prompt": "{prompt}", "negative": name, "params": { "guidance": cfg }
        })))).await;
        assert_eq!(status, StatusCode::OK, "{style}");
        style_ids.push(style["id"].as_str().unwrap().to_owned());
    }
    let single = &style_ids[0];
    let double = &style_ids[1];
    for (styles, override_cfg, dropped) in [
        (vec![double, single], None, true),
        (vec![single, double], None, false),
        (vec![single], Some(2.0), false),
        (vec![double], Some(1.0), true),
        (vec![], Some(1.0), true),
        (vec![], Some(2.0), false),
    ] {
        let body = json!({ "model": "mock", "prompt": "bird", "negative": "motion blur", "styles": styles, "guidance": override_cfg, "seed": 1 });
        let expected = if dropped && !styles.is_empty() { json!(styles) } else { Value::Null };
        let (status, composed) = call(&app, local("POST", "/prompts/compose", Some(body.clone()))).await;
        assert_eq!(status, StatusCode::OK, "{composed}");
        assert_eq!(composed["negative_dropped"], expected);
        if dropped {
            assert!(composed["negative"].is_null(), "{composed}");
            assert_eq!(composed["style_ranges"]["negative"], json!([]));
        } else {
            assert!(composed["negative"].as_str().unwrap().contains("motion blur"), "{composed}");
        }
        for mode in ["all", "random"] {
            let mut query = body.clone();
            query["mode"] = json!(mode);
            let (status, variants) = call(&app, local("POST", "/prompts/variants", Some(query))).await;
            assert_eq!(status, StatusCode::OK, "{variants}");
            assert_eq!(variants["negative_dropped"], expected);
            assert_eq!(variants["variants"][0]["negative"], composed["negative"]);
        }
        let mut task_body = body;
        task_body["width"] = json!(64);
        task_body["height"] = json!(64);
        task_body["steps"] = json!(1);
        if dropped {
            for path in ["/tasks/plan", "/tasks"] {
                let (status, refusal) = call(&app, local("POST", path, Some(task_body.clone()))).await;
                assert_eq!(status, StatusCode::BAD_REQUEST, "{refusal}");
                assert_eq!(refusal["error"], "unsupported");
                assert_eq!(refusal["feature"], "negative_prompt_at_cfg_one");
            }
            task_body["negative"] = json!(" \t\n");
        }
        let (status, task) = call(&app, local("POST", "/tasks", Some(task_body))).await;
        assert_eq!(status, StatusCode::OK, "{task}");
        assert_eq!(task["negative_dropped"], expected);
        let work = work_of_job(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
        let (status, kept) = call(&app, local("GET", &format!("/works/{work}"), None)).await;
        assert_eq!(status, StatusCode::OK, "{kept}");
        assert_eq!(kept["recipe"]["negative"], composed["negative"]);
    }
}

#[tokio::test]
async fn the_composed_length_sample_uses_the_text_that_is_sent_for_a_picture() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, style) = call(&app, local("POST", "/prompts/styles", Some(json!({
        "name": "Ink", "prompt": "ink {prompt}"
    })))).await;
    assert_eq!(status, StatusCode::OK, "{style}");
    let (status, plain) = call(&app, local("POST", "/prompts/compose", Some(json!({
        "model": "mock", "prompt": "kite # private note", "seed": 3
    })))).await;
    assert_eq!(status, StatusCode::OK, "{plain}");
    assert_eq!(plain["prompt"], "kite");

    // The form already inserts the enabled LoRA's trigger into the submitted prompt.
    let mut recipe = json!({ "model": "mock", "prompt": "kite, iris # private note", "styles": [style["id"]], "seed": 3 });
    let (status, composed) = call(&app, local("POST", "/prompts/compose", Some(recipe.clone()))).await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["prompt"], "ink kite, iris");

    recipe["width"] = json!(64);
    recipe["height"] = json!(64);
    recipe["steps"] = json!(1);
    let (status, task) = call(&app, local("POST", "/tasks", Some(recipe))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    let work = work_of_job(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
    let (status, kept) = call(&app, local("GET", &format!("/works/{work}"), None)).await;
    assert_eq!(status, StatusCode::OK, "{kept}");
    assert_eq!(kept["recipe"]["prompt"], composed["prompt"]);
}

fn recipe_from_image_and_sidecar(library: &crate::library::Library, work: &str) -> Value {
    let image = library.image(work).unwrap();
    let sidecar = std::fs::read(image.with_extension("json")).unwrap();
    let kept: Value = serde_json::from_slice(&sidecar).unwrap();

    let file = std::io::BufReader::new(std::fs::File::open(image).unwrap());
    let (_, _, embedded) = art_media::read_master(file,Some(work)).unwrap();
    assert_eq!(embedded["recipe"], kept["recipe"]);
    kept["recipe"].clone()
}

#[tokio::test]
async fn loopback_prompt_comments_are_absent_from_saved_and_replayed_recipes() {
    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::bare()));
    let source = state.library.add(crate::library::tests::new_work("source", 7)).unwrap().id;
    let app = crate::build_router(state.clone());
    let (status, task) = call(&app, local("POST", "/tasks", Some(json!({
        "model": "mock", "operation": "refine", "source": { "work": source, "strength": 0.5 },
        "prompt": "a red kite # private inline note\n// private line note",
        "width": 64, "height": 64, "steps": 1, "seed": 41, "loopback_count": 2
    })))).await;
    assert_eq!(status, StatusCode::OK, "{task}");

    let task_id = task["id"].as_str().unwrap();
    let (status, repeated) = call(&app, local("POST", &format!("/tasks/{task_id}/repeat"), None)).await;
    assert_eq!(status, StatusCode::OK, "{repeated}");
    assert_ne!(task["id"], repeated["id"]);
    for task in [task, repeated] {
        let units = task["units"].as_array().unwrap();
        assert_eq!(units.len(), 2);
        for unit in units {
            let work = work_of_job(&app, unit["job_id"].as_str().unwrap()).await;
            let recipe = recipe_from_image_and_sidecar(&state.library, &work);
            assert_eq!(recipe["template"], "a red kite");
            assert_eq!(recipe["prompt"], "a red kite");
        }
    }
}

#[tokio::test]
async fn replaying_a_resolved_recipe_refuses_its_negative_at_cfg_one_without_changing_the_source() {
    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::bare()));
    let app = crate::build_router(state.clone());
    let clean_template = r"a {red|blue} bird \#1 in C# at https://example.org/a#b";
    let recipe = json!({
        "model": "mock", "prompt": "a red bird #1 in C# at https://example.org/a#b",
        "template": format!("{clean_template} // private note"),
        "negative": "motion blur // literal", "guidance": 2, "seed": 1, "width": 64, "height": 64, "steps": 1
    });
    let (status, task) = call(&app, local("POST", "/tasks", Some(recipe.clone()))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    assert_eq!(task["recipe"]["template"], clean_template);
    assert_eq!(task["recipe"]["prompt"], recipe["prompt"]);
    assert_eq!(task["recipe"]["negative"], recipe["negative"]);

    let task_id = task["id"].as_str().unwrap();
    let task_url = format!("/tasks/{task_id}");
    let (status, saved) = call(&app, local("GET", &task_url, None)).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["recipe"], task["recipe"]);
    let batch_path = root.path().join("data").join("tasks").join(task_id).join("batch.json");
    let batch: Value = serde_json::from_slice(&std::fs::read(batch_path).unwrap()).unwrap();
    assert_eq!(batch["recipe"], task["recipe"]);

    let source = work_of_job(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
    let source_url = format!("/works/{source}");
    let (status, original) = call(&app, local("GET", &source_url, None)).await;
    assert_eq!(status, StatusCode::OK, "{original}");
    assert_eq!(original["recipe"]["prompt"], recipe["prompt"]);
    assert_eq!(original["recipe"]["negative"], recipe["negative"]);
    assert_eq!(original["recipe"]["template"], clean_template);
    assert_eq!(recipe_from_image_and_sidecar(&state.library, &source), original["recipe"]);

    let (status, repeated) = call(&app, local("POST", &format!("{task_url}/repeat"), None)).await;
    assert_eq!(status, StatusCode::OK, "{repeated}");
    assert_ne!(task["id"], repeated["id"]);
    assert_eq!(repeated["recipe"], task["recipe"]);
    let work = work_of_job(&app, repeated["units"][0]["job_id"].as_str().unwrap()).await;
    assert_eq!(recipe_from_image_and_sidecar(&state.library, &work), original["recipe"]);

    let mut replay = original["recipe"].clone();
    replay["guidance"] = json!(1.0);
    for path in ["/tasks/plan", "/tasks"] {
        let (status, refusal) = call(&app, local("POST", path, Some(replay.clone()))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{refusal}");
        assert_eq!(refusal["error"], "unsupported");
        assert_eq!(refusal["feature"], "negative_prompt_at_cfg_one");
    }

    let (status, source_after) = call(&app, local("GET", &source_url, None)).await;
    assert_eq!(status, StatusCode::OK, "{source_after}");
    assert_eq!(source_after["recipe"], original["recipe"]);
}

#[tokio::test]
async fn image_create_refuses_explicit_avoid_at_cfg_one_without_queuing() {
    const CHILD: &str = "ART_TEST_IMAGE_CREATE_CFG_ONE_CHILD";
    if std::env::var(CHILD).as_deref() != Ok("1") {
        // The MCP tool router is installed once per process.
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "app::prompts_api::tests::image_create_refuses_explicit_avoid_at_cfg_one_without_queuing"])
            .env(CHILD, "1");
        let output = dub_core::proc::output(&mut command).unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
        assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::bare()));
    let app = crate::build_router(state.clone());
    let args = json!({ "model": "mock", "prompt": "bird", "negative": "blur", "guidance": 1 });
    let (status, rest) = call(&app, local("POST", "/tasks", Some(args.clone()))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{rest}");
    assert_eq!(rest["error"], "unsupported");
    assert_eq!(rest["feature"], "negative_prompt_at_cfg_one");

    let (status, answer) = call(&app, local("POST", "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "image_create", "arguments": args }
    })))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["result"]["isError"], true, "{answer}");
    let refusal: Value = serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(refusal, rest);
    assert!(state.jobs.list(None).await.is_empty());
}

#[tokio::test]
async fn every_shipped_style_works_on_a_model_without_a_negative_prompt_in_compose_task_and_preview() {
    let root = tempfile::tempdir().unwrap();
    let app = app_without_negative(root.path());
    let plain = crate::engines::testing::MODEL;
    let (_, all) = call(&app, local("GET", "/prompts/styles", None)).await;
    let ids: Vec<String> = all["styles"].as_array().unwrap().iter().map(|style| style["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(ids.len(), 18);
    for id in &ids {
        let (status, text) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "a kite", "styles": [id], "model": plain, "seed": 1 })))).await;
        assert_eq!(status, StatusCode::OK, "{id}: {text}");
        assert!(text["negative"].is_null(), "{id}: {text}");
        assert_eq!(text["negative_dropped"], json!([id]), "{id}: the answer names the style that lost its negative part");
        let (_, plan) = call(&app, local("POST", "/tasks/plan", Some(json!({ "model": plain, "prompt": "a kite", "styles": [id] })))).await;
        assert_eq!(plan["negative_dropped"], json!([id]), "{id}: {plan}");
    }
    let (_, with) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "a kite", "styles": ["builtin-anime"], "model": "mock", "seed": 1 })))).await;
    assert!(with["negative"].as_str().is_some_and(|text| !text.is_empty()) && with.get("negative_dropped").is_none(), "{with}");
    let (status, refused) = call(&app, local("POST", "/prompts/compose", Some(json!({ "prompt": "a kite", "model": "nothing" })))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::NOT_FOUND, Some("unknown_model")));

    let (status, task) = call(&app, local("POST", "/tasks", Some(json!({ "model": plain, "prompt": "a kite", "styles": ["builtin-anime"], "width": 64, "height": 64, "steps": 2 })))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    assert_eq!(task["negative_dropped"], json!(["builtin-anime"]));
    work_of_job(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
    for guidance in [1, 2] {
        let (status, refused) = call(&app, local("POST", "/tasks", Some(json!({ "model": plain, "prompt": "a kite", "negative": "blur", "guidance": guidance })))).await;
        assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("unsupported")), "a typed negative is still refused at CFG {guidance}");
    }

    let (status, started) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(json!({ "model": plain, "width": 64, "height": 64, "steps": 2, "seed": 4 })))).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["task"]["negative_dropped"], json!(["builtin-anime"]));
    let mut covered = None;
    for _ in 0..400 {
        let (_, style) = call(&app, local("GET", "/prompts/styles/builtin-anime", None)).await;
        assert!(style.get("preview_error").is_none(), "{style}");
        if style["has_cover"] == true {
            covered = Some(style);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(covered.expect("the cover was not kept")["cover"]["model"], plain);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_preview_that_ends_badly_leaves_its_job_code_and_detail_on_the_style_and_an_older_job_does_not_wipe_a_newer_one() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let slow = json!({ "model": "mock", "width": 64, "height": 64, "steps": 400 });
    let (_, first) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(slow.clone()))).await;
    let first_job = first["task"]["units"][0]["job_id"].as_str().unwrap().to_string();
    let (_, second) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(slow))).await;
    let second_job = second["task"]["units"][0]["job_id"].as_str().unwrap().to_string();
    assert_ne!(first_job, second_job);
    let (status, snapshot) = call(&app, local("GET", &format!("/jobs/{first_job}"), None)).await;
    assert_eq!((status, snapshot["info"]["purpose"].as_str()), (StatusCode::OK, Some("style_preview")), "a running preview is marked in the job lists: {snapshot}");

    call(&app, local("POST", &format!("/jobs/{first_job}/cancel"), None)).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, style) = call(&app, local("GET", "/prompts/styles/builtin-anime", None)).await;
    assert_eq!(style["preview_job"], json!(second_job), "the older job's end does not clear the newer one: {style}");
    assert!(style.get("preview_error").is_none(), "{style}");

    call(&app, local("POST", &format!("/jobs/{second_job}/cancel"), None)).await;
    let mut ended = None;
    for _ in 0..400 {
        let (_, style) = call(&app, local("GET", "/prompts/styles/builtin-anime", None)).await;
        if style.get("preview_job").is_none() {
            ended = Some(style);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let style = ended.expect("the preview never ended");
    assert_eq!((style["has_cover"].as_bool(), style["preview_error"]["job"].as_str(), style["preview_error"]["code"].as_str()), (Some(false), Some(second_job.as_str()), Some("style_preview_cancelled")), "{style}");
    assert!(style["preview_error"]["detail"].as_str().is_some_and(|detail| detail.contains("cancelled")), "{style}");

    let (_, third) = call(&app, local("POST", "/prompts/styles/builtin-anime/preview", Some(json!({ "model": "mock", "width": 64, "height": 64, "steps": 2 })))).await;
    assert!(third["task"]["units"][0]["job_id"].is_string());
    let (_, started) = call(&app, local("GET", "/prompts/styles/builtin-anime", None)).await;
    assert!(started.get("preview_error").is_none(), "a new preview forgets the old failure: {started}");
}

#[tokio::test]
async fn a_style_made_from_a_work_takes_its_text_negative_and_settings_and_the_body_wins() {
    let root = tempfile::tempdir().unwrap();
    let app = app(root.path());
    let (status, task) = call(&app, local("POST", "/tasks", Some(json!({ "model": "mock", "prompt": "a red kite", "negative": "blur", "width": 64, "height": 96, "steps": 3, "seed": 9 })))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    let work = work_of_job(&app, task["units"][0]["job_id"].as_str().unwrap()).await;

    let (status, made) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "From work", "from_work": work })))).await;
    assert_eq!(status, StatusCode::OK, "{made}");
    assert_eq!((made["prompt"].as_str(), made["negative"].as_str()), (Some("a red kite"), Some("blur")));
    assert_eq!((made["params"]["width"].as_u64(), made["params"]["height"].as_u64(), made["params"]["steps"].as_u64()), (Some(64), Some(96), Some(3)));

    let (status, over) = call(&app, local("POST", "/prompts/styles", Some(json!({ "name": "Over", "from_work": work, "prompt": "a blue ship, {prompt}", "negative": "noise", "params": { "steps": 5 } })))).await;
    assert_eq!(status, StatusCode::OK, "{over}");
    assert_eq!((over["prompt"].as_str(), over["negative"].as_str()), (Some("a blue ship, {prompt}"), Some("noise")));
    assert_eq!((over["params"]["steps"].as_u64(), over["params"]["width"].as_u64()), (Some(5), Some(64)), "a setting of the body wins, the others come from the work");
    let (_, stored) = call(&app, local("GET", &format!("/prompts/styles/{}", made["id"].as_str().unwrap()), None)).await;
    assert_eq!(stored["prompt"], "a red kite");
}

#[tokio::test]
async fn dice_uses_local_examples_without_overwriting_replacements() {
    let root = tempfile::tempdir().unwrap();
    let router = app(root.path());
    let path = root.path().join("prompts/examples.txt");
    let request = || local("GET", "/prompts/examples", None);
    let (status, body) = call(&router, request()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["path"], "prompts/examples.txt");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), BUNDLED_EXAMPLES);
    assert_eq!(body["prompts"].as_array().unwrap().len(), 200);
    let replacement = "\u{feff} Жук в саду \r\n# comment\r\n\r\nAnother example\nЖук в саду\n";
    std::fs::write(&path, replacement).unwrap();
    assert_eq!(call(&router, request()).await.1["prompts"], json!(["Жук в саду", "Another example"]));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), replacement);
    std::fs::write(&path, "").unwrap();
    assert_eq!(call(&router, request()).await.1["prompts"], json!([]));
    assert_eq!(std::fs::metadata(&path).unwrap().len(), 0);
}
