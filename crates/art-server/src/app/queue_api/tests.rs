use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use art_engine_api::{validate, CancelFlag, Engine, EngineError, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile, ModelSet, Operation, Output, Pixels, Plan, Request as EngineRequest, Sink};
use art_engine_mock::MockEngine;
use axum::body::Body;
use axum::http::{header, Request};
use tower::ServiceExt;

use super::*;
use crate::engines::{rules::Rules, testing::FakeMachine, Engines, Entry};

const EDIT_FIXTURE: &str = "queue-edit-fixture";

struct QueueEditEngine(MockEngine);

impl Engine for QueueEditEngine {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.0.describe();
        manifest.id = EDIT_FIXTURE.into();
        manifest.families[0].caps.edit_by_words = true;
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.0.probe(path)
    }

    fn plan(&self, _set: &ModelSet, request: &EngineRequest, _budget: &MemoryBudget) -> Result<Plan, EngineError> {
        validate(&self.describe().families[0], request)?;
        Ok(Plan { fit: Fit::Fits, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "synthetic".into() })
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.0.load(set, budget)
    }

    fn unload(&self) {
        self.0.unload();
    }

    fn loaded(&self) -> Option<Loaded> {
        self.0.loaded()
    }

    fn run(&self, request: &EngineRequest, cancel: &CancelFlag, _sink: &mut dyn Sink) -> Result<Output, EngineError> {
        validate(&self.describe().families[0], request)?;
        assert_eq!(request.operation, Operation::Edit);
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        Ok(Output {
            image: request.source.as_ref().expect("validated edit source").image.clone(),
            seed: request.seed,
            settings: request.raw.clone(),
            timings: Default::default(),
            peak_vram_bytes: None,
            peak_source: None,
        })
    }
}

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

#[tokio::test]
async fn runtime_reset_only_reaches_the_stopping_child_once() {
    use crate::jobs::{self, JobKind, JobMeta};
    let root = tempfile::tempdir().unwrap();
    let state = AppState::new(root.path());
    let q = state.jobs.clone();
    let app = crate::build_router(state);
    let (bound, ready) = tokio::sync::oneshot::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let (signal, signals) = std::sync::mpsc::channel();
    let body: jobs::JobFn = Box::new(move |_| {
        let _guard = jobs::bind_runtime_reset(move || signal.send(()).is_ok());
        bound.send(()).unwrap();
        wait.recv_timeout(Duration::from_secs(10)).unwrap();
        jobs::fail_details(json!({"code":jobs::ENGINE_PROCESS_EXITED}));
        Err("broken pipe during load".to_string())
    });
    let id = q.enqueue(JobMeta::new(JobKind::Image, None).with_task("series"), body).await.unwrap();
    ready.await.unwrap();
    let route = "/tasks/series/stop";
    let reset = || Some(json!({"when":"restart_runtime", "job_id":id}));
    assert_eq!(call(&app, "POST", route, Some(json!({"when":"restart_runtime"}))).await.0, StatusCode::BAD_REQUEST);
    q.stop(&Target::Task("series".into()), false).await.unwrap();
    assert_eq!(call(&app, "POST", route, reset()).await.0, StatusCode::CONFLICT);
    q.stop(&Target::Task("series".into()), true).await.unwrap();
    assert_eq!(call(&app, "POST", "/tasks/other/stop", reset()).await.0, StatusCode::CONFLICT);
    assert!(!q.restart_runtime("series", "stale").await);
    assert!(signals.try_recv().is_err());
    assert_eq!(call(&app, "POST", route, reset()).await, (StatusCode::OK, json!({"reset":true})));
    assert_eq!(call(&app, "POST", route, reset()).await.0, StatusCode::CONFLICT);
    assert_eq!(signals.try_iter().count(), 1);
    release.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while q.snapshot(&id).await.unwrap()["status"] == "running" {
            tokio::task::yield_now().await;
        }
    }).await.unwrap();
    assert_eq!(q.snapshot(&id).await.unwrap()["status"], "cancelled");
}

