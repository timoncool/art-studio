//! What runs on this computer really took: the peak of the card's memory and the time of a step, by model,
//! backend and size. A plan is corrected by them; a model that was never run here has no measure and its plan
//! says so. Measures taken on another driver are kept and marked as possibly out of date.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// A plan may be under the measured peak by this much, and no more.
pub(crate) const PEAK_TOLERANCE: f64 = 0.10;
/// A calibrated time may be off the measured one by this much either way.
pub(crate) const TIME_TOLERANCE: f64 = 0.25;
/// Added to a measured peak before it is planned with.
const PEAK_MARGIN: f64 = 0.05;
const KEPT_PER_SIZE: usize = 5;

/// What the measures of one model are told apart by.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Key {
    pub(crate) engine: String,
    pub(crate) set: String,
    /// The length of the set's files together: another quantization of the same model is another measure.
    #[serde(default)]
    pub(crate) files_bytes: u64,
    pub(crate) backend: String,
    /// The weights lay on the card whole (`false`) or partly outside it (`true`): the two have different times.
    pub(crate) offload: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct PhasePeaks {
    pub(crate) pre_decode_peak_bytes: Option<u64>,
    pub(crate) decode_peak_bytes: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Sample {
    pub(crate) pixels: u64,
    pub(crate) steps: u32,
    pub(crate) step_ms: f64,
    pub(crate) decode_ms: u64,
    pub(crate) load_ms: u64,
    pub(crate) peak_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) phase_peaks: Option<PhasePeaks>,
    /// The card's memory the plan of this run named; the peak above it is what a plan does not see.
    #[serde(default)]
    pub(crate) planned_bytes: Option<u64>,
    /// The run came right after the model was loaded: its first steps also warm the card up.
    #[serde(default)]
    pub(crate) cold: bool,
    /// For a cold run: the milliseconds of a step after the first, the card warmed up. None for a run of one
    /// step and for an engine that does not report its steps.
    #[serde(default)]
    pub(crate) warm_step_ms: Option<f64>,
    /// Unix seconds.
    pub(crate) at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Entry {
    #[serde(flatten)]
    pub(crate) key: Key,
    /// The driver the samples were taken on.
    pub(crate) driver: Option<String>,
    /// True once the three sizes of a calibration were run, as against measures picked up from ordinary work.
    #[serde(default)]
    pub(crate) calibrated: bool,
    pub(crate) samples: Vec<Sample>,
    /// Decode samples publish a new curve only after every run of the calibration measured a peak.
    #[serde(default)]
    decode_peaks_applied: bool,
    /// Older peak observations kept apart so an incomplete memory update can still replace the timings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retained_peaks: Option<RetainedPeaks>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct RetainedPeaks {
    driver: Option<String>,
    samples: Vec<Sample>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Document {
    entries: Vec<Entry>,
}

pub(crate) struct Calibration {
    file: Option<PathBuf>,
    document: Mutex<Document>,
}

/// A planned time from measures and whether the runs it came from started as the planned one will.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Timed {
    pub(crate) seconds: f32,
    pub(crate) alike: bool,
}

/// The seconds of `steps` steps and the decoding at `pixels` from runs given as (pixels, step ms, decode ms),
/// each size the mean of its runs.
fn timed(runs: &[(u64, f64, u64)], pixels: u64, steps: u32) -> Option<f32> {
    let mut sums: Vec<(u64, f64, f64, u32)> = Vec::new();
    for (size, step, decode) in runs {
        match sums.iter_mut().find(|(known, _, _, _)| known == size) {
            Some((_, steps_sum, decode_sum, count)) => {
                *steps_sum += step;
                *decode_sum += *decode as f64;
                *count += 1;
            }
            None => sums.push((*size, *step, *decode as f64, 1)),
        }
    }
    let step = at_size(&sums.iter().map(|(size, sum, _, count)| (*size, sum / *count as f64)).collect::<Vec<_>>(), pixels)?;
    let decode = at_size(&sums.iter().map(|(size, _, sum, count)| (*size, sum / *count as f64)).collect::<Vec<_>>(), pixels)?;
    Some(((step * steps as f64 + decode) / 1000.0) as f32)
}

/// A measure for a size: the size itself was run, or it lies on the line through the sizes that were.
fn at_size(points: &[(u64, f64)], pixels: u64) -> Option<f64> {
    let mut sizes: Vec<(u64, f64)> = Vec::new();
    for (size, value) in points {
        match sizes.iter_mut().find(|(known, _)| known == size) {
            Some((_, kept)) => *kept = kept.max(*value),
            None => sizes.push((*size, *value)),
        }
    }
    if let Some((_, value)) = sizes.iter().find(|(size, _)| *size == pixels) {
        return Some(*value);
    }
    if sizes.len() < 2 {
        return None;
    }
    sizes.sort_by_key(|(size, _)| *size);
    let (below, above) = match sizes.iter().position(|(size, _)| *size > pixels) {
        Some(0) => (sizes[0], sizes[1]),
        Some(at) => (sizes[at - 1], sizes[at]),
        None => (sizes[sizes.len() - 2], sizes[sizes.len() - 1]),
    };
    let slope = (above.1 - below.1) / (above.0 - below.0) as f64;
    Some((below.1 + slope * (pixels as f64 - below.0 as f64)).max(0.0))
}

impl Entry {
    fn calibrated_peaks(&self) -> impl Iterator<Item = (&Sample, u64)> {
        let (samples, retained) = match &self.retained_peaks {
            Some(kept) => (kept.samples.as_slice(), true),
            None if self.decode_peaks_applied => (self.samples.as_slice(), false),
            None => (&[][..], false),
        };
        samples.iter().filter_map(move |sample| {
            let peak = match sample.phase_peaks {
                Some(phase) => phase.decode_peak_bytes,
                None if retained => sample.peak_bytes,
                None => None,
            };
            Some((sample, peak?))
        })
    }

    fn ordinary_peaks(&self) -> impl Iterator<Item = (&Sample, u64)> {
        self.samples.iter().filter(|sample| sample.phase_peaks.is_none()).filter_map(|sample| Some((sample, sample.peak_bytes?)))
    }

    /// The peak of the card's memory to plan with at `pixels`: the measured one and 5 %.
    pub(crate) fn peak_bytes(&self, pixels: u64) -> Option<u64> {
        let decode = self.calibrated_peaks().map(|(sample, peak)| (sample.pixels, peak as f64)).collect::<Vec<_>>();
        let ordinary = self.ordinary_peaks().map(|(sample, peak)| (sample.pixels, peak as f64)).collect::<Vec<_>>();
        [&decode, &ordinary].into_iter()
            .filter_map(|points| at_size(points, pixels))
            .map(|peak| (peak * (1.0 + PEAK_MARGIN)) as u64)
            .max()
    }

    /// How far the measured peaks went over their plans, with 5 %: a run whose weights are fitted to the card's
    /// budget peaks at the budget and this, whatever the budget was. None when no run went over.
    pub(crate) fn overrun_bytes(&self) -> Option<u64> {
        let over = self.calibrated_peaks().chain(self.ordinary_peaks())
            .filter_map(|(sample, peak)| Some(peak.saturating_sub(sample.planned_bytes?)))
            .max()
            .filter(|over| *over > 0)?;
        Some((over as f64 * (1.0 + PEAK_MARGIN)) as u64)
    }

    pub(crate) fn stale(&self, driver: Option<&str>) -> bool {
        self.driver.as_deref() != driver || self.retained_peaks.as_ref().is_some_and(|kept| kept.driver.as_deref() != driver)
    }

    /// The seconds of a picture of `pixels` in `steps` steps once the model is loaded.
    /// `cold`: the run will load the model first. The runs that started as the planned one will give the time
    /// where they can answer that size (a warm plan also takes the steps after the first of a cold run);
    /// otherwise every run does, and the answer says so.
    pub(crate) fn seconds(&self, pixels: u64, steps: u32, cold: bool) -> Option<Timed> {
        let alike: Vec<(u64, f64, u64)> = self
            .samples
            .iter()
            .filter_map(|sample| match (cold, sample.cold) {
                (true, true) | (false, false) => Some((sample.pixels, sample.step_ms, sample.decode_ms)),
                (false, true) => sample.warm_step_ms.map(|step| (sample.pixels, step, sample.decode_ms)),
                (true, false) => None,
            })
            .collect();
        if let Some(seconds) = timed(&alike, pixels, steps) {
            return Some(Timed { seconds, alike: true });
        }
        let all: Vec<(u64, f64, u64)> = self.samples.iter().map(|sample| (sample.pixels, sample.step_ms, sample.decode_ms)).collect();
        timed(&all, pixels, steps).map(|seconds| Timed { seconds, alike: false })
    }
}

/// Whether a plan of `planned` bytes did not understate the `measured` peak beyond the tolerance.
pub(crate) fn peak_within(planned: u64, measured: u64) -> bool {
    measured as f64 <= planned as f64 * (1.0 + PEAK_TOLERANCE)
}

/// Whether the `measured` seconds are within the tolerance of the `planned` ones.
pub(crate) fn time_within(planned: f32, measured: f32) -> bool {
    planned > 0.0 && ((measured - planned).abs() as f64) <= planned as f64 * TIME_TOLERANCE
}

impl Calibration {
    pub(crate) fn open(file: &Path) -> Self {
        let unkept = |document: Document| Calibration { file: None, document: Mutex::new(document) };
        let document = match std::fs::read_to_string(file) {
            Ok(text) => match serde_json::from_str(&text) {
                Ok(document) => document,
                Err(error) => {
                    // a record that does not parse is never written over
                    let aside = file.with_extension(format!("json.broken-{}", crate::platform::time::unix_seconds()));
                    if let Err(moved) = std::fs::rename(file, &aside) {
                        tracing::error!("[ERROR] {}: {error}; it cannot be moved aside ({moved}): the measures of this session are not written", file.display());
                        return unkept(Document::default());
                    }
                    tracing::error!("[ERROR] {}: {error}; kept as {}, the measures start empty", file.display(), aside.display());
                    Document::default()
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Document::default(),
            Err(error) => {
                tracing::error!("[ERROR] {}: {error}; the measures of earlier runs are not used and those of this session are not written over it", file.display());
                return unkept(Document::default());
            }
        };
        Calibration { file: Some(file.to_path_buf()), document: Mutex::new(document) }
    }

    /// Measures that live as long as the value: for engines without a data folder.
    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        Calibration { file: None, document: Mutex::new(Document::default()) }
    }

    fn document(&self) -> std::sync::MutexGuard<'_, Document> {
        self.document.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn save(&self, document: &Document) {
        let Some(file) = &self.file else { return };
        let written = (|| -> std::io::Result<()> {
            if let Some(folder) = file.parent() {
                std::fs::create_dir_all(folder)?;
            }
            let tmp = file.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(document).map_err(std::io::Error::other)?)?;
            std::fs::rename(&tmp, file)
        })();
        if let Err(error) = written {
            tracing::error!("[ERROR] {}: {error}; the measure of this run is kept until the program ends", file.display());
        }
    }

    pub(crate) fn entry(&self, key: &Key) -> Option<Entry> {
        self.document().entries.iter().find(|entry| &entry.key == key).cloned()
    }

    pub(crate) fn entries(&self) -> Vec<Entry> {
        self.document().entries.clone()
    }

    /// Adds a measure. Samples of another driver are dropped first: what a new driver takes replaces them.
    pub(crate) fn record(&self, key: &Key, driver: Option<&str>, sample: Sample) {
        let mut document = self.document();
        let at = match document.entries.iter().position(|entry| &entry.key == key) {
            Some(at) => at,
            None => {
                document.entries.push(Entry { key: key.clone(), driver: driver.map(str::to_string), calibrated: false, samples: Vec::new(), decode_peaks_applied: false, retained_peaks: None });
                document.entries.len() - 1
            }
        };
        let entry = &mut document.entries[at];
        if entry.driver.as_deref() != driver {
            entry.samples.clear();
            entry.decode_peaks_applied = false;
            entry.retained_peaks = None;
            entry.calibrated = false;
            entry.driver = driver.map(str::to_string);
        }
        entry.samples.push(sample);
        let ordinary_at_size = |kept: &&Sample| kept.pixels == sample.pixels && kept.phase_peaks.is_none();
        let of_size = entry.samples.iter().filter(ordinary_at_size).count();
        if of_size > KEPT_PER_SIZE {
            let oldest = entry.samples.iter().position(|kept| ordinary_at_size(&kept)).expect("an ordinary run was added above");
            entry.samples.remove(oldest);
        }
        self.save(&document);
    }

    pub(crate) fn replace_calibrated(&self, keys: &[Key; 2], driver: Option<&str>, runs: &[(bool, Sample)]) -> bool {
        let mut document = self.document();
        let peaks_measured = runs.iter().all(|(_, sample)| sample.phase_peaks.and_then(|phase| phase.decode_peak_bytes).is_some());
        for key in keys {
            let mut samples: Vec<_> = runs.iter().filter(|(offloaded, _)| *offloaded == key.offload).map(|(_, sample)| *sample).collect();
            if samples.is_empty() {
                continue;
            }
            let previous = document.entries.iter().position(|entry| &entry.key == key).map(|at| document.entries.remove(at));
            let mut retained_peaks = None;
            if let Some(mut previous) = previous {
                if !peaks_measured && previous.calibrated {
                    retained_peaks = previous.retained_peaks.take().or_else(|| {
                        let samples: Vec<Sample> = if previous.samples.iter().all(|sample| sample.phase_peaks.is_none()) {
                            previous.ordinary_peaks().map(|(sample, _)| *sample).collect()
                        } else {
                            previous.calibrated_peaks().map(|(sample, _)| *sample).collect()
                        };
                        (!samples.is_empty()).then_some(RetainedPeaks { driver: previous.driver.clone(), samples })
                    });
                }
                if previous.driver.as_deref() == driver {
                    samples.extend(previous.samples.into_iter().filter(|sample| sample.phase_peaks.is_none()));
                }
            }
            document.entries.push(Entry {
                key: key.clone(), driver: driver.map(str::to_string), calibrated: true, samples,
                decode_peaks_applied: peaks_measured, retained_peaks,
            });
        }
        self.save(&document);
        peaks_measured
    }

    #[cfg(test)]
    pub(crate) fn mark_calibrated(&self, key: &Key) {
        let mut document = self.document();
        if let Some(entry) = document.entries.iter_mut().find(|entry| &entry.key == key) {
            entry.calibrated = true;
            self.save(&document);
        }
    }

    #[cfg(test)]
    pub(crate) fn forget(&self, key: &Key) {
        let mut document = self.document();
        document.entries.retain(|entry| &entry.key != key);
        self.save(&document);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1 << 20;

    fn key() -> Key {
        Key { engine: "sdcpp".into(), set: "klein".into(), files_bytes: 7 << 30, backend: "cuda12".into(), offload: false }
    }

    fn sample(side: u64, step_ms: f64, peak_mib: u64) -> Sample {
        Sample { pixels: side * side, steps: 4, step_ms, decode_ms: side, load_ms: 3000, peak_bytes: Some(peak_mib * MIB), phase_peaks: None, planned_bytes: None, cold: false, warm_step_ms: None, at: 1 }
    }

    fn rounded(timed: Option<Timed>) -> Option<(f32, bool)> {
        timed.map(|timed| (timed.seconds.round(), timed.alike))
    }

    #[test]
    fn a_plan_takes_its_time_from_runs_that_start_as_it_will() {
        let entry = |samples: Vec<Sample>| Entry { key: key(), driver: None, calibrated: false, samples, decode_peaks_applied: false, retained_peaks: None };
        let cold = Sample { cold: true, ..sample(768, 1400.0, 2600) };
        assert_eq!(rounded(entry(vec![cold]).seconds(768 * 768, 4, false)), Some((6.0, false)), "4 cold steps of 1.4 s and 0.8 s decoding, from a run that started otherwise");
        let both = entry(vec![cold, sample(768, 400.0, 2600)]);
        assert_eq!(rounded(both.seconds(768 * 768, 4, false)), Some((2.0, true)), "the warm run alone: 4 steps of 0.4 s and 0.8 s");
        assert_eq!(rounded(both.seconds(768 * 768, 4, true)), Some((6.0, true)), "a picture that loads the model first starts cold");
        assert_eq!(entry(vec![Sample { planned_bytes: Some(2200 * MIB), ..cold }]).overrun_bytes(), Some((400.0 * MIB as f64 * 1.05) as u64));
    }

    #[test]
    fn the_steps_after_the_first_of_a_cold_run_plan_a_warm_picture() {
        let entry = |samples: Vec<Sample>| Entry { key: key(), driver: None, calibrated: false, samples, decode_peaks_applied: false, retained_peaks: None };
        let cold = Sample { cold: true, warm_step_ms: Some(400.0), ..sample(768, 1400.0, 2600) };
        assert_eq!(rounded(entry(vec![cold]).seconds(768 * 768, 4, false)), Some((2.0, true)), "4 warm steps of 0.4 s and 0.8 s decoding");
        assert_eq!(rounded(entry(vec![cold]).seconds(768 * 768, 4, true)), Some((6.0, true)), "the next cold picture keeps the cold time");
    }

    #[test]
    fn runs_that_cannot_answer_the_size_give_way_to_every_run() {
        let entry = |samples: Vec<Sample>| Entry { key: key(), driver: None, calibrated: false, samples, decode_peaks_applied: false, retained_peaks: None };
        // a calibration of a model that was not loaded: the first size loads it, the others run warm
        let calibrated = entry(vec![Sample { cold: true, ..sample(512, 900.0, 2000) }, sample(768, 300.0, 2600), sample(1024, 500.0, 3400)]);
        assert_eq!(rounded(calibrated.seconds(1024 * 1024, 4, true)), Some((3.0, false)), "a cold plan at 1024² takes the warm 1024² run: 4 steps of 0.5 s and 1 s decoding");
        assert_eq!(rounded(calibrated.seconds(512 * 512, 4, true)), Some((4.0, true)), "at 512² the cold run answers");
        let one_cold = entry(vec![Sample { cold: true, ..sample(768, 1400.0, 2600) }]);
        assert_eq!(rounded(one_cold.seconds(768 * 768, 4, true)), Some((6.0, true)));
        assert_eq!(rounded(one_cold.seconds(1024 * 1024, 4, true)), None, "one size says nothing about another");
        let two_sizes = entry(vec![Sample { cold: true, ..sample(768, 1400.0, 2600) }, sample(512, 200.0, 2000), sample(1024, 500.0, 3400)]);
        assert_eq!(rounded(two_sizes.seconds(1024 * 1024, 4, true)).map(|(_, alike)| alike), Some(false), "a cold run at 768² and a cold plan at 1024²");
    }

    #[test]
    fn a_model_never_run_here_has_no_measure() {
        let store = Calibration::in_memory();
        assert!(store.entry(&key()).is_none());
        store.record(&key(), Some("581.29"), sample(512, 200.0, 6000));
        let entry = store.entry(&key()).unwrap();
        assert_eq!(entry.peak_bytes(1024 * 1024), None, "one size says nothing about another");
        assert_eq!(entry.seconds(1024 * 1024, 4, false), None);
        assert!(entry.peak_bytes(512 * 512).is_some());
    }

    #[test]
    fn the_planned_peak_is_the_measured_one_and_five_percent() {
        let store = Calibration::in_memory();
        store.record(&key(), None, sample(1024, 400.0, 8000));
        store.record(&key(), None, sample(1024, 400.0, 8200));
        let entry = store.entry(&key()).unwrap();
        assert_eq!(entry.peak_bytes(1024 * 1024), Some((8200.0 * MIB as f64 * 1.05) as u64), "the highest of the runs at this size");
    }

    #[test]
    fn partial_decode_readings_survive_reopening_without_changing_the_plan() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("calibration.json");
        let store = Calibration::open(&file);
        let keys = [key(), Key { offload: true, ..key() }];
        let runs = [(512, Some(6000 * MIB)), (768, Some(7250 * MIB)), (1024, None)].map(|(side, decode_peak_bytes)| {
            (false, Sample {
                phase_peaks: Some(PhasePeaks { pre_decode_peak_bytes: Some(12000 * MIB), decode_peak_bytes }),
                ..sample(side, 200.0, 12000)
            })
        });
        assert!(!store.replace_calibrated(&keys, None, &runs));

        let entry = Calibration::open(&file).entry(&keys[0]).unwrap();
        assert_eq!(entry.samples, runs.map(|(_, sample)| sample));
        assert!(entry.seconds(1024 * 1024, 4, false).is_some());
        for side in [512, 640, 768, 1024] {
            assert_eq!(entry.peak_bytes(side * side), None, "partial peaks must not change the plan at {side}");
        }
    }

    #[test]
    fn offload_calibration_keeps_learning_overruns_when_decode_cannot_be_measured() {
        let store = Calibration::in_memory();
        let keys = [key(), Key { offload: true, ..key() }];
        let offload = &keys[1];
        let ordinary = Sample { planned_bytes: Some(8000 * MIB), ..sample(512, 100.0, 8500) };
        store.record(offload, None, ordinary);
        let unmeasured = Sample {
            phase_peaks: Some(PhasePeaks { pre_decode_peak_bytes: Some(14000 * MIB), decode_peak_bytes: None }),
            peak_bytes: Some(14000 * MIB),
            ..ordinary
        };
        assert!(!store.replace_calibrated(&keys, None, &[(true, unmeasured)]));
        let first = store.entry(offload).unwrap();
        assert_eq!(first.peak_bytes(512 * 512), Some(8925 * MIB), "the ordinary run still counts, not the calibration's loading peak");
        assert_eq!(first.overrun_bytes(), Some(525 * MIB));

        let higher = Sample { peak_bytes: Some(8800 * MIB), ..ordinary };
        store.record(offload, None, higher);
        let retry = Sample { decode_ms: ordinary.decode_ms + 3000, ..unmeasured };
        assert!(!store.replace_calibrated(&keys, None, &[(true, retry)]));
        let refreshed = store.entry(offload).unwrap();
        assert_eq!(refreshed.overrun_bytes(), Some(840 * MIB));
        assert!(refreshed.seconds(512 * 512, 4, false).unwrap().seconds > first.seconds(512 * 512, 4, false).unwrap().seconds);
    }

    #[test]
    fn three_sizes_give_the_sizes_between_and_beyond() {
        let store = Calibration::in_memory();
        for (side, step, peak) in [(512, 100.0, 6000), (768, 225.0, 7250), (1024, 400.0, 9000)] {
            store.record(&key(), None, sample(side, step, peak));
        }
        assert!(!store.entry(&key()).unwrap().calibrated, "measures picked up from ordinary work are not a calibration");
        store.mark_calibrated(&key());
        let entry = store.entry(&key()).unwrap();
        assert!(entry.calibrated);
        let between = entry.peak_bytes(640 * 640).unwrap();
        assert!(between > 6000 * MIB && between < (7250.0 * 1.05 * MIB as f64) as u64, "{between}");
        let beyond = entry.peak_bytes(1536 * 1536).unwrap();
        assert!(beyond > (9000.0 * 1.05 * MIB as f64) as u64, "a larger picture is planned above the largest measured");
        let seconds = entry.seconds(1024 * 1024, 20, false).unwrap().seconds;
        assert!((seconds - (0.4 * 20.0 + 1.024)).abs() < 0.001, "{seconds}");
    }

    #[test]
    fn a_new_driver_replaces_the_measures_of_the_old_one() {
        let store = Calibration::in_memory();
        store.record(&key(), Some("566.14"), sample(512, 100.0, 6000));
        store.mark_calibrated(&key());
        store.record(&key(), Some("581.29"), sample(1024, 400.0, 9000));
        let entry = store.entry(&key()).unwrap();
        assert_eq!((entry.samples.len(), entry.calibrated, entry.driver.as_deref()), (1, false, Some("581.29")));
    }

    #[test]
    fn only_the_last_runs_of_a_size_are_kept() {
        let store = Calibration::in_memory();
        for run in 0..8 {
            store.record(&key(), None, Sample { at: run, ..sample(512, 100.0, 6000) });
        }
        let kept: Vec<u64> = store.entry(&key()).unwrap().samples.iter().map(|sample| sample.at).collect();
        assert_eq!(kept, [3, 4, 5, 6, 7]);
    }

    #[test]
    fn the_tolerances_of_the_spec() {
        assert!(peak_within(10_000, 11_000), "the peak may be 10 % over the plan");
        assert!(!peak_within(10_000, 11_001));
        assert!(peak_within(10_000, 4_000), "a plan above the peak is not an understatement");
        assert!(time_within(100.0, 125.0) && time_within(100.0, 75.0));
        assert!(!time_within(100.0, 126.0) && !time_within(100.0, 74.0));
        assert!(!time_within(0.0, 1.0));
    }

    #[test]
    fn the_measures_outlive_the_program() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("data").join("calibration.json");
        Calibration::open(&file).record(&key(), Some("581.29"), sample(512, 100.0, 6000));
        let again = Calibration::open(&file);
        assert_eq!(again.entries().len(), 1);
        let entry = again.entry(&key()).unwrap();
        assert_eq!(entry.samples[0].phase_peaks, None);
        assert_eq!(entry.peak_bytes(512 * 512), Some(6300 * MIB));
        again.forget(&key());
        assert!(Calibration::open(&file).entries().is_empty());
        std::fs::write(&file, "not json").unwrap();
        let fresh = Calibration::open(&file);
        assert!(fresh.entries().is_empty(), "an unreadable record is not trusted");
        fresh.record(&key(), Some("581.29"), sample(512, 100.0, 6000));
        let kept: Vec<_> = std::fs::read_dir(file.parent().unwrap()).unwrap().map(|entry| entry.unwrap().path()).filter(|path| path.to_string_lossy().contains(".broken-")).collect();
        assert_eq!(kept.len(), 1, "the broken record is kept beside the new one");
        assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), "not json");
        assert_eq!(Calibration::open(&file).entries().len(), 1);
    }
}
