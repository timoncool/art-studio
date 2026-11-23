//! The run journal: one line for every picture the engines made, kept across restarts in `<root>/runs.jsonl`.
//! It holds what a run took (load, steps, decode, the memory at its peak, the settings the engine really
//! applied) and is what plans are measured from: the time of a request is the step time measured on this
//! computer for the same family, size and build, and unknown where nothing was measured.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// How many of the latest runs are kept in memory and answered; the file keeps all.
const KEPT: usize = 2000;
/// Runs a measured step time is the median of.
const MEASURED_FROM: usize = 20;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub(crate) struct Run {
    /// Seconds since 1970.
    pub(crate) at: u64,
    pub(crate) task: Option<String>,
    pub(crate) work: String,
    pub(crate) operation: String,
    pub(crate) engine: String,
    pub(crate) engine_version: String,
    /// The engine build the run was made on (`cuda12`, `vulkan`).
    pub(crate) backend: Option<String>,
    pub(crate) model: String,
    /// The quantization the model ran on; none for a model that has no catalogue files and for lines written before it was kept.
    pub(crate) quant: Option<String>,
    pub(crate) family: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) steps: u32,
    pub(crate) seed: u64,
    pub(crate) references: u32,
    /// The request carried settings of the model's own that differ from their defaults (a second pass, a step
    /// cache): the run is not a measure of the plain request.
    pub(crate) tuned: bool,
    pub(crate) load_ms: u64,
    pub(crate) steps_ms: u64,
    pub(crate) decode_ms: u64,
    /// The most memory of the card the run took, and how it was seen: `process` (the engine's own process, by
    /// the driver) or `card` (the card's memory in use above what other programs held).
    pub(crate) peak_vram_bytes: Option<u64>,
    pub(crate) peak_source: Option<String>,
    /// What the plan said before the run: the memory and the seconds, where it could say.
    pub(crate) plan_vram_bytes: Option<u64>,
    pub(crate) plan_seconds: Option<f32>,
    /// The settings the engine really applied, by its own keys.
    pub(crate) settings: Value,
}

impl Run {
    /// Milliseconds of one step; none for a run that took no step.
    fn step_ms(&self) -> Option<f64> {
        (self.steps > 0).then(|| self.steps_ms as f64 / self.steps as f64)
    }

    fn measured_as(&self, family: &str, backend: &str, width: u32, height: u32, references: u32) -> bool {
        self.family == family
            && self.backend.as_deref() == Some(backend)
            && (self.width, self.height) == (width, height)
            && self.references == references
            && !self.tuned
            && self.steps_ms > 0
    }
}

/// The reference pictures a request hands the engine, the source of an edit being one of them: runs are timed
/// against runs of the same number.
pub(crate) fn reference_count(request: &art_engine_api::Request) -> u32 {
    (request.references.len() + usize::from(request.operation == art_engine_api::Operation::Edit)) as u32
}

pub(crate) struct Runs {
    path: Option<PathBuf>,
    lines: Mutex<Vec<Run>>,
    /// Lines of the file that did not read: told once at the opening and counted in every answer.
    unreadable: usize,
    /// Why an existing journal file could not be read at all; plans then have no measurements and say so.
    read_error: Option<String>,
}

fn median(mut values: Vec<f64>) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let middle = values.len() / 2;
    Some(if values.len() % 2 == 1 { values[middle] } else { (values[middle - 1] + values[middle]) / 2.0 })
}

impl Runs {
    /// The journal of the studio's root.
    pub(crate) fn open(root: &Path) -> Self {
        let path = root.join("runs.jsonl");
        let (mut lines, mut unreadable, mut read_error) = (Vec::new(), 0, None);
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                for (n, row) in text.lines().enumerate().filter(|(_, row)| !row.trim().is_empty()) {
                    match serde_json::from_str::<Run>(row) {
                        Ok(run) => lines.push(run),
                        Err(error) => {
                            unreadable += 1;
                            tracing::error!("[ERROR] {}:{}: {error}", path.display(), n + 1);
                        }
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::error!("[ERROR] {}: {error}", path.display());
                read_error = Some(format!("{}: {error}", path.display()));
            }
        }
        let from = lines.len().saturating_sub(KEPT);
        lines.drain(..from);
        Runs { path: Some(path), lines: Mutex::new(lines), unreadable, read_error }
    }

