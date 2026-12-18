//! What stops a picture for lack of memory, as data: which memory is short and when, and the ways out a
//! person can take with one click. Nothing here changes a picture by itself: a smaller size, a smaller
//! quantization and decoding in tiles are only ever offered.

use art_engine_api::{Family, Fit, MemoryBudget, Plan, Request, Stage};
use serde::Serialize;
use serde_json::Value;

use super::rules::{Mode, Rules};

/// The slot of the settings that names the quantization a person chose for a family of the catalogue.
pub(crate) fn quant_slot(family: &str) -> String {
    format!("{QUANT_SLOT}{family}")
}

pub(crate) const QUANT_SLOT: &str = "quant.";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Setting {
    pub(crate) key: String,
    pub(crate) value: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Size {
    pub(crate) width: u32,
    pub(crate) height: u32,
}

/// A smaller quantization of the model, as the catalogue of families names it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Quant {
    pub(crate) family: String,
    pub(crate) quant: String,
    pub(crate) bytes: u64,
    pub(crate) installed: bool,
}

/// A raw setting of the family's engine, by its key.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Raw {
    pub(crate) key: String,
    pub(crate) value: Value,
}

/// One way out. `kind` says which field carries what the click does: `weights_to_ram`
/// changes a setting, `smaller_size` a size, `smaller_quant` a quantization, `tiled_decode` a raw setting.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Exit {
    pub(crate) kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) setting: Option<Setting>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) size: Option<Size>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) quant: Option<Quant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) raw: Option<Raw>,
    /// The seconds of a picture after the exit, where a run on this computer has measured them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) seconds: Option<f32>,
    pub(crate) text: String,
}

impl Exit {
    fn new(kind: &'static str, text: String) -> Self {
        Exit { kind, setting: None, size: None, quant: None, raw: None, seconds: None, text }
    }

    fn ram(seconds: Option<f32>) -> Self {
        Exit { setting: Some(Setting { key: "memory_mode".into(), value: Mode::Ram.name().into() }), seconds, ..Exit::new("weights_to_ram", t!("memory-exit-ram")) }
    }

    pub(crate) fn size(width: u32, height: u32) -> Self {
        Exit { size: Some(Size { width, height }), ..Exit::new("smaller_size", t!("memory-exit-size", width = width.to_string(), height = height.to_string())) }
    }

    /// The click chooses the quantization for the family (`setting`) and downloads it where it is not on disk.
    pub(crate) fn quant(quant: Quant) -> Self {
        let text = t!("memory-exit-quant", quant = quant.quant.clone(), size = gigabytes(quant.bytes));
        let setting = Setting { key: quant_slot(&quant.family), value: quant.quant.clone() };
        Exit { setting: Some(setting), quant: Some(quant), ..Exit::new("smaller_quant", text) }
    }

