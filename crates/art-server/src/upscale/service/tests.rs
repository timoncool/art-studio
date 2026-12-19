use std::sync::Mutex;

use art_engine_api::{Engine, EngineManifest, Fit, Loaded, MemoryBudget, ModelFile, ModelSet, Output, Plan};
use art_engine_mock::MockEngine;

use super::*;
use crate::{engines::Engines, AppState};

fn deps(root: &std::path::Path) -> Deps {
    let state = AppState::new(root);
    Deps {
        vision: state.vision.clone(),
        jobs: state.jobs, engines: Arc::new(Engines::bare()), library: state.library, assets: state.assets,
        previews: state.previews, tasks: state.tasks, prompts: state.prompts,
    }
}

fn picture(deps: &Deps, image: Pixels, parent: Option<Parent>) -> String {
    let mut new = library::tests::new_work("source", 11);
    new.image = image;
    new.task = None;
    new.parent = parent;
    deps.library.add(new).unwrap().id
}

fn pixels(deps: &Deps, id: &str) -> Pixels {
    library::read_pixels(&deps.library.image(id).unwrap(), 4).unwrap()
}

fn works_count(deps: &Deps) -> usize {
    let query = library::Query { limit: 10, with_purposes: true, ..Default::default() };
    deps.library.list(&query).unwrap().works.len()
}

#[test]
fn lanczos_preserves_visible_colour_at_transparent_edges() {
    let source = RgbaImage::from_fn(4, 4, |x, _| {
        if x < 2 { image::Rgba([255, 20, 0, 255]) } else { image::Rgba([0, 0, 255, 0]) }
    });
    assert_eq!(resize_rgba(source.clone(), source.dimensions()), source);
    let resized = resize_rgba(source, (16, 16));
    let mut transition = 0;
    for pixel in resized.pixels() {
        if (1..255).contains(&pixel[3]) {
            transition += 1;
            let [red, green, blue, _] = pixel.0;
            assert_eq!((red, blue), (255, 0));
            assert!(green.abs_diff(20) <= 1);
        }
    }
    assert!(transition > 0);
    let low_alpha = image::Rgba([127, 42, 63, 1]);
    assert!(resize_rgba(RgbaImage::from_pixel(2, 2, low_alpha), (8, 8)).pixels().all(|pixel| *pixel == low_alpha));
}

fn enlargement(source: &str, mode: &str, scale: Value) -> Value {
    json!({ "source_work": source, "mode": mode, "scale": scale })
}

async fn queue_enlargement(deps: &Deps, asked: Value) -> Result<String, Failure> {
    enqueue(deps.clone(), RequestKind::Enlarge(serde_json::from_value(asked).unwrap()), None).await
}

const UPSCALER_ENGINE: &str = art_engine_sdcpp::ENGINE_ID;

struct UpscalerFixture {
    mock: MockEngine,
    requests: Mutex<Vec<Request>>,
}

impl Engine for UpscalerFixture {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.mock.describe();
        manifest.id = art_engine_sdcpp::ENGINE_ID.into();
        manifest.version = "fixture-build".into();
        manifest.families[0].caps.upscale = true;
        manifest
    }

    fn probe(&self, path: &std::path::Path) -> Result<ModelFile, EngineError> { self.mock.probe(path) }

    fn plan(&self, _: &ModelSet, request: &Request, _: &MemoryBudget) -> Result<Plan, EngineError> {
        art_engine_api::validate(&self.describe().families[0], request)?;
        Ok(Plan { fit: Fit::Fits, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "synthetic".into() })
    }

    fn load(&self, _: &ModelSet, _: &MemoryBudget) -> Result<(), EngineError> { Ok(()) }
    fn unload(&self) {}
    fn loaded(&self) -> Option<Loaded> { None }

    fn run(&self, request: &Request, _: &CancelFlag, _: &mut dyn Sink) -> Result<Output, EngineError> {
        self.requests.lock().unwrap().push(request.clone());
        let factor = request.upscale.as_ref().ok_or_else(|| EngineError::BadRequest { field: "upscale".into(), detail: "missing".into() })?.factor;
        let source = &request.source.as_ref().ok_or_else(|| EngineError::BadRequest { field: "source".into(), detail: "missing".into() })?.image;
        let (width, height) = (source.width * factor, source.height * factor);
        let data = vec![77u8; width as usize * height as usize * 3];
        Ok(Output {
            image: Pixels::new(width, height, 3, data).unwrap(), seed: request.seed, timings: Timings::default(),
            peak_vram_bytes: None, peak_source: None, settings: Default::default(),
        })
    }
}

fn upscaler_deps(root: &std::path::Path) -> (Deps, Arc<UpscalerFixture>) {
    let mut deps = deps(root);
    let fixture = Arc::new(UpscalerFixture { mock: MockEngine::new(std::time::Duration::ZERO), requests: Mutex::new(Vec::new()) });
    deps.engines = Arc::new(Engines::bare().with_replaced(crate::engines::Entry {
        id: art_engine_sdcpp::ENGINE_ID.into(), engine: fixture.clone(), own_sets: Vec::new(),
    }));
    (deps, fixture)
}

#[tokio::test]
async fn upscaler_mode_runs_the_engine_upscaler_with_the_installed_asset_and_keeps_alpha() {
    let root = tempfile::tempdir().unwrap();
    let (deps, fixture) = upscaler_deps(root.path());
    let dir = root.path().join("models/upscaler/other");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Test.pth"), b"fake upscaler weights").unwrap();
    let _ = deps.assets.scan().unwrap();
    let assets = deps.assets.list(&crate::assets::Filter { kind: Some(Kind::Upscaler), ..Default::default() }).unwrap();
    let asset = assets.first().expect("installed upscaler asset").id.clone();
    let source = picture(&deps, Pixels::filled(8, 4, 4, 42), None);
    let mut asked = enlargement(&source, "upscaler", json!({ "kind": "factor", "factor": 2 }));
    asked["upscaler_asset"] = json!(asset);
    let job = queue_enlargement(&deps, asked).await.unwrap();
    let end = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["mode"], "upscaler");
    assert_eq!((end["result"]["width"].as_u64().unwrap(), end["result"]["height"].as_u64().unwrap()), (16, 8));
    let id = end["result"]["work_id"].as_str().unwrap();
    let saved = deps.library.get(id).unwrap().work;
    assert_eq!(saved.origin.engine, UPSCALER_ENGINE);
    assert_eq!(saved.origin.model, asset);
    assert_eq!(saved.recipe["upscaler_asset"], asset);
    let output = pixels(&deps, id);
    assert_eq!((output.width, output.height), (16, 8));
    assert!(output.data.as_chunks::<4>().0.iter().all(|pixel| pixel[0] == 77 && pixel[3] == 42), "upscaled RGB with the source alpha");
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].operation, Operation::Upscale);
    assert_eq!(requests[0].upscale.as_ref().unwrap().factor, 2);
}

