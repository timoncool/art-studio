use std::{
    sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc, Mutex},
    time::Duration,
};

use art_engine_api::{Engine, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile, Output, Plan};
use art_engine_mock::MockEngine;

use super::*;
use crate::{assets::Assets, engines::{Engines, Entry}, library::Query, prompts::Prompts};
use crate::region::{RegionContext, RegionOptions, RegionSettings};

const MODEL: &str = "region-ladder-model";
const ENGINE: &str = "region-ladder-engine";
const SIDE: u32 = 256;
const NATIVE_SIDE: u32 = 224;
const POINT: (u32, u32) = (128, 128);

struct LadderEngine {
    mock: MockEngine,
    native: bool,
    reference: bool,
    reference_only: AtomicBool,
    refine: bool,
    fault: AtomicBool,
    wrong_size: AtomicBool,
    max_pixels: AtomicU64,
    calls: Mutex<Vec<Operation>>,
    requests: Mutex<Vec<Request>>,
}

impl Engine for LadderEngine {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.mock.describe();
        manifest.id = ENGINE.into();
        manifest.version = if self.mock.loaded().is_some() { "installed-build" } else { "compiled-pin" }.into();
        let family = &mut manifest.families[0];
        family.defaults.width = NATIVE_SIDE;
        family.defaults.height = NATIVE_SIDE;
        family.size.max_pixels = self.max_pixels.load(Ordering::SeqCst);
        family.caps.mask = if self.native { MaskSupport::Native } else { MaskSupport::None };
        family.caps.edit_by_words = self.reference;
        family.caps.references = u8::from(self.reference || self.reference_only.load(Ordering::SeqCst));
        family.caps.refine = self.refine;
        manifest
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        self.mock.probe(path)
    }

    fn plan(&self, _: &art_engine_api::ModelSet, request: &Request, _: &MemoryBudget) -> Result<Plan, EngineError> {
        art_engine_api::validate(&self.describe().families[0], request)?;
        Ok(Plan { fit: Fit::Fits, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "synthetic".into() })
    }

    fn load(&self, set: &art_engine_api::ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        assert_eq!(set.id, MODEL);
        self.mock.load(set, budget)
    }

    fn unload(&self) {
        self.mock.unload();
    }

    fn loaded(&self) -> Option<Loaded> {
        self.mock.loaded()
    }

    fn run(&self, request: &Request, _: &CancelFlag, _: &mut dyn Sink) -> Result<Output, EngineError> {
        self.calls.lock().unwrap().push(request.operation);
        self.requests.lock().unwrap().push(request.clone());
        if self.fault.load(Ordering::SeqCst) {
            return Err(EngineError::Backend { code: "canned_failure".into(), detail: "failure".into() });
        }
        assert_eq!(request.steps, self.describe().families[0].defaults.steps);
        let mut picture = if request.operation == Operation::Create {
            assert!(request.source.is_none() && request.mask.is_none());
            assert_eq!(request.references.len(), 1);
            let reference = &request.references[0].image;
            assert!(reference.data.as_chunks::<3>().0.iter().any(|p| p[0] > p[1] && p[2] > p[1]));
            Pixels::filled(reference.width, reference.height, 3, 64)
        } else {
            request.source.as_ref().unwrap().image.clone()
        };
        if request.operation == Operation::Edit {
            assert!(request.mask.is_none());
            assert_eq!(request.references.len(), 1);
            let marked = &request.references[0].image;
            let graded = request.prompt.contains("Fainter magenta");
            let (picture_pixels, _) = picture.data.as_chunks_mut::<3>();
            let (marked_pixels, _) = marked.data.as_chunks::<3>();
            for (pixel, note) in picture_pixels.iter_mut().zip(marked_pixels) {
                if *note == MARK || (graded && *pixel != *note) {
                    assert_ne!(*pixel, MARK, "mark must never be painted onto the canonical source");
                    pixel.copy_from_slice(&[64; 3]);
                } else {
                    assert_eq!(*pixel, *note, "unmarked reference is a copy of the source");
                }
            }
        } else if request.operation == Operation::Refine {
            assert!(request.mask.is_none());
            assert!(request.references.is_empty());
            let (picture_pixels, _) = picture.data.as_chunks_mut::<3>();
            for (index, pixel) in picture_pixels.iter_mut().enumerate() {
                let x = index as u32 % picture.width;
                let y = index as u32 / picture.width;
                pixel.fill(64 + ((x * 37 + y * 17) % 11) as u8);
            }
        } else if request.operation == Operation::Fill {
            let mask = &request.mask.as_ref().unwrap().image;
            assert_eq!((mask.width, mask.height, mask.channels), (picture.width, picture.height, 1));
            assert!(mask.data.contains(&255));
            assert!(request.references.is_empty());
            if request.prompt == "two contrasting panes" {
                let (picture_pixels, _) = picture.data.as_chunks_mut::<3>();
                for (index, (pixel, &covered)) in picture_pixels.iter_mut().zip(&mask.data).enumerate() {
                    if covered != 0 {
                        let shade = if index % (request.width as usize) < request.width as usize / 2 { 125 } else { 210 };
                        pixel.fill(shade);
                    }
                }
            }
        }
        if self.wrong_size.load(Ordering::SeqCst) {
            picture = Pixels::filled(picture.width - 8, picture.height, picture.channels, 64);
        }
        Ok(Output {
            image: picture, seed: request.seed + 100, timings: Timings { load_ms: 1, steps_ms: 2, decode_ms: 3 },
            peak_vram_bytes: None, peak_source: None, settings: Default::default(),
        })
    }
}

fn deps(root: &Path, native: bool, reference: bool) -> (Deps, Arc<LadderEngine>) {
    deps_with(root, native, reference, false)
}

