//! "Check this machine": a short run of every model that can run here, with the time of its steps, the load and the
//! peak memory, written as a report to copy into a discussion. Where a family has a path the engine can switch
//! (flash attention) the run is made both ways, and a path that is slower on this card is switched off for it.

use std::borrow::Cow;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use art_engine_api::{CancelFlag, CancelKind, EngineError, Operation, Pixels, Progress, Request, Sink};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::Engines;
use crate::models::{self, Card};

pub(crate) const FILE: &str = "benchmark.json";

/// The family parameters that are a path of the engine, not a setting of the picture: the run is made with each
/// value, and the faster one is kept for the family.
pub(crate) const PATH_PARAMS: &[&str] = &["flash_attention"];

/// A path is switched off only when the run without it has steps this many times faster: noise is not a verdict.
pub(crate) const SLOWER_BY: f64 = 1.3;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Run {
    /// The path setting this run had, `flash_attention=true`; none for the run with the family's own defaults.
    pub(crate) path: Option<String>,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) steps: u32,
    pub(crate) load_ms: u64,
    pub(crate) steps_ms: u64,
    pub(crate) decode_ms: u64,
    pub(crate) ms_per_step: f64,
    pub(crate) peak_vram_bytes: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Failure {
    pub(crate) code: String,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct FamilyResult {
    pub(crate) model: String,
    pub(crate) family: String,
    pub(crate) engine: String,
    pub(crate) runs: Vec<Run>,
    /// The paths switched off for this family on this computer: parameter key and the value to give it.
    pub(crate) switched_off: Map<String, Value>,
    pub(crate) failure: Option<Failure>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Report {
    pub(crate) at: i64,
    pub(crate) program: String,
    pub(crate) machine: Value,
    pub(crate) results: Vec<FamilyResult>,
    /// The report as text to copy.
    pub(crate) text: String,
}

/// Whether the path is kept or switched off: `on` and `off` are the milliseconds per step with and without it.
pub(crate) fn path_is_slow(with: f64, without: f64) -> bool {
    with > 0.0 && without > 0.0 && with / without >= SLOWER_BY
}

/// The size and the steps of the short run of a card: the nearest legal size to 512 x 512 and at most four steps.
pub(crate) fn short_run(card: &Card) -> (u32, u32, u32) {
    let (width, height) = card.size.nearest(512, 512);
    (width, height, card.defaults.steps.clamp(1, 4))
}

fn ms_per_step(steps_ms: u64, steps: u32) -> f64 {
    steps_ms as f64 / f64::from(steps.max(1))
}

struct Quiet<'a> {
    family: &'a str,
    progress: &'a (dyn Fn(Value) + Send + Sync),
}

impl Sink for Quiet<'_> {
    fn progress(&mut self, progress: Progress) {
        (self.progress)(json!({ "stage": "benchmark", "family": self.family, "pct": (progress.fraction.clamp(0.0, 1.0) * 100.0).round() as u32 }));
    }
    fn preview(&mut self, _image: &Pixels) {}
}

fn one_run(engines: &Engines, card: &Card, cancel: &CancelFlag, progress: &(dyn Fn(Value) + Send + Sync), path: Option<(&str, bool)>) -> Result<Run, EngineError> {
    let resolved = models::resolve(engines, &card.id).ok_or_else(|| EngineError::UnknownFamily { family: card.family.clone() })?;
    let (width, height, steps) = short_run(card);
    let mut request = Request::new(card.family.clone(), Operation::Create, "a lighthouse on a cliff at dusk", width, height, steps, 1);
    request.guidance = card.defaults.guidance;
    request.sampler = card.defaults.sampler.clone();
    request.scheduler = card.defaults.scheduler.clone();
    // every path is named by the run, so the choices of an earlier check do not decide what this one measures
    for param in card.params.iter().filter(|param| PATH_PARAMS.contains(&param.key.as_str())) {
        let value = match path {
            Some((key, value)) if key == param.key => value,
            _ => param.default.as_bool().unwrap_or(true),
        };
        request.raw.insert(param.key.clone(), json!(value));
    }
    let mut sink = Quiet { family: &card.family, progress };
    let output = engines.run_phased(&resolved.model, &request, cancel, &mut sink, &|| {})?;
    Ok(Run {
        path: path.map(|(key, value)| format!("{key}={value}")),
        width,
        height,
        steps,
        load_ms: output.timings.load_ms,
        steps_ms: output.timings.steps_ms,
        decode_ms: output.timings.decode_ms,
        ms_per_step: ms_per_step(output.timings.steps_ms, steps),
        peak_vram_bytes: output.peak_vram_bytes,
    })
}