#[tokio::test]
async fn unsupported_upscaler_format_is_rejected_without_starting_a_worker() {
    let root = tempfile::tempdir().unwrap();
    let (deps, fixture) = upscaler_deps(root.path());
    let dir = root.path().join("models/upscaler/other");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Test.onnx"), b"unsupported").unwrap();
    deps.assets.scan().unwrap();
    let assets = deps.assets.list(&crate::assets::Filter { kind: Some(Kind::Upscaler), ..Default::default() }).unwrap();
    let source = picture(&deps, Pixels::filled(16, 8, 4, 91), None);
    let mut asked = enlargement(&source, "upscaler", json!({ "kind": "factor", "factor": 2 }));
    asked["upscaler_asset"] = json!(assets[0].id);
    let error = queue_enlargement(&deps, asked).await.unwrap_err();
    assert_eq!(error.code, "upscale_method_unavailable");
    assert!(fixture.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn upscaler_mode_refuses_unknown_and_non_upscaler_assets_before_queuing() {
    let root = tempfile::tempdir().unwrap();
    let (deps, fixture) = upscaler_deps(root.path());
    let lora = root.path().join("models/lora/other/paint.safetensors");
    std::fs::create_dir_all(lora.parent().unwrap()).unwrap();
    std::fs::write(&lora, crate::assets::tests::tiny_safetensors(json!({ "made_for": "test" }))).unwrap();
    deps.assets.scan().unwrap();
    let assets = deps.assets.scan().unwrap().assets;
    let lora_id = assets.iter().find(|asset| asset.file.ends_with("paint.safetensors")).unwrap().id.clone();
    let source = picture(&deps, Pixels::filled(8, 4, 4, 42), None);
    for (patch, expected) in [
        (json!({}), "upscaler_asset"),
        (json!({ "upscaler_asset": "" }), "upscaler_asset"),
        (json!({ "upscaler_asset": "00000000000000000000000000000000" }), "upscaler_asset"),
        (json!({ "upscaler_asset": lora_id }), "not an installed upscaler"),
    ] {
        let mut asked = enlargement(&source, "upscaler", json!({ "kind": "factor", "factor": 2 }));
        for (key, value) in patch.as_object().unwrap() {
            asked[key] = value.clone();
        }
        let error = queue_enlargement(&deps, asked).await.unwrap_err();
        assert_eq!(error.code, "upscale_request_invalid", "{expected}: {error:?}");
        assert!(error.detail.contains(expected), "{expected}: {error:?}");
    }
    let mut wrong_mode = enlargement(&source, "fast", json!({ "kind": "factor", "factor": 2 }));
    wrong_mode["upscaler_asset"] = json!(lora_id);
    let error = queue_enlargement(&deps, wrong_mode).await.unwrap_err();
    assert_eq!(error.code, "upscale_request_invalid");
    assert!(error.detail.contains("upscaler_asset"), "{error:?}");
    let mut options = enlargement(&source, "upscaler", json!({ "kind": "factor", "factor": 2 }));
    options["upscaler_asset"] = json!(lora_id);
    options["options"] = json!({ "model": "mock", "strength": 0.5 });
    let error = queue_enlargement(&deps, options).await.unwrap_err();
    assert_eq!(error.code, "upscale_request_invalid");
    assert!(error.detail.contains("options"), "{error:?}");
    assert!(fixture.requests.lock().unwrap().is_empty());
    assert_eq!(works_count(&deps), 1);
}

#[test]
fn an_odd_overlap_does_not_shift_the_upscaled_picture() {
    let tile = Tile { x: 3, y: 1, w: 4, h: 4 };
    let crop = Tile { x: 1, y: 0, w: 3, h: 3 };
    let pixels = RgbaImage::from_fn(6, 6, |x, y| image::Rgba([x as u8 + 2, y as u8, 0, 255]));
    let result = fit_upscale_tile(pixels, tile, crop, (8, 8), (16, 16));
    assert_eq!(result.dimensions(), (4, 4));
    assert_eq!(result.get_pixel(0, 0).0, [3, 1, 0, 255]);
    assert_eq!(result.get_pixel(3, 3).0, [6, 4, 0, 255]);
}

#[tokio::test]
async fn upscaler_mode_tiles_overlaps_and_keeps_alpha_at_the_exact_target_size() {
    let root = tempfile::tempdir().unwrap();
    let (deps, fixture) = upscaler_deps(root.path());
    let dir = root.path().join("models/upscaler/other");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Tile.pth"), b"fake upscaler weights").unwrap();
    deps.assets.scan().unwrap();
    let asset = deps.assets.list(&crate::assets::Filter { kind: Some(Kind::Upscaler), ..Default::default() }).unwrap()[0].id.clone();
    let source_image = RgbaImage::from_fn(100, 60, |x, _| image::Rgba([10, 20, 30, if x < 50 { 220 } else { 40 }]));
    let expected_alpha = |x: u32| if x < 50 { 220 } else { 40 };
    let source = picture(&deps, Pixels { width: 100, height: 60, channels: 4, data: source_image.into_raw() }, None);
    let mut asked = enlargement(&source, "upscaler", json!({ "kind": "factor", "factor": 2 }));
    asked["upscaler_asset"] = json!(asset);
    asked["tile"] = json!(64);
    asked["overlap"] = json!(16);
    let job = queue_enlargement(&deps, asked).await.unwrap();
    let end = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["mode"], "upscaler");
    let id = end["result"]["work_id"].as_str().unwrap();
    let saved = deps.library.get(id).unwrap().work;
    assert_eq!((saved.width, saved.height), (200, 120));
    assert_eq!(saved.recipe["tile"], 64);
    assert_eq!(saved.recipe["overlap"], 16);
    assert_eq!(saved.recipe["upscaler_asset"], asset);
    assert_eq!(saved.recipe["upscaler"]["asset"], asset);
    assert_eq!(saved.recipe["upscaler"]["engine"], UPSCALER_ENGINE);
    let tiles: Vec<_> = crate::upscale::tiles::plan((200, 120), 64, 16);
    assert_eq!(tiles.len(), 12);
    assert_eq!(saved.recipe["passes"].as_array().unwrap().len(), tiles.len());
    assert_eq!(saved.recipe["passes"][0]["origin"]["model"], asset);
    assert_eq!(saved.recipe["passes"][0]["origin"]["engine"], UPSCALER_ENGINE);
    let output = pixels(&deps, id);
    assert_eq!((output.width, output.height, output.channels), (200, 120, 4));
    for pixel in output.data.as_chunks::<4>().0 {
        assert!(pixel[0].abs_diff(77) <= 1 && pixel[1].abs_diff(77) <= 1 && pixel[2].abs_diff(77) <= 1, "{pixel:?}");
    }
    assert!(output.pixel(0, 0)[3].abs_diff(expected_alpha(0)) <= 1, "{:?}", output.pixel(0, 0));
    assert!(output.pixel(199, 0)[3].abs_diff(expected_alpha(199)) <= 1, "{:?}", output.pixel(199, 0));
    assert!(output.pixel(0, 119)[3].abs_diff(expected_alpha(0)) <= 1, "{:?}", output.pixel(0, 119));
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.len(), tiles.len());
    for request in requests.iter() {
        assert_eq!(request.operation, Operation::Upscale);
        assert_eq!(request.upscale.as_ref().unwrap().factor, 2);
        assert_eq!(request.upscale.as_ref().unwrap().model.as_deref(), Some(dir.join("Tile.pth").as_path()));
        assert_eq!(request.source.as_ref().unwrap().image.channels, 3);
    }
}

