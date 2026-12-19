//! HTTP adapters of the queue's orders: pause, stop, order, remove and restore, the tasks and what is done with
//! them (repeat, duplicate with changes, retry, continue after a restart).

use axum::extract::{Path as AxPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::create_api::{deps, refused};
use super::http::refuse;
use super::Localize;
use crate::create::{self, TaskError};
use crate::jobs::{MoveTo, QueueError, Target};
use crate::AppState;

#[cfg(test)]
mod tests;

fn failed(error: &TaskError) -> Response {
    if let TaskError::Create(error) = error {
        return refused(error);
    }
    if let TaskError::Queue(QueueError::Project(error)) = error {
        return super::projects_api::failed(&error.clone().into());
    }
    let status = match error {
        TaskError::NotFound(_) | TaskError::Queue(QueueError::NotFound(_)) => StatusCode::NOT_FOUND,
        TaskError::BadPatch(_) | TaskError::File(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::CONFLICT,
    };
    refuse(status, error.code(), error.localize())
}

fn answered(result: Result<Value, TaskError>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => failed(&error),
    }
}

fn place(body: &Value) -> Result<MoveTo, String> {
    match &body["to"] {
        Value::String(word) if word == "top" => Ok(MoveTo::Top),
        Value::String(word) if word == "up" => Ok(MoveTo::Up),
        Value::String(word) if word == "down" => Ok(MoveTo::Down),
        Value::Number(position) => position.as_u64().and_then(|position| usize::try_from(position).ok()).map(MoveTo::Position).ok_or_else(|| t!("queue-bad-place")),
        _ => Err(t!("queue-bad-place")),
    }
}

pub(super) fn stop_now(body: &Value) -> Result<bool, String> {
    match body["when"].as_str() {
        Some("now") => Ok(true),
        Some("after_current") => Ok(false),
        _ => Err(t!("queue-bad-when")),
    }
}

pub(super) async fn queue_get(State(st): State<AppState>) -> Response {
    // A close decision needs only live activity, not a scan of the model
    // directory. The terminal unit notifies the exporter under the queue lock.
    let mut snapshot = st.jobs.state().await;
    snapshot["downloading"] = json!(st.downloads.downloading());
    snapshot["publishing_previews"] = json!(create::publishing_previews());
    Json(snapshot).into_response()
}

pub(super) async fn queue_pause(State(st): State<AppState>) -> Response {
    st.jobs.set_paused(true).await;
    Json(st.jobs.state().await).into_response()
}

pub(super) async fn queue_resume(State(st): State<AppState>) -> Response {
    st.jobs.set_paused(false).await;
    Json(st.jobs.state().await).into_response()
}

/// Cancels everything that waits and tells what runs to stop at its next step.
pub(super) async fn queue_cancel(State(st): State<AppState>) -> Response {
    match st.jobs.stop(&Target::All, true).await {
        Ok(stopped) => Json(json!({ "waiting_cancelled": stopped.waiting_cancelled.len(), "running_stopping": stopped.running_stopping, "queue": st.jobs.state().await })).into_response(),
        Err(QueueError::Nothing) => failed(&TaskError::Nothing("cancel")),
        Err(error) => failed(&TaskError::Queue(error)),
    }
}

pub(super) async fn history_clear(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    if body.as_object().is_some_and(|fields| fields.keys().any(|key| key != "what")) {
        return refuse(StatusCode::BAD_REQUEST, "bad_request",
            t!("engine-bad-request", field = "what".to_string(), detail = "done, finished, errors or all".to_string()));
    }
    let what = match body.get("what") {
        None if body.is_object() => "finished",
        Some(Value::String(value)) => value.as_str(),
        _ => return refuse(StatusCode::BAD_REQUEST, "bad_request",
            t!("engine-bad-request", field = "what".to_string(), detail = "done, finished, errors or all".to_string())),
    };
    let cleared = match what {
        "done" => create::clear_history_done(&deps(&st)).await,
        "finished" => create::clear_history(&deps(&st)).await,
        "errors" => create::clear_history_errors(&deps(&st)).await,
        "all" => create::clear_history_all(&deps(&st)).await,
        _ => return refuse(StatusCode::BAD_REQUEST, "bad_request",
            t!("engine-bad-request", field = "what".to_string(), detail = "done, finished, errors or all".to_string())),
    };
    Json(cleared).into_response()
}

async fn jobs_answer(st: &AppState, ids: Result<Vec<String>, QueueError>) -> Response {
    match ids {
        Ok(ids) => {
            let mut jobs = Vec::new();
            for id in &ids {
                jobs.extend(st.jobs.snapshot(id).await);
            }
            Json(json!({ "jobs": jobs, "queue": st.jobs.state().await })).into_response()
        }
        Err(error) => failed(&TaskError::Queue(error)),
    }
}

pub(super) async fn job_move(State(st): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let to = match place(&body) {
        Ok(to) => to,
        Err(detail) => return refuse(StatusCode::BAD_REQUEST, "bad_request", detail),
    };
    let moved = st.jobs.move_jobs(&Target::Jobs(vec![id]), to).await;
    jobs_answer(&st, moved).await
}

pub(super) async fn job_remove(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let removed = st.jobs.remove_waiting(&Target::Jobs(vec![id])).await;
    jobs_answer(&st, removed).await
}

pub(super) async fn job_restore(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let restored = st.jobs.restore(&Target::Jobs(vec![id])).await;
    jobs_answer(&st, restored).await
}

pub(super) async fn tasks_list(State(st): State<AppState>) -> Response {
    Json(create::list_tasks(&deps(&st)).await).into_response()
}

pub(super) async fn task_get(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::task_view(&deps(&st), &id).await)
}

