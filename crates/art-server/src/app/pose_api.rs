use axum::{
    body::{to_bytes, Body},
    extract::{rejection::PathRejection, Path},
    http::{header, StatusCode},
    response::IntoResponse,
    Json,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Semaphore;

use super::{fail::Fail, http::refuse};
use crate::pose::{self, Format, PoseError, PoseScene, Preset};

const BODY_LIMIT: usize = 1024 * 1024;
static POSE_RENDERING: Semaphore = Semaphore::const_new(1);

#[derive(Serialize)]
pub(super) struct PresetInfo {
    id: &'static str,
    label: String,
}

pub(super) async fn presets() -> Json<Vec<PresetInfo>> {
    Json(
        pose::presets()
            .into_iter()
            .map(|preset| PresetInfo {
                id: preset.id(),
                label: match preset {
                    Preset::Standing => t!("pose-preset-standing"),
                    Preset::TPose => t!("pose-preset-t-pose"),
                    Preset::Walking => t!("pose-preset-walking"),
                    Preset::Seated => t!("pose-preset-seated"),
                },
            })
            .collect(),
    )
}

pub(super) async fn preset(path: Result<Path<String>, PathRejection>) -> Result<Json<PoseScene>, Fail> {
    let Path(id) = path.map_err(|_| failure(PoseError::Invalid))?;
    pose::preset(&id).map(Json).map_err(failure)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    format: Format,
    width: u32,
    height: u32,
    document: Value,
    keypoint_scale: Option<u8>,
}

pub(super) async fn import(body: Body) -> Result<Json<PoseScene>, Fail> {
    let Import { format, width, height, document, keypoint_scale } = read_json(body).await?;
    pose::import(format, document, width, height, keypoint_scale).map(Json).map_err(failure)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    format: Format,
    scene: PoseScene,
}

#[derive(Serialize)]
pub(super) struct Exported {
    document: Value,
}

pub(super) async fn export(body: Body) -> Result<Json<Exported>, Fail> {
    let Export { format, scene } = read_json(body).await?;
    let document = pose::export(format, &scene).map_err(failure)?;
    Ok(Json(Exported { document }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Render {
    scene: PoseScene,
}

pub(super) async fn render(body: Body) -> Result<impl IntoResponse, Fail> {
    let Render { scene } = read_json(body).await?;
    let permit = POSE_RENDERING.try_acquire().map_err(|_| {
        Fail::of(refuse(StatusCode::SERVICE_UNAVAILABLE, "pose_busy", t!("pose-busy")))
    })?;
    let png = tokio::task::spawn_blocking(move || {
        // A canceled request must not free the slot while encoding continues.
        let _permit = permit;
        pose::render_png(&scene)
    })
    .await
    .map_err(|_| failure(PoseError::RenderFailed))?
    .map_err(failure)?;
    Ok(([(header::CONTENT_TYPE, "image/png")], png))
}

async fn read_json<T: DeserializeOwned>(body: Body) -> Result<T, Fail> {
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| {
        Fail::of(refuse(StatusCode::PAYLOAD_TOO_LARGE, "pose_invalid", t!("pose-invalid")))
    })?;
    serde_json::from_slice(&bytes).map_err(|_| failure(PoseError::Invalid))
}

pub(super) fn failure(error: PoseError) -> Fail {
    let (status, code, detail) = match error {
        PoseError::Invalid => (StatusCode::BAD_REQUEST, "pose_invalid", t!("pose-invalid")),
        PoseError::Unsupported => (StatusCode::UNPROCESSABLE_ENTITY, "pose_unsupported", t!("pose-unsupported")),
        PoseError::UnsupportedKeypointScale => (
            StatusCode::UNPROCESSABLE_ENTITY, "pose_unsupported", t!("pose-keypoint-scale-unsupported"),
        ),
        PoseError::UnsupportedFingerChain => (
            StatusCode::UNPROCESSABLE_ENTITY, "pose_unsupported", t!("pose-finger-chain-unsupported"),
        ),
        PoseError::Missing => (StatusCode::NOT_FOUND, "pose_missing", t!("pose-missing")),
        PoseError::RenderFailed => (StatusCode::INTERNAL_SERVER_ERROR, "pose_render_failed", t!("pose-render-failed")),
    };
    Fail::of(refuse(status, code, detail))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn render_refuses_work_while_the_encoder_permit_is_held() {
        let _language = crate::i18n::test_language("fr");
        let scene = pose::preset("standing").unwrap();
        let payload = serde_json::json!({ "scene": scene }).to_string();
        let permit = POSE_RENDERING.try_acquire().unwrap();
        let refused = render(Body::from(payload.clone()))
            .await
            .map(IntoResponse::into_response)
            .unwrap_or_else(IntoResponse::into_response);
        assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = to_bytes(refused.into_body(), BODY_LIMIT).await.unwrap();
        let problem: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(problem["error"], "pose_busy");
        assert_eq!(
            problem["detail"],
            "Un autre aperçu de pose est en cours de rendu. Réessayez dans un instant."
        );

        drop(permit);
        let rendered = render(Body::from(payload))
            .await
            .map(IntoResponse::into_response)
            .unwrap_or_else(IntoResponse::into_response);
        assert_eq!(rendered.status(), StatusCode::OK);
        assert_eq!(rendered.headers()[header::CONTENT_TYPE], "image/png");
    }
}