#[tokio::test]
async fn upscaler_mode_replays_the_saved_work_and_refuses_broken_receipts() {
    let root = tempfile::tempdir().unwrap();
    let (deps, fixture) = upscaler_deps(root.path());
    let dir = root.path().join("models/upscaler/other");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Replay.pth"), b"fake upscaler weights").unwrap();
    deps.assets.scan().unwrap();
    let asset = deps.assets.list(&crate::assets::Filter { kind: Some(Kind::Upscaler), ..Default::default() }).unwrap()[0].id.clone();
    let source = picture(&deps, Pixels::filled(16, 8, 4, 91), None);
    let mut asked = enlargement(&source, "upscaler", json!({ "kind": "width", "width": 37 }));
    asked["upscaler_asset"] = json!(asset);
    asked["tile"] = json!(48);
    asked["overlap"] = json!(8);
    let job = queue_enlargement(&deps, asked).await.unwrap();
    let end = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let saved_id = end["result"]["work_id"].as_str().unwrap();
    let saved = deps.library.get(saved_id).unwrap().work;
    assert_eq!((saved.width, saved.height), (37, 19));
    let output = pixels(&deps, saved_id);
    assert_eq!((output.width, output.height), (37, 19));
    assert!(output.data.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 91));

    let replay = RequestKind::replay_saved(&saved, None).unwrap();
    let job = enqueue(deps.clone(), replay, None).await.unwrap();
    let end = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let replayed_id = end["result"]["work_id"].as_str().unwrap();
    let replayed = deps.library.get(replayed_id).unwrap().work;
    assert_eq!(replayed.recipe["upscaler_asset"], asset);
    assert_eq!(replayed.recipe["tile"], 48);
    assert_eq!(replayed.recipe["overlap"], 8);
    assert_eq!(replayed.recipe["mode"], "upscaler");
    assert_eq!((replayed.width, replayed.height), (saved.width, saved.height));
    assert_eq!(pixels(&deps, replayed_id), output);
    assert_eq!(fixture.requests.lock().unwrap().len(), 2);

    let add_saved = |recipe: Value| {
        let mut entry = library::tests::new_work("saved upscaler", 4);
        entry.recipe = recipe;
        entry.operation = "upscale".into();
        entry.parent = Some(Parent { work: source.clone(), relation: "upscale".into() });
        let id = deps.library.add(entry).unwrap().id;
        deps.library.get(&id).unwrap().work
    };
    let mut with_options = saved.recipe.clone();
    with_options["options"] = json!({ "model": "mock", "strength": 0.5, "seed": 1, "steps": 1 });
    let error = RequestKind::replay_saved(&add_saved(with_options), None).err().unwrap();
    assert_eq!(error.code, "upscale_request_invalid", "{error:?}");
    let mut without_asset = saved.recipe.clone();
    without_asset.as_object_mut().unwrap().remove("upscaler_asset");
    let error = RequestKind::replay_saved(&add_saved(without_asset), None).err().unwrap();
    assert_eq!(error.code, "upscale_request_invalid", "{error:?}");
    let mut half_tile = saved.recipe.clone();
    half_tile.as_object_mut().unwrap().remove("overlap");
    let error = RequestKind::replay_saved(&add_saved(half_tile), None).err().unwrap();
    assert_eq!(error.code, "upscale_request_invalid", "{error:?}");
    let mut missing_layout = saved.recipe.clone();
    missing_layout.as_object_mut().unwrap().remove("tile");
    missing_layout.as_object_mut().unwrap().remove("overlap");
    let error = RequestKind::replay_saved(&add_saved(missing_layout), None).err().unwrap();
    assert_eq!(error.code, "upscale_request_invalid", "{error:?}");
    let mut unknown_asset = saved.recipe.clone();
    unknown_asset["upscaler_asset"] = json!("00000000000000000000000000000000");
    let broken = add_saved(unknown_asset);
    let replay = RequestKind::replay_saved(&broken, None).unwrap();
    let error = enqueue(deps.clone(), replay, None).await.unwrap_err();
    assert_eq!(error.code, "upscale_request_invalid", "{error:?}");
    assert!(error.detail.contains("upscaler_asset"), "{error:?}");
}

#[tokio::test]
async fn fast_uses_exact_dimensions_and_requires_no_engine() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source_image = Pixels::filled(80, 50, 4, 37);
    let original = picture(&deps, Pixels::filled(160, 104, 4, 75), None);
    let reduced = picture(&deps, source_image.clone(), Some(Parent { work: original, relation: "refine".into() }));
    let standalone = picture(&deps, source_image.clone(), None);
    for (scale, expected, source) in [
        (json!({ "kind": "factor", "factor": 1.5 }), (120, 75), &reduced),
        (json!({ "kind": "factor", "factor": 2 }), (160, 100), &reduced),
        (json!({ "kind": "factor", "factor": 4 }), (320, 200), &reduced),
        (json!({ "kind": "width", "width": 96 }), (96, 60), &reduced),
        (json!({ "kind": "size", "width": 160, "height": 75 }), (120, 75), &reduced),
        (json!({ "kind": "source_size", "width": 160, "height": 104 }), (160, 104), &reduced),
        (json!({ "kind": "source_size", "width": 80, "height": 50 }), (80, 50), &standalone),
    ] {
        let job = queue_enlargement(&deps, enlargement(source, "fast", scale)).await.unwrap();
        let end = deps.jobs.wait(&job, 10).await.unwrap();
        assert_eq!(end["status"], "done", "{end}");
        let result = &end["result"];
        assert_eq!(result["mode"], "fast");
        assert_eq!(result["work_id"], result["work"]);
        let id = result["work_id"].as_str().unwrap();
        assert_ne!(id, source);
        assert_eq!((result["width"].as_u64().unwrap() as u32, result["height"].as_u64().unwrap() as u32), expected);
        let saved = deps.library.get(id).unwrap().work;
        assert_eq!(saved.origin.engine, "art-studio");
        assert!(saved.origin.model.is_empty());
        assert_eq!(saved.recipe["filter"], "lanczos3");
        assert_eq!(saved.parent.unwrap().work, source.as_str());
        assert_eq!(pixels(&deps, id), Pixels::filled(expected.0, expected.1, 4, 37));
    }
    assert_eq!(pixels(&deps, &reduced), source_image);
    for (scale, code) in [
        (json!({ "kind": "factor", "factor": 3 }), "upscale_request_invalid"),
        (json!({ "kind": "size", "width": 79, "height": 1000 }), "upscale_not_larger"),
        (json!({ "kind": "source_size", "width": 80, "height": 50 }), "upscale_request_invalid"),
    ] {
        assert_eq!(queue_enlargement(&deps, enlargement(&reduced, "fast", scale)).await.unwrap_err().code, code);
    }
    let mut with_tile = enlargement(&reduced, "fast", json!({ "kind": "factor", "factor": 2 }));
    with_tile["tile"] = json!(512);
    assert_eq!(queue_enlargement(&deps, with_tile).await.unwrap_err().code, "upscale_request_invalid");
}

