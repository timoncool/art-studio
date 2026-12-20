use axum::{
    extract::{rejection::{JsonRejection, QueryRejection}, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{cloud_generation::{self, Approval, Decision}, create_api, fail::Fail, http::refuse, Localize};
use crate::{
    library,
    region::{self, RegionError, RegionOperation, RegionOptions, RegionSettings, RegionSpec, REVIEW_PURPOSE},
    AppState,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    cloud_approval: Option<Approval>,
    // Older clients and saved region recipes always went ahead of regular jobs.
    #[serde(default = "legacy_region_first")]
    first: bool,
    source_work: String,
    #[serde(default, deserialize_with = "source_input_if_present")]
    source_input: Option<String>,
    mask_input: String,
    pid: Option<String>,
    operation: RegionOperation,
    options: RegionOptions,
    #[serde(default)]
    area: RegionSettings,
    point: Option<(u32, u32)>,
    ladder_lora: Option<String>,
}

fn legacy_region_first() -> bool {
    true
}

fn source_input_if_present<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Review {
    source_work: Option<String>,
    before: Option<i64>,
    limit: Option<u32>,
}

pub(super) fn failed(error: &RegionError) -> Response {
    let status = match error.code {
        "work_not_found" | "unknown_model" | "lora_not_installed" | "project_not_found" => StatusCode::NOT_FOUND,
        "region_failed" | "library_io" | "library_index" | "work_file_missing" | "project_io" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    };
    refuse(status, error.code, error.localize())
}

async fn review_payment(state: &AppState, asked: &mut Edit, quote: bool) -> Result<Option<Decision>, Response> {
    let approval = asked.cloud_approval.take();
    if quote == approval.is_some() { return Err(cloud_generation::confirmation_required()); }
    let seed = approval.as_ref().map(|a| a.seed).or(asked.options.seed).unwrap_or_else(|| crate::create::new_model_seed(&asked.options.model));
    if asked.options.seed.is_some_and(|s| s != seed) || seed != crate::create::seed_of(seed, 0) {
        return Err(cloud_generation::confirmation_required());
    }
    asked.options.seed = Some(seed);
    let session = state.engines.cloud_session().ok_or_else(cloud_generation::confirmation_required)?;
    let deps = create_api::deps(state);
    let (source, mask, composite) = (asked.source_work.clone(), asked.mask_input.clone(), asked.source_input.clone());
    let actor = super::context::current_actor();
    let spec = RegionSpec { operation: asked.operation, settings: asked.area.clone(), options: asked.options.clone(), point: asked.point, ladder_lora: asked.ladder_lora.clone() };
    let result = tokio::task::spawn_blocking(move || {
        let selection = region::read_selection(&deps.library, mask)?.with_source_input(composite);
        let pairs = region::pipeline::cloud_inputs(&deps, &source, &selection, &spec, &session)?;
        Ok::<_, RegionError>(cloud_generation::authorize(&session, &actor, Some(&source), pairs, approval))
    }).await;
    super::http::joined(result)?.map_err(|e| failed(&e))
}

pub(super) async fn quote(State(state): State<AppState>, Json(mut asked): Json<Edit>) -> Response {
    match review_payment(&state, &mut asked, true).await {
        Ok(Some(Decision::Quote(value))) => Json(value).into_response(),
        Ok(other) => cloud_generation::decision_error(other),
        Err(error) => error,
    }
}

pub(super) async fn edit(State(state): State<AppState>, asked: Result<Json<Edit>, JsonRejection>) -> Response {
    let Ok(Json(asked)) = asked else {
        return failed(&RegionError::invalid("JSON: source_work, mask_input, operation, options; optional source_input id"));
    };
    match queue(&state, asked, None).await {
        Ok(job_id) => (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id }))).into_response(),
        Err(error) => error.into_response(),
    }
}