pub(super) async fn task_stop(State(st): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    if body["when"] == "restart_runtime" {
        let Some(job) = body["job_id"].as_str().filter(|id| !id.trim().is_empty()) else {
            return refuse(StatusCode::BAD_REQUEST, "bad_request", t!("queue-reset-job-required"));
        };
        if !st.jobs.restart_runtime(&id, job).await {
            return refuse(StatusCode::CONFLICT, "runtime_reset_unavailable", t!("queue-reset-unavailable"));
        }
        return Json(json!({ "reset": true })).into_response();
    }
    match stop_now(&body) {
        Ok(now) => answered(create::stop_task(&deps(&st), &id, now).await),
        Err(detail) => refuse(StatusCode::BAD_REQUEST, "bad_request", detail),
    }
}

pub(super) async fn task_move(State(st): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    match place(&body) {
        Ok(to) => answered(create::move_task(&deps(&st), &id, to).await),
        Err(detail) => refuse(StatusCode::BAD_REQUEST, "bad_request", detail),
    }
}

pub(super) async fn task_remove(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::remove_task(&deps(&st), &id).await)
}

pub(super) async fn task_restore(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::restore_task(&deps(&st), &id).await)
}

pub(super) async fn task_repeat(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let deps = deps(&st);
    match deps.repeat_upscale(&id).await {
        Ok(Some(task)) => return Json(task).into_response(),
        Ok(None) => {}
        Err(error) => return failed(&error),
    }
    match create::repeat_task(&deps, &id).await {
        Ok(task) => Json(task).into_response(),
        Err(error) => failed(&error),
    }
}

pub(super) async fn task_duplicate(State(st): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let deps = deps(&st);
    let patch = &body["patch"];
    match deps.duplicate_upscale(&id, patch).await {
        Ok(Some(task)) => return Json(task).into_response(),
        Ok(None) => {}
        Err(error) => return failed(&error),
    }
    match create::duplicate_task(&deps, &id, patch).await {
        Ok(task) => Json(task).into_response(),
        Err(error) => failed(&error),
    }
}

pub(super) async fn task_retry(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::retry_task(&deps(&st), &id).await)
}

pub(super) async fn task_continue(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::resume_task(&deps(&st), &id).await)
}

pub(super) async fn task_discard(State(st): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(create::discard_task(&deps(&st), &id).await)
}

fn file_of(body: &Value) -> Result<std::path::PathBuf, Box<Response>> {
    match body["path"].as_str().map(std::path::Path::new) {
        Some(path) if path.is_absolute() => Ok(path.to_path_buf()),
        _ => Err(Box::new(refuse(StatusCode::BAD_REQUEST, "bad_request", t!("queue-bad-path")))),
    }
}

pub(super) async fn queue_save(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    match file_of(&body) {
        Ok(path) => answered(create::save_queue(&deps(&st), &path).await),
        Err(response) => *response,
    }
}

pub(super) async fn queue_load(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    match file_of(&body) {
        Ok(path) => answered(create::load_queue(&deps(&st), &path).await),
        Err(response) => *response,
    }
}