#[tokio::test]
async fn detail_is_one_refine_and_huge_preserves_uniform_overlaps_and_crops_padded_edges() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source = Pixels::filled(64, 32, 4, 42);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let taken = seen.clone();
    let progress: ProgressFn = Arc::new(move |step| taken.lock().unwrap().push(step));
    let mut asked = enlargement("unused", "detail", json!({ "kind": "factor", "factor": 2 }));
    asked["options"] = json!({ "model": "mock", "strength": 0.8, "steps": 1, "seed": 7, "prompt": "detailed stone", "raw": {"detail": 2} });
    let detail: Enlargement = serde_json::from_value(asked.clone()).unwrap();
    let output = enlarge(&deps, source.clone(), &detail, (128, 64), None, &progress).unwrap();
    assert_ne!(output.image, Pixels::filled(128, 64, 4, 42));
    assert_eq!(output.origin.engine, "mock");
    assert_eq!(output.origin.seed, 7);
    assert_eq!(output.recipe["options"]["raw"]["detail"], 2);
    assert_eq!(output.recipe["passes"].as_array().unwrap().len(), 1);
    assert!(output.image.data.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 42));

    asked["mode"] = json!("huge");
    asked["options"]["strength"] = json!(0.0001);
    asked["tile"] = json!(64);
    asked["overlap"] = json!(16);
    let huge: Enlargement = serde_json::from_value(asked).unwrap();
    let size = (130, 46);
    let output = enlarge(&deps, source, &huge, size, huge.tiles(size).unwrap(), &progress).unwrap();
    assert_eq!(output.image, Pixels::filled(130, 46, 4, 42));
    let order: Vec<_> = output.recipe["passes"].as_array().unwrap().iter().map(|pass| {
        (pass["x"].as_u64().unwrap(), pass["width"].as_u64().unwrap(), pass["height"].as_u64().unwrap())
    }).collect();
    assert_eq!(order, [(0, 64, 46), (48, 64, 46), (66, 64, 46)]);
    let seen = seen.lock().unwrap();
    let beginnings: Vec<_> = seen.iter().filter(|step| step["stage"] == "starting_engine")
        .map(|step| (step["tile"].as_u64().unwrap(), step["tiles"].as_u64().unwrap())).collect();
    assert_eq!(beginnings, [(1, 1), (1, 3), (2, 3), (3, 3)]);
}

#[tokio::test]
async fn invalid_model_and_geometry_are_refused_before_resampling() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source = Pixels::filled(64, 32, 4, 42);
    let progress: ProgressFn = Arc::new(|event| panic!("rejected request started processing: {event}"));

    for (mode, model, size, code) in [
        ("detail", "missing-model", (128, 64), "unknown_model"),
        ("detail", "mock", (130, 64), "geometry_refused"),
        ("huge", "mock", (130, 128), "upscale_method_unavailable"),
    ] {
        let mut asked = enlargement("unused", mode, json!({ "kind": "factor", "factor": 2 }));
        asked["options"] = json!({ "model": model, "strength": 0.5 });
        if mode == "huge" {
            asked["tile"] = json!(65);
            asked["overlap"] = json!(16);
        }
        let asked: Enlargement = serde_json::from_value(asked).unwrap();
        let result = enlarge(&deps, source.clone(), &asked, size, asked.tiles(size).unwrap(), &progress);
        assert_eq!(result.err().unwrap().code, code);
    }
}

#[tokio::test]
async fn failed_and_cancelled_tile_jobs_do_not_publish() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source_image = Pixels::filled(64, 48, 4, 81);
    let source = picture(&deps, source_image.clone(), None);
    let mut asked = enlargement(&source, "huge", json!({ "kind": "factor", "factor": 2 }));
    asked["tile"] = json!(64);
    asked["overlap"] = json!(16);
    asked["options"] = json!({ "model": "mock", "strength": 0.5, "steps": 1, "seed": 7, "raw": {"not_a_setting": true} });
    let job = queue_enlargement(&deps, asked.clone()).await.unwrap();
    let rejected = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(rejected["status"], "error", "{rejected}");
    assert_eq!(rejected["error_details"]["code"], "unknown_setting");

    asked["options"].as_object_mut().unwrap().remove("raw");
    asked["options"]["steps"] = json!(200);
    let job = queue_enlargement(&deps, asked).await.unwrap();
    let sub = deps.jobs.subscribe(&job).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        let mut events = sub.rx;
        loop {
            if let Ok(event) = events.recv().await {
                if event["stage"] == "sampling" && event["tile"] == 1 {
                    break;
                }
            }
        }
    }).await.unwrap();
    deps.jobs.cancel(&job).await.unwrap();
    let cancelled = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(cancelled["status"], "cancelled", "{cancelled}");
    assert_eq!(pixels(&deps, &source), source_image);
    assert_eq!(works_count(&deps), 1);
}

const TILE_ENGINE: &str = "tile-fixture";
const TILE_MODELS: [&str; 2] = ["tile-stone", "tile-metal"];

struct TileFixture {
    mock: MockEngine,
    requests: Mutex<Vec<(String, Request)>>,
    fail_second: std::sync::atomic::AtomicBool,
}

impl Engine for TileFixture {
    fn describe(&self) -> EngineManifest {
        let mut manifest = self.mock.describe();
        manifest.id = TILE_ENGINE.into();
        manifest.families[0].caps.lora = true;
        manifest.families[0].caps.max_refine_strength = Some(0.75);
        manifest
    }

    fn probe(&self, path: &std::path::Path) -> Result<ModelFile, EngineError> {
        self.mock.probe(path)
    }

    fn plan(&self, _: &ModelSet, request: &Request, _: &MemoryBudget) -> Result<Plan, EngineError> {
        art_engine_api::validate(&self.describe().families[0], request)?;
        Ok(Plan { fit: Fit::Fits, vram_bytes: 0, ram_bytes: 0, seconds: None, strategy: "fixture".into() })
    }

    fn load(&self, set: &ModelSet, budget: &MemoryBudget) -> Result<(), EngineError> {
        self.mock.load(set, budget)
    }

    fn unload(&self) {
        self.mock.unload();
    }

    fn loaded(&self) -> Option<Loaded> {
        self.mock.loaded()
    }

    fn run(&self, request: &Request, _: &CancelFlag, _: &mut dyn Sink) -> Result<Output, EngineError> {
        let set = self.loaded().unwrap().set;
        self.requests.lock().unwrap().push((set.clone(), request.clone()));
        let second = set == TILE_MODELS[1];
        if second && self.fail_second.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(EngineError::Backend { code: "fixture".into(), detail: "later tile".into() });
        }
        Ok(Output {
            image: Pixels::filled(request.width, request.height, 3, if second { 224 } else { 32 }),
            seed: request.seed,
            timings: Timings::default(),
            peak_vram_bytes: None,
            peak_source: None,
            settings: Default::default(),
        })
    }
}

fn tile_fixture(root: &std::path::Path) -> (Deps, Arc<TileFixture>, Pixels, Value, PathBuf) {
    let mut deps = deps(root);
    let engine = Arc::new(TileFixture {
        mock: MockEngine::new(std::time::Duration::ZERO),
        requests: Mutex::new(Vec::new()),
        fail_second: std::sync::atomic::AtomicBool::new(false),
    });
    let own_sets = TILE_MODELS.into_iter().map(|id| ModelSet { id: id.into(), ..MockEngine::set() }).collect();
    deps.engines = Arc::new(Engines::bare_with(crate::engines::Entry { id: TILE_ENGINE.into(), engine: engine.clone(), own_sets }));
    let file = root.join("models/lora/other/grain.safetensors");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, crate::assets::tests::tiny_safetensors(json!({ "made_for": "tile fixture" }))).unwrap();
    deps.assets.scan().unwrap();
    let assets = deps.assets.scan().unwrap().assets;
    let lora = &assets.iter().find(|asset| asset.file.ends_with("grain.safetensors")).unwrap().id;
    let image = RgbaImage::from_fn(920, 23, |x, y| image::Rgba([(x % 251) as u8, (y * 11) as u8, 101, 255]));
    let original = Pixels { width: image.width(), height: image.height(), channels: 4, data: image.into_raw() };
    let source = picture(&deps, original.clone(), None);
    let mut asked = enlargement(&source, "huge", json!({ "kind": "factor", "factor": 2 }));
    asked["options"] = json!({ "model": "mock", "prompt": "whole image", "strength": 0.5, "seed": 81, "steps": 3 });
    asked["tile_recipe"] = json!({
        "version": 1, "tile": 1024,
        "tiles": [
            { "x": 0, "y": 0, "width": 1024, "height": 46, "strength": 0.25,
              "source_crop": { "source_work": source, "x": 0, "y": 0, "width": 1024, "height": 46 },
              "material_prompt": "stone", "region_prompt": "mortar", "model": TILE_MODELS[0],
              "loras": [{ "asset": lora, "weight": -0.5 }] },
            { "x": 816, "y": 0, "width": 1024, "height": 46, "strength": 0.75,
              "source_crop": { "source_work": source, "x": 816, "y": 0, "width": 1024, "height": 46 },
              "material_prompt": "metal", "model": TILE_MODELS[1], "loras": [] }
        ]
    });
    (deps, engine, original, asked, file)
}