    pub(crate) fn tiles(key: &str) -> Self {
        Exit { raw: Some(Raw { key: key.to_string(), value: Value::Bool(true) }), ..Exit::new("tiled_decode", t!("memory-exit-tiles")) }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Problem {
    /// `model_larger_than_card`, `memory_short`, `work_memory` or `out_of_memory`.
    pub(crate) code: &'static str,
    pub(crate) blocks: bool,
    /// `card` or `ram`.
    pub(crate) memory: &'static str,
    /// `loading`, `drawing` or `decoding`.
    pub(crate) when: &'static str,
    pub(crate) needed_bytes: u64,
    pub(crate) budget_bytes: u64,
    pub(crate) text: String,
    pub(crate) exits: Vec<Exit>,
}

pub(crate) fn gigabytes(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / (1u64 << 30) as f64)
}

/// The family's raw setting that turns decoding in tiles on: the one every adapter names `tiled_decode`.
pub(crate) const TILED_DECODE: &str = "tiled_decode";

/// The family describes decoding in tiles as a setting of its own.
pub(crate) fn tiles_offered(family: &Family) -> bool {
    family.caps.tiled_decode && family.params.iter().any(|param| param.key == TILED_DECODE)
}

fn tiles_exit(family: &Family, request: &Request) -> Option<Exit> {
    let already = request.raw.get(TILED_DECODE).and_then(Value::as_bool) == Some(true);
    (tiles_offered(family) && !already).then(|| Exit::tiles(TILED_DECODE))
}

/// The share of each side the smaller sizes are tried at, largest first: 2048 becomes 1536 before 1024.
const SMALLER: [f64; 6] = [0.875, 0.75, 0.625, 0.5, 0.375, 0.25];

/// The largest smaller size of the request's proportion that `fits`.
pub(crate) fn smaller_size(family: &Family, request: &Request, fits: &dyn Fn(u32, u32) -> bool) -> Option<Exit> {
    let mut tried = (request.width, request.height);
    for share in SMALLER {
        let (width, height) = family.size.nearest((request.width as f64 * share).round() as u32, (request.height as f64 * share).round() as u32);
        if (width, height) == tried || (width as u64 * height as u64) >= (request.width as u64 * request.height as u64) {
            continue;
        }
        tried = (width, height);
        if fits(width, height) {
            return Some(Exit::size(width, height));
        }
    }
    None
}

/// What a plan of the engine means under the rules. `planned(width, height, budget)` asks the engine again for
/// another size or budget; `offload_seconds` is the measured time of a picture with weights off the card.
pub(crate) struct Asked<'a> {
    pub(crate) family: &'a Family,
    pub(crate) request: &'a Request,
    pub(crate) budget: MemoryBudget,
    pub(crate) rules: &'a Rules,
    pub(crate) planned: &'a dyn Fn(u32, u32, &MemoryBudget) -> Option<Plan>,
    pub(crate) offload_seconds: Option<f32>,
}

fn allowed(fit: Fit, mode: Mode) -> bool {
    match fit {
        Fit::Fits => true,
        Fit::WithOffload => mode == Mode::Ram,
        Fit::DoesNotFit => false,
    }
}

/// The problems of a plan before the launch; empty when the picture is made as asked.
pub(crate) fn before_launch(plan: &Plan, asked: &Asked<'_>) -> Vec<Problem> {
    let Asked { family, request, budget, rules, planned, offload_seconds } = asked;
    if allowed(plan.fit, rules.mode) {
        return Vec::new();
    }
    let on_card = budget.vram_bytes.is_some();
    let card = budget.vram_bytes.unwrap_or(0);
    let fits_at = |width: u32, height: u32| planned(width, height, budget).is_some_and(|plan| allowed(plan.fit, rules.mode));
    let mut exits = Vec::new();
    let problem = if plan.fit == Fit::WithOffload {
        exits.push(Exit::ram(*offload_seconds));
        exits.extend(smaller_size(family, request, &fits_at));
        Problem {
            code: "model_larger_than_card",
            blocks: true,
            memory: "card",
            when: "loading",
            needed_bytes: plan.ram_bytes,
            budget_bytes: card,
            text: t!("memory-problem-larger", needed = gigabytes(plan.ram_bytes), budget = gigabytes(card)),
            exits,
        }
    } else {
        // with no limit on the computer's memory the engine says whether the weights or the work are too large
        let roomy = MemoryBudget { vram_bytes: budget.vram_bytes, ram_bytes: u64::MAX };
        let with_room = planned(request.width, request.height, &roomy).map(|plan| plan.fit);
        let weights_short = matches!(with_room, Some(Fit::Fits | Fit::WithOffload));
        if weights_short {
            if on_card && rules.mode < Mode::Ram && with_room == Some(Fit::WithOffload) && plan.ram_bytes <= budget.ram_bytes {
                exits.push(Exit::ram(*offload_seconds));
            }
            exits.extend(smaller_size(family, request, &fits_at));
            Problem {
                code: "memory_short",
                blocks: true,
                memory: "ram",
                when: "loading",
                needed_bytes: plan.ram_bytes,
                budget_bytes: budget.ram_bytes,
                text: t!("memory-problem-ram", needed = gigabytes(plan.ram_bytes), budget = gigabytes(budget.ram_bytes)),
                exits,
            }
        } else {
            exits.extend(smaller_size(family, request, &fits_at));
            exits.extend(tiles_exit(family, request));
            Problem {
                code: "work_memory",
                blocks: true,
                memory: if on_card { "card" } else { "ram" },
                when: "drawing",
                needed_bytes: plan.vram_bytes.max(if on_card { 0 } else { plan.ram_bytes }),
                budget_bytes: if on_card { card } else { budget.ram_bytes },
                text: t!(
                    "memory-problem-work",
                    width = request.width.to_string(),
                    height = request.height.to_string(),
                    budget = gigabytes(if on_card { card } else { budget.ram_bytes })
                ),
                exits,
            }
        }
    };
    vec![problem]
}

