//! HTTP adapters of creating pictures, the engines and the library.

use std::collections::HashMap;

use axum::body::Body;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::fail::Fail;
use super::http::{joined, refuse};
use super::{serve_file_range, Localize};
use crate::create::{self, CreateError, Recipe};
use crate::engines::Busy;
use crate::library::{self, LibraryError};
use crate::{models, AppState};

pub(super) fn deps(state: &AppState) -> create::Deps {
    create::Deps { jobs: state.jobs.clone(), engines: state.engines.clone(), library: state.library.clone(), assets: state.assets.clone(), previews: state.previews.clone(), tasks: state.tasks.clone(), prompts: state.prompts.clone() }
}

/// A refusal as the window reads it: the code, the words in its language, and what it can offer instead.
pub(super) fn refused(error: &CreateError) -> Response {
    let status = match error {
        CreateError::Library(LibraryError::NotFound(_)) | CreateError::UnknownModel(_) | CreateError::LoraNotInstalled(_) => StatusCode::NOT_FOUND,
        CreateError::Prompt(error) if error.is_missing() => StatusCode::NOT_FOUND,
        other if other.is_refusal() => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let mut body = error.details();
    body["error"] = body["code"].take();
    body["detail"] = json!(error.localize());
    if let Some(fields) = body.as_object_mut() {
        fields.remove("code");
    }
    (status, Json(body)).into_response()
}

fn lost(error: LibraryError) -> Response {
    refused(&CreateError::Library(error))
}

fn recipe_of(body: Value) -> Result<Recipe, Fail> {
    serde_json::from_value(body).map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_recipe", error.to_string())))
}

/// Takes the `project` field off a request body: the project is no part of the recipe.
fn lift_project(body: &mut Value) -> Result<Option<String>, Fail> {
    match body.as_object_mut().and_then(|fields| fields.remove("project")) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(pid)) if !pid.is_empty() => Ok(Some(pid)),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", "project: a project id"))),
    }
}

/// Takes the `first` field off a request body: how the task goes into the queue is no part of the recipe.
fn lift_first(body: &mut Value) -> Result<bool, Fail> {
    match body.as_object_mut().and_then(|fields| fields.remove("first")) {
        None => Ok(false),
        Some(Value::Bool(first)) => Ok(first),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", "first: true or false"))),
    }
}

/// Every registered engine as it describes itself on this computer, and the model that is loaded now.
pub(super) async fn engines_get(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    let answer = tokio::task::spawn_blocking(move || {
        let manifests: Vec<_> = engines.entries().iter().map(|entry| entry.engine.describe()).collect();
        json!({ "engines": manifests, "loaded": engines.status() })
    })
    .await;
    match joined(answer) {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => response,
    }
}

pub(super) async fn engines_unload(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    match joined(tokio::task::spawn_blocking(move || engines.unload()).await) {
        Ok(Ok(unloaded)) => Json(json!({ "unloaded": unloaded })).into_response(),
        Ok(Err(Busy)) => refuse(StatusCode::CONFLICT, "engines_busy", t!("engines-busy")),
        Err(response) => response,
    }
}

/// GET /runs?model=&last=: the run journal, the latest runs oldest first and what they add up to.
pub(super) async fn runs_get(State(state): State<AppState>, Query(query): Query<HashMap<String, String>>) -> Response {
    let model = query.get("model").map(String::as_str).filter(|model| !model.is_empty());
    let last = match query.get("last") {
        None => 100,
        Some(last) => match last.parse::<usize>() {
            Ok(last) => last,
            Err(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "last: a number"),
        },
    };
    Json(state.engines.runs().read(model, last)).into_response()
}

pub(super) async fn models_get(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    match joined(tokio::task::spawn_blocking(move || models::cards(&engines)).await) {
        Ok(cards) => Json(json!({ "models": cards })).into_response(),
        Err(response) => response,
    }
}

/// POST /tasks: the recipe, and beside it the project (`project`) the works belong to and whether the task goes
/// first in the queue (`first`). The prompt goes into the history of all work and of the project; a history that
/// cannot be written is told in `history_error` and does not stop the pictures.
pub(super) async fn task_create(State(state): State<AppState>, Json(mut body): Json<Value>) -> Response {
    let project = match lift_project(&mut body) {
        Ok(project) => project,
        Err(fail) => return fail.into_response(),
    };
    let first = match lift_first(&mut body) {
        Ok(first) => first,
        Err(fail) => return fail.into_response(),
    };
    let recipe = match recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    if let Some(pid) = project.clone() {
        let projects = state.projects.clone();
        match joined(tokio::task::spawn_blocking(move || projects.check(&pid)).await) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return super::projects_api::failed(&error),
            Err(response) => return response,
        }
    }
    let prompt = recipe.prompt.clone();
    let task = match create::submit_in(&deps(&state), recipe, project.clone(), first).await {
        Ok(task) => task,
        Err(error) => return refused(&error),
    };
    let history_of = project.clone();
    let projects = state.projects.clone();
    let recorded = joined(tokio::task::spawn_blocking(move || projects.record_prompt(project.as_deref(), &prompt)).await);
    let mut answer = json!(task);
    match recorded {
        Ok(Ok(())) => {
            super::publish(json!({ "changed": "history", "pid": history_of, "by": super::context::current_actor() }));
        }
        Ok(Err(error)) => {
            tracing::error!("[ERROR] the prompt history did not take a prompt: {} {}", error.code(), error.localize());
            answer["history_error"] = json!({ "code": error.code(), "detail": error.localize() });
        }
        Err(response) => return response,
    }
    Json(answer).into_response()
}

