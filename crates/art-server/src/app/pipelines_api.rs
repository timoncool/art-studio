use axum::{
    body::{to_bytes, Body},
    extract::{rejection::PathRejection, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;

use super::{fail::Fail, http::refuse};
use crate::pipelines::{Definition, FormItem, Pin, PipelineError, PipelineStore, Step, BODY_LIMIT};
use crate::AppState;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    revision: u64,
    name: String,
    steps: Vec<Step>,
    #[serde(default)]
    pins: Vec<Pin>,
    #[serde(default)]
    layout: Option<Vec<FormItem>>,
}

pub(super) async fn list(State(state): State<AppState>) -> Result<impl IntoResponse, Fail> {
    let pipelines = use_store(state, PipelineStore::list).await?;
    Ok(Json(json!({ "pipelines": pipelines })))
}

pub(super) async fn create(
    State(state): State<AppState>,
    body: Body,
) -> Result<impl IntoResponse, Fail> {
    let definition: Definition = read_json(body).await?;
    let pipeline = use_store(state, move |store| store.create(definition)).await?;
    Ok((StatusCode::CREATED, Json(pipeline)))
}

pub(super) async fn get(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
) -> Result<impl IntoResponse, Fail> {
    let Path(id) = path.map_err(|_| failure(PipelineError::Invalid("id")))?;
    let pipeline = use_store(state, move |store| store.get(&id)).await?;
    Ok(Json(pipeline))
}

pub(super) async fn update(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
    body: Body,
) -> Result<impl IntoResponse, Fail> {
    let Path(id) = path.map_err(|_| failure(PipelineError::Invalid("id")))?;
    let Update {
        revision,
        name,
        steps,
        pins,
        layout,
    } = read_json(body).await?;
    let definition = Definition {
        name,
        steps,
        pins,
        layout,
    };
    let pipeline = use_store(state, move |store| store.update(&id, revision, definition)).await?;
    Ok(Json(pipeline))
}

async fn read_json<T: DeserializeOwned>(body: Body) -> Result<T, Fail> {
    let bytes = to_bytes(body, BODY_LIMIT)
        .await
        .map_err(|_| failure(PipelineError::TooLarge))?;
    serde_json::from_slice(&bytes).map_err(|_| failure(PipelineError::Invalid("body")))
}

async fn use_store<T: Send + 'static>(
    state: AppState,
    operation: impl FnOnce(&PipelineStore) -> Result<T, PipelineError> + Send + 'static,
) -> Result<T, Fail> {
    let store = state.pipelines;
    tokio::task::spawn_blocking(move || operation(&store))
        .await
        .map_err(|error| failure(PipelineError::Storage(error.to_string())))?
        .map_err(failure)
}

fn failure(error: PipelineError) -> Fail {
    let response: Response = match error {
        PipelineError::Invalid(field) => refuse(
            StatusCode::BAD_REQUEST,
            "pipeline_invalid",
            t!("pipeline-invalid", detail = field),
        ),
        PipelineError::TooLarge => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "pipeline_invalid",
            t!("pipeline-invalid", detail = "body"),
        ),
        PipelineError::Missing => refuse(
            StatusCode::NOT_FOUND,
            "pipeline_missing",
            t!("pipeline-missing"),
        ),
        PipelineError::Conflict { current } => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "pipeline_conflict",
                "detail": t!("pipeline-conflict", detail = current.to_string()),
                "revision": current,
            })),
        )
            .into_response(),
        PipelineError::Storage(error) => {
            tracing::error!("[ERROR] pipeline definitions: {error}");
            refuse(
                StatusCode::INTERNAL_SERVER_ERROR,
                "pipeline_failed",
                t!("pipeline-failed", detail = "definitions"),
            )
        }
    };
    Fail::of(response)
}
