use art_server::{build_router, AppState};
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use std::io::Cursor;
use tower::ServiceExt;

async fn request(
    router: &Router,
    method: Method,
    path: &str,
    content_type: &str,
    body: Body,
    expected: StatusCode,
) -> Vec<u8> {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::HOST, "127.0.0.1")
                .header(header::CONTENT_TYPE, content_type)
                .body(body)
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(
        status,
        expected,
        "{path}: {}",
        String::from_utf8_lossy(&bytes)
    );
    bytes.to_vec()
}

async fn post(router: &Router, path: &str, body: &Value, expected: StatusCode) -> Value {
    let bytes = request(
        router,
        Method::POST,
        path,
        "application/json",
        Body::from(body.to_string()),
        expected,
    )
    .await;
    serde_json::from_slice(&bytes).unwrap()
}

async fn get(router: &Router, path: &str) -> Vec<u8> {
    request(
        router,
        Method::GET,
        path,
        "application/json",
        Body::empty(),
        StatusCode::OK,
    )
    .await
}

async fn get_json(router: &Router, path: &str) -> Value {
    serde_json::from_slice(&get(router, path).await).unwrap()
}

async fn finish(router: &Router, task: &Value) -> Value {
    let unit = task["units"][0]["job_id"].as_str().unwrap();
    get_json(router, &format!("/jobs/{unit}?wait=15")).await
}

async fn upload_rgba(router: &Router, source: &RgbaImage) -> (String, Vec<u8>) {
    let mut png = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(source.clone())
        .write_to(&mut png, ImageFormat::Png)
        .unwrap();
    let png = png.into_inner();
    let receipt = request(
        router,
        Method::POST,
        "/inputs",
        "image/png",
        Body::from(png.clone()),
        StatusCode::OK,
    )
    .await;
    let receipt: Value = serde_json::from_slice(&receipt).unwrap();
    assert_eq!(receipt["width"], source.width());
    assert_eq!(receipt["height"], source.height());
    (receipt["id"].as_str().unwrap().to_owned(), png)
}

