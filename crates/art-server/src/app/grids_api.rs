//! HTTP adapters of the comparison grids.

use axum::extract::{Path as AxPath, Query, State};
use axum::http::header;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::create_api::deps;
use super::fail::Fail;
use super::http::{joined, refuse};
use super::Localize;
use crate::grids::{self, GridsError, Order};
use crate::AppState;

#[cfg(test)]
mod tests;

fn failed(error: &GridsError) -> Response {
    if let GridsError::Cell(cell, reason) = error {
        let status = if reason.is_refusal() { StatusCode::BAD_REQUEST } else { StatusCode::INTERNAL_SERVER_ERROR };
        let body = json!({ "error": "cell_refused", "cell": cell, "reason": reason.details(), "detail": error.localize() });
        return (status, Json(body)).into_response();
    }
    let status = match error {
        GridsError::Grid(_) => StatusCode::BAD_REQUEST,
        GridsError::NotFound(_) => StatusCode::NOT_FOUND,
        GridsError::Running(_) => StatusCode::CONFLICT,
        GridsError::File(_) => StatusCode::INTERNAL_SERVER_ERROR,
        GridsError::Task(_) => StatusCode::CONFLICT,
        GridsError::Cell(_, _) => StatusCode::BAD_REQUEST,
    };
    refuse(status, error.code(), error.localize())
}

fn answered(result: Result<Value, GridsError>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => failed(&error),
    }
}

fn order_of(body: Value) -> Result<Order, Fail> {
    serde_json::from_value(body).map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_grid", error.to_string())))
}

/// POST /grids/plan: `{base, axes}`: the cells, their time and memory, before anything is queued.
pub(super) async fn plan(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    match order_of(body) {
        Ok(order) => answered(grids::plan(&deps(&state), order).await),
        Err(fail) => fail.into_response(),
    }
}

/// POST /grids: `{base, axes, project?}`: every cell queued as a task, or none.
pub(super) async fn create(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let order = match order_of(body) {
        Ok(order) => order,
        Err(fail) => return fail.into_response(),
    };
    if let Some(pid) = order.project.clone() {
        let projects = state.projects.clone();
        match joined(tokio::task::spawn_blocking(move || projects.check(&pid)).await) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return super::projects_api::failed(&error),
            Err(response) => return response,
        }
    }
    answered(grids::create(&deps(&state), &state.repo_root, order).await)
}

pub(super) async fn list(State(state): State<AppState>) -> Response {
    let root = state.repo_root.clone();
    match joined(tokio::task::spawn_blocking(move || grids::list(&root)).await) {
        Ok(result) => answered(result),
        Err(response) => response,
    }
}

pub(super) async fn get(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(grids::view(&deps(&state), &state.repo_root, &id).await)
}

/// POST /grids/{id}/stop: `{when}` as for a task; the waiting cells first, the running one last.
pub(super) async fn stop(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    match super::queue_api::stop_now(&body) {
        Ok(now) => answered(grids::stop(&deps(&state), &state.repo_root, &id, now).await),
        Err(detail) => refuse(StatusCode::BAD_REQUEST, "bad_request", detail),
    }
}

pub(super) async fn resume(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(grids::resume(&deps(&state), &state.repo_root, &id).await)
}

pub(super) async fn retry(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(grids::retry(&deps(&state), &state.repo_root, &id).await)
}

pub(super) async fn delete(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    answered(grids::remove(&deps(&state), &state.repo_root, &id).await)
}

fn page_of(query: &std::collections::HashMap<String, String>) -> Result<usize, Fail> {
    match query.get("page") {
        None => Ok(0),
        Some(page) => page.parse().map_err(|_| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", "page: a number from 0"))),
    }
}

/// GET /grids/{id}/picture?page=: the page as a PNG, the works of its cells under the values of the axes.
pub(super) async fn picture(State(state): State<AppState>, AxPath(id): AxPath<String>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let page = match page_of(&query) {
        Ok(page) => page,
        Err(fail) => return fail.into_response(),
    };
    match grids::picture(&deps(&state), &state.repo_root, &id, page).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Err(error) => failed(&error),
    }
}

/// POST /grids/{id}/picture `{page}`: the page kept as a work of the library.
pub(super) async fn picture_save(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let page = match &body["page"] {
        Value::Null => 0,
        page => match page.as_u64() {
            Some(page) => page as usize,
            None => return refuse(StatusCode::BAD_REQUEST, "bad_request", "page: a number from 0"),
        },
    };
    answered(grids::save_picture(&deps(&state), &state.repo_root, &id, page).await)
}