fn tiled_request(asked: Value) -> RequestKind {
    RequestKind::EnlargeTiles(serde_json::from_value(asked).unwrap())
}

#[tokio::test]
async fn huge_tile_recipe_replays_exact_engine_inputs_and_overlap() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine, original, asked, lora) = tile_fixture(root.path());
    assert!(serde_json::from_value::<Enlargement>(asked.clone()).is_err());
    let queued = tiled_request(asked.clone()).enqueue_fresh_task(deps.clone(), "tile-fresh".into(), true).await.unwrap();
    let end = deps.jobs.wait(queued["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let work = deps.library.get(end["result"]["work"].as_str().unwrap()).unwrap().work;
    assert_eq!(work.recipe["overlap"], 208);
    assert_eq!(work.recipe["tile_recipe"]["overlap"], 208);
    assert_eq!(work.recipe["tile_recipe"]["tiles"], asked["tile_recipe"]["tiles"]);
    assert_eq!(work.recipe["tile_recipe"], queued["recipe"]["tile_recipe"]);
    assert!(replay(&work.recipe, None, None).is_err());
    let canvas = imageops::resize(
        &RgbaImage::from_raw(original.width, original.height, original.data).unwrap(),
        1840, 46, imageops::FilterType::Lanczos3,
    );
    let first = std::mem::take(&mut *engine.requests.lock().unwrap());
    assert_eq!(first.len(), 2);
    for ((set, request), (x, prompt, strength, model)) in first.iter().zip([
        (0, "stone\nmortar", 0.25, TILE_MODELS[0]), (816, "metal", 0.75, TILE_MODELS[1]),
    ]) {
        assert_eq!(set, model);
        assert_eq!((request.width, request.height, request.steps, request.seed), (1024, 64, 3, 81));
        assert_eq!((request.operation, request.prompt.as_str()), (Operation::Refine, prompt));
        assert!(request.references.is_empty());
        let source = request.source.as_ref().unwrap();
        assert_eq!((source.image.width, source.image.height, source.image.channels, source.strength), (1024, 64, 3, strength));
        let expected: Vec<_> = (0..64).flat_map(|y| {
            let canvas = &canvas;
            (x..x + 1024).flat_map(move |x| {
                let [r, g, b, _] = canvas.get_pixel(x, y.min(45)).0;
                [r, g, b]
            })
        }).collect();
        assert_eq!(source.image.data, expected);
    }
    assert_eq!(first[0].1.loras, [art_engine_api::Lora { path: lora, weight: -0.5 }]);
    assert!(first[1].1.loras.is_empty());
    assert_eq!(work.recipe["passes"][0]["origin"]["model"], TILE_MODELS[0]);
    assert_eq!(work.recipe["passes"][1]["origin"]["model"], TILE_MODELS[1]);
    let output = pixels(&deps, &work.id);
    for y in 0..46 {
        for x in 0..1840 {
            let right = if x < 816 {
                0.0
            } else if x >= 1024 {
                1.0
            } else {
                ((f64::from(x - 816) + 0.5) * std::f64::consts::FRAC_PI_2 / 208.0).sin().powi(2)
            };
            let expected = (32.0 + 192.0 * right).round() as u8;
            assert_eq!(output.pixel(x, y), &[expected, expected, expected, 255]);
        }
    }

    let replay = RequestKind::replay_saved(&work, None).unwrap();
    let job = enqueue(deps.clone(), replay, None).await.unwrap();
    let end = deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    let replayed = end["result"]["work"].as_str().unwrap();
    assert_eq!(pixels(&deps, replayed), output);
    let seen = engine.requests.lock().unwrap();
    assert_eq!(seen.len(), first.len());
    for ((set, request), (prior_set, prior)) in seen.iter().zip(&first) {
        assert_eq!(set, prior_set);
        let (mut request, mut prior) = (request.clone(), prior.clone());
        let (source, expected) = (request.source.take().unwrap(), prior.source.take().unwrap());
        assert_eq!(source.strength, expected.strength);
        assert!(source.image == expected.image, "replay changed the source crop");
        assert_eq!(format!("{request:?}"), format!("{prior:?}"));
    }
}

#[tokio::test]
async fn huge_tile_recipe_refuses_invalid_later_tiles_before_any_run() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine, _, asked, _) = tile_fixture(root.path());
    for (path, value) in [
        ("/tile_recipe/version", json!(2)),
        ("/tile_recipe/tile", json!(512)),
        ("/tile_recipe/tiles/1/strength", json!(-0.1)),
        ("/tile_recipe/tiles/1/x", json!(0)),
        ("/tile_recipe/tiles/1/source_crop/x", json!(815)),
        ("/tile_recipe/tiles/1/source_crop/source_work", json!("another work")),
        ("/tile_recipe/tiles", json!([asked["tile_recipe"]["tiles"][0]])),
        ("/mode", json!("detail")),
    ] {
        let mut bad = asked.clone();
        *bad.pointer_mut(path).unwrap() = value;
        let error = enqueue(deps.clone(), tiled_request(bad), None).await.unwrap_err();
        assert_eq!(error.code, "upscale_request_invalid", "{path}: {error:?}");
    }
    for (path, value, code) in [
        ("/tile_recipe/tiles/1/model", json!("missing-model"), "unknown_model"),
        ("/tile_recipe/tiles/1/strength", json!(0.751), "bad_request"),
        ("/tile_recipe/tiles/1/model", json!("mock"), "lora_unsupported"),
    ] {
        let mut bad = asked.clone();
        if code == "lora_unsupported" {
            bad["tile_recipe"]["tiles"][1]["loras"] = asked["tile_recipe"]["tiles"][0]["loras"].clone();
        }
        *bad.pointer_mut(path).unwrap() = value;
        let job = enqueue(deps.clone(), tiled_request(bad), None).await.unwrap();
        let end = deps.jobs.wait(&job, 30).await.unwrap();
        assert_eq!(end["status"], "error", "{end}");
        assert_eq!(end["error_details"]["code"], code, "{end}");
        assert!(engine.requests.lock().unwrap().is_empty());
    }
    assert_eq!(works_count(&deps), 1);
}