fn when_of(stage: Option<Stage>) -> &'static str {
    match stage {
        None | Some(Stage::Loading) => "loading",
        Some(Stage::Decoding | Stage::Upscaling) => "decoding",
        Some(Stage::Encoding | Stage::Sampling) => "drawing",
    }
}

/// The problem of a run the engine itself ended for lack of memory at `stage`, with what can be tried next.
pub(crate) fn after_failure(stage: Option<Stage>, needed_bytes: u64, budget_bytes: u64, on_card: bool, asked: &Asked<'_>) -> Problem {
    let Asked { family, request, rules, offload_seconds, .. } = asked;
    let when = when_of(stage);
    let mut exits = Vec::new();
    if when == "decoding" {
        exits.extend(tiles_exit(family, request));
    }
    if on_card && rules.mode < Mode::Ram && when != "decoding" {
        exits.push(Exit::ram(*offload_seconds));
    }
    // the plan called this size possible and the run proved it wrong: the next smaller one is offered untested
    exits.extend(smaller_size(family, request, &|_, _| true));
    if when != "decoding" {
        exits.extend(tiles_exit(family, request));
    }
    let memory = if on_card { "card" } else { "ram" };
    let text = match (when, on_card) {
        ("loading", true) => t!("memory-failed-loading-card"),
        ("loading", false) => t!("memory-failed-loading-ram"),
        ("decoding", true) => t!("memory-failed-decoding-card"),
        ("decoding", false) => t!("memory-failed-decoding-ram"),
        (_, true) => t!("memory-failed-drawing-card"),
        (_, false) => t!("memory-failed-drawing-ram"),
    };
    Problem { code: "out_of_memory", blocks: true, memory, when, needed_bytes, budget_bytes, text, exits }
}

/// A known symptom and what cures it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Symptom {
    /// `sysmem_fallback`, `sysmem_fallback_confirmed`, `page_file`, `decode_in_tiles` or `decode_too_large`.
    pub(crate) code: &'static str,
    pub(crate) text: String,
}

fn symptom(code: &'static str) -> Symptom {
    let text = match code {
        "sysmem_fallback" => t!("memory-symptom-sysmem"),
        "sysmem_fallback_confirmed" => t!("engines-symptom-sysmem-confirmed"),
        "page_file" => t!("memory-symptom-pagefile"),
        "decode_in_tiles" => t!("memory-symptom-tiles"),
        _ => t!("memory-symptom-decode-smaller"),
    };
    Symptom { code, text }
}

/// What the guide knows about a failure: its code, its words and the stage it happened at. `tiles` says the
/// family offers decoding in tiles as a setting; an engine that does not (sd.cpp halves its tiles by itself
/// after a decode runs out) leaves only a smaller picture to try.
pub(crate) fn symptoms_of_failure(code: &str, detail: &str, stage: Option<Stage>, tiles: bool) -> Vec<Symptom> {
    let mut found = Vec::new();
    let detail = detail.to_ascii_lowercase();
    if detail.contains("0xc0000005") || detail.contains("c0000005") {
        found.push(symptom("page_file"));
    }
    let memory = matches!(code, "out_of_memory") || detail.contains("out of memory") || detail.contains("bad_alloc");
    if memory && when_of(stage) == "decoding" {
        found.push(symptom(if tiles { "decode_in_tiles" } else { "decode_too_large" }));
    }
    found
}