fn deps_with(root: &Path, native: bool, reference: bool, refine: bool) -> (Deps, Arc<LadderEngine>) {
    let mock = MockEngine::new(Duration::ZERO);
    let max_pixels = AtomicU64::new(mock.describe().families[0].size.max_pixels);
    let engine = Arc::new(LadderEngine {
        mock, native, reference, reference_only: AtomicBool::new(false), refine, max_pixels,
        fault: AtomicBool::new(false), calls: Mutex::new(Vec::new()),
        wrong_size: AtomicBool::new(false), requests: Mutex::new(Vec::new()),
    });
    let data = root.join("data");
    let mut set = MockEngine::set();
    set.id = MODEL.into();
    let library = Arc::new(Library::new(data.clone()));
    let (tasks, _) = create::Tasks::open(&data, &library);
    let deps = Deps {
        jobs: crate::JobQueue::new(), library, assets: Arc::new(Assets::new(root)),
        prompts: Arc::new(Prompts::new(data)), previews: create::Previews::default(), tasks,
        engines: Arc::new(Engines::bare_with(Entry { id: ENGINE.into(), engine: engine.clone(), own_sets: vec![set] })),
    };
    (deps, engine)
}

fn scene() -> (Pixels, Mask) {
    let mut source = Pixels::filled(SIDE, SIDE, 4, 64);
    let mut selection = vec![0; (SIDE * SIDE) as usize];
    for y in 122..134 {
        for x in 122..134 {
            let index = (y * SIDE + x) as usize;
            selection[index] = 255;
            source.data[index * 4..index * 4 + 3].fill(124);
        }
    }
    source.data[3] = 7;
    (source, Mask::new(SIDE, SIDE, selection).unwrap())
}

fn spec(operation: RegionOperation, softness: u32) -> RegionSpec {
    RegionSpec {
        operation,
        options: serde_json::from_value::<RegionOptions>(json!({ "model": MODEL, "seed": 7, "strength": 1 })).unwrap(),
        settings: RegionSettings { softness, context: RegionContext::SelectionBounds, ..Default::default() },
        point: (operation == RegionOperation::Remove).then_some(POINT), ladder_lora: None,
    }
}

#[test]
fn single_input_edit_locates_the_pick_in_the_delivered_crop() {
    let mut request = spec(RegionOperation::Add, 10);
    request.options.prompt = "One white daisy.".into();
    let prompt = single_input_prompt(&request, (110, 100, 80, 20), (100, 50, 200, 100));
    assert!(prompt.contains("25.0% from the left and 60.0% from the top"));
    assert!(prompt.contains("40.0% of image width by 20.0% of image height"));
    assert!(prompt.ends_with("One white daisy."));
    assert!(!prompt.contains("magenta"));
    request.operation = RegionOperation::Remove;
    let prompt = single_input_prompt(&request, (0, 0, 1, 1), (0, 0, 100, 100));
    assert!(prompt.contains("0.5% from the left"));
    assert!(prompt.contains("reconstruct the background"));
}

fn progress() -> ProgressFn {
    Arc::new(|_| {})
}

/// Opt-in smoke test. The installed engine and model files are read from the
/// supplied paths; drafts, library, runs and job records belong to the fixture.
#[tokio::test]
#[ignore = "needs a local SDCPP runtime and weights; run alone with an idle GPU"]
async fn live_inpaint_single_pass_preserves_unselected_pixels() {
    let root = tempfile::tempdir().unwrap();
    let base = std::path::PathBuf::from(std::env::var_os("ART_TEST_INPAINT_ROOT").unwrap());
    assert!(std::env::var_os("ART_STUDIO_MODELS_ROOT").is_some());
    std::fs::copy(base.join("engines.json"), root.path().join("engines.json")).unwrap();
    let (mut deps, _) = deps(root.path(), true, false);
    deps.engines = Arc::new(Engines::new(root.path()).with_fixture_weights(&base));
    let mut source = Pixels::filled(512, 512, 4, 255);
    let mut mask = vec![0; 512 * 512];
    for (i, pixel) in source.data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (i % 512, i / 512);
        let gray = if y < 300 { 190 + (y / 6) as u8 } else { 250 };
        pixel.copy_from_slice(&[gray, gray, 249, 255]);
        if (190..322).contains(&x) && (172..318).contains(&y) {
            pixel.copy_from_slice(&[65, 98, 154, 255]);
        }
        if (144..368).contains(&x) && (128..352).contains(&y) {
            mask[i] = 255;
        }
    }
    let selection = Mask::new(512, 512, mask).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.expansion = 0;
    fill.settings.blend = 0;
    fill.settings.target_long_side = Some(512);
    fill.settings.context_padding = std::env::var("ART_TEST_INPAINT_PADDING").ok()
        .map(|value| value.parse().expect("ART_TEST_INPAINT_PADDING is in source pixels"));
    fill.options.model = std::env::var("ART_TEST_INPAINT_MODEL").unwrap();
    fill.options.strength = 0.85;
    fill.options.prompt = "a bright red apple on a white table, studio photograph".into();
    let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    assert_eq!(run.attempts.len(), 1);
    assert_eq!((run.image.width, run.image.height, run.image.channels), (512, 512, 4));
    let mut inside = 0;
    let mut outside = 0;
    for (i, (a, b)) in source.data.as_chunks::<4>().0.iter().zip(run.image.data.as_chunks::<4>().0).enumerate() {
        if a != b {
            if selection.data()[i] == 0 { outside += 1 } else { inside += 1 }
        }
    }
    eprintln!("recipe={} engine={} timings_ms={}/{}/{} inside={} outside={}", run.recipe, run.origin.engine_version,
        run.timings.load_ms, run.timings.steps_ms, run.timings.decode_ms, inside, outside);
    assert_eq!(outside, 0);
    assert!(inside > 0);
    assert_eq!(run.attempts[0].step, std::env::var("ART_TEST_INPAINT_STEP").unwrap());
    if fill.options.model.starts_with("fibo2-edit") {
        assert_eq!(run.origin.settings.get("mask_mode"), Some(&json!("fibo_masked_reference")));
    }
}

