//! "Check this machine": starts the short runs of the installed models as a job of its own and gives the report of
//! the last check.

use std::sync::atomic::{AtomicBool, Ordering};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::engines::benchmark;
use crate::jobs::{JobKind, JobMeta};
use crate::AppState;

static RUNNING: AtomicBool = AtomicBool::new(false);

/// Frees the place of the check when its job ends, however it ends.
struct Place;

impl Drop for Place {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn refused(status: StatusCode, code: &str, detail: String) -> Response {
    (status, Json(json!({ "error": code, "code": code, "detail": detail }))).into_response()
}

/// POST /machine/check: queues the check; answers the job. One check at a time.
pub(super) async fn start(State(st): State<AppState>) -> Response {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return refused(StatusCode::CONFLICT, "check_running", t!("machine-check-running"));
    }
    let place = Place;
    let (engines, root) = (st.engines.clone(), st.repo_root.clone());
    let body: crate::jobs::JobFn = Box::new(move |progress| {
        let _place = place;
        let cancel = benchmark::cancel_flag();
        let report = benchmark::run(&engines, &root, &*progress, &cancel)?;
        Ok(json!({ "report": report }))
    });
    let meta = JobMeta::new(JobKind::Benchmark, None).with_info(json!({ "what": "benchmark" }));
    match st.jobs.enqueue(meta, body).await {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id }))).into_response(),
        Err(e) => {
            RUNNING.store(false, Ordering::SeqCst);
            let detail = match e {
                crate::jobs::EnqueueError::Store(detail) => t!("queue-store-failed", detail = detail),
                crate::jobs::EnqueueError::Conflict { job_id, .. } => t!("queue-conflict", job = job_id),
            };
            refused(StatusCode::CONFLICT, "not_queued", detail)
        }
    }
}

/// GET /machine/check: the report of the last check, null when none was made; its text is told again in the
/// window's language of now.
pub(super) async fn last(State(st): State<AppState>) -> Response {
    let root = st.repo_root.clone();
    let read = move || {
        benchmark::load(&root).map(|report| {
            report.map(|mut report| {
                report.text = benchmark::render_text(&report.program, &report.machine, &report.results);
                report
            })
        })
    };
    match tokio::task::spawn_blocking(read).await {
        Ok(Ok(report)) => Json(json!({ "report": report, "running": RUNNING.load(Ordering::SeqCst) })).into_response(),
        Ok(Err(e)) => refused(StatusCode::INTERNAL_SERVER_ERROR, "report_unreadable", e),
        Err(e) => super::setup_api::internal_error(e.to_string()),
    }
}

#[cfg(test)]
mod tests;
