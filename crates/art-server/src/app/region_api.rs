use axum::{
    extract::{rejection::{JsonRejection, QueryRejection}, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;

use super::{create_api, http::refuse, Localize};
use crate::{
    library,
    region::{self, RegionError, RegionOperation, RegionOptions, RegionSettings, RegionSpec, REVIEW_PURPOSE},
    AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    source_work: String,
    mask_input: String,
    pid: Option<String>,
    operation: RegionOperation,
    options: RegionOptions,
    #[serde(default)]
    area: RegionSettings,
    point: Option<(u32, u32)>,
    ladder_lora: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Review {
    source_work: Option<String>,
    before: Option<i64>,
    limit: Option<u32>,
}

pub(super) fn failed(error: &RegionError) -> Response {
    let status = match error.code {
        "work_not_found" | "unknown_model" | "lora_not_installed" => StatusCode::NOT_FOUND,
        "region_failed" | "library_io" | "library_index" | "work_file_missing" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    };
    refuse(status, error.code, error.localize())
}

pub(super) async fn edit(State(state): State<AppState>, asked: Result<Json<Edit>, JsonRejection>) -> Response {
    let Ok(Json(asked)) = asked else {
        return failed(&RegionError::invalid("JSON: source_work, mask_input, operation, options"));
    };
    let Edit { source_work, mask_input, pid, operation, options, area, point, ladder_lora } = asked;
    if pid.as_deref().is_some_and(|id| id.trim().is_empty() || id.contains('\0')) {
        return failed(&RegionError::invalid("pid"));
    }
    let library = state.library.clone();
    let selection = match tokio::task::spawn_blocking(super::carry(move || region::read_selection(&library, &mask_input))).await {
        Ok(Ok(mask)) => mask,
        Ok(Err(error)) => return failed(&error),
        Err(_) => return failed(&RegionError::failed("mask_input")),
    };
    let spec = RegionSpec { operation, settings: area, options, point, ladder_lora };
    match region::enqueue_region(&create_api::deps(&state), source_work, pid, selection, spec).await {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id }))).into_response(),
        Err(error) => failed(&error),
    }
}

pub(super) async fn review(State(state): State<AppState>, asked: Result<Query<Review>, QueryRejection>) -> Response {
    let Ok(Query(asked)) = asked else {
        return failed(&RegionError::invalid("query: source_work, before, limit"));
    };
    if asked.source_work.as_deref().is_some_and(|id| id.trim().is_empty() || id.contains('\0')) {
        return failed(&RegionError::invalid("source_work"));
    }
    let query = library::Query {
        parent: asked.source_work, before: asked.before, limit: asked.limit.unwrap_or(60).clamp(1, 200),
        purpose: Some(REVIEW_PURPOSE.into()), ..Default::default()
    };
    match tokio::task::spawn_blocking(super::carry(move || state.library.list(&query))).await {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err(error)) => failed(&error.into()),
        Err(_) => failed(&RegionError::failed(REVIEW_PURPOSE)),
    }
}

#[cfg(test)]
mod tests;
