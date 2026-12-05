use axum::{
    extract::{rejection::{JsonRejection, QueryRejection}, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{create_api, fail::Fail, http::refuse, projects_api, Localize};
use crate::{
    upscale::{self, CatalogueQuery, Enlargement, Failure, RequestKind, UpscaleError, UpscaleZones},
    AppState,
};

pub(super) const UPSCALE_BODY_LIMIT: usize = 2 * 1024 * 1024;
pub(super) const ZONE_BODY_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Deserialize)]
pub(super) struct Submission(#[serde(deserialize_with = "Enlargement::deserialize_submission")] RequestKind);

pub(super) async fn submit(
    State(state): State<AppState>,
    asked: Result<Json<Submission>, JsonRejection>,
) -> Response {
    match asked {
        Ok(Json(Submission(asked))) => queue(&state, asked).await,
        Err(error) => invalid_json(
            error,
            "upscale_request_invalid",
            "source_work, pid, mode, scale, options, tile, overlap; tile_recipe: version, tile, tiles",
        ),
    }
}

pub(super) async fn zones(State(state): State<AppState>, asked: Result<Json<UpscaleZones>, JsonRejection>) -> Response {
    match asked {
        Ok(Json(asked)) => queue(&state, RequestKind::Zones(asked)).await,
        Err(error) => invalid_json(error, "upscale_zone_invalid", "source_work, tensor, zones"),
    }
}

#[derive(Deserialize)]
struct ReplayFields {
    project: Option<String>,
    #[serde(default)]
    first: bool,
    count: Option<u32>,
    seed: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedReplayFields {
    #[serde(rename = "kind")]
    _kind: String,
    work_id: String,
    project: Option<String>,
    #[serde(default)]
    first: bool,
}

pub(super) async fn task_create(State(state): State<AppState>, Json(mut recipe): Json<Value>) -> Response {
    if recipe.get("kind").and_then(Value::as_str) == Some("image_upscale_replay") {
        return task_replay_work(&state, recipe).await;
    }
    if !matches!(recipe.get("kind").and_then(Value::as_str), Some("image_upscale" | "image_detail_zones")) {
        return create_api::task_create(State(state), Json(recipe)).await;
    }
    let Ok(ReplayFields { project, first, count, seed }) = ReplayFields::deserialize(&recipe) else {
        return failed(UpscaleError::new("upscale_request_invalid", "project, first, count, seed").into());
    };
    if count.is_some_and(|count| count != 1) || project.as_deref() == Some("") {
        return failed(UpscaleError::new("upscale_request_invalid", "count: 1; project: id").into());
    }
    let asked = match upscale::replay(&recipe, project, seed) {
        Ok(asked) => asked,
        Err(error) => return failed(error.into()),
    };
    if let Err(error) = check_project(&state, asked.project()).await {
        return error.into_response();
    }
    let task = uuid::Uuid::new_v4().simple().to_string();
    let job_id = match upscale::enqueue(create_api::deps(&state), asked, Some((task.clone(), first))).await {
        Ok(job_id) => job_id,
        Err(error) => return failed(error),
    };
    if let Some(fields) = recipe.as_object_mut() {
        for key in ["project", "first", "count", "seed"] {
            fields.remove(key);
        }
    }
    let operation = if recipe["kind"] == "image_upscale" { "upscale" } else { "refine" };
    recipe["operation"] = json!(operation);
    recipe["source"] = json!({ "work": recipe["source_work"] });
    Json(json!({ "id": task, "recipe": recipe, "units": [{ "index": 0, "job_id": job_id, "seed": seed.unwrap_or(0) }] })).into_response()
}

async fn task_replay_work(state: &AppState, body: Value) -> Response {
    let Ok(SavedReplayFields {
        work_id,
        project,
        first,
        ..
    }) = serde_json::from_value(body)
    else {
        return failed(
            UpscaleError::new("upscale_request_invalid", "work_id, project, first").into(),
        );
    };
    if work_id.trim().is_empty() || project.as_deref() == Some("") {
        return failed(
            UpscaleError::new("upscale_request_invalid", "work_id: id; project: id").into(),
        );
    }
    if let Err(error) = check_project(state, project.as_deref()).await {
        return error.into_response();
    }
    let library = state.library.clone();
    let lookup = tokio::task::spawn_blocking(move || {
        library.get(&work_id).map(|saved| (work_id, saved.work))
    });
    let saved = match lookup.await {
        Ok(Ok((id, saved))) if saved.id == id => saved,
        Ok(Ok(_)) => {
            return failed(
                UpscaleError::new("upscale_request_invalid", "work_id: saved result id").into(),
            );
        }
        Ok(Err(error)) => return failed(error.into()),
        Err(_) => return failed(UpscaleError::new("upscale_request_failed", "work_id").into()),
    };
    let asked = match RequestKind::replay_saved(&saved, project) {
        Ok(asked) => asked,
        Err(error) => return failed(error.into()),
    };
    let task = uuid::Uuid::new_v4().simple().to_string();
    match asked
        .enqueue_fresh_task(create_api::deps(state), task, first)
        .await
    {
        Ok(task) => Json(task).into_response(),
        Err(error) => failed(error),
    }
}

pub(super) async fn catalogue(asked: Result<Query<CatalogueQuery>, QueryRejection>) -> Response {
    let Ok(Query(asked)) = asked else {
        let error = UpscaleError::new("upscale_request_invalid", "q, compatible_only, limit");
        return refuse(StatusCode::BAD_REQUEST, error.code, error.localize());
    };
    match upscale::catalogue(asked) {
        Ok(list) => Json(list).into_response(),
        Err(error) => {
            let status = if error.code == "upscale_catalogue_invalid" { StatusCode::INTERNAL_SERVER_ERROR } else { StatusCode::BAD_REQUEST };
            refuse(status, error.code, error.localize())
        }
    }
}

fn invalid_json(error: JsonRejection, code: &'static str, fields: &str) -> Response {
    let (status, detail) = if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        let bytes = if code == "upscale_zone_invalid" { ZONE_BODY_LIMIT } else { UPSCALE_BODY_LIMIT };
        (StatusCode::PAYLOAD_TOO_LARGE, format!("JSON <= {bytes} B"))
    } else {
        (StatusCode::BAD_REQUEST, format!("JSON: {fields}"))
    };
    let error = UpscaleError::new(code, detail);
    refuse(status, error.code, error.localize())
}

fn failed(error: Failure) -> Response {
    let status = match error.code {
        "work_not_found" | "project_not_found" => StatusCode::NOT_FOUND,
        "upscale_request_failed" | "library_io" | "library_index" | "library_image" | "work_file_missing" | "project_io" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    };
    refuse(status, error.code, error.detail)
}

async fn check_project(state: &AppState, project: Option<&str>) -> Result<(), Fail> {
    if let Some(pid) = project.map(str::to_owned) {
        let check = state.clone();
        match tokio::task::spawn_blocking(move || check.check_project(&pid)).await {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => return Err(Fail::of(projects_api::failed(&error))),
            Err(_) => return Err(Fail::of(failed(UpscaleError::new("upscale_request_failed", "pid").into()))),
        }
    }
    Ok(())
}

async fn queue(state: &AppState, asked: RequestKind) -> Response {
    let project = asked.project().map(str::to_owned);
    if let Err(error) = check_project(state, project.as_deref()).await {
        return error.into_response();
    }
    let announce = matches!(&asked, RequestKind::Zones(_));
    match upscale::enqueue(create_api::deps(state), asked, None).await {
        Ok(job_id) => {
            // The generic job middleware only recognizes the last segment, which is "zones" for this route.
            if announce {
                super::events::publish(json!({
                    "changed": "jobs", "job_id": job_id, "kind": "upscale", "pid": null,
                    "project_id": project, "by": super::context::current_actor(),
                }));
            }
            (StatusCode::ACCEPTED, Json(json!({ "job_id": job_id, "project_id": project }))).into_response()
        }
        Err(error) => failed(error),
    }
}

#[cfg(test)]
mod tests;
