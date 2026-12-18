//! The memory of the computer as the arbiter sees it, and the calibration of a model's plans.

use std::sync::{Arc, Mutex};

use art_engine_api::{CancelFlag, CancelKind, EngineError};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::http::{joined, refuse};
use super::Localize;
use crate::engines::{Busy, Doing, Measuring};
use crate::jobs::{self, EnqueueError, JobFn, JobKind, JobMeta};
use crate::{models, AppState};

/// GET /memory — the memory rules, the cards with what a model may take of them, the loaded model and when it
/// leaves, the helpers on the card, the measures of earlier runs and how the last run compared with its plan.
pub(super) async fn status(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    match joined(tokio::task::spawn_blocking(move || engines.memory()).await) {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => response,
    }
}

/// POST /memory/calibrate {model} — queues a job that runs the model at three sizes and keeps what each took, and
/// answers when it ends; the plans of the model are then made from these measures. The pictures are not kept.
/// The job waits its turn behind the pictures queued before it, so no picture runs between its three runs.
pub(super) async fn calibrate(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(id) = body.get("model").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).map(str::to_string) else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "model".to_string(), detail = "the id of a model".to_string()));
    };
    let (resolver, wanted) = (state.engines.clone(), id.clone());
    let resolved = match joined(tokio::task::spawn_blocking(move || models::resolve(&resolver, &wanted)).await) {
        Ok(Some(resolved)) => resolved,
        Ok(None) => return refuse(StatusCode::NOT_FOUND, "unknown_model", t!("create-unknown-model", model = id)),
        Err(response) => return response,
    };
    if state.jobs.state().await["paused"] == true {
        return refuse(StatusCode::CONFLICT, "queue_paused", t!("memory-calibration-paused"));
    }
    let engines = state.engines.clone();
    let failure: Arc<Mutex<Option<Value>>> = Arc::new(Mutex::new(None));
    let failed = failure.clone();
    let meta = JobMeta::new(JobKind::Calibrate, None).with_info(json!({ "model": id, "name": resolved.family.name }));
    let job: JobFn = Box::new(move |progress| {
        let cancel = CancelFlag::new();
        let told = cancel.clone();
        jobs::on_cancel(move || told.request(CancelKind::Abandon));
        let watched = engines.clone();
        jobs::on_stall(move || watched.stall_symptoms().into_iter().map(|symptom| json!(symptom)).collect());
        let request = art_engine_api::Request::new(resolved.family.id.clone(), art_engine_api::Operation::Create, "", resolved.family.defaults.width, resolved.family.defaults.height, 1, 1);
        let report = move |at: Measuring| progress(measuring(at));
        let (answer, detail) = match engines.calibrate(&resolved.model, &resolved.family.id, &cancel, &report) {
            Ok(Ok(calibrated)) => return Ok(json!({ "calibrated": calibrated, "memory": engines.memory() })),
            Ok(Err(EngineError::Cancelled)) => return Err(jobs::CANCELLED.to_string()),
            Err(Busy) => {
                let detail = t!("engines-busy");
                (json!({ "error": "engines_busy", "detail": detail }), detail)
            }
            Ok(Err(error)) => {
                let detail = error.localize();
                let mut answer = engines.explain(&resolved.model, &request, &error, None);
                answer["error"] = json!(error.code());
                answer["detail"] = json!(detail);
                (answer, detail)
            }
        };
        jobs::fail_details(json!({ "code": answer["error"] }));
        *failed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(answer);
        Err(detail)
    });
    let (job_id, ended) = match state.jobs.enqueue_awaitable(meta, job).await {
        Ok(queued) => queued,
        Err(EnqueueError::Store(detail)) => return refuse(StatusCode::INTERNAL_SERVER_ERROR, "queue_store_failed", t!("queue-store-failed", detail = detail)),
        Err(EnqueueError::Conflict { job_id, .. }) => return refuse(StatusCode::CONFLICT, "queue_conflict", t!("queue-conflict", job = job_id)),
    };
    match ended.await {
        Ok(Ok(mut answer)) => {
            answer["job_id"] = json!(job_id);
            Json(answer).into_response()
        }
        Ok(Err(message)) if message == jobs::CANCELLED => refuse(StatusCode::CONFLICT, "cancelled", t!("memory-calibration-cancelled")),
        Ok(Err(message)) => {
            let taken = failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
            match taken {
                Some(mut answer) => {
                    answer["job_id"] = json!(job_id);
                    (StatusCode::CONFLICT, Json(answer)).into_response()
                }
                None => refuse(StatusCode::INTERNAL_SERVER_ERROR, "calibration_failed", message),
            }
        }
        Err(_) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "calibration_lost", t!("memory-calibration-lost", job = job_id)),
    }
}

