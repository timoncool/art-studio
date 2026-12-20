//! The grids as the service keeps them: the record of each grid, its plan, its cells queued as tasks, and what the
//! tasks of its cells became.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{expand, Axis, GridError, MOST_CELLS, MOST_FRAGMENTS, MOST_VALUES};
use crate::app::Localize;
use crate::create::{self, CreateError, Deps, Recipe, TaskError};

/// A grid as it is written: the cells and the task each of them became.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Record {
    pub(crate) id: String,
    pub(crate) created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project: Option<String>,
    pub(crate) base: Value,
    pub(crate) axes: Vec<Axis>,
    #[serde(default)]
    pub(crate) reset: Vec<String>,
    pub(crate) labels: Vec<Vec<String>>,
    pub(crate) cells: Vec<CellRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct CellRecord {
    pub(crate) at: Vec<usize>,
    pub(crate) recipe: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) task: Option<String>,
}

/// What a grid order was refused for.
#[derive(Debug)]
pub(crate) enum GridsError {
    Grid(GridError),
    /// A cell that cannot be made: its number from 1 and why.
    Cell(usize, CreateError),
    NotFound(String),
    /// A grid whose cells still wait or run cannot be removed.
    Running(String),
    File(String),
    Task(TaskError),
}

impl GridsError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            GridsError::Grid(error) => error.code,
            GridsError::Cell(_, _) => "cell_refused",
            GridsError::NotFound(_) => "grid_not_found",
            GridsError::Running(_) => "grid_running",
            GridsError::File(_) => "grid_file",
            GridsError::Task(error) => error.code(),
        }
    }
}

impl Localize for GridsError {
    fn localize(&self) -> String {
        match self {
            GridsError::Grid(error) => error.localize(),
            GridsError::Cell(cell, error) => t!("grid-cell-refused", cell = *cell as u64, reason = error.localize()),
            GridsError::NotFound(id) => t!("grid-not-found", id = id.clone()),
            GridsError::Running(id) => t!("grid-running", id = id.clone()),
            GridsError::File(detail) => t!("grid-file", detail = detail.clone()),
            GridsError::Task(error) => error.localize(),
        }
    }
}

impl Localize for GridError {
    fn localize(&self) -> String {
        let what = self.detail.clone();
        match self.code {
            "too_many_axes" => t!("grid-too-many-axes", most = super::MOST_AXES as u64),
            "bad_field" => t!("grid-bad-field", what = what),
            "no_values" => t!("grid-no-values"),
            "too_many_values" => t!("grid-too-many-values", most = MOST_VALUES as u64),
            "too_many_cells" => t!("grid-too-many-cells", most = MOST_CELLS as u64),
            "bad_range" => t!("grid-bad-range"),
            "lora_not_in_recipe" => t!("grid-lora-not-in-recipe", what = what),
            "find_not_in_prompt" => t!("grid-find-not-in-prompt", what = what),
            "too_many_fragments" => t!("grid-too-many-fragments", most = MOST_FRAGMENTS as u64, words = (MOST_VALUES - 1) as u64),
            "bad_count" => t!("grid-bad-count"),
            "field_twice" => t!("grid-field-twice"),
            "prompt_final" => t!("grid-prompt-final"),
            "bad_page" => t!("grid-bad-page"),
            _ => t!("grid-bad-recipe"),
        }
    }
}

/// A grid as it is asked for: the base recipe, its axes, the project of its works.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Order {
    pub(crate) base: Value,
    pub(crate) axes: Vec<Axis>,
    #[serde(default)]
    pub(crate) project: Option<String>,
}

fn folder(root: &Path) -> PathBuf {
    root.join("data").join("grids")
}

fn file_of(root: &Path, id: &str) -> Result<PathBuf, GridsError> {
    if id.is_empty() || !id.chars().all(|letter| letter.is_ascii_alphanumeric() || letter == '-' || letter == '_') {
        return Err(GridsError::NotFound(id.to_string()));
    }
    Ok(folder(root).join(format!("{id}.json")))
}