#[tokio::test]
async fn huge_tile_failure_keeps_original_and_queued_recipe_for_repeat() {
    let root = tempfile::tempdir().unwrap();
    let (deps, engine, original, asked, _) = tile_fixture(root.path());
    let source = asked["source_work"].as_str().unwrap().to_owned();
    engine.fail_second.store(true, std::sync::atomic::Ordering::Relaxed);
    let queued = tiled_request(asked).enqueue_fresh_task(deps.clone(), "tile-failure".into(), true).await.unwrap();
    let end = deps.jobs.wait(queued["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "error", "{end}");
    assert_eq!(engine.requests.lock().unwrap().len(), 2);
    assert_eq!(works_count(&deps), 1);
    assert_eq!(pixels(&deps, &source), original);
    let unit = deps.tasks.upscale_unit_dir("tile-failure");
    let bytes = std::fs::read(unit.parent().unwrap().join("batch.json")).unwrap();
    let batch: Value = serde_json::from_slice(&bytes).unwrap();
    let record: UpscaleRecord = serde_json::from_value(batch["recipe"].clone()).unwrap();
    assert_eq!(record.recipe(), queued["recipe"]);

    engine.fail_second.store(false, std::sync::atomic::Ordering::Relaxed);
    let repeat = deps.repeat_upscale("tile-failure").await.unwrap().unwrap();
    assert_eq!(repeat["recipe"], queued["recipe"]);
    let end = deps.jobs.wait(repeat["units"][0]["job_id"].as_str().unwrap(), 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(engine.requests.lock().unwrap().len(), 4);
    assert_eq!(works_count(&deps), 2);
}

fn zone_request(source: &str, shape: [i64; 3], values: &[f32], classes: usize, side: u32) -> Value {
    json!({
        "source_work": source,
        "tensor": { "shape": shape, "values": values, "classes": classes, "input_width": side, "input_height": side },
        "zones": [{"class": 0, "options": { "model": "mock", "seed": 7, "strength": 0.6, "steps": 1, "prompt": "face" }}]
    })
}

#[test]
fn accepts_v5_v8_v11_and_v10_plus_and_refuses_invalid_tensors() {
    for (shape, values) in [
        ([1, 1, 7], vec![20.0, 22.0, 8.0, 12.0, 1.0, 0.8, 0.1]),
        ([1, 6, 1], vec![20.0, 22.0, 8.0, 12.0, 0.8, 0.1]),
        ([1, 6, 2], vec![20.0, 0.0, 22.0, 0.0, 8.0, 0.0, 12.0, 0.0, 0.8, 0.0, 0.1, 0.0]),
        ([1, 1, 6], vec![16.0, 16.0, 24.0, 28.0, 0.8, 0.0]),
    ] {
        let asked: UpscaleZones = serde_json::from_value(zone_request("unused", shape, &values, 2, 64)).unwrap();
        let planned = asked.plan((64, 64)).unwrap();
        let [pass] = planned.passes.as_slice() else { panic!("expected one configured zone") };
        assert_eq!((pass.class, pass.score, pass.bounds), (0, 0.8, [16, 16, 24, 28]));
    }
    let mut malformed: UpscaleZones = serde_json::from_value(zone_request("unused", [1, 1, 6], &[1.0], 2, 64)).unwrap();
    assert_eq!(malformed.plan((64, 64)).err().unwrap().code, "upscale_zone_invalid");
    malformed = serde_json::from_value(zone_request("unused", [1, 7, 7], &[0.0; 49], 4, 64)).unwrap();
    let error = malformed.plan((64, 64)).err().unwrap();
    assert_eq!(error.code, "yolo_unknown_layout");
    for layout in ["[1, N, 5 + C]", "[1, 4 + C, N]", "[1, N, 6]"] {
        assert!(error.localize().contains(layout));
    }
    let mut duplicate = zone_request("unused", [1, 1, 6], &[0.0; 6], 2, 64);
    let zone = duplicate["zones"][0].clone();
    duplicate["zones"].as_array_mut().unwrap().push(zone);
    let asked: UpscaleZones = serde_json::from_value(duplicate).unwrap();
    assert_eq!(asked.plan((64, 64)).err().unwrap().code, "upscale_zone_invalid");
}

#[test]
fn ambiguous_layouts_require_a_compatible_selector() {
    let mut asked = zone_request("unused", [1, 1, 6], &[16.0, 16.0, 24.0, 28.0, 0.8, 0.0], 1, 64);
    let plan = |body| serde_json::from_value::<UpscaleZones>(body).unwrap().plan((64, 64));
    assert_eq!(plan(asked.clone()).err().unwrap().code, "yolo_unknown_layout");
    asked["tensor"].as_object_mut().unwrap().remove("classes");
    assert_eq!(plan(asked.clone()).err().unwrap().code, "yolo_unknown_layout");

    asked["tensor"]["classes"] = json!(1);
    asked["tensor"]["layout"] = json!("end_to_end");
    assert_eq!(plan(asked.clone()).unwrap().passes[0].bounds, [16, 16, 24, 28]);
    asked["tensor"]["layout"] = json!("v5");
    asked["tensor"]["values"] = json!([20, 22, 8, 12, 1, 0.8]);
    assert_eq!(plan(asked.clone()).unwrap().passes[0].bounds, [16, 16, 24, 28]);
    asked["tensor"]["layout"] = json!("v8");
    assert_eq!(plan(asked).err().unwrap().code, "yolo_unknown_layout");
}

#[test]
fn only_selected_detections_count_toward_the_zone_limit() {
    let mut rows = vec![[16.0, 16.0, 24.0, 28.0, 0.8, 1.0]; MAX_ZONES + 1];
    let plan = |rows: &[[f32; 6]]| {
        let body = zone_request("unused", [1, rows.len() as i64, 6], rows.as_flattened(), 2, 64);
        serde_json::from_value::<UpscaleZones>(body).unwrap().plan((64, 64))
    };
    assert!(plan(&rows).unwrap().passes.is_empty());
    rows[0][5] = 0.0;
    assert_eq!(plan(&rows).unwrap().passes.len(), 1);
    for row in &mut rows {
        row[5] = 0.0;
    }
    assert_eq!(plan(&rows[..MAX_ZONES]).unwrap().passes.len(), MAX_ZONES);
    assert_eq!(plan(&rows).err().unwrap().code, "upscale_zone_invalid");
}

#[test]
fn configured_class_must_exist_when_the_class_count_is_known() {
    let declared = zone_request("unused", [1, 1, 6], &[16.0, 16.0, 24.0, 28.0, 0.8, 0.0], 2, 64);
    let mut inferred = zone_request("unused", [1, 1, 7], &[20.0, 22.0, 8.0, 12.0, 1.0, 0.8, 0.1], 2, 64);
    inferred["tensor"].as_object_mut().unwrap().remove("classes");
    for mut asked in [declared, inferred] {
        let plan = |body| serde_json::from_value::<UpscaleZones>(body).unwrap().plan((64, 64));
        asked["zones"][0]["class"] = json!(1);
        assert!(plan(asked.clone()).unwrap().passes.is_empty());
        asked["zones"][0]["class"] = json!(2);
        assert_eq!(plan(asked).err().unwrap().code, "upscale_zone_invalid");
    }
}

#[test]
fn rejects_non_finite_values() {
    let asked = zone_request("unused", [1, 1, 6], &[16.0, 16.0, 24.0, 28.0, 0.8, 0.0], 2, 64);
    let mut asked: UpscaleZones = serde_json::from_value(asked).unwrap();
    asked.tensor.values[0] = f32::INFINITY;
    assert_eq!(asked.plan((64, 64)).err().unwrap().code, "upscale_zone_invalid");
}

#[tokio::test]
async fn three_face_zones_stitch_in_order_and_unconfigured_classes_do_not_run() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source_image = Pixels::filled(192, 192, 4, 73);
    let source = picture(&deps, source_image.clone(), None);
    let boxes = [
        [30.0, 28.0, 52.0, 57.0, 0.8, 0.0],
        [112.0, 30.0, 134.0, 59.0, 0.9, 1.0],
        [30.0, 110.0, 52.0, 139.0, 0.7, 0.0],
        [120.0, 120.0, 148.0, 144.0, 0.95, 2.0],
    ];
    let mut asked = zone_request(&source, [1, 4, 6], boxes.as_flattened(), 3, 192);
    asked["zones"].as_array_mut().unwrap().push(json!({
        "class": 1, "options": {"model":"mock", "seed":17, "strength":0.7, "steps":1, "prompt":"second face"}
    }));
    let job = enqueue(deps.clone(), RequestKind::Zones(serde_json::from_value(asked.clone()).unwrap()), None).await.unwrap();
    let end = deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["zones"], 3);
    let id = end["result"]["work"].as_str().unwrap();
    let saved = deps.library.get(id).unwrap().work;
    assert_eq!(saved.recipe["zones"][0]["class"], 1);
    assert_eq!(saved.recipe["class_options"]["1"]["prompt"], "second face");
    assert_eq!(saved.recipe["zones"][0]["origin"]["seed"], 17);
    assert_eq!(saved.recipe["zones"][1]["box"], json!([30, 28, 52, 57]));
    assert_eq!(saved.recipe["zones"][2]["box"], json!([30, 110, 52, 139]));
    assert_eq!(saved.recipe["zones"][1]["seed"], 7);
    assert_eq!(saved.recipe["class_options"]["0"]["strength"], json!(0.6_f32));
    assert!(saved.recipe["zones"][2].get("region").is_none());
    assert_eq!(saved.operation, "refine");
    assert_eq!(saved.parent.unwrap().work, source);
    let rendered = pixels(&deps, id);
    for (x1, y1, x2, y2) in [(30, 28, 52, 57), (112, 30, 134, 59), (30, 110, 52, 139)] {
        assert!((y1..y2).any(|y| (x1..x2).any(|x| rendered.pixel(x, y) != source_image.pixel(x, y))));
    }
    for y in 0..192 {
        for x in 0..192 {
            let near = |left: u32, top: u32, right: u32, bottom: u32| {
                (left - 16..right + 16).contains(&x) && (top - 16..bottom + 16).contains(&y)
            };
            if !(near(30, 28, 52, 57) || near(112, 30, 134, 59) || near(30, 110, 52, 139)) {
                assert_eq!(rendered.pixel(x, y), source_image.pixel(x, y));
            }
        }
    }
    assert_eq!(pixels(&deps, &source), source_image);
    asked["min_score"] = json!(0.98);
    let job = enqueue(deps.clone(), RequestKind::Zones(serde_json::from_value(asked).unwrap()), None).await.unwrap();
    let end = deps.jobs.wait(&job, 10).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["zones"], 0);
    assert!(end["result"]["work_id"].is_null());
    assert_eq!(works_count(&deps), 2);
}

