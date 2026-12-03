use std::{io::Cursor, path::PathBuf};

use axum::{
    extract::{rejection::JsonRejection, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{Semaphore, SemaphorePermit};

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

static TEXT_PREPARATION: Semaphore = Semaphore::const_new(1);

async fn prepare<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Box<Response>> + Send + 'static,
) -> Result<(SemaphorePermit<'static>, T), Box<Response>> {
    let permit = TEXT_PREPARATION.try_acquire().map_err(|_| {
        Box::new(refuse(StatusCode::SERVICE_UNAVAILABLE, "text_mask_busy", t!("text-mask-busy")))
    })?;
    tokio::task::spawn_blocking(carry(move || {
        let prepared = work()?;
        Ok((permit, prepared))
    }))
    .await
    .map_err(|_| Box::new(failed(TextMaskError::Failed("text preparation"))))?
}

fn failed(error: TextMaskError) -> Response {
    let status = if matches!(error, TextMaskError::Failed(_)) {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    refuse(status, error.code(), error.localize())
}

fn store(library: &Library, data: &[u8], size: (u32, u32), color: image::ColorType) -> Result<Input, Box<Response>> {
    let mut png = Cursor::new(Vec::new());
    image::write_buffer_with_format(&mut png, data, size.0, size.1, color, image::ImageFormat::Png)
        .map_err(|_| Box::new(failed(TextMaskError::Failed("PNG"))))?;
    library.add_input(png.get_ref())
        .map_err(|error| Box::new(create_api::refused(&CreateError::Library(error))))
}

pub(super) async fn render(State(state): State<AppState>, asked: Result<Json<TextMaskSpec>, JsonRejection>) -> Response {
    let Ok(Json(spec)) = asked else {
        return failed(TextMaskError::Invalid("JSON: width, height, text, x, y, box_width, font, size"));
    };
    match prepare(move || {
        let mask = text_mask::render(&spec).map_err(|error| Box::new(failed(error)))?;
        store(&state.library, mask.data(), mask.size(), image::ColorType::L8)
    }).await {
        Ok((_permit, input)) => Json(json!({ "input_id": input.id, "width": input.width, "height": input.height })).into_response(),
        Err(response) => *response,
    }
}

fn source_picture(
    state: &AppState, work: &str, pid: Option<&str>, layer: &str, text: &TextMaskSpec,
) -> Result<PathBuf, Box<Response>> {
    if layer.is_empty() || layer.len() > 128 || !layer.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)) {
        return Err(Box::new(failed(TextMaskError::Invalid("text_layer_id"))));
    }
    if let Some(pid) = pid {
        state.projects.check(pid).map_err(|error| Box::new(projects_api::failed(&error)))?;
    }
    let path = state.library.image(work)
        .map_err(|error| Box::new(create_api::refused(&CreateError::Library(error))))?;
    let size = image::image_dimensions(&path).map_err(|error| {
        Box::new(create_api::refused(&CreateError::Library(library::LibraryError::Image(error.to_string()))))
    })?;
    if size != (text.width, text.height) {
        return Err(Box::new(failed(TextMaskError::Invalid("(text.width, text.height) ≠ source_work"))));
    }
    Ok(path)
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
    let recipe = serde_json::from_value::<Recipe>(json!({
        "operation": "refine", "source": { "work": source_work, "strength": options.strength },
        "width": text.width, "height": text.height,
        "model": options.model, "prompt": options.prompt, "negative": options.negative, "steps": options.steps,
        "seed": options.seed, "guidance": options.guidance, "sampler": options.sampler, "scheduler": options.scheduler,
        "loras": options.loras, "raw": options.raw,
    }));
    let Ok(recipe) = recipe else {
        return failed(TextMaskError::Failed("refine recipe"));
    };
    let disk = state.clone();
    let (work, project, layer) = (source_work.clone(), pid.clone(), text_layer_id.clone());
    let (_permit, recipe) = match prepare(move || {
        let path = source_picture(&disk, &work, project.as_deref(), &layer, &text)?;
        // Canvas inserts the result into the source grid, so preflight the exact guide size.
        let mut recipe = create::plan(recipe, &disk.library, &disk.engines, &disk.assets, &disk.prompts)
            .map_err(|error| Box::new(create_api::refused(&error)))?.recipe;
        let source = recipe.source.as_mut().expect("Refine was planned with a source");
        let mask = text_mask::render(&text).map_err(|error| Box::new(failed(error)))?;
        let mut picture = library::read_pixels(&path, 3)
            .map_err(|error| Box::new(create_api::refused(&CreateError::Library(error))))?;
        if (picture.width, picture.height) != mask.size() {
            return Err(Box::new(failed(TextMaskError::Invalid("(text.width, text.height) ≠ source_work"))));
        }
        let (pixels, _) = picture.data.as_chunks_mut::<3>();
        for (rgb, &coverage) in pixels.iter_mut().zip(mask.data()) {
            let coverage = u32::from(coverage);
            for channel in rgb {
                *channel += ((u32::from(255 - *channel) * coverage + 127) / 255) as u8;
            }
        }
        let input = store(&disk.library, &picture.data, mask.size(), image::ColorType::Rgb8)?;
        source.of = source.work.take();
        source.input = Some(input.id);
        Ok(recipe)
    }).await {
        Ok(prepared) => prepared,
        Err(response) => return *response,
    };
    match create::submit_in(&create_api::deps(&state), recipe, pid, false).await {
        Ok(task) => (StatusCode::ACCEPTED, Json(json!({ "task": task.id, "units": task.units, "placement": placement(text_layer_id) }))).into_response(),
        Err(error) => create_api::refused(&error),
    }
}

