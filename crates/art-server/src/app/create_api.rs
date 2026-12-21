//! HTTP adapters of creating pictures, the engines and the library.

use std::collections::HashMap;

use axum::body::Body;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::fail::Fail;
use super::http::{joined, refuse};
use super::{serve_file_range, Localize};
use crate::create::{self, CreateError, Recipe};
use crate::engines::Busy;
use crate::library::{self, LibraryError, RandomOrder, RandomPagingError};
use crate::{models, AppState};

pub(super) fn deps(state: &AppState) -> create::Deps {
    create::Deps { jobs: state.jobs.clone(), engines: state.engines.clone(), library: state.library.clone(), assets: state.assets.clone(), previews: state.previews.clone(), tasks: state.tasks.clone(), prompts: state.prompts.clone() }
}

/// A refusal as the window reads it: the code, the words in its language, and what it can offer instead.
pub(super) fn refused(error: &CreateError) -> Response {
    if let CreateError::Project(error) = error {
        return super::projects_api::failed(error);
    }
    let status = match error {
        CreateError::Library(LibraryError::NotFound(_)) | CreateError::UnknownModel(_) | CreateError::LoraNotInstalled(_) => StatusCode::NOT_FOUND,
        CreateError::Prompt(error) if error.is_missing() => StatusCode::NOT_FOUND,
        other if other.is_refusal() => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let mut body = error.details();
    body["error"] = body["code"].take();
    body["detail"] = json!(error.localize());
    if let Some(fields) = body.as_object_mut() {
        fields.remove("code");
    }
    (status, Json(body)).into_response()
}

pub(super) fn lost(error: LibraryError) -> Response {
    refused(&CreateError::Library(error))
}

pub(super) fn recipe_of(body: Value) -> Result<Recipe, Fail> {
    serde_json::from_value(body).map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_recipe", error.to_string())))
}

/// Takes the `project` field off a request body: the project is no part of the recipe.
pub(super) fn lift_project(body: &mut Value) -> Result<Option<String>, Fail> {
    match body.as_object_mut().and_then(|fields| fields.remove("project")) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(pid)) if !pid.is_empty() => Ok(Some(pid)),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", "project: a project id"))),
    }
}

/// Takes the `first` field off a request body: how the task goes into the queue is no part of the recipe.
pub(super) fn lift_first(body: &mut Value) -> Result<bool, Fail> {
    match body.as_object_mut().and_then(|fields| fields.remove("first")) {
        None => Ok(false),
        Some(Value::Bool(first)) => Ok(first),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", "first: true or false"))),
    }
}

/// Every registered engine as it describes itself on this computer, and the model that is loaded now.
pub(super) async fn engines_get(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    let answer = tokio::task::spawn_blocking(move || {
        let manifests: Vec<_> = engines.entries().iter().map(|entry| entry.engine.describe()).collect();
        json!({ "engines": manifests, "loaded": engines.status() })
    })
    .await;
    match joined(answer) {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => response,
    }
}

pub(super) async fn engines_unload(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    match joined(tokio::task::spawn_blocking(move || engines.unload()).await) {
        Ok(Ok(unloaded)) => Json(json!({ "unloaded": unloaded })).into_response(),
        Ok(Err(Busy)) => refuse(StatusCode::CONFLICT, "engines_busy", t!("engines-busy")),
        Err(response) => response,
    }
}

/// GET /runs?model=&last=: the run journal, the latest runs oldest first and what they add up to.
pub(super) async fn runs_get(State(state): State<AppState>, Query(query): Query<HashMap<String, String>>) -> Response {
    let model = query.get("model").map(String::as_str).filter(|model| !model.is_empty());
    let last = match query.get("last") {
        None => 100,
        Some(last) => match last.parse::<usize>() {
            Ok(last) => last,
            Err(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "last: a number"),
        },
    };
    Json(state.engines.runs().read(model, last)).into_response()
}

pub(super) async fn models_get(State(state): State<AppState>) -> Response {
    let engines = state.engines.clone();
    match joined(tokio::task::spawn_blocking(move || {
        models::cards(&engines).into_iter().map(|card| {
            let request = art_engine_api::Request::new(&card.family, art_engine_api::Operation::Create, "batch", card.defaults.width, card.defaults.height, card.defaults.steps, 1);
            let mut value = json!(card);
            value["caps"]["batch_size"] = json!(engines.batch_limit(&card.engine, &request));
            value
        }).collect::<Vec<_>>()
    }).await) {
        Ok(cards) => Json(json!({ "models": cards })).into_response(),
        Err(response) => response,
    }
}

/// POST /tasks: the recipe, and beside it the project (`project`) the works belong to and whether the task goes
/// first in the queue (`first`). The prompt goes into the history of all work and of the project; a history that
/// cannot be written is told in `history_error` and does not stop the pictures.
pub(super) async fn task_create(State(state): State<AppState>, Json(mut body): Json<Value>) -> Response {
    let project = match lift_project(&mut body) {
        Ok(project) => project,
        Err(fail) => return fail.into_response(),
    };
    let first = match lift_first(&mut body) {
        Ok(first) => first,
        Err(fail) => return fail.into_response(),
    };
    if body.get("kind").and_then(Value::as_str) == Some("region_edit") {
        return super::region_api::repeat(&state, body, project).await;
    }
    let payment = body.as_object_mut().and_then(|fields| fields.remove("cloud_approval"));
    let mut recipe = match recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    if let Some(pid) = project.clone() {
        let check = state.clone();
        match joined(tokio::task::spawn_blocking(move || check.check_project(&pid)).await) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return super::projects_api::failed(&error),
            Err(response) => return response,
        }
    }
    let permits = match super::cloud_generation::approve(&state, &mut recipe, payment).await {
        Ok(permits) => permits,
        Err(error) => return error,
    };
    let prompt = recipe.prompt.clone();
    // Keep the explicitly selected local reviewer available for completed pictures.
    if state.assistant.review_target().is_none() || crate::engines::selection::load_selection(&state.models_root)["image_metrics"] != "on" {
        state.assistant.stop().await;
    }
    let task = match create::submit_authorized(&deps(&state), recipe, project.clone(), first, permits).await {
        Ok(task) => task,
        Err(error) => return refused(&error),
    };
    let history_of = project.clone();
    let projects = state.projects.clone();
    let recorded = joined(tokio::task::spawn_blocking(move || projects.record_prompt(project.as_deref(), &prompt)).await);
    let mut answer = json!(task);
    match recorded {
        Ok(Ok(())) => {
            super::publish(json!({ "changed": "history", "pid": history_of, "by": super::context::current_actor() }));
        }
        Ok(Err(error)) => {
            tracing::error!("[ERROR] the prompt history did not take a prompt: {} {}", error.code(), error.localize());
            answer["history_error"] = json!({ "code": error.code(), "detail": error.localize() });
        }
        Err(response) => return response,
    }
    Json(answer).into_response()
}

pub(super) async fn task_plan(State(state): State<AppState>, Query(query): Query<HashMap<String, String>>, Json(mut body): Json<Value>) -> Response {
    if let Err(fail) = lift_project(&mut body) {
        return fail.into_response();
    }
    let recipe = match recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    let (library, engines, assets, prompts) = (state.library.clone(), state.engines.clone(), state.assets.clone(), state.prompts.clone());
    let plan = if query.get("selection").is_some_and(|v| v == "1") { create::plan_selection } else { create::plan };
    match joined(tokio::task::spawn_blocking(move || plan(recipe, &library, &engines, &assets, &prompts)).await) {
        Ok(Ok(planned)) => Json(planned).into_response(),
        Ok(Err(error)) => refused(&error),
        Err(response) => response,
    }
}

pub(super) async fn job_preview(
    State(state): State<AppState>,
    AxPath(job_id): AxPath<String>,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    let invalid_query = || refuse(StatusCode::BAD_REQUEST, "bad_request", t!(
        "engine-bad-request", field = "query".to_string(), detail = "frame=N (N > 0) | raw=N | frames=true".to_string()
    ));
    let jpeg = |number| state.previews.jpeg(&job_id, number)
        .map(|bytes| ([(header::CONTENT_TYPE, "image/jpeg")], bytes).into_response());
    let response = match query.as_slice() {
        [] => jpeg(None),
        [(key, value)] if key == "raw" && value.bytes().all(|byte| byte.is_ascii_digit()) => {
            let Ok(number) = value.parse::<std::num::NonZeroU32>() else { return invalid_query() };
            state.previews.raw(&job_id, number.get()).map(|(width, height, channels, bytes)| {
                let mime = format!("application/octet-stream; width={width}; height={height}; channels={channels}");
                ([(header::CONTENT_TYPE, mime)], bytes).into_response()
            })
        }
        [(key, value)] if key == "frame" && value.bytes().all(|byte| byte.is_ascii_digit()) => {
            let Ok(number) = value.parse::<std::num::NonZeroU32>() else {
                return invalid_query();
            };
            jpeg(Some(number.get()))
        }
        [(key, value)] if key == "frames" && value == "true" => {
            state.previews.frames(&job_id).map(|frames| Json(json!({ "frames": frames })).into_response())
        }
        _ => return invalid_query(),
    };
    let response = response.unwrap_or_else(|| refuse(StatusCode::NOT_FOUND, "no_preview", job_id));
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

/// Takes a picture handed to an operation (a mask, a painted-over copy): the picture itself as the body, or
/// `{"path": ..}` naming a file of this computer. Answers its id and size.
pub(super) async fn input_add(State(state): State<AppState>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    let json = headers.get(header::CONTENT_TYPE).and_then(|kind| kind.to_str().ok()).is_some_and(|kind| kind.starts_with("application/json"));
    let library = state.library.clone();
    let kept = tokio::task::spawn_blocking(move || {
        if !json {
            return library.add_input(&body);
        }
        let asked: Value = serde_json::from_slice(&body).map_err(|error| LibraryError::Image(error.to_string()))?;
        let path = asked.get("path").and_then(Value::as_str).ok_or_else(|| LibraryError::Image("path: the file to take".into()))?;
        let bytes = std::fs::read(path).map_err(|error| LibraryError::Io(format!("{path}: {error}")))?;
        library.add_input(&bytes)
    })
    .await;
    match joined(kept) {
        Ok(Ok(input)) => Json(input).into_response(),
        Ok(Err(error @ (LibraryError::Image(_) | LibraryError::NotPicture(_)))) => refuse(StatusCode::BAD_REQUEST, error.code(), error.localize()),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn input_file(State(state): State<AppState>, AxPath(id): AxPath<String>, request: Request<Body>) -> Response {
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.input(&id)).await) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) fn bad_works_parameter(key: &str, expected: &str) -> Fail {
    if matches!(key, "color" | "color_distance") {
        return Fail::of((StatusCode::BAD_REQUEST, Json(color_parameter_error(key, expected))).into_response());
    }
    Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", format!("{key}: {expected}")))
}

pub(super) fn color_parameter_error(key: &str, expected: &str) -> Value {
    json!({ "error": "bad_works_parameter", "detail": format!("{key}: {expected}") })
}

pub(super) fn color_index_response(indexing: library::ColorIndexing) -> Response {
    let (code, detail) = if !indexing.scope_complete || indexing.pending != Some(0) {
        ("color_index_pending", t!("works-color-index-pending"))
    } else {
        ("color_index_failed", t!("works-color-index-failed"))
    };
    (StatusCode::CONFLICT, Json(json!({
        "error": code, "detail": detail, "indexing": indexing,
    }))).into_response()
}

fn invalid_works_expression(error: library::SearchExpressionError) -> Fail {
    use library::SearchExpressionErrorKind as Kind;

    let reason = match error.kind {
        Kind::TooLong => "too_long",
        Kind::TooManyTerms => "too_many_terms",
        Kind::TooDeep => "too_deep",
        Kind::ControlCharacter => "control_character",
        Kind::EmptyTerm => "empty_term",
        Kind::UnclosedQuote => "unclosed_quote",
        Kind::UnclosedGroup => "unclosed_group",
        Kind::UnexpectedClose => "unexpected_close",
        Kind::ExpectedTerm => "expected_term",
        Kind::ExpectedOperator => "expected_operator",
    };
    Fail::of((StatusCode::BAD_REQUEST, Json(json!({
        "error": "works_expression_invalid",
        "detail": t!("works-expression-invalid"),
        "reason": reason,
        "start_utf16": error.start_utf16,
        "end_utf16": error.end_utf16,
    }))).into_response())
}

fn single_works_parameter<'a>(asked: &'a [(String, String)], key: &str) -> Result<Option<&'a str>, Fail> {
    let mut values = asked.iter().filter(|(name, _)| name == key).map(|(_, value)| value.as_str());
    let value = values.next();
    if values.next().is_some() {
        if matches!(key, "color" | "color_distance") {
            return Err(bad_works_parameter(key, &t!("works-color-single")));
        }
        return Err(bad_works_parameter(key, "one value"));
    }
    Ok(value)
}