#[tokio::test]
async fn region_crop_request_and_stitch_keep_full_canvas_private() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, false);
    let mut source = Pixels::filled(384, SIDE, 4, 64);
    let mut coverage = Vec::new();
    for y in 0..source.height {
        for x in 0..source.width {
            let offset = ((y * source.width + x) * 4) as usize;
            source.data[offset..offset + 4].copy_from_slice(&[
                64 + (x % 5) as u8,
                64 + (y % 5) as u8,
                64 + ((x + y) % 5) as u8,
                7 + ((x + 3 * y) % 200) as u8,
            ]);
            let selected = (168..376).contains(&x) && (48..144).contains(&y)
                && (x < 200 || y >= 112);
            coverage.push(if selected { 255 } else { 0 });
        }
    }
    let selection = Mask::new(source.width, source.height, coverage).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.expansion = 0;
    fill.settings.blend = 0;

    let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    {
        let requests = engine.requests.lock().unwrap();
        let [request] = requests.as_slice() else { panic!("expected one native request") };
        assert_eq!(request.operation, Operation::Fill);
        assert_eq!(request.seed, 7);
        assert_eq!((request.width, request.height), (224, 112));
        assert!(request.references.is_empty());
        let rgb = &request.source.as_ref().unwrap().image;
        let mask = &request.mask.as_ref().unwrap().image;
        assert_eq!((rgb.width, rgb.height, rgb.channels), (224, 112, 3));
        assert_eq!((mask.width, mask.height, mask.channels), (224, 112, 1));

        let mut expected_rgb = Vec::new();
        let mut expected_mask = Vec::new();
        for y in 40..152 {
            for x in 160..384 {
                expected_rgb.extend_from_slice(&source.pixel(x, y)[..3]);
                expected_mask.push(selection.data()[(y * source.width + x) as usize]);
            }
        }
        assert_eq!(rgb.data, expected_rgb);
        assert_eq!(mask.data, expected_mask);
    }

    // With no expansion, blend or softness, the selection alone has nonzero weight.
    assert_eq!((run.image.width, run.image.height, run.image.channels), (384, SIDE, 4));
    for (index, &selected) in selection.data().iter().enumerate() {
        let offset = index * 4;
        if selected == 0 {
            assert_eq!(
                run.image.data[offset..offset + 4],
                source.data[offset..offset + 4],
                "zero-weight pixel {index}",
            );
        } else {
            assert_eq!(run.image.data[offset + 3], 255, "selected pixel {index}");
        }
    }

    let parent = deps.library.add(NewWork {
        image: source, shared_text: String::new(), recipe: json!({ "model": MODEL }), prompt: "source".into(),
        operation: "create".into(), origin: Origin {
            engine: ENGINE.into(), engine_version: "test".into(), model: MODEL.into(), family: "mock".into(),
            place: "local".into(), seed: 7, settings: Default::default(),
        },
        timings: Timings::default(), parent: None, task: None, project: None, purpose: None,
    }).unwrap();
    engine.wrong_size.store(true, Ordering::SeqCst);
    let job = enqueue_region(&deps, parent.id.clone(), None, selection, fill).await.unwrap();
    let done = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(done["status"], "error", "{done}");
    assert_eq!(done["error_details"]["code"], "region_failed", "{done}");
    assert!(done.get("result").is_none(), "{done}");
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Fill, Operation::Fill]);
    let works = deps.library.list(&Query { limit: 10, with_purposes: true, ..Default::default() }).unwrap().works;
    assert_eq!(works.len(), 1);
    assert_eq!(works[0].id, parent.id);
}

#[tokio::test]
async fn an_add_keeps_generated_contrast_on_a_flat_background_and_records_the_loaded_engine() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, true);
    let (_, selection) = scene();
    let source = Pixels::filled(SIDE, SIDE, 4, 64);
    let mut spec = spec(RegionOperation::Add, 0);
    spec.options.prompt = "two contrasting panes".into();
    assert_eq!(deps.engines.version_named(ENGINE).as_deref(), Some("compiled-pin"));
    let run = super::run_region(&deps, &source, &selection, &spec, &progress()).unwrap();
    let left = run.image.pixel(POINT.0 - 3, POINT.1)[0];
    let right = run.image.pixel(POINT.0 + 3, POINT.1)[0];
    assert!(right > left + 40 && left > 64, "generated contrast: {left}, {right}");
    assert_eq!(run.image.pixel(0, 0), source.pixel(0, 0));
    assert_eq!(run.origin.engine_version, "installed-build");
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Fill]);
    assert_eq!(run.attempts.len(), 1);
    assert_eq!(run.attempts[0].checks.len(), 1);
    assert_eq!(run.attempts[0].checks[0].name, "untouched_outside");
}

#[test]
fn local_feathering_matches_full_canvas_weights_at_internal_and_canvas_edges() {
    let size = (256, 248);
    for (x, y) in [(0, 5), (125, 124)] {
        let mut data = vec![0; (size.0 * size.1) as usize];
        for row in y..y + 12 {
            let start = (row * size.0 + x) as usize;
            data[start..start + 12].fill(255);
        }
        let selection = Mask::new(size.0, size.1, data).unwrap();
        for softness in [8, 16] {
            let settings = AreaSettings { softness, ..Default::default() };
            let bounds = area(&selection, &settings).bounds().unwrap();
            let expected = blend_weights(&selection, &settings);
            let halo = expanded(bounds, size, 3 * softness);
            let padded = cropped_mask(&selection, halo).unwrap();
            let local = local_weights(&padded, (bounds.0 - halo.0, bounds.1 - halo.1, bounds.2, bounds.3), &settings).unwrap();
            assert_eq!(local.size, (bounds.2, bounds.3));
            assert!(local.data.len() < selection.data().len());
            assert_eq!(local.data, rect_data(&expected.data, size.0, bounds));
        }
    }
}

