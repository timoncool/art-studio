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
async fn http_and_mcp_accept_first_edit_and_keep_legacy_reviews_readable() {
    const CHILD: &str = "ART_TEST_REGION_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::region_api::tests::http_and_mcp_accept_first_edit_and_keep_legacy_reviews_readable", "--nocapture"])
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
    let project = state.projects.create(Some("Test project")).unwrap().id;
    let missing = crate::platform::ids::new_id();
    let body = json!({
        "source_work": source, "mask_input": selection, "operation": "fill",
        "options": {"model":"mock", "strength":1, "steps":1, "seed":7}, "pid": project
    });
    for (field, value, code) in [
        ("operation", json!("not_a_mode"), "region_invalid"),
        ("area", json!({"context": "selection_bounds", "context_padding": 2049}), "region_invalid"),
        ("area", json!({"context_padding": -1}), "region_invalid"),
        ("area", json!({"context_padding": 1.5}), "region_invalid"),
        ("area", json!({"target_long_side": 0}), "region_invalid"),
        ("area", json!({"target_long_side": 56}), "region_invalid"),
        ("area", json!({"target_long_side": 129}), "region_invalid"),
        ("area", json!({"target_long_side": 4097}), "region_invalid"),
        ("area", json!({"target_long_side": -8}), "region_invalid"),
        ("area", json!({"target_long_side": 128.5}), "region_invalid"),
        ("mask_input", json!("not-an-input"), "work_not_found"),
        ("options", json!({"model":"mock","strength":1,"unknown":true}), "region_invalid"),
    ] {
        let mut invalid = body.clone();
        invalid[field] = value;
        let (status, error) = request(&router, Method::POST, "/region/edit", Some(invalid)).await;
        assert!(status.is_client_error());
        assert_eq!(error["error"], code, "{error}");
    }
    let mut orphaned = body.clone();
    orphaned["pid"] = json!(missing);
    let (status, error) = request(&router, Method::POST, "/region/edit", Some(orphaned)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{error}");
    assert_eq!(error["error"], "project_not_found");

    let mut remove = body.clone();
    remove["operation"] = json!("remove");
    assert!(state.jobs.list(None).await.is_empty());

    use crate::jobs::{JobKind, JobMeta};
    state.jobs.set_paused(true).await;
    let batch = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!({})))).await.unwrap();
    let ahead = state.jobs.enqueue(JobMeta::new(JobKind::Edit, None).ahead(), Box::new(|_| Ok(json!({})))).await.unwrap();
    // A regular composer submission goes behind the batch; Shift joins the
    // priority group in FIFO order. Omitting first below keeps legacy behaviour.
    for (first, position) in [(false, 2), (true, 1)] {
        let mut explicit = body.clone();
        explicit["first"] = json!(first);
        let (status, queued) = request(&router, Method::POST, "/region/edit", Some(explicit)).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
        let id = queued["job_id"].as_str().unwrap();
        assert_eq!(state.jobs.snapshot(id).await.unwrap()["position"], position);
        state.jobs.cancel(id).await.unwrap();
    }
    let mut events = crate::app::subscribe_events();
    let mut manual = body;
    manual["area"] = json!({"context": "selection_bounds", "context_padding": 2048, "target_long_side": 256});
    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(manual)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let job = queued["job_id"].as_str().unwrap();
    assert_eq!(state.jobs.snapshot(&ahead).await.unwrap()["position"], 0);
    assert_eq!(state.jobs.snapshot(job).await.unwrap()["position"], 1);
    assert_eq!(state.jobs.snapshot(&batch).await.unwrap()["position"], 2);
    state.jobs.set_paused(false).await;
    let completed = state.jobs.wait(job, 15).await.unwrap();
    assert_eq!(completed["status"], "done", "{completed}");
    assert_eq!(completed["kind"], "edit", "{completed}");
    assert_eq!(completed["info"]["source_work"], source);
    let result = &completed["result"];
    assert_eq!(result["status"], "accepted", "{completed}");
    assert_eq!(result["work"], result["work_id"]);
    assert_eq!(result["attempts"][0]["step"], "native_mask");
    let saved = state.library.get(result["work"].as_str().unwrap()).unwrap().work;
    assert_eq!(saved.parent.unwrap().relation, "region_edit");
    assert_eq!(saved.project.as_deref(), Some(project.as_str()));
    assert_eq!(saved.recipe["mask_input"], selection);
    assert_eq!(saved.recipe["area"]["context_padding"], 2048);
    assert_eq!(saved.recipe["area"]["target_long_side"], 256);
    assert!(saved.recipe.get("source_input").is_none());
    assert!(result.get("overlay").is_none());
    assert!(saved.recipe.get("overlay").is_none());
    let notice = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let event: Value = serde_json::from_str(&events.recv().await.unwrap()).unwrap();
            if event["changed"] == "works" {
                break event;
            }
        }
    }).await.unwrap();
    assert_eq!(notice["work"], saved.id);
    let (_, refreshed) = request(&router, Method::GET, "/works", None).await;
    assert!(refreshed["works"].as_array().unwrap().iter().any(|work| work["id"] == saved.id));
    assert_eq!(rgba(&state, &source), plain);
    assert_eq!(rgba(&state, &saved.id).pixel(0, 0), &[64, 64, 64, 21]);

    let mut repeat = saved.recipe.clone();
    repeat["overlay"] = json!({ "id": missing, "width": SIDE, "height": SIDE });
    repeat["count"] = json!(1);
    repeat["project"] = json!(project);
    let (status, repeat) = request(&router, Method::POST, "/tasks", Some(repeat)).await;
    assert_eq!(status, StatusCode::OK, "{repeat}");
    assert!(repeat["recipe"].get("source_input").is_none());
    assert!(repeat["recipe"].get("overlay").is_none());
    let repeated = state.jobs.wait(repeat["units"][0]["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(repeated["result"]["status"], "accepted", "{repeated}");
    assert_eq!(repeated["result"]["seed"], saved.origin.seed);
    assert_eq!(repeated["result"]["width"], SIDE);
    assert_eq!(repeated["result"]["height"], SIDE);
    let repeated_id = repeated["result"]["work"].as_str().unwrap();
    assert_ne!(repeated_id, saved.id);
    assert!(repeated["result"].get("overlay").is_none());
    let repeated_work = state.library.get(repeated_id).unwrap().work;
    assert!(repeated_work.recipe.get("overlay").is_none());
    assert_eq!(repeated_work.task.as_deref(), repeat["id"].as_str());
    assert_eq!(rgba(&state, repeated_id), rgba(&state, &saved.id));

    let mut edge = Pixels::filled(SIDE, SIDE, 4, 255);
    let (rows, _) = edge.data.as_chunks_mut::<{ SIDE as usize * 4 }>();
    for row in rows {
        let (pixels, _) = row.as_chunks_mut::<4>();
        for pixel in pixels.iter_mut().take(65) {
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
    let result = &completed["result"];
    assert_eq!(result["status"], "accepted", "{completed}");
    assert!(result.get("overlay").is_none());
    let id = result["work"].as_str().unwrap();
    let pixels = rgba(&state, id);
    assert_ne!(id, edge_source);
    assert_eq!(rgba(&state, &edge_source), edge);
    assert!((0..SIDE).any(|y| (55..=56).any(|x| pixels.pixel(x, y)[..3] != edge.pixel(x, y)[..3])),
        "the generated candidate was replaced by its source");
    for y in 0..SIDE {
        for x in (0..47).chain(65..SIDE) {
            assert_eq!(pixels.pixel(x, y), edge.pixel(x, y));
        }
    }
    let candidate = state.library.get(id).unwrap().work;
    assert!(candidate.purpose.is_none());
    assert_eq!(candidate.recipe["mask_input"], edge_mask);
    assert!(candidate.recipe.get("review").is_none());
    assert_eq!(candidate.recipe["attempts"], result["attempts"]);
    let attempts = result["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 1);
    assert_eq!(attempts[0]["step"], "native_mask");
    let checks = attempts[0]["checks"].as_array().unwrap();
    assert_eq!(checks.len(), 1);
    assert_eq!(checks[0]["name"], "untouched_outside");
    assert_eq!(checks[0]["passed"], true);

    // A review created by an older build is still visible, but new edits never enter the page.
    let legacy = state.library.add(NewWork {
        image: edge, shared_text: String::new(), prompt: String::new(), operation: "fill".into(),
        recipe: json!({ "kind": "region_edit", "mask_input": edge_mask, "source_work": edge_source,
            "review": { "check": "seamless", "step": "native_mask", "limit": 0.1, "value": 0.9 } }),
        origin: candidate.origin, timings: Timings::default(), parent: candidate.parent,
        task: None, project: None, purpose: Some(REVIEW_PURPOSE.into()),
    }).unwrap();
    let page = call(&router, "region_review_list", json!({"source_work": edge_source, "limit": 10})).await;
    assert_eq!(page["works"].as_array().unwrap().len(), 1);
    assert_eq!(page["works"][0]["id"], legacy.id);
    assert_eq!(page["works"][0]["purpose"], REVIEW_PURPOSE);
    let (status, empty) = request(&router, Method::GET, &format!("/region/review?source_work={source}"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty["works"], json!([]));
    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(remove)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let done = state.jobs.wait(queued["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(done["result"]["status"], "accepted", "{done}");
    assert_eq!(done["result"]["attempts"].as_array().unwrap().len(), 1);
    let (_, ordinary) = request(&router, Method::GET, "/works", None).await;
    let works = ordinary["works"].as_array().unwrap();
    assert_eq!(works.len(), 6);
    assert!(works.iter().any(|work| work["id"] == id));
    assert!(!works.iter().any(|work| work["id"] == legacy.id));

    let mut replay = saved.recipe;
    replay["source_input"] = json!(rgba_input(&state, &plain));
    state.jobs.set_paused(true).await;
    let (status, replay) = request(&router, Method::POST, "/tasks", Some(replay)).await;
    assert_eq!(status, StatusCode::OK, "{replay}");
    let job = replay["units"][0]["job_id"].as_str().unwrap();
    let source_path = state.library.image(&source).unwrap();
    let works_dir = source_path.ancestors().nth(2).unwrap();
    let moved = works_dir.with_file_name("blocked-works");
    std::fs::rename(works_dir, &moved).unwrap();
    std::fs::write(works_dir, b"not a directory").unwrap();
    state.jobs.set_paused(false).await;
    let failed = state.jobs.wait(job, 15).await.unwrap();
    std::fs::remove_file(works_dir).unwrap();
    std::fs::rename(&moved, works_dir).unwrap();
    assert_eq!(failed["status"], "error", "{failed}");
    assert_eq!(failed["error_details"]["code"], "library_io", "{failed}");
    assert!(failed.get("result").is_none(), "{failed}");
    let (_, after_failure) = request(&router, Method::GET, "/works", None).await;
    assert_eq!(after_failure["works"], ordinary["works"]);
}

fn rgba_input(state: &AppState, pixels: &Pixels) -> String {
    let mut png = std::io::Cursor::new(Vec::new());
    image::write_buffer_with_format(
        &mut png, &pixels.data, pixels.width, pixels.height, image::ColorType::Rgba8, image::ImageFormat::Png,
    ).unwrap();
    state.library.add_input(png.get_ref()).unwrap().id
}

/// Use the actual mask and flattened RGBA emitted by the browser. All writes
/// except for the single exported result stay in a disposable AppState.
#[tokio::test]
#[ignore = "requires ART_TEST_COMPOSITE, a local SDCPP runtime, Fibo Edit Turbo and an idle GPU"]
async fn live_inpaint_cutout_composite() {
    let dir = std::path::PathBuf::from(std::env::var_os("ART_TEST_COMPOSITE").unwrap());
    let base = std::path::PathBuf::from(std::env::var_os("ART_TEST_INPAINT_ROOT").unwrap());
    assert!(std::env::var_os("ART_STUDIO_MODELS_ROOT").is_some());
    let root = tempfile::tempdir().unwrap();
    std::fs::copy(base.join("engines.json"), root.path().join("engines.json")).unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::new(root.path()).with_fixture_weights(&base)));
    let router = crate::build_router(state.clone());
    let original = image::open(dir.join("original.png")).unwrap().into_rgba8();
    let parent = picture(&state, &Pixels {
        width: original.width(), height: original.height(), channels: 4, data: original.into_raw(),
    });
    let mut body: Value = serde_json::from_slice(&std::fs::read(dir.join("request.json")).unwrap()).unwrap();
    assert_eq!(body["options"]["model"], "fibo2-edit-turbo");
    body.as_object_mut().unwrap().remove("pid");
    body["source_work"] = json!(parent);
    for key in ["source_input", "mask_input"] {
        let bytes = std::fs::read(dir.join(format!("{key}.png"))).unwrap();
        body[key] = json!(state.library.add_input(&bytes).unwrap().id);
    }
    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(body)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let done = state.jobs.wait(queued["job_id"].as_str().unwrap(), 180).await.unwrap();
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["result"]["status"], "accepted");
    let id = done["result"]["work"].as_str().unwrap();
    assert_ne!(id, parent);
    let output = crate::library::open_picture(&state.library.image(id).unwrap()).unwrap();
    let mut out = std::fs::File::create_new(dir.join("result.png")).unwrap();
    output.write_to(&mut out, image::ImageFormat::Png).unwrap();
}

#[tokio::test]
async fn composite_input_drives_region_pixels_while_replay_preserves_the_parent() {
    const CHILD: &str = "ART_TEST_REGION_COMPOSITE_CHILD";
    const TEST: &str = "app::region_api::tests::composite_input_drives_region_pixels_while_replay_preserves_the_parent";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST, "--nocapture"]).env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::bare()));
    let router = crate::build_router(state.clone());
    let original = Pixels::filled(SIDE, SIDE, 4, 64);
    let parent = picture(&state, &original);
    let original_bytes = std::fs::read(state.library.image(&parent).unwrap()).unwrap();
    let mut composite = Pixels::filled(SIDE, SIDE, 4, 112);
    composite.data[3] = 73;
    let source_input = rgba_input(&state, &composite);
    let selection = mask(&state, |x, y| (60..68).contains(&x) && (60..68).contains(&y));
    let wrong_size = rgba_input(&state, &Pixels::filled(SIDE - 1, SIDE, 4, 85));
    let corrupt = rgba_input(&state, &Pixels::filled(SIDE, SIDE, 4, 13));
    let corrupt_path = state.library.input(&corrupt).unwrap();
    let mut broken = std::fs::read(&corrupt_path).unwrap();
    broken.truncate(broken.len() - 24);
    std::fs::write(corrupt_path, broken).unwrap();

    let body = json!({
        "source_work": parent, "source_input": source_input, "mask_input": selection, "operation": "fill",
        "options": { "model": "mock", "strength": 0.5, "steps": 1, "seed": 7 },
    });
    for (key, input, code) in [
        ("source_input", json!("not-an-input"), "work_not_found"),
        ("source_input", json!(crate::platform::ids::new_id()), "work_not_found"),
        ("source_input", json!(null), "region_invalid"),
        ("source_input", json!(wrong_size), "region_size_mismatch"),
        ("mask_input", json!(wrong_size), "region_size_mismatch"),
    ] {
        let mut invalid = body.clone();
        invalid[key] = input;
        let (status, error) = request(&router, Method::POST, "/region/edit", Some(invalid)).await;
        assert!(status.is_client_error(), "{status}: {error}");
        assert_eq!(error["error"], code, "{error}");
    }
    let mut invalid = body.clone();
    invalid["source_input"] = json!(corrupt);
    let (status, error) = request(&router, Method::POST, "/region/edit", Some(invalid)).await;
    assert!(!status.is_success(), "{error}");
    assert!(state.jobs.list(None).await.is_empty());

    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(body.clone())).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let done = state.jobs.wait(queued["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["result"]["status"], "accepted", "{done}");
    let id = done["result"]["work"].as_str().unwrap();
    assert_ne!(id, parent);
    assert_eq!(done["info"]["source_work"], parent);
    assert_eq!(done["info"]["source_input"], source_input);
    let saved = state.library.get(id).unwrap().work;
    assert_eq!(saved.parent.as_ref().map(|record| record.work.as_str()), Some(parent.as_str()));
    assert_eq!(saved.recipe["source_input"], source_input);
    assert_eq!(saved.recipe["mask_input"], selection);
    assert!(saved.recipe["area"].get("context_padding").is_none());
    assert!(saved.recipe["area"].get("target_long_side").is_none());
    let rendered = rgba(&state, id);
    assert_eq!(rendered.pixel(0, 0), composite.pixel(0, 0));
    assert_ne!(rendered, composite);

    let differing_seed = state.library.add(NewWork {
        image: rendered.clone(), shared_text: saved.prompt.clone(), recipe: saved.recipe.clone(),
        prompt: saved.prompt.clone(), operation: saved.operation.clone(),
        origin: Origin { seed: 108, ..saved.origin.clone() }, timings: Timings::default(),
        parent: saved.parent.clone(), task: None, project: None, purpose: None,
    }).unwrap();
    assert_eq!(differing_seed.recipe["options"]["seed"], 7);
    assert_eq!(differing_seed.origin.seed, 108);
    let mut replay = differing_seed.recipe.clone();
    replay["count"] = json!(1);
    assert!(replay.get("seed").is_none());
    let (status, repeat) = request(&router, Method::POST, "/tasks", Some(replay)).await;
    assert_eq!(status, StatusCode::OK, "{repeat}");
    assert_eq!(repeat["recipe"]["source_input"], source_input);
    assert_eq!(repeat["recipe"]["source"]["work"], parent);
    assert_eq!(repeat["recipe"]["options"]["seed"], 7);
    assert_eq!(repeat["units"][0]["seed"], 7);
    let ended = state.jobs.wait(repeat["units"][0]["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(ended["status"], "done", "{ended}");
    assert_eq!(ended["result"]["status"], "accepted", "{ended}");
    let repeated_id = ended["result"]["work"].as_str().unwrap();
    assert_ne!(repeated_id, id);
    let repeated = state.library.get(repeated_id).unwrap().work;
    assert_eq!(repeated.parent.as_ref().map(|record| record.work.as_str()), Some(parent.as_str()));
    assert_eq!(repeated.recipe["source_input"], source_input);
    assert_eq!(repeated.recipe["options"]["seed"], 7);
    assert_eq!(repeated.origin.seed, 7);
    assert_eq!(rgba(&state, repeated_id), rendered);

    let mut explicit = differing_seed.recipe;
    explicit["seed"] = json!(differing_seed.origin.seed);
    let (status, repeat) = request(&router, Method::POST, "/tasks", Some(explicit)).await;
    assert_eq!(status, StatusCode::OK, "{repeat}");
    assert_eq!(repeat["recipe"]["options"]["seed"], 108);
    assert_eq!(repeat["units"][0]["seed"], 108);
    let ended = state.jobs.wait(repeat["units"][0]["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(ended["status"], "done", "{ended}");
    assert_eq!(ended["result"]["seed"], 108);

    // Running from a library work that has the composite's bytes is the reference pixel behaviour.
    let reference_source = picture(&state, &composite);
    let mut reference = body;
    let fields = reference.as_object_mut().unwrap();
    fields.remove("source_input");
    fields.insert("source_work".into(), json!(reference_source));
    let (status, queued) = request(&router, Method::POST, "/region/edit", Some(reference)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let done = state.jobs.wait(queued["job_id"].as_str().unwrap(), 15).await.unwrap();
    assert_eq!(done["result"]["status"], "accepted", "{done}");
    assert_eq!(rgba(&state, done["result"]["work"].as_str().unwrap()), rendered);
    assert_eq!(std::fs::read(state.library.image(&parent).unwrap()).unwrap(), original_bytes);
    assert_eq!(rgba(&state, &parent), original);

    std::fs::remove_file(state.library.input(&source_input).unwrap()).unwrap();
    let jobs_before = state.jobs.list(None).await.len();
    let (status, refused) = request(&router, Method::POST, "/tasks", Some(saved.recipe)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{refused}");
    assert_eq!(refused["error"], "work_not_found");
    assert_eq!(state.jobs.list(None).await.len(), jobs_before);
}