pub(super) async fn repeat(state: &AppState, mut recipe: Value, project: Option<String>) -> Response {
    let fields = recipe.as_object_mut().expect("a region recipe is identified by its kind field");
    for key in ["kind", "model", "prompt", "negative", "source", "attempts", "review", "overlay"] {
        fields.remove(key);
    }
    if fields.remove("count").is_some_and(|count| count.as_u64() != Some(1)) {
        return failed(&RegionError::invalid("count: 1"));
    }
    let seed = fields.remove("seed");
    let Ok(mut asked) = serde_json::from_value::<Edit>(recipe) else {
        return failed(&RegionError::invalid("JSON: source_work, mask_input, operation, options; optional source_input id"));
    };
    if let Some(seed) = seed {
        let Some(seed) = seed.as_u64() else {
            return failed(&RegionError::invalid("seed"));
        };
        asked.options.seed = Some(seed);
    }
    let seed = asked.options.seed.map_or_else(|| crate::create::new_model_seed(&asked.options.model), |seed| crate::create::seed_of(seed, 0));
    asked.options.seed = Some(seed);
    if project.is_some() {
        asked.pid = project;
    }
    let mut recipe = json!({
        "kind": "region_edit", "source_work": asked.source_work, "mask_input": asked.mask_input,
        "source": { "work": asked.source_work, "strength": asked.options.strength },
        "operation": asked.operation, "options": asked.options, "area": asked.area, "point": asked.point, "ladder_lora": asked.ladder_lora,
        "model": asked.options.model, "prompt": asked.options.prompt, "negative": asked.options.negative,
    });
    if let Some(input) = &asked.source_input {
        recipe["source_input"] = json!(input);
    }
    let task = uuid::Uuid::new_v4().simple().to_string();
    match queue(state, asked, Some(task.clone())).await {
        Ok(job_id) => Json(json!({ "id": task, "recipe": recipe, "units": [{ "index": 0, "job_id": job_id, "seed": seed }] })).into_response(),
        Err(error) => error.into_response(),
    }
}

async fn queue(state: &AppState, asked: Edit, feed_task: Option<String>) -> Result<String, Fail> {
    let mut asked = asked;
    let permits = if asked.options.model.starts_with("cloud:") || asked.cloud_approval.is_some() {
        match review_payment(state, &mut asked, false).await.map_err(Fail::of)? {
            Some(Decision::Paid(permits)) => permits,
            other => return Err(Fail::of(cloud_generation::decision_error(other))),
        }
    } else { Vec::new() };
    let Edit { first, source_work, source_input, mask_input, pid, operation, options, area, point, ladder_lora, .. } = asked;
    let library = state.library.clone();
    let check = state.clone();
    let requested_project = pid.clone();
    let mut selection = tokio::task::spawn_blocking(super::carry(move || {
        if let Some(pid) = &requested_project {
            check.check_project(pid).map_err(|error| Fail::of(super::projects_api::failed(&error)))?;
        }
        region::read_selection(&library, mask_input)
            .map(|selection| selection.with_source_input(source_input))
            .map_err(|error| Fail::of(failed(&error)))
    })).await.map_err(|_| Fail::of(failed(&RegionError::failed("mask_input"))))??;
    let spec = RegionSpec { operation, settings: area, options, point, ladder_lora };
    let deps = create_api::deps(state);
    selection.permits = permits;
    let job = region::enqueue_region_request(&deps, source_work, pid, selection, spec, feed_task, first).await;
    job.map_err(|error| Fail::of(failed(&error)))
}

pub(super) async fn review(State(state): State<AppState>, asked: Result<Query<Review>, QueryRejection>) -> Response {
    let Ok(Query(asked)) = asked else {
        return failed(&RegionError::invalid("query: source_work, before, limit"));
    };
    if asked.source_work.as_deref().is_some_and(|id| id.trim().is_empty() || id.contains('\0')) {
        return failed(&RegionError::invalid("source_work"));
    }
    let query = library::Query {
        parent: asked.source_work, before: asked.before, limit: asked.limit.unwrap_or(60).clamp(1, 200),
        purpose: Some(REVIEW_PURPOSE.into()), ..Default::default()
    };
    match tokio::task::spawn_blocking(super::carry(move || state.library.list(&query))).await {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err(error)) => failed(&error.into()),
        Err(_) => failed(&RegionError::failed(REVIEW_PURPOSE)),
    }
}

#[cfg(test)]
mod tests;