#[tokio::test]
async fn thin_strokes_survive_partial_strength_and_never_gain_opacity_at_the_edge() {
    let root = tempfile::tempdir().unwrap();
    let (deps, _) = deps(root.path(), true, true);
    let model = models::resolve(&deps.engines, MODEL).unwrap();
    let source = Pixels::filled(SIDE, SIDE, 4, 64);
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.expansion = 4;
    fill.settings.blend = 8;
    for (x, y, width) in [(0, 0, 1), (125, 124, 2)] {
        let mut data = vec![0; (SIDE * SIDE) as usize];
        for (row, pressure) in [64, 255].into_iter().enumerate() {
            let start = ((y + row as u32) * SIDE + x) as usize;
            data[start..start + width as usize].fill(pressure);
        }
        let selection = Mask::new(SIDE, SIDE, data).unwrap();
        for step in [Step::NativeMask, Step::MarkedReference, Step::Img2Img, Step::ReferenceOnly] {
            for strength in [0.65, 0.999, 1.0] {
                fill.options.strength = strength;
                let patches = plan_areas(&source, &selection, &fill, &model, step, &|| Ok(())).unwrap();
                let patch = patches.into_iter().next().unwrap().unwrap();
                let (left, top, stride, _) = patch.bounds;
                let at = |dx: u32, dy: u32| patch.weights.data[((y + dy - top) * stride + x + dx - left) as usize];
                let opacity = if matches!(step, Step::ReferenceOnly) { strength } else { 1.0 };
                for dx in 0..width + 4 {
                    assert_eq!(at(dx, 0), (64.0 / 255.0) * opacity);
                    assert_eq!(at(dx, 1), opacity);
                }
                assert!(at(width + 4, 0) < at(width, 0));
                assert_eq!(at(width + 11, 0), 0.0);
            }
        }
    }
}

#[tokio::test]
async fn native_removal_uses_one_pass_and_only_checks_untouched_pixels() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, true);
    let (source, selection) = scene();
    for softness in [0, 8, 32] {
        let mut spec = spec(RegionOperation::Remove, softness);
        spec.point = None;
        let output = run_region(&deps, &source, &selection, &spec, &progress()).unwrap();
        assert!(!output.attempts.is_empty());
        assert_eq!(output.origin.model, MODEL);
        assert_eq!(output.timings.steps_ms, 2);
        let [native] = output.attempts.as_slice() else { panic!("{:?}", output.attempts) };
        assert_eq!(native.step, "native_mask");
        let [outside] = native.checks.as_slice() else { panic!("{:?}", native.checks) };
        assert_eq!((outside.name, outside.passed), ("untouched_outside", true));
        assert!(output.recipe.get("review").is_none());
        let redraw = area(&selection, &(&spec.settings).into());
        assert!(untouched_outside(&source, &output.image, &redraw).unwrap().passed);
        assert_eq!(redraw.data()[0], 0);
        let mut tampered = output.image;
        tampered.data[3] ^= 1;
        let measured = untouched_outside(&source, &tampered, &redraw).unwrap();
        assert_eq!((measured.name, measured.value, measured.passed), ("untouched_outside", 1.0, false));
    }
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Fill; 3]);
    let seeds: Vec<_> = engine.requests.lock().unwrap().iter().map(|request| request.seed).collect();
    assert_eq!(seeds, [7; 3]);
}

#[tokio::test]
async fn all_areas_share_the_step_seed_and_replay_from_the_recipe_seed() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), false, true);
    let (mut source, selection) = scene();
    let second = (40, 40);
    let offset = (second.1 * SIDE + second.0) as usize;
    let mut coverage = selection.data().to_vec();
    coverage[offset] = 255;
    source.data[offset * 4..offset * 4 + 3].fill(124);
    let selection = Mask::new(SIDE, SIDE, coverage).unwrap();
    let mut spec = spec(RegionOperation::Remove, 0);
    spec.settings.each_area = true;
    spec.point = None;
    let output = run_region(&deps, &source, &selection, &spec, &progress()).unwrap();
    assert!(!output.attempts.is_empty());
    assert_eq!(output.recipe["options"]["seed"], 7);
    assert_eq!(output.origin.seed, 107);
    for (x, y) in [POINT, second] {
        assert!(output.image.pixel(x, y)[0] < 100);
    }

    let parent = deps.library.add(NewWork {
        image: source.clone(), shared_text: String::new(), recipe: json!({ "model": MODEL }),
        prompt: "source".into(), operation: "create".into(),
        origin: output.origin.clone(), timings: Timings::default(),
        parent: None, task: None, project: None, purpose: None,
    }).unwrap();
    let result = publish(&deps.library, parent.id.clone(), None, spec.clone(), output, Some("task".into()), &progress()).unwrap();
    assert_eq!(result["status"], "accepted");
    assert_eq!(result["seed"], 107);
    assert!(result.get("overlay").is_none());
    let work = result["work"].as_str().unwrap();
    let saved = deps.library.get(work).unwrap().work;
    assert!(saved.recipe.get("overlay").is_none());
    assert_eq!(saved.origin.seed, 107);
    assert_eq!(saved.recipe["options"]["seed"], 7);

    let replay = RegionSpec { options: serde_json::from_value(saved.recipe["options"].clone()).unwrap(), ..spec };
    let repeated = run_region(&deps, &source, &selection, &replay, &progress()).unwrap();
    assert!(!repeated.attempts.is_empty());
    assert_eq!(repeated.recipe["options"]["seed"], 7);
    assert_eq!(repeated.origin.seed, 107);
    assert_eq!(repeated.image, library::read_pixels(&deps.library.image(work).unwrap(), 4).unwrap());
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Edit; 4]);
    let seeds: Vec<_> = engine.requests.lock().unwrap().iter().map(|request| request.seed).collect();
    assert_eq!(seeds, [7; 4]);
}

