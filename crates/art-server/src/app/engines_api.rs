//! The Engines section of the settings: what each engine is, how this computer supports it, which build is on the
//! disk and its checksum, the earlier build an update kept, a build held back from updates, and a folder of the
//! person's own.

use art_engine_api::BackendId;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::fail::Fail;
use crate::engines::builds::{self, Settings};
use crate::engines::compat;
use crate::engines::failures::{explain_engine, floor, Distro};
use crate::AppState;

fn refused(status: StatusCode, code: &str, detail: String) -> Response {
    (status, Json(json!({ "error": code, "code": code, "detail": detail }))).into_response()
}

fn settings_or_refusal(root: &std::path::Path) -> Result<Settings, Fail> {
    Settings::load(root).map_err(|e| Fail::of(refused(StatusCode::INTERNAL_SERVER_ERROR, "settings_unreadable", e)))
}

fn save_or_refusal(settings: &Settings, root: &std::path::Path) -> Result<(), Fail> {
    settings.save(root).map_err(|e| Fail::of(refused(StatusCode::INTERNAL_SERVER_ERROR, "settings_unwritable", e)))
}

fn reason_words(reason: &art_engine_api::Unavailable) -> String {
    match explain_engine(&reason.code, &reason.detail, Distro::this_system()) {
        Some(explained) => explained.text,
        None => t!("engine-unavailable", detail = format!("{}: {}", reason.code, reason.detail)),
    }
}

/// The answer of `GET /engines/components`.
fn describe(st: &AppState, settings: &Settings) -> Value {
    let status = super::engine_setup::setup_status(&st.repo_root);
    let pending = builds::pending_updates(&st.repo_root, settings);
    let installed_commit = |build: &builds::Build| -> Option<String> { builds::installed_commit(&st.repo_root, build.component, settings) };
    let engines: Vec<Value> = st
        .engines
        .entries()
        .iter()
        .map(|entry| {
            let manifest = entry.engine.describe();
            let backends: Vec<Value> = manifest
                .backends
                .iter()
                .map(|backend| {
                    let build = builds::BUILDS.iter().find(|b| b.engine == manifest.id && b.backend == backend.id);
                    let component = build.and_then(|b| crate::setup::manifest().into_iter().find(|c| c.id == b.component));
                    let comp_status = build.and_then(|b| status.components.iter().find(|c| c.id == b.component));
                    let dir = build.map(|b| st.repo_root.join(b.dir));
                    let held = build.is_some_and(|b| settings.held.contains(b.component));
                    let update = build.is_some_and(|b| pending.iter().any(|u| u.id == b.component));
                    json!({
                        "id": backend.id,
                        "supported": backend.unavailable.is_none(),
                        "reason": backend.unavailable.as_ref().map(|reason| json!({ "code": reason.code, "detail": reason.detail, "text": reason_words(reason) })),
                        "component": component.as_ref().map(|c| json!({
                            "id": c.id,
                            "sha256": c.files.first().map(|file| file.sha256),
                            "url": c.files.first().map(|file| file.url),
                            "size": c.size,
                            "listed_commit": builds::listed_commit(c.id),
                            "installed": comp_status.is_some_and(|s| s.installed),
                            "held": held,
                            "update": update,
                            "update_bytes": comp_status.map_or(0, |s| s.size.saturating_sub(s.bytes_on_disk)),
                        })),
                        "installed_commit": build.and_then(&installed_commit),
                        "previous_commit": dir.as_deref().and_then(builds::previous_commit),
                        "rollback_staged": build.is_some_and(|b| settings.rollback.iter().any(|staged| staged == b.component)),
                    })
                })
                .collect();
            let own = settings.folders.get(&manifest.id);
            json!({
                "id": manifest.id,
                "name": manifest.name,
                "version": manifest.version,
                "pin": manifest.pin,
                "about": manifest.about,
                "place": manifest.place,
                "backends": backends,
                "own_folder": own,
            })
        })
        .collect();
    let shipped = builds::BUILDS.iter().find_map(&installed_commit);
    let floor = floor();
    json!({
        "engines": engines,
        "cpu": { "ok": floor.ok, "missing": floor.missing, "required": ["avx2", "fma", "f16c", "bmi2"] },
        "compat": compat::table(super::service::app_version(), shipped.as_deref()),
        "program": super::service::app_version(),
        "restart_needed": !settings.rollback.is_empty(),
    })
}