/// A run after one that is thrown away: the first run of a setting loads the model and warms the card, and
/// comparing it with a later one would show a difference that is not the setting's. The load time of the first run
/// is the one reported.
fn warmed(engines: &Engines, card: &Card, cancel: &CancelFlag, progress: &(dyn Fn(Value) + Send + Sync), path: Option<(&str, bool)>) -> Result<Run, EngineError> {
    let cold = one_run(engines, card, cancel, progress, path)?;
    let mut run = one_run(engines, card, cancel, progress, path)?;
    run.load_ms = run.load_ms.max(cold.load_ms);
    Ok(run)
}

/// Measures one model: with the family's own defaults, and once more with the other value of every path the
/// family has. The runs are made with the card to themselves (the queue runs one job at a time).
fn measure(engines: &Engines, card: &Card, cancel: &CancelFlag, progress: &(dyn Fn(Value) + Send + Sync)) -> Result<FamilyResult, EngineError> {
    let mut result = FamilyResult { model: card.id.clone(), family: card.family.clone(), engine: card.engine.clone(), runs: Vec::new(), switched_off: Map::new(), failure: None };
    let base = match warmed(engines, card, cancel, progress, None) {
        Ok(run) => run,
        Err(EngineError::Cancelled) => return Err(EngineError::Cancelled),
        Err(error) => {
            use crate::app::Localize;
            result.failure = Some(Failure { code: error.code().to_string(), text: error.localize() });
            return Ok(result);
        }
    };
    result.runs.push(base.clone());
    for param in card.params.iter().filter(|param| PATH_PARAMS.contains(&param.key.as_str()) && param.kind == art_engine_api::ParamKind::Bool) {
        let default = param.default.as_bool().unwrap_or(true);
        let other = !default;
        match warmed(engines, card, cancel, progress, Some((&param.key, other))) {
            Ok(run) => {
                if path_is_slow(base.ms_per_step, run.ms_per_step) {
                    result.switched_off.insert(param.key.clone(), json!(other));
                }
                result.runs.push(run);
            }
            Err(EngineError::Cancelled) => return Err(EngineError::Cancelled),
            Err(error) => {
                use crate::app::Localize;
                result.failure = Some(Failure { code: error.code().to_string(), text: error.localize() });
            }
        }
    }
    Ok(result)
}

fn gb(bytes: u64) -> String {
    t!("machine-report-gb", value = format!("{:.1}", bytes as f64 / 1_073_741_824.0))
}

