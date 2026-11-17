//! HTTP adapters of the projects: the list, the folder of one project saved with revisions, its boards, and the
//! history of prompts.

use std::collections::HashMap;

use axum::extract::{Path as AxPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::fail::Fail;
use super::http::{joined, refuse};
use super::{carry, Localize};
use crate::library::LibraryError;
use crate::projects::{local_day_start, BoardEdit, ListQuery, ProjectError, Sort, HISTORY_KEPT};
use crate::AppState;

fn status_of(error: &ProjectError) -> StatusCode {
    match error {
        ProjectError::NotFound(_) | ProjectError::BoardNotFound(_) | ProjectError::RestoreGone(_) => StatusCode::NOT_FOUND,
        ProjectError::Broken { .. } => StatusCode::UNPROCESSABLE_ENTITY,
        ProjectError::NameEmpty
        | ProjectError::NameLong
        | ProjectError::BadSettings
        | ProjectError::BoardOrder
        | ProjectError::BadPath(_)
        | ProjectError::ArchiveUnreadable { .. } => StatusCode::BAD_REQUEST,
        ProjectError::ArchiveInvalid(_) => StatusCode::UNPROCESSABLE_ENTITY,
        ProjectError::Works(LibraryError::NotFound(_)) => StatusCode::NOT_FOUND,
        ProjectError::Works(_) => StatusCode::INTERNAL_SERVER_ERROR,
        ProjectError::Busy(_) | ProjectError::Exists | ProjectError::Changed(_) | ProjectError::ExportExists(_) => StatusCode::CONFLICT,
        ProjectError::RestoreFailed(_) | ProjectError::Io(_) | ProjectError::History(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// A refusal as the window reads it: the code and the words in its language.
pub(crate) fn failed(error: &ProjectError) -> Response {
    refuse(status_of(error), error.code(), error.localize())
}

fn work_failed(error: LibraryError) -> Response {
    let status = if matches!(error, LibraryError::NotFound(_)) { StatusCode::NOT_FOUND } else { StatusCode::INTERNAL_SERVER_ERROR };
    refuse(status, error.code(), error.localize())
}

fn body_of<T: DeserializeOwned>(body: Value) -> Result<T, Fail> {
    serde_json::from_value(body).map_err(|error| Fail::of(refuse(StatusCode::BAD_REQUEST, "bad_request", error.to_string())))
}

/// Runs a blocking store call in the scope of the request, so a save knows who made it and on what revision.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, ProjectError> + Send + 'static) -> Result<T, Fail> {
    match joined(tokio::task::spawn_blocking(carry(work)).await) {
        Ok(Ok(done)) => Ok(done),
        Ok(Err(error)) => Err(Fail::of(failed(&error))),
        Err(response) => Err(Fail::of(response)),
    }
}

/// How many pictures of each project are queued or being made.
async fn running_by_project(state: &AppState) -> HashMap<String, u32> {
    let mut running = HashMap::new();
    for job in state.jobs.list(None).await {
        let live = matches!(job["status"].as_str(), Some("queued" | "running"));
        if let (true, Some(pid)) = (live, job["info"]["project"].as_str()) {
            *running.entry(pid.to_string()).or_default() += 1;
        }
    }
    running
}

async fn works_exist(state: &AppState, ids: Vec<String>) -> Result<(), Fail> {
    let library = state.library.clone();
    let checked = tokio::task::spawn_blocking(move || ids.iter().try_for_each(|id| library.get(id).map(|_| ())));
    match joined(checked.await) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(Fail::of(work_failed(error))),
        Err(response) => Err(Fail::of(response)),
    }
}

/// GET /projects?q=&sort=opened|changed|created|name&limit=: pinned first, then today, this week, earlier.
pub(super) async fn list(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let sort = match asked.get("sort").map(String::as_str).filter(|sort| !sort.is_empty()) {
        None => Sort::default(),
        Some(text) => match Sort::parse(text) {
            Some(sort) => sort,
            None => return refuse(StatusCode::BAD_REQUEST, "bad_request", "sort: opened, changed, created or name"),
        },
    };
    let limit = match asked.get("limit").map(|limit| limit.parse::<usize>()).transpose() {
        Ok(Some(0)) | Err(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "limit: a number of 1 or more"),
        Ok(limit) => limit,
    };
    let query = ListQuery { text: asked.get("q").cloned(), sort, limit };
    let running = running_by_project(&state).await;
    let projects = state.projects.clone();
    match blocking(move || projects.list(&query, local_day_start(), &running)).await {
        Ok(listing) => Json(listing).into_response(),
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(default)]
    name: Option<String>,
}

/// POST /projects {name?}: an empty name takes the next numbered default name.
pub(super) async fn create(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: Create = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let projects = state.projects.clone();
    match blocking(move || projects.create(asked.name.as_deref())).await {
        Ok(project) => Json(project).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// GET /projects/{pid}: the whole project, with its revision (header `x-project-rev`).
pub(super) async fn get(State(state): State<AppState>, AxPath(pid): AxPath<String>) -> Response {
    let projects = state.projects.clone();
    match blocking(move || projects.get(&pid)).await {
        Ok(project) => ([(super::tools::REV_HEADER, project.project.revision.to_string())], Json(project)).into_response(),
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replace {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    settings: Option<Map<String, Value>>,
}

/// PUT /projects/{pid} {name?, settings?}: the autosave. The settings are replaced as a whole. With the revision the
/// window read in `x-project-rev`, a save is refused (409) when someone else saved after it; the answer names the
/// revision and who saved.
pub(super) async fn put(State(state): State<AppState>, AxPath(pid): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: Replace = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let projects = state.projects.clone();
    match blocking(move || projects.replace(&pid, asked.name.as_deref(), asked.settings)).await {
        Ok(project) => Json(project).into_response(),
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    pinned: Option<bool>,
}

/// PATCH /projects/{pid} {name?, pinned?}: rename, pin, unpin.
pub(super) async fn patch(State(state): State<AppState>, AxPath(pid): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: Patch = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let projects = state.projects.clone();
    match blocking(move || projects.patch(&pid, asked.name.as_deref(), asked.pinned)).await {
        Ok(project) => Json(project).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// POST /projects/{pid}/open: stamps the time it was opened; the revision stays.
pub(super) async fn open(State(state): State<AppState>, AxPath(pid): AxPath<String>) -> Response {
    let projects = state.projects.clone();
    let shown = pid.clone();
    match blocking(move || projects.open_project(&pid)).await {
        Ok(project) => {
            super::publish(json!({ "changed": "projects", "pid": shown, "by": super::context::current_actor() }));
            Json(project).into_response()
        }
        Err(fail) => fail.into_response(),
    }
}

/// DELETE /projects/{pid}: the folder goes to the recycle bin; the pictures stay in the library. A project whose
/// pictures are being made is refused.
pub(super) async fn delete(State(state): State<AppState>, AxPath(pid): AxPath<String>) -> Response {
    let running = running_by_project(&state).await.get(&pid).copied().unwrap_or(0);
    let projects = state.projects.clone();
    let gone = pid.clone();
    match blocking(move || projects.delete(&pid, running)).await {
        Ok(()) => Json(json!({ "deleted": gone })).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// POST /projects/{pid}/restore: the project deleted last under this id, taken back from the recycle bin.
pub(super) async fn restore(State(state): State<AppState>, AxPath(pid): AxPath<String>) -> Response {
    let projects = state.projects.clone();
    let shown = pid.clone();
    match blocking(move || projects.restore(&pid)).await {
        Ok(project) => {
            super::publish(json!({ "changed": "projects", "pid": shown, "by": super::context::current_actor() }));
            Json(project).into_response()
        }
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Copy {
    #[serde(default)]
    name: Option<String>,
}

/// POST /projects/{pid}/duplicate {name?}: a new project with the settings, history and boards of this one and a
/// copy of every picture of it; nothing of the original changes. Answers `{project, works, missing}`.
pub(super) async fn duplicate(State(state): State<AppState>, AxPath(pid): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: Copy = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let (projects, library) = (state.projects.clone(), state.library.clone());
    match blocking(move || projects.duplicate(&library, &pid, asked.name.as_deref())).await {
        Ok(brought) => {
            super::publish(json!({ "changed": "projects", "pid": brought.project.id, "by": super::context::current_actor() }));
            super::publish(json!({ "changed": "works", "project": brought.project.id }));
            Json(brought).into_response()
        }
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OnDisk {
    path: String,
}

/// POST /projects/{pid}/export {path}: the project and its pictures as one file. `path` is a full path of the file,
/// or of a folder to write `<pid>.art-project.zip` into; a file that exists is not overwritten.
pub(super) async fn export(State(state): State<AppState>, AxPath(pid): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: OnDisk = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let (projects, library) = (state.projects.clone(), state.library.clone());
    match blocking(move || projects.export(&library, &pid, std::path::Path::new(&asked.path))).await {
        Ok(exported) => Json(exported).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// POST /projects/import {path}: a new project from a file `export` wrote, with its pictures as new works. A file
/// that is not one is refused and nothing is made. Answers `{project, works, missing}`.
pub(super) async fn import(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let asked: OnDisk = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    let (projects, library) = (state.projects.clone(), state.library.clone());
    match blocking(move || projects.import(&library, std::path::Path::new(&asked.path))).await {
        Ok(brought) => {
            super::publish(json!({ "changed": "projects", "pid": brought.project.id, "by": super::context::current_actor() }));
            super::publish(json!({ "changed": "works", "project": brought.project.id }));
            Json(brought).into_response()
        }
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BoardCreate {
    name: String,
    #[serde(default)]
    works: Vec<String>,
}

/// POST /projects/{pid}/boards {name, works?}: answers the board and the project.
pub(super) async fn board_create(State(state): State<AppState>, AxPath(pid): AxPath<String>, Json(body): Json<Value>) -> Response {
    let asked: BoardCreate = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    if let Err(fail) = works_exist(&state, asked.works.clone()).await {
        return fail.into_response();
    }
    let projects = state.projects.clone();
    match blocking(move || projects.board_create(&pid, &asked.name, asked.works)).await {
        Ok((project, board)) => Json(json!({ "board": board, "project": project })).into_response(),
        Err(fail) => fail.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BoardPatch {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    add: Vec<String>,
    #[serde(default)]
    remove: Vec<String>,
    #[serde(default)]
    order: Option<Vec<String>>,
}

/// PATCH /projects/{pid}/boards/{bid} {name?, add?, remove?, order?}: rename, add works at the end, remove works,
/// put the works in a new order (every work once).
pub(super) async fn board_update(State(state): State<AppState>, AxPath((pid, board)): AxPath<(String, String)>, Json(body): Json<Value>) -> Response {
    let asked: BoardPatch = match body_of(body) {
        Ok(asked) => asked,
        Err(fail) => return fail.into_response(),
    };
    if let Err(fail) = works_exist(&state, asked.add.clone()).await {
        return fail.into_response();
    }
    let change = BoardEdit { name: asked.name, add: asked.add, remove: asked.remove, order: asked.order };
    let projects = state.projects.clone();
    match blocking(move || projects.board_update(&pid, &board, change)).await {
        Ok(project) => Json(project).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// DELETE /projects/{pid}/boards/{bid}: the board only, never its pictures.
pub(super) async fn board_delete(State(state): State<AppState>, AxPath((pid, board)): AxPath<(String, String)>) -> Response {
    let projects = state.projects.clone();
    match blocking(move || projects.board_delete(&pid, &board)).await {
        Ok(project) => Json(project).into_response(),
        Err(fail) => fail.into_response(),
    }
}

/// GET /prompts/history?project=&q=&limit=: the latest prompts, newest first; of one project, or of all work.
pub(super) async fn prompt_history(State(state): State<AppState>, Query(asked): Query<HashMap<String, String>>) -> Response {
    let limit = match asked.get("limit").map(|limit| limit.parse::<usize>()).transpose() {
        Ok(Some(0)) | Err(_) => return refuse(StatusCode::BAD_REQUEST, "bad_request", "limit: a number of 1 or more"),
        Ok(limit) => limit.unwrap_or(HISTORY_KEPT).min(HISTORY_KEPT),
    };
    let (project, text) = (asked.get("project").filter(|project| !project.is_empty()).cloned(), asked.get("q").cloned());
    let projects = state.projects.clone();
    match blocking(move || projects.prompt_history(project.as_deref(), text.as_deref(), limit)).await {
        Ok(history) => Json(json!({ "history": history, "kept": HISTORY_KEPT })).into_response(),
        Err(fail) => fail.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{HeaderMap, Method, Request};
    use axum::routing::{get, patch, post};
    use axum::Router;
    use tower::ServiceExt;

    use super::super::{create_api, tools};
    use super::*;

    const WINDOW: &str = "x-art-window";
    const AGENT: &str = "x-art-agent";
    const REV: &str = "x-project-rev";

    fn state_in(root: &std::path::Path) -> AppState {
        let mut state = AppState::new(root);
        let bin = crate::projects::FolderBin(root.join("bin"));
        state.set_projects(crate::projects::Projects::with_bin(&root.join("data"), Box::new(bin)));
        state
    }

    fn studio(state: &AppState) -> Router {
        Router::new()
            .route("/projects", get(list).post(create))
            .route("/projects/{pid}", get(super::get).put(put).patch(super::patch).delete(delete))
            .route("/projects/{pid}/open", post(open))
            .route("/projects/{pid}/restore", post(restore))
            .route("/projects/{pid}/duplicate", post(duplicate))
            .route("/projects/{pid}/export", post(export))
            .route("/projects/import", post(import))
            .route("/tasks/plan", post(create_api::task_plan))
            .route("/projects/{pid}/boards", post(board_create))
            .route("/projects/{pid}/boards/{bid}", patch(board_update).delete(board_delete))
            .route("/prompts/history", get(prompt_history))
            .route("/tasks", post(create_api::task_create))
            .route("/tasks/{task}/cancel", post(create_api::task_cancel))
            .route("/runs", get(create_api::runs_get))
            .route("/works", get(create_api::works_list))
            .layer(axum::middleware::from_fn(tools::track))
            .with_state(state.clone())
    }

    async fn call(router: &Router, method: Method, path: &str, headers: &[(&str, &str)], body: Option<Value>) -> (StatusCode, HeaderMap, Value) {
        let mut request = Request::builder().method(method).uri(path).header("content-type", "application/json");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let response = router.clone().oneshot(request.body(body).unwrap()).await.unwrap();
        let (head, body) = response.into_parts();
        let bytes = axum::body::to_bytes(body, 1 << 24).await.unwrap();
        (head.status, head.headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn finished(state: &AppState, task: &Value) {
        for unit in task["units"].as_array().unwrap() {
            let ended = state.jobs.wait(unit["job_id"].as_str().unwrap(), 30).await.unwrap();
            assert_eq!(ended["status"], "done", "{ended}");
        }
    }

    #[tokio::test]
    async fn an_autosave_on_a_stale_revision_is_refused_with_the_revision_and_who_saved() {
        let root = tempfile::tempdir().unwrap();
        let router = studio(&state_in(root.path()));
        let tab = |rev: &'static str| [(WINDOW, "tab-a"), (REV, rev)];

        let (status, _, made) = call(&router, Method::POST, "/projects", &[(WINDOW, "tab-a")], Some(json!({ "name": "Harbour" }))).await;
        assert_eq!((status, made["revision"].clone(), made["author"].clone()), (StatusCode::OK, json!(1), json!("window:tab-a")));
        let path = format!("/projects/{}", made["id"].as_str().unwrap());

        let (_, headers, read) = call(&router, Method::GET, &path, &[], None).await;
        assert_eq!((headers[REV].to_str().unwrap(), read["name"].clone()), ("1", json!("Harbour")));

        let settings = json!({ "settings": { "steps": 30 } });
        let (status, headers, saved) = call(&router, Method::PUT, &path, &tab("1"), Some(settings.clone())).await;
        assert_eq!((status, headers[REV].to_str().unwrap(), saved["settings"]["steps"].clone()), (StatusCode::OK, "2", json!(30)));
        let (status, _, pinned) = call(&router, Method::PATCH, &path, &[(AGENT, "1")], Some(json!({ "pinned": true }))).await;
        assert_eq!((status, pinned["revision"].clone(), pinned["author"].clone()), (StatusCode::OK, json!(3), json!("agent")));

        let (status, _, refused) = call(&router, Method::PUT, &path, &tab("2"), Some(json!({ "settings": { "steps": 99 } }))).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!((refused["error"].clone(), refused["revision"].clone(), refused["changed_by"].clone()), (json!("project_changed"), json!(3), json!("agent")));
        assert!(refused["detail"].as_str().unwrap().contains('3'));
        let (_, _, kept) = call(&router, Method::GET, &path, &[], None).await;
        assert_eq!(kept["settings"]["steps"], 30, "the refused save wrote nothing");

        let (status, headers, _) = call(&router, Method::PUT, &path, &tab("3"), Some(settings.clone())).await;
        assert_eq!((status, headers[REV].to_str().unwrap()), (StatusCode::OK, "4"));
        let (status, ..) = call(&router, Method::PUT, &path, &[(WINDOW, "tab-b"), (REV, "4")], Some(settings)).await;
        assert_eq!(status, StatusCode::OK, "a second window that read the latest revision saves");
        let (status, ..) = call(&router, Method::PUT, &path, &[], Some(json!({ "revision": 9 }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "a request never sets the revision");
    }

    #[tokio::test]
    async fn a_project_that_does_not_open_never_stops_the_start_or_the_others() {
        let root = tempfile::tempdir().unwrap();
        let broken = root.path().join("data").join("projects").join("damaged1");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(broken.join("project.json"), "{ not json").unwrap();
        let state = state_in(root.path());
        let router = studio(&state);
        let (_, _, good) = call(&router, Method::POST, "/projects", &[], Some(json!({ "name": "Fine" }))).await;

        let (status, _, listed) = call(&router, Method::GET, "/projects", &[], None).await;
        assert_eq!(status, StatusCode::OK);
        let by_id = |id: &str| listed["projects"].as_array().unwrap().iter().find(|project| project["id"] == id).cloned().unwrap();
        assert_eq!(by_id("damaged1")["broken"]["code"], "project_bad_json");
        assert!(by_id("damaged1")["broken"]["detail"].as_str().unwrap().contains("project.json"));
        assert!(by_id(good["id"].as_str().unwrap())["broken"].is_null());
        assert_eq!(listed["continue"], good["id"]);

        let (status, _, refused) = call(&router, Method::GET, "/projects/damaged1", &[], None).await;
        assert_eq!((status, refused["error"].clone()), (StatusCode::UNPROCESSABLE_ENTITY, json!("project_bad_json")));
        let (status, _, refused) = call(&router, Method::POST, "/tasks", &[], Some(json!({ "model": "mock", "prompt": "x", "project": "damaged1" }))).await;
        assert_eq!((status, refused["error"].clone()), (StatusCode::UNPROCESSABLE_ENTITY, json!("project_bad_json")));
        let (status, ..) = call(&router, Method::DELETE, "/projects/damaged1", &[], None).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!broken.exists());
    }

    #[tokio::test]
    async fn a_task_with_a_project_stamps_its_works_and_its_histories_and_a_busy_project_stays() {
        let root = tempfile::tempdir().unwrap();
        let state = state_in(root.path());
        let router = studio(&state);
        let (_, _, made) = call(&router, Method::POST, "/projects", &[], Some(json!({ "name": "Kites" }))).await;
        let pid = made["id"].as_str().unwrap().to_string();
        let recipe = |prompt: &str, extra: Value| {
            let mut body = json!({ "model": "mock", "prompt": prompt, "width": 64, "height": 64, "steps": 2, "project": pid });
            body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            body
        };

        let (status, _, task) = call(&router, Method::POST, "/tasks", &[], Some(recipe("a red kite", json!({ "count": 2 })))).await;
        assert_eq!(status, StatusCode::OK, "{task}");
        assert!(task["history_error"].is_null());
        finished(&state, &task).await;
        let (_, _, works) = call(&router, Method::GET, &format!("/works?project={pid}"), &[], None).await;
        assert_eq!(works["works"].as_array().unwrap().len(), 2);
        assert!(works["works"].as_array().unwrap().iter().all(|work| work["project"] == json!(pid)));

        let (_, _, outside) = call(&router, Method::POST, "/tasks", &[], Some(json!({ "model": "mock", "prompt": "no project", "width": 64, "height": 64, "steps": 2 }))).await;
        finished(&state, &outside).await;
        let (_, _, own) = call(&router, Method::GET, &format!("/prompts/history?project={pid}"), &[], None).await;
        assert_eq!(own["history"].as_array().unwrap().iter().map(|item| item["prompt"].clone()).collect::<Vec<_>>(), [json!("a red kite")]);
        let (_, _, all) = call(&router, Method::GET, "/prompts/history?q=KITE", &[], None).await;
        assert_eq!(all["history"].as_array().unwrap().len(), 1);
        let (_, _, all) = call(&router, Method::GET, "/prompts/history", &[], None).await;
        assert_eq!(all["history"][0]["prompt"], "no project");
        assert_eq!(all["history"][1]["prompt"], "a red kite");

        let (status, _, refused) = call(&router, Method::POST, "/tasks", &[], Some(json!({ "model": "mock", "prompt": "x", "project": "nothere1" }))).await;
        assert_eq!((status, refused["error"].clone()), (StatusCode::NOT_FOUND, json!("project_not_found")));
        let (status, ..) = call(&router, Method::POST, "/tasks", &[], Some(json!({ "model": "mock", "prompt": "x", "project": 5 }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (_, _, long) = call(&router, Method::POST, "/tasks", &[], Some(recipe("a long one", json!({ "steps": 4000 })))).await;
        let (_, _, listed) = call(&router, Method::GET, "/projects", &[], None).await;
        assert_eq!(listed["projects"][0]["running"], 1);
        let (status, _, busy) = call(&router, Method::DELETE, &format!("/projects/{pid}"), &[], None).await;
        assert_eq!((status, busy["error"].clone()), (StatusCode::CONFLICT, json!("project_busy")));
        let job = long["units"][0]["job_id"].as_str().unwrap();
        state.jobs.cancel(job).await.unwrap();
        state.jobs.wait(job, 30).await.unwrap();
    }

    #[tokio::test]
    async fn a_task_stopped_after_the_current_picture_keeps_that_picture_and_the_run_journal_names_it() {
        let root = tempfile::tempdir().unwrap();
        let state = state_in(root.path());
        let router = studio(&state);
        let recipe = json!({ "model": "mock", "prompt": "a red kite", "width": 64, "height": 64, "steps": 300, "count": 3 });
        let (status, _, task) = call(&router, Method::POST, "/tasks", &[], Some(recipe.clone())).await;
        assert_eq!(status, StatusCode::OK, "{task}");
        let jobs: Vec<String> = task["units"].as_array().unwrap().iter().map(|unit| unit["job_id"].as_str().unwrap().to_string()).collect();
        for _ in 0..500 {
            if state.jobs.snapshot(&jobs[0]).await.unwrap()["status"] == "running" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let path = format!("/tasks/{}/cancel", task["id"].as_str().unwrap());
        let (status, _, stopped) = call(&router, Method::POST, &path, &[], Some(json!({ "when": "after_current" }))).await;
        assert_eq!(status, StatusCode::OK, "{stopped}");
        assert_eq!((stopped["running"].as_array().unwrap().len(), stopped["cancelled"].as_array().unwrap().len()), (1, 2));
        for job in &jobs {
            state.jobs.wait(job, 30).await.unwrap();
        }
        let status_of = |job: String| {
            let jobs = state.jobs.clone();
            async move { jobs.snapshot(&job).await.unwrap()["status"].clone() }
        };
        assert_eq!(status_of(jobs[0].clone()).await, "done", "the picture in hand was finished");
        assert_eq!((status_of(jobs[1].clone()).await, status_of(jobs[2].clone()).await), (json!("cancelled"), json!("cancelled")));
        let (_, _, works) = call(&router, Method::GET, "/works", &[], None).await;
        assert_eq!(works["works"].as_array().unwrap().len(), 1);

        let (_, _, journal) = call(&router, Method::GET, "/runs", &[], None).await;
        assert_eq!(journal["runs"].as_array().unwrap().len(), 1, "{journal}");
        assert_eq!((journal["runs"][0]["steps"].clone(), journal["runs"][0]["work"].clone()), (json!(300), works["works"][0]["id"].clone()));
        assert_eq!(journal["summary"][0]["runs"], 1);
        let (status, _, bad) = call(&router, Method::GET, "/runs?last=many", &[], None).await;
        assert_eq!((status, bad["error"].clone()), (StatusCode::BAD_REQUEST, json!("bad_request")));
        let (status, _, gone) = call(&router, Method::POST, &path, &[], Some(json!({}))).await;
        assert_eq!((status, gone["error"].clone()), (StatusCode::CONFLICT, json!("task_finished")));
        let (status, _, none) = call(&router, Method::POST, "/tasks/nothere/cancel", &[], Some(json!({ "when": "now" }))).await;
        assert_eq!((status, none["error"].clone()), (StatusCode::NOT_FOUND, json!("task_not_found")));
        let (status, ..) = call(&router, Method::POST, &path, &[], Some(json!({ "when": "soon" }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (_, _, again) = call(&router, Method::POST, "/tasks", &[], Some(recipe)).await;
        let first = again["units"][0]["job_id"].as_str().unwrap().to_string();
        for _ in 0..500 {
            if state.jobs.snapshot(&first).await.unwrap()["status"] == "running" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let (status, ..) = call(&router, Method::POST, &format!("/tasks/{}/cancel", again["id"].as_str().unwrap()), &[], Some(json!({ "when": "now" }))).await;
        assert_eq!(status, StatusCode::OK);
        for unit in again["units"].as_array().unwrap() {
            state.jobs.wait(unit["job_id"].as_str().unwrap(), 30).await.unwrap();
        }
        let (_, _, works) = call(&router, Method::GET, "/works", &[], None).await;
        assert_eq!(works["works"].as_array().unwrap().len(), 1, "a stop now drops the picture in hand");
    }

    #[tokio::test]
    async fn a_read_names_the_revision_of_its_body_and_a_project_is_copied_packed_and_unpacked_over_http() {
        let root = tempfile::tempdir().unwrap();
        let state = state_in(root.path());
        let router = studio(&state);
        let (_, _, made) = call(&router, Method::POST, "/projects", &[], Some(json!({ "name": "Kites" }))).await;
        let pid = made["id"].as_str().unwrap().to_string();
        let path = format!("/projects/{pid}");
        call(&router, Method::PATCH, &path, &[(WINDOW, "tab-a")], Some(json!({ "pinned": true }))).await;
        let (_, headers, read) = call(&router, Method::GET, &path, &[], None).await;
        assert_eq!(headers[REV].to_str().unwrap(), read["revision"].to_string());

        let recipe = json!({ "model": "mock", "prompt": "a red kite", "width": 64, "height": 64, "steps": 2, "project": pid });
        let (_, _, planned) = call(&router, Method::POST, "/tasks/plan", &[], Some(recipe.clone())).await;
        assert!(planned["error"].is_null(), "a plan takes the same body as a task: {planned}");
        let (_, _, task) = call(&router, Method::POST, "/tasks", &[], Some(recipe)).await;
        finished(&state, &task).await;

        let (status, _, copy) = call(&router, Method::POST, &format!("{path}/duplicate"), &[], Some(json!({}))).await;
        assert_eq!((status, copy["works"].clone(), copy["project"]["name"].clone()), (StatusCode::OK, json!(1), json!("Kites (copy)")), "{copy}");
        let copied = copy["project"]["id"].as_str().unwrap();
        let (_, _, works) = call(&router, Method::GET, &format!("/works?project={copied}"), &[], None).await;
        assert_eq!(works["works"].as_array().unwrap().len(), 1);

        let folder = root.path().join("out");
        std::fs::create_dir_all(&folder).unwrap();
        let (status, _, packed) = call(&router, Method::POST, &format!("{path}/export"), &[], Some(json!({ "path": folder.display().to_string() }))).await;
        assert_eq!(status, StatusCode::OK, "{packed}");
        let file = packed["path"].as_str().unwrap().to_string();
        let (status, _, again) = call(&router, Method::POST, &format!("{path}/export"), &[], Some(json!({ "path": file }))).await;
        assert_eq!((status, again["error"].clone()), (StatusCode::CONFLICT, json!("project_export_exists")));
        let (status, _, brought) = call(&router, Method::POST, "/projects/import", &[], Some(json!({ "path": file }))).await;
        assert_eq!((status, brought["works"].clone()), (StatusCode::OK, json!(1)), "{brought}");
        let (status, _, bad) = call(&router, Method::POST, "/projects/import", &[], Some(json!({ "path": root.path().join("none.zip").display().to_string() }))).await;
        assert_eq!((status, bad["error"].clone()), (StatusCode::BAD_REQUEST, json!("project_path_bad")));
        let (_, _, listed) = call(&router, Method::GET, "/projects", &[], None).await;
        assert_eq!(listed["total"], 3);

        let (status, ..) = call(&router, Method::GET, "/projects?limit=0", &[], None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, ..) = call(&router, Method::GET, "/prompts/history?limit=0", &[], None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn boards_take_works_of_the_library_and_refuse_a_work_that_is_not_there() {
        let root = tempfile::tempdir().unwrap();
        let state = state_in(root.path());
        let router = studio(&state);
        let (_, _, made) = call(&router, Method::POST, "/projects", &[], Some(json!({ "name": "Boards" }))).await;
        let pid = made["id"].as_str().unwrap().to_string();
        let (_, _, task) = call(&router, Method::POST, "/tasks", &[], Some(json!({ "model": "mock", "prompt": "kite", "width": 64, "height": 64, "steps": 2, "count": 2, "project": pid }))).await;
        finished(&state, &task).await;
        let (_, _, works) = call(&router, Method::GET, &format!("/works?project={pid}"), &[], None).await;
        let ids: Vec<String> = works["works"].as_array().unwrap().iter().map(|work| work["id"].as_str().unwrap().to_string()).collect();

        let boards = format!("/projects/{pid}/boards");
        let (status, _, refused) = call(&router, Method::POST, &boards, &[], Some(json!({ "name": "Best", "works": ["0".repeat(32)] }))).await;
        assert_eq!((status, refused["error"].clone()), (StatusCode::NOT_FOUND, json!("work_not_found")));
        let (status, _, board) = call(&router, Method::POST, &boards, &[], Some(json!({ "name": "Best", "works": [ids[0]] }))).await;
        assert_eq!(status, StatusCode::OK, "{board}");
        let bid = board["board"]["id"].as_str().unwrap();
        let one = format!("{boards}/{bid}");
        let (_, _, shown) = call(&router, Method::PATCH, &one, &[], Some(json!({ "add": [ids[1]], "name": "Top" }))).await;
        assert_eq!(shown["boards"][0]["works"], json!([ids[0], ids[1]]));
        let (_, _, shown) = call(&router, Method::PATCH, &one, &[], Some(json!({ "order": [ids[1], ids[0]] }))).await;
        assert_eq!((shown["boards"][0]["works"].clone(), shown["boards"][0]["name"].clone()), (json!([ids[1], ids[0]]), json!("Top")));
        let (status, _, refused) = call(&router, Method::PATCH, &one, &[], Some(json!({ "order": [ids[1]] }))).await;
        assert_eq!((status, refused["error"].clone()), (StatusCode::BAD_REQUEST, json!("board_order_mismatch")));
        let (status, _, gone) = call(&router, Method::DELETE, &one, &[], None).await;
        assert_eq!((status, gone["boards"].clone()), (StatusCode::OK, json!([])));
    }
}