#[tokio::test]
async fn whole_context_preserves_a_single_edge_pixel_at_native_resolution() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, false);
    engine.max_pixels.store(4096, Ordering::SeqCst);
    let source = Pixels::filled(1, 8192, 4, 64);
    let mut data = vec![0; source.height as usize];
    data[1] = 255;
    let selection = Mask::new(source.width, source.height, data).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.context = RegionContext::Whole;
    fill.settings.expansion = 0;
    fill.settings.blend = 0;

    let output = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    assert!(!output.attempts.is_empty());
    let requests = engine.requests.lock().unwrap();
    let [request] = requests.as_slice() else { panic!("expected one native request") };
    assert_eq!(request.operation, Operation::Fill);
    assert_eq!((request.width, request.height), (64, 64));
    let native_mask = &request.mask.as_ref().unwrap().image.data;
    assert_eq!(&native_mask[..64], &[255; 64]);
    assert!(native_mask[64..].iter().all(|&value| value == 0));
    assert_eq!(output.image.pixel(0, 1), [64, 64, 64, 255]);
    let redraw = area(&selection, &(&fill.settings).into());
    assert!(untouched_outside(&source, &output.image, &redraw).unwrap().passed);
}

#[tokio::test]
async fn full_selection_stitches_generated_colour_without_a_ring() {
    let root = tempfile::tempdir().unwrap();
    let (deps, _) = deps(root.path(), true, false);
    let source = Pixels::filled(NATIVE_SIDE, NATIVE_SIDE, 4, 64);
    let selection = Mask::new(NATIVE_SIDE, NATIVE_SIDE, vec![255; (NATIVE_SIDE * NATIVE_SIDE) as usize]).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.options.prompt = "two contrasting panes".into();

    let output = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    assert!(!output.attempts.is_empty());
    assert_eq!(output.image.pixel(0, 0), [125, 125, 125, 255]);
    assert_eq!(output.image.pixel(NATIVE_SIDE - 1, NATIVE_SIDE - 1), [210, 210, 210, 255]);
}

#[tokio::test]
async fn marked_reference_preserves_pressure_in_expansion_and_stitch() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), false, true);
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.context = RegionContext::Whole;
    fill.settings.expansion = 4;
    fill.settings.blend = 0;
    let model = models::resolve(&deps.engines, MODEL).unwrap();
    let mut source = Pixels::filled(NATIVE_SIDE, NATIVE_SIDE, 4, 255);
    let side = NATIVE_SIDE as usize;
    let (left, right, row) = (100_usize, 103_usize, 100_usize);
    let (source_pixels, _) = source.data.as_chunks_mut::<4>();
    for (index, pixel) in source_pixels.iter_mut().enumerate() {
        let picked = index / side == row && (left..=right).contains(&(index % side));
        pixel[..3].fill(if picked { 124 } else { 64 });
    }
    let expected_rgb: Vec<_> = source_pixels.iter().flat_map(|&[r, g, b, _]| [r, g, b]).collect();

    let legacy_prompt = "Fill the marked region, continuing the surrounding image. The reference marks the region in magenta; do not reproduce the mark. ";
    for (pressures, inner_marks, belt_marks, stitched) in [
        (
            [64, 128, 192, 255],
            [[157, 93, 157], [190, 62, 190], [223, 31, 223], MARK],
            [[112, 48, 112], [160, 32, 160], [208, 16, 208], MARK],
            [109, 94, 79, 64],
        ),
        ([255; 4], [MARK; 4], [MARK; 4], [64; 4]),
    ] {
        let mut data = vec![0; side * side];
        data[row * side + left..=row * side + right].copy_from_slice(&pressures);
        let selection = Mask::new(NATIVE_SIDE, NATIVE_SIDE, data).unwrap();
        let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();

        let mut expected_marked = expected_rgb.clone();
        let mut expected_stitched = source.clone();
        let mut expected_native = vec![0; side * side];
        for y in row - 4..=row + 4 {
            for x in left - 4..=right + 4 {
                let nearest_x = x.clamp(left, right);
                let distance = x.abs_diff(nearest_x).pow(2) + y.abs_diff(row).pow(2);
                let offset = nearest_x - left;
                let index = y * side + x;
                let mark = if distance == 0 {
                    expected_native[index] = pressures[offset];
                    expected_stitched.data[index * 4..index * 4 + 3].fill(stitched[offset]);
                    inner_marks[offset]
                } else if distance <= 16 {
                    expected_native[index] = 255;
                    belt_marks[offset]
                } else {
                    continue;
                };
                expected_marked[index * 3..index * 3 + 3].copy_from_slice(&mark);
            }
        }

        let requests = engine.requests.lock().unwrap();
        let request = requests.last().unwrap();
        assert_eq!(request.source.as_ref().unwrap().image.data, expected_rgb);
        assert_eq!(request.references[0].image.data, expected_marked);
        assert_eq!(run.image, expected_stitched);
        if pressures == [255; 4] {
            assert_eq!(request.prompt, legacy_prompt);
        } else {
            assert!(request.prompt.contains("Fainter magenta indicates a weaker edit"));
        }

        let patches = plan_areas(&source, &selection, &fill, &model, Step::NativeMask, &|| Ok(())).unwrap();
        let patch = patches.into_iter().next().unwrap().unwrap();
        let native = region_request(&source, &patch, &fill, &model, Step::NativeMask, 7).unwrap();
        assert!(native.references.is_empty());
        assert_eq!(native.mask.unwrap().image.data, expected_native);
    }
}

