use super::files::open_folder;
use crate::{app, setup, AppState};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::response::Response;
use axum::Json;
use serde_json::json;
use serde_json::Value;
use std::path::Path;

#[cfg(test)]
mod tests;

/// Ответ на отказ закачки/удаления: HTTP-статус по коду + {code, detail} and the machine fields of the refusal
/// (`details`) where it has them.
pub(super) fn dl_error_response(e: setup::DlError) -> Response {
    let (status, body) = dl_error_body(e);
    (status, Json(body)).into_response()
}

fn dl_error_body(e: setup::DlError) -> (StatusCode, Value) {
    let status = match e.code {
        "busy" | "offline" | "update_needs_consent" | "unrecognised_file" | "engine_in_use" | "engine_busy" => StatusCode::CONFLICT,
        "disk_space" => StatusCode::INSUFFICIENT_STORAGE,
        "bad_request" | "nothing_to_download" | "unknown_component" | "not_removable" | "no_ids" => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let mut body = json!({ "code": e.code, "detail": e.detail });
    if let Some(details) = e.details {
        body["details"] = details;
    }
    (status, body)
}

/// The same refusal for the routes whose other errors name their code as `error`: the code is said both ways.
pub(super) fn install_error_response(e: setup::DlError) -> Response {
    let (status, mut body) = dl_error_body(e);
    body["error"] = body["code"].clone();
    (status, Json(body)).into_response()
}

pub(super) fn join_failure(e: tokio::task::JoinError) -> Response {
    internal_error(e.to_string())
}

pub(super) fn body_ids(body: &Value) -> Vec<String> {
    body.get("ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

/// The setup status with `firstRun` (how the first run was left and whether it waits for an exit). An unreadable
/// first-run record does not fail the status, so an action that already succeeded still answers: `firstRun.error`
/// carries its code and detail, `ready` is false and the window shows the error instead of the studio.
pub(super) async fn full_setup_status(st: &AppState) -> Result<Value, String> {
    let (root, models_root, engines) = (st.repo_root.clone(), st.models_root.clone(), st.engines.clone());
    let (mut status, first_run) = tokio::task::spawn_blocking(move || {
        let saved = match crate::first_run::saved(&root) {
            Ok(saved) => saved,
            Err(error) => {
                let mut status = app::engine_setup::setup_status_gated(&root, &[]);
                status.ready = false;
                let unread = json!({ "passed": false, "how": null, "lowMemory": false, "waitsForExit": false, "error": { "code": error.code, "detail": error.detail } });
                return Ok::<_, String>((status, unread));
            }
        };
        let runs = super::families_api::EngineRuns::of(&engines);
        let gate = crate::first_run::gate(&root, &models_root, &runs, saved.low_memory);
        let waits = !saved.passed
            && crate::first_run::waits_for_an_exit(
                crate::families::doc(),
                crate::engines::hw::card_memory(),
                &runs,
                &crate::families::Folder::new(&root),
                crate::engines::selection::run_mode(&models_root),
                saved.low_memory,
            );
        let mut first_run = serde_json::to_value(&saved).map_err(|e| e.to_string())?;
        first_run["waitsForExit"] = Value::Bool(waits);
        Ok((app::engine_setup::setup_status_gated(&root, &gate), first_run))
    })
    .await
    .map_err(|e| e.to_string())??;
    status.active = st.downloads.active();
    let mut value = serde_json::to_value(status).map_err(|e| e.to_string())?;
    value["firstRun"] = first_run;
    Ok(value)
}

pub(super) fn internal_error(detail: String) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "code": "internal", "detail": detail })),
    )
        .into_response()
}

/// GET /setup/status — статус каждого компонента (installed/missing/размер/место), папка моделей и свободное
/// место, видеокарта против CUDA 13 и фоновая закачка (active). Читает только диск — безопасно до закачки.
pub(super) async fn setup_status(State(st): State<AppState>) -> Response {
    match full_setup_status(&st).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => internal_error(e),
    }
}