/// A run the watchdog stopped for saying nothing: on an NVIDIA card the driver's Sysmem Fallback is possible.
pub(crate) fn stall_symptoms(on_nvidia_card: bool) -> Vec<Symptom> {
    if on_nvidia_card {
        vec![symptom("sysmem_fallback")]
    } else {
        Vec::new()
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum SharedPressure {
    #[default]
    Unknown,
    NoRise,
    Rising,
}

/// Dedicated memory pressure suggests fallback, but only a rise in process shared bytes measures shared pressure.
pub(crate) fn slow_run_symptom(planned_seconds: Option<f32>, measured_seconds: f32, card_free_at_peak: Option<u64>, nvidia: bool, shared: SharedPressure) -> Option<Symptom> {
    const SLOWER: f32 = 2.0;
    const FULL: u64 = 256 << 20;
    let slow = planned_seconds.is_some_and(|planned| planned > 0.0 && measured_seconds > planned * SLOWER);
    let full = card_free_at_peak.is_some_and(|free| free <= FULL);
    (nvidia && slow && full).then(|| symptom(match shared {
        SharedPressure::Rising => "sysmem_fallback_confirmed",
        SharedPressure::Unknown | SharedPressure::NoRise => "sysmem_fallback",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{Capabilities, Defaults, Operation, ParamKind, ParamSpec, SizeRule};

    const GIB: u64 = 1 << 30;

    fn family(tiles: bool) -> Family {
        Family {
            id: "f".into(),
            name: "F".into(),
            caps: Capabilities { create: true, tiled_decode: tiles, ..Default::default() },
            defaults: Defaults::default(),
            size: SizeRule { min_side: 256, max_side: 4096, multiple: 16, max_pixels: 4096 * 4096 },
            params: if tiles {
                vec![ParamSpec { key: TILED_DECODE.into(), kind: ParamKind::Bool, min: None, max: None, step: None, default: Value::Bool(false), choices: Vec::new() }]
            } else {
                Vec::new()
            },
        }
    }

    /// An engine with 12 GiB of weights whose work takes 1 GiB at a megapixel.
    fn engine(width: u32, height: u32, budget: &MemoryBudget) -> Option<Plan> {
        let weights = 12 * GIB;
        let work = GIB / 2 + (width as u64 * height as u64) * (GIB / 2) / (1024 * 1024);
        let (fit, vram) = match budget.vram_bytes {
            Some(card) if weights + work <= card => (Fit::Fits, weights + work),
            Some(card) if work <= card && weights <= budget.ram_bytes => (Fit::WithOffload, card),
            Some(card) => (Fit::DoesNotFit, card.max(work)),
            None if weights + work <= budget.ram_bytes => (Fit::Fits, 0),
            None => (Fit::DoesNotFit, 0),
        };
        Some(Plan { fit, vram_bytes: vram, ram_bytes: weights + work, seconds: None, strategy: String::new() })
    }

    fn problems(request: &Request, budget: MemoryBudget, mode: Mode, tiles: bool) -> Vec<Problem> {
        let rules = Rules { mode, ..Rules::default() };
        let family = family(tiles);
        let plan = engine(request.width, request.height, &budget).unwrap();
        before_launch(&plan, &Asked { family: &family, request, budget, rules: &rules, planned: &engine, offload_seconds: Some(120.0) })
    }

    fn kinds(problem: &Problem) -> Vec<&'static str> {
        problem.exits.iter().map(|exit| exit.kind).collect()
    }

    fn request(side: u32) -> Request {
        Request::new("f", Operation::Create, "a kite", side, side, 8, 1)
    }

    #[test]
    fn a_model_that_fits_has_no_problem() {
        let budget = MemoryBudget { vram_bytes: Some(22 * GIB), ram_bytes: 64 * GIB };
        assert!(problems(&request(1024), budget, Mode::Auto, false).is_empty());
    }

    #[test]
    fn a_model_larger_than_the_card_stops_once_and_offers_the_memory_with_its_time() {
        let budget = MemoryBudget { vram_bytes: Some(6 * GIB), ram_bytes: 64 * GIB };
        let found = problems(&request(1024), budget, Mode::Auto, false);
        assert_eq!(found.len(), 1);
        let problem = &found[0];
        assert_eq!((problem.code, problem.memory, problem.when, problem.blocks), ("model_larger_than_card", "card", "loading", true));
        assert_eq!(problem.budget_bytes, 6 * GIB);
        assert_eq!(kinds(problem), ["weights_to_ram"], "no smaller size brings 12 GB of weights onto 6");
        let exit = &problem.exits[0];
        assert_eq!(exit.setting, Some(Setting { key: "memory_mode".into(), value: "ram".into() }));
        assert_eq!(exit.seconds, Some(120.0));
    }

    #[test]
    fn once_the_person_let_weights_into_the_memory_the_same_plan_runs() {
        let budget = MemoryBudget { vram_bytes: Some(6 * GIB), ram_bytes: 64 * GIB };
        assert!(problems(&request(1024), budget, Mode::Ram, false).is_empty());
    }

    #[test]
    fn weights_the_memory_does_not_hold_do_not_offer_disk() {
        let budget = MemoryBudget { vram_bytes: Some(6 * GIB), ram_bytes: 8 * GIB };
        let found = problems(&request(1024), budget, Mode::Ram, false);
        assert_eq!((found[0].code, found[0].memory), ("memory_short", "ram"));
        assert!(found[0].exits.is_empty());
        let auto = problems(&request(1024), budget, Mode::Auto, false);
        assert_eq!((auto[0].code, auto[0].memory), ("memory_short", "ram"));
        assert!(auto[0].exits.is_empty(), "the memory alone would not hold them either");
    }

    #[test]
    fn a_picture_whose_work_is_too_large_names_the_size_that_fits() {
        // 2048x2048 works in 2.5 GiB, 1536x1536 in 1.625
        let budget = MemoryBudget { vram_bytes: Some(2 * GIB), ram_bytes: 64 * GIB };
        let found = problems(&request(2048), budget, Mode::Ram, true);
        let problem = &found[0];
        assert_eq!((problem.code, problem.when), ("work_memory", "drawing"));
        assert_eq!(kinds(problem), ["smaller_size", "tiled_decode"]);
        assert_eq!(problem.exits[0].size, Some(Size { width: 1536, height: 1536 }), "the largest of the smaller sizes, not the smallest");
        assert_eq!(problem.exits[1].raw, Some(Raw { key: TILED_DECODE.into(), value: Value::Bool(true) }));
        let plain = problems(&request(2048), budget, Mode::Ram, false);
        assert_eq!(kinds(&plain[0]), ["smaller_size"], "a family without tiles is not offered them");
    }

    #[test]
    fn nothing_is_offered_that_would_not_help() {
        let budget = MemoryBudget { vram_bytes: Some(GIB / 4), ram_bytes: 64 * GIB };
        let found = problems(&request(512), budget, Mode::Ram, false);
        assert_eq!(found[0].code, "work_memory");
        assert!(found[0].exits.is_empty(), "no size works in a quarter of a gigabyte");
    }

    #[test]
    fn on_the_processor_the_computer_s_memory_is_the_one_named() {
        let budget = MemoryBudget { vram_bytes: None, ram_bytes: 8 * GIB };
        let found = problems(&request(1024), budget, Mode::Auto, false);
        assert_eq!((found[0].code, found[0].memory), ("memory_short", "ram"));
        assert!(found[0].exits.is_empty());
    }

    #[test]
    fn a_run_that_ran_out_while_decoding_is_offered_tiles_first() {
        let rules = Rules { mode: Mode::Auto, ..Rules::default() };
        let (family, request) = (family(true), request(2048));
        let asked = Asked { family: &family, request: &request, budget: MemoryBudget { vram_bytes: Some(22 * GIB), ram_bytes: 64 * GIB }, rules: &rules, planned: &engine, offload_seconds: None };
        let decoding = after_failure(Some(Stage::Decoding), 0, 0, true, &asked);
        assert_eq!((decoding.code, decoding.when, decoding.memory), ("out_of_memory", "decoding", "card"));
        assert_eq!(kinds(&decoding), ["tiled_decode", "smaller_size"]);
        let drawing = after_failure(Some(Stage::Sampling), 0, 0, true, &asked);
        assert_eq!(kinds(&drawing), ["weights_to_ram", "smaller_size", "tiled_decode"]);
        let loading = after_failure(None, 0, 0, false, &asked);
        assert_eq!((loading.when, loading.memory), ("loading", "ram"));
        let mut tiled = request.clone();
        tiled.raw.insert(TILED_DECODE.into(), Value::Bool(true));
        let again = after_failure(Some(Stage::Decoding), 0, 0, true, &Asked { request: &tiled, ..asked });
        assert_eq!(kinds(&again), ["smaller_size"], "tiles that are already on are not offered again");
    }

    #[test]
    fn the_guide_knows_its_three_symptoms() {
        let codes = |found: Vec<Symptom>| found.into_iter().map(|symptom| symptom.code).collect::<Vec<_>>();
        assert_eq!(codes(symptoms_of_failure("engine_failed", "the engine process ended with 0xC0000005", None, true)), ["page_file"]);
        assert_eq!(codes(symptoms_of_failure("out_of_memory", "", Some(Stage::Decoding), true)), ["decode_in_tiles"]);
        assert_eq!(codes(symptoms_of_failure("engine_failed", "CUDA error: out of memory", Some(Stage::Decoding), true)), ["decode_in_tiles"]);
        assert_eq!(codes(symptoms_of_failure("out_of_memory", "", Some(Stage::Decoding), false)), ["decode_too_large"], "no tiles to offer: only a smaller picture");
        assert_eq!(codes(stall_symptoms(true)), ["sysmem_fallback"]);
        assert!(stall_symptoms(false).is_empty(), "another vendor's driver has no such switch");
        assert!(symptoms_of_failure("out_of_memory", "", Some(Stage::Sampling), true).is_empty());
        assert!(symptoms_of_failure("missing_file", "model.gguf", None, true).is_empty());
    }

    #[test]
    fn a_slow_run_on_a_full_nvidia_card_points_at_the_driver_s_fallback() {
        assert_eq!(slow_run_symptom(Some(10.0), 25.0, Some(128 << 20), true, SharedPressure::Unknown).map(|symptom| symptom.code), Some("sysmem_fallback"));
        assert_eq!(slow_run_symptom(Some(10.0), 25.0, Some(128 << 20), true, SharedPressure::Rising).map(|symptom| symptom.code), Some("sysmem_fallback_confirmed"));
        assert_eq!(slow_run_symptom(Some(10.0), 15.0, Some(100 << 20), true, SharedPressure::Rising), None, "not slow enough");
        assert_eq!(slow_run_symptom(Some(10.0), 31.0, Some(4 * GIB), true, SharedPressure::Unknown), None, "the card had room");
        assert_eq!(slow_run_symptom(Some(10.0), 31.0, Some(0), false, SharedPressure::Unknown), None, "another vendor's driver has no such switch");
        assert_eq!(slow_run_symptom(None, 31.0, Some(0), true, SharedPressure::Rising), None, "nothing to compare with");
    }
}