fn recipe(count: u32) -> Value {
    json!({ "model": "mock", "prompt": "route", "width": 64, "height": 64, "steps": 3, "seed": 5, "count": count })
}

async fn until_task(app: &axum::Router, id: &str, status: &str) -> Value {
    for _ in 0..1000 {
        let (_, task) = call(app, "GET", &format!("/tasks/{id}"), None).await;
        if task["status"] == status {
            return task;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("task {id} did not reach {status}");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn the_queue_is_paused_ordered_stopped_and_cleared_through_its_routes() {
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));

    let (status, state) = call(&app, "POST", "/queue/pause", Some(json!({}))).await;
    assert_eq!((status, state["paused"].clone()), (StatusCode::OK, json!(true)));
    let (_, jobs) = call(&app, "GET", "/jobs", None).await;
    assert_eq!(jobs["queue"]["paused"], true);

    let (status, wrong) = call(&app, "POST", "/tasks", Some(json!({ "model": "mock", "first": "yes" }))).await;
    assert_eq!((status, wrong["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")));
    let (status, a) = call(&app, "POST", "/tasks", Some(recipe(2))).await;
    assert_eq!(status, StatusCode::OK, "{a}");
    let mut with_first = recipe(1);
    with_first["first"] = json!(true);
    let (_, b) = call(&app, "POST", "/tasks", Some(with_first)).await;
    let (a_id, b_id) = (a["id"].as_str().unwrap(), b["id"].as_str().unwrap());
    let (_, listed) = call(&app, "GET", "/tasks", None).await;
    assert_eq!(listed["tasks"].as_array().unwrap().len(), 2);
    let (_, before) = call(&app, "GET", &format!("/tasks/{a_id}"), None).await;
    assert_eq!((before["status"].as_str(), before["units"][0]["position"].as_u64()), (Some("queued"), Some(1)));
    assert_eq!(before["recipe"].get("first"), None);

    let job = a["units"][0]["job_id"].as_str().unwrap();
    let (status, moved) = call(&app, "POST", &format!("/jobs/{job}/move"), Some(json!({ "to": "top" }))).await;
    assert_eq!((status, moved["jobs"][0]["position"].as_u64()), (StatusCode::OK, Some(0)));
    let (status, refused) = call(&app, "POST", &format!("/jobs/{job}/move"), Some(json!({ "to": "sideways" }))).await;
    assert_eq!((status, refused["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")));
    let (_, placed) = call(&app, "POST", &format!("/jobs/{job}/move"), Some(json!({ "to": 2 }))).await;
    assert_eq!(placed["jobs"][0]["position"], 2);
    let (status, removed) = call(&app, "POST", &format!("/jobs/{job}/remove"), Some(json!({}))).await;
    assert_eq!((status, removed["jobs"][0]["status"].as_str(), removed["queue"]["removed"].as_u64()), (StatusCode::OK, Some("removed"), Some(1)));
    let (status, again) = call(&app, "POST", &format!("/jobs/{job}/remove"), Some(json!({}))).await;
    assert_eq!((status, again["error"].as_str()), (StatusCode::CONFLICT, Some("not_waiting")));
    let (status, back) = call(&app, "POST", &format!("/jobs/{job}/restore"), Some(json!({}))).await;
    assert_eq!((status, back["jobs"][0]["status"].as_str()), (StatusCode::OK, Some("queued")));
    let (status, lost) = call(&app, "POST", "/jobs/nothing/restore", Some(json!({}))).await;
    assert_eq!((status, lost["error"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));

    let (status, stopped) = call(&app, "POST", &format!("/tasks/{b_id}/stop"), Some(json!({ "when": "after_current" }))).await;
    assert_eq!((status, stopped["status"].as_str(), stopped["stopped"]["waiting_cancelled"].as_u64()), (StatusCode::OK, Some("cancelled"), Some(1)));
    let (status, nothing) = call(&app, "POST", &format!("/tasks/{b_id}/stop"), Some(json!({ "when": "now" }))).await;
    assert_eq!((status, nothing["error"].as_str()), (StatusCode::CONFLICT, Some("nothing_to_do")));
    assert!(nothing["detail"].as_str().unwrap().contains("nothing to stop"));
    let (status, wrong) = call(&app, "POST", &format!("/tasks/{b_id}/stop"), Some(json!({ "when": "later" }))).await;
    assert_eq!((status, wrong["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")));
    let (status, lost) = call(&app, "GET", "/tasks/nothing", None).await;
    assert_eq!((status, lost["error"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));

    let (status, repeated) = call(&app, "POST", &format!("/tasks/{a_id}/repeat"), Some(json!({}))).await;
    assert_eq!((status, repeated["units"][1]["seed"].as_u64()), (StatusCode::OK, Some(6)));
    let (status, changed) = call(&app, "POST", &format!("/tasks/{a_id}/duplicate"), Some(json!({ "patch": { "prompt": "other", "count": 1 } }))).await;
    assert_eq!((status, changed["recipe"]["prompt"].as_str()), (StatusCode::OK, Some("other")));
    let (status, bad) = call(&app, "POST", &format!("/tasks/{a_id}/duplicate"), Some(json!({ "patch": { "nothing": 1 } }))).await;
    assert_eq!((status, bad["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_patch")));
    let (status, none) = call(&app, "POST", &format!("/tasks/{a_id}/retry"), Some(json!({}))).await;
    assert_eq!((status, none["error"].as_str()), (StatusCode::CONFLICT, Some("nothing_to_do")));
    let (status, none) = call(&app, "POST", &format!("/tasks/{a_id}/continue"), Some(json!({}))).await;
    assert_eq!((status, none["error"].as_str()), (StatusCode::CONFLICT, Some("nothing_to_do")));

    let (_, state) = call(&app, "POST", "/queue/resume", Some(json!({}))).await;
    assert_eq!(state["paused"], false);
    until_task(&app, a_id, "done").await;
    until_task(&app, repeated["id"].as_str().unwrap(), "done").await;
    until_task(&app, changed["id"].as_str().unwrap(), "done").await;
    for invalid in [json!({"what": null}), json!({"what": 1}), json!([])] {
        assert_eq!(call(&app, "POST", "/jobs/clear", Some(invalid)).await.0, StatusCode::BAD_REQUEST);
    }
    let (status, successes) = call(&app, "POST", "/jobs/clear", Some(json!({"what": "done"}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(successes, json!({"tasks": 3, "jobs": 5}));
    let (_, kept) = call(&app, "GET", &format!("/tasks/{b_id}"), None).await;
    assert_eq!(kept["status"], "cancelled");
    let (status, cleared) = call(&app, "POST", "/jobs/clear", Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared, json!({"tasks": 1, "jobs": 1}));
    let (_, listed) = call(&app, "GET", "/tasks", None).await;
    assert!(listed["tasks"].as_array().unwrap().is_empty());
    let (status, bad) = call(&app, "POST", "/jobs/clear", Some(json!({ "what": "bogus" }))).await;
    assert_eq!((status, bad["error"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")));
    let (status, empty) = call(&app, "POST", "/jobs/clear", Some(json!({ "what": "all" }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((empty["tasks"].as_u64(), empty["jobs"].as_u64()), (Some(0), Some(0)));
    let copy_id = changed["id"].as_str().unwrap();
    let (status, cleared_copy) = call(&app, "GET", &format!("/tasks/{copy_id}"), None).await;
    assert_eq!((status, cleared_copy["error"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));

    let (status, nothing) = call(&app, "POST", "/queue/cancel", Some(json!({}))).await;
    assert_eq!((status, nothing["error"].as_str()), (StatusCode::CONFLICT, Some("nothing_to_do")));
}

#[tokio::test]
async fn projectless_generation_keeps_the_recipe_history_chat_repeat_and_edit() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(AppState::new(root.path()));
    let (status, task) = call(&app, "POST", "/tasks", Some(recipe(1))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    let id = task["id"].as_str().unwrap();
    let done = until_task(&app, id, "done").await;
    let work = done["units"][0]["work"].as_str().unwrap();
    let (status, original) = call(&app, "GET", &format!("/works/{work}"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(original["project"].is_null());
    assert_eq!(original["recipe"]["prompt"], "route");
    let (status, history) = call(&app, "GET", "/prompts/history", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["history"][0]["prompt"], "route");
    let append = json!({"work_id":work,"action":"append","revision":0,"question":"Color?","answer":"Blue"});
    let (status, chat) = call(&app, "POST", "/assistant/history", Some(append)).await;
    assert_eq!(status, StatusCode::OK, "{chat}");
    let (status, repeat) = call(&app, "POST", &format!("/tasks/{id}/repeat"), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{repeat}");
    let repeat = until_task(&app, repeat["id"].as_str().unwrap(), "done").await;
    assert_eq!(repeat["units"][0]["seed"], done["units"][0]["seed"]);
    assert_ne!(repeat["units"][0]["work"], work);
    let mut edit = recipe(1);
    edit["operation"] = json!("refine");
    edit["source"] = json!({"work":work, "strength":0.5});
    let (status, edit) = call(&app, "POST", "/tasks", Some(edit)).await;
    assert_eq!(status, StatusCode::OK, "{edit}");
    let edit = until_task(&app, edit["id"].as_str().unwrap(), "done").await;
    let edited = edit["units"][0]["work"].as_str().unwrap();
    let (_, child) = call(&app, "GET", &format!("/works/{edited}"), None).await;
    assert_eq!(child["parent"]["work"], work);
    assert!(child["project"].is_null());
    let reopened = crate::build_router(AppState::new(root.path()));
    let read = json!({"work_id":work,"action":"read"});
    assert_eq!(call(&reopened, "POST", "/assistant/history", Some(read)).await.1, chat);
    assert_eq!(call(&reopened, "GET", &format!("/works/{work}"), None).await.1, original);
}

#[tokio::test]
async fn duplicate_fill_edit_preserves_recipes_and_seeds_and_rejects_a_deleted_mask() {
    let root = tempfile::tempdir().unwrap();
    let mut state = crate::AppState::new(root.path());
    let mut edit_model = MockEngine::set();
    edit_model.id = EDIT_FIXTURE.into();
    let edit_engine = Entry {
        id: EDIT_FIXTURE.into(),
        engine: Arc::new(QueueEditEngine(MockEngine::new(Duration::ZERO))),
        own_sets: vec![edit_model],
    };
    let memory = FakeMachine::new(Vec::new(), 8 << 30);
    state.set_engines(Arc::new(Engines::on_machine(edit_engine, memory, Rules::default)));

    let mut work = crate::library::tests::new_work("source", 7);
    work.image = Pixels::filled(64, 64, 3, 80);
    work.task = None;
    let source = state.library.add(work).unwrap().id;
    let source_path = state.library.image(&source).unwrap();
    let source_bytes = std::fs::read(&source_path).unwrap();

    let mask = image::GrayImage::from_fn(64, 64, |x, _| image::Luma([if x < 32 { 255 } else { 0 }]));
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageLuma8(mask).write_to(&mut png, image::ImageFormat::Png).unwrap();
    let mask = state.library.add_input(png.get_ref()).unwrap().id;
    let mask_path = state.library.input(&mask).unwrap();
    let app = crate::build_router(state);

    let mut fill = recipe(2);
    fill["operation"] = json!("fill");
    fill["source"] = json!({ "work": source, "strength": 0.75 });
    fill["mask"] = json!({ "input": mask });
    let mut edit = recipe(2);
    edit["model"] = json!(EDIT_FIXTURE);
    edit["operation"] = json!("edit");
    edit["source"] = json!({ "work": source, "strength": 0.625 });
    edit["seed"] = json!(23);

    let (status, fill_task) = call(&app, "POST", "/tasks", Some(fill)).await;
    assert_eq!(status, StatusCode::OK, "{fill_task}");
    let (status, edit_task) = call(&app, "POST", "/tasks", Some(edit)).await;
    assert_eq!(status, StatusCode::OK, "{edit_task}");

    for (task, operation, seeds) in [(&fill_task, "fill", [5, 6]), (&edit_task, "edit", [23, 24])] {
        let id = task["id"].as_str().unwrap();
        let original = until_task(&app, id, "done").await;
        assert_eq!(original["recipe"]["operation"], operation);
        assert_eq!(original["recipe"]["source"]["work"], source);
        if operation == "fill" {
            assert_eq!(original["recipe"]["mask"]["input"], mask);
        }
        let path = format!("/tasks/{id}/duplicate");
        let (status, copy) = call(&app, "POST", &path, Some(json!({ "patch": { "prompt": "changed prompt" } }))).await;
        assert_eq!(status, StatusCode::OK, "{copy}");
        let copy_id = copy["id"].as_str().unwrap();
        assert_ne!(copy_id, id);
        let saved_copy = until_task(&app, copy_id, "done").await;
        let mut expected = original["recipe"].clone();
        expected["prompt"] = json!("changed prompt");
        assert_eq!(copy["recipe"], expected);
        assert_eq!(saved_copy["recipe"], expected);

        let (status, unchanged) = call(&app, "GET", &format!("/tasks/{id}"), None).await;
        assert_eq!(status, StatusCode::OK, "{unchanged}");
        assert_eq!(unchanged["recipe"], original["recipe"]);
        assert_eq!(unchanged["units"], original["units"]);
        for (index, seed) in seeds.into_iter().enumerate() {
            assert_eq!(original["units"][index]["seed"], seed);
            assert_eq!(copy["units"][index]["seed"], seed);
            assert_eq!(saved_copy["units"][index]["seed"], seed);
            assert_ne!(saved_copy["units"][index]["job_id"], original["units"][index]["job_id"]);
        }
    }
    assert_eq!(std::fs::read(source_path).unwrap(), source_bytes);

    let (status, before) = call(&app, "GET", "/tasks", None).await;
    assert_eq!(status, StatusCode::OK, "{before}");
    assert_eq!(before["tasks"].as_array().unwrap().len(), 4);
    std::fs::remove_file(mask_path).unwrap();
    let fill_id = fill_task["id"].as_str().unwrap();
    let (status, refused) = call(&app, "POST", &format!("/tasks/{fill_id}/duplicate"), Some(json!({ "patch": { "prompt": "cannot fill" } }))).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{refused}");
    assert_eq!(refused["error"], "work_not_found");
    assert!(refused["detail"].as_str().unwrap().contains(mask.as_str()), "{refused}");
    let (status, after) = call(&app, "GET", "/tasks", None).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    assert_eq!(after["tasks"], before["tasks"]);
}

#[tokio::test]
async fn duplicate_detail_zones_changes_only_the_copy_and_rejects_invalid_patches() {
    let root = tempfile::tempdir().unwrap();
    let state = crate::AppState::new(root.path());
    let mut work = crate::library::tests::new_work("source", 7);
    work.image = art_engine_api::Pixels::filled(64, 64, 4, 80);
    work.task = None;
    let source = state.library.add(work).unwrap().id;
    let app = crate::build_router(state.clone());
    let (status, task) = call(&app, "POST", "/tasks", Some(json!({
        "kind": "image_detail_zones",
        "source_work": source,
        "settings": { "expansion": 4, "blend": 5, "softness": 6 },
        "min_score": 0.5,
        "class_options": { "0": { "model": "mock", "strength": 0.6 } },
        "zones": [{ "class": 0, "box": [20, 18, 40, 42], "score": 0.9, "seed": 23, "steps": 1 }],
    }))).await;
    assert_eq!(status, StatusCode::OK, "{task}");
    let id = task["id"].as_str().unwrap();
    let original = until_task(&app, id, "done").await;
    state.jobs.set_paused(true).await;

    let duplicate_path = format!("/tasks/{id}/duplicate");
    let (status, copy) = call(&app, "POST", &duplicate_path, Some(json!({ "patch": { "settings": { "blend": 9 } } }))).await;
    assert_eq!(status, StatusCode::OK, "{copy}");
    let copy_id = copy["id"].as_str().unwrap();
    assert_ne!(copy_id, id);
    let queued = until_task(&app, copy_id, "queued").await;
    let mut expected = original["recipe"].clone();
    expected["settings"]["blend"] = json!(9);
    assert_eq!(copy["recipe"], expected);
    assert_eq!(queued["recipe"], expected);
    assert_eq!(queued["units"][0]["seed"], 23);
    assert_ne!(queued["units"][0]["job_id"], original["units"][0]["job_id"]);
    let (_, unchanged) = call(&app, "GET", &format!("/tasks/{id}"), None).await;
    assert_eq!(unchanged["recipe"], original["recipe"]);

    let (_, tasks_before) = call(&app, "GET", "/tasks", None).await;
    let (_, jobs_before) = call(&app, "GET", "/jobs", None).await;
    for patch in [
        json!({ "source_work": "another-work" }),
        json!({ "settings": { "unknown": null } }),
        json!({ "settings": { "blend": -1 } }),
        json!({ "settings": null }),
    ] {
        let (status, refused) = call(&app, "POST", &duplicate_path, Some(json!({ "patch": patch }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
        assert_eq!(refused["error"], "bad_patch");
    }
    let (_, tasks_after) = call(&app, "GET", "/tasks", None).await;
    let (_, jobs_after) = call(&app, "GET", "/jobs", None).await;
    assert_eq!(tasks_after["tasks"].as_array().unwrap().len(), tasks_before["tasks"].as_array().unwrap().len());
    assert_eq!(jobs_after["jobs"].as_array().unwrap().len(), jobs_before["jobs"].as_array().unwrap().len());
}

#[tokio::test]
async fn cancelling_everything_stops_the_picture_in_hand_and_cancels_the_waiting_ones() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let mut long = recipe(3);
    long["steps"] = json!(4000);
    let (_, task) = call(&app, "POST", "/tasks", Some(long)).await;
    let id = task["id"].as_str().unwrap();
    until_task(&app, id, "running").await;
    let (status, stopped) = call(&app, "POST", "/queue/cancel", Some(json!({}))).await;
    assert_eq!((status, stopped["waiting_cancelled"].as_u64(), stopped["running_stopping"].as_array().map(Vec::len)), (StatusCode::OK, Some(2), Some(1)));
    let ended = until_task(&app, id, "cancelled").await;
    assert_eq!(ended["counts"]["cancelled"], 3);
}

#[tokio::test]
async fn a_service_started_again_finds_the_unfinished_task_interrupted_and_continues_it() {
    let root = tempfile::tempdir().unwrap();
    let first = crate::AppState::new(root.path());
    first.jobs.set_paused(true).await;
    let app = crate::build_router(first);
    let (_, task) = call(&app, "POST", "/tasks", Some(recipe(3))).await;
    let id = task["id"].as_str().unwrap();
    assert_eq!(until_task(&app, id, "queued").await["counts"]["queued"], 3);
    assert!(root.path().join("data").join("tasks").join(id).join("batch.json").is_file());
    assert!(root.path().join("data").join("tasks").join(id).join("2").join("job.json").is_file());

    let again = crate::build_router(crate::AppState::new(root.path()));
    let interrupted = until_task(&again, id, "interrupted").await;
    assert_eq!(interrupted["counts"]["interrupted"], 3);
    let (status, resumed) = call(&again, "POST", &format!("/tasks/{id}/continue"), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{resumed}");
    let done = until_task(&again, id, "done").await;
    assert_eq!(done["counts"]["done"], 3);
    let (_, jobs) = call(&again, "GET", "/jobs", None).await;
    assert_eq!(jobs["queue"]["paused"], false);
}