#[tokio::test]
async fn zone_replay_freezes_each_selected_region() {
    let root = tempfile::tempdir().unwrap();
    let initial_deps = deps(root.path());
    let source_image = Pixels::filled(192, 192, 4, 73);
    let source = picture(&initial_deps, source_image.clone(), None);
    let boxes = [
        [41.0, 42.5, 22.0, 29.0, 1.0, 0.8, 0.0, 0.0],
        [123.0, 44.5, 22.0, 29.0, 1.0, 0.0, 0.9, 0.0],
        [42.0, 42.5, 22.0, 29.0, 1.0, 0.7, 0.0, 0.0],
        [134.0, 132.0, 28.0, 24.0, 1.0, 0.0, 0.0, 0.95],
    ];
    let mut asked = zone_request(&source, [1, 4, 8], boxes.as_flattened(), 3, 192);
    asked["margin"] = json!(12);
    asked["zones"].as_array_mut().unwrap().push(json!({
        "class": 1, "options": {"model":"mock", "seed":17, "strength":0.7, "steps":1, "prompt":"second face"}
    }));
    let request = RequestKind::Zones(serde_json::from_value(asked).unwrap());
    let job = enqueue(initial_deps.clone(), request, None).await.unwrap();
    let end = initial_deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["zones"], 2);

    let saved_id = end["result"]["work_id"].as_str().unwrap();
    let saved = initial_deps.library.get(saved_id).unwrap().work;
    let recipe = &saved.recipe;
    let zones = recipe["zones"].as_array().unwrap();
    assert_eq!(zones.len(), 2);
    for (zone, (class, bounds, score, prompt, strength, seed)) in zones.iter().zip([
        (1, [112, 30, 134, 59], 0.9_f32, "second face", 0.7_f32, 17),
        (0, [30, 28, 52, 57], 0.8_f32, "face", 0.6_f32, 7),
    ]) {
        assert_eq!(zone["class"], class);
        assert_eq!(zone["box"], json!(bounds));
        assert_eq!(zone["score"], json!(score));
        assert_eq!(zone["seed"], seed);
        assert_eq!(zone["steps"], 1);
        let options = &recipe["class_options"][class.to_string().as_str()];
        assert_eq!(options["prompt"], prompt);
        assert_eq!(options["strength"], json!(strength));
    }
    assert_eq!(recipe["settings"]["blend"], 12);

    assert!(recipe.get("tensor").is_none());
    let request = replay(recipe, None, Some(saved.origin.seed)).unwrap();
    assert!(matches!(&request, RequestKind::ReplayZones(_)));
    let task = uuid::Uuid::new_v4().simple().to_string();
    let queued = request.enqueue_fresh_task(initial_deps.clone(), task.clone(), false).await.unwrap();
    let job = queued["units"][0]["job_id"].as_str().unwrap();
    let end = initial_deps.jobs.wait(job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    drop(initial_deps);

    let deps = deps(root.path());
    let repeated_task = deps.repeat_upscale(&task).await.unwrap().unwrap();
    let reloaded = &repeated_task["recipe"];
    assert_ne!(reloaded["settings"], json!(RegionSettings::default()));
    for field in ["source_work", "settings", "class_options", "min_score", "iou"] {
        assert_eq!(reloaded[field], recipe[field], "{field}");
    }
    let reloaded_zones = reloaded["zones"].as_array().unwrap();
    assert_eq!(reloaded_zones.len(), zones.len());
    for (reloaded_zone, saved_zone) in reloaded_zones.iter().zip(zones) {
        for field in ["class", "box", "score", "seed", "steps"] {
            assert_eq!(reloaded_zone[field], saved_zone[field], "{field}");
        }
    }
    let job = repeated_task["units"][0]["job_id"].as_str().unwrap();
    let end = deps.jobs.wait(job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["zones"], 2);
    let repeated_id = end["result"]["work_id"].as_str().unwrap();
    assert_ne!(repeated_id, saved_id);
    let repeated = deps.library.get(repeated_id).unwrap().work;
    assert_eq!(&repeated.recipe, recipe);
    for parent in [saved.parent.unwrap(), repeated.parent.unwrap()] {
        assert_eq!(parent.work, source);
        assert_eq!(parent.relation, "refine");
    }
    let rendered = pixels(&deps, saved_id);
    assert_ne!(rendered, source_image);
    assert_eq!(pixels(&deps, repeated_id), rendered);
    assert_eq!(works_count(&deps), 4);

    let mut missing_source = recipe.clone();
    missing_source["source_work"] = json!(uuid::Uuid::new_v4().simple().to_string());
    let request = replay(&missing_source, None, None).unwrap();
    assert_eq!(enqueue(deps.clone(), request, None).await.unwrap_err().code, "work_not_found");
    assert_eq!(works_count(&deps), 4);

    let mut missing_model = recipe.clone();
    missing_model["class_options"]["0"]["model"] = json!("missing-model");
    let request = replay(&missing_model, None, None).unwrap();
    let job = enqueue(deps.clone(), request, None).await.unwrap();
    let end = deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "error", "{end}");
    assert_eq!(end["error_details"]["code"], "unknown_model", "{end}");
    assert_eq!(end["error_details"]["zone"], 2, "{end}");
    assert_eq!(end["error_details"]["box"], json!([30, 28, 52, 57]), "{end}");
    assert_eq!(works_count(&deps), 4);
    assert_eq!(pixels(&deps, &source), source_image);
}

