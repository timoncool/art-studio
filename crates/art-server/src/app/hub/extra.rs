//! The fields the report of an image studio needs and the hub's pinned client does not carry yet: the work in
//! megapixel-steps, the card's memory, the class of RAM and where the work ran. They are computed here and
//! added to a report only when the build says the hub knows them (`hub-new-fields`); until then a report leaves
//! exactly as the client made it.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;

/// Whether this build puts the new fields into a report: off until the hub's schema has them (customer point 2).
pub(crate) const SEND_NEW_FIELDS: bool = cfg!(feature = "hub-new-fields");

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub(crate) struct Fields {
    /// The sum of megapixels times steps of the day's work that had the engine to itself, by model set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) work_mp_steps: Option<BTreeMap<String, f64>>,
    /// The memory of the card, whole gigabytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) gpu_vram_gb: Option<u32>,
    /// `8`, `16`, `32` or `64+`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ram_class: Option<&'static str>,
    /// `local`, `cloud` or `mixed`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) run_place: Option<&'static str>,
}

/// The class of the computer's RAM: the largest class it reaches, with the slack drivers and the system take.
pub(crate) fn ram_class(total_bytes: u64) -> Option<&'static str> {
    let gb = total_bytes as f64 / 1_073_741_824.0;
    match gb {
        g if g <= 0.0 => None,
        g if g >= 60.0 => Some("64+"),
        g if g >= 30.0 => Some("32"),
        g if g >= 15.0 => Some("16"),
        _ => Some("8"),
    }
}

pub(crate) fn vram_gb(total_bytes: u64) -> Option<u32> {
    (total_bytes > 0).then(|| (total_bytes as f64 / 1_073_741_824.0).round() as u32)
}

/// Where the work runs by the setting `run_mode`; an unknown value is no answer.
pub(crate) fn run_place(mode: &str) -> Option<&'static str> {
    match mode {
        "local" => Some("local"),
        "cloud" => Some("cloud"),
        "mixed" => Some("mixed"),
        _ => None,
    }
}

static MP_STEPS: Mutex<BTreeMap<String, BTreeMap<String, f64>>> = Mutex::new(BTreeMap::new());

/// Adds the work of one picture, by day and model set: `width x height` pixels and `steps` steps.
pub(crate) fn add_work(day: &str, set: &str, width: u32, height: u32, steps: u32) {
    let megapixels = f64::from(width) * f64::from(height) / 1_000_000.0;
    let mut days = MP_STEPS.lock().unwrap_or_else(|p| p.into_inner());
    *days.entry(day.to_string()).or_default().entry(set.to_string()).or_default() += megapixels * f64::from(steps);
    while days.len() > 14 {
        days.pop_first();
    }
}

/// The fields of a day, with the machine's numbers as the caller measured them.
pub(crate) fn fields(day: &str, vram_total: u64, ram_total: u64, run_mode: &str) -> Fields {
    let work = MP_STEPS
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(day)
        .map(|sets| sets.iter().map(|(set, mp)| (set.clone(), (mp * 100.0).round() / 100.0)).collect::<BTreeMap<_, _>>())
        .filter(|sets| !sets.is_empty());
    Fields { work_mp_steps: work, gpu_vram_gb: vram_gb(vram_total), ram_class: ram_class(ram_total), run_place: run_place(run_mode) }
}

/// The report as it leaves: with the fields when `send` says the hub knows them, otherwise untouched.
pub(crate) fn merged(report: Value, fields: &Fields, send: bool) -> Value {
    if !send {
        return report;
    }
    let (Value::Object(mut report), Ok(Value::Object(extra))) = (report, serde_json::to_value(fields)) else {
        unreachable!("a report and the fields are both objects")
    };
    report.extend(extra);
    Value::Object(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ram_class_is_the_largest_one_the_computer_reaches() {
        let gib = |n: f64| (n * 1_073_741_824.0) as u64;
        assert_eq!(ram_class(0), None);
        assert_eq!(ram_class(gib(7.8)), Some("8"));
        assert_eq!(ram_class(gib(15.7)), Some("16"));
        assert_eq!(ram_class(gib(31.8)), Some("32"));
        assert_eq!(ram_class(gib(63.8)), Some("64+"));
        assert_eq!(ram_class(gib(128.0)), Some("64+"));
    }

    #[test]
    fn the_memory_of_the_card_is_whole_gigabytes() {
        assert_eq!(vram_gb(0), None);
        assert_eq!(vram_gb(25_769_803_776), Some(24));
        assert_eq!(vram_gb((11.99 * 1_073_741_824.0) as u64), Some(12));
    }

    #[test]
    fn the_run_place_is_one_of_three_words() {
        assert_eq!((run_place("local"), run_place("cloud"), run_place("mixed"), run_place("both")), (Some("local"), Some("cloud"), Some("mixed"), None));
    }

    #[test]
    fn work_adds_up_by_day_and_model_set() {
        add_work("2099-01-01", "flux3-klein-q4", 1024, 1024, 20);
        add_work("2099-01-01", "flux3-klein-q4", 512, 512, 10);
        add_work("2099-01-01", "sdxl", 1000, 1000, 2);
        add_work("2099-01-02", "sdxl", 1000, 1000, 1);
        let day = fields("2099-01-01", 0, 0, "local").work_mp_steps.unwrap();
        assert_eq!(day.get("flux3-klein-q4"), Some(&23.59), "1.048576 x 20 + 0.262144 x 10");
        assert_eq!(day.get("sdxl"), Some(&2.0));
        assert_eq!(day.len(), 2);
        assert_eq!(fields("2099-01-02", 0, 0, "x").work_mp_steps.unwrap().get("sdxl"), Some(&1.0));
        assert_eq!(fields("2099-01-03", 0, 0, "x").work_mp_steps, None);
    }

    #[test]
    fn a_report_carries_the_new_fields_only_when_the_build_says_so() {
        let report = serde_json::json!({ "schema": 1, "app": "art", "counts": { "image_done": 3 } });
        let fields = Fields { work_mp_steps: Some(BTreeMap::from([("sdxl".to_string(), 12.5)])), gpu_vram_gb: Some(24), ram_class: Some("32"), run_place: Some("local") };
        assert_eq!(merged(report.clone(), &fields, false), report, "off: exactly what the client made");
        let on = merged(report.clone(), &fields, true);
        assert_eq!((on["work_mp_steps"]["sdxl"].as_f64(), on["gpu_vram_gb"].as_u64(), on["ram_class"].as_str(), on["run_place"].as_str()), (Some(12.5), Some(24), Some("32"), Some("local")));
        assert_eq!(on["counts"], report["counts"], "what the client made stays");
        let empty = merged(report.clone(), &Fields::default(), true);
        assert_eq!(empty, report, "a field with no value is not sent");
    }
}