#[tokio::test]
async fn marked_reference_keeps_thin_graded_strokes_and_their_expansion_when_reduced() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), false, true);
    let side = NATIVE_SIDE * 2;
    let source = Pixels::filled(side, side, 4, 64);
    let mut data = vec![0; (side * side) as usize];
    let row = (100 * side) as usize;
    data[row + 100..row + 104].fill(64);
    data[row + 120..row + 124].fill(128);
    let selection = Mask::new(side, side, data).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.context = RegionContext::Whole;
    fill.settings.expansion = 1;
    fill.settings.blend = 0;

    let output = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    assert!(!output.attempts.is_empty());
    let requests = engine.requests.lock().unwrap();
    let [request] = requests.as_slice() else { panic!("expected one marked-reference request") };
    assert_eq!(request.operation, Operation::Edit);
    assert_eq!((request.width, request.height), (NATIVE_SIDE, NATIVE_SIDE));
    assert_eq!(request.seed, 7);
    assert!(request.prompt.contains("Fainter magenta"));
    let marked = &request.references[0].image;
    assert_eq!(marked.pixel(50, 50), [112, 48, 112]);
    assert_eq!(marked.pixel(60, 50), [160, 32, 160]);
    assert_eq!(marked.pixel(49, 50), [112, 48, 112]);
    assert_eq!(marked.pixel(59, 50), [160, 32, 160]);
    assert_eq!(marked.pixel(48, 50), [64; 3]);
}

#[tokio::test]
async fn a_plain_refine_model_inpaints_by_crop_img2img_and_keeps_outside_bit_for_bit() {
    for reference in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (deps, engine) = deps_with(root.path(), false, reference, true);
        let (source, selection) = scene();
        let mut fill = spec(RegionOperation::Fill, 0);
        fill.options.strength = 0.65;
        fill.options.prompt = "a red flower".into();
        let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
        assert_eq!(run.attempts[0].step, "img2img");
        let requests = engine.requests.lock().unwrap();
        let [request] = requests.as_slice() else { panic!("expected one img2img request") };
        assert_eq!(request.operation, Operation::Refine);
        assert!(request.mask.is_none());
        assert!(request.references.is_empty());
        assert_eq!(request.prompt, "a red flower");
        assert!((request.source.as_ref().unwrap().strength - 0.65).abs() < 1e-6);
        assert_eq!(*engine.calls.lock().unwrap(), [Operation::Refine]);
        assert_ne!(run.image.pixel(POINT.0, POINT.1), source.pixel(POINT.0, POINT.1));
        let redraw = area(&selection, &(&fill.settings).into());
        assert!(untouched_outside(&source, &run.image, &redraw).unwrap().passed);
    }
}

#[tokio::test]
async fn software_inpainting_preserves_unselected_pixels_even_for_a_one_pixel_stroke() {
    for reference_only in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (deps, engine) = deps_with(root.path(), false, false, !reference_only);
        engine.reference_only.store(reference_only, Ordering::SeqCst);
        let mut source = Pixels::filled(SIDE, SIDE, 4, 64);
        let mut coverage = vec![0; (SIDE * SIDE) as usize];
        let index = (POINT.1 * SIDE + POINT.0) as usize;
        source.data[index * 4..index * 4 + 3].fill(124);
        coverage[index] = 255;
        let selection = Mask::new(SIDE, SIDE, coverage).unwrap();
        let mut fill = spec(RegionOperation::Replace, 0);
        fill.settings.expansion = 0;
        fill.settings.blend = 0;
        fill.options.strength = 0.5;
        fill.options.prompt = "a green leaf".into();
        let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
        assert!(untouched_outside(&source, &run.image, &selection).unwrap().passed);
        let value = run.image.pixel(POINT.0, POINT.1)[0];
        if reference_only {
            assert_eq!(run.attempts[0].step, "reference_only");
            assert_eq!(*engine.calls.lock().unwrap(), [Operation::Create]);
            assert_eq!(value, 94);
        } else {
            assert_eq!(run.attempts[0].step, "img2img");
            assert_eq!(*engine.calls.lock().unwrap(), [Operation::Refine]);
            assert_ne!(value, 124);
        }
        let extend = spec(RegionOperation::Extend, 0);
        let error = super::run_region(&deps, &source, &selection, &extend, &progress()).unwrap_err();
        assert_eq!(error.code, "region_unsupported");
    }
}

#[tokio::test]
async fn refuses_invalid_input_and_missing_paths_before_run() {
    let root = tempfile::tempdir().unwrap();
    let (no_edit, engine) = deps(root.path(), false, false);
    let (source, selection) = scene();
    let fill = spec(RegionOperation::Fill, 0);
    let error = |deps: &Deps, source: &Pixels, selection: &Mask, spec: &RegionSpec| {
        super::run_region(deps, source, selection, spec, &progress()).unwrap_err().code
    };
    assert_eq!(error(&no_edit, &source, &selection, &fill), "region_unsupported");
    assert!(engine.calls.lock().unwrap().is_empty());

    let (deps, engine) = deps(root.path(), true, true);
    let mut bad_strength = fill.clone();
    bad_strength.options.strength = 0.;
    assert_eq!(error(&deps, &source, &selection, &bad_strength), "region_invalid");
    let empty = Mask::new(SIDE, SIDE, vec![0; (SIDE * SIDE) as usize]).unwrap();
    let small = Mask::new(1, 1, vec![255]).unwrap();
    assert_eq!(error(&deps, &source, &empty, &fill), "region_empty_selection");
    assert_eq!(error(&deps, &source, &small, &fill), "region_size_mismatch");
    assert_eq!(Mask::new(2, 2, vec![255]).unwrap_err().code, "region_size_mismatch");
    let mut excessive = fill.clone();
    excessive.settings.softness = u32::MAX;
    assert_eq!(error(&deps, &source, &selection, &excessive), "region_invalid");
    let mut lora = fill;
    lora.ladder_lora = Some("not-configured".into());
    assert_eq!(error(&deps, &source, &selection, &lora), "region_unsupported");
    assert!(engine.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn old_removal_point_does_not_require_an_available_detector() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, true);
    let (source, selection) = scene();
    let spec = spec(RegionOperation::Remove, 0);
    assert_eq!(spec.point, Some(POINT));
    let result = run_region(&deps, &source, &selection, &spec, &progress()).unwrap();
    assert!(!result.attempts.is_empty());
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Fill]);
    assert_eq!(result.attempts.len(), 1);
    assert_eq!(result.attempts[0].checks.len(), 1);
    assert_eq!(result.attempts[0].checks[0].name, "untouched_outside");
}

