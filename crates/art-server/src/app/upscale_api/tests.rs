use art_engine_api::Pixels;
use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request},
    Router,
};
use futures_util::StreamExt;
use serde_json::Value;
use tower::ServiceExt;

use super::*;
use crate::{engines::Engines, jobs::{JobKind, JobMeta}, library};

async fn request(router: &Router, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    request_raw(router, method, path, body.map_or_else(Body::empty, |body| Body::from(body.to_string()))).await
}

async fn request_raw(router: &Router, method: Method, path: &str, body: Body) -> (StatusCode, Value) {
    let request = Request::builder().method(method).uri(path)
        .header(header::HOST, "127.0.0.1:8798")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body).unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or_else(|_| panic!("{status}: {}", String::from_utf8_lossy(&body))))
}

async fn call(router: &Router, name: &str, args: Value) -> Value {
    let (status, answer) = request(router, Method::POST, "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": name, "arguments": args }
    }))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["result"]["isError"], false, "{answer}");
    answer["result"]["structuredContent"].clone()
}

#[tokio::test]
async fn http_and_mcp_enlarge_library_work_and_serve_the_fixture() {
    const CHILD: &str = "ART_TEST_UPSCALE_ROUTER_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::upscale_api::tests::http_and_mcp_enlarge_library_work_and_serve_the_fixture", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(output.status.success(), "{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::bare()));
    let router = crate::build_router(state.clone());
    let mut work = library::tests::new_work("source", 7);
    let source_image = Pixels::filled(64, 64, 4, 80);
    work.image = source_image.clone();
    work.task = None;
    let source = state.library.add(work).unwrap().id;
    let project = state.projects.create(Some("Test project")).unwrap().id;

    let body = json!({ "source_work": source, "mode": "fast", "scale": { "kind": "factor", "factor": 2 }, "pid": project });
    let serialized = body.to_string();
    let duplicate_mode = format!(r#"{{"mode":"huge",{}"#, serialized.strip_prefix('{').unwrap());
    let (status, error) = request_raw(&router, Method::POST, "/upscale", Body::from(duplicate_mode)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(error["error"], "upscale_request_invalid");
    assert!(state.jobs.list(None).await.is_empty());
    let query = library::Query { limit: 10, with_purposes: true, ..Default::default() };
    assert_eq!(state.library.list(&query).unwrap().works.len(), 1);

    let mut invalid = body.clone();
    invalid["unrecognized"] = json!(true);
    let (status, error) = request(&router, Method::POST, "/upscale", Some(invalid)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["error"], "upscale_request_invalid");
    let (status, error) = request(&router, Method::POST, "/upscale/zones", Some(json!({
        "source_work": source, "tensor": {"shape": [1,7,7], "values": [], "input_width":64, "input_height":64 },
        "zones": [{"class":0,"options":{"model":"mock","strength":0.5}}]
    }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["error"], "yolo_unknown_layout");
    assert!(error["detail"].as_str().unwrap().contains("[1, N, 6]"));
    assert!(state.jobs.list(None).await.is_empty());

    state.jobs.set_paused(true).await;
    let batch = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!({})))).await.unwrap();
    let mut oversized = body.clone();
    oversized["unrecognized"] = json!("");
    let padding = UPSCALE_BODY_LIMIT + 1 - oversized.to_string().len();
    oversized["unrecognized"] = json!("x".repeat(padding));
    assert_eq!(oversized.to_string().len(), UPSCALE_BODY_LIMIT + 1);
    let (status, error) = request(&router, Method::POST, "/upscale", Some(oversized)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{error}");
    assert_eq!(error["error"], "upscale_request_invalid");
    assert_eq!(state.jobs.list(None).await.len(), 1);
    assert_eq!(state.jobs.snapshot(&batch).await.unwrap()["position"], 0);

    let (status, fast) = request(&router, Method::POST, "/upscale", Some(body)).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{fast}");
    assert_eq!(fast["project_id"], project);
    let detail = call(&router, "image_upscale", json!({
        "source_work": source, "mode": "detail", "scale": {"kind": "factor", "factor": 2},
        "options": {"model":"mock", "strength":0.75, "steps":1, "seed":23}
    })).await;
    assert_eq!(state.jobs.snapshot(fast["job_id"].as_str().unwrap()).await.unwrap()["position"], 0);
    assert_eq!(state.jobs.snapshot(detail["job_id"].as_str().unwrap()).await.unwrap()["position"], 1);
    assert_eq!(state.jobs.snapshot(&batch).await.unwrap()["position"], 2);
    state.jobs.set_paused(false).await;
    let end = state.jobs.wait(fast["job_id"].as_str().unwrap(), 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["kind"], "upscale");
    assert_eq!(end["info"]["source_work"], source);
    let fast_id = end["result"]["work_id"].as_str().unwrap();
    let fast_work = state.library.get(fast_id).unwrap().work;
    assert_eq!(fast_work.project.as_deref(), Some(project.as_str()));
    assert_eq!((fast_work.width, fast_work.height), (128, 128));
    let end = state.jobs.wait(detail["job_id"].as_str().unwrap(), 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(state.jobs.wait(&batch, 10).await.unwrap()["status"], "done");
    let detail_id = end["result"]["work"].as_str().unwrap();
    let detail_work = state.library.get(detail_id).unwrap().work;
    assert_eq!(detail_work.parent.unwrap().work, source);
    assert_eq!(detail_work.origin.model, "mock");
    assert_eq!(detail_work.origin.seed, 23);
    assert_ne!(state.library.pixels(detail_id).unwrap(), state.library.pixels(fast_id).unwrap());
    assert_eq!(library::read_pixels(&state.library.image(&source).unwrap(), 4).unwrap(), source_image);

    let (status, catalogue) = request(&router, Method::GET, "/upscale/catalogue?q=ULTRASHARP", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(catalogue["source"], "openmodeldb");
    assert_eq!(catalogue["mode"], "fixture");
    assert_eq!(catalogue["items"][0]["name"], "4x UltraSharp");
    assert_eq!(catalogue["items"][0]["compatible"], false);
    assert_eq!(call(&router, "upscale_catalogue_list", json!({"compatible_only": true})).await["items"], json!([]));

    let zones = json!({
        "source_work": source, "pid": project,
        "tensor": {
            "shape": [1, 1, 6], "values": [20, 18, 40, 42, 0.9, 0], "layout": "end_to_end", "classes": 1,
            "input_width": 64, "input_height": 64
        },
        "zones": [{"class":0, "options":{"model":"mock","strength":0.6,"steps":1,"seed":5}}]
    });
    let window = router.clone().oneshot(Request::builder()
        .uri("/mcp/window").header(header::HOST, "127.0.0.1:8798")
        .body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(window.status(), StatusCode::OK);
    let mut notices = window.into_body().into_data_stream();

    state.jobs.set_paused(true).await;
    let batch = state.jobs.enqueue(JobMeta::new(JobKind::Image, None), Box::new(|_| Ok(json!({})))).await.unwrap();
    let (status, direct) = request(&router, Method::POST, "/upscale/zones", Some(zones.clone())).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{direct}");
    let agent = call(&router, "image_detail_zones", zones).await;
    let agent_job = agent["job_id"].as_str().unwrap();
    let notice = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let event = notices.next().await.unwrap().unwrap();
            let event = std::str::from_utf8(&event).unwrap().trim();
            if let Some(data) = event.strip_prefix("data: ") {
                let notice: Value = serde_json::from_str(data).unwrap();
                if notice["changed"] == "jobs" && notice["job_id"] == agent_job {
                    break notice;
                }
            }
        }
    }).await.unwrap();
    assert_eq!(notice["kind"], "upscale");
    assert_eq!(notice["by"], "agent");
    assert_eq!(notice["project_id"], project);
    assert_eq!(state.jobs.snapshot(&batch).await.unwrap()["position"], 2);
    state.jobs.set_paused(false).await;

    let wait = |job: Value| {
        let jobs = state.jobs.clone();
        async move {
            let end = jobs.wait(job["job_id"].as_str().unwrap(), 30).await.unwrap();
            assert_eq!(end["status"], "done", "{end}");
            assert_eq!(end["result"]["zones"], 1);
            end["result"]["work_id"].as_str().unwrap().to_owned()
        }
    };
    let direct_work = wait(direct).await;
    let agent_work = wait(agent).await;
    assert_eq!(state.library.pixels(&direct_work).unwrap(), state.library.pixels(&agent_work).unwrap());

    let (status, huge) = request(&router, Method::POST, "/upscale", Some(json!({
        "source_work": source, "mode": "huge", "scale": {"kind": "factor", "factor": 2}, "tile": 64, "overlap": 0,
        "options": {"model":"mock", "strength":0.75, "steps":1, "seed":43}
    }))).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{huge}");
    let end = state.jobs.wait(huge["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let huge_work = end["result"]["work_id"].as_str().unwrap();

    let (status, error) = request(&router, Method::POST, "/tasks/missing/repeat", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{error}");
    assert_eq!(error["error"], "not_found");

    for (original, legacy_zone) in [(huge_work, false), (&direct_work, false), (&direct_work, true)] {
        let saved = state.library.get(original).unwrap().work;
        let mut recipe = saved.recipe;
        if legacy_zone {
            let class_options = recipe.as_object_mut().unwrap().remove("class_options").unwrap();
            let zone = &mut recipe["zones"][0];
            let mut options = class_options["0"].clone();
            options["seed"] = zone.as_object_mut().unwrap().remove("seed").unwrap();
            options["steps"] = zone.as_object_mut().unwrap().remove("steps").unwrap();
            zone["region"] = json!({ "options": options });
        }
        recipe["seed"] = json!(saved.origin.seed);
        recipe["count"] = json!(1);
        recipe["project"] = json!(project);
        let (status, task) = request(&router, Method::POST, "/tasks", Some(recipe)).await;
        assert_eq!(status, StatusCode::OK, "{task}");
        assert_eq!(task["recipe"]["source"]["work"], source);
        let (status, listed) = request(&router, Method::GET, &format!("/tasks/{}", task["id"].as_str().unwrap()), None).await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        assert_eq!(listed["units"][0]["job_id"], task["units"][0]["job_id"]);
        assert_eq!(listed["recipe"]["kind"], task["recipe"]["kind"]);
        let end = state.jobs.wait(task["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
        assert_eq!(end["status"], "done", "{end}");
        let repeated = end["result"]["work_id"].as_str().unwrap();
        let made = state.library.get(repeated).unwrap().work;
        assert_ne!(repeated, original);
        assert_eq!(made.parent.unwrap().work, source);
        assert_eq!(made.project.as_deref(), Some(project.as_str()));
        assert_eq!(made.task.as_deref(), task["id"].as_str());
        assert_eq!(made.origin.seed, saved.origin.seed);
        assert_eq!(state.library.pixels(repeated).unwrap(), state.library.pixels(original).unwrap());
        if original == huge_work {
            assert_eq!(task["recipe"]["operation"], "upscale");
            assert_eq!(made.recipe["tile"], 64);
            assert_eq!(made.recipe["overlap"], 0);

            let repeat_path = format!("/tasks/{}/repeat", task["id"].as_str().unwrap());
            let (status, again) = request(&router, Method::POST, &repeat_path, None).await;
            assert_eq!(status, StatusCode::OK, "{again}");
            assert_ne!(again["id"], task["id"]);
            assert_ne!(again["units"][0]["job_id"], task["units"][0]["job_id"]);
            assert_eq!(again["units"][0]["seed"], saved.origin.seed);
            assert_eq!(again["recipe"]["source"]["work"], source);
            assert_eq!(again["recipe"]["mode"], "huge");
            assert_eq!(again["recipe"]["scale"], task["recipe"]["scale"]);
            let finished = state.jobs.wait(again["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
            assert_eq!(finished["status"], "done", "{finished}");
            let copy_id = finished["result"]["work_id"].as_str().unwrap();
            let copy = state.library.get(copy_id).unwrap().work;
            assert_ne!(copy_id, repeated);
            assert_eq!((copy.width, copy.height), (made.width, made.height));
            assert_eq!(copy.origin.seed, saved.origin.seed);
            assert_eq!(copy.project.as_deref(), Some(project.as_str()));
            assert_eq!(copy.task.as_deref(), again["id"].as_str());
            assert_eq!(state.library.pixels(copy_id).unwrap(), state.library.pixels(repeated).unwrap());

            let duplicate_path = format!("/tasks/{}/duplicate", task["id"].as_str().unwrap());
            let (status, duplicate) = request(&router, Method::POST, &duplicate_path, Some(json!({ "patch": {} }))).await;
            assert_eq!(status, StatusCode::OK, "{duplicate}");
            assert_ne!(duplicate["id"], task["id"]);
            assert_ne!(duplicate["units"][0]["job_id"], task["units"][0]["job_id"]);
            assert_eq!(duplicate["units"][0]["seed"], saved.origin.seed);
            assert_eq!(duplicate["recipe"], again["recipe"]);
            let finished = state.jobs.wait(duplicate["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
            assert_eq!(finished["status"], "done", "{finished}");

            let (_, before) = request(&router, Method::GET, "/tasks", None).await;
            for patch in [
                Value::Null,
                json!({ "source_work": "other" }),
                json!({ "mode": "fast" }),
                json!({ "scale": { "factor": 3 } }),
                json!({ "options": { "model": "unknown" } }),
                json!({ "options": { "strength": 2 } }),
                json!({ "tile": 64, "overlap": 64 }),
            ] {
                let (status, error) = request(&router, Method::POST, &duplicate_path, Some(json!({ "patch": patch }))).await;
                assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
                assert_eq!(error["error"], "bad_patch");
            }
            let (_, after) = request(&router, Method::GET, "/tasks", None).await;
            assert_eq!(after["tasks"], before["tasks"]);

            let patch = json!({ "scale": { "factor": 4 }, "options": { "strength": 0.5 }, "tile": 128 });
            let (status, changed) = request(&router, Method::POST, &duplicate_path, Some(json!({ "patch": patch }))).await;
            assert_eq!(status, StatusCode::OK, "{changed}");
            assert_eq!(changed["recipe"]["source"]["work"], source);
            assert_eq!(changed["recipe"]["tile"], 128);
            assert_eq!(changed["recipe"]["options"]["strength"], 0.5);
            let done = state.jobs.wait(changed["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
            assert_eq!(done["status"], "done", "{done}");
            assert_eq!((done["result"]["width"].as_u64(), done["result"]["height"].as_u64()), (Some(256), Some(256)));
        } else {
            assert_eq!(task["recipe"]["operation"], "refine");
            assert_eq!(made.operation, "refine");
        }
    }

    state.jobs.set_paused(true).await;
    let request_body = json!({
        "kind": "image_upscale", "source_work": source, "mode": "fast",
        "scale": { "kind": "factor", "factor": 2 }, "project": project,
    });
    let (status, task) = request(&router, Method::POST, "/tasks", Some(request_body.clone())).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    let task_id = task["id"].as_str().unwrap();
    let data = root.path().join("data");
    let folder = data.join("tasks").join(task_id);
    assert!(folder.join("batch.json").is_file());
    assert!(folder.join("0").join("job.json").is_file());
    let (status, visible) = request(&router, Method::GET, &format!("/tasks/{task_id}"), None).await;
    assert_eq!(status, StatusCode::OK, "{visible}");
    assert_eq!(visible["status"], "queued");
    assert_eq!(visible["recipe"]["kind"], "image_upscale");
    assert!(visible["recipe"].get("model").is_none());

    let failed_id = uuid::Uuid::new_v4().simple().to_string();
    let failed_folder = data.join("tasks").join(&failed_id);
    std::fs::create_dir_all(failed_folder.join("0").join("job.json")).unwrap();
    let asked = upscale::replay(&request_body, Some(project), None).unwrap();
    assert!(upscale::enqueue(create_api::deps(&state), asked, Some((failed_id.clone(), false))).await.is_err());
    assert!(!failed_folder.exists());
    let (status, _) = request(&router, Method::GET, &format!("/tasks/{failed_id}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let orphan = data.join("tasks").join("unsubmitted");
    std::fs::create_dir(&orphan).unwrap();
    let mut before_enqueue: Value = serde_json::from_slice(&std::fs::read(folder.join("batch.json")).unwrap()).unwrap();
    before_enqueue["id"] = json!("unsubmitted");
    before_enqueue["units"][0]["job_id"] = json!("");
    std::fs::write(orphan.join("batch.json"), before_enqueue.to_string()).unwrap();

    let reopened = AppState::new(root.path());
    assert!(!orphan.exists());
    let reloaded = create_api::deps(&reopened);
    let visible = crate::create::task_view(&reloaded, task_id).await.unwrap();
    assert_eq!(visible["status"], "interrupted");
    assert_eq!(visible["units"][0]["job_id"], task["units"][0]["job_id"]);
    assert_eq!(visible["recipe"]["source_work"], source);
    let continued = crate::create::resume_task(&reloaded, task_id).await.unwrap();
    let job = continued["units"][0]["job_id"].as_str().unwrap();
    assert_ne!(Some(job), task["units"][0]["job_id"].as_str());
    let done = reopened.jobs.wait(job, 15).await.unwrap();
    assert_eq!(done["status"], "done", "{done}");
    let work = reopened.library.get(done["result"]["work"].as_str().unwrap()).unwrap().work;
    assert_eq!(work.task.as_deref(), Some(task_id));
    assert_eq!(work.project.as_deref(), request_body["project"].as_str());
}

#[tokio::test]
async fn http_and_mcp_start_individual_tile_recipes() {
    const CHILD: &str = "ART_TEST_UPSCALE_TILE_RECIPE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::upscale_api::tests::http_and_mcp_start_individual_tile_recipes",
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

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::bare()));
    let router = crate::build_router(state.clone());
    let mut picture = library::tests::new_work("source", 7);
    let original = Pixels::filled(920, 23, 4, 80);
    picture.image = original.clone();
    picture.task = None;
    let source = state.library.add(picture).unwrap().id;

    let (status, catalogue) = request(&router, Method::POST, "/mcp", Some(json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}
    }))).await;
    assert_eq!(status, StatusCode::OK, "{catalogue}");
    let tool = catalogue["result"]["tools"].as_array().unwrap().iter()
        .find(|tool| tool["name"] == "image_upscale").unwrap();
    let schema = &tool["inputSchema"]["properties"]["tile_recipe"];
    assert_eq!(schema["properties"]["tile"]["const"], 1024);
    assert_eq!(schema["properties"]["tiles"]["items"]["properties"]["region_prompt"]["type"], "string");
    assert_eq!(schema["additionalProperties"], false);
    assert!(schema["properties"].get("overlap").is_none());
    let overlap_description = schema["description"].as_str().unwrap();
    for term in ["binary32", "double precision", "0.33333333 gives 128"] {
        assert!(overlap_description.contains(term), "{overlap_description}");
    }

    let tile = |x, strength, region| json!({
        "x": x, "y": 0, "width": 1024, "height": 46, "strength": strength,
        "source_crop": { "source_work": source, "x": x, "y": 0, "width": 1024, "height": 46 },
        "material_prompt": "surface", "region_prompt": region, "model": "mock", "loras": []
    });
    let body = json!({
        "source_work": source, "mode": "huge", "scale": { "kind": "factor", "factor": 2 },
        "options": { "model": "mock", "strength": 0.5, "steps": 1 },
        "tile_recipe": {
            "version": 1, "tile": 1024,
            "tiles": [tile(0, 0.25, "stone"), tile(816, 0.75, "metal")]
        }
    });
    let query = library::Query { limit: 10, with_purposes: true, ..Default::default() };

    let mut wrong_overlap = body.clone();
    wrong_overlap["tile"] = json!(1024);
    wrong_overlap["options"]["seed"] = json!(81);
    let serialized = wrong_overlap.to_string();
    let duplicate_overlap = format!(
        r#"{{"overlap":64,"overlap":208,{}"#,
        serialized.strip_prefix('{').unwrap()
    );
    let (status, error) = request_raw(&router, Method::POST, "/upscale", Body::from(duplicate_overlap)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(error["error"], "upscale_request_invalid");
    assert!(state.jobs.list(None).await.is_empty());
    assert_eq!(state.library.list(&query).unwrap().works.len(), 1);

    wrong_overlap["overlap"] = json!(64);
    let mut bypass = wrong_overlap.clone();
    bypass["tile_recipe"]["overlap"] = json!(64);
    let mut nested_match = bypass.clone();
    nested_match["overlap"] = json!(208);
    nested_match["tile_recipe"]["overlap"] = json!(208);
    let mut nested_null = nested_match.clone();
    nested_null["tile_recipe"]["overlap"] = Value::Null;
    let mut fractional = body.clone();
    fractional["tile_recipe"]["tiles"][1]["strength"] = json!(0.33333333);
    let mut fractional_wrong_overlap = fractional.clone();
    fractional_wrong_overlap["overlap"] = json!(127);
    for invalid in [bypass, wrong_overlap, nested_match, nested_null, fractional_wrong_overlap] {
        let (status, error) = request(&router, Method::POST, "/upscale", Some(invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
        assert_eq!(error["error"], "upscale_request_invalid");
        assert!(state.jobs.list(None).await.is_empty());
        assert_eq!(state.library.list(&query).unwrap().works.len(), 1);
    }

    let mut outside_plan = body.clone();
    outside_plan["tile_recipe"]["tiles"][1]["x"] = json!(817);
    outside_plan["tile_recipe"]["tiles"][1]["source_crop"]["x"] = json!(817);
    let (status, error) = request(&router, Method::POST, "/upscale", Some(outside_plan)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(error["error"], "upscale_request_invalid");
    assert!(state.jobs.list(None).await.is_empty());
    assert_eq!(state.library.list(&query).unwrap().works.len(), 1);

    let mut unknown_model = body.clone();
    unknown_model["tile_recipe"]["tiles"][1]["model"] = json!("missing-model");
    let queued = call(&router, "image_upscale", unknown_model).await;
    let end = state.jobs.wait(queued["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "error", "{end}");
    assert_eq!(end["error_details"]["code"], "unknown_model", "{end}");
    assert_eq!(state.library.list(&query).unwrap().works.len(), 1);

    let (status, direct) = request(&router, Method::POST, "/upscale", Some(body.clone())).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{direct}");
    let end = state.jobs.wait(direct["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let saved = state.library.get(end["result"]["work_id"].as_str().unwrap()).unwrap().work;
    let direct_pixels = state.library.pixels(&saved.id).unwrap();
    let seed = saved.recipe["options"]["seed"].as_u64().unwrap();

    let mut agent_body = body.clone();
    agent_body["tile"] = json!(1024);
    agent_body["overlap"] = json!(208);
    agent_body["options"]["seed"] = json!(seed);
    agent_body["tile_recipe"]["tiles"][0]["region_prompt"] = json!("metal");
    agent_body["tile_recipe"]["tiles"][1]["region_prompt"] = json!("stone");
    let queued = call(&router, "image_upscale", agent_body.clone()).await;
    let end = state.jobs.wait(queued["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let agent = state.library.get(end["result"]["work_id"].as_str().unwrap()).unwrap().work;

    for (work, input) in [(&saved, &body), (&agent, &agent_body)] {
        assert_eq!((work.width, work.height), (1840, 46));
        assert_eq!(work.parent.as_ref().unwrap().work, source);
        assert_eq!(work.recipe["tile"], 1024);
        assert_eq!(work.recipe["overlap"], 208);
        assert_eq!(work.recipe["tile_recipe"]["overlap"], 208);
        assert_eq!(work.recipe["tile_recipe"]["tiles"], input["tile_recipe"]["tiles"]);
        let passes = work.recipe["passes"].as_array().unwrap();
        assert_eq!(passes.len(), 2);
        for (pass, x) in passes.iter().zip([0, 816]) {
            assert_eq!(pass["x"], x);
            assert_eq!(pass["origin"]["seed"], seed);
        }
    }
    let agent_pixels = state.library.pixels(&agent.id).unwrap();
    for range in [0..816, 1024..1840] {
        assert!(range.into_iter().any(|x| direct_pixels.pixel(x, 23) != agent_pixels.pixel(x, 23)));
    }

    let (status, replay) = request(&router, Method::POST, "/tasks", Some(json!({
        "kind": "image_upscale_replay", "work_id": saved.id
    }))).await;
    assert_eq!(status, StatusCode::OK, "{replay}");
    assert_eq!(replay["recipe"]["tile_recipe"], saved.recipe["tile_recipe"]);
    let end = state.jobs.wait(replay["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let copy = end["result"]["work_id"].as_str().unwrap();
    assert_ne!(copy, saved.id);
    let repeated = state.library.get(copy).unwrap().work;
    assert_eq!(repeated.recipe["overlap"], 208);
    assert_eq!(repeated.recipe["tile_recipe"], saved.recipe["tile_recipe"]);
    assert_eq!(repeated.origin.seed, seed);
    assert_eq!(state.library.pixels(copy).unwrap(), direct_pixels);

    let (status, implicit) = request(&router, Method::POST, "/upscale", Some(fractional.clone())).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{implicit}");
    fractional["overlap"] = json!(128);
    let explicit = call(&router, "image_upscale", fractional).await;
    for queued in [implicit, explicit] {
        let end = state.jobs.wait(queued["job_id"].as_str().unwrap(), 30).await.unwrap();
        assert_eq!(end["status"], "done", "{end}");
        let work = state.library.get(end["result"]["work_id"].as_str().unwrap()).unwrap().work;
        assert_eq!(work.recipe["overlap"], 128);
        assert_eq!(work.recipe["tile_recipe"]["overlap"], 128);
    }
    assert_eq!(library::read_pixels(&state.library.image(&source).unwrap(), 4).unwrap(), original);
}

#[tokio::test]
async fn replay_saved_upscale_keeps_the_recipe_and_destination() {
    const CHILD: &str = "ART_TEST_UPSCALE_REPLAY_WORK_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "app::upscale_api::tests::replay_saved_upscale_keeps_the_recipe_and_destination",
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

    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::new(root.path());
    state.set_engines(std::sync::Arc::new(Engines::bare()));
    let router = crate::build_router(state.clone());
    let original = state.projects.create(Some("Original")).unwrap().id;
    let destination = state.projects.create(Some("Destination")).unwrap().id;
    let mut picture = library::tests::new_work("source", 7);
    picture.image = Pixels::filled(64, 64, 4, 80);
    picture.task = None;
    picture.project = Some(original.clone());
    let source = state.library.add(picture).unwrap().id;

    let (status, first_render) = request(
        &router,
        Method::POST,
        "/upscale",
        Some(json!({
            "source_work": source, "pid": original, "mode": "huge",
            "scale": {"kind": "factor", "factor": 4}, "tile": 64, "overlap": 0,
            "options": {"model": "mock", "strength": 0.75, "steps": 1, "seed": u64::MAX, "prompt": "detail"}
        })),
    ).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{first_render}");
    let rendered = state
        .jobs
        .wait(first_render["job_id"].as_str().unwrap(), 30)
        .await
        .unwrap();
    assert_eq!(rendered["status"], "done", "{rendered}");
    let saved_id = rendered["result"]["work"].as_str().unwrap();
    let saved = state.library.get(saved_id).unwrap().work;
    assert_eq!(saved.project.as_deref(), Some(original.as_str()));
    assert_eq!(saved.origin.seed, u64::MAX);
    assert_eq!(saved.recipe["options"]["seed"].as_u64(), Some(u64::MAX));

    state.jobs.set_paused(true).await;
    let waiting = state
        .jobs
        .enqueue(
            JobMeta::new(JobKind::Image, None),
            Box::new(|_| Ok(json!({}))),
        )
        .await
        .unwrap();
    let body = json!({
        "kind": "image_upscale_replay", "work_id": saved_id, "project": destination, "first": true
    });
    let (status, replayed) = request(&router, Method::POST, "/tasks", Some(body.clone())).await;
    assert_eq!(status, StatusCode::OK, "{replayed}");
    assert_eq!(replayed["units"].as_array().unwrap().len(), 1);
    assert_eq!(replayed["units"][0]["seed"].as_u64(), Some(u64::MAX));
    assert_eq!(replayed["recipe"]["source_work"], source);
    assert_eq!(replayed["recipe"]["source"]["work"], source);
    for field in ["mode", "scale", "tile", "overlap", "options"] {
        assert_eq!(replayed["recipe"][field], saved.recipe[field], "{field}");
    }
    let job = replayed["units"][0]["job_id"].as_str().unwrap();
    assert_eq!(state.jobs.snapshot(job).await.unwrap()["position"], 0);
    assert_eq!(state.jobs.snapshot(&waiting).await.unwrap()["position"], 1);

    let add_saved = |recipe: Value, parent: &str| {
        let mut entry = library::tests::new_work("imported result", 4);
        entry.recipe = recipe;
        entry.operation = "upscale".into();
        entry.parent = Some(library::Parent {
            work: parent.into(),
            relation: "upscale".into(),
        });
        state.library.add(entry).unwrap().id
    };
    let missing = uuid::Uuid::new_v4().simple().to_string();
    let forged = add_saved(saved.recipe.clone(), saved_id);
    let mut no_seed = saved.recipe.clone();
    no_seed["options"]["seed"] = Value::Null;
    let no_seed = add_saved(no_seed, &source);
    let mut no_steps = saved.recipe.clone();
    no_steps["options"]["steps"] = Value::Null;
    let no_steps = add_saved(no_steps, &source);
    let mut missing_source = saved.recipe.clone();
    missing_source["source_work"] = json!(missing);
    let missing_source = add_saved(missing_source, &missing);
    for (work_id, expected_status, code) in [
        (&source, StatusCode::BAD_REQUEST, "upscale_request_invalid"),
        (&forged, StatusCode::BAD_REQUEST, "upscale_request_invalid"),
        (&no_seed, StatusCode::BAD_REQUEST, "upscale_request_invalid"),
        (
            &no_steps,
            StatusCode::BAD_REQUEST,
            "upscale_request_invalid",
        ),
        (&missing, StatusCode::NOT_FOUND, "work_not_found"),
        (&missing_source, StatusCode::NOT_FOUND, "work_not_found"),
    ] {
        let mut invalid = body.clone();
        invalid["work_id"] = json!(work_id);
        let (status, response) = request(&router, Method::POST, "/tasks", Some(invalid)).await;
        assert_eq!(status, expected_status, "{work_id}: {response}");
        assert_eq!(response["error"], code);
    }

    let mut unknown_project = body.clone();
    unknown_project["project"] = json!(missing);
    let (status, response) = request(&router, Method::POST, "/tasks", Some(unknown_project)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{response}");
    assert_eq!(response["error"], "project_not_found");
    for field in ["source_work", "scale", "seed", "options", "recipe"] {
        let mut override_body = body.clone();
        override_body[field] = json!(1);
        let (status, response) =
            request(&router, Method::POST, "/tasks", Some(override_body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{field}: {response}");
        assert_eq!(response["error"], "upscale_request_invalid");
    }
    let (status, listed) = request(&router, Method::GET, "/tasks", None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);

    state.jobs.set_paused(false).await;
    let result = state.jobs.wait(job, 30).await.unwrap();
    assert_eq!(result["status"], "done", "{result}");
    let repeated = state
        .library
        .get(result["result"]["work"].as_str().unwrap())
        .unwrap()
        .work;
    assert_ne!(repeated.id, saved.id);
    assert_eq!(repeated.parent.unwrap().work, source);
    assert_eq!(repeated.project.as_deref(), Some(destination.as_str()));
    assert_eq!(repeated.origin.model, saved.origin.model);
    assert_eq!(repeated.origin.seed, u64::MAX);
    assert_eq!(repeated.recipe["options"], saved.recipe["options"]);
    assert_eq!(
        (repeated.width, repeated.height),
        (saved.width, saved.height)
    );
    assert_eq!(
        state.library.pixels(&repeated.id).unwrap(),
        state.library.pixels(saved_id).unwrap()
    );
    state.jobs.wait(&waiting, 30).await.unwrap();
}