pub(super) fn works_query(asked: &[(String, String)]) -> Result<(library::Query, bool), Fail> {
    for field in ["color", "color_distance"] {
        if asked.iter().any(|(name, _)| name == field) {
            return Err(bad_works_parameter(field, &t!("works-color-unavailable")));
        }
    }
    parse_works_query(asked, None)
}

pub(super) fn works_color_query(asked: &[(String, String)]) -> Result<(library::Query, bool), Fail> {
    let raw_color = single_works_parameter(asked, "color")?;
    let distance = single_works_parameter(asked, "color_distance")?;
    let color = match raw_color {
        Some(raw) => {
            // One query parameter (also for MCP), with up to the full 16-swatch palette.
            let mut rgb = Vec::new();
            for (index, part) in raw.split(',').enumerate() {
                let packed = part.strip_prefix('#')
                    .filter(|hex| index < 16 && hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                    .ok_or_else(|| bad_works_parameter("color", &t!("works-color-format")))?;
                let [_, red, green, blue] = packed.to_be_bytes();
                rgb.push([red, green, blue]);
            }
            // A combination has no order; cursor signatures must not depend on click order.
            rgb.sort_unstable();
            rgb.dedup();
            let distance = match distance {
                None => 48,
                Some(value) => value.parse::<u8>().ok()
                    .filter(|parsed| *parsed <= 100 && value.bytes().all(|byte| byte.is_ascii_digit()))
                    .ok_or_else(|| bad_works_parameter("color_distance", &t!("works-color-distance")))?,
            };
            Some(library::ColorFilter { rgb, distance })
        }
        None if distance.is_some() => return Err(bad_works_parameter("color_distance", &t!("works-color-required"))),
        None => None,
    };
    parse_works_query(asked, color)
}

fn parse_works_query(
    asked: &[(String, String)],
    color: Option<library::ColorFilter>,
) -> Result<(library::Query, bool), Fail> {
    let single = |key: &str| single_works_parameter(asked, key);
    let id = |key: &str| match single(key)? {
        Some(value) if value.trim().is_empty() || value.contains('\0') => Err(bad_works_parameter(key, "a nonempty id")),
        value => Ok(value.map(str::to_owned)),
    };
    let list = |key: &str| {
        asked.iter().filter(|(name, _)| name == key)
            .flat_map(|(_, value)| value.split(',').map(str::trim))
            .map(|value| {
                if value.is_empty() || value.contains('\0') {
                    return Err(bad_works_parameter(key, "a list of nonempty values"));
                }
                Ok(value.to_owned())
            })
            .collect::<Result<Vec<_>, _>>()
    };
    let number = |key: &str| {
        single(key)?.map(|value| value.parse::<i64>().map_err(|_| bad_works_parameter(key, "a number"))).transpose()
    };
    let time = |key: &str| match number(key)? {
        Some(seconds) if seconds < 0 => Err(bad_works_parameter(key, "nonnegative Unix seconds")),
        seconds => Ok(seconds),
    };
    let dimension = |key: &str| {
        single(key)?.map(|value| value.parse::<u32>().map_err(|_| bad_works_parameter(key, "a nonnegative pixel count"))).transpose()
    };
    let flag = |key: &str| match single(key)? {
        None => Ok(None),
        Some("1") => Ok(Some(true)),
        Some("0") => Ok(Some(false)),
        Some(_) => Err(bad_works_parameter(key, "1 or 0")),
    };
    let level_bound = |key: &str| -> Result<Option<u8>, Fail> {
        let Some(value) = single(key)? else { return Ok(None); };
        match value {
            "0" => Ok(Some(0)), "1" => Ok(Some(1)), "2" => Ok(Some(2)), "3" => Ok(Some(3)),
            _ => Err(bad_works_parameter(key, "0, 1, 2 or 3")),
        }
    };
    let with_purposes = match single("purpose")? {
        None => false,
        Some("all") => true,
        Some(_) => return Err(bad_works_parameter("purpose", "all")),
    };
    let with_facets = match single("facets")? {
        None => false,
        Some("1") => true,
        Some(_) => return Err(bad_works_parameter("facets", "1")),
    };
    let (since, until) = (time("since")?, time("until")?);
    if since.zip(until).is_some_and(|(since, until)| since > until) {
        return Err(bad_works_parameter("until", "at or after since"));
    }
    // The full encoded request target is limited to 65,534 bytes by the HTTP stack.
    // Preserve boundary whitespace and case. Trimming here only checks for blank input.
    let prompt_exact = match single("prompt_exact")? {
        Some(prompt) if prompt.trim().is_empty() || prompt.contains('\0') => {
            return Err(bad_works_parameter("prompt_exact", "a nonblank prompt without null characters"));
        }
        prompt => prompt.map(str::to_owned),
    };
    let q = single("q")?;
    let (text, expression) = match single("syntax")? {
        None => {
            if q.is_some_and(|text| text.contains('\0')) {
                return Err(bad_works_parameter("q", "text without null characters"));
            }
            (q.map(str::to_owned), None)
        }
        Some("expression") => {
            let expression = library::WorksExpression::parse(q.unwrap_or_default()).map_err(invalid_works_expression)?;
            (None, expression)
        }
        Some(_) => return Err(bad_works_parameter("syntax", "expression")),
    };
    let seed = single("seed")?.map(|value| {
        if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
            if let Ok(seed) = value.parse::<u64>() {
                return Ok(seed);
            }
        }
        Err(bad_works_parameter("seed", "an unsigned decimal integer"))
    }).transpose()?;
    let size = single("size")?.map(|value| {
        library::Query::parse_size_filter(value).ok_or_else(|| {
            bad_works_parameter("size", "WIDTHxHEIGHT or W:H (each part 1 to 16384), landscape, portrait, or square")
        })
    }).transpose()?;
    let steps = single("steps")?.map(|value| {
        library::Query::parse_steps_filter(value)
            .ok_or_else(|| bad_works_parameter("steps", "a positive integer or an inclusive MIN-MAX range"))
    }).transpose()?;
    let sampler = single("sampler")?.map(|value| {
        library::Query::parse_sampler_filter(value)
            .ok_or_else(|| bad_works_parameter("sampler", "one nonempty id, at most 128 UTF-8 bytes"))
    }).transpose()?;
    let cfg = single("cfg")?.map(|value| {
        library::Query::parse_cfg_filter(value)
            .ok_or_else(|| bad_works_parameter("cfg", "a finite nonnegative decimal number"))
    }).transpose()?;
    let detector_level = level_bound("detector_level")?;
    let detector_category = id("detector_category")?.map(|category| category.trim().to_lowercase());
    let score_bound = |key: &str| -> Result<Option<u8>, Fail> {
        let Some(value) = single(key)? else { return Ok(None); };
        value.parse::<u8>().ok().filter(|bound| *bound <= 100).map(Some)
            .ok_or_else(|| bad_works_parameter(key, "0..100"))
    };
    let max_quality = score_bound("max_quality")?;
    let min_quality = score_bound("min_quality")?;
    let max_technical_score = score_bound("max_technical_score")?;
    let min_technical_score = score_bound("min_technical_score")?;
    let max_visual_score = score_bound("max_visual_score")?;
    let min_visual_score = score_bound("min_visual_score")?;
    for (name, lower, upper) in [
        ("min_quality", min_quality, max_quality),
        ("min_technical_score", min_technical_score, max_technical_score),
        ("min_visual_score", min_visual_score, max_visual_score),
    ] {
        if lower.zip(upper).is_some_and(|(min, max)| min > max) {
            return Err(bad_works_parameter(name, "minimum must not exceed maximum"));
        }
    }
    let min_detector_level = level_bound("min_detector_level")?;
    let artifact = match id("artifact")?.map(|value| value.trim().to_lowercase()) {
        Some(value) if ["overexposed", "underexposed", "oversaturated", "blurry", "noisy", "artifacts", "low_contrast", "weird"].contains(&value.as_str()) => Some(value),
        Some(_) => return Err(bad_works_parameter("artifact", "overexposed, underexposed, oversaturated, blurry, noisy, artifacts, low_contrast or weird")),
        None => None,
    };
    Ok((library::Query {
        limit: number("limit")?.unwrap_or(60).clamp(1, 200) as u32,
        before: number("before")?,
        task: id("task")?,
        project: id("project")?,
        text,
        expression,
        prompt_exact,
        model: list("model")?,
        operation: list("operation")?,
        favorite: flag("favorite")?,
        disliked: flag("disliked")?,
        kept: flag("kept")?,
        metric_tag: id("metric_tag")?.map(|tag|tag.trim().to_lowercase()),
        prompt_tag: id("prompt_tag")?.map(|tag|tag.trim().to_lowercase()),
        artifact,
        detector_level,
        detector_category,
        min_detector_level,
        max_quality,
        min_quality,
        max_technical_score,
        min_technical_score,
        max_visual_score,
        min_visual_score,
        since,
        until,
        seed,
        size,
        steps,
        sampler,
        cfg,
        min_width: dimension("min_width")?,
        min_height: dimension("min_height")?,
        parent: id("parent")?,
        purpose: None,
        with_purposes,
        color,
    }, with_facets))
}