#[tokio::test]
async fn disconnected_areas_use_one_marked_reference_pass_per_area_without_retries() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), false, true);
    let (mut source, selection) = scene();
    let second = (40, 40);
    let mut coverage = selection.data().to_vec();
    let offset = (second.1 * SIDE + second.0) as usize;
    coverage[offset] = 255;
    source.data[offset * 4..offset * 4 + 3].fill(124);
    let selection = Mask::new(SIDE, SIDE, coverage).unwrap();
    let mut spec = spec(RegionOperation::Remove, 0);
    spec.settings.each_area = true;
    let result = run_region(&deps, &source, &selection, &spec, &progress()).unwrap();
    assert!(!result.attempts.is_empty());
    assert_eq!(result.attempts.len(), 1);
    assert_eq!(result.attempts[0].step, "marked_reference");
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Edit, Operation::Edit]);
    for (x, y) in [POINT, second] {
        assert!(result.image.pixel(x, y)[0] < 100);
    }
    assert!(result.recipe.get("review").is_none());
}

#[tokio::test]
async fn runtime_error_does_not_try_the_next_step_or_publish() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, true);
    engine.fault.store(true, Ordering::SeqCst);
    let (source, selection) = scene();
    let parent = deps.library.add(NewWork {
        image: source, shared_text: String::new(), recipe: json!({ "model": MODEL }), prompt: "source".into(),
        operation: "create".into(), origin: Origin {
            engine: ENGINE.into(), engine_version: "test".into(), model: MODEL.into(), family: "mock".into(),
            place: "local".into(), seed: 7, settings: Default::default(),
        },
        timings: Timings::default(), parent: None, task: None, project: None, purpose: None,
    }).unwrap();
    let id = enqueue_region(&deps, parent.id, None, selection, spec(RegionOperation::Fill, 0)).await.unwrap();
    let done = deps.jobs.wait(&id, 10).await.unwrap();
    assert_eq!(done["status"], "error", "{done}");
    assert_eq!(done["error_details"]["code"], "engine_failed", "{done}");
    assert_eq!(*engine.calls.lock().unwrap(), [Operation::Fill]);
    assert_eq!(deps.library.list(&Query { limit: 10, with_purposes: true, ..Default::default() }).unwrap().works.len(), 1);
}

#[tokio::test]
async fn queued_impossible_grid_reports_no_alternative() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, false);
    engine.max_pixels.store(4095, Ordering::SeqCst);
    let work = deps.library.add(NewWork {
        image: Pixels::filled(1, 8192, 4, 64), shared_text: String::new(),
        recipe: json!({ "model": MODEL }), prompt: "narrow source".into(), operation: "create".into(),
        origin: Origin {
            engine: ENGINE.into(), engine_version: "test".into(), model: MODEL.into(), family: "mock".into(),
            place: "local".into(), seed: 7, settings: Default::default(),
        },
        timings: Timings::default(), parent: None, task: None, project: None, purpose: None,
    }).unwrap();
    let mut data = vec![0; 8192];
    data[1] = 255;
    let selection = Mask::new(1, 8192, data).unwrap();
    let mut spec = spec(RegionOperation::Fill, 0);
    spec.settings.context = RegionContext::Whole;
    spec.settings.expansion = 0;
    spec.settings.blend = 0;
    let job = enqueue_region(&deps, work.id, None, selection, spec).await.unwrap();
    let done = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(done["status"], "error", "{done}");
    assert_eq!(done["error_details"], json!({ "code": "region_invalid" }));
    assert!(engine.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn target_long_side_resizes_only_the_model_input_and_replays_on_the_model_grid() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine) = deps(root.path(), true, false);
    let source = Pixels::filled(384, 192, 4, 64);
    let mut coverage = vec![0; 384 * 192];
    for y in 60..132 {
        coverage[y * 384 + 120..y * 384 + 264].fill(255);
    }
    let selection = Mask::new(384, 192, coverage).unwrap();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.context = RegionContext::Whole;
    fill.settings.expansion = 0;
    fill.settings.blend = 0;
    fill.settings.target_long_side = Some(320);
    let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
    assert_eq!(run.recipe["area"]["target_long_side"], 320);
    assert_eq!((run.image.width, run.image.height), (384, 192));
    assert!(untouched_outside(&source, &run.image, &selection).unwrap().passed);
    let mut replay = RegionSpec {
        settings: serde_json::from_value(run.recipe["area"].clone()).unwrap(),
        options: serde_json::from_value(run.recipe["options"].clone()).unwrap(),
        ..fill
    };
    super::run_region(&deps, &source, &selection, &replay, &progress()).unwrap();
    engine.max_pixels.store(256 * 128, Ordering::SeqCst);
    super::run_region(&deps, &source, &selection, &replay, &progress()).unwrap();
    replay.settings.target_long_side = Some(520);
    assert!(super::run_region(&deps, &source, &selection, &replay, &progress()).is_err());
    let requests = engine.requests.lock().unwrap();
    let sizes: Vec<_> = requests.iter().map(|r| (r.width, r.height)).collect();
    assert_eq!(sizes, [(320, 160), (320, 160), (256, 128)]);
}

