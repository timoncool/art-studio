#![allow(clippy::result_large_err)]

use std::sync::Arc;

use art_engine_api::{EngineError, Pixels};
use axum::{
    extract::{rejection::JsonRejection, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use image::{codecs::png::PngEncoder, ExtendedColorType, ImageEncoder};
use serde::{de::IgnoredAny, Deserialize, Deserializer};
use serde_json::{json, Value};

use super::{create_api, http::refuse, Localize};
use crate::{
    control::{self, ControlError, Kind, Map, Preprocessor},
    create::{self, CreateError, Recipe},
    library::{self, LibraryError},
    projects::ProjectError,
    models, AppState,
};

pub(super) const JSON_LIMIT: usize = 2 * 1024 * 1024;
const DISABLED: [&str; 4] = ["strength", "start", "end", "native"];

struct Unbound;

impl Preprocessor for Unbound {
    fn map(&self, kind: Kind, _source: &Pixels) -> Result<Map, ControlError> {
        Err(ControlError::Unavailable(kind))
    }
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum MapSource {
    Work { work: String },
    Input { input: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MapAsk {
    kind: Kind,
    source: MapSource,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    #[default]
    Reference,
    Native,
}

fn present<'de, D: Deserializer<'de>>(value: D) -> Result<bool, D::Error> {
    IgnoredAny::deserialize(value)?;
    Ok(true)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct EditAsk {
    kind: Kind,
    map_input: String,
    recipe: Value,
    #[serde(default)]
    mode: Mode,
    #[serde(default, deserialize_with = "present")]
    strength: bool,
    #[serde(default, deserialize_with = "present")]
    start: bool,
    #[serde(default, deserialize_with = "present")]
    end: bool,
    project: Option<String>,
}

fn control_label(name: &str) -> String {
    match name {
        "pose" => t!("control-kind-pose"),
        "face" => t!("control-kind-face"),
        "depth" => t!("control-kind-depth"),
        "soft edges" => t!("control-kind-soft-edges"),
        "Canny edges" => t!("control-kind-canny"),
        "lines" => t!("control-kind-lines"),
        "color" => t!("control-kind-color"),
        value => value.to_owned(),
    }
}

fn rejected(error: ControlError) -> Response {
    let (status, detail) = match error {
        ControlError::Invalid(detail) => (StatusCode::BAD_REQUEST, t!("control-invalid", detail = detail)),
        ControlError::Unavailable(kind) => (StatusCode::SERVICE_UNAVAILABLE, t!("control-unavailable", kind = control_label(kind.name()))),
        ControlError::Unsupported(field) => (StatusCode::UNPROCESSABLE_ENTITY, t!("control-unsupported", field = field)),
        ControlError::Failed(detail) => (StatusCode::INTERNAL_SERVER_ERROR, t!("control-failed", detail = control_label(detail))),
    };
    refuse(status, error.code(), detail)
}

fn library_error(error: LibraryError, field: &'static str) -> Response {
    match error {
        LibraryError::NotFound(_) | LibraryError::FileMissing(_) =>
            refuse(StatusCode::NOT_FOUND, error.code(), t!("control-invalid", detail = field)),
        LibraryError::Image(_) | LibraryError::NotPicture(_) => rejected(ControlError::Invalid(field)),
        _ => rejected(ControlError::Failed(field)),
    }
}

fn recipe_error(error: CreateError) -> Response {
    match error {
        CreateError::Library(error) => library_error(error, "recipe.source, recipe.references"),
        CreateError::Engine(EngineError::Unavailable { .. }) =>
            refuse(StatusCode::SERVICE_UNAVAILABLE, error.code(), t!("control-failed", detail = "recipe.model")),
        CreateError::UnknownModel(_) | CreateError::LoraNotInstalled(_) =>
            refuse(StatusCode::NOT_FOUND, error.code(), error.localize()),
        CreateError::Engine(EngineError::Unsupported { .. }) =>
            refuse(StatusCode::UNPROCESSABLE_ENTITY, error.code(), error.localize()),
        CreateError::Prompt(ref prompt) if prompt.is_missing() =>
            refuse(StatusCode::NOT_FOUND, error.code(), error.localize()),
        other if other.is_refusal() => refuse(StatusCode::BAD_REQUEST, other.code(), other.localize()),
        _ => rejected(ControlError::Failed("recipe")),
    }
}

pub(super) async fn map_create(
    State(state): State<AppState>,
    binding: Option<Extension<Arc<dyn Preprocessor>>>,
    asked: Result<Json<MapAsk>, JsonRejection>,
) -> Response {
    let Ok(Json(MapAsk { kind, source })) = asked else {
        return rejected(ControlError::Invalid("JSON: kind, source (work | input)"));
    };
    let made = tokio::task::spawn_blocking(super::carry(move || {
        let path = match source {
            MapSource::Work { work } => state.library.image(&work),
            MapSource::Input { input } => state.library.input(&input),
        }.map_err(|error| library_error(error, "source"))?;
        let (width, height) = image::image_dimensions(&path).map_err(|_| rejected(ControlError::Invalid("source")))?;
        control::pixel_count(width, height).ok_or_else(|| rejected(ControlError::Invalid("source.width, source.height")))?;
        let source = library::read_pixels(&path, 3).map_err(|error| library_error(error, "source"))?;
        let preprocessor = binding.as_ref().map_or(&Unbound as &dyn Preprocessor, |binding| binding.0.as_ref());
        let map = control::prepare_map(preprocessor, kind, &source).map_err(rejected)?;
        let color = if map.channels == 1 { ExtendedColorType::L8 } else { ExtendedColorType::Rgb8 };
        let mut png = Vec::new();
        PngEncoder::new(&mut png).write_image(&map.data, map.width, map.height, color)
            .map_err(|_| rejected(ControlError::Failed(kind.name())))?;
        state.library.add_input(&png).map_err(|_| rejected(ControlError::Failed(kind.name())))
    })).await;
    match made {
        Ok(Ok(input)) => Json(json!({ "kind": kind, "preview_url": format!("/inputs/{}", input.id), "input": input })).into_response(),
        Ok(Err(response)) => response,
        Err(_) => rejected(ControlError::Failed(kind.name())),
    }
}

async fn reference(state: &AppState, asked: Result<Json<EditAsk>, JsonRejection>) -> Result<(create::Planned, Option<String>), Response> {
    let Ok(Json(EditAsk { kind, map_input, recipe, mode, strength, start, end, project })) = asked else {
        return Err(rejected(ControlError::Invalid("JSON: kind, map_input, recipe, mode, project")));
    };
    let disabled = [strength, start, end, mode == Mode::Native];
    if let Some(field) = DISABLED.into_iter().zip(disabled).find_map(|(field, asked)| asked.then_some(field)) {
        return Err(rejected(ControlError::Unsupported(field)));
    }
    if recipe.pointer("/source/strength").is_some() {
        return Err(rejected(ControlError::Unsupported("recipe.source.strength")));
    }
    let mut recipe: Recipe = serde_json::from_value(recipe)
        .map_err(|_| rejected(ControlError::Invalid("recipe")))?;
    if recipe.operation.name() != "edit" || recipe.count != 1 || recipe.source.is_none() {
        return Err(rejected(ControlError::Invalid("recipe (operation=edit, count=1, source)")));
    }
    if project.as_deref() == Some("") {
        return Err(rejected(ControlError::Invalid("project")));
    }

    let state = state.clone();
    tokio::task::spawn_blocking(super::carry(move || {
        if let Some(pid) = &project {
            state.projects.check(pid).map_err(|error| match error {
                ProjectError::NotFound(_) => super::projects_api::failed(&error),
                ProjectError::Broken { .. } =>
                    refuse(StatusCode::UNPROCESSABLE_ENTITY, error.code(), t!("control-invalid", detail = "project")),
                _ => rejected(ControlError::Failed("project")),
            })?;
        }
        let model = models::resolve(&state.engines, &recipe.model)
            .ok_or_else(|| recipe_error(CreateError::UnknownModel(recipe.model.clone())))?;
        let family = &model.family.id;
        let allowed = matches!(family.as_str(), "qwen-image-21-turbo" | "flux3-klein")
            || cfg!(debug_assertions) && family == "mock" && model.model.engine == "mock";
        if !allowed || !model.family.caps.edit_by_words {
            return Err(rejected(ControlError::Unsupported("recipe.model")));
        }
        if recipe.references.len() >= usize::from(model.family.caps.references) {
            return Err(rejected(ControlError::Unsupported("recipe.references")));
        }
        let map = state.library.input(&map_input).map_err(|error| library_error(error, "map_input"))?;
        let (width, height) = image::image_dimensions(&map).map_err(|_| rejected(ControlError::Invalid("map_input")))?;
        control::pixel_count(width, height).ok_or_else(|| rejected(ControlError::Invalid("map_input.width, map_input.height")))?;
        library::read_pixels(&map, 3).map_err(|error| library_error(error, "map_input"))?;
        recipe.references.push(Default::default());
        recipe.references.last_mut().expect("the map is the last reference").input = Some(map_input);
        recipe.prompt.push_str(&format!("\n\nUse the last reference image as a guide for the {} of the edited image.", kind.name()));
        let planned = create::plan(recipe, &state.library, &state.engines, &state.assets, &state.prompts).map_err(recipe_error)?;
        Ok((planned, project))
    })).await.map_err(|_| rejected(ControlError::Failed("recipe")))?
}

#[derive(serde::Serialize)]
struct ReferencePlan {
    mode: &'static str,
    disabled: [&'static str; 4],
    #[serde(flatten)]
    planned: create::Planned,
}

pub(super) async fn plan(State(state): State<AppState>, asked: Result<Json<EditAsk>, JsonRejection>) -> Response {
    match reference(&state, asked).await {
        Ok((planned, _)) => Json(ReferencePlan { mode: "reference", disabled: DISABLED, planned }).into_response(),
        Err(response) => response,
    }
}

pub(super) async fn submit(State(state): State<AppState>, asked: Result<Json<EditAsk>, JsonRejection>) -> Response {
    let (planned, project) = match reference(&state, asked).await {
        Ok(ready) => ready,
        Err(response) => return response,
    };
    if let Some(problem) = planned.advised.problems.iter().find(|problem| problem.blocks) {
        return refuse(StatusCode::UNPROCESSABLE_ENTITY, problem.code, problem.text.clone());
    }
    match create::submit_in(&create_api::deps(&state), planned.recipe, project, false).await {
        Ok(task) => Json(task).into_response(),
        Err(error) => recipe_error(error),
    }
}
