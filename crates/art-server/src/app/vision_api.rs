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
    run_response(state, body, move |state, request| {
        work(state, request).map(|answer| Json(answer).into_response())
    }).await
}

async fn run_response<Request: Send + 'static>(
    state: AppState,
    body: Result<Json<Request>, JsonRejection>,
    work: impl FnOnce(AppState, Request) -> Result<Response, Fail> + Send + 'static,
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
        Ok(Ok(response)) => response,
        Ok(Err(error)) => error.into_response(),
        Err(_) => failed(VisionError::failed("vision worker")),
    }
}

pub(super) async fn status(State(state): State<AppState>) -> Response {
    match state.vision_device.status() {
        Ok(device) => device_status(&state, device),
        Err(error) => failed(error),
    }
}

fn device_status(state: &AppState, device: impl Serialize) -> Response {
    let mut body = json!(state.vision.status());
    body["device"] = json!(device);
    body["device"]["models"] = json!(state.vision.selection_models());
    body["preview"] = body["points"].clone();
    Json(body).into_response()
}

pub(super) async fn device(
    State(state): State<AppState>,
    body: Result<Json<crate::vision::DeviceRequest>, JsonRejection>,
) -> Response {
    let request = match body {
        Ok(Json(request)) => request,
        Err(error) => return failed(VisionError::invalid(error.body_text())),
    };
    let settings = state.vision_device.clone();
    match tokio::task::spawn_blocking(carry(move || settings.save(request))).await {
        Ok(Ok(device)) => device_status(&state, device),
        Ok(Err(error)) => failed(error),
        Err(_) => failed(VisionError::failed("device settings task")),
    }
}

// This endpoint transfers two PNGs, not a pair of library ids. Limit the body
// before parsing and keep JSON/base64/PNG processing off the async executor.
pub(super) async fn erase(State(state): State<AppState>, request: axum::extract::Request) -> Response {
    use axum::http::header;
    use crate::vision::erase::{erase_png, MAX_BODY_BYTES};

    let json = request.headers().get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next()).is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"));
    if !json {
        return failed(VisionError::invalid("application/json"));
    }
    let Ok(body) = axum::body::to_bytes(request.into_body(), MAX_BODY_BYTES).await else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "vision_invalid", t!("vision-body-too-large", limit = (MAX_BODY_BYTES / 1024).to_string()));
    };
    let Ok(permit) = state.vision.admission.clone().try_acquire_owned() else {
        return failed(VisionError::busy());
    };
    let result = tokio::task::spawn_blocking(carry(move || {
        let _permit = permit;
        erase_png(&state.models_root, &state.vision_device, &body).map(|answer| {
            ([(header::CACHE_CONTROL, "no-store")], Json(answer)).into_response()
        })
    })).await;
    match result {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => failed(error),
        Err(_) => failed(VisionError::failed("MI-GAN worker")),
    }
}

pub(super) async fn preview(State(state): State<AppState>, body: Result<Json<Select>, JsonRejection>) -> Response {
    use axum::http::header;
    run_response(state, body, |state, request| {
        let mask = state.vision.preview(
            &state.library, &request.source_work, request.source_input.as_deref(), &request.points, request.area,
        ).map_err(|error| Fail::of(failed(error)))?;
        Ok(match mask {
            Some(bytes) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
            None => StatusCode::NO_CONTENT.into_response(),
        })
    }).await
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