#[tokio::test]
async fn zone_replay_freezes_legacy_nested_options() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let source = picture(&deps, Pixels::filled(192, 192, 4, 73), None);
    let mut recipe = json!({
        "kind": "image_detail_zones",
        "source_work": source,
        "settings": RegionSettings { blend: 12, ..RegionSettings::default() },
        "min_score": 0.5,
        "zones": [
            {
                "class": 0, "box": [112, 30, 134, 59], "score": 0.7,
                "region": { "options": { "model": "mock", "prompt": "face", "strength": 0.6, "seed": 17, "steps": 2 } }
            },
            {
                "class": 0, "box": [30, 28, 52, 57], "score": 0.9,
                "region": { "options": { "model": "mock", "prompt": "face", "strength": 0.6, "seed": 7, "steps": 1 } }
            }
        ]
    });

    let request = replay(&recipe, None, Some(99)).unwrap();
    let job = enqueue(deps.clone(), request, None).await.unwrap();
    let end = deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "done", "{end}");
    assert_eq!(end["result"]["zones"], 2);
    let id = end["result"]["work_id"].as_str().unwrap();
    let saved = deps.library.get(id).unwrap().work;
    let zones = saved.recipe["zones"].as_array().unwrap();
    assert_eq!(zones.len(), 2);
    for (zone, (bounds, score, seed, steps)) in zones.iter().zip([
        ([112, 30, 134, 59], 0.7_f32, 17, 2),
        ([30, 28, 52, 57], 0.9_f32, 7, 1),
    ]) {
        assert_eq!(zone["class"], 0);
        assert_eq!(zone["box"], json!(bounds));
        assert_eq!(zone["score"], json!(score));
        assert_eq!(zone["seed"], seed);
        assert_eq!(zone["steps"], steps);
    }
    let options = &saved.recipe["class_options"]["0"];
    assert_eq!(options["prompt"], "face");
    assert_eq!(options["strength"], json!(0.6_f32));
    assert_eq!(works_count(&deps), 2);

    recipe["zones"][1]["region"]["options"]["prompt"] = json!("different face");
    let request = replay(&recipe, None, None).unwrap();
    let error = enqueue(deps.clone(), request, None).await.unwrap_err();
    assert_eq!(error.code, "upscale_zone_invalid");
    assert!(error.detail.contains("recipe.zones.options"), "{error:?}");
    assert_eq!(works_count(&deps), 2);
}

#[tokio::test]
async fn a_later_zone_failing_quality_checks_does_not_publish_earlier_zones() {
    let root = tempfile::tempdir().unwrap();
    let deps = deps(root.path());
    let mut edge = Pixels::filled(128, 128, 4, 255);
    for row in edge.data.as_chunks_mut::<{ 128 * 4 }>().0 {
        for pixel in row.as_chunks_mut::<4>().0.iter_mut().take(65) {
            pixel[..3].fill(0);
        }
    }
    let source = picture(&deps, edge.clone(), None);
    let boxes = [[94.0, 27.0, 106.0, 42.0, 0.9, 0.0], [55.0, 0.0, 57.0, 128.0, 0.8, 0.0]];
    let mut asked = zone_request(&source, [1, 2, 6], boxes.as_flattened(), 2, 128);
    asked["zones"][0]["options"]["strength"] = json!(1);
    asked["margin"] = json!(8);
    let job = enqueue(deps.clone(), RequestKind::Zones(serde_json::from_value(asked).unwrap()), None).await.unwrap();
    let end = deps.jobs.wait(&job, 30).await.unwrap();
    assert_eq!(end["status"], "error", "{end}");
    assert_eq!(end["error_details"]["code"], "upscale_zone_review", "{end}");
    assert_eq!(end["error_details"]["zone"], 2, "{end}");
    assert_eq!(pixels(&deps, &source), edge);
    assert_eq!(works_count(&deps), 1);
}

#[test]
fn returns_the_only_layout_allowed_by_the_class_limit() {
    let tensor = Tensor {
        shape: [1, 1029, 1029], values: Vec::new(), input_width: 64, input_height: 64, classes: None, layout: None,
    };
    assert_eq!(tensor.layout(1029, 1029).unwrap(), Layout::V5);
}

#[test]
fn raw_suppression_only_considers_selected_classes_and_counts_survivors() {
    let mut boxes = Vec::new();
    for index in 0..(MAX_ZONES + 2) {
        let (x, y) = ((2 + index % 40 * 2) as f32, (2 + index / 40 * 2) as f32);
        boxes.push([x, y, 1.0, 1.0, 1.0, 0.1, 0.9]);
    }
    let plan = |boxes: &[[f32; 7]]| {
        let body = zone_request("unused", [1, boxes.len() as i64, 7], boxes.as_flattened(), 2, 128);
        serde_json::from_value::<UpscaleZones>(body).unwrap().plan((128, 128))
    };
    boxes[1][5] = 0.95;
    let one = plan(&boxes).unwrap();
    assert_eq!(one.passes.len(), 1);
    assert_eq!(one.passes[0].bounds, [3, 1, 5, 3]);
    for row in &mut boxes {
        row[5] = 0.95;
    }
    assert_eq!(plan(&boxes).err().unwrap().code, "upscale_zone_invalid");
    let same = boxes[0];
    boxes.fill(same);
    assert_eq!(plan(&boxes).unwrap().passes.len(), 1);
}

#[test]
fn zone_plan_rejects_unused_iou_zero_weight_boxes_and_oversized_options() {
    let mut body = zone_request("unused", [1, 1, 6], &[16.0, 16.0, 18.0, 24.0, 0.8, 0.0], 2, 64);
    let plan = |body| serde_json::from_value::<UpscaleZones>(body).unwrap().plan((64, 64));
    body["iou"] = json!(0.45);
    assert_eq!(plan(body.clone()).err().unwrap().detail, "iou: v5 | v8");
    body.as_object_mut().unwrap().remove("iou");
    body["margin"] = json!(0);
    assert_eq!(plan(body.clone()).err().unwrap().code, "upscale_zone_invalid");
    body["zones"][0]["options"]["strength"] = json!(1);
    assert_eq!(plan(body.clone()).unwrap().passes.len(), 1);
    body["zones"][0]["options"]["prompt"] = json!("a".repeat(MAX_ZONE_OPTIONS_BYTES));
    assert_eq!(plan(body).err().unwrap().detail, format!("zones.options <= {MAX_ZONE_OPTIONS_BYTES} B"));
}
