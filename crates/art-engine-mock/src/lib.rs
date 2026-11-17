//! The second adapter of the engine contract. It needs no model and no card: a picture is computed from the
//! seed and the prompt, step by step, with previews, and stops on cancellation like a real engine. It proves
//! that the window, the queue and the tools know the contract and not stable-diffusion.cpp, and it lets the
//! program be developed and tested where no model is installed. It is never a stand-in for a live check of a
//! real engine.

mod paint;

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use art_engine_api::{
    validate, About, Backend, BackendId, CancelFlag, Capabilities, Defaults, Engine, EngineError, EngineManifest, Family, Fit, Loaded,
    MaskSupport, MemoryBudget, ModelFile, ModelSet, Operation, Output, ParamKind, ParamSpec, Place, Plan, Progress, Request, Sink,
    SizeRule, Stage, Timings,
};
use serde_json::{json, Map};

pub const ENGINE_ID: &str = "mock";
pub const FAMILY: &str = "mock";
pub const SET_ID: &str = "mock";

const PREVIEW_SIDE: u32 = 256;

pub struct MockEngine {
    step: Duration,
    loaded: Mutex<Option<Loaded>>,
}

impl MockEngine {
    /// `step` is how long one sampling step takes.
    pub fn new(step: Duration) -> Self {
        MockEngine { step, loaded: Mutex::new(None) }
    }

    /// The set this engine runs: it has no files.
    pub fn set() -> ModelSet {
        ModelSet { id: SET_ID.into(), family: FAMILY.into(), parts: Vec::new() }
    }

    fn family() -> Family {
        Family {
            id: FAMILY.into(),
            name: "Test engine".into(),
            caps: Capabilities {
                create: true,
                refine: true,
                mask: MaskSupport::Native,
                negative_prompt: true,
                preview: true,
                cancel: true,
                upscale: true,
                ..Default::default()
            },
            defaults: Defaults { width: 1024, height: 1024, steps: 8, guidance: None, sampler: None, scheduler: None },
            size: SizeRule { min_side: 64, max_side: 4096, multiple: 8, max_pixels: 4096 * 4096 },
            params: vec![ParamSpec {
                key: "detail".into(),
                kind: ParamKind::Int,
                min: Some(1.0),
                max: Some(6.0),
                step: Some(1.0),
                default: json!(4),
                choices: Vec::new(),
            }],
        }
    }

    /// Waits one step in slices, so an abandoned run stops within a slice.
    fn wait_step(&self, cancel: &CancelFlag) -> Result<(), EngineError> {
        let until = Instant::now() + self.step;
        loop {
            if cancel.abandoned() {
                return Err(EngineError::Cancelled);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(Duration::from_millis(10)));
        }
    }
}

impl Engine for MockEngine {
    fn describe(&self) -> EngineManifest {
        EngineManifest {
            id: ENGINE_ID.into(),
            name: "Test engine".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            pin: None,
            about: About {
                author: "timoncool".into(),
                publisher: "timoncool".into(),
                license: "MIT".into(),
                url: "https://github.com/timoncool/art-studio".into(),
            },
            place: Place::Local,
            backends: vec![Backend { id: BackendId::Synthetic, unavailable: None }],
            families: vec![Self::family()],
        }
    }

    fn probe(&self, path: &Path) -> Result<ModelFile, EngineError> {
        Err(EngineError::UnreadableFile { path: path.display().to_string(), detail: "the test engine reads no model files".into() })
    }

    fn plan(&self, set: &ModelSet, request: &Request, _budget: &MemoryBudget) -> Result<Plan, EngineError> {
        if set.family != FAMILY {
            return Err(EngineError::UnknownFamily { family: set.family.clone() });
        }
        validate(&Self::family(), request)?;
        let pixels = request.width as u64 * request.height as u64;
        Ok(Plan {
            fit: Fit::Fits,
            vram_bytes: planned_bytes(request),
            ram_bytes: pixels * 8,
            seconds: Some(self.step.as_secs_f32() * request.steps as f32),
            strategy: "synthetic".into(),
        })
    }

