use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path as AxPath, Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use tokio::sync::watch;
use tokio::time::Instant;

use super::context::{current_actor, RequestContext};
use super::http::refuse;
use super::tools::REV_HEADER as REV;
use super::{carry, projects_api, Localize};
use crate::documents::{CanvasDescriptor, DocumentError, MediaRef, OraError, SaveReason, MAX_ARCHIVE_BYTES};
use crate::library::LibraryError;
use crate::projects::{CanvasVersion, ProjectError};
use crate::AppState;

#[cfg(test)]
mod tests;

const JSON_LIMIT: usize = 6 << 20;
const ORA_ENCODED_LIMIT: usize = MAX_ARCHIVE_BYTES.div_ceil(3) * 4;
pub(super) const MCP_BODY_LIMIT: usize = ORA_ENCODED_LIMIT + (64 << 10);
const PENDING_LIMIT: usize = 16;
const PENDING_BYTES_LIMIT: usize = 128 << 20;

type SaveKey = (String, String, String);

#[derive(Default)]
struct Slots {
    sequence: u64,
    active: usize,
    keys: HashMap<SaveKey, Slot>,
}

#[derive(Default)]
struct Slot {
    live: BTreeMap<u64, usize>,
    latest_valid: u64,
    changed: watch::Sender<()>,
}

#[derive(Clone, Default)]
pub(super) struct Autosaves(Arc<Mutex<Slots>>);

struct Pending {
    saves: Autosaves,
    key: SaveKey,
    sequence: u64,
    deadline: Instant,
}

