use std::{io::Cursor, path::Path};

use art_engine_api::Pixels;
use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use image::{ColorType, DynamicImage, ImageDecoder, ImageReader};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use super::{carry, create_api, fail::Fail, http::refuse};
use crate::{colour::{self, Look, Sliders}, library::{Library, LibraryError}, AppState};

const BODY_LIMIT: usize = 16 * 1024 * 1024;
const MAX_PIXELS: usize = 16_777_216;
static COLOUR_WORK: Semaphore = Semaphore::const_new(1);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    source_input: String,
    #[serde(with = "StrictSliders")]
    sliders: Sliders,
    lut: Option<LutRequest>,
    mask_input: Option<String>,
}

#[derive(Deserialize)]
#[serde(remote = "Sliders", deny_unknown_fields)]
struct StrictSliders {
    #[serde(default)]
    lightness: f32,
    #[serde(default)]
    contrast: f32,
    #[serde(default)]
    highlights: f32,
    #[serde(default)]
    shadows: f32,
    #[serde(default)]
    saturation: f32,
    #[serde(default)]
    vibrance: f32,
    #[serde(default)]
    hue: f32,
    #[serde(default)]
    temperature: f32,
    #[serde(default)]
    tint: f32,
    #[serde(default)]
    clarity: f32,
    #[serde(default)]
    texture: f32,
    #[serde(default)]
    dehaze: f32,
    #[serde(default)]
    sharpness: f32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LutRequest {
    cube: String,
    intensity: f32,
}

#[derive(Serialize)]
struct Answer {
    input_id: String,
    width: u32,
    height: u32,
}

pub(super) fn body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(BODY_LIMIT)
}

pub(super) use self::process as apply;
pub(super) use self::process as preview;

pub(super) async fn process(State(state): State<AppState>, body: Result<Json<Request>, JsonRejection>) -> Response {
    let request = match body {
        Ok(Json(request)) => request,
        Err(error) => {
            let status = if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
                StatusCode::PAYLOAD_TOO_LARGE
            } else {
                StatusCode::BAD_REQUEST
            };
            return refuse(status, "colour_invalid", t!("colour-invalid", reason = error.body_text()));
        }
    };
    let Ok(permit) = COLOUR_WORK.try_acquire() else {
        return refuse(StatusCode::SERVICE_UNAVAILABLE, "colour_failed", t!("colour-failed", reason = "CPU colour worker is busy"));
    };
    match tokio::task::spawn_blocking(carry(move || {
        let _permit = permit;
        compute(&state.library, request)
    })).await {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(error)) => error.into_response(),
        Err(error) => failed(error.to_string()).into_response(),
    }
}

fn invalid(reason: impl Into<String>) -> Fail {
    let reason: String = reason.into();
    Fail::of(refuse(StatusCode::BAD_REQUEST, "colour_invalid", t!("colour-invalid", reason = reason)))
}

fn failed(reason: String) -> Fail {
    Fail::of(refuse(StatusCode::INTERNAL_SERVER_ERROR, "colour_failed", t!("colour-failed", reason = reason)))
}

fn decoder(path: &Path) -> Result<impl ImageDecoder, Fail> {
    ImageReader::open(path)
        .map_err(|error| Fail::of(create_api::lost(LibraryError::Io(error.to_string()))))?
        .into_decoder()
        .map_err(|error| invalid(error.to_string()))
}