#[tokio::test]
async fn canvas_extend_replays_the_uploaded_rgba_and_refuses_ambiguous_or_dead_requests() {
    let root = tempfile::tempdir().unwrap();
    let router = build_router(AppState::new(root.path()));
    let initial_task = post(
        &router,
        "/tasks",
        &json!({ "model": "mock", "prompt": "coast", "width": 640, "height": 480, "steps": 2 }),
        StatusCode::OK,
    )
    .await;
    let initial = finish(&router, &initial_task).await;
    assert_eq!(initial["status"], "done", "{initial}");
    let parent = initial["result"]["work"].as_str().unwrap();
    let parent_file = format!("/works/{parent}/file");
    let original = get(&router, &parent_file).await;
    let original_receipt = get_json(&router, &format!("/works/{parent}")).await;

    assert!(initial_task["project"].is_null());
    assert!(original_receipt["project"].is_null());
    let library = get_json(&router, "/works?limit=10").await;
    assert_eq!(library["works"][0]["id"], parent);
    assert_eq!(library["works"][0]["task"], initial_task["id"]);
    let mcp = post(
        &router,
        "/mcp",
        &json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":"work_get","arguments":{"id":parent}}}),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        mcp["result"]["structuredContent"]["recipe"], original_receipt["recipe"],
        "{mcp}"
    );
    post(
        &router,
        "/assistant/history",
        &json!({
            "action":"append","revision":0,"work_id":parent,
            "question":"Which image?","answer":"The original coast."
        }),
        StatusCode::OK,
    )
    .await;

    let source = RgbaImage::from_fn(640, 480, |x, y| {
        Rgba([x as u8, y as u8, 171, [0, 85, 255][((x + y) % 3) as usize]])
    });
    let (input, png) = upload_rgba(&router, &source).await;
    let kept_source = json!({ "input": input, "of": parent, "preserve_alpha": true });
    let asked = json!({
        "model": "mock", "operation": "extend", "prompt": "expand the coast", "steps": 2, "seed": 19,
        "width": 832, "height": 512, "extend": { "left": 64, "top": 32, "right": 128, "bottom": 0 },
        "source": kept_source,
    });

    let mut masked = asked.clone();
    masked["mask"] = json!({ "input": input });
    let mut bounded = asked.clone();
    bounded["bounds"] = json!({ "x": -64, "y": -32, "width": 832, "height": 512 });
    let mut wrong_width = asked.clone();
    wrong_width["width"] = json!(831);
    let mut ambiguous = asked.clone();
    ambiguous["source"]["work"] = json!(parent);
    for (invalid, error) in [
        (masked, "bad_request"),
        (bounded, "bad_recipe"),
        (wrong_width, "bad_request"),
        (ambiguous, "bad_request"),
    ] {
        let refusal = post(&router, "/tasks", &invalid, StatusCode::BAD_REQUEST).await;
        assert_eq!(refusal["error"], error, "{refusal}");
    }
    let tasks = get_json(&router, "/tasks").await;
    assert_eq!(tasks["tasks"].as_array().unwrap().len(), 1);

    let first = post(&router, "/tasks", &asked, StatusCode::OK).await;
    let first_done = finish(&router, &first).await;
    assert_eq!(first_done["status"], "done", "{first_done}");
    let task_path = format!("/tasks/{}", first["id"].as_str().unwrap());
    let repeat_path = format!("{task_path}/repeat");

    // Rebuild the application state against the same data after the original task is complete.
    drop(router);
    let router = build_router(AppState::new(root.path()));
    let discussion = post(
        &router,
        "/assistant/history",
        &json!({
            "action":"read","work_id":parent
        }),
        StatusCode::OK,
    )
    .await;
    assert_eq!(discussion["pairs"][0]["answer"], "The original coast.");
    let history = get_json(&router, &task_path).await;
    assert_eq!(history["recipe"]["source"], kept_source);
    assert_eq!(history["units"][0]["work"], first_done["result"]["work"]);

    let repeated = post(&router, &repeat_path, &json!({}), StatusCode::OK).await;
    let repeated_done = finish(&router, &repeated).await;
    assert_ne!(first["id"], repeated["id"]);
    let mut saved = Vec::new();
    for (task, done) in [(first, first_done), (repeated, repeated_done)] {
        assert_eq!(task["recipe"]["source"], kept_source);
        assert_eq!(done["status"], "done", "{done}");
        let work = done["result"]["work"].as_str().unwrap();
        assert_ne!(work, parent);
        let receipt = get_json(&router, &format!("/works/{work}")).await;
        assert_eq!(receipt["recipe"]["source"], kept_source);
        assert!(receipt["project"].is_null());
        let child = post(
            &router,
            "/assistant/history",
            &json!({
                "action":"read","work_id":work
            }),
            StatusCode::OK,
        )
        .await;
        assert_eq!(child["pairs"], json!([]));
        assert_eq!(
            receipt["parent"],
            json!({ "work": parent, "relation": "extend" })
        );
        let bytes = get(&router, &format!("/works/{work}/file?format=png")).await;
        let rendered = image::load_from_memory_with_format(&bytes, ImageFormat::Png)
            .unwrap()
            .into_rgba8();
        assert_eq!(rendered.dimensions(), (832, 512));
        assert_eq!(
            image::imageops::crop_imm(&rendered, 64, 32, 640, 480).to_image(),
            source
        );
        saved.push((work.to_owned(), rendered));
    }
    assert_ne!(saved[0].0, saved[1].0);
    assert_eq!(saved[0].1, saved[1].1);
    let first_extend_file = format!("/works/{}/file", saved[0].0);
    let first_extend_bytes = get(&router, &first_extend_file).await;
    let mut enlarged_composite = saved[0].1.clone();
    let old_margin_pixel = Rgba([29, 37, 41, 117]);
    enlarged_composite.put_pixel(0, 0, old_margin_pixel);
    let (next_input, _) = upload_rgba(&router, &enlarged_composite).await;
    assert_ne!(next_input, input);
    let next_source = json!({ "input": next_input, "of": parent, "preserve_alpha": true });
    let next_recipe = json!({
        "model": "mock", "operation": "extend", "prompt": "continue the coast", "steps": 2, "seed": 23,
        "width": 880, "height": 536, "extend": { "left": 16, "top": 8, "right": 32, "bottom": 16 },
        "source": next_source,
    });
    let next = post(&router, "/tasks", &next_recipe, StatusCode::OK).await;
    assert_eq!(next["recipe"]["source"], next_source);
    let done = finish(&router, &next).await;
    assert_eq!(done["status"], "done", "{done}");
    let work = done["result"]["work"].as_str().unwrap();
    let receipt = get_json(&router, &format!("/works/{work}")).await;
    assert_eq!(receipt["recipe"]["source"], next_source);
    assert_eq!(
        receipt["parent"],
        json!({ "work": parent, "relation": "extend" })
    );
    let bytes = get(&router, &format!("/works/{work}/file?format=png")).await;
    let rendered = image::load_from_memory_with_format(&bytes, ImageFormat::Png)
        .unwrap()
        .into_rgba8();
    assert_eq!(rendered.dimensions(), (880, 536));
    assert_eq!(*rendered.get_pixel(16, 8), old_margin_pixel);
    assert_eq!(
        image::imageops::crop_imm(&rendered, 16, 8, 832, 512).to_image(),
        enlarged_composite
    );
    assert_eq!(get(&router, &first_extend_file).await, first_extend_bytes);
    let works = get_json(&router, "/works").await;

    post(&router, "/queue/pause", &json!({}), StatusCode::OK).await;
    let orphaned = post(&router, &repeat_path, &json!({}), StatusCode::OK).await;
    assert_eq!(orphaned["recipe"]["source"], kept_source);
    let input_path = format!("/inputs/{input}");
    assert_eq!(get(&router, &input_path).await, png);
    std::fs::remove_file(
        root.path()
            .join("data")
            .join("inputs")
            .join(format!("{input}.png")),
    )
    .unwrap();
    post(&router, "/queue/resume", &json!({}), StatusCode::OK).await;
    let error = finish(&router, &orphaned).await;
    assert_eq!(error["status"], "error", "{error}");
    assert!(error["result"].is_null(), "{error}");
    let refusal = post(&router, &repeat_path, &json!({}), StatusCode::NOT_FOUND).await;
    assert_eq!(refusal["error"], "work_not_found", "{refusal}");

    assert_eq!(get_json(&router, "/works").await, works);
    assert_eq!(get(&router, &parent_file).await, original);
    assert_eq!(
        get_json(&router, &format!("/works/{parent}")).await,
        original_receipt
    );
}
