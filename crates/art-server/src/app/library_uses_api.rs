use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use super::{create_api, http::joined, projects_api};
use crate::{projects::ProjectError, AppState};

pub(super) async fn work_uses(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    match joined(tokio::task::spawn_blocking(move || {
        let shown = state.library.get(&id).map_err(ProjectError::Works)?;
        let id = shown.work.id;
        let uses = state.projects.work_uses(&id)?;
        Ok(json!({ "id": id, "uses": uses }))
    }).await) {
        Ok(Ok(uses)) => Json(uses).into_response(),
        Ok(Err(ProjectError::Works(error))) => create_api::lost(error),
        Ok(Err(error)) => projects_api::failed(&error),
        Err(response) => response,
    }
}