fn write(root: &Path, record: &Record) -> Result<(), GridsError> {
    let path = file_of(root, &record.id)?;
    std::fs::create_dir_all(folder(root)).map_err(|error| GridsError::File(error.to_string()))?;
    let bytes = serde_json::to_vec_pretty(record).map_err(|error| GridsError::File(error.to_string()))?;
    crate::platform::fs::write_atomic(&path, &bytes).map_err(GridsError::File)
}

pub(crate) fn read(root: &Path, id: &str) -> Result<Record, GridsError> {
    let path = file_of(root, id)?;
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Err(GridsError::NotFound(id.to_string())),
        Err(error) => return Err(GridsError::File(error.to_string())),
    };
    serde_json::from_slice(&bytes).map_err(|error| GridsError::File(format!("{}: {error}", path.display())))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_secs()).unwrap_or(0)
}

/// The order the cells go into the queue: the model axis outermost, so each model loads once.
fn queue_order(record: &Record) -> Vec<usize> {
    let mut order: Vec<usize> = (0..record.cells.len()).collect();
    if let Some(axis) = record.axes.iter().position(|axis| matches!(axis, Axis::Model { .. })) {
        order.sort_by_key(|&cell| record.cells[cell].at[axis]);
    }
    order
}

fn recipe_of(value: &Value) -> Result<Recipe, CreateError> {
    serde_json::from_value(value.clone()).map_err(|error| CreateError::Queue(error.to_string()))
}

/// The record a grid order makes, before anything is planned or queued.
fn record_of(order: &Order) -> Result<Record, GridsError> {
    let expanded = expand(&order.base, &order.axes, || create::new_model_seed(order.base["model"].as_str().unwrap_or_default())).map_err(GridsError::Grid)?;
    Ok(Record {
        id: crate::platform::ids::new_id(),
        created_at: now_secs(),
        project: order.project.clone(),
        base: expanded.base,
        axes: order.axes.clone(),
        reset: expanded.reset,
        labels: expanded.labels,
        cells: expanded.cells.into_iter().map(|cell| CellRecord { at: cell.at, recipe: cell.recipe, task: None }).collect(),
    })
}