/// GET /engines/components: each engine with its builds, checksums, support on this computer, held and kept builds,
/// the table of revisions the program takes, and the processor against the floor.
pub(super) async fn components(State(st): State<AppState>) -> Response {
    let settings = match settings_or_refusal(&st.repo_root) {
        Ok(settings) => settings,
        Err(response) => return response.into_response(),
    };
    match tokio::task::spawn_blocking(move || describe(&st, &settings)).await {
        Ok(answer) => Json(answer).into_response(),
        Err(e) => super::setup_api::internal_error(e.to_string()),
    }
}

fn component_of(body: &Value) -> Result<&'static builds::Build, Fail> {
    let id = body.get("id").and_then(Value::as_str).map(str::trim).unwrap_or_default();
    builds::build_of(id).ok_or_else(|| Fail::of(refused(StatusCode::NOT_FOUND, "unknown_build", t!("engines-unknown-build", id = id.to_string()))))
}

/// POST /engines/pin {id, held}: holds a build where it is (no update is offered) or lets updates come again.
pub(super) async fn pin(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let build = match component_of(&body) {
        Ok(build) => build,
        Err(response) => return response.into_response(),
    };
    let Some(held) = body.get("held").and_then(Value::as_bool) else {
        return refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "held".to_string(), detail = "true or false".to_string()));
    };
    let mut settings = match settings_or_refusal(&st.repo_root) {
        Ok(settings) => settings,
        Err(response) => return response.into_response(),
    };
    if held {
        settings.held.insert(build.component.to_string());
    } else {
        settings.held.remove(build.component);
    }
    match save_or_refusal(&settings, &st.repo_root) {
        Ok(()) => Json(json!({ "id": build.component, "held": held })).into_response(),
        Err(response) => response.into_response(),
    }
}

pub(super) async fn update(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let build = match component_of(&body) {
        Ok(build) => build,
        Err(response) => return response.into_response(),
    };
    let mut settings = match settings_or_refusal(&st.repo_root) {
        Ok(settings) => settings,
        Err(response) => return response.into_response(),
    };
    if settings.held.contains(build.component) {
        return refused(StatusCode::CONFLICT, "held", t!("engines-held", id = build.component.to_string()));
    }
    let Some(component) = crate::setup::manifest().into_iter().find(|c| c.id == build.component) else {
        return refused(StatusCode::NOT_FOUND, "unknown_build", t!("engines-unknown-build", id = build.component.to_string()));
    };
    let url = component.files.first().map(|file| file.url).unwrap_or_default();
    if let Err(asked) = compat::update_allowed(url) {
        return refused(StatusCode::CONFLICT, "engine_incompatible", t!("engines-incompatible", commit = asked));
    }
    let root = st.repo_root.clone();
    let (engines, downloads) = (st.engines.clone(), st.downloads.clone());
    // The check, the kept build and the start of the download are one step under the engines' run lock: a picture
    // cannot load the library between them, and once the download runs the engines refuse to load it.
    let outcome = tokio::task::spawn_blocking(move || {
        engines.while_library_free(build.engine, || -> Result<Value, Box<Response>> {
            let on_disk = builds::installed_commit(&root, build.component, &settings);
            let dir = root.join(build.dir);
            let mut kept = false;
            let job = downloads
                .start_after(vec![build.component.to_string()], || {
                    if let Some(commit) = on_disk {
                        kept = builds::keep_previous(&dir, &commit).map_err(|e| crate::setup::DlError::new("keep_failed", e))?;
                    }
                    Ok(())
                })
                .map_err(|e| Box::new(super::setup_api::install_error_response(e)))?;
            settings.active.remove(build.component);
            save_or_refusal(&settings, &root).map_err(|e| Box::new(e.into_response()))?;
            Ok(json!({ "download": job, "kept_previous": kept }))
        })
    })
    .await;
    match outcome {
        Ok(Ok(Ok(answer))) => Json(answer).into_response(),
        Ok(Ok(Err(response))) => *response,
        Ok(Err(_)) => refused(StatusCode::CONFLICT, "engine_in_use", t!("engines-in-use")),
        Err(e) => super::setup_api::internal_error(e.to_string()),
    }
}