fn works_page_query(asked: &[(String, String)]) -> Result<(library::Query, bool, Option<RandomOrder>), Fail> {
    let (query, with_facets) = works_color_query(asked)?;
    let single = |key: &str| single_works_parameter(asked, key);
    let sort = single("sort")?;
    let random_seed = single("random_seed")?;
    let cursor = single("cursor")?;
    let random = match sort {
        None => {
            for (key, value) in [("random_seed", random_seed), ("cursor", cursor)] {
                if value.is_some() {
                    return Err(bad_works_parameter(key, "requires sort=random"));
                }
            }
            None
        }
        Some("random") => {
            if query.before.is_some() {
                return Err(bad_works_parameter("before", "unavailable with sort=random"));
            }
            let seed = random_seed
                .filter(|value| value.bytes().all(|byte| byte.is_ascii_digit()))
                .and_then(|value| value.parse::<u32>().ok())
                .ok_or_else(|| bad_works_parameter("random_seed", "an unsigned 32-bit decimal integer"))?;
            Some(RandomOrder::for_query(&query, seed, cursor).map_err(|error| match error {
                RandomPagingError::InvalidCursor => bad_works_parameter("cursor", "a seeded-random continuation token"),
                RandomPagingError::Mismatch => Fail::of(refuse(
                    StatusCode::CONFLICT,
                    "works_cursor_mismatch",
                    t!("works-cursor-mismatch"),
                )),
                RandomPagingError::Library(error) => Fail::of(lost(error)),
            })?)
        }
        Some(_) => return Err(bad_works_parameter("sort", SORT_VALUES)),
    };
    Ok((query, with_facets, random))
}

const SORT_VALUES: &str = "random, detail, score, visual_score, detector_level or quality";

fn with_search_readiness(mut page: library::Page, models: &std::path::Path) -> library::Page {
    if let Some(facets) = page.facets.as_mut().filter(|facets| facets.semantic_ready == Some(true)) {
        let detector = models.join("detector");
        if !["mobileclip2_s2_vision.onnx", "mobileclip2_s2_text.onnx", "vocab.json", "merges.txt"]
            .iter().all(|name| detector.join(name).metadata().is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0))
        {
            facets.semantic_ready = None;
        }
    }
    page
}

pub(super) async fn work_folders(State(state): State<AppState>) -> Response {
    match joined(tokio::task::spawn_blocking(move || state.library.work_folders()).await) {
        Ok(Ok(folders)) => Json(json!({ "folders": folders })).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn works_list(State(state): State<AppState>, Query(asked): Query<Vec<(String, String)>>) -> Response {
    let semantic = match single_works_parameter(&asked, "semantic") {
        Ok(value) => value,
        Err(fail) => return fail.into_response(),
    };
    if let Some(flag) = semantic {
        if flag != "1" {
            return bad_works_parameter("semantic", "1").into_response();
        }
        if matches!(single_works_parameter(&asked, "syntax"), Ok(Some("expression"))) {
            return bad_works_parameter("semantic", "plain words, without syntax=expression").into_response();
        }
        for key in ["sort", "cursor", "random_seed"] {
            if asked.iter().any(|(name, _)| name == key) {
                return bad_works_parameter(key, "unavailable with semantic=1").into_response();
            }
        }
        let text = match single_works_parameter(&asked, "q") {
            Ok(Some(text)) if !text.trim().is_empty() && !text.contains('\0') => text.to_owned(),
            Ok(_) => return bad_works_parameter("q", "nonblank words for semantic search").into_response(),
            Err(fail) => return fail.into_response(),
        };
        let (mut query, with_facets) = match works_color_query(&asked) {
            Ok(parsed) => parsed,
            Err(fail) => return fail.into_response(),
        };
        // The semantic vector replaces keyword search, not the exact-prompt filter.
        query.text = None;
        query.expression = None;
        let models_root = state.models_root.clone();
        let vector = match tokio::task::spawn_blocking(move || super::detector_api::embed_text(&models_root, &text)).await {
            Ok(Ok(vector)) => vector,
            Ok(Err(detail)) => return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"error": "semantic_unavailable", "detail": detail}))).into_response(),
            Err(error) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "semantic_failed", "detail": error.to_string()}))).into_response(),
        };
        let library = state.library.clone();
        return match joined(tokio::task::spawn_blocking(move || library.semantic_search(&query, &vector, with_facets)).await) {
            Ok(Ok(Ok(page))) => Json(page).into_response(),
            Ok(Ok(Err(indexing))) => color_index_response(indexing),
            Ok(Err(error)) => lost(error),
            Err(response) => response,
        };
    }
    if asked.iter().any(|(key, value)| key == "sort" && matches!(value.as_str(), "detail" | "score" | "visual_score" | "detector_level" | "quality")) {
        let order = match single_works_parameter(&asked, "sort") {
            Ok(Some("detail")) => library::SortOrder::Detail,
            Ok(Some("score")) => library::SortOrder::Score,
            Ok(Some("visual_score")) => library::SortOrder::VisualScore,
            Ok(Some("detector_level")) => library::SortOrder::DetectorLevel,
            Ok(Some("quality")) => library::SortOrder::Quality,
            Err(e) => return e.into_response(),
            _ => return bad_works_parameter("sort", SORT_VALUES).into_response(),
        };
        if asked.iter().any(|(key, _)| key == "random_seed" || key == "before") {
            return bad_works_parameter("sort", "detail, score, visual_score, detector_level or quality with cursor only").into_response();
        }
        let cursor = match single_works_parameter(&asked, "cursor") {
            Ok(value) => value.map(str::to_owned),
            Err(e) => return e.into_response(),
        };
        let clean: Vec<_> = asked.into_iter().filter(|(key, _)| key != "sort" && key != "cursor").collect();
        let (query, facets) = match works_color_query(&clean) {
            Ok(q) => q,
            Err(e) => return e.into_response(),
        };
        let library = state.library.clone();
        return match joined(tokio::task::spawn_blocking(move || {
            library.query_sorted(&query, order, cursor.as_deref(), facets)
                .map(|result| result.map(|page| with_search_readiness(page, &state.models_root)))
        }).await) {
            Ok(Ok(Ok(page))) => Json(page).into_response(),
            Ok(Ok(Err(indexing))) => color_index_response(indexing),
            Ok(Err(library::DatePagingError::Library(e))) => lost(e),
            Ok(Err(_)) => bad_works_parameter("cursor", "matching sort cursor for this query").into_response(),
            Err(resp) => resp,
        };
    }
    let (query, with_facets, random) = match works_page_query(&asked) {
        Ok(query) => query,
        Err(fail) => return fail.into_response(),
    };
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || {
        library.query_works(&query, random.as_ref(), with_facets)
            .map(|result| result.map(|page| with_search_readiness(page, &state.models_root)))
    }).await) {
        Ok(Ok(Ok(page))) => Json(page).into_response(),
        Ok(Ok(Err(indexing))) => color_index_response(indexing),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn work_get(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.get(&id)).await) {
        Ok(Ok(mut shown)) => {
            shown.work.project_studio_tags();
            Json(shown).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

/// Marks a work as liked or disliked: `{"favorite": bool}`, `{"disliked": bool}` or both.
pub(super) async fn work_convert(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let Some(ext @ ("jxl"|"jph"|"webp"))=body["format"].as_str() else {return refuse(StatusCode::BAD_REQUEST,"bad_request","format")};
    let library=state.library.clone();
    let target=ext.to_owned();
    let key=id.clone();
    match joined(tokio::task::spawn_blocking(move||library.convert_master(&key,&target)).await){
        Ok(Ok(file))=>{super::publish(json!({"changed":"works","work":id}));Json(json!({"file":file})).into_response()},
        Ok(Err(error))=>lost(error),Err(response)=>response,
    }
}

pub(super) async fn work_mark(State(state): State<AppState>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> Response {
    let flag = |key: &str| match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(on)) => Ok(Some(*on)),
        Some(_) => Err(Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", format!("{key}: true or false")))),
    };
    let (favorite, disliked) = match (flag("favorite"), flag("disliked")) {
        (Ok(favorite), Ok(disliked)) => (favorite, disliked),
        (Err(fail), _) | (_, Err(fail)) => return fail.into_response(),
    };
    let library = state.library.clone();
    let marked = id.clone();
    let kept = match flag("kept") { Ok(value) => value, Err(fail) => return fail.into_response() };
    if favorite == Some(true) && disliked == Some(true) {
        return bad_works_parameter("favorite", "only one active mark").into_response();
    }
    if kept == Some(true) && (favorite == Some(true) || disliked == Some(true)) {
        return bad_works_parameter("kept", "only one active mark").into_response();
    }
    match joined(tokio::task::spawn_blocking(move || match kept {
        Some(on) => library.review(&marked, favorite, disliked, Some(on)),
        None => library.mark(&marked, favorite, disliked),
    }).await) {
        Ok(Ok(shown)) => {
            super::publish(json!({ "changed": "works", "work": id, "marked": true }));
            Json(shown).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum DownloadFormat { Png, Webp, Jpg, Jph, Jxl }

#[derive(serde::Deserialize)]
pub(super) struct WorkFileQuery {
    format: Option<DownloadFormat>,
    quality: Option<u8>,
    original: Option<bool>,
    with_params: Option<bool>,
}

pub(super) async fn work_file(
    State(state): State<AppState>,
    AxPath(id): AxPath<String>,
    Query(asked): Query<WorkFileQuery>,
    request: Request<Body>,
) -> Response {
    let library = state.library.clone();
    if asked.original == Some(true) {
        if asked.with_params == Some(false) || asked.format.is_some() {
            return bad_works_parameter("original", "an unmodified original without conversion or metadata removal").into_response();
        }
        return match joined(tokio::task::spawn_blocking(move || library.image(&id)).await) {
            Ok(Ok(path)) => serve_file_range(&path,request,path.file_name().map(|v|v.to_string_lossy().into_owned())).await,
            Ok(Err(error)) => lost(error), Err(response)=>response,
        };
    }
    if let Some(format) = asked.format {
        use art_media::Format;
        let (kind,mime,ext) = match format {
            DownloadFormat::Png => (Format::Png,"image/png","png"),
            DownloadFormat::Webp => (Format::Webp,"image/webp","webp"),
            DownloadFormat::Jph => (Format::Jph,"image/jph","jph"),
            DownloadFormat::Jxl => (Format::Jxl,"image/jxl","jxl"),
            DownloadFormat::Jpg => (Format::Jpeg(asked.quality.unwrap_or(95).clamp(1,100)),"image/jpeg","jpg"),
        };
        if matches!(format, DownloadFormat::Jpg) && asked.with_params == Some(true) {
            return bad_works_parameter("with_params", "false for JPEG").into_response();
        }
        let params = !matches!(format, DownloadFormat::Jpg) && asked.with_params.unwrap_or(true);
        let name = format!("{}.{}",id,ext);
        enum Download { Original(std::path::PathBuf), Copy(Vec<u8>) }
        return match joined(tokio::task::spawn_blocking(move || {
            let path = library.image(&id)?;
            if params && path.extension().is_some_and(|actual|actual==ext) && !library.has_visual_review(&id)? {
                Ok::<_,LibraryError>(Download::Original(path))
            } else {
                library.export_raster(&id,kind,params).map(Download::Copy)
            }
        }).await) {
            Ok(Ok(Download::Original(path))) => serve_file_range(&path,request,Some(name)).await,
            Ok(Ok(Download::Copy(bytes))) => ([(header::CONTENT_TYPE,mime),(header::CACHE_CONTROL,"no-store")],bytes).into_response(),
            Ok(Err(error)) => lost(error),
            Err(response) => response,
        };
    }
    if asked.with_params == Some(false) {
        return match joined(tokio::task::spawn_blocking(move || library.clean_png(&id)).await) {
            Ok(Ok(png)) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], png).into_response(),
            Ok(Err(error)) => lost(error),
            Err(response) => response,
        };
    }
    match joined(tokio::task::spawn_blocking(move || library.image(&id)).await) {
        Ok(Ok(path)) => serve_file_range(&path, request, None).await,
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

pub(super) async fn work_grid(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    static GRID: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let Ok(permit) = GRID.acquire().await else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || {
        let _permit = permit;
        library.batch_grid(&id)
    }).await) {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE,"image/png"),(header::CONTENT_DISPOSITION,"attachment; filename=batch.png"),(header::CACHE_CONTROL,"private, no-store")],bytes).into_response(),
        Ok(Err(e)) => lost(e),
        Err(response) => response,
    }
}