impl Pending {
    async fn debounce(&self, bytes: usize) -> Result<(), DocumentError> {
        let mut changed = {
            let mut slots = self.saves.0.lock().unwrap_or_else(|error| error.into_inner());
            let used: usize = slots.keys.values().flat_map(|slot| slot.live.values()).sum();
            let slot = slots.keys.get_mut(&self.key).expect("a reservation owns its slot");
            if self.sequence < slot.latest_valid {
                return Err(DocumentError::Superseded);
            }
            let replaced_bytes: usize = slot.live.values().sum();
            if used - replaced_bytes + bytes > PENDING_BYTES_LIMIT {
                return Err(DocumentError::Limit("autosave".into()));
            }
            slot.live.values_mut().for_each(|size| *size = 0);
            *slot.live.get_mut(&self.sequence).expect("registered before preparation") = bytes;
            slot.latest_valid = self.sequence;
            slot.changed.send_replace(());
            slot.changed.subscribe()
        };

        loop {
            let newest = {
                let slots = self.saves.0.lock().unwrap_or_else(|error| error.into_inner());
                let slot = &slots.keys[&self.key];
                if self.sequence < slot.latest_valid {
                    return Err(DocumentError::Superseded);
                }
                let newest = slot.live.last_key_value().is_some_and(|(sequence, _)| *sequence == self.sequence);
                if newest && Instant::now() >= self.deadline {
                    return Ok(());
                }
                newest
            };
            if newest {
                tokio::select! {
                    _ = tokio::time::sleep_until(self.deadline) => {}
                    result = changed.changed() => result.expect("the live reservation keeps its sender"),
                }
            } else {
                changed.changed().await.expect("the live reservation keeps its sender");
            }
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        let mut slots = self.saves.0.lock().unwrap_or_else(|error| error.into_inner());
        let slot = slots.keys.get_mut(&self.key).expect("a reservation owns its slot");
        slot.live.remove(&self.sequence);
        slot.changed.send_replace(());
        if slot.live.is_empty() {
            slots.keys.remove(&self.key);
        }
        slots.active -= 1;
    }
}

impl Autosaves {
    fn reserve(&self, key: SaveKey) -> Result<Pending, DocumentError> {
        let mut slots = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if slots.active >= PENDING_LIMIT {
            return Err(DocumentError::Limit("autosave".into()));
        }
        slots.sequence += 1;
        slots.active += 1;
        let sequence = slots.sequence;
        let slot = slots.keys.entry(key.clone()).or_default();
        slot.live.insert(sequence, 0);
        slot.changed.send_replace(());
        let deadline = Instant::now() + Duration::from_millis(500);
        Ok(Pending { saves: self.clone(), key, sequence, deadline })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    pid: Option<String>,
    #[serde(default, deserialize_with = "present_source")]
    work_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present_source")]
    ora_base64: Option<Option<String>>,
    #[serde(default)]
    new_project: bool,
    #[serde(default, deserialize_with = "present_source")]
    blank: Option<Blank>,
}

// Only an omitted key defaults to None; a present key must deserialize as T.
fn present_source<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Blank {
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    base_step: String,
    document: CanvasDescriptor<MediaRef>,
    reason: SaveReason,
    #[serde(default)]
    autosave: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    step: String,
    #[serde(default)]
    prune_history: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OptionalSelection {
    step: Option<String>,
    part: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    path: String,
    step: Option<String>,
}

fn failed(error: DocumentError) -> Response {
    use DocumentError as E;
    use StatusCode as S;
    match error {
        E::Project(ProjectError::Changed(revision)) => {
            let detail = ProjectError::Changed(revision).localize();
            (S::CONFLICT, Json(json!({ "error": crate::app::PROJECT_CHANGED, "detail": detail, "revision": revision }))).into_response()
        }
        E::Project(ProjectError::Works(error @ LibraryError::FileMissing(_))) => {
            refuse(S::NOT_FOUND, error.code(), error.localize())
        }
        E::Project(error) => projects_api::failed(&error),
        E::Ora(error) => {
            let code = error.code();
            let status = if matches!(&error, OraError::TooLarge(_)) { S::PAYLOAD_TOO_LARGE } else { S::UNPROCESSABLE_ENTITY };
            let (OraError::Broken(detail) | OraError::NotOra(detail) | OraError::TooLarge(detail)) = error;
            refuse(status, code, t!("document-ora-invalid", detail = detail))
        }
        E::Invalid(detail) => refuse(S::BAD_REQUEST, "document_invalid", t!("document-invalid", detail = detail)),
        E::Missing(detail) => refuse(S::NOT_FOUND, "document_not_found", t!("document-not-found", detail = detail)),
        E::Storage(detail) => refuse(S::INTERNAL_SERVER_ERROR, "document_storage", t!("document-storage", detail = detail)),
        E::Limit(detail) => refuse(S::PAYLOAD_TOO_LARGE, "document_limit", t!("document-limit", detail = detail)),
        E::Stale => refuse(S::CONFLICT, "document_stale", t!("document-invalid", detail = "base_step")),
        E::Superseded => refuse(S::CONFLICT, "document_superseded", t!("document-superseded")),
    }
}

async fn json_body<T: DeserializeOwned>(request: Request, limit: usize) -> Result<T, DocumentError> {
    let mut body = request.into_body().into_data_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| DocumentError::Invalid("JSON".into()))?;
        if chunk.len() > limit - bytes.len() {
            return Err(DocumentError::Limit("JSON".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| DocumentError::Invalid("JSON".into()))
}

fn write_context(request: &Request) -> Result<RequestContext, DocumentError> {
    let expected = request.headers().get(REV).map(|header| {
        header.to_str().ok().and_then(|value| value.trim().parse().ok()).ok_or_else(|| DocumentError::Invalid(REV.into()))
    }).transpose()?;
    Ok(RequestContext::new(current_actor(), expected))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, DocumentError> + Send + 'static,
) -> Result<T, DocumentError> {
    tokio::task::spawn_blocking(carry(work)).await.map_err(|_| DocumentError::Storage("canvas".into()))?
}

fn revised<T: Serialize>(value: T, revision: u64) -> Response {
    let mut response = Json(value).into_response();
    response.headers_mut().insert(REV, HeaderValue::from(revision));
    response
}

fn version_response(result: Result<CanvasVersion, DocumentError>) -> Response {
    match result {
        Ok(value) => {
            let revision = value.revision;
            revised(value, revision)
        }
        Err(error) => failed(error),
    }
}

pub(super) async fn open(State(state): State<AppState>, request: Request) -> Response {
    version_response(open_document(state, request).await)
}

async fn open_document(state: AppState, request: Request) -> Result<CanvasVersion, DocumentError> {
    let context = write_context(&request)?;
    let body: Open = json_body(request, ORA_ENCODED_LIMIT + 4096).await?;
    let open = move || {
        if let Some(blank) = body.blank {
            if body.new_project || body.work_id.is_some() || body.ora_base64.is_some() {
                return Err(DocumentError::Invalid("blank / work_id / ora_base64 / new_project".into()));
            }
            return state.projects.canvas_open_blank(body.pid.as_deref(), blank.width, blank.height);
        }

        match (body.work_id.flatten(), body.ora_base64.flatten(), body.new_project) {
            (Some(work), None, true) if body.pid.is_none() => {
                state.projects.canvas_open_work_in_new_project(&state.library, &work)
            }
            (_, _, true) => Err(DocumentError::Invalid("new_project / work_id / pid / ora_base64".into())),
            (Some(work), None, false) => state.projects.canvas_open_work(&state.library, body.pid.as_deref(), &work),
            (None, Some(encoded), false) => {
                if encoded.len() > ORA_ENCODED_LIMIT {
                    return Err(OraError::TooLarge("ora_base64".into()).into());
                }
                let bytes = STANDARD.decode(encoded).map_err(|_| DocumentError::Invalid("ora_base64".into()))?;
                state.projects.canvas_open_ora(body.pid.as_deref(), &bytes)
            }
            _ => Err(DocumentError::Invalid("work_id / ora_base64".into())),
        }
    };
    context.run(blocking(open)).await
}

pub(super) async fn get(
    State(state): State<AppState>,
    path: Result<AxPath<(String, String)>, axum::extract::rejection::PathRejection>,
    query: Result<Query<OptionalSelection>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let (Ok(AxPath((pid, id))), Ok(Query(query))) = (path, query) else {
        return failed(DocumentError::Invalid("pid / id / step".into()));
    };
    let OptionalSelection { step, part } = query;
    let view = blocking(move || {
        if part.unwrap_or(0) == 0 {
            state.projects.canvas_get(&pid, &id, step.as_deref())
        } else {
            state.projects.canvas_descriptor(&pid, &id, step.as_deref())
        }
    }).await;
    match view {
        Ok(view) => {
            let revision = view.version.revision;
            if let Some(part) = part {
                let pretty = match serde_json::to_string_pretty(&view) {
                    Ok(text) => text,
                    Err(_) => return failed(DocumentError::Storage("document".into())),
                };
                if part != 0 || pretty.len() > super::agent::LIMIT {
                    return document_part(&pretty, part, &view.version, &view.active);
                }
            }
            revised(view, revision)
        }
        Err(error) => failed(error),
    }
}

fn document_part(text: &str, part: usize, version: &CanvasVersion, active: &str) -> Response {
    const PART_BYTES: usize = 8 << 10;
    let mut remaining = text;
    let mut parts = Vec::new();
    while !remaining.is_empty() {
        let mut end = remaining.len().min(PART_BYTES);
        while !remaining.is_char_boundary(end) {
            end -= 1;
        }
        let (chunk, rest) = remaining.split_at(end);
        parts.push(chunk);
        remaining = rest;
    }
    let Some(chunk) = parts.get(part) else {
        return failed(DocumentError::Missing(format!("part {part}")));
    };
    revised(json!({
        "pid": version.pid, "id": version.id, "head": version.head, "revision": version.revision,
        "active": active, "part": part, "parts": parts.len(),
        "digest": crate::documents::digest(text.as_bytes()), "chunk": chunk,
    }), version.revision)
}

pub(super) async fn save(
    State(state): State<AppState>,
    path: Result<AxPath<(String, String)>, axum::extract::rejection::PathRejection>,
    request: Request,
) -> Response {
    let Ok(AxPath((pid, id))) = path else {
        return failed(DocumentError::Invalid("pid / id".into()));
    };
    version_response(save_document(state, pid, id, request).await)
}

async fn save_document(state: AppState, pid: String, id: String, request: Request) -> Result<CanvasVersion, DocumentError> {
    let context = write_context(&request)?;
    let Save { base_step, document, reason, autosave } = json_body(request, JSON_LIMIT).await?;
    if autosave && matches!(reason, SaveReason::Clear | SaveReason::Discard) {
        return Err(DocumentError::Invalid("autosave=false (clear / discard)".into()));
    }
    let pending = autosave.then(|| state.autosaves.reserve((pid.clone(), id.clone(), current_actor()))).transpose()?;
    let (project, canvas) = (pid.clone(), id.clone());
    let (projects, library) = (state.projects.clone(), state.library.clone());
    let prepared = context.clone().run(blocking(move || projects.canvas_prepare(&library, &project, &canvas, base_step, reason, document))).await?;
    if let Some(pending) = &pending {
        pending.debounce(prepared.pending_bytes()).await?;
    }
    context.run(blocking(move || state.projects.canvas_commit(&pid, &id, prepared))).await
}

pub(super) async fn checkout(
    State(state): State<AppState>,
    path: Result<AxPath<(String, String)>, axum::extract::rejection::PathRejection>,
    request: Request,
) -> Response {
    let result = async {
        let AxPath((pid, id)) = path.map_err(|_| DocumentError::Invalid("pid / id".into()))?;
        let context = write_context(&request)?;
        let Selection { step, prune_history } = json_body(request, JSON_LIMIT).await?;
        context.run(blocking(move || state.projects.canvas_checkout(&pid, &id, &step, prune_history))).await
    }.await;
    version_response(result)
}

pub(super) async fn media(
    State(state): State<AppState>,
    path: Result<AxPath<(String, String, String)>, axum::extract::rejection::PathRejection>,
) -> Response {
    let Ok(AxPath((pid, id, hash))) = path else {
        return failed(DocumentError::Invalid("pid / id / hash".into()));
    };
    match blocking(move || state.projects.canvas_png(&pid, &id, &hash)).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "image/png")], bytes).into_response(),
        Err(error) => failed(error),
    }
}

