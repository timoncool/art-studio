//! The run journal: one line for every picture the engines made, kept across restarts in `<root>/runs.jsonl`.
//! It holds what a run took (load, steps, decode, the memory at its peak, the settings the engine really
//! applied) and is what plans are measured from: the time of a request is the step time measured on this
//! computer for the same family, size and build, and unknown where nothing was measured.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// How many of the latest runs are kept in memory and answered; the file keeps all.
const KEPT: usize = 2000;
/// Runs a measured step time is the median of.
const MEASURED_FROM: usize = 20;

#[derive(Clone, Copy)]
pub(crate) struct TimingBuild<'a> {
    pub(crate) engine: &'a str,
    pub(crate) id: &'a str,
    pub(crate) backend: &'a str,
}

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
    pub(crate) build_id: Option<String>,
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
    pub(crate) load_ms: Option<u64>,
    pub(crate) steps_ms: Option<u64>,
    pub(crate) decode_ms: Option<u64>,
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
    /// Milliseconds of one step; none without a recorded steps time and a step count.
    fn step_ms(&self) -> Option<f64> {
        let steps_ms = self.steps_ms?;
        (self.steps > 0).then(|| steps_ms as f64 / self.steps as f64)
    }

    fn measured_as(
        &self, build: TimingBuild<'_>, family: &str, size: (u32, u32), references: u32,
    ) -> bool {
        self.family == family
            && self.engine == build.engine
            && self.build_id.as_deref() == Some(build.id)
            && self.backend.as_deref() == Some(build.backend)
            && (self.width, self.height) == size
            && self.references == references
            && !self.tuned
            && self.steps_ms.is_some_and(|ms| ms > 0)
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
    pub(crate) fn open(root: &Path, recorded_build: impl for<'a> Fn(&str, &'a str, Option<&'a Map<String, Value>>) -> Option<&'a str>) -> Self {
        let path = root.join("runs.jsonl");
        let (mut lines, mut unreadable, mut read_error) = (Vec::new(), 0, None);
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                for (n, row) in text.lines().enumerate().filter(|(_, row)| !row.trim().is_empty()) {
                    match serde_json::from_str::<Run>(row) {
                        Ok(mut run) => {
                            if run.build_id.is_none() {
                                run.build_id = recorded_build(&run.engine, &run.engine_version, run.settings.as_object())
                                    .map(str::to_owned);
                            }
                            lines.push(run);
                        }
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
    pub(crate) fn seconds(
        &self, build: TimingBuild<'_>, family: &str, size: (u32, u32), references: u32, steps: u32,
    ) -> Option<f32> {
        let lines = self.held();
        let (step_samples, decode_samples) = lines.iter().rev()
            .filter(|run| run.measured_as(build, family, size, references))
            .filter_map(|run| Some((run.step_ms()?, run.decode_ms? as f64)))
            .take(MEASURED_FROM)
            .unzip();
        let step_ms = median(step_samples)?;
        let decode_ms = median(decode_samples)?;
        Some(((step_ms * steps as f64 + decode_ms) / 1000.0) as f32)
    }

    /// Keep the lock only while filtering the bounded in-memory tail; no JSON summaries on the planning path.
    pub(crate) fn batch_samples(&self, profile: &str) -> Vec<Run> {
        self.held().iter().rev().filter(|run| run.settings.get("batch_profile").and_then(Value::as_str) == Some(profile))
            .cloned().collect()
    }

    /// The latest runs, oldest first, of one model or of all, and what they add up to by model, build and size.
    pub(crate) fn read(&self, model: Option<&str>, last: usize) -> Value {
        let lines = self.held();
        let picked: Vec<&Run> = lines.iter().filter(|run| model.is_none_or(|model| run.model == model)).collect();
        let from = picked.len().saturating_sub(last);
        let mut groups: BTreeMap<_, Vec<&Run>> = BTreeMap::new();
        for run in &picked {
            groups.entry((
                run.model.as_str(), run.quant.as_deref().unwrap_or_default(), run.backend.as_deref().unwrap_or_default(),
                run.build_id.as_deref(), run.width, run.height,
            )).or_default().push(run);
        }
        let summary: Vec<Value> = groups
            .into_iter()
            .map(|((model, quant, backend, engine_version, width, height), runs)| {
                let medians = |value: &dyn Fn(&Run) -> Option<f64>| median(runs.iter().filter_map(|run| value(run)).collect());
                json!({
                    "model": model,
                    "quant": (!quant.is_empty()).then_some(quant),
                    "backend": backend,
                    "engine_version": engine_version,
                    "width": width,
                    "height": height,
                    "runs": runs.len(),
                    "median_step_ms": medians(&|run| run.step_ms()),
                    "median_steps_ms": medians(&|run| run.steps_ms.map(|ms| ms as f64)),
                    "median_load_ms": medians(&|run| run.load_ms.map(|ms| ms as f64)),
                    "median_decode_ms": medians(&|run| run.decode_ms.map(|ms| ms as f64)),
                    "median_peak_vram_bytes": medians(&|run| run.peak_vram_bytes.map(|bytes| bytes as f64)),
                })
            })
            .collect();
        let rows: Vec<_> = picked[from..].iter().map(|run| {
            let mut row = json!(run);
            let mut missing_timings = Vec::new();
            for field in ["load_ms", "steps_ms", "decode_ms"] {
                if row[field].is_null() {
                    // Older clients expect numeric timing fields even for rows written without timings.
                    row[field] = json!(0);
                    missing_timings.push(field);
                }
            }
            if !missing_timings.is_empty() {
                row["missing_timings"] = json!(missing_timings);
            }
            row
        }).collect();
        json!({ "runs": rows, "summary": summary, "unreadable_lines": self.unreadable, "read_error": self.read_error })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILD: TimingBuild<'_> = TimingBuild { engine: "test-adapter", id: "build-a", backend: "cuda12" };

    fn run(steps_ms: u64, steps: u32) -> Run {
        Run {
            family: "f".into(),
            backend: Some("cuda12".into()),
            model: "m".into(),
            width: 768,
            height: 768,
            steps,
            steps_ms: Some(steps_ms),
            decode_ms: Some(300),
            ..Default::default()
        }
    }

    fn timed_run(steps_ms: u64, steps: u32) -> Run {
        Run {
            engine: BUILD.engine.into(),
            build_id: Some(BUILD.id.into()),
            ..run(steps_ms, steps)
        }
    }

    #[test]
    fn a_time_is_unknown_until_a_run_of_the_same_family_size_and_build_was_measured() {
        let runs = Runs::memory();
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 0, 8), None);
        runs.record(timed_run(3000, 8)).unwrap();
        assert_eq!(runs.seconds(TimingBuild { backend: "vulkan", ..BUILD }, "f", (768, 768), 0, 8), None, "another backend");
        assert_eq!(runs.seconds(BUILD, "f", (1024, 768), 0, 8), None, "another size");
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 1, 8), None, "references cost more");
        let mut one = timed_run(4000, 8);
        one.references = 1;
        runs.record(one).unwrap();
        assert!(runs.seconds(BUILD, "f", (768, 768), 1, 8).is_some(), "a run with one reference times another with one");
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 4, 8), None, "four references take longer than one: measured on the card, 3.0 s against 10 s");
        assert_eq!(runs.seconds(BUILD, "g", (768, 768), 0, 8), None, "another family");
        let mut tuned = timed_run(30000, 8);
        tuned.tuned = true;
        runs.record(tuned).unwrap();
        let seconds = runs.seconds(BUILD, "f", (768, 768), 0, 16).unwrap();
        assert!((seconds - 6.3).abs() < 1e-3, "16 steps of 375 ms and a decode of 300 ms: {seconds}");
    }

    #[test]
    fn the_median_of_the_latest_runs_answers_and_one_slow_run_does_not_move_it() {
        let runs = Runs::memory();
        for ms in [800, 800, 800, 800, 9000] {
            runs.record(timed_run(ms, 8)).unwrap();
        }
        let seconds = runs.seconds(BUILD, "f", (768, 768), 0, 10).unwrap();
        assert!((seconds - 1.3).abs() < 1e-3, "{seconds}");
    }

    #[test]
    fn incomplete_runs_do_not_displace_complete_eta_samples() {
        let runs = Runs::memory();
        runs.record(Run { decode_ms: Some(0), ..timed_run(1000, 10) }).unwrap();
        for _ in 0..MEASURED_FROM {
            runs.record(Run { decode_ms: None, ..timed_run(9000, 10) }).unwrap();
            runs.record(timed_run(9000, 0)).unwrap();
        }
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 0, 10), Some(1.0));
    }

    #[test]
    fn only_the_same_engine_and_build_supply_timing_samples() {
        let runs = Runs::memory();
        runs.record(Run { build_id: None, engine_version: BUILD.id.into(), ..timed_run(9000, 10) }).unwrap();
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 0, 10), None);
        assert!(runs.read(None, 1)["runs"][0]["build_id"].is_null());

        runs.record(timed_run(1000, 10)).unwrap();
        assert_eq!(runs.seconds(TimingBuild { engine: "other-adapter", ..BUILD }, "f", (768, 768), 0, 10), None);
        assert_eq!(runs.seconds(TimingBuild { id: "build-b", ..BUILD }, "f", (768, 768), 0, 10), None);
        assert_eq!(runs.seconds(BUILD, "f", (768, 768), 0, 10), Some(1.3));
    }

    #[test]
    fn the_journal_survives_a_restart_and_reads_by_model_with_its_medians() {
        let root = tempfile::tempdir().unwrap();
        let runs = Runs::open(root.path(), |_, _, _| None);
        for ms in [1000, 2000, 3000] {
            runs.record(run(ms, 10)).unwrap();
        }
        let mut other = run(500, 10);
        other.model = "n".into();
        runs.record(other).unwrap();
        std::fs::OpenOptions::new().append(true).open(root.path().join("runs.jsonl")).unwrap().write_all(b"not json\n").unwrap();

        let again = Runs::open(root.path(), |_, _, _| None);
        let answer = again.read(Some("m"), 2);
        assert_eq!(answer["runs"].as_array().unwrap().len(), 2, "the last two of the model");
        assert_eq!(answer["runs"][0]["steps_ms"], 2000);
        assert_eq!(answer["runs"][1]["steps_ms"], 3000);
        assert_eq!(answer["summary"].as_array().unwrap().len(), 1);
        assert_eq!(answer["summary"][0]["median_step_ms"], 200.0);
        assert_eq!(answer["summary"][0]["median_steps_ms"], 2000.0);
        assert_eq!(answer["summary"][0]["runs"], 3);
        assert_eq!(answer["unreadable_lines"], 1);
        assert_eq!(answer["read_error"], Value::Null);
        assert_eq!(again.read(None, 100)["runs"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn installed_builds_on_the_same_backend_stay_separate_from_each_other_and_older_runs() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("runs.jsonl"), concat!(
            r#"{"engine":"test-adapter","engine_version":"shared-display-version","model":"m","backend":"cuda12","width":768,"height":768,"steps":10,"plan_seconds":9}"#, "\n",
        )).unwrap();
        let runs = Runs::open(root.path(), |_, _, _| None);
        for (version, ms) in [("build-a", 1000), ("build-b", 6000)] {
            let mut measured = run(ms, 10);
            measured.engine_version = version.into();
            measured.build_id = Some(version.into());
            runs.record(measured).unwrap();
        }
        for (commit, ms) in [("build-a", 3000), ("build-b", 8000)] {
            let mut measured = run(ms, 10);
            measured.engine = "test-adapter".into();
            measured.engine_version = "shared-display-version".into();
            measured.settings = json!({ "revision": commit });
            runs.record(measured).unwrap();
        }

        let journal_path = root.path().join("runs.jsonl");
        let written = std::fs::read(&journal_path).unwrap();
        let reopened = Runs::open(root.path(), |engine, _, settings| {
            assert_eq!(engine, "test-adapter");
            settings?.get("revision").and_then(Value::as_str)
        });
        let answer = reopened.read(Some("m"), 10);
        assert_eq!(answer["runs"][0]["engine_version"], "shared-display-version");
        assert_eq!(answer["runs"][0]["build_id"], Value::Null);
        assert_eq!(answer["runs"][0]["settings"], Value::Null);
        assert_eq!(answer["runs"][3]["engine_version"], "shared-display-version");
        assert_eq!(answer["runs"][4]["engine_version"], "shared-display-version");
        let summary = answer["summary"].as_array().unwrap();
        assert_eq!(summary.len(), 3);
        assert_eq!(summary[0]["engine_version"], Value::Null);
        for key in ["median_step_ms", "median_steps_ms", "median_load_ms", "median_decode_ms", "median_peak_vram_bytes"] {
            assert_eq!(summary[0][key], Value::Null, "{key}");
        }
        assert_eq!(summary[1]["engine_version"], "build-a");
        assert_eq!(answer["runs"][1]["build_id"], summary[1]["engine_version"]);
        assert_eq!(answer["runs"][3]["build_id"], summary[1]["engine_version"]);
        assert_eq!(summary[1]["median_steps_ms"], 2000.0);
        assert_eq!(summary[2]["engine_version"], "build-b");
        assert_eq!(answer["runs"][2]["build_id"], summary[2]["engine_version"]);
        assert_eq!(answer["runs"][4]["build_id"], summary[2]["engine_version"]);
        assert_eq!(summary[2]["median_steps_ms"], 7000.0);
        assert_eq!(std::fs::read(journal_path).unwrap(), written);
    }

    #[test]
    fn a_line_that_cannot_be_written_is_an_error_and_the_run_stays_in_memory() {
        let root = tempfile::tempdir().unwrap();
        let runs = Runs { path: Some(root.path().join("no-such-folder").join("runs.jsonl")), lines: Mutex::new(Vec::new()), unreadable: 0, read_error: None };
        assert!(runs.record(run(1000, 10)).is_err());
        assert_eq!(runs.read(None, 10)["runs"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn missing_timings_do_not_erase_measured_zeros_before_or_after_restart() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("runs.jsonl"), concat!(
            r#"{"model":"m","backend":"cuda12","width":768,"height":768,"steps":1}"#, "\n",
            r#"{"model":"m","backend":"cuda12","width":768,"height":768,"steps":1,"load_ms":0,"steps_ms":0,"decode_ms":0}"#, "\n",
        )).unwrap();
        let runs = Runs::open(root.path(), |_, _, _| None);
        runs.record(Run { load_ms: Some(2), decode_ms: Some(2), ..run(2, 1) }).unwrap();
        runs.record(Run { model: "zero".into(), load_ms: Some(0), decode_ms: Some(0), ..run(0, 1) }).unwrap();

        let reopened = Runs::open(root.path(), |_, _, _| None);
        for journal in [&runs, &reopened] {
            let answer = journal.read(None, 10);
            let rows = answer["runs"].as_array().unwrap();
            assert_eq!(rows[0]["missing_timings"], json!(["load_ms", "steps_ms", "decode_ms"]));
            for field in ["load_ms", "steps_ms", "decode_ms"] {
                assert_eq!(rows[0][field], 0, "legacy API field {field}");
                assert_eq!(rows[1][field], 0, "historical measurement {field}");
                assert_eq!(rows[2][field], 2, "new measurement {field}");
                assert_eq!(rows[3][field], 0, "new zero measurement {field}");
            }
            for row in &rows[1..] {
                assert!(row.get("missing_timings").is_none());
            }
            let summary = answer["summary"].as_array().unwrap();
            assert_eq!(summary[0]["model"], "m");
            assert_eq!(summary[1]["model"], "zero");
            for field in ["median_load_ms", "median_steps_ms", "median_step_ms", "median_decode_ms"] {
                assert_eq!(summary[0][field], 1.0, "{field}");
                assert_eq!(summary[1][field], 0.0, "{field}");
            }
        }
    }

    #[test]
    fn a_missing_journal_is_empty_and_one_that_cannot_be_read_is_reported() {
        let root = tempfile::tempdir().unwrap();
        let fresh = Runs::open(root.path(), |_, _, _| None).read(None, 10);
        assert_eq!(fresh["read_error"], Value::Null);
        assert_eq!(fresh["unreadable_lines"], 0);
        assert_eq!(fresh["runs"], json!([]));
        assert_eq!(fresh["summary"], json!([]));

        std::fs::write(root.path().join("runs.jsonl"), [0xff, 0xfe, 0xfd, b'\n']).unwrap();
        let broken = Runs::open(root.path(), |_, _, _| None).read(None, 10);
        let why = broken["read_error"].as_str().expect("the read error is in the answer");
        assert!(why.contains("runs.jsonl"), "{why}");
    }
}