pub(super) async fn work_animation(
    State(state): State<AppState>, AxPath(id): AxPath<String>, request: Request<Body>,
) -> Response {
    let probe = request.method() == axum::http::Method::HEAD;
    let root = state.repo_root.clone();
    let mut response = animation_response(state, id, request).await;
    if probe && response.status().is_success()
        && response.headers().get(header::CONTENT_TYPE).is_some_and(|v| v == "image/apng")
    {
        let list = available_animation_formats(&ffmpeg_path(&root)).await;
        response.headers_mut().insert("x-animation-formats", header::HeaderValue::from_str(&list).unwrap());
    }
    // A recording may appear after a hover initially received a 404.
    response.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response
}

async fn animation_response(state: AppState, id: String, request: Request<Body>) -> Response {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit()) { return StatusCode::NOT_FOUND.into_response(); }
    let library = state.library.clone();
    let key = id.clone();
    let Ok(Ok(image)) = joined(tokio::task::spawn_blocking(move || library.image(&key)).await) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let requested = request.uri().path().rsplit('/').next().unwrap_or_default();
    let mut path = image.with_extension(format!("progress-{id}.apng"));
    let legacy = !tokio::fs::symlink_metadata(&path).await.is_ok_and(|m| m.is_file());
    if legacy {
        path = image.with_extension(format!("progress-{id}.gif"));
        if !tokio::fs::symlink_metadata(&path).await.is_ok_and(|m| m.is_file()) {
            return StatusCode::NOT_FOUND.into_response();
        }
    }
    if requested == "progress" || (legacy && requested == "progress.gif") {
        let mut response = serve_file_range(&path, request, None).await;
        response.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_static(if legacy { "image/gif" } else { "image/apng" }));
        return response;
    }
    // Never silently transcode an old palette GIF as if it were the source.
    if legacy { return StatusCode::NOT_FOUND.into_response(); }
    let Some(ext) = requested.strip_prefix("progress.") else { return StatusCode::BAD_REQUEST.into_response() };
    let program = ffmpeg_path(&state.repo_root);
    let Ok(dir) = tempfile::tempdir() else { return StatusCode::INTERNAL_SERVER_ERROR.into_response() };
    let dest = dir.path().join(format!("steps.{ext}"));
    if let Err(error) = export_steps(&program, &path, &dest, ext).await {
        tracing::warn!(%error, "Animation export failed");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let Ok(bytes) = tokio::fs::read(dest).await else { return StatusCode::INTERNAL_SERVER_ERROR.into_response() };
    let mime = match ext { "mp4" => "video/mp4", "webp" => "image/webp", _ => "image/gif" };
    ([(header::CONTENT_TYPE, mime.to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=steps-{id}.{ext}"))], bytes).into_response()
}

fn ffmpeg_path(root: &std::path::Path) -> std::path::PathBuf {
    let bundled = root.join("tools/ffmpeg").join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    if bundled.is_file() { bundled } else { "ffmpeg".into() }
}

async fn available_animation_formats(program: &std::path::Path) -> String {
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let probe = cmd.kill_on_drop(true).args(["-nostdin", "-hide_banner", "-encoders"]).output();
    let Ok(Ok(output)) = tokio::time::timeout(std::time::Duration::from_secs(3), probe).await else { return String::new() };
    if !output.status.success() { return String::new() }
    let list = String::from_utf8_lossy(&output.stdout);
    [("gif", "gif"), ("mp4", "libx264"), ("webp", "libwebp_anim")].into_iter()
        .filter_map(|(format, encoder)| list.lines().any(|line| line.split_whitespace().nth(1) == Some(encoder)).then_some(format))
        .collect::<Vec<_>>().join(",")
}

#[tokio::test]
async fn no_animation_encoder_does_not_offer_transcoding() {
    let dir = tempfile::tempdir().unwrap();
    assert!(available_animation_formats(&dir.path().join("missing")).await.is_empty());
}

async fn export_steps(program: &std::path::Path, source: &std::path::Path, dest: &std::path::Path, ext: &str) -> Result<(), String> {
    let args: &[&str] = match ext {
        "gif" => &["-filter_complex", "split[a][b];[a]palettegen[p];[b][p]paletteuse", "-loop", "0"],
        "mp4" => &["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2,fps=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
        "webp" => &["-c:v", "libwebp_anim", "-lossless", "1", "-loop", "0"],
        _ => return Err("unknown export format".into()),
    };
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.kill_on_drop(true).args(["-nostdin", "-v", "error", "-f", "apng", "-ignore_loop", "1", "-i"])
        .arg(source).args(args).arg(dest);
    let output = tokio::time::timeout(std::time::Duration::from_secs(90), cmd.output()).await
        .map_err(|_| "export timeout")?.map_err(|e| e.to_string())?;
    if output.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&output.stderr).into_owned()) }
}

pub(super) async fn work_display(State(state): State<AppState>, AxPath(id): AxPath<String>, request:Request<Body>)->Response{
    let library=state.library.clone();
    enum View{File(std::path::PathBuf),Png(Vec<u8>)}
    match joined(tokio::task::spawn_blocking(move||{
        let path=library.image(&id)?;
        if matches!(path.extension().and_then(|v|v.to_str()),Some("jph"|"jxl"|"webp")){
            crate::library::Library::png_for_display(&path,&id).map(View::Png)
        }else{Ok(View::File(path))}
    }).await){
        Ok(Ok(View::File(path)))=>serve_file_range(&path,request,None).await,
        Ok(Ok(View::Png(bytes)))=>([(header::CONTENT_TYPE,"image/png"),(header::CACHE_CONTROL,"private, no-store")],bytes).into_response(),
        Ok(Err(error))=>lost(error), Err(response)=>response,
    }
}

pub(super) async fn work_thumb(
    State(state): State<AppState>,
    AxPath(id): AxPath<String>,
    Query(asked): Query<HashMap<String, String>>,
    request: Request<Body>,
) -> Response {
    let width = match asked.get("width").map(|width| width.parse::<u32>()) {
        None => 384,
        Some(Ok(width)) => width,
        Some(Err(_)) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "width: a number"),
    };
    let library = state.library.clone();
    static READERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    let Ok(permit)=READERS.acquire().await else{return StatusCode::SERVICE_UNAVAILABLE.into_response()};
    drop(request);
    match joined(tokio::task::spawn_blocking(move || {let _hold=permit; library.preview_bytes(&id,width)}).await) {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE,"image/png"),(header::CACHE_CONTROL,"private, no-store")],bytes).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