/// What `/setup/download` starts. A file of the catalogue of families is not fetched in the mode without the
/// network and never written over what is at its place: see `families::admit`. `discard` takes files to the
/// recycle bin.
fn download_now(doc: &crate::families::Doc, root: &Path, models_root: &Path, downloads: &super::Downloads, body: &Value, discard: &dyn Fn(&[std::path::PathBuf]) -> Result<(), String>) -> Result<Value, setup::DlError> {
    let ids = body_ids(body);
    if ids.is_empty() {
        return Err(setup::DlError::new("no_ids", t!("setup-no-ids")));
    }
    let update = match body.get("update") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(on)) => *on,
        Some(_) => return Err(setup::DlError::new("bad_request", t!("engine-bad-request", field = "update".to_string(), detail = "true or false".to_string()))),
    };
    if ids.iter().any(|id| doc.file(id).is_some()) && crate::families::network(models_root).offline {
        return Err(setup::DlError::new("offline", t!("families-offline")));
    }
    // a download may write over what is at a file's place, so a file of a pinned length is told by its hash
    let admitted = crate::families::admit(doc, &ids, update, &crate::families::Folder::reading(root));
    let outdated = (!admitted.outdated.is_empty()).then(|| t!("families-update-needs-consent", files = admitted.outdated.join(", ")));
    let unrecognised = (!admitted.unrecognised.is_empty()).then(|| t!("families-unrecognised-file", files = admitted.unrecognised.join(", ")));
    if admitted.ids.is_empty() {
        let (code, text) = match (outdated, unrecognised) {
            (Some(text), _) => ("update_needs_consent", text),
            (None, Some(text)) => ("unrecognised_file", text),
            (None, None) => unreachable!("ids were given and none was left out"),
        };
        return Err(setup::DlError::new(code, text).with(json!({ "outdated": admitted.outdated, "unrecognised": admitted.unrecognised })));
    }
    let job = if admitted.replaced.is_empty() {
        downloads.start(admitted.ids)?
    } else {
        // the earlier revision leaves through the recycle bin, and only once the download is sure to start
        let replaced: Vec<std::path::PathBuf> = admitted.replaced.iter().map(|dest| root.join(dest)).collect();
        downloads.start_after(admitted.ids, || discard(&replaced).map_err(|error| setup::DlError::new("bin_failed", t!("assets-bin-failed", detail = error))))?
    };
    Ok(json!({
        "download": job,
        "outdated": { "files": admitted.outdated, "text": outdated },
        "unrecognised": { "files": admitted.unrecognised, "text": unrecognised },
    }))
}

