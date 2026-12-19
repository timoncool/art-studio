use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::json;

use super::{carry, fail::Fail, http::refuse, projects_api, Localize};
use crate::{
    projects::ProjectError,
    vision::{BackgroundMode, BoxPrompt, Point, VisionError},
    AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Select {
    #[serde(default)]
    source_work: String,
    #[serde(default)]
    source_input: Option<String>,
    #[serde(default)]
    points: Vec<Point>,
    #[serde(rename = "box", default, deserialize_with = "optional")]
    area: Option<BoxPrompt>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Text {
    #[serde(default)]
    source_work: String,
    #[serde(default)]
    source_input: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Background {
    source_work: String,
    mode: BackgroundMode,
    #[serde(default, deserialize_with = "optional")]
    text: Option<String>,
    #[serde(default)]
    create_work: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum BackgroundAnswer<Mask> {
    Mask(Mask),
    Work { work_id: String, width: u32, height: u32 },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Depth {
    source_work: String,
    pid: String,
}

fn optional<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

const MAX_BODY_KIB: usize = 16;

pub(super) fn body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(MAX_BODY_KIB * 1024)
}

fn failed(error: VisionError) -> Response {
    let status = match error.code {
        "vision_invalid" => StatusCode::BAD_REQUEST,
        "work_not_found" => StatusCode::NOT_FOUND,
        "vision_unavailable" | "vision_busy" => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    refuse(status, error.code, error.localize())
}

async fn run<Request: Send + 'static, Answer: Serialize + Send + 'static>(
    state: AppState,
    body: Result<Json<Request>, JsonRejection>,
    work: impl FnOnce(AppState, Request) -> Result<Answer, Fail> + Send + 'static,
) -> Response {
    let request = match body {
        Ok(Json(request)) => request,
        Err(error) if error.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            return refuse(error.status(), "vision_invalid", t!("vision-body-too-large", limit = MAX_BODY_KIB.to_string()));
        }
        Err(error) => return failed(VisionError::invalid(error.body_text())),
    };
    let Ok(permit) = state.vision.admission.clone().try_acquire_owned() else {
        return failed(VisionError::busy());
    };
    let work = tokio::task::spawn_blocking(carry(move || {
        let _permit = permit;
        work(state, request)
    }));
    match work.await {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(error)) => error.into_response(),
        Err(_) => failed(VisionError::failed("vision worker")),
    }
}

pub(super) async fn status(State(state): State<AppState>) -> Response {
    Json(state.vision.status()).into_response()
}

pub(super) async fn select(State(state): State<AppState>, body: Result<Json<Select>, JsonRejection>) -> Response {
    run(state, body, |state, request| {
        let selection = match &request.source_input {
            Some(input) => state.vision.select_input(&state.library, input, &request.points, request.area),
            None => state.vision.select(&state.library, &request.source_work, &request.points, request.area),
        };
        selection.map_err(|error| Fail::of(failed(error)))
    }).await
}

pub(super) async fn text(State(state): State<AppState>, body: Result<Json<Text>, JsonRejection>) -> Response {
    run(state, body, |state, request| {
        let selection = match &request.source_input {
            Some(input) => state.vision.text_input(&state.library, input, &request.text),
            None => state.vision.text(&state.library, &request.source_work, &request.text),
        };
        selection.map_err(|error| Fail::of(failed(error)))
    }).await
}

pub(super) async fn background(State(state): State<AppState>, body: Result<Json<Background>, JsonRejection>) -> Response {
    run(state, body, |state, request| {
        let result = if !request.create_work {
            state.vision.background(&state.library, &request.source_work, request.mode, request.text.as_deref())
                .map(BackgroundAnswer::Mask)
        } else if request.mode != BackgroundMode::Text {
            Err(VisionError::invalid("create_work / mode"))
        } else if let Some(text) = &request.text {
            state.vision.cutout(&state.library, &request.source_work, text).map(|work| {
                super::publish(json!({ "changed": "works", "work": work.id }));
                BackgroundAnswer::Work { work_id: work.id, width: work.width, height: work.height }
            })
        } else {
            Err(VisionError::invalid("text"))
        };
        result.map_err(|error| Fail::of(failed(error)))
    }).await
}

pub(super) async fn depth(State(state): State<AppState>, body: Result<Json<Depth>, JsonRejection>) -> Response {
    run(state, body, |state, request| {
        state.projects.check(&request.pid).map_err(|mut error| {
            if let ProjectError::Broken { why, .. } = &mut error {
                why.path = "project.json".into();
            }
            Fail::of(projects_api::failed(&error))
        })?;
        state.vision.depth(&state.library, &request.source_work, &state.workspace.join(request.pid))
            .map_err(|error| Fail::of(failed(error)))
    }).await
}

#[cfg(test)]
mod tests;