/// Moves a work to the system trash.
pub(super) async fn work_delete(State(state): State<AppState>, AxPath(id): AxPath<String>) -> Response {
    let library = state.library.clone();
    let gone = id.clone();
    match joined(tokio::task::spawn_blocking(move || library.trash(&gone)).await) {
        Ok(Ok(())) => {
            super::publish(json!({ "changed": "works", "work": id, "deleted": true }));
            Json(json!({ "deleted": id })).into_response()
        }
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod preview_http_tests {
    use super::*;
    use art_engine_api::Pixels;
    use axum::body::{to_bytes, Bytes};
    use std::sync::Arc;
    use tower::ServiceExt;

    async fn get(app: &axum::Router, path: &str, status: StatusCode) -> Response {
        let request = Request::builder()
            .uri(path)
            .header(header::HOST, "127.0.0.1:8798")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), status, "{path}");
        if status != StatusCode::BAD_REQUEST {
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store", "{path}");
        }
        response
    }

    async fn jpeg(app: &axum::Router, path: &str) -> Bytes {
        let response = get(app, path, StatusCode::OK).await;
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/jpeg");
        to_bytes(response.into_body(), usize::MAX).await.unwrap()
    }

    async fn body_json(response: Response) -> Value {
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn animation_playback_uses_original_frames_and_preserves_legacy_gifs() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(crate::library::tests::new_work("steps", 1)).unwrap();
        let id = work.id;
        let image = state.library.image(&id).unwrap();
        let app = crate::build_router(state);
        let url = format!("/works/{id}/progress");
        get(&app, &url, StatusCode::NOT_FOUND).await;
        let legacy = image.with_extension(format!("progress-{id}.gif"));
        let mut gif = Vec::new();
        {
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut gif);
            for red in [16, 192] {
                let pixels = image::RgbaImage::from_pixel(2, 1, image::Rgba([red, 32, 64, 255]));
                encoder.encode_frame(image::Frame::new(pixels)).unwrap();
            }
        }
        std::fs::write(&legacy, &gif).unwrap();
        for route in [url.clone(), format!("{url}.gif")] {
            let res = get(&app, &route, StatusCode::OK).await;
            assert_eq!(res.headers()[header::CONTENT_TYPE], "image/gif");
            assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap().as_ref(), gif);
        }
        get(&app, &format!("{url}.webp"), StatusCode::NOT_FOUND).await;
        assert_eq!(std::fs::read(&legacy).unwrap(), gif);
        let path = image.with_extension(format!("progress-{id}.apng"));
        let mut data = Vec::new();
        art_media::write_progress(&mut data, 2, 1, 4, [[1,2,3,0,4,5,6,127], [2,3,4,5,6,7,8,9]].into_iter()).unwrap();
        std::fs::write(&path, &data).unwrap();
        let res = get(&app, &url, StatusCode::OK).await;
        assert_eq!(res.headers()[header::CONTENT_TYPE], "image/apng");
        assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap().as_ref(), data);
    }

    #[tokio::test]
    #[ignore = "requires ffmpeg with libwebp_anim and libx264"]
    async fn animation_playback_cost() {
        use image::AnimationDecoder;
        use std::time::Instant;
        let source = std::path::PathBuf::from(std::env::var_os("ART_BENCH_APNG").expect("ART_BENCH_APNG"));
        let root = tempfile::tempdir().unwrap();
        let mut expected = Vec::new();
        for ext in ["apng", "webp", "gif"] {
            let path = root.path().join(format!("test.{ext}"));
            let start = Instant::now();
            let data = if ext == "apng" {
                std::fs::read(&source).unwrap()
            } else {
                export_steps(std::path::Path::new("ffmpeg"), &source, &path, ext).await.unwrap();
                std::fs::read(path).unwrap()
            };
            let transcode = start.elapsed();
            let input = std::io::Cursor::new(&data);
            let start = Instant::now();
            let decoded = match ext {
                "apng" => image::codecs::png::PngDecoder::new(input).unwrap().apng().unwrap().into_frames(),
                "webp" => image::codecs::webp::WebPDecoder::new(input).unwrap().into_frames(),
                _ => image::codecs::gif::GifDecoder::new(input).unwrap().into_frames(),
            }.collect_frames().unwrap();
            let decode = start.elapsed();
            let equal = decoded.iter().zip(&expected).filter(|(a, b): &(&image::Frame, &image::Frame)| a.buffer() == b.buffer()).count();
            eprintln!("{ext} {} bytes, transcode+read {transcode:?}, decode {decode:?}, frames {} identical {equal}", data.len(), decoded.len());
            if expected.is_empty() { expected = decoded; } else { assert_eq!(expected.len(), decoded.len()); }
        }
    }

    #[tokio::test]
    #[ignore = "requires ffmpeg with libwebp_anim and libx264"]
    async fn exports_apng_as_gif_webp_and_mp4() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let id = state.library.add(crate::library::tests::new_work("steps", 1)).unwrap().id;
        let path = state.library.image(&id).unwrap().with_extension(format!("progress-{id}.apng"));
        let mut data = Vec::new();
        art_media::write_progress(&mut data, 33, 17, 4, [16, 96, 240].into_iter().map(|v| [v, 32, 64, 255].repeat(33*17))).unwrap();
        std::fs::write(&path, &data).unwrap();
        let app = crate::build_router(state);
        let probe = Request::builder().method("HEAD").uri(format!("/works/{id}/progress"))
            .header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
        let response = app.clone().oneshot(probe).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-animation-formats"], "gif,mp4,webp");
        for (ext, mime) in [("gif", "image/gif"), ("webp", "image/webp"), ("mp4", "video/mp4")] {
            let res = get(&app, &format!("/works/{id}/progress.{ext}"), StatusCode::OK).await;
            assert_eq!(res.headers()[header::CONTENT_TYPE], mime);
            let bytes = to_bytes(res.into_body(), 1 << 20).await.unwrap();
            match ext {
                "gif" => assert!(bytes.starts_with(b"GIF89a") && bytes.ends_with(&[0x3b])),
                "webp" => assert!(&bytes[8..12] == b"WEBP" && bytes.windows(4).filter(|w| *w == b"ANMF").count() == 3),
                _ => assert!(&bytes[4..8] == b"ftyp" && bytes.windows(4).any(|w| w == b"mdat")),
            }
            assert_eq!(std::fs::read(&path).unwrap(), data);
        }
    }

    #[tokio::test]
    async fn raw_preview_serves_all_engine_pixel_layouts() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let slot = Arc::new(create::Slot::default());
        state.previews.bind("job", &slot);
        let app = crate::build_router(state);
        for channels in [1, 3, 4] {
            let image = Pixels::filled(8, 8, channels, 47);
            let number = slot.put(&image).unwrap();
            let raw = get(&app, &format!("/jobs/job/preview?raw={number}"), StatusCode::OK).await;
            assert_eq!(raw.headers()[header::CONTENT_TYPE], format!("application/octet-stream; width=8; height=8; channels={channels}"));
            assert_eq!(to_bytes(raw.into_body(), usize::MAX).await.unwrap().as_ref(), image.data);
            assert!(!jpeg(&app, "/jobs/job/preview").await.is_empty());
        }
    }

    #[tokio::test]
    async fn adapter_previews_keep_padded_rows_alpha_and_channel_order() {
        use art_engine_api::PreviewLayout::{Bgr, Bgra, GrayAlpha};
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let slot = Arc::new(create::Slot::default());
        state.previews.bind("job", &slot);
        let app = crate::build_router(state);
        get(&app, "/jobs/job/preview?raw=1", StatusCode::NOT_FOUND).await;
        for (layout, expected) in [
            (GrayAlpha, vec![1,1,1,2, 5,5,5,6]),
            (Bgr, vec![3,2,1, 7,6,5]),
            (Bgra, vec![3,2,1,4, 7,6,5,0]),
        ] {
            let frame = Pixels::from_preview(1, 2, layout, 5, &[1,2,3,4,255, 5,6,7,0]).unwrap();
            let number = slot.put_owned(frame).unwrap();
            let res = get(&app, &format!("/jobs/job/preview?raw={number}"), StatusCode::OK).await;
            assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(to_bytes(res.into_body(), 64).await.unwrap().as_ref(), expected);
        }
    }

    #[tokio::test]
    async fn retained_frames_are_exact_and_the_latest_path_still_works() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let slot = Arc::new(create::Slot::default());
        state.previews.bind("j1", &slot);
        let app = crate::build_router(state);
        let response = get(&app, "/jobs/j1/preview?frames=true", StatusCode::OK).await;
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
        assert_eq!(body_json(response).await, json!({ "frames": [] }));
        let response = get(&app, "/jobs/j1/preview", StatusCode::NOT_FOUND).await;
        assert_eq!(body_json(response).await, json!({ "error": "no_preview", "detail": "j1" }));

        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 40)), Some(1));
        let raw = get(&app, "/jobs/j1/preview?raw=1", StatusCode::OK).await;
        assert_eq!(raw.headers()[header::CONTENT_TYPE], "application/octet-stream; width=8; height=8; channels=3");
        assert_eq!(to_bytes(raw.into_body(), usize::MAX).await.unwrap().as_ref(), &[40; 8*8*3]);
        let first = jpeg(&app, "/jobs/j1/preview?frame=1").await;
        assert_eq!(slot.put(&Pixels::filled(8, 8, 3, 90)), Some(2));
        let second = jpeg(&app, "/jobs/j1/preview?frame=2").await;
        assert_ne!(first, second);
        assert_eq!(slot.put(&Pixels::filled(16, 8, 3, 140)), Some(3));
        assert_eq!(jpeg(&app, "/jobs/j1/preview?frame=1").await, first);
        assert_eq!(jpeg(&app, "/jobs/j1/preview?frame=2").await, second);
        let latest = jpeg(&app, "/jobs/j1/preview").await;
        assert_ne!(latest, second);
        assert_eq!(jpeg(&app, "/jobs/j1/preview?frame=3").await, latest);
        let response = get(&app, "/jobs/j1/preview?frames=true", StatusCode::OK).await;
        assert_eq!(body_json(response).await, json!({ "frames": [
            { "number": 1, "width": 8, "height": 8 },
            { "number": 2, "width": 8, "height": 8 },
            { "number": 3, "width": 16, "height": 8 },
        ] }));
    }

    #[tokio::test]
    async fn missing_frames_and_invalid_selectors_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let slot = Arc::new(create::Slot::default());
        let other = Arc::new(create::Slot::default());
        state.previews.bind("j1", &slot);
        state.previews.bind("j2", &other);
        let app = crate::build_router(state);
        let pixels = Pixels::filled(8, 8, 3, 90);
        for number in 1..=17 {
            assert_eq!(slot.put(&pixels), Some(number));
        }
        assert_eq!(other.put(&pixels), Some(1));
        for path in [
            "/jobs/j1/preview?frame=1",
            "/jobs/j2/preview?frame=17",
            "/jobs/j1/preview?frame=18",
            "/jobs/unknown/preview?frames=true",
        ] {
            let response = get(&app, path, StatusCode::NOT_FOUND).await;
            assert_eq!(body_json(response).await["error"], "no_preview", "{path}");
        }
        for query in [
            "frame=0", "frame=-1", "frame=1.5", "frame=%2B1", "frame=4294967296", "frame=",
            "frames=false", "frames=1", "frames", "frame=2&frames=true", "frame=2&frame=3",
            "frames=true&frames=true", "unknown=1",
        ] {
            let path = format!("/jobs/j1/preview?{query}");
            let response = get(&app, &path, StatusCode::BAD_REQUEST).await;
            assert_eq!(body_json(response).await["error"], "bad_request", "{path}");
        }
        drop(slot);
        for path in ["/jobs/j1/preview", "/jobs/j1/preview?frame=17", "/jobs/j1/preview?frames=true"] {
            let response = get(&app, path, StatusCode::NOT_FOUND).await;
            assert_eq!(body_json(response).await["error"], "no_preview", "{path}");
        }
    }
}