#[tokio::test]
async fn context_padding_is_measured_from_selection_and_cannot_trim_the_redraw() {
    let root = tempfile::tempdir().unwrap();
    let (deps, _) = deps(root.path(), true, true);
    let model = models::resolve(&deps.engines, MODEL).unwrap();
    let (source, selection) = scene();
    let mut fill = spec(RegionOperation::Fill, 0);
    fill.settings.expansion = 3;
    fill.settings.blend = 13;
    // Selection: [122, 134)². Redraw radius: 16.
    for (padding, rect) in [
        (0, (106, 106, 44, 44)), (8, (106, 106, 44, 44)), (16, (106, 106, 44, 44)), (32, (90, 90, 76, 76)),
    ] {
        fill.settings.context_padding = Some(padding);
        let patch = plan_areas(&source, &selection, &fill, &model, Step::NativeMask, &|| Ok(())).unwrap().next().unwrap().unwrap();
        assert_eq!(patch.bounds, (106, 106, 44, 44));
        assert_eq!(patch.cut.rect, rect);
    }
}

#[tokio::test]
async fn component_rois_match_full_canvas_feather_and_mask_sampling_even_in_whole_context() {
    let root = tempfile::tempdir().unwrap();
    let (deps, _) = deps(root.path(), true, true);
    let model = models::resolve(&deps.engines, MODEL).unwrap();
    let (width, height) = (305, 175);
    let source = Pixels::filled(width, height, 4, 64);
    let mut all = vec![0; (width * height) as usize];
    // First two components' expansion and blur overlap. The last touches the far corner.
    let mut individual = Vec::new();
    for (left, top, w, h, pressure) in [(0, 0, 3, 5, 64), (5, 1, 1, 1, 255), (301, 173, 4, 2, 128)] {
        let mut data = vec![0; all.len()];
        for y in top..top + h {
            for x in left..left + w {
                let i = (y * width + x) as usize;
                all[i] = pressure;
                data[i] = pressure;
            }
        }
        individual.push(Mask::new(width, height, data).unwrap());
    }
    let selection = Mask::new(width, height, all).unwrap();
    let mut fill = spec(RegionOperation::Fill, 2);
    fill.settings.each_area = true;
    fill.settings.context_padding = Some(40);
    let settings = AreaSettings::from(&fill.settings);
    for context in [RegionContext::SelectionBounds, RegionContext::Whole] {
        fill.settings.context = context;
        let patches = plan_areas(&source, &selection, &fill, &model, Step::NativeMask, &|| Ok(())).unwrap();
        assert_eq!(patches.len(), individual.len());
        for (patch, reference) in patches.zip(&individual) {
            let patch = patch.unwrap();
            let redraw = area(reference, &settings);
            assert_eq!(Some(patch.bounds), redraw.bounds());
            assert_eq!(patch.picked, cropped_mask(reference, patch.bounds).unwrap());
            assert_eq!(patch.redraw, cropped_mask(&redraw, patch.bounds).unwrap());
            assert!(patch.picked.data().len() < selection.data().len() / 8);
            let weights = blend_weights(reference, &settings);
            assert_eq!(patch.weights.data, rect_data(&weights.data, width, patch.bounds));
            let full = (0, 0, width, height);
            assert_eq!(patch.cut.rect, if context == RegionContext::Whole { full } else { expanded(reference.bounds().unwrap(), (width, height), 40) });
            for step in [Step::NativeMask, Step::MarkedReference, Step::ReferenceOnly] {
                let local = coverage(&patch.picked, patch.bounds, &patch.cut, settings.expansion, step).unwrap();
                let expected = coverage(reference, full, &patch.cut, settings.expansion, step).unwrap();
                assert_eq!(local, expected);
            }
        }
    }
}

#[tokio::test]
async fn context_padding_exposes_neighbours_without_widening_the_edit_on_any_route() {
    let mut source = Pixels::filled(384, 256, 4, 255);
    let mut coverage = vec![0; 384 * 256];
    for (i, pixel) in source.data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (i % 384, i / 384);
        pixel.copy_from_slice(&[x as u8, y as u8, 115, 220]);
        if (16..112).contains(&x) && (80..144).contains(&y) {
            coverage[i] = 255;
        }
    }
    let selection = Mask::new(384, 256, coverage).unwrap();
    for op in [Operation::Fill, Operation::Refine, Operation::Edit, Operation::Create] {
        let root = tempfile::tempdir().unwrap();
        let (deps, engine) = deps_with(root.path(), op == Operation::Fill, op == Operation::Edit, op == Operation::Refine);
        engine.reference_only.store(op == Operation::Create, Ordering::SeqCst);
        let mut fill = spec(RegionOperation::Fill, 0);
        fill.options.prompt = "two contrasting panes".into();
        fill.options.strength = 0.75;
        fill.settings.expansion = 0;
        fill.settings.blend = 0;
        fill.settings.context_padding = Some(32);
        fill.settings.target_long_side = Some(144);
        let run = super::run_region(&deps, &source, &selection, &fill, &progress()).unwrap();
        assert_eq!(run.recipe["area"]["context_padding"], 32);
        assert_eq!((run.image.width, run.image.height), (384, 256));
        assert!(untouched_outside(&source, &run.image, &selection).unwrap().passed, "{op:?}");
        assert_ne!(run.image, source, "{op:?}");
        let requests = engine.requests.lock().unwrap();
        let [input] = requests.as_slice() else { panic!("expected one edit") };
        assert_eq!(input.operation, op);
        // Left margin clips at x=0; the remaining 16 px are not moved to the right.
        assert_eq!((input.width, input.height), (144, 128));
        if let Some(crop) = &input.source {
            assert_eq!(crop.strength, 0.75);
            assert_eq!(crop.image.pixel(0, 0), &[0, 48, 115]);
            assert_eq!(crop.image.pixel(143, 127), &[143, 175, 115]);
        }
        if op == Operation::Fill {
            let mask = &input.mask.as_ref().unwrap().image;
            for (i, &value) in mask.data.iter().enumerate() {
                let inside = (16..112).contains(&(i % 144)) && (32..96).contains(&(i / 144));
                assert_eq!(value, if inside { 255 } else { 0 });
            }
        }
    }
}