/// The report as plain text to paste into a discussion, in the current language; the numbers are formatted here so
/// they read the same in every language.
pub(crate) fn render_text(program: &str, machine: &Value, results: &[FamilyResult]) -> String {
    let mut lines = vec![t!("machine-report-title", program = program.to_string())];
    let floor = if machine["cpu_ok"] == true {
        t!("machine-report-floor-ok")
    } else {
        let missing: Vec<&str> = machine["cpu_missing"].as_array().map(|names| names.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        t!("machine-report-floor-missing", missing = missing.join(", "))
    };
    lines.push(t!(
        "machine-report-machine",
        gpu = machine["gpu"].as_str().map_or_else(|| t!("machine-report-no-gpu"), str::to_string),
        vram = machine["vram_total"].as_u64().map_or_else(|| "?".to_string(), gb),
        ram = machine["ram_total"].as_u64().map_or_else(|| "?".to_string(), gb),
        floor = floor,
    ));
    if results.is_empty() {
        lines.push(t!("machine-report-no-model"));
    }
    for result in results {
        if let Some(failure) = &result.failure {
            lines.push(t!("machine-report-failed", model = result.model.clone(), text = failure.text.clone(), code = failure.code.clone()));
        }
        for run in &result.runs {
            lines.push(t!(
                "machine-report-run",
                model = result.model.clone(),
                path = run.path.as_ref().map(|path| format!(" [{path}]")).unwrap_or_default(),
                size = format!("{}x{}", run.width, run.height),
                steps = run.steps.to_string(),
                load = format!("{:.1}", run.load_ms as f64 / 1000.0),
                step = format!("{:.0}", run.ms_per_step),
                decode = format!("{:.1}", run.decode_ms as f64 / 1000.0),
                peak = run.peak_vram_bytes.map_or_else(|| "?".to_string(), gb),
            ));
        }
        for (key, value) in &result.switched_off {
            lines.push(t!("machine-report-switched", model = result.model.clone(), key = key.clone(), value = value.to_string()));
        }
    }
    let mut text = lines.join("\n");
    text.push('\n');
    text
}

/// What this machine is, for the report.
pub(crate) fn machine() -> Value {
    let hw = super::hw::snapshot();
    let floor = super::failures::floor();
    json!({ "gpu": hw.gpu_name, "vram_total": hw.total_vram, "ram_total": hw.total_ram, "cpu_ok": floor.ok, "cpu_missing": floor.missing })
}

/// The models of this computer that can run, each measured; a cancel ends the whole check. Nothing is added to the
/// library: the pictures are dropped.
pub(crate) fn run(engines: &Arc<Engines>, root: &Path, progress: &(dyn Fn(Value) + Send + Sync), cancel: &CancelFlag) -> Result<Report, String> {
    let started = Instant::now();
    let cards: Vec<Card> = models::cards(engines).into_iter().filter(|card| card.unavailable.is_none() && card.place == art_engine_api::Place::Local).collect();
    let mut results = Vec::new();
    for (at, card) in cards.iter().enumerate() {
        progress(json!({ "stage": "benchmark", "family": card.family, "step": at, "steps": cards.len() }));
        match measure(engines, card, cancel, progress) {
            Ok(result) => results.push(result),
            Err(EngineError::Cancelled) => return Err(crate::jobs::CANCELLED.to_string()),
            Err(error) => return Err(error.to_string()),
        }
    }
    let program = crate::app::service::app_version().to_string();
    let machine = machine();
    let mut report = Report { at: crate::platform::time::unix_seconds() as i64, program: program.clone(), text: String::new(), machine: machine.clone(), results };
    report.text = render_text(&program, &machine, &report.results);
    tracing::info!("[OK] the check of this machine took {} s", started.elapsed().as_secs());
    save(root, &report)?;
    Ok(report)
}

pub(crate) fn save(root: &Path, report: &Report) -> Result<(), String> {
    let text = serde_json::to_vec_pretty(report).map_err(|e| e.to_string())?;
    crate::platform::fs::write_atomic(&root.join(FILE), &text)
}

/// The report of the last check; a file that does not parse is an error.
pub(crate) fn load(root: &Path) -> Result<Option<Report>, String> {
    match std::fs::read_to_string(root.join(FILE)) {
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|e| format!("{}: {e}", root.join(FILE).display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", root.join(FILE).display())),
    }
}

/// The request with the paths the last check switched off for its family, where the request does not say
/// otherwise. An unreadable report is told in the log and the request goes as it is.
pub(crate) fn with_decisions<'a>(root: &Path, request: &'a Request) -> Cow<'a, Request> {
    let report = match load(root) {
        Ok(Some(report)) => report,
        Ok(None) => return Cow::Borrowed(request),
        Err(e) => {
            tracing::error!("[ERROR] the last check of this machine was not read, its choices are not applied: {e}");
            return Cow::Borrowed(request);
        }
    };
    let Some(result) = report.results.iter().find(|result| result.family == request.family) else { return Cow::Borrowed(request) };
    let wanted: Vec<(&String, &Value)> = result.switched_off.iter().filter(|(key, _)| !request.raw.contains_key(*key)).collect();
    if wanted.is_empty() {
        return Cow::Borrowed(request);
    }
    let mut changed = request.clone();
    for (key, value) in wanted {
        changed.raw.insert(key.clone(), value.clone());
    }
    Cow::Owned(changed)
}

/// A cancel flag the job's own cancellation sets.
pub(crate) fn cancel_flag() -> CancelFlag {
    let cancel = CancelFlag::new();
    let told = cancel.clone();
    crate::jobs::on_cancel(move || told.request(CancelKind::Abandon));
    cancel
}

#[cfg(test)]
mod tests;