#[cfg(test)]
mod library_tests {
    use super::*;
    use tower::ServiceExt;

    async fn get_json(app: &axum::Router, uri: &str) -> Value {
        let request = Request::builder()
            .uri(uri)
            .header(header::HOST, "127.0.0.1:8798")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(status, StatusCode::OK, "{uri}: {body:?}");
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn review_marks_are_exclusive_reversible_and_filterable() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let id = state.library.add(library::tests::new_work("review", 7)).unwrap().id;
        let app = crate::build_router(state);
        let set = |patch: Value| app.clone().oneshot(Request::builder().method("PATCH").uri(format!("/works/{id}"))
            .header(header::HOST, "127.0.0.1:8798").header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(patch.to_string())).unwrap());
        let pending = "/works?kept=0&disliked=0&favorite=0";
        assert_eq!(get_json(&app, pending).await["works"][0]["id"], id);
        for key in ["favorite", "disliked", "kept"] {
            assert_eq!(set(json!({(key):true})).await.unwrap().status(), StatusCode::OK);
            let selected = get_json(&app, &format!("/works?{key}=1")).await;
            let row = &selected["works"][0];
            assert_eq!(row["id"], id);
            for flag in ["favorite", "disliked", "kept"] {
                assert_eq!(row[flag], flag == key);
            }
            assert!(get_json(&app, pending).await["works"].as_array().unwrap().is_empty());
        }
        for patch in [json!({"favorite":true,"disliked":true}), json!({"kept":true,"favorite":true})] {
            assert_eq!(set(patch).await.unwrap().status(), StatusCode::BAD_REQUEST);
        }
        assert_eq!(set(json!({"kept":false})).await.unwrap().status(), StatusCode::OK);
        assert_eq!(get_json(&app, pending).await["works"][0]["id"], id);
    }

    #[tokio::test]
    async fn webp_master_is_png_for_canvas_and_webp_for_original_download() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(library::tests::new_work("canvas", 7)).unwrap();
        state.library.convert_master(&work.id, "webp").unwrap();
        let app = crate::build_router(state);
        for (suffix, mime, magic) in [
            ("display", "image/png", b"\x89PNG".as_slice()),
            ("file?original=true", "image/webp", b"RIFF".as_slice()),
        ] {
            let request = Request::builder()
                .uri(format!("/works/{}/{suffix}", work.id))
                .header(header::HOST, "127.0.0.1:8798")
                .body(Body::empty()).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::CONTENT_TYPE], mime);
            let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
            assert!(bytes.starts_with(magic));
        }
    }

    #[tokio::test]
    async fn work_file_can_return_clean_png_without_changing_the_recorded_file() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(library::tests::new_work("private prompt", 7)).unwrap();
        let path = state.library.image(&work.id).unwrap();
        let original = std::fs::read(&path).unwrap();
        let app = crate::build_router(state);
        let get = |uri: String| app.clone().oneshot(
            Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap(),
        );
        let url = format!("/works/{}/file", work.id);
        for (ext,mime) in [("jph","image/jph"),("jxl","image/jxl"),("webp","image/webp")] {
            let response=get(format!("{url}?format={ext}")).await.unwrap();
            assert_eq!(response.status(),StatusCode::OK);
            assert_eq!(response.headers()[header::CONTENT_TYPE],mime);
            let stored=axum::body::to_bytes(response.into_body(),1<<20).await.unwrap();
            let (pixels,params,record)=art_media::read_master(std::io::Cursor::new(&stored),Some(&work.id)).unwrap();
            assert!(params.contains("private prompt"));
            assert_eq!(record["recipe"],work.recipe);
            assert_eq!(pixels.data[0],7);
            let clean=get(format!("{url}?format={ext}&with_params=false")).await.unwrap();
            assert_eq!(clean.status(),StatusCode::OK);
            let clean=axum::body::to_bytes(clean.into_body(),1<<20).await.unwrap();
            assert!(!clean.windows(10).any(|w|w==b"art:recipe"));
        }
        for (ext, mime) in [("png","image/png"), ("jpg","image/jpeg"), ("webp","image/webp")] {
            let response = get(format!("{url}?format={ext}&with_params=false")).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::CONTENT_TYPE], mime);
            let bytes = axum::body::to_bytes(response.into_body(), 1<<20).await.unwrap();
            assert!(image::load_from_memory(&bytes).is_ok());
            assert!(!bytes.windows(12).any(|b| b == b"art:recipe> " || b == b"private prom"));
            assert!(!bytes.windows(4).any(|b| b == b"XMP "));
        }
        let clean = get(format!("{url}?with_params=false")).await.unwrap();
        assert_eq!(clean.status(), StatusCode::OK);
        assert_eq!(clean.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(clean.headers()[header::CACHE_CONTROL], "no-store");
        let clean = axum::body::to_bytes(clean.into_body(), 64 * 1024).await.unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(clean)).read_info().unwrap();
        reader.finish().unwrap();
        assert!(reader.info().utf8_text.is_empty());
        assert!(reader.info().uncompressed_latin1_text.is_empty());
        assert!(reader.info().compressed_latin1_text.is_empty());
        let png = get(format!("{url}?format=png&with_params=true")).await.unwrap();
        let png = axum::body::to_bytes(png.into_body(), 1 << 20).await.unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        reader.finish().unwrap();
        let chunks = &reader.info().utf8_text;
        let parameters = chunks.iter().find(|chunk| chunk.keyword == "parameters").unwrap();
        assert!(parameters.get_text().unwrap().contains("private prompt"));
        let record = chunks.iter().find(|chunk| chunk.keyword == "art-studio").unwrap();
        assert_eq!(serde_json::from_str::<Value>(&record.get_text().unwrap()).unwrap()["recipe"], work.recipe);
        for suffix in ["", "?with_params=true", "?original=true"] {
            let recorded = get(format!("{url}{suffix}")).await.unwrap();
            assert_eq!(recorded.status(), StatusCode::OK);
            assert_eq!(axum::body::to_bytes(recorded.into_body(), 64 * 1024).await.unwrap().as_ref(), original.as_slice());
        }
        assert_eq!(std::fs::read(path).unwrap(), original);
        for query in ["with_params=maybe", "original=true&with_params=false", "original=true&format=jpg", "format=jpg&with_params=true"] {
            assert_eq!(get(format!("{url}?{query}")).await.unwrap().status(), StatusCode::BAD_REQUEST);
        }
        assert_eq!(get("/works/unknown/file?with_params=false".into()).await.unwrap().status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn prompt_exact_intersects_legacy_and_expression_search_across_pages_and_facets() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |prompt, project: &str, seed, favorite| {
            let mut new = library::tests::new_work(prompt, seed);
            new.recipe["steps"] = json!(20);
            new.project = Some(project.into());
            let work = state.library.add(new).unwrap();
            if favorite {
                state.library.mark(&work.id, Some(true), None).unwrap();
            }
            work.id
        };
        let oldest = add("Red fox ", "p1", 4, true);
        let newest = add("Red fox ", "p1", 4, true);
        add("red fox ", "p1", 4, true);
        add("Red fox", "p1", 4, true);
        add("Red fox ", "p1", 4, false);
        add("Red fox ", "p2", 4, true);
        add("Red fox ", "p1", 5, true);
        let app = crate::build_router(state);
        let filters = "project=p1&favorite=1&seed=4&steps=20";
        let exact = "prompt_exact=Red%20fox%20";
        let legacy = get_json(&app, &format!("/works?{filters}&q=red+fo&facets=1")).await;
        assert_eq!(legacy["facets"]["total"], 4);
        let query = format!("/works?{filters}&q=red+fo&{exact}&limit=1&facets=1");
        let first = get_json(&app, &query).await;
        assert_eq!(first["works"][0]["id"], newest);
        assert_eq!(first["works"][0]["prompt"], "Red fox ");
        assert_eq!(first["facets"]["total"], 2);
        assert_eq!(first["facets"]["favorite"], json!([
            {"value": false, "count": 1},
            {"value": true, "count": 2}
        ]));
        let before = first["next"].as_i64().unwrap();
        let last = get_json(&app, &format!("{query}&before={before}")).await;
        assert_eq!(last["works"][0]["id"], oldest);
        assert!(last["next"].is_null());
        assert_eq!(first["facets"], last["facets"]);

        let expression = get_json(&app, &format!("/works?{filters}&syntax=expression&q=%22red+fox%22&{exact}")).await;
        assert_eq!(expression["works"].as_array().unwrap().len(), 2);
        let no_match = get_json(&app, &format!("/works?{filters}&syntax=expression&q=bird&{exact}")).await;
        assert_eq!(no_match["works"], json!([]));
        let groups = get_json(&app, &format!("/works/prompts?{filters}&q=red+fo&{exact}")).await;
        assert_eq!(groups, json!({"prompts":[{"prompt":"Red fox ","count":2}]}));
    }

    #[tokio::test]
    async fn works_expression_exclusion_pages_and_counts_without_broadening() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |prompt, project: &str, seed, negative: Option<&str>| {
            let mut work = library::tests::new_work(prompt, seed);
            work.project = Some(project.into());
            if let Some(negative) = negative {
                work.recipe["negative"] = json!(negative);
            }
            state.library.add(work).unwrap().id
        };
        let red = add("red fox", "p1", 1, None);
        let blue = add("blue sky", "p1", 1, None);
        let blocked = add("red fox", "p1", 1, Some("cat's glare"));
        let blank = add("", "p1", 2, None);
        add("blue sky", "p2", 1, None);
        let app = crate::build_router(state);

        let filter = "project=p1&syntax=expression&q=(red-fox%7C%22blue+sky%22)+-%22cat%27s+glare%22";
        let uri = format!("/works?{filter}&limit=1&facets=1");
        let first = get_json(&app, &uri).await;
        assert_eq!(first["works"][0]["id"], blue);
        assert_eq!(first["facets"]["total"], 2);
        let before = first["next"].as_i64().unwrap();
        let last = get_json(&app, &format!("{uri}&before={before}")).await;
        assert_eq!(last["works"][0]["id"], red);
        assert!(last["next"].is_null());
        assert_eq!(last["facets"], first["facets"]);

        let prompts = get_json(&app, &format!("/works/prompts?{filter}&limit=1")).await;
        assert_eq!(prompts["prompts"], json!([{"prompt":"blue sky","count":1}]));
        let tail = get_json(&app, &format!("/works/prompts?{filter}&limit=1&after_count=1&after_prompt=blue+sky")).await;
        assert_eq!(tail, json!({"prompts":[{"prompt":"red fox","count":1}]}));
        let duplicates = get_json(&app, &format!("/works/duplicates?{filter}")).await;
        let mut ids = [red, blue];
        ids.sort_unstable();
        assert_eq!(duplicates["groups"].as_array().unwrap().len(), 1);
        assert_eq!(duplicates["groups"][0]["work_ids"], json!(ids));
        assert!(duplicates["next_cursor"].is_null());

        let bare = get_json(&app, "/works?project=p1&syntax=expression&q=-(red%7Cblue)&facets=1").await;
        assert_eq!(bare["facets"]["total"], 1);
        assert_eq!(bare["works"][0]["id"], blank);
        for query in ["q=-glare", "syntax=expression&q=%22-glare%22"] {
            let positive = get_json(&app, &format!("/works?project=p1&{query}&facets=1")).await;
            assert_eq!(positive["facets"]["total"], 1);
            assert_eq!(positive["works"][0]["id"], blocked);
        }
    }

    #[tokio::test]
    async fn prompt_exact_preserves_encoded_prompts_up_to_the_http_request_target_limit() {
        // This is the limit of http::Uri and the Hyper HTTP/1 request target.
        const MAX_TARGET: usize = 65_534;
        let prefix = "/works?prompt_exact=";
        let body_len = MAX_TARGET - prefix.len() - "%20".len();
        let pairs = body_len / "a%2B".len();
        let tail = "x".repeat(body_len % "a%2B".len());
        let prompt = format!("{}{tail} ", "a+".repeat(pairs));
        let uri = format!("{prefix}{}{tail}%20", "a%2B".repeat(pairs));
        assert_eq!(uri.len(), MAX_TARGET);

        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let matching = state.library.add(library::tests::new_work(&prompt, 1)).unwrap();
        state.library.add(library::tests::new_work(prompt.trim_end(), 2)).unwrap();
        let app = crate::build_router(state);
        let answer = get_json(&app, &uri).await;
        let works = answer["works"].as_array().unwrap();
        assert_eq!(works.len(), 1);
        assert_eq!(works[0]["id"], matching.id);
        assert_eq!(works[0]["prompt"], prompt);
        assert!(Request::builder().uri(format!("{uri}x")).body(Body::empty()).is_err());
    }

    #[tokio::test]
    async fn opted_in_review_filters_match_whole_labels_and_distinguish_zero_from_missing() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let old = state.library.add(library::tests::new_work("red fox", 1)).unwrap();
        crate::engines::selection::set_selection(&state.models_root, "image_metrics", "on").unwrap();
        let measured = state.library.add(library::tests::new_work("Red Fox, лес", 2)).unwrap();
        let original = state.library.image(&measured.id).unwrap();
        let bytes = std::fs::read(&original).unwrap();
        state.library.save_semantic_review(&measured.id, "vision".into(), 0, vec!["Night sky".into()]).unwrap();
        assert_eq!(std::fs::read(original).unwrap(), bytes);
        let app = crate::build_router(state);
        for (uri, expected) in [
            ("/works?sort=visual_score&facets=1", vec![measured.id.as_str(), old.id.as_str()]),
            ("/works?min_visual_score=0&max_visual_score=0&facets=1", vec![measured.id.as_str()]),
            ("/works?min_visual_score=1&facets=1", vec![]),
            ("/works?min_technical_score=0&max_technical_score=100&facets=1", vec![measured.id.as_str()]),
            ("/works?sort=visual_score&prompt_tag=+RED+FOX+&metric_tag=+Night+Sky+&facets=1", vec![measured.id.as_str()]),
            ("/works?sort=score&prompt_tag=red+fo&facets=1", vec![]),
            ("/works?sort=visual_score&metric_tag=night&facets=1", vec![]),
            ("/works?sort=score&prompt_tag=night+sky&facets=1", vec![]),
        ] {
            let request = Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            let page: Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
            let rows = page["works"].as_array().unwrap();
            assert_eq!(page["facets"]["total"], expected.len());
            assert_eq!(rows.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>(), expected, "{uri}");
            if !rows.is_empty() {
                assert_eq!(rows[0]["visual_score"], 0);
                assert!(rows[0]["score"].is_number());
                if rows.len() == 2 { assert!(rows[1]["visual_score"].is_null()); }
            }
        }
    }

    #[tokio::test]
    async fn works_route_searches_filters_and_rejects_malformed_parameters() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(library::tests::new_work("cat dog", 1)).unwrap();
        let mut other = library::tests::new_work("cat dog", 2);
        other.origin.model = "other".into();
        state.library.add(other).unwrap();
        state.library.add(library::tests::new_work("cat OR", 3)).unwrap();
        let app = crate::build_router(state);
        let get = |uri: &str| {
            let request = Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
            let app = app.clone();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&body).unwrap())
            }
        };
        let (status, page) = get("/works?sort=visual_score&limit=1").await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert!(page["next_cursor"].is_string());
        assert!(page.get("facets").is_none());
        assert_eq!(get("/works?sort=visual_score&facets=1").await.1["facets"]["total"], 3);
        assert_eq!(get("/works?sort=visual_score&sort=score").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get("/works?sort=visual_score&before=2").await.0, StatusCode::BAD_REQUEST);
        for uri in ["/works?min_technical_score=101", "/works?min_visual_score=-1", "/works?min_quality=20&max_quality=19",
                    "/works?min_technical_score=42&max_technical_score=40", "/works?min_visual_score=1&max_visual_score=0"] {
            assert_eq!(get(uri).await.0, StatusCode::BAD_REQUEST, "{uri}");
        }
        let (status, answer) = get("/works?q=cat+dog&model=unused&model=mock,another&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        let works = answer["works"].as_array().unwrap();
        assert_eq!(works.len(), 1);
        assert_eq!(works[0]["id"], work.id);
        assert_eq!(answer["facets"]["total"], 1);
        assert_eq!(answer["facets"]["model"], json!([{ "value": "mock", "count": 1 }, { "value": "other", "count": 1 }]));
        let (status, answer) = get("/works").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert!(answer.get("facets").is_none());

        let (status, answer) = get("/works?q=cat+do&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["works"].as_array().unwrap().len(), 2);
        assert_eq!(answer["facets"]["total"], 2);
        let (status, answer) = get("/works?syntax=expression&q=cat+do&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["works"], json!([]));
        assert_eq!(answer["facets"]["total"], 0);
        let (status, answer) = get("/works?syntax=expression&q=%22cat+dog%22&model=mock&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["works"].as_array().unwrap().len(), 1);
        assert_eq!(answer["works"][0]["id"], work.id);
        assert_eq!(answer["facets"]["total"], 1);
        assert_eq!(answer["facets"]["model"], json!([{ "value": "mock", "count": 1 }, { "value": "other", "count": 1 }]));
        let (status, answer) = get("/works?syntax=expression&q=dog%7COR&limit=1&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["works"].as_array().unwrap().len(), 1);
        assert_eq!(answer["facets"]["total"], 3);
        let before = answer["next"].as_i64().unwrap();
        let (status, answer) = get(&format!("/works?syntax=expression&q=dog%7COR&before={before}&limit=1")).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["works"].as_array().unwrap().len(), 1);
        assert!(answer["works"][0]["n"].as_i64().unwrap() < before);
        let (status, answer) = get("/works?syntax=expression&facets=1").await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["facets"]["total"], 3);

        let (status, answer) = get("/works?q=%F0%9F%A6%8Acat+%7C&syntax=expression&facets=1").await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
        assert_eq!(answer["error"], "works_expression_invalid");
        assert_eq!(answer["reason"], "expected_term");
        assert_eq!(answer["start_utf16"], 6);
        assert_eq!(answer["end_utf16"], 7);
        assert!(answer.get("facets").is_none());
        for (uri, key) in [
            ("/works?since=not-a-date", "since"),
            ("/works?until=-1", "until"),
            ("/works?since=4&until=3", "until"),
            ("/works?min_width=4294967296", "min_width"),
            ("/works?min_height=-1", "min_height"),
            ("/works?favorite=true", "favorite"),
            ("/works?disliked=2", "disliked"),
            ("/works?parent=", "parent"),
            ("/works?model=a,,b", "model"),
            ("/works?operation=", "operation"),
            ("/works?facets=yes", "facets"),
            ("/works?q=cat&q=dog", "q"),
            ("/works?q=cat%00", "q"),
            ("/works?syntax=unknown", "syntax"),
            ("/works?syntax=expression&syntax=expression", "syntax"),
            ("/works?prompt_exact=", "prompt_exact"),
            ("/works?prompt_exact=%C2%A0%E3%80%80", "prompt_exact"),
            ("/works?prompt_exact=cat%00", "prompt_exact"),
            ("/works?prompt_exact=cat&prompt_exact=cat", "prompt_exact"),
            ("/works?seed=", "seed"),
            ("/works?seed=-1", "seed"),
            ("/works?seed=%2B1", "seed"),
            ("/works?seed=1e2", "seed"),
            ("/works?seed=18446744073709551616", "seed"),
            ("/works?seed=1&seed=1", "seed"),
            ("/works?size=land", "size"),
            ("/works?size=9x0", "size"),
            ("/works?size=0%3A9", "size"),
            ("/works?size=9X16", "size"),
            ("/works?size=16385x9", "size"),
            ("/works?size=4294967296%3A1", "size"),
            ("/works?size=9%3A16%3A9", "size"),
            ("/works?size=landscape&size=landscape", "size"),
            ("/works?steps=0", "steps"),
            ("/works?steps=20-0", "steps"),
            ("/works?steps=20-19", "steps"),
            ("/works?steps=1-2-3", "steps"),
            ("/works?steps=4294967296", "steps"),
            ("/works?steps=10&steps=10", "steps"),
            ("/works?sampler=", "sampler"),
            ("/works?sampler=%00", "sampler"),
            ("/works?sampler=euler&sampler=heun", "sampler"),
            ("/works?cfg=NaN", "cfg"),
            ("/works?cfg=Infinity", "cfg"),
            ("/works?cfg=1e400", "cfg"),
            ("/works?cfg=3.5e38", "cfg"),
            ("/works?cfg=-1", "cfg"),
            ("/works?cfg=+7.5", "cfg"),
            ("/works?cfg=7.5&cfg=7.5", "cfg"),
        ] {
            let (status, answer) = get(uri).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}: {answer}");
            assert_eq!(answer["error"], "bad_request");
            assert!(answer["detail"].as_str().unwrap().starts_with(&format!("{key}:")), "{answer}");
        }
    }

    #[tokio::test]
    async fn works_route_filters_recipe_fields_across_pages_and_facets() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |steps, sampler: &str, cfg, model: &str, seed, prompt| {
            let mut work = library::tests::new_work(prompt, seed);
            work.recipe = json!({ "steps": steps, "sampler": sampler, "guidance": cfg });
            work.origin.model = model.into();
            state.library.add(work).unwrap().id
        };
        let first = add(20, "ehr's", 0.3_f32, "mock", 5, "red fox");
        let second = add(32, "ehr's", 0.3_f32, "other", 5, "red fox");
        add(25, "ehr's", f32::from_bits(0.3_f32.to_bits() + 1), "mock", 5, "red fox");
        add(33, "ehr's", 0.3_f32, "mock", 5, "red fox");
        add(20, "ehr's", 7.5_f32, "mock", 5, "red fox");
        add(20, "ehr's", 0.3_f32, "mock", 6, "red fox");
        add(20, "ehr's", 0.3_f32, "mock", 5, "purple crow");
        add(20, "ehr", 0.3_f32, "mock", 5, "red fox");
        state.library.add(library::tests::new_work("red fox", 5)).unwrap();
        let app = crate::build_router(state);
        let get = |uri: &str| {
            let request = Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
            let app = app.clone();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                assert_eq!(status, StatusCode::OK, "{body:?}");
                serde_json::from_slice::<Value>(&body).unwrap()
            }
        };
        assert_eq!(get("/works?facets=1").await["facets"]["total"], 9);
        assert_eq!(get("/works?steps=20&cfg=7.5&facets=1").await["facets"]["total"], 1);
        assert_eq!(get("/works?sampler=ehr%27s%27+OR+1%3D1&facets=1").await["facets"]["total"], 0);

        let filters = "/works?steps=20-32&sampler=ehr%27s&seed=5&size=2%3A1&syntax=expression&q=%22red+fox%22&limit=1&facets=1";
        let newest = get(&format!("{filters}&cfg=0.3")).await;
        assert_eq!(newest["works"][0]["id"], second);
        assert_eq!(newest["facets"]["total"], 2);
        assert_eq!(newest["facets"]["model"], json!([{ "value": "mock", "count": 1 }, { "value": "other", "count": 1 }]));
        let before = newest["next"].as_i64().unwrap();
        let oldest = get(&format!("{filters}&cfg=0.30000001192092896&before={before}")).await;
        assert_eq!(oldest["works"][0]["id"], first);
        assert!(oldest["next"].is_null());
        assert_eq!(oldest["facets"], newest["facets"]);
    }

    #[tokio::test]
    async fn works_route_filters_seed_and_size_across_pages_and_facets() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |prompt, seed, width, height, model: &str| {
            let mut work = library::tests::new_work(prompt, seed);
            work.image = art_engine_api::Pixels::filled(width, height, 3, 0);
            work.origin.model = model.into();
            state.library.add(work).unwrap().id
        };
        let wide = add("red fox", u64::MAX, 16, 9, "mock");
        let larger = add("red fox", 2, 32, 18, "mock");
        let tall = add("blue fox", u64::MAX, 9, 16, "other");
        let square = add("square", 0, 12, 12, "mock");
        let near = add("purple fox", u64::MAX, 31, 18, "mock");
        let old = add("blue dog", 3, 16, 9, "other");
        let app = crate::build_router(state);
        let get = |uri: &str| {
            let request = Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
            let app = app.clone();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                assert_eq!(status, StatusCode::OK, "{body:?}");
                serde_json::from_slice::<Value>(&body).unwrap()
            }
        };
        for (uri, expected) in [
            ("/works?facets=1", vec![&wide, &larger, &tall, &square, &near, &old]),
            ("/works?size=16x9&facets=1", vec![&wide, &old]),
            ("/works?size=16%3A9&facets=1", vec![&wide, &larger, &old]),
            ("/works?size=32%3A18&min_width=20&min_height=10&facets=1", vec![&larger]),
            ("/works?size=landscape&facets=1", vec![&wide, &larger, &near, &old]),
            ("/works?size=portrait&facets=1", vec![&tall]),
            ("/works?size=square&seed=0&facets=1", vec![&square]),
        ] {
            let answer = get(uri).await;
            let actual = answer["works"].as_array().unwrap().iter().map(|work| work["id"].as_str().unwrap())
                .collect::<std::collections::BTreeSet<_>>();
            let expected_ids = expected.iter().map(|id| id.as_str()).collect::<std::collections::BTreeSet<_>>();
            assert_eq!(actual, expected_ids, "{uri}: {answer}");
            assert_eq!(answer["facets"]["total"].as_u64(), Some(expected.len() as u64), "{uri}");
        }
        let answer = get("/works?seed=18446744073709551615&size=16%3A9&syntax=expression&q=%22red+fox%22%7Cdog&facets=1").await;
        assert_eq!(answer["works"].as_array().unwrap().len(), 1);
        assert_eq!(answer["works"][0]["id"], wide);
        assert_eq!(answer["works"][0]["seed"].as_u64(), Some(u64::MAX));
        assert_eq!(answer["facets"]["total"], 1);
        assert_eq!(answer["facets"]["model"], json!([{ "value": "mock", "count": 1 }]));

        let first = get("/works?size=16x9&model=mock&facets=1").await;
        assert_eq!(first["facets"]["total"], 1);
        assert_eq!(first["facets"]["model"], json!([{ "value": "mock", "count": 1 }, { "value": "other", "count": 1 }]));
        let first = get("/works?size=16x9&limit=1&facets=1").await;
        let before = first["next"].as_i64().unwrap();
        let second = get(&format!("/works?size=16x9&limit=1&before={before}&facets=1")).await;
        assert_ne!(first["works"][0]["id"], second["works"][0]["id"]);
        assert_eq!(second["facets"]["total"], 2);
    }

    #[tokio::test]
    async fn works_route_filters_detector_fields_and_sorts_by_quality() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let low = state.library.add(library::tests::new_work("low quality", 1)).unwrap().id;
        let high = state.library.add(library::tests::new_work("high quality", 2)).unwrap().id;
        let report = |safe: f64, explicit: f64, mos: f64| json!({
            "nsfw": {"safe": safe, "light": 0.0, "medium": 0.0, "explicit": explicit},
            "categories": [{"category": "blood", "detected": true}],
            "tags": [{"facet": "style", "tag": "Realistic"}],
            "quality": {"mos": mos},
        });
        state.library.save_detector(&low, report(0.9, 0.0, 22.4)).unwrap();
        state.library.save_detector(&high, report(0.0, 0.9, 77.6)).unwrap();
        let app = crate::build_router(state);
        let get = |uri: &str| {
            let request = Request::builder().uri(uri).header(header::HOST, "127.0.0.1:8798").body(Body::empty()).unwrap();
            let app = app.clone();
            async move {
                let response = app.oneshot(request).await.unwrap();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null))
            }
        };
        for order in ["sort=quality", "random_seed=4", "cursor=abc"] {
            let url = format!("/works?semantic=1&q=lake&{order}");
            assert_eq!(get(&url).await.0, StatusCode::BAD_REQUEST, "{order}");
        }
        let (status, page) = get("/works?max_quality=35&sort=quality&facets=1").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(page["works"].as_array().unwrap().len(), 1);
        assert_eq!(page["works"][0]["id"], low);
        assert_eq!(page["works"][0]["quality_score"], 22);
        let (_, first) = get("/works?min_quality=22&max_quality=78&limit=1&sort=quality&facets=1").await;
        assert_eq!(first["facets"]["total"], 2);
        assert_eq!(first["works"][0]["id"], high);
        let token = first["next_cursor"].as_str().unwrap();
        let (_, second) = get(&format!("/works?min_quality=22&max_quality=78&limit=1&sort=quality&cursor={token}")).await;
        assert_eq!(second["works"][0]["id"], low);
        assert_eq!(get(&format!("/works?min_quality=23&max_quality=78&sort=quality&cursor={token}")).await.0, StatusCode::BAD_REQUEST);
        let (_, all) = get("/works?detector_category=blood&facets=1").await;
        assert_eq!(all["facets"]["detector_levels"], json!([{"value": 0, "count": 1}, {"value": 3, "count": 1}]));
        let (_, mature) = get("/works?min_detector_level=2").await;
        assert_eq!(mature["works"].as_array().unwrap().len(), 1);
        assert_eq!(mature["works"][0]["id"], high);
        assert_eq!(mature["works"][0]["quality_score"], 78);
        let (_, tagged) = get("/works?metric_tag=realistic").await;
        assert_eq!(tagged["works"].as_array().unwrap().len(), 2);
        assert_eq!(get("/works?max_quality=101").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get("/works?min_detector_level=4").await.0, StatusCode::BAD_REQUEST);
    }
}