fn compute(library: &Library, request: Request) -> Result<Answer, Fail> {
    let Request { source_input, sliders, lut, mask_input } = request;
    let lut = lut.map(|lut| colour::parse_cube(&lut.cube).map(|cube| (cube, lut.intensity)))
        .transpose()
        .map_err(|error| invalid(error.to_string()))?;
    let look = Look { sliders, lut };

    let source_path = library.input(&source_input).map_err(|error| Fail::of(create_api::lost(error)))?;
    let source_decoder = decoder(&source_path)?;
    let (width, height) = source_decoder.dimensions();
    let count = (width as usize)
        .checked_mul(height as usize)
        .filter(|count| (1..=MAX_PIXELS).contains(count))
        .ok_or_else(|| invalid(format!("source dimensions {width} × {height} exceed the supported pixel range")))?;
    let rgba_len = count.checked_mul(4).ok_or_else(|| invalid("RGBA length overflow"))?;

    let mask = if let Some(id) = mask_input {
        let path = library.input(&id).map_err(|error| Fail::of(create_api::lost(error)))?;
        let mask = decoder(&path)?;
        if mask.dimensions() != (width, height) || mask.color_type() != ColorType::L8 {
            return Err(invalid("mask must be single-channel 8-bit and match the source dimensions"));
        }
        let mut data = vec![0; count];
        mask.read_image(&mut data).map_err(|error| invalid(error.to_string()))?;
        Some(data)
    } else {
        None
    };

    let rgba = DynamicImage::from_decoder(source_decoder)
        .map_err(|error| invalid(error.to_string()))?
        .into_rgba8()
        .into_raw();
    if rgba.len() != rgba_len {
        return Err(invalid("decoded source does not match the expected RGBA length"));
    }
    let source = Pixels { width, height, channels: 4, data: rgba };
    let result = colour::apply(&source, &look, mask.as_deref()).map_err(|error| invalid(error.to_string()))?;
    if result.data == source.data {
        return Ok(Answer { input_id: source_input, width, height });
    }
    let mut png = Cursor::new(Vec::new());
    image::write_buffer_with_format(&mut png, &result.data, width, height, ColorType::Rgba8, image::ImageFormat::Png)
        .map_err(|error| failed(error.to_string()))?;
    let input = library.add_input(png.get_ref()).map_err(|error| Fail::of(create_api::lost(error)))?;
    Ok(Answer { input_id: input.id, width, height })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        http::{header, Request},
        routing::post,
        Router,
    };
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::fs;
    use tower::ServiceExt;

    fn fixture(state: AppState) -> Router {
        Router::new()
            .route("/colour/preview", post(preview).layer(body_limit()))
            .route("/colour/apply", post(apply).layer(body_limit()))
            .with_state(state)
    }

    async fn call(api: &Router, route: &str, body: String) -> (StatusCode, Value) {
        let request = Request::post(route)
            .header(header::HOST, "127.0.0.1:8798")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap();
        let response = api.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), BODY_LIMIT).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    fn png(data: &[u8], width: u32, height: u32, colour: ColorType) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        image::write_buffer_with_format(&mut bytes, data, width, height, colour, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    const SOURCE: [u8; 8] = [10, 30, 60, 140, 20, 40, 80, 255];
    const IDENTITY_CUBE: &str = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";

    #[tokio::test]
    async fn isolated_handler_preserves_pixels_and_refuses_without_publishing() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let library = state.library.clone();
        let api = fixture(state);
        let source = library.add_input(&png(&SOURCE, 2, 1, ColorType::Rgba8)).unwrap();
        let source_path = library.input(&source.id).unwrap();
        let source_sha = Sha256::digest(fs::read(&source_path).unwrap());
        let dir = source_path.parent().unwrap();
        let entry_count = || fs::read_dir(dir).unwrap().count();
        let mask = library.add_input(&png(&[0, 255], 2, 1, ColorType::L8)).unwrap();
        let wrong_size = library.add_input(&png(&[255, 0], 1, 2, ColorType::L8)).unwrap();
        let large = library.add_input(&png(&vec![0; 4097 * 4096], 4097, 4096, ColorType::L8)).unwrap();
        let missing = library.add_input(&png(&[127, 127], 2, 1, ColorType::L8)).unwrap();
        fs::rename(library.input(&missing.id).unwrap(), root.path().join("missing.png")).unwrap();
        let count = entry_count();

        let neutral = json!({"source_input": source.id, "sliders": {}});
        let adjusted = json!({"source_input": source.id, "mask_input": mask.id, "sliders": {"lightness": 0.4}});
        for route in ["/colour/preview", "/colour/apply"] {
            assert_eq!(
                call(&api, route, neutral.to_string()).await,
                (StatusCode::OK, json!({"input_id": source.id, "width": 2, "height": 1}))
            );
            for (body, status, code) in [
                (String::new(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {"unknown": 0}}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {}, "lut": {"cube": "", "intensity": 0}}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {}, "lut": {"cube": IDENTITY_CUBE, "intensity": 2}}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {"lightness": 2}}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {}, "mask_input": wrong_size.id}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": source.id, "sliders": {}, "mask_input": source.id}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": large.id, "sliders": {}}).to_string(), StatusCode::BAD_REQUEST, "colour_invalid"),
                (json!({"source_input": "missing", "sliders": {}}).to_string(), StatusCode::NOT_FOUND, "work_not_found"),
                (json!({"source_input": missing.id, "sliders": {}}).to_string(), StatusCode::NOT_FOUND, "work_not_found"),
                (" ".repeat(BODY_LIMIT + 1), StatusCode::PAYLOAD_TOO_LARGE, "colour_invalid"),
            ] {
                let (actual, value) = call(&api, route, body).await;
                assert_eq!(actual, status, "{value}");
                assert_eq!(value["error"], code);
                assert_eq!(entry_count(), count);
            }
        }

        let (status, preview_value) = call(&api, "/colour/preview", adjusted.to_string()).await;
        assert_eq!(status, StatusCode::OK, "{preview_value}");
        assert_eq!(call(&api, "/colour/apply", adjusted.to_string()).await, (status, preview_value.clone()));
        let id = preview_value["input_id"].as_str().unwrap();
        assert_ne!(id, source.id);
        assert_eq!(preview_value, json!({"input_id": id, "width": 2, "height": 1}));
        let output_path = library.input(id).unwrap();
        let output = image::open(&output_path).unwrap().into_rgba8().into_raw();
        assert_eq!(output[..4], SOURCE[..4]);
        assert_ne!(output[4..7], SOURCE[4..7]);
        assert_eq!(output[7], SOURCE[7]);
        assert_eq!(entry_count(), count + 1);

        fs::rename(&output_path, root.path().join("result.png")).unwrap();
        fs::create_dir(&output_path).unwrap();
        for route in ["/colour/preview", "/colour/apply"] {
            let (status, value) = call(&api, route, adjusted.to_string()).await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{value}");
            assert_eq!(value["error"], "library_io");
            assert_eq!(entry_count(), count + 1);
            assert!(output_path.is_dir());
        }
        assert_eq!(Sha256::digest(fs::read(source_path).unwrap()), source_sha);
    }

    #[tokio::test]
    async fn registered_colour_tools_match_rest() {
        const CHILD: &str = "ART_TEST_COLOUR_MCP_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "app::colour_api::tests::registered_colour_tools_match_rest", "--nocapture"])
                .env(CHILD, "1")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }

        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let library = state.library.clone();
        let source_bytes = png(&SOURCE, 2, 1, ColorType::Rgba8);
        let source = library.add_input(&source_bytes).unwrap();
        let source_path = library.input(&source.id).unwrap();
        let mask = library.add_input(&png(&[0, 255], 2, 1, ColorType::L8)).unwrap();
        let wrong_size = library.add_input(&png(&[255, 0], 1, 2, ColorType::L8)).unwrap();
        let entry_count = || fs::read_dir(source_path.parent().unwrap()).unwrap().count();
        let initial_count = entry_count();
        let api = crate::app::build_router(state);
        for (route, name) in [("/colour/preview", "colour_preview"), ("/colour/apply", "colour_apply")] {
            for (look, expected_status, changed) in [
                (json!({"sliders": {}, "mask_input": mask.id}), StatusCode::OK, false),
                (json!({"sliders": {"lightness": 0.4}, "mask_input": mask.id}), StatusCode::OK, true),
                (json!({"sliders": {"lightness": 0.4}, "mask_input": wrong_size.id}), StatusCode::BAD_REQUEST, false),
                (json!({"sliders": {}, "lut": {"cube": IDENTITY_CUBE, "intensity": 2}}), StatusCode::BAD_REQUEST, false),
            ] {
                let mut arguments = look;
                arguments["source_input"] = json!(source.id);
                let before = entry_count();
                let (status, rest) = call(&api, route, arguments.to_string()).await;
                assert_eq!(status, expected_status, "{rest}");
                let rpc = json!({
                    "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                    "params": {"name": name, "arguments": arguments}
                });
                let (status, mcp) = call(&api, "/mcp", rpc.to_string()).await;
                assert_eq!(status, StatusCode::OK, "{mcp}");
                assert_eq!(mcp["id"], 7);
                let result = &mcp["result"];
                if expected_status.is_success() {
                    assert_eq!(result["isError"], false, "{mcp}");
                    assert_eq!(result["structuredContent"], rest);
                    let id = rest["input_id"].as_str().unwrap();
                    assert_eq!(rest, json!({"input_id": id, "width": 2, "height": 1}));
                    if changed {
                        assert_ne!(id, source.id);
                        let output = image::open(library.input(id).unwrap()).unwrap().into_rgba8().into_raw();
                        assert_eq!(output[..4], SOURCE[..4]);
                        assert_ne!(output[4..7], SOURCE[4..7]);
                        assert_eq!(output[7], SOURCE[7]);
                    } else {
                        assert_eq!(id, source.id);
                        assert_eq!(entry_count(), before);
                    }
                } else {
                    assert_eq!(rest["error"], "colour_invalid");
                    assert!(rest["detail"].as_str().is_some_and(|detail| !detail.is_empty()));
                    assert_eq!(result["isError"], true, "{mcp}");
                    assert!(result.get("structuredContent").is_none(), "{mcp}");
                    let error: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
                    assert_eq!(error, rest);
                    assert_eq!(entry_count(), before);
                }
            }
        }
        assert_eq!(entry_count(), initial_count + 1);
        assert_eq!(fs::read(source_path).unwrap(), source_bytes);
    }
}