pub(super) async fn export(
    State(state): State<AppState>,
    path: Result<AxPath<(String, String)>, axum::extract::rejection::PathRejection>,
    request: Request,
) -> Response {
    let result = async {
        let AxPath((pid, id)) = path.map_err(|_| DocumentError::Invalid("pid / id".into()))?;
        let Export { path, step } = json_body(request, JSON_LIMIT).await?;
        blocking(move || {
            let target = Path::new(&path);
            let valid = target.is_absolute() && target.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("ora"));
            let Some(parent) = target.parent().filter(|parent| valid && parent.is_dir()) else {
                return Err(ProjectError::BadPath(path).into());
            };
            if target.exists() {
                return Err(ProjectError::ExportExists(path).into());
            }
            let bytes = state.projects.canvas_ora(&pid, &id, step.as_deref())?;
            let storage = |_| DocumentError::Storage(path.clone());
            let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(storage)?;
            staged.write_all(&bytes).and_then(|()| staged.as_file().sync_all()).map_err(storage)?;
            staged.into_temp_path().persist_noclobber(target).map_err(|error| {
                if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                    DocumentError::from(ProjectError::ExportExists(path.clone()))
                } else {
                    DocumentError::Storage(path.clone())
                }
            })?;
            Ok(path)
        }).await
    }.await;
    match result {
        Ok(path) => Json(json!({ "path": path })).into_response(),
        Err(error) => failed(error),
    }
}