/// The plan of every cell, in queue order; the first cell that cannot be made refuses the whole grid.
async fn plan_cells(deps: &Deps, record: &Record) -> Result<Vec<(usize, create::Planned)>, GridsError> {
    let order = queue_order(record);
    let recipes: Vec<(usize, Value)> = order.iter().map(|&cell| (cell, record.cells[cell].recipe.clone())).collect();
    let (library, engines, assets, prompts) = (deps.library.clone(), deps.engines.clone(), deps.assets.clone(), deps.prompts.clone());
    tokio::task::spawn_blocking(move || {
        recipes
            .into_iter()
            .map(|(cell, recipe)| {
                let planned = recipe_of(&recipe).and_then(|recipe| create::plan_cell(recipe, &library, &engines, &assets, &prompts));
                planned.map(|planned| (cell, planned)).map_err(|error| GridsError::Cell(cell + 1, error))
            })
            .collect()
    })
    .await
    .map_err(|error| GridsError::File(error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn comparison_cells_queue_with_the_negative_only_where_guidance_uses_it() {
        let root = tempfile::tempdir().unwrap();
        let state = crate::app::AppState::new(root.path());
        let deps = Deps {
            jobs: state.jobs.clone(),
            engines: std::sync::Arc::new(crate::engines::Engines::bare()),
            library: state.library.clone(),
            assets: state.assets.clone(),
            previews: state.previews.clone(),
            tasks: state.tasks.clone(),
            prompts: state.prompts.clone(),
        };
        deps.jobs.set_paused(true).await;
        let order: Order = serde_json::from_value(json!({
            "base": { "model": "mock", "prompt": "bird", "negative": "blur", "width": 64, "height": 64, "steps": 1 },
            "axes": [{ "kind": "value", "field": "guidance", "values": [1, 2] }],
        })).unwrap();
        let grid = create(&deps, root.path(), order).await.unwrap();
        for (cell, expected) in [Value::Null, json!("blur")].into_iter().enumerate() {
            let id = grid["cells"][cell]["task"].as_str().unwrap();
            let task = create::task_view(&deps, id).await.unwrap();
            assert_eq!(task["recipe"]["guidance"].as_f64(), Some((cell + 1) as f64));
            assert_eq!(task["recipe"]["negative"], expected);
        }
    }
}

/// POST /grids/plan: the cells, the time they add up to, the most memory one of them takes and how many models
/// load, before anything is queued.
pub(crate) async fn plan(deps: &Deps, order: Order) -> Result<Value, GridsError> {
    let record = record_of(&order)?;
    let planned = plan_cells(deps, &record).await?;
    let mut seconds = 0.0_f64;
    let mut unknown = 0_usize;
    let (mut vram, mut ram) = (0_u64, 0_u64);
    let mut models: Vec<String> = Vec::new();
    let mut blocked = Vec::new();
    for (cell, one) in &planned {
        match one.advised.plan.seconds {
            Some(time) => seconds += f64::from(time),
            None => unknown += 1,
        }
        vram = vram.max(one.advised.plan.vram_bytes);
        ram = ram.max(one.advised.plan.ram_bytes);
        if models.last() != Some(&one.recipe.model) {
            models.push(one.recipe.model.clone());
        }
        if !one.advised.problems.is_empty() {
            blocked.push(json!({ "cell": cell + 1, "problems": one.advised.problems }));
        }
    }
    Ok(json!({
        "cells": record.cells.len(),
        "labels": record.labels,
        "reset": record.reset,
        "seed": record.base["seed"],
        "seconds": seconds.round() as u64,
        "seconds_unknown": unknown,
        "vram_bytes": vram,
        "ram_bytes": ram,
        "model_loads": models.len(),
        "blocked": blocked,
    }))
}

/// POST /grids: every cell planned first, then the record written, then the cells queued with the model axis
/// outermost. A cell that cannot be queued takes back the ones queued before it and the record.
pub(crate) async fn create(deps: &Deps, root: &Path, order: Order) -> Result<Value, GridsError> {
    let mut record = record_of(&order)?;
    let planned = plan_cells(deps, &record).await?;
    write(root, &record)?;
    let mut queued: Vec<create::Task> = Vec::with_capacity(planned.len());
    for (cell, one) in planned {
        match create::submit_cell(deps, one.recipe, record.project.clone(), &record.id).await {
            Ok(task) => {
                record.cells[cell].task = Some(task.id.clone());
                queued.push(task);
            }
            Err(error) => {
                for task in &queued {
                    create::withdraw(deps, task).await;
                }
                let _ = std::fs::remove_file(file_of(root, &record.id)?);
                return Err(GridsError::Cell(cell + 1, error));
            }
        }
    }
    write(root, &record)?;
    crate::app::publish(json!({ "changed": "grids", "why": "created", "grid": record.id }));
    view_record(deps, &record).await
}

/// A grid with what became of each cell: the state of its task, its work, its progress, its error. A cell whose
/// task the queue no longer knows is `gone`.
async fn view_record(deps: &Deps, record: &Record) -> Result<Value, GridsError> {
    let mut cells = Vec::with_capacity(record.cells.len());
    let mut counts: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    for cell in &record.cells {
        let mut row = json!({ "at": cell.at, "task": cell.task, "status": "gone" });
        for key in ["model", "prompt", "width", "height", "steps"] {
            if let Some(value) = cell.recipe.get(key) {
                row[key] = value.clone();
            }
        }
        if let Some(task) = &cell.task {
            match create::task_view(deps, task).await {
                Ok(view) => {
                    let unit = &view["units"][0];
                    row["status"] = view["status"].clone();
                    for key in ["work", "pct", "eta_s", "position", "error", "error_text", "seed"] {
                        if !unit[key].is_null() {
                            row[key] = unit[key].clone();
                        }
                    }
                }
                Err(TaskError::NotFound(_)) => {}
                Err(error) => return Err(GridsError::Task(error)),
            }
        }
        *counts.entry(row["status"].as_str().unwrap_or("gone").to_string()).or_default() += 1;
        cells.push(row);
    }
    let live = ["queued", "running"].iter().any(|state| counts.contains_key(*state));
    Ok(json!({
        "id": record.id,
        "created_at": record.created_at,
        "project": record.project,
        "base": record.base,
        "axes": record.axes,
        "reset": record.reset,
        "labels": record.labels,
        "live": live,
        "counts": counts,
        "cells": cells,
    }))
}

pub(crate) async fn view(deps: &Deps, root: &Path, id: &str) -> Result<Value, GridsError> {
    let record = read(root, id)?;
    view_record(deps, &record).await
}

/// GET /grids: every grid, newest first, without the state of its cells.
pub(crate) fn list(root: &Path) -> Result<Value, GridsError> {
    let mut grids = Vec::new();
    let entries = match std::fs::read_dir(folder(root)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(json!({ "grids": [] })),
        Err(error) => return Err(GridsError::File(error.to_string())),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|stem| stem.to_str()).filter(|_| path.extension().is_some_and(|ext| ext == "json")) else { continue };
        match read(root, id) {
            Ok(record) => grids.push(json!({
                "id": record.id,
                "created_at": record.created_at,
                "project": record.project,
                "cells": record.cells.len(),
                "tasks": record.cells.iter().filter_map(|cell| cell.task.clone()).collect::<Vec<_>>(),
                "axes": record.axes,
                "labels": record.labels,
                "model": record.base["model"],
                "prompt": record.base["prompt"],
            })),
            Err(error) => grids.push(json!({ "id": id, "broken": error.localize() })),
        }
    }
    grids.sort_by(|one, other| other["created_at"].as_u64().cmp(&one["created_at"].as_u64()));
    Ok(json!({ "grids": grids }))
}

/// The tasks of the cells, in queue order.
fn tasks_of(record: &Record) -> Vec<String> {
    queue_order(record).into_iter().filter_map(|cell| record.cells[cell].task.clone()).collect()
}

/// A cell's task that has nothing to act on (finished, or gone from the queue) is passed over.
fn passed_over(error: &TaskError) -> bool {
    matches!(error, TaskError::NotFound(_) | TaskError::Nothing(_) | TaskError::Queue(_))
}

/// POST /grids/{id}/stop: the waiting cells from the end of the queue first, the one that runs last, so no cell
/// starts while the others are being stopped.
pub(crate) async fn stop(deps: &Deps, root: &Path, id: &str, now: bool) -> Result<Value, GridsError> {
    let record = read(root, id)?;
    let tasks = tasks_of(&record);
    let mut running = Vec::new();
    for task in tasks.iter().rev() {
        let status = create::task_view(deps, task).await.ok().and_then(|view| view["status"].as_str().map(str::to_string));
        match status.as_deref() {
            Some("running") => running.push(task.clone()),
            Some("queued") => {
                if let Err(error) = create::stop_task(deps, task, now).await {
                    if !passed_over(&error) {
                        return Err(GridsError::Task(error));
                    }
                }
            }
            _ => {}
        }
    }
    for task in running {
        if let Err(error) = create::stop_task(deps, &task, now).await {
            if !passed_over(&error) {
                return Err(GridsError::Task(error));
            }
        }
    }
    view_record(deps, &record).await
}

/// POST /grids/{id}/continue: the cells a restart interrupted go back into the queue.
pub(crate) async fn resume(deps: &Deps, root: &Path, id: &str) -> Result<Value, GridsError> {
    each_task(deps, root, id, Again::Continue).await
}

/// POST /grids/{id}/retry: the cells that failed are made again.
pub(crate) async fn retry(deps: &Deps, root: &Path, id: &str) -> Result<Value, GridsError> {
    each_task(deps, root, id, Again::Retry).await
}

#[derive(Clone, Copy)]
enum Again {
    Continue,
    Retry,
}

async fn each_task(deps: &Deps, root: &Path, id: &str, again: Again) -> Result<Value, GridsError> {
    let record = read(root, id)?;
    let wanted = match again {
        Again::Continue => "interrupted",
        Again::Retry => "failed",
    };
    for task in tasks_of(&record) {
        let status = create::task_view(deps, &task).await.ok().and_then(|view| view["status"].as_str().map(str::to_string));
        if status.as_deref() != Some(wanted) {
            continue;
        }
        let done = match again {
            Again::Continue => create::resume_task(deps, &task).await,
            Again::Retry => create::retry_task(deps, &task).await,
        };
        if let Err(error) = done {
            if !passed_over(&error) {
                return Err(GridsError::Task(error));
            }
        }
    }
    view_record(deps, &record).await
}

/// DELETE /grids/{id}: the record goes, the works of its cells stay among the works. Refused while a cell waits or
/// runs: the grid is stopped first.
pub(crate) async fn remove(deps: &Deps, root: &Path, id: &str) -> Result<Value, GridsError> {
    let record = read(root, id)?;
    let view = view_record(deps, &record).await?;
    if view["live"] == true {
        return Err(GridsError::Running(id.to_string()));
    }
    std::fs::remove_file(file_of(root, id)?).map_err(|error| GridsError::File(error.to_string()))?;
    crate::app::publish(json!({ "changed": "grids", "why": "removed", "grid": id }));
    Ok(json!({ "id": id, "removed": true }))
}

/// The picture of one page of a grid, from the works of its cells; a cell not made yet is an empty square.
async fn compose(deps: &Deps, root: &Path, id: &str, page: usize) -> Result<(Record, image::RgbaImage), GridsError> {
    let record = read(root, id)?;
    let view = view_record(deps, &record).await?;
    let works: Vec<(Vec<usize>, Option<String>)> = record
        .cells
        .iter()
        .zip(view["cells"].as_array().into_iter().flatten())
        .map(|(cell, shown)| (cell.at.clone(), shown["work"].as_str().filter(|_| shown["status"] == "done").map(str::to_string)))
        .collect();
    let library = deps.library.clone();
    let (axes, labels) = (record.axes.clone(), record.labels.clone());
    let picture = tokio::task::spawn_blocking(move || {
        let mut cells = Vec::with_capacity(works.len());
        for (at, work) in works {
            let image = match work {
                Some(work) => {
                    let path = library.image(&work).map_err(|error| GridsError::File(error.to_string()))?;
                    let opened = crate::library::open_picture(&path).map_err(|error| GridsError::File(format!("{}: {error}", path.display())))?;
                    Some(opened.to_rgba8())
                }
                None => None,
            };
            cells.push((at, image));
        }
        super::picture::compose(&axes, &labels, &cells, page).map_err(GridsError::Grid)
    })
    .await
    .map_err(|error| GridsError::File(error.to_string()))??;
    Ok((record, picture))
}

/// GET /grids/{id}/picture?page=: the picture of a page as PNG.
pub(crate) async fn picture(deps: &Deps, root: &Path, id: &str, page: usize) -> Result<Vec<u8>, GridsError> {
    let (_, picture) = compose(deps, root, id, page).await?;
    art_media::encode_raw(picture.as_raw(),picture.width(),picture.height(),4,art_media::Format::Png,None).map_err(GridsError::File)
}

/// POST /grids/{id}/picture: the picture of a page kept as a work of the library, in the grid's project.
pub(crate) async fn save_picture(deps: &Deps, root: &Path, id: &str, page: usize) -> Result<Value, GridsError> {
    let (record, picture) = compose(deps, root, id, page).await?;
    let (width, height) = picture.dimensions();
    let new = crate::library::NewWork {
        image: art_engine_api::Pixels { width, height, channels: 4, data: picture.into_raw() },
        shared_text: String::new(),
        recipe: json!({ "grid": record.id, "page": page }),
        prompt: record.base["prompt"].as_str().unwrap_or_default().to_string(),
        operation: "grid".into(),
        origin: crate::library::Origin {
            engine: "grid".into(),
            engine_version: env!("CARGO_PKG_VERSION").into(),
            model: record.base["model"].as_str().unwrap_or_default().to_string(),
            family: String::new(),
            place: "local".into(),
            seed: record.base["seed"].as_u64().unwrap_or_default(),
            settings: serde_json::Map::new(),
        },
        timings: art_engine_api::Timings::default(),
        parent: None,
        task: None,
        project: record.project.clone(),
        purpose: None,
    };
    let library = deps.library.clone();
    let work = tokio::task::spawn_blocking(move || library.add(new)).await.map_err(|error| GridsError::File(error.to_string()))?.map_err(|error| GridsError::File(error.to_string()))?;
    crate::app::publish(json!({ "changed": "works", "why": "grid_picture", "work": work.id }));
    Ok(json!({ "grid": record.id, "page": page, "work": work }))
}
