use std::{io::Cursor, path::PathBuf};

use axum::{
    extract::{rejection::JsonRejection, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use image::{Pixel, Rgba};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{carry, create_api, http::refuse, projects_api, region_api, Localize};
use crate::{
    create::{self, CreateError, Recipe},
    library::{self, Input, Library},
    region::{self, Mask, RegionOperation, RegionOptions, RegionSettings, RegionSpec},
    text_mask::{self, TextMaskError, TextMaskSpec},
    AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Refine {
    source_work: String,
    pid: Option<String>,
    text_layer_id: String,
    text: TextMaskSpec,
    options: RegionOptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Redraw {
    source_work: String,
    pid: Option<String>,
    text_layer_id: String,
    text: TextMaskSpec,
    options: RegionOptions,
    #[serde(default)]
    area: RegionSettings,
}

fn failed(error: TextMaskError) -> Response {
    let status = if matches!(error, TextMaskError::Failed(_)) {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    refuse(status, error.code(), error.localize())
}

#[allow(clippy::result_large_err, reason = "Handlers return a localized response directly")]
fn store(library: &Library, data: &[u8], size: (u32, u32), color: image::ColorType) -> Result<Input, Response> {
    let mut png = Cursor::new(Vec::new());
    image::write_buffer_with_format(&mut png, data, size.0, size.1, color, image::ImageFormat::Png)
        .map_err(|_| failed(TextMaskError::Failed("PNG")))?;
    library.add_input(png.get_ref()).map_err(|error| create_api::refused(&CreateError::Library(error)))
}

pub(super) async fn render(State(state): State<AppState>, asked: Result<Json<TextMaskSpec>, JsonRejection>) -> Response {
    let Ok(Json(spec)) = asked else {
        return failed(TextMaskError::Invalid("JSON: width, height, text, x, y, box_width, font, size"));
    };
    match tokio::task::spawn_blocking(carry(move || {
        let mask = text_mask::render(&spec).map_err(failed)?;
        store(&state.library, mask.data(), mask.size(), image::ColorType::L8)
    })).await {
        Ok(Ok(input)) => Json(json!({ "input_id": input.id, "width": input.width, "height": input.height })).into_response(),
        Ok(Err(response)) => response,
        Err(_) => failed(TextMaskError::Failed("text/mask")),
    }
}

#[allow(clippy::result_large_err, reason = "Handlers return a localized response directly")]
fn source_mask(
    state: &AppState, work: &str, pid: Option<&str>, layer: &str, text: &TextMaskSpec,
) -> Result<(PathBuf, Mask), Response> {
    if layer.is_empty() || layer.len() > 128 || !layer.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)) {
        return Err(failed(TextMaskError::Invalid("text_layer_id")));
    }
    if let Some(pid) = pid {
        state.projects.check(pid).map_err(|error| projects_api::failed(&error))?;
    }
    let path = state.library.image(work).map_err(|error| create_api::refused(&CreateError::Library(error)))?;
    let size = image::image_dimensions(&path)
        .map_err(|error| create_api::refused(&CreateError::Library(library::LibraryError::Image(error.to_string()))))?;
    if size != (text.width, text.height) {
        return Err(failed(TextMaskError::Invalid("(text.width, text.height) ≠ source_work")));
    }
    let mask = text_mask::render(text).map_err(failed)?;
    Ok((path, mask))
}

fn placement(layer: String) -> Value {
    json!({ "insert": "above", "layer_id": layer, "hide_on_accept": true })
}

pub(super) async fn refine(State(state): State<AppState>, asked: Result<Json<Refine>, JsonRejection>) -> Response {
    let Ok(Json(Refine { source_work, pid, text_layer_id, text, options })) = asked else {
        return failed(TextMaskError::Invalid("JSON: source_work, text_layer_id, text, options"));
    };
    for (finite, field) in [
        (options.strength.is_finite(), "options.strength"),
        (options.guidance.is_none_or(f32::is_finite), "options.guidance"),
        (options.loras.iter().all(|lora| lora.weight.is_none_or(f32::is_finite)), "options.loras.weight"),
    ] {
        if !finite {
            return failed(TextMaskError::Invalid(field));
        }
    }
    let disk = state.clone();
    let (work, project, layer) = (source_work.clone(), pid.clone(), text_layer_id.clone());
    let input = match tokio::task::spawn_blocking(carry(move || {
        let (path, mask) = source_mask(&disk, &work, project.as_deref(), &layer, &text)?;
        let mut picture = library::read_pixels(&path, 4).map_err(|error| create_api::refused(&CreateError::Library(error)))?;
        if (picture.width, picture.height) != mask.size() {
            return Err(failed(TextMaskError::Invalid("(text.width, text.height) ≠ source_work")));
        }
        for (pixel, &coverage) in picture.data.chunks_exact_mut(4).zip(mask.data()) {
            if coverage != 0 {
                let mut base = Rgba([pixel[0], pixel[1], pixel[2], pixel[3]]);
                base.blend(&Rgba([255, 255, 255, coverage]));
                pixel.copy_from_slice(&base.0);
            }
        }
        store(&disk.library, &picture.data, mask.size(), image::ColorType::Rgba8)
    })).await {
        Ok(Ok(input)) => input,
        Ok(Err(response)) => return response,
        Err(_) => return failed(TextMaskError::Failed("text/refine")),
    };
    let recipe = serde_json::from_value::<Recipe>(json!({
        "operation": "refine", "source": { "input": input.id, "of": source_work, "strength": options.strength },
        "model": options.model, "prompt": options.prompt, "negative": options.negative, "steps": options.steps,
        "seed": options.seed, "guidance": options.guidance, "sampler": options.sampler, "scheduler": options.scheduler,
        "loras": options.loras, "raw": options.raw,
    }));
    let Ok(recipe) = recipe else {
        return failed(TextMaskError::Failed("refine recipe"));
    };
    match create::submit_in(&create_api::deps(&state), recipe, pid, false).await {
        Ok(task) => (StatusCode::ACCEPTED, Json(json!({ "task": task.id, "units": task.units, "placement": placement(text_layer_id) }))).into_response(),
        Err(error) => create_api::refused(&error),
    }
}

pub(super) async fn redraw(State(state): State<AppState>, asked: Result<Json<Redraw>, JsonRejection>) -> Response {
    let Ok(Json(Redraw { source_work, pid, text_layer_id, text, options, area })) = asked else {
        return failed(TextMaskError::Invalid("JSON: source_work, text_layer_id, text, options, area"));
    };
    let disk = state.clone();
    let (work, project, layer) = (source_work.clone(), pid.clone(), text_layer_id.clone());
    let mask = match tokio::task::spawn_blocking(carry(move || {
        source_mask(&disk, &work, project.as_deref(), &layer, &text).map(|(_, mask)| mask)
    })).await {
        Ok(Ok(mask)) => mask,
        Ok(Err(response)) => return response,
        Err(_) => return failed(TextMaskError::Failed("text/redraw")),
    };
    let spec = RegionSpec { operation: RegionOperation::Add, settings: area, options, point: None, ladder_lora: None };
    match region::enqueue_region(&create_api::deps(&state), source_work, pid, mask, spec).await {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id, "placement": placement(text_layer_id) }))).into_response(),
        Err(error) => region_api::failed(&error),
    }
}

#[cfg(test)]
mod tests;