/// A calibration's progress as the queue takes a picture's: the stages a picture reports, and the step and
/// percent counted over its three runs, so the estimate of the time left covers all of them.
fn measuring(at: Measuring) -> Value {
    let (stage, step, steps, fraction) = match at.doing {
        Doing::Waiting => ("waiting_card", 0, 0, 0.0),
        Doing::Starting => ("starting_engine", 0, 0, 0.0),
        Doing::Engine(progress) => (crate::create::stage_name(progress.stage), progress.step, progress.steps, progress.fraction.clamp(0.0, 1.0)),
    };
    let runs = at.runs.max(1) as u32;
    let mut event = json!({
        "stage": stage,
        "pct": (((at.run as f32 + fraction) / runs as f32) * 100.0).round() as u32,
        "run": at.run + 1,
        "runs": runs,
        "width": at.width,
        "height": at.height,
    });
    if steps > 0 {
        event["step"] = json!(at.run as u32 * steps + step);
        event["steps"] = json!(runs * steps);
    }
    event
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request};
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn api() -> (axum::Router, tempfile::TempDir) {
        let root = tempfile::tempdir().unwrap();
        (crate::build_router(crate::AppState::new(root.path())), root)
    }

    /// A refusal of the settings route is plain text: it comes back as a JSON string.
    async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (u16, Value) {
        let builder = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8798");
        let request = match body {
            Some(body) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())))
    }

    #[tokio::test]
    async fn the_memory_route_answers_the_rules_and_a_setting_changes_them() {
        let (app, _dir) = api();
        let (status, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(status, 200, "{memory}");
        assert_eq!(memory["rules"]["mode"], "ram");
        assert_eq!(memory["rules"]["reserve_bytes"], 2u64 << 30);
        assert_eq!(memory["rules"]["idle"], 600);
        assert_eq!(memory["rules"]["pin"], false);
        assert!(memory["cards"].is_array() && memory["measures"].is_array());

        assert_eq!(memory["quants"], json!([]), "no quantization chosen yet");
        for (key, value) in [("memory_mode", "ram"), ("vram_reserve_mb", "3072"), ("vram_limit_mb", "8192"), ("idle_unload_seconds", "0"), ("pin_model", "on"), ("weights", "full"), ("quant.krea2-turbo", "Q4_K_M")] {
            let (status, answer) = call(&app, "POST", "/engine/select", Some(json!({ "key": key, "value": value }))).await;
            assert_eq!(status, 200, "{key}: {answer}");
        }
        let (_, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(memory["quants"], json!([{ "family": "krea2-turbo", "name": "Krea 2 Turbo", "quant": "Q4_K_M", "in_use": false }]), "the choice is named, its files not on disk");
        let (status, _) = call(&app, "POST", "/engine/select", Some(json!({ "key": "quant.krea2-turbo", "value": "auto" }))).await;
        assert_eq!(status, 200);
        let (_, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(memory["quants"], json!([]), "back to the card's choice");
        assert_eq!(memory["rules"], json!({ "mode": "ram", "reserve_bytes": 3u64 << 30, "limit_bytes": 8u64 << 30, "idle": null, "pin": true, "weights": "full" }));

        for (key, value) in [("memory_mode", "turbo"), ("vram_reserve_mb", "1"), ("idle_unload_seconds", "5"), ("pin_model", "yes"), ("quant.krea2-turbo", "Q9_X"), ("quant.no-such-family", "Q4_K_M")] {
            let (status, _) = call(&app, "POST", "/engine/select", Some(json!({ "key": key, "value": value }))).await;
            assert_eq!(status, 400, "{key} = {value} is refused");
        }
    }

    async fn ended(app: &axum::Router, job: &str) -> Value {
        for _ in 0..2000 {
            let (_, answer) = call(app, "GET", &format!("/jobs/{job}"), None).await;
            if matches!(answer["status"].as_str(), Some("done" | "error" | "cancelled")) {
                return answer;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("job {job} did not end");
    }

    /// Regression check 3 on the test engine: a card of 8 GB by the setting, a model of 12 GB.
    #[tokio::test]
    async fn an_eight_gigabyte_limit_stops_a_twelve_gigabyte_model_and_the_exit_makes_the_picture() {
        const GIB: u64 = 1 << 30;
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::AppState::new(root.path());
        state.engines = std::sync::Arc::new(crate::engines::heavy_bench(12 * GIB, 24 * GIB, &state.models_root));
        let app = crate::build_router(state);
        let recipe = json!({ "model": "mock-heavy", "prompt": "a red kite", "width": 1024, "height": 1024, "steps": 4, "seed": 3 });

        let (status, _) = call(&app, "POST", "/engine/select", Some(json!({ "key": "vram_limit_mb", "value": "8192" }))).await;
        assert_eq!(status, 200);
        let (status, automatic) = call(&app, "POST", "/tasks/plan", Some(recipe.clone())).await;
        assert_eq!(status, 200, "{automatic}");
        assert_eq!(automatic["plan"]["fit"], "with_offload");
        assert_eq!(automatic["problems"], json!([]), "{automatic}");
        let (status, _) = call(&app, "POST", "/engine/select", Some(json!({ "key": "memory_mode", "value": "auto" }))).await;
        assert_eq!(status, 200);
        let (status, planned) = call(&app, "POST", "/tasks/plan", Some(recipe.clone())).await;
        assert_eq!(status, 200, "{planned}");
        assert_eq!(planned["plan"]["fit"], "with_offload");
        assert_eq!(planned["memory"]["card_total_bytes"], 8 * GIB);
        assert_eq!(planned["problems"].as_array().map(Vec::len), Some(1), "Create · 1 problem");
        let problem = &planned["problems"][0];
        assert_eq!((problem["code"].as_str(), problem["blocks"].as_bool(), problem["memory"].as_str(), problem["when"].as_str()), (Some("model_larger_than_card"), Some(true), Some("card"), Some("loading")));
        assert!(problem["text"].as_str().is_some_and(|text| text.contains("6.0")), "{problem}");
        assert_eq!(problem["exits"].as_array().map(Vec::len), Some(1), "{problem}");
        let exit = &problem["exits"][0];
        assert_eq!(exit["kind"], "weights_to_ram");
        assert_eq!(exit["setting"], json!({ "key": "memory_mode", "value": "ram" }));

        // a launch past the button (an agent, the queue) is stopped the same way and carries the same exits
        let (status, task) = call(&app, "POST", "/tasks", Some(recipe.clone())).await;
        assert_eq!(status, 200, "{task}");
        let failed = ended(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
        assert_eq!((failed["status"].as_str(), failed["error_details"]["code"].as_str()), (Some("error"), Some("out_of_memory")), "{failed}");
        let failed_exits = failed["error_details"]["problems"][0]["exits"].as_array().unwrap();
        assert_eq!(failed_exits.len(), 1, "{failed}");
        assert_eq!(failed_exits[0]["kind"], exit["kind"]);
        assert_eq!(failed_exits[0]["setting"], exit["setting"]);
        let (status, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(status, 200, "{memory}");
        assert_eq!(memory["status"].get("loaded"), Some(&Value::Null), "{memory}");
        assert_eq!(memory.get("last_run"), Some(&Value::Null), "{memory}");

        // the exit is a click on a setting
        let (status, _) = call(&app, "POST", "/engine/select", Some(json!({ "key": exit["setting"]["key"], "value": exit["setting"]["value"] }))).await;
        assert_eq!(status, 200);
        let (_, replanned) = call(&app, "POST", "/tasks/plan", Some(recipe.clone())).await;
        assert_eq!(replanned["problems"], json!([]), "{replanned}");
        let (_, task) = call(&app, "POST", "/tasks", Some(recipe.clone())).await;
        let made = ended(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
        assert_eq!(made["status"], "done", "{made}");
        let (_, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(memory["last_run"]["peak_within"], true, "the peak is within the plan and 10 %: {memory}");
        let (planned_bytes, peak) = (memory["last_run"]["planned_vram_bytes"].as_u64().unwrap(), memory["last_run"]["peak_vram_bytes"].as_u64().unwrap());
        assert_eq!(replanned["peak_overrun_source"], "recorded", "{replanned}");
        let overrun = replanned["peak_overrun_bytes"].as_u64().unwrap();
        assert!(peak as f64 <= planned_bytes as f64 * 1.1 && planned_bytes == 6 * GIB + overrun, "{peak} against {planned_bytes}");

        // the second picture is planned from the steps after the first of the run that loaded the model
        let (_, warm) = call(&app, "POST", "/tasks/plan", Some(recipe.clone())).await;
        assert_eq!(warm["time_source"], "measured");
        let (_, task) = call(&app, "POST", "/tasks", Some(recipe.clone())).await;
        ended(&app, task["units"][0]["job_id"].as_str().unwrap()).await;

        // the third is planned with the time of the warm one and stays within 25 % of it
        let (_, timed) = call(&app, "POST", "/tasks/plan", Some(recipe.clone())).await;
        assert_eq!(timed["time_source"], "measured");
        let (_, task) = call(&app, "POST", "/tasks", Some(recipe)).await;
        ended(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
        let (_, memory) = call(&app, "GET", "/memory", None).await;
        assert_eq!(memory["last_run"]["time_within"], true, "{memory}");
    }

    #[tokio::test]
    async fn a_calibration_runs_three_sizes_and_the_plan_then_names_a_measured_time() {
        let (app, _dir) = api();
        let (status, before) = call(&app, "POST", "/tasks/plan", Some(json!({ "model": "mock", "prompt": "a kite", "width": 512, "height": 512 }))).await;
        assert_eq!(status, 200, "{before}");
        assert_eq!(before["time_source"], "engine");
        let (status, answer) = call(&app, "POST", "/memory/calibrate", Some(json!({ "model": "mock" }))).await;
        assert_eq!(status, 200, "{answer}");
        assert_eq!(answer["calibrated"]["applied"], false, "{answer}");
        assert_eq!(answer["calibrated"]["runs"].as_array().map(Vec::len), Some(3));
        for run in answer["calibrated"]["runs"].as_array().unwrap() {
            assert_eq!(run["phase_peaks"].get("pre_decode_peak_bytes"), Some(&Value::Null));
            assert_eq!(run["phase_peaks"].get("decode_peak_bytes"), Some(&Value::Null));
        }
        let job = answer["job_id"].as_str().expect("the calibration ran as a job of the queue").to_string();
        let (status, queued) = call(&app, "GET", &format!("/jobs/{job}"), None).await;
        assert_eq!((status, queued["kind"].as_str(), queued["status"].as_str()), (200, Some("calibrate"), Some("done")), "{queued}");
        let measure = &answer["memory"]["measures"][0];
        assert_eq!((measure["set"].as_str(), measure["calibrated"].as_bool(), measure["stale"].as_bool()), (Some("mock"), Some(true), Some(false)));
        let (_, after) = call(&app, "POST", "/tasks/plan", Some(json!({ "model": "mock", "prompt": "a kite", "width": 640, "height": 640 }))).await;
        assert_eq!(after["time_source"], "measured", "a size between the measured ones: {after}");
        assert!(after["plan"]["seconds"].as_f64().is_some());

        let (status, unknown) = call(&app, "POST", "/memory/calibrate", Some(json!({ "model": "nothing" }))).await;
        assert_eq!((status, unknown["error"].as_str()), (404, Some("unknown_model")));
        let (status, empty) = call(&app, "POST", "/memory/calibrate", Some(json!({}))).await;
        assert_eq!((status, empty["error"].as_str()), (400, Some("bad_request")));

        // a paused queue would hold the calibration without end: it is refused at once
        let (status, _) = call(&app, "POST", "/queue/pause", None).await;
        assert_eq!(status, 200);
        let (status, paused) = call(&app, "POST", "/memory/calibrate", Some(json!({ "model": "mock" }))).await;
        assert_eq!((status, paused["error"].as_str()), (409, Some("queue_paused")), "{paused}");
    }


    /// A picture that says nothing past the limit of silence is stopped by the queue's watchdog. On a card the
    /// NVIDIA driver measures, the failure the window shows carries the Sysmem Fallback symptom; elsewhere none.
    #[tokio::test]
    async fn a_stalled_picture_on_an_nvidia_card_names_the_driver_s_sysmem_fallback() {
        use crate::engines::testing::{self, FakeMachine, Heavy};
        const GIB: u64 = 1 << 30;
        for live in [true, false] {
            let root = tempfile::tempdir().unwrap();
            let mut state = crate::AppState::new(root.path());
            let mut card = FakeMachine::card(24 * GIB, 24 * GIB);
            card.live = live;
            let machine = FakeMachine::new(vec![card], 64 * GIB);
            let heavy = std::sync::Arc::new(Heavy::new(machine.clone(), 4 * GIB));
            heavy.hang.store(true, std::sync::atomic::Ordering::SeqCst);
            let models_root = state.models_root.clone();
            state.engines = std::sync::Arc::new(crate::engines::Engines::on_machine(testing::heavy(heavy), machine, move || crate::engines::rules::load(&models_root)));
            state.jobs.set_stall(|| std::time::Duration::from_millis(300));
            let app = crate::build_router(state);

            let recipe = json!({ "model": "mock-heavy", "prompt": "a red kite", "width": 512, "height": 512, "steps": 4, "seed": 3 });
            let (status, task) = call(&app, "POST", "/tasks", Some(recipe)).await;
            assert_eq!(status, 200, "{task}");
            let failed = ended(&app, task["units"][0]["job_id"].as_str().unwrap()).await;
            assert_eq!((failed["status"].as_str(), failed["error_details"]["code"].as_str()), (Some("error"), Some("engine_stalled")), "{failed}");
            if live {
                let symptoms = failed["error_details"]["symptoms"].as_array().cloned().expect("the stalled failure lists its symptoms");
                assert_eq!(symptoms.iter().map(|symptom| symptom["code"].as_str()).collect::<Vec<_>>(), [Some("sysmem_fallback")], "{failed}");
                assert!(symptoms[0]["text"].as_str().is_some_and(|text| !text.is_empty()));
            } else {
                assert!(failed["error_details"].get("symptoms").is_none(), "no driver measures this card: {failed}");
            }
        }
    }


    /// The watchdog counts silence: a calibration that takes longer than the limit but reports each step of its
    /// three runs is not stopped, and the queue sees where it is.
    #[tokio::test]
    async fn a_calibration_slower_than_the_stall_limit_that_keeps_reporting_is_not_stopped() {
        use crate::engines::testing::{self, FakeMachine};
        const GIB: u64 = 1 << 30;
        const LIMIT: std::time::Duration = std::time::Duration::from_millis(1500);
        let root = tempfile::tempdir().unwrap();
        let mut state = crate::AppState::new(root.path());
        let machine = FakeMachine::new(vec![FakeMachine::card(24 * GIB, 24 * GIB)], 64 * GIB);
        let models_root = state.models_root.clone();
        let entry = testing::stepping(std::time::Duration::from_millis(140));
        state.engines = std::sync::Arc::new(crate::engines::Engines::on_machine(entry, machine, move || crate::engines::rules::load(&models_root)));
        state.jobs.set_stall(|| LIMIT);
        let app = crate::build_router(state);

        let started = std::time::Instant::now();
        let (status, answer) = call(&app, "POST", "/memory/calibrate", Some(json!({ "model": testing::MODEL }))).await;
        let took = started.elapsed();
        assert_eq!(status, 200, "{answer}");
        assert!(took > LIMIT * 2, "the calibration has to outlast the limit for the test to mean anything: {took:?}");
        assert_eq!(answer["calibrated"]["runs"].as_array().map(Vec::len), Some(3));
        let (_, job) = call(&app, "GET", &format!("/jobs/{}", answer["job_id"].as_str().unwrap()), None).await;
        assert_eq!(job["status"], "done", "{job}");
    }
}