/// POST /setup/download {ids:[...], update?} — запустить фоновую закачку (мимо GPU-очереди): {download, outdated,
/// unrecognised}. Идущая закачка — 409 busy, нехватка места — 507 disk_space. Прогресс — в GET /setup/status
/// (active). A file of the catalogue of families whose place holds an earlier revision is fetched only with
/// `update: true` (the old file goes to the recycle bin first), and one whose place holds a file the catalogue
/// does not know is never fetched: both are left out and named in `outdated` and `unrecognised`; when nothing
/// else was asked the request is refused with 409 `update_needs_consent` or `unrecognised_file`.
pub(super) async fn setup_download(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let to_bin = |paths: &[std::path::PathBuf]| trash::delete_all(paths).map_err(|error| error.to_string());
    let start = move || download_now(crate::families::doc(), &st.repo_root, &st.models_root, &st.downloads, &body, &to_bin);
    match tokio::task::spawn_blocking(start).await {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(e)) => dl_error_response(e),
        Err(e) => join_failure(e),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PauseDownload {
    expected_job_id: Option<String>,
}

/// POST /setup/cancel pauses the active download, optionally only if its job ID still matches.
pub(super) async fn setup_cancel(State(st): State<AppState>, body: Bytes) -> Response {
    let expected = if body.is_empty() {
        None
    } else {
        match serde_json::from_slice::<PauseDownload>(&body) {
            Ok(request) => request.expected_job_id,
            Err(error) => return dl_error_response(setup::DlError::new("bad_request", t!("engine-bad-request", field = "expectedJobId".to_string(), detail = error.to_string()))),
        }
    };
    Json(json!({ "paused": st.downloads.pause(expected.as_deref()) })).into_response()
}

/// POST /setup/remove {ids:[...]} — удалить скачанные компоненты: {removed, freedBytes, errors, status}.
pub(super) async fn setup_remove(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let ids = body_ids(&body);
    if ids.is_empty() {
        return dl_error_response(setup::DlError::new("no_ids", t!("setup-no-ids")));
    }
    let root = st.repo_root.clone();
    let dl = st.downloads.clone();
    let res = tokio::task::spawn_blocking(move || {
        let report = app::engine_setup::remove_components(&root, &ids)?;
        dl.forget_covering(&ids);
        Ok::<_, setup::DlError>(report)
    })
    .await;
    let report = match res {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return dl_error_response(e),
        Err(e) => return join_failure(e),
    };
    let status = match full_setup_status(&st).await {
        Ok(v) => v,
        Err(e) => return internal_error(e),
    };
    Json(json!({ "removed": report.removed, "freedBytes": report.freed_bytes, "errors": report.errors, "status": status })).into_response()
}

/// POST /setup/open-models — открыть папку моделей в проводнике: {path}.
pub(super) async fn setup_open_models(State(st): State<AppState>) -> Response {
    let dir = st.repo_root.join("models");
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|_| open_folder(&dir)) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "code": "open_failed", "detail": format!("{}: {e}", dir.display()) })),
        )
            .into_response();
    }
    Json(json!({ "path": dir.to_string_lossy() })).into_response()
}

/// POST /setup/browse — открыть нативный диалог выбора папки и импортировать оттуда готовые веса (без
/// докачки): {picked, imported, files, errors, status}.
pub(super) async fn setup_browse(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let root = st.repo_root.clone();
    let only = body.get("id").and_then(|v| v.as_str()).map(|s| s.to_string());
    let res = tokio::task::spawn_blocking(move || {
        let title = if only.is_some() {
            t!("setup-pick-model-files")
        } else {
            t!("setup-pick-models-folder")
        };
        rfd::FileDialog::new()
            .set_title(title)
            .pick_folder()
            .map(|d| setup::import_from_dir(&root, &d, only.as_deref(), true, false))
    })
    .await;
    let report = match res {
        Ok(r) => r,
        Err(e) => return join_failure(e),
    };
    let status = match full_setup_status(&st).await {
        Ok(v) => v,
        Err(e) => return internal_error(e),
    };
    let picked = report.is_some();
    let report = report.unwrap_or_default();
    Json(json!({ "picked": picked, "imported": report.imported, "files": report.files, "errors": report.errors, "status": status }))
        .into_response()
}

/// POST /setup/import {path, id?} — импортировать готовые веса из заданной папки (без диалога):
/// {imported, files, errors, status}.
pub(super) async fn setup_import(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let path = body.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if path.is_empty() || !Path::new(&path).is_dir() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "code": "bad_path", "detail": t!("setup-no-folder", path = path.clone()) })),
        )
            .into_response();
    }
    let only = body.get("id").and_then(|v| v.as_str()).map(|s| s.to_string());
    let root = st.repo_root.clone();
    let report =
        match tokio::task::spawn_blocking(move || setup::import_from_dir(&root, Path::new(&path), only.as_deref(), true, false)).await {
            Ok(r) => r,
            Err(e) => return join_failure(e),
        };
    let status = match full_setup_status(&st).await {
        Ok(v) => v,
        Err(e) => return internal_error(e),
    };
    Json(json!({ "imported": report.imported, "files": report.files, "errors": report.errors, "status": status })).into_response()
}
