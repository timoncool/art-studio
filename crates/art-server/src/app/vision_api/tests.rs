use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{
    build_router,
    library::{tests::new_work, Query},
    AppState,
};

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
            .env_remove("ART_STUDIO_MODELS_ROOT")
            .output()
            .unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let source = state.library.add(new_work("vision fixture", 255)).unwrap().id;
    let admission = state.vision.admission.clone();
    let workspace = state.workspace.clone();
    let router = build_router(state);
    let (status, body) = request(&router, Method::GET, "/vision/status", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    // MI-GAN is never faked by the selection fixture, even for a valid PNG pair.
    let (status, invalid) = request(&router, Method::POST, "/vision/erase", json!({"image_png":"!", "mask_png":"!"})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(invalid["error"], "vision_invalid");
    let encode = |data: &[u8], channels| {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(
            art_media::encode_raw(data, 2, 1, channels, art_media::Format::Png, None).unwrap()
        )
    };
    let erase = json!({"image_png": encode(&[1,2,3,4,5,6], 3), "mask_png": encode(&[0,255], 1)});
    let blocked = admission.clone().acquire_many_owned(2).await.unwrap();
    let (status, busy) = request(&router, Method::POST, "/vision/erase", erase.clone()).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(busy["error"], "vision_busy");
    drop(blocked);
    let (status, absent) = request(&router, Method::POST, "/vision/erase", erase).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(absent["error"], "vision_unavailable");
    let device = &body["device"];
    assert_eq!(body, json!({"backend":"fixture","points":true,"text":true,"background":true,"depth":true,"preview":true,"device":device}));
    assert_eq!(device["requested"], "auto");
    assert_eq!(device["restart_required"], false);
    assert!(device["cuda_available"].is_boolean());
    assert_ne!(device["active"], "vulkan", "Auto must not select Vulkan");
    let vulkan_available = device["vulkan_available"].as_bool().unwrap();
    let (status, result) = request(&router, Method::POST, "/vision/device", json!({"device":"vulkan"})).await;
    if vulkan_available {
        assert_eq!(status, StatusCode::OK);
        assert_eq!(result["device"]["requested"], "vulkan");
        assert_eq!(result["device"]["active"], device["active"]);
        assert_eq!(result["device"]["restart_required"], true);
    } else {
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(result["error"], "vision_invalid");
        let (_, current) = request(&router, Method::GET, "/vision/status", Value::Null).await;
        assert_eq!(current, body);
    }
    let (status, saved) = request(&router, Method::POST, "/vision/device", json!({"device":"cpu"})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["device"]["requested"], "cpu");
    assert_eq!(saved["device"]["active"], device["active"]);
    assert_eq!(saved["device"]["restart_required"], device["active"] == "cuda");
    let (status, _) = request(&router, Method::POST, "/vision/device", json!({"device":"unknown"})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, current) = request(&router, Method::GET, "/vision/status", Value::Null).await;
    assert_eq!(current, saved);

    let (status, project) = request(&router, Method::POST, "/projects", json!({"name":"Vision fixture"})).await;
    assert_eq!(status, StatusCode::OK, "{project}");
    let pid = project["id"].as_str().expect("project id");
    let positive = json!({"x":0,"y":0,"label":"positive"});
    let mut composite = image::RgbImage::from_pixel(4, 2, image::Rgb([0, 0, 0]));
    composite.put_pixel(1, 0, image::Rgb([255, 0, 0]));
    composite.put_pixel(3, 0, image::Rgb([0, 255, 0]));
    let mut picture = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(composite).write_to(&mut picture, image::ImageFormat::Png).unwrap();
    let upload = Request::builder()
        .method(Method::POST)
        .uri("/inputs")
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(picture.into_inner()))
        .unwrap();
    let response = router.clone().oneshot(upload).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let uploaded: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    let input = uploaded["id"].as_str().expect("input id");
    assert_eq!((uploaded["width"].as_u64(), uploaded["height"].as_u64()), (Some(4), Some(2)));
    let point = json!({"x":1,"y":0,"label":"positive"});
    let input_count = || std::fs::read_dir(root.path().join("data/inputs")).unwrap().count();
    let before_preview = input_count();
    let preview = Request::builder()
        .method(Method::POST)
        .uri("/vision/preview")
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"source_work":source,"source_input":input,"points":[point]}).to_string()))
        .unwrap();
    let preview = router.clone().oneshot(preview).await.unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    assert_eq!(preview.headers()[header::CONTENT_TYPE], "image/png");
    let preview = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let mask = image::load_from_memory(&preview).unwrap().into_luma8();
    assert_eq!(mask.dimensions(), (4, 2));
    assert_eq!(mask.as_raw(), &[0, 255, 0, 0, 0, 0, 0, 0]);
    let empty_preview = Request::builder()
        .method(Method::POST)
        .uri("/vision/preview")
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"source_input":input,"points":[positive]}).to_string()))
        .unwrap();
    let empty = router.clone().oneshot(empty_preview).await.unwrap();
    assert_eq!(empty.status(), StatusCode::NO_CONTENT);
    assert_eq!(input_count(), before_preview);
    let (status, by_input) = request(&router, Method::POST, "/vision/select", json!({"source_work":"","source_input":input,"points":[point]})).await;
    assert_eq!(status, StatusCode::OK, "{by_input}");
    assert_eq!(by_input["width"], 4);
    assert_eq!(by_input["height"], 2);
    assert_eq!(by_input["masks"][0]["bounds"], json!({"x":1,"y":0,"width":1,"height":1}));
    let (status, text_by_input) = request(&router, Method::POST, "/vision/text", json!({"source_input":input,"text":"cat"})).await;
    assert_eq!(status, StatusCode::OK, "{text_by_input}");
    assert_eq!(text_by_input["width"], 4);
    assert_eq!(text_by_input["height"], 2);
    assert_eq!(text_by_input["masks"].as_array().unwrap().len(), 2);
    let (status, missing_input) = request(&router, Method::POST, "/vision/select", json!({"source_input":"missing","points":[point]})).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing_input}");
    assert_eq!(missing_input["error"], "work_not_found");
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
    let (status, bad_label) = request(&router, Method::POST, "/vision/select", json!({
        "source_work":source, "points":[{"x":0,"y":0,"label":"invalid"}]
    })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_label["error"], "vision_invalid");
    assert!(bad_label["detail"].as_str().unwrap().contains("points[0].label"), "{bad_label}");

    let (status, oversized) = request(&router, Method::POST, "/vision/text", json!({
        "source_work":source, "text":"x".repeat(super::MAX_BODY_KIB * 1024)
    })).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(oversized["error"], "vision_invalid");
    assert!(oversized["detail"].as_str().unwrap().contains(&super::MAX_BODY_KIB.to_string()), "{oversized}");

    for (pid, contents, code) in [
        ("Missing", None, "project_file_missing"),
        ("Malformed", Some("{"), "project_bad_json"),
        ("Future", Some(r#"{"version":9999}"#), "project_unknown_version"),
    ] {
        let project_dir = workspace.join(pid);
        let project_file = project_dir.join("project.json");
        std::fs::create_dir(&project_dir).unwrap();
        if let Some(contents) = contents {
            std::fs::write(&project_file, contents).unwrap();
        }
        let (status, expected) = request(&router, Method::GET, &format!("/projects/{pid}"), Value::Null).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let (status, depth) = request(&router, Method::POST, "/vision/depth", json!({"source_work":source,"pid":pid})).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{depth}");
        assert_eq!(depth["error"], code);
        let expected_detail = expected["detail"].as_str().unwrap().replace(project_file.to_str().unwrap(), "project.json");
        assert_eq!(depth["detail"], expected_detail);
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
    for (name, read_only) in [("vision_status", true), ("vision_device", false), ("vision_preview", true), ("vision_select", false), ("vision_text", false), ("vision_background", false), ("vision_depth", false)] {
        let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
        assert_eq!(tool["annotations"]["readOnlyHint"], read_only);
        if name == "vision_device" {
            assert_eq!(tool["inputSchema"]["properties"]["device"]["enum"], json!(["auto", "cpu", "cuda", "vulkan"]));
        }
        if matches!(name, "vision_text" | "vision_background") {
            let description = tool["inputSchema"]["properties"]["text"]["description"].as_str().unwrap();
            assert!(description.contains(&format!("{} UTF-8 bytes", crate::vision::MAX_TEXT_BYTES)));
        }
        if name == "vision_background" {
            let schema = &tool["inputSchema"];
            assert_eq!(schema["properties"]["create_work"]["type"], "boolean");
            assert_eq!(schema["properties"]["create_work"]["default"], false);
            assert!(!schema["required"].as_array().unwrap().contains(&json!("create_work")));
            let description = tool["description"].as_str().unwrap();
            assert!(description.contains("{width,height,masks,union_input_id}"));
            assert!(description.contains("{work_id,width,height}"));
        }
    }
    let (status, called) = request(&router, Method::POST, "/mcp", json!({
        "jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"vision_text","arguments":{"source_work":source,"text":"cat"}}
    })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(called["result"]["isError"], false, "{called}");
    assert_eq!(called["result"]["structuredContent"]["union_input_id"], selected["union_input_id"], "{called}");
}

#[tokio::test]
async fn text_background_creates_a_cutout_only_with_visible_matches() {
    const CHILD: &str = "ART_TEST_VISION_CUTOUT_CHILD";
    if std::env::var_os(CHILD).is_none() {
        for mock in ["1", "0"] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "app::vision_api::tests::text_background_creates_a_cutout_only_with_visible_matches", "--nocapture"])
                .env(CHILD, "1")
                .env("ART_STUDIO_MOCK_ENGINE", mock)
                .output()
                .unwrap();
            assert!(
                output.status.success(), "mock={mock}\n{}\n{}",
                String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr)
            );
        }
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let library = state.library.clone();
    let mut original = new_work("cutout source", 0);
    original.image = art_engine_api::Pixels::new(4, 1, 4, vec![
        255, 50, 20, 128,
        0, 0, 0, 255,
        20, 200, 40, 255,
        90, 80, 70, 0,
    ]).unwrap();
    let source = library.add(original).unwrap().id;
    let source_path = library.image(&source).unwrap();
    let before = std::fs::read(&source_path).unwrap();
    let router = build_router(state);
    let path = "/vision/background";
    let cutout = json!({"source_work":source,"mode":"text","text":"cat","create_work":true});
    let query = Query { limit: 10, ..Default::default() };

    if std::env::var_os("ART_STUDIO_MOCK_ENGINE").is_some_and(|value| value == "0") {
        let (status, body) = request(&router, Method::POST, path, cutout).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
        assert_eq!(body["error"], "vision_unavailable");
        assert_eq!(library.list(&query).unwrap().works.len(), 1);
        assert_eq!(std::fs::read(&source_path).unwrap(), before);
        return;
    }

    for body in [
        json!({"source_work":source,"mode":"text","create_work":true}),
        json!({"source_work":source,"mode":"text","text":"  ","create_work":true}),
        json!({"source_work":source,"mode":"text","text":"dog","create_work":true}),
        json!({"source_work":source,"mode":"fast","create_work":true}),
    ] {
        let (status, body) = request(&router, Method::POST, path, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(body["error"], "vision_invalid");
    }
    let (status, mask) = request(&router, Method::POST, "/vision/text", json!({"source_work":source,"text":"cat"})).await;
    assert_eq!(status, StatusCode::OK, "{mask}");
    let mask_args = json!({"source_work":source,"mode":"text","text":"cat"});
    for args in [
        mask_args.clone(),
        json!({"source_work":source,"mode":"text","text":"cat","create_work":false}),
    ] {
        let (status, background) = request(&router, Method::POST, path, args).await;
        assert_eq!(status, StatusCode::OK, "{background}");
        assert_eq!(background, mask);
    }
    let (status, called) = request(&router, Method::POST, "/mcp", json!({
        "jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"vision_background","arguments":mask_args}
    })).await;
    assert_eq!(status, StatusCode::OK, "{called}");
    assert_eq!(called["result"]["isError"], false, "{called}");
    assert_eq!(called["result"]["structuredContent"], mask);
    assert_eq!(library.list(&query).unwrap().works.len(), 1);

    let (status, http_work) = request(&router, Method::POST, path, cutout.clone()).await;
    assert_eq!(status, StatusCode::OK, "{http_work}");
    assert_eq!(library.list(&query).unwrap().works.len(), 2);

    let (status, called) = request(&router, Method::POST, "/mcp", json!({
        "jsonrpc":"2.0","id":2,"method":"tools/call",
        "params":{"name":"vision_background","arguments":cutout}
    })).await;
    assert_eq!(status, StatusCode::OK, "{called}");
    assert_eq!(called["result"]["isError"], false, "{called}");
    let mcp_work = &called["result"]["structuredContent"];
    assert_ne!(http_work["work_id"], mcp_work["work_id"]);

    for result in [&http_work, mcp_work] {
        let id = result["work_id"].as_str().unwrap();
        assert_ne!(id, source.as_str());
        assert_eq!(*result, json!({"work_id":id,"width":4,"height":1}));
        let work = library.get(id).unwrap().work;
        assert_eq!(work.parent.unwrap().work, source);
        assert_eq!(work.recipe, cutout);
        assert_eq!(work.origin.engine, "vision");
        assert!(work.origin.engine_version.starts_with("fixture:"));
        let image_path = library.image(id).unwrap();
        assert_eq!(image_path.extension().unwrap(), "jph");
        let image = crate::library::open_picture(image_path).unwrap();
        assert_eq!(image.color(), image::ColorType::Rgba8);
        assert_eq!(image.into_rgba8().into_raw(), vec![
            255, 50, 20, 128,
            0, 0, 0, 0,
            20, 200, 40, 255,
            90, 80, 70, 0,
        ]);
    }
    assert_eq!(library.list(&query).unwrap().works.len(), 3);
    assert_eq!(std::fs::read(source_path).unwrap(), before);
}