/// POST /engines/rollback {id}: stages the earlier build an update kept; it takes the place of the current one at
/// the next start, since the engine's library is in use until then.
pub(super) async fn rollback(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let build = match component_of(&body) {
        Ok(build) => build,
        Err(response) => return response.into_response(),
    };
    let Some(earlier) = builds::previous_commit(&st.repo_root.join(build.dir)) else {
        return refused(StatusCode::CONFLICT, "no_earlier_build", t!("engines-no-earlier-build", id = build.component.to_string()));
    };
    if !compat::is_accepted(&earlier) {
        return refused(StatusCode::CONFLICT, "engine_incompatible", t!("engines-incompatible", commit = earlier));
    }
    let mut settings = match settings_or_refusal(&st.repo_root) {
        Ok(settings) => settings,
        Err(response) => return response.into_response(),
    };
    if !settings.rollback.iter().any(|staged| staged == build.component) {
        settings.rollback.push(build.component.to_string());
    }
    match save_or_refusal(&settings, &st.repo_root) {
        Ok(()) => Json(json!({ "id": build.component, "commit": earlier, "restart_needed": true })).into_response(),
        Err(response) => response.into_response(),
    }
}

/// PUT /engines/folder {engine, backend, folder}: points an engine at a folder of the person's own that holds its
/// library, or back at the downloaded builds with `folder` null; takes effect at the next start.
pub(super) async fn folder(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(engine) = body.get("engine").and_then(Value::as_str).map(str::trim).filter(|e| !e.is_empty()) else {
        return refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "engine".to_string(), detail = "an engine id".to_string()));
    };
    let mut settings = match settings_or_refusal(&st.repo_root) {
        Ok(settings) => settings,
        Err(response) => return response.into_response(),
    };
    match body.get("folder") {
        Some(Value::Null) | None => {
            settings.folders.remove(engine);
        }
        Some(Value::String(folder)) => {
            let Some(backend) = body.get("backend").and_then(|b| serde_json::from_value::<BackendId>(b.clone()).ok()) else {
                return refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "backend".to_string(), detail = "cuda13, cuda12, vulkan, metal or cpu".to_string()));
            };
            let path = std::path::PathBuf::from(folder.trim());
            if !path.is_absolute() || !path.is_dir() {
                return refused(StatusCode::BAD_REQUEST, "not_a_folder", t!("engines-not-a-folder", path = folder.clone()));
            }
            if let Err(reason) = crate::engines::probe_folder(&st.repo_root, engine, backend, &path) {
                return refused(StatusCode::CONFLICT, &reason.code, reason_words(&reason));
            }
            settings.folders.insert(engine.to_string(), builds::OwnFolder { backend, dir: path.display().to_string() });
        }
        Some(_) => return refused(StatusCode::BAD_REQUEST, "bad_request", t!("engine-bad-request", field = "folder".to_string(), detail = "a path or null".to_string())),
    }
    match save_or_refusal(&settings, &st.repo_root) {
        Ok(()) => Json(json!({ "engine": engine, "folder": settings.folders.get(engine), "restart_needed": true })).into_response(),
        Err(response) => response.into_response(),
    }
}

#[cfg(test)]
mod tests;
