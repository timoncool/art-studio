use art_engine_api::Pixels;
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request},
    Router,
};
use tower::ServiceExt;

use super::*;

async fn request(router: &Router, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Vec<u8>) {
    let request = Request::builder().method(method).uri(path)
        .header(header::HOST, "127.0.0.1:8798").header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string()))).unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    (response.status(), to_bytes(response.into_body(), 1 << 20).await.unwrap().to_vec())
}

async fn post(router: &Router, path: &str, body: Value, status: StatusCode) -> Value {
    let (actual, bytes) = request(router, Method::POST, path, Some(body)).await;
    assert_eq!(actual, status, "{path}: {}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn http_and_mcp_queue_text_without_editing_the_source_or_project() {
    const CHILD: &str = "ART_TEST_TEXT_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::text_mask_api::tests::http_and_mcp_queue_text_without_editing_the_source_or_project", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(crate::engines::Engines::bare()));
    let router = crate::build_router(state.clone());
    let _language = crate::i18n::test_language("en");
    let text = json!({
        "width": 128, "height": 128, "text": "Жук\nДа", "x": -4, "y": -3, "box_width": 112,
        "font": { "family": "Onest" }, "size": 25, "align": "center"
    });
    let rendered = post(&router, "/text/mask", text.clone(), StatusCode::OK).await;
    assert_eq!(rendered, post(&router, "/text/mask", text.clone(), StatusCode::OK).await);
    assert_eq!((rendered["width"].as_u64(), rendered["height"].as_u64()), (Some(128), Some(128)));
    let mask_id = rendered["input_id"].as_str().unwrap();
    let (status, png) = request(&router, Method::GET, &format!("/inputs/{mask_id}"), None).await;
    assert_eq!(status, StatusCode::OK);
    let mask = image::load_from_memory(&png).unwrap();
    assert_eq!(mask.color(), image::ColorType::L8);
    let mask = mask.into_luma8().into_raw();
    assert_eq!(mask[128 * 128 - 1], 0);
    assert!(mask.iter().any(|coverage| (1..255).contains(coverage)));
    assert!(mask.contains(&255));

    for (field, value, code, words) in [
        ("font", json!({"family": "Not Onest"}), "text_mask_font_missing", "Choose an installed font"),
        ("text", json!(" "), "text_mask_empty", "no visible pixels"),
        ("x", json!(2000), "text_mask_empty", "no visible pixels"),
        ("wider_px", json!(129), "text_mask_invalid", "settings are invalid"),
        ("unknown", json!(true), "text_mask_invalid", "settings are invalid"),
    ] {
        let mut wrong = text.clone();
        wrong[field] = value;
        let error = post(&router, "/text/mask", wrong, StatusCode::BAD_REQUEST).await;
        assert_eq!(error["error"], code);
        assert!(error["detail"].as_str().unwrap().contains(words), "{error}");
    }

    let project = state.projects.create(Some("Text test")).unwrap().id;
    let project_file = state.workspace.join(&project).join("project.json");
    let original_project = std::fs::read(&project_file).unwrap();
    let mut work = library::tests::new_work("source", 7);
    let mut original = Pixels::filled(128, 128, 4, 64);
    let (original_pixels, _) = original.data.as_chunks_mut::<4>();
    for (index, pixel) in original_pixels.iter_mut().enumerate() {
        let alpha = if index % 2 == 0 { 0 } else { 255 };
        pixel.copy_from_slice(&[32, 64, 96, alpha]);
    }
    work.image = original.clone();
    let source = state.library.add(work).unwrap().id;
    let source_file = state.library.image(&source).unwrap();
    let original_file = std::fs::read(&source_file).unwrap();

    let body = json!({
        "source_work": source, "pid": project, "text_layer_id": "title-layer_1", "text": text,
        "options": { "model": "mock", "prompt": "painted lettering", "steps": 2, "strength": 0, "seed": 123 }
    });
    let placement = json!({"insert": "above", "layer_id": "title-layer_1", "hide_on_accept": true});
    {
        let _active = TEXT_PREPARATION.try_acquire().unwrap();
        for (route, payload) in [
            ("/text/mask", text.clone()),
            ("/text/refine", body.clone()),
            ("/text/redraw", body.clone()),
        ] {
            let answer = post(&router, route, payload, StatusCode::SERVICE_UNAVAILABLE).await;
            assert_eq!(answer["error"], "text_mask_busy");
        }
    }
    for route in ["/text/refine", "/text/redraw"] {
        let mut wrong = body.clone();
        wrong["text"]["font"]["family"] = json!("Not Onest");
        let error = post(&router, route, wrong, StatusCode::BAD_REQUEST).await;
        assert_eq!(error["error"], "text_mask_font_missing");
        for (path, value, status, code) in [
            ("source_work", json!("no-such-work"), StatusCode::NOT_FOUND, "work_not_found"),
            ("pid", json!(crate::platform::ids::new_id()), StatusCode::NOT_FOUND, "project_not_found"),
            ("text_layer_id", json!("../layer"), StatusCode::BAD_REQUEST, "text_mask_invalid"),
        ] {
            let mut wrong = body.clone();
            wrong[path] = value;
            let error = post(&router, route, wrong, status).await;
            assert_eq!(error["error"], code);
        }
        let mut mismatched = body.clone();
        mismatched["text"]["width"] = json!(127);
        let error = post(&router, route, mismatched, StatusCode::BAD_REQUEST).await;
        assert_eq!(error["error"], "text_mask_invalid");
    }
    let mut invalid_guidance = body.clone();
    invalid_guidance["options"]["guidance"] = json!(1e50);
    let error = post(&router, "/text/refine", invalid_guidance, StatusCode::BAD_REQUEST).await;
    assert_eq!(error["error"], "text_mask_invalid");

    for (field, value, status, code) in [
        ("model", json!("missing-model"), StatusCode::NOT_FOUND, "unknown_model"),
        ("prompt", json!("__missing_wildcard__"), StatusCode::BAD_REQUEST, "wildcard_unknown"),
    ] {
        let mut wrong = body.clone();
        wrong["options"][field] = value;
        let error = post(&router, "/text/refine", wrong, status).await;
        assert_eq!(error["error"], code);
    }
    let mut odd = library::tests::new_work("odd dimensions", 7);
    odd.image = Pixels::filled(129, 128, 3, 64);
    let mut geometry = body.clone();
    geometry["source_work"] = json!(state.library.add(odd).unwrap().id);
    geometry["text"]["width"] = json!(129);
    let error = post(&router, "/text/refine", geometry, StatusCode::BAD_REQUEST).await;
    assert_eq!(error["error"], "geometry_refused");

    let mut thin = body.clone();
    thin["text"]["text"] = json!("I");
    thin["text"]["size"] = json!(6);
    thin["options"]["strength"] = json!(0.5);
    thin["area"] = json!({"expansion": 0, "blend": 0, "softness": 0, "context": "whole"});
    let error = post(&router, "/text/redraw", thin, StatusCode::BAD_REQUEST).await;
    assert_eq!(error["error"], "text_redraw_no_coverage");
    assert_eq!(std::fs::read_dir(root.path().join("data/inputs")).unwrap().count(), 1);
    assert!(state.jobs.list(None).await.is_empty());

    let refine = post(&router, "/text/refine", body.clone(), StatusCode::ACCEPTED).await;
    assert_eq!(refine["placement"], placement);
    assert_eq!(refine["units"].as_array().unwrap().len(), 1);
    let refined = state.jobs.wait(refine["units"][0]["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(refined["status"], "done", "{refined}");
    let refined = state.library.get(refined["result"]["work"].as_str().unwrap()).unwrap().work;
    assert_ne!(refined.id, source);
    assert_eq!(refined.task.as_deref(), refine["task"].as_str());
    assert_eq!(refined.project.as_deref(), Some(project.as_str()));
    assert_eq!(refined.parent.unwrap().work, source);
    assert_eq!(refined.recipe["model"], "mock");
    assert_eq!(refined.recipe["operation"], "refine");
    assert_eq!(refined.recipe["source"]["of"], source);
    assert_eq!(refined.recipe["source"]["strength"], 0.0);
    assert_eq!(refined.recipe["steps"], 2);
    assert!(refined.recipe.get("mask").is_none());
    let guide_id = refined.recipe["source"]["input"].as_str().unwrap();
    assert_ne!(guide_id, mask_id);
    let guide_path = state.library.input(guide_id).unwrap();
    assert_eq!(image::open(&guide_path).unwrap().color(), image::ColorType::Rgb8);
    let guide = library::read_pixels(&guide_path, 3).unwrap();
    assert!(mask.iter().step_by(2).any(|coverage| (1..255).contains(coverage)),
        "the guide test must include partially covered, fully transparent source pixels");
    let (guide_pixels, _) = guide.data.as_chunks::<3>();
    for (rgb, &coverage) in guide_pixels.iter().zip(&mask) {
        for (&channel, source) in rgb.iter().zip([32u32, 64, 96]) {
            let expected = source + (255 - source) * u32::from(coverage) / 255;
            assert!(u32::from(channel).abs_diff(expected) <= 1, "{rgb:?}, {coverage}");
        }
    }
    assert_eq!(state.library.pixels(&refined.id).unwrap(), guide);

    let mut args = body;
    args["options"]["strength"] = json!(1);
    args["area"] = json!({"expansion": 0, "blend": 0, "context": "whole"});
    let rpc = post(&router, "/mcp", json!({
        "jsonrpc": "2.0", "id": 7, "method": "tools/call",
        "params": { "name": "text_redraw", "arguments": args }
    }), StatusCode::OK).await;
    assert_eq!(rpc["result"]["isError"], false, "{rpc}");
    let redraw = &rpc["result"]["structuredContent"];
    assert_eq!(redraw["placement"], placement);
    let redrawn = state.jobs.wait(redraw["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(redrawn["status"], "done", "{redrawn}");
    assert_eq!(redrawn["result"]["status"], "accepted", "{redrawn}");
    assert_eq!(redrawn["result"]["attempts"][0]["step"], "native_mask");
    let redrawn = state.library.get(redrawn["result"]["work"].as_str().unwrap()).unwrap().work;
    assert_ne!(redrawn.id, source);
    assert_eq!(redrawn.parent.unwrap().work, source);
    assert_eq!(redrawn.project.as_deref(), Some(project.as_str()));
    assert_eq!(redrawn.recipe["operation"], "add");
    assert_eq!(redrawn.recipe["mask_input"], mask_id);
    let filled = library::read_pixels(&state.library.image(&redrawn.id).unwrap(), 4).unwrap();
    let mut changed_inside = false;
    let (original_pixels, _) = original.data.as_chunks::<4>();
    let (filled_pixels, _) = filled.data.as_chunks::<4>();
    for ((before, after), &coverage) in original_pixels.iter().zip(filled_pixels).zip(&mask) {
        if coverage == 0 {
            assert_eq!(after, before);
        } else if after != before {
            changed_inside = true;
        }
    }
    assert!(changed_inside);
    assert_eq!(std::fs::read(source_file).unwrap(), original_file);
    assert_eq!(std::fs::read(project_file).unwrap(), original_project);
}