pub(super) async fn task_plan(State(state): State<AppState>, Json(mut body): Json<Value>) -> Response {
    if let Err(fail) = lift_project(&mut body) {
        return fail.into_response();
    }
    let recipe = match recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    let (library, engines, assets, prompts) = (state.library.clone(), state.engines.clone(), state.assets.clone(), state.prompts.clone());
    match joined(tokio::task::spawn_blocking(move || create::plan(recipe, &library, &engines, &assets, &prompts)).await) {
        Ok(Ok(planned)) => Json(planned).into_response(),
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

/// The latest preview frame of a unit that runs; 404 before the first frame and after the unit ended.
pub(super) async fn job_preview(State(state): State<AppState>, AxPath(job_id): AxPath<String>) -> Response {
    match state.previews.latest(&job_id) {
        Some(frame) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], frame.jpeg).into_response(),
        None => refuse(StatusCode::NOT_FOUND, "no_preview", job_id),
    }
}

/// Takes a picture handed to an operation (a mask, a painted-over copy): the picture itself as the body, or
/// `{"path": ..}` naming a file of this computer. Answers its id and size.
pub(super) async fn input_add(State(state): State<AppState>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    let json = headers.get(header::CONTENT_TYPE).and_then(|kind| kind.to_str().ok()).is_some_and(|kind| kind.starts_with("application/json"));
    let library = state.library.clone();
    let kept = tokio::task::spawn_blocking(move || {
        if !json {
            return library.add_input(&body);
        }
        let asked: Value = serde_json::from_slice(&body).map_err(|error| LibraryError::Image(error.to_string()))?;
        let path = asked.get("path").and_then(Value::as_str).ok_or_else(|| LibraryError::Image("path: the file to take".into()))?;
        let bytes = std::fs::read(path).map_err(|error| LibraryError::Io(format!("{path}: {error}")))?;
        library.add_input(&bytes)
    })
    .await;
    match joined(kept) {
        Ok(Ok(input)) => Json(input).into_response(),
        Ok(Err(error @ (LibraryError::Image(_) | LibraryError::NotPicture(_)))) => refuse(StatusCode::BAD_REQUEST, error.code(), error.localize()),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn input_file(State(state): State<AppState>, AxPath(id): AxPath<String>, request: Request<Body>) -> Response {
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.input(&id)).await) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn works_list(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let number = |key: &str| asked.get(key).map(|value| value.parse::<i64>().map_err(|_| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", format!("{key}: a number"))))).transpose();
    let (limit, before) = match (number("limit"), number("before")) {
        (Ok(limit), Ok(before)) => (limit.unwrap_or(60).clamp(1, 200) as u32, before),
        (Err(fail), _) | (_, Err(fail)) => return fail.into_response(),
    };
    let with_purposes = match asked.get("purpose").map(String::as_str) {
        None => false,
        Some("all") => true,
        Some(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "purpose: all"),
    };
    let query = library::Query { limit, before, task: asked.get("task").cloned(), project: asked.get("project").cloned(), with_purposes };
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.list(&query)).await) {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn work_get(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.get(&id)).await) {
        Ok(Ok(shown)) => Json(shown).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

/// Marks a work as liked or disliked: `{"favorite": bool}`, `{"disliked": bool}` or both.
pub(super) async fn work_mark(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let flag = |key: &str| match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(on)) => Ok(Some(*on)),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", format!("{key}: true or false")))),
    };
    let (favorite, disliked) = match (flag("favorite"), flag("disliked")) {
        (Ok(favorite), Ok(disliked)) => (favorite, disliked),
        (Err(fail), _) | (_, Err(fail)) => return fail.into_response(),
    };
    let library = state.library.clone();
    let marked = id.clone();
    match joined(tokio::task::spawn_blocking(move || library.mark(&marked, favorite, disliked)).await) {
        Ok(Ok(shown)) => {
            super::publish(json!({ "changed": "works", "work": id, "marked": true }));
            Json(shown).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn work_file(State(state): State<AppState>, AxPath(id): AxPath<String>, request: Request<Body>) -> Response {
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.image(&id)).await) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn work_thumb(
    State(state): State<AppState>,
    AxPath(id): AxPath<String>,
    Query(asked): Query<HashMap<String, String>>,
    request: Request<Body>,
) -> Response {
    let width = match asked.get("width").map(|width| width.parse::<u32>()) {
        None => 384,
        Some(Ok(width)) => width,
        Some(Err(_)) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "width: a number"),
    };
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.thumb(&id, width)).await) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

/// Moves a work to the system trash.
pub(super) async fn work_delete(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let library = state.library.clone();
    let gone = id.clone();
    match joined(tokio::task::spawn_blocking(move || library.trash(&gone)).await) {
        Ok(Ok(())) => {
            super::publish(json!({ "changed": "works", "work": id, "deleted": true }));
            Json(json!({ "deleted": id })).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}