fn has_redraw_weight(mask: &Mask, area: &RegionSettings, strength: f32) -> bool {
    if !(0.0 < strength && strength < 1.0) || area.expansion > 0 || area.blend > 1 || area.softness > 0 {
        return true;
    }
    let (width, height) = mask.size();
    let width = width as usize;
    let ink = mask.data();
    // With no outward stitch weight, only a selected pixel deeper than the edge can change.
    (1..height as usize - 1).any(|y| {
        (1..width - 1).any(|x| {
            let i = y * width + x;
            [i, i - 1, i + 1, i - width, i + width].into_iter().all(|p| ink[p] != 0)
        })
    })
}

pub(super) async fn redraw(State(state): State<AppState>, asked: Result<Json<Redraw>, JsonRejection>) -> Response {
    let Ok(Json(Redraw { source_work, pid, text_layer_id, text, options, area })) = asked else {
        return failed(TextMaskError::Invalid("JSON: source_work, text_layer_id, text, options, area"));
    };
    let disk = state.clone();
    let (work, project, layer) = (source_work.clone(), pid.clone(), text_layer_id.clone());
    let spec = RegionSpec { operation: RegionOperation::Add, settings: area, options, point: None, ladder_lora: None };
    let (_permit, (mask, spec)) = match prepare(move || {
        source_picture(&disk, &work, project.as_deref(), &layer, &text)?;
        let mask = text_mask::render(&text).map_err(|error| Box::new(failed(error)))?;
        if !has_redraw_weight(&mask, &spec.settings, spec.options.strength) {
            return Err(Box::new(refuse(StatusCode::BAD_REQUEST, "text_redraw_no_coverage", t!("text-redraw-no-coverage"))));
        }
        Ok((mask, spec))
    }).await {
        Ok(prepared) => prepared,
        Err(response) => return *response,
    };
    match region::enqueue_region(&create_api::deps(&state), source_work, pid, mask, spec).await {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id, "placement": placement(text_layer_id) }))).into_response(),
        Err(error) => region_api::failed(&error),
    }
}

#[cfg(test)]
mod tests;