    fn load(&self, set: &ModelSet, _budget: &MemoryBudget) -> Result<(), EngineError> {
        if set.family != FAMILY {
            return Err(EngineError::UnknownFamily { family: set.family.clone() });
        }
        *self.loaded.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
            Some(Loaded { set: set.id.clone(), family: set.family.clone(), vram_bytes: Some(0) });
        Ok(())
    }

    fn unload(&self) {
        *self.loaded.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }

    fn library_in_use(&self) -> bool {
        self.loaded().is_some()
    }

    fn loaded(&self) -> Option<Loaded> {
        self.loaded.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    fn run(&self, request: &Request, cancel: &CancelFlag, sink: &mut dyn Sink) -> Result<Output, EngineError> {
        validate(&Self::family(), request)?;
        if self.loaded().is_none() {
            return Err(EngineError::NotLoaded);
        }
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let started = Instant::now();
        let detail = match request.raw.get("detail") {
            None => 4,
            Some(value) => match value.as_u64() {
                Some(detail @ 1..=6) => detail as u32,
                _ => return Err(EngineError::BadRequest { field: "raw.detail".into(), detail: "a whole number from 1 to 6".into() }),
            },
        };
        let mut settings = Map::new();
        settings.insert("detail".into(), json!(detail));

        if request.operation == Operation::Upscale {
            let source = request.source.as_ref().expect("validated");
            let factor = request.upscale.as_ref().expect("validated").factor;
            sink.progress(Progress { stage: Stage::Upscaling, step: 0, steps: 1, fraction: 0.0 });
            self.wait_step(cancel)?;
            let image = paint::resize(&source.image, source.image.width * factor, source.image.height * factor);
            sink.progress(Progress { stage: Stage::Upscaling, step: 1, steps: 1, fraction: 1.0 });
            settings.insert("factor".into(), json!(factor));
            let held = (source.image.data.len() + image.data.len()) as u64;
            return Ok(Output {
                image,
                seed: request.seed,
                timings: Timings { load_ms: 0, steps_ms: started.elapsed().as_millis() as u64, decode_ms: 0 },
                peak_vram_bytes: Some(held),
                peak_source: Some("engine"),
                settings,
            });
        }

        if let Some(source) = &request.source {
            if source.image.width != request.width || source.image.height != request.height {
                return Err(EngineError::BadRequest { field: "source".into(), detail: "the source is not the size of the request".into() });
            }
        }
        sink.progress(Progress { stage: Stage::Encoding, step: 0, steps: request.steps, fraction: 0.0 });
        let target = paint::picture(request.seed, &request.prompt, request.width, request.height, detail);
        let small = (request.preview_every > 0).then(|| paint::resize(&target, preview_size(request.width, request.height).0, preview_size(request.width, request.height).1));
        for step in 1..=request.steps {
            self.wait_step(cancel)?;
            let done = step as f32 / request.steps as f32;
            sink.progress(Progress { stage: Stage::Sampling, step, steps: request.steps, fraction: done * 0.95 });
            if let Some(small) = &small {
                if step % request.preview_every == 0 && step < request.steps {
                    sink.preview(&paint::unfinished(small, request.seed, done));
                }
            }
        }
        let steps_ms = started.elapsed().as_millis() as u64;
        if cancel.abandoned() {
            return Err(EngineError::Cancelled);
        }
        let decode = Instant::now();
        let inputs = request.source.iter().map(|source| source.image.data.len()).chain(request.mask.iter().map(|mask| mask.image.data.len())).sum::<usize>();
        let mut held = (target.data.len() + small.as_ref().map_or(0, |small| small.data.len()) + inputs) as u64;
        let image = match (&request.source, &request.mask) {
            (Some(source), Some(mask)) => paint::blend(&source.image, &target, Some(&mask.image), source.strength),
            (Some(source), None) => paint::blend(&source.image, &target, None, source.strength),
            (None, _) => target,
        };
        if request.source.is_some() {
            held += image.data.len() as u64;
        }
        sink.progress(Progress { stage: Stage::Decoding, step: request.steps, steps: request.steps, fraction: 1.0 });
        Ok(Output {
            image,
            seed: request.seed,
            timings: Timings { load_ms: 0, steps_ms, decode_ms: decode.elapsed().as_millis() as u64 },
            peak_vram_bytes: Some(held),
            peak_source: Some("engine"),
            settings,
        })
    }
}

fn preview_size(width: u32, height: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= PREVIEW_SIDE {
        return (width, height);
    }
    let scale = PREVIEW_SIDE as f32 / longest as f32;
    (((width as f32 * scale) as u32).max(1), ((height as f32 * scale) as u32).max(1))
}

/// The bytes of the pictures a run holds at once, which is all the memory the test engine takes on its synthetic
/// device: what its plan says, and what a run then counts from the pictures it really held.
fn planned_bytes(request: &Request) -> u64 {
    let source = request.source.as_ref().map_or(0, |source| source.image.data.len() as u64);
    let mask = request.mask.as_ref().map_or(0, |mask| mask.image.data.len() as u64);
    if let (Operation::Upscale, Some(upscale)) = (request.operation, &request.upscale) {
        let factor = upscale.factor as u64;
        return source + source * factor * factor;
    }
    let preview = if request.preview_every > 0 {
        let (width, height) = preview_size(request.width, request.height);
        width as u64 * height as u64 * 3
    } else {
        0
    };
    // a picture made from a source is a blend of the source's size beside the target
    request.width as u64 * request.height as u64 * 3 + preview + source * 2 + mask
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::Pixels;

    #[test]
    fn the_test_engine_keeps_the_contract() {
        let engine = MockEngine::new(Duration::from_millis(15));
        let request = Request::new(FAMILY, Operation::Create, "a lighthouse at dusk", 256, 192, 6, 7);
        art_engine_testkit::check(&engine, &MockEngine::set(), &request);
    }

    #[test]
    fn a_fill_keeps_every_pixel_outside_the_mask() {
        let engine = MockEngine::new(Duration::ZERO);
        engine.load(&MockEngine::set(), &MemoryBudget { vram_bytes: None, ram_bytes: 0 }).unwrap();
        let source = paint::picture(1, "source", 128, 128, 4);
        let mut mask = Pixels::filled(128, 128, 1, 0);
        for y in 32..96 {
            for x in 32..96 {
                mask.data[y * 128 + x] = 255;
            }
        }
        let mut request = Request::new(FAMILY, Operation::Fill, "other", 128, 128, 2, 9);
        request.source = Some(art_engine_api::Source { image: source.clone(), strength: 1.0 });
        request.mask = Some(art_engine_api::Mask { image: mask.clone() });
        let out = engine.run(&request, &CancelFlag::new(), &mut art_engine_testkit::Recorder::default()).unwrap().image;
        let mut changed_inside = false;
        for y in 0..128u32 {
            for x in 0..128u32 {
                let kept = mask.data[(y * 128 + x) as usize] == 0;
                if kept {
                    assert_eq!(out.pixel(x, y), source.pixel(x, y), "({x},{y})");
                } else if out.pixel(x, y) != source.pixel(x, y) {
                    changed_inside = true;
                }
            }
        }
        assert!(changed_inside);
    }

    #[test]
    fn an_upscale_multiplies_the_size() {
        let engine = MockEngine::new(Duration::ZERO);
        engine.load(&MockEngine::set(), &MemoryBudget { vram_bytes: None, ram_bytes: 0 }).unwrap();
        let mut request = Request::new(FAMILY, Operation::Upscale, "", 0, 0, 0, 0);
        request.source = Some(art_engine_api::Source { image: paint::picture(1, "s", 64, 48, 4), strength: 0.0 });
        request.upscale = Some(art_engine_api::Upscale { factor: 2, model: None });
        let out = engine.run(&request, &CancelFlag::new(), &mut art_engine_testkit::Recorder::default()).unwrap();
        assert_eq!((out.image.width, out.image.height), (128, 96));
    }
}
