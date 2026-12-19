use axum::{
    extract::{rejection::JsonRejection, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};

use super::{cloud_policy::{self, CloudStagePolicy, PolicyError}, http::refuse};
use crate::AppState;

fn answer(result: Result<CloudStagePolicy, PolicyError>) -> Response {
    match result {
        Ok(policy) => Json(policy).into_response(),
        Err(PolicyError::Invalid) => refuse(StatusCode::BAD_REQUEST, "cloud_policy_invalid", t!("cloud-policy-invalid")),
        Err(PolicyError::Storage) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "cloud_policy_storage", t!("cloud-policy-storage")),
    }
}

pub(super) async fn estimates(State(state): State<AppState>) -> Response {
    match tokio::task::spawn_blocking(move || crate::engines::cloud_estimates(&state.repo_root)).await {
        Ok(Ok(rows)) => Json(serde_json::json!({ "catalog_available": rows.is_some(), "estimates": rows.unwrap_or_default() })).into_response(),
        _ => refuse(StatusCode::INTERNAL_SERVER_ERROR, "cloud_estimates_unavailable", t!("cloud-estimates-unavailable")),
    }
}

pub(super) async fn get(State(state): State<AppState>) -> Response {
    answer(tokio::task::spawn_blocking(move || cloud_policy::load(&state.repo_root))
        .await.unwrap_or(Err(PolicyError::Storage)))
}

pub(super) async fn put(
    State(state): State<AppState>,
    asked: Result<Json<CloudStagePolicy>, JsonRejection>,
) -> Response {
    let Ok(Json(policy)) = asked else {
        return answer(Err(PolicyError::Invalid));
    };
    answer(tokio::task::spawn_blocking(move || cloud_policy::replace(&state.repo_root, policy))
        .await.unwrap_or(Err(PolicyError::Storage)))
}