    /// A journal that is kept in memory only: for the engines of a test.
    #[cfg(test)]
    pub(crate) fn memory() -> Self {
        Runs { path: None, lines: Mutex::new(Vec::new()), unreadable: 0, read_error: None }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Vec<Run>> {
        self.lines.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Keeps one run. A line that cannot be written is an error for the caller to tell; the run stays in memory.
    pub(crate) fn record(&self, run: Run) -> Result<(), String> {
        let written = match &self.path {
            None => Ok(()),
            Some(path) => serde_json::to_string(&run).map_err(|error| error.to_string()).and_then(|line| {
                let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).map_err(|error| format!("{}: {error}", path.display()))?;
                writeln!(file, "{line}").map_err(|error| format!("{}: {error}", path.display()))
            }),
        };
        let mut lines = self.held();
        lines.push(run);
        if lines.len() > KEPT {
            lines.remove(0);
        }
        written
    }

    /// The seconds a request takes once its model is loaded, from what runs of the same family, size, build and
    /// number of reference pictures took on this computer (each picture lengthens every step); `None` before any
    /// was measured.
    pub(crate) fn seconds(&self, family: &str, backend: &str, width: u32, height: u32, references: u32, steps: u32) -> Option<f32> {
        let lines = self.held();
        let same: Vec<&Run> = lines.iter().rev().filter(|run| run.measured_as(family, backend, width, height, references)).take(MEASURED_FROM).collect();
        let step_ms = median(same.iter().filter_map(|run| run.step_ms()).collect())?;
        let decode_ms = median(same.iter().map(|run| run.decode_ms as f64).collect())?;
        Some(((step_ms * steps as f64 + decode_ms) / 1000.0) as f32)
    }

    /// The latest runs, oldest first, of one model or of all, and what they add up to by model, build and size.
    pub(crate) fn read(&self, model: Option<&str>, last: usize) -> Value {
        let lines = self.held();
        let picked: Vec<&Run> = lines.iter().filter(|run| model.is_none_or(|model| run.model == model)).collect();
        let from = picked.len().saturating_sub(last);
        let mut groups: BTreeMap<(String, String, String, u32, u32), Vec<&Run>> = BTreeMap::new();
        for run in &picked {
            groups.entry((run.model.clone(), run.quant.clone().unwrap_or_default(), run.backend.clone().unwrap_or_default(), run.width, run.height)).or_default().push(run);
        }
        let summary: Vec<Value> = groups
            .into_iter()
            .map(|((model, quant, backend, width, height), runs)| {
                let medians = |value: &dyn Fn(&Run) -> Option<f64>| median(runs.iter().filter_map(|run| value(run)).collect());
                json!({
                    "model": model,
                    "quant": (!quant.is_empty()).then_some(quant),
                    "backend": backend,
                    "width": width,
                    "height": height,
                    "runs": runs.len(),
                    "median_step_ms": medians(&|run| run.step_ms()),
                    "median_load_ms": medians(&|run| Some(run.load_ms as f64)),
                    "median_decode_ms": medians(&|run| Some(run.decode_ms as f64)),
                    "median_peak_vram_bytes": medians(&|run| run.peak_vram_bytes.map(|bytes| bytes as f64)),
                })
            })
            .collect();
        json!({ "runs": picked[from..], "summary": summary, "unreadable_lines": self.unreadable, "read_error": self.read_error })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(steps_ms: u64, steps: u32) -> Run {
        Run {
            family: "f".into(),
            backend: Some("cuda12".into()),
            model: "m".into(),
            width: 768,
            height: 768,
            steps,
            steps_ms,
            decode_ms: 300,
            ..Default::default()
        }
    }

    #[test]
    fn a_time_is_unknown_until_a_run_of_the_same_family_size_and_build_was_measured() {
        let runs = Runs::memory();
        assert_eq!(runs.seconds("f", "cuda12", 768, 768, 0, 8), None);
        runs.record(run(3000, 8)).unwrap();
        assert_eq!(runs.seconds("f", "vulkan", 768, 768, 0, 8), None, "another build");
        assert_eq!(runs.seconds("f", "cuda12", 1024, 768, 0, 8), None, "another size");
        assert_eq!(runs.seconds("f", "cuda12", 768, 768, 1, 8), None, "references cost more");
        let mut one = run(4000, 8);
        one.references = 1;
        runs.record(one).unwrap();
        assert!(runs.seconds("f", "cuda12", 768, 768, 1, 8).is_some(), "a run with one reference times another with one");
        assert_eq!(runs.seconds("f", "cuda12", 768, 768, 4, 8), None, "four references take longer than one: measured on the card, 3.0 s against 10 s");
        assert_eq!(runs.seconds("g", "cuda12", 768, 768, 0, 8), None, "another family");
        let mut tuned = run(30000, 8);
        tuned.tuned = true;
        runs.record(tuned).unwrap();
        let seconds = runs.seconds("f", "cuda12", 768, 768, 0, 16).unwrap();
        assert!((seconds - 6.3).abs() < 1e-3, "16 steps of 375 ms and a decode of 300 ms: {seconds}");
    }

    #[test]
    fn the_median_of_the_latest_runs_answers_and_one_slow_run_does_not_move_it() {
        let runs = Runs::memory();
        for ms in [800, 800, 800, 800, 9000] {
            runs.record(run(ms, 8)).unwrap();
        }
        let seconds = runs.seconds("f", "cuda12", 768, 768, 0, 10).unwrap();
        assert!((seconds - 1.3).abs() < 1e-3, "{seconds}");
    }

    #[test]
    fn the_journal_survives_a_restart_and_reads_by_model_with_its_medians() {
        let root = tempfile::tempdir().unwrap();
        let runs = Runs::open(root.path());
        for ms in [1000, 2000, 3000] {
            runs.record(run(ms, 10)).unwrap();
        }
        let mut other = run(500, 10);
        other.model = "n".into();
        runs.record(other).unwrap();
        std::fs::OpenOptions::new().append(true).open(root.path().join("runs.jsonl")).unwrap().write_all(b"not json\n").unwrap();

        let again = Runs::open(root.path());
        let answer = again.read(Some("m"), 2);
        assert_eq!(answer["runs"].as_array().unwrap().len(), 2, "the last two of the model");
        assert_eq!(answer["summary"].as_array().unwrap().len(), 1);
        assert_eq!(answer["summary"][0]["median_step_ms"], 200.0);
        assert_eq!(answer["summary"][0]["runs"], 3);
        assert_eq!(answer["unreadable_lines"], 1);
        assert_eq!(again.read(None, 100)["runs"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn a_line_that_cannot_be_written_is_an_error_and_the_run_stays_in_memory() {
        let root = tempfile::tempdir().unwrap();
        let runs = Runs { path: Some(root.path().join("no-such-folder").join("runs.jsonl")), lines: Mutex::new(Vec::new()), unreadable: 0, read_error: None };
        assert!(runs.record(run(1000, 10)).is_err());
        assert_eq!(runs.read(None, 10)["runs"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_missing_journal_is_empty_and_one_that_cannot_be_read_is_reported() {
        let root = tempfile::tempdir().unwrap();
        let fresh = Runs::open(root.path()).read(None, 10);
        assert_eq!(fresh["read_error"], Value::Null);
        assert_eq!(fresh["unreadable_lines"], 0);

        std::fs::write(root.path().join("runs.jsonl"), [0xff, 0xfe, 0xfd, b'\n']).unwrap();
        let broken = Runs::open(root.path()).read(None, 10);
        let why = broken["read_error"].as_str().expect("the read error is in the answer");
        assert!(why.contains("runs.jsonl"), "{why}");
    }
}
