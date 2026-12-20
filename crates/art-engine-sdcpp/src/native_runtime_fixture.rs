// Test-only, in-process ABI fixture. No DLL lookup, image model or real GPU.
use super::*;
use art_engine_api::{CancelFlag, CancelKind, Engine, MemoryBudget, ModelPart, ModelSet, Operation, Pixels, Progress, Request, Role, Sink, Stage};
use std::{cell::Cell, ptr, sync::Arc};

#[derive(Clone, Copy)]
enum Listener {
    Legacy(ProgressCb, *mut c_void),
    Current(ProgressCbV2, *mut c_void),
}

thread_local! {
    static LISTENER: Cell<Option<Listener>> = const { Cell::new(None) };
    static CANCELLED: Cell<bool> = const { Cell::new(false) };
    static LOSE: Cell<bool> = const { Cell::new(false) };
    static COMPLETED: Cell<i64> = const { Cell::new(0) };
    static FREED: Cell<u32> = const { Cell::new(0) };
    static EVENT_COUNT: Cell<usize> = const { Cell::new(0) };
    static FOREIGN_COUNTS: Cell<Option<(usize, usize, usize)>> = const { Cell::new(None) };
    static RUNS: Cell<u32> = const { Cell::new(0) };
}
static RGB: [u8; 3 * 1024 * 1024] = [127; 3 * 1024 * 1024];

unsafe extern "C" fn install(_: *mut Ctx, cb: Option<ProgressCbV2>, data: *mut c_void, _: *const ProgressOptions) -> c_int {
    LISTENER.set(cb.map(|f| Listener::Current(f, data)));
    STATUS_OK
}

unsafe extern "C" fn legacy(_: *mut Ctx, cb: Option<ProgressCb>, data: *mut c_void) {
    LISTENER.set(cb.map(|f| Listener::Legacy(f, data)));
}

unsafe extern "C" fn no_preview(_: Option<PreviewCb>, _: *const c_char, _: c_int, _: bool, _: bool, _: *mut c_void) -> c_int {
    STATUS_OK
}

fn emit(stage: &CStr, completed: i64, total: i64) {
    let unit = if stage == c"tiling" { c"tiles".as_ptr() } else { c"".as_ptr() };
    match LISTENER.get() {
        Some(Listener::Legacy(f, data)) => f(&ProgressEvent {
            stage: stage.as_ptr(), unit, detail: c"".as_ptr(), completed, total, sample_pass: 1,
        }, data),
        Some(Listener::Current(f, data)) => f(&ProgressEventV2 {
            stage: stage.as_ptr(), unit, detail: c"".as_ptr(), completed, total, stage_data: ptr::null(),
        }, data),
        None => (),
    }
}

// Synchronous fake native runtime. The sink can request cancellation on
// exactly the first completed tile; no sleep, timeout or GPU timing race.
unsafe extern "C" fn generate(_: *mut Ctx, _: *const Opt, out: *mut *mut Outcome) -> c_int {
    RUNS.set(RUNS.get() + 1);
    COMPLETED.set(0);
    emit(c"sampling", 8, 8);
    emit(c"vae_decode", 0, 0);
    emit(c"tiling", 0, 4);
    for i in 1..=4 {
        if CANCELLED.get() { return STATUS_CANCELLED; }
        COMPLETED.set(i);
        emit(c"tiling", i, 4);
        if LOSE.get() {
            on_log(4, c"vk::Device::waitForFences: ErrorDeviceLost".as_ptr(), ptr::null_mut());
            on_log(4, c"scheduler cleanup failed".as_ptr(), ptr::null_mut());
            return if CANCELLED.get() { STATUS_CANCELLED } else { 1 };
        }
        if CANCELLED.get() { return STATUS_CANCELLED; }
    }
    // The public stage remains monotonic: do not treat other native
    // operations as more VAE tiles even after a previous decode.
    let before = EVENT_COUNT.get();
    match LISTENER.get() {
        Some(Listener::Legacy(..)) => emit(c"vae_encode", 0, 0),
        Some(Listener::Current(..)) => emit(c"upscaling", 0, 0),
        None => return 1,
    }
    let switched = EVENT_COUNT.get();
    emit(c"tiling", 1, 3);
    FOREIGN_COUNTS.set(Some((before, switched, EVENT_COUNT.get())));
    unsafe { *out = ptr::dangling_mut() };
    STATUS_OK
}

unsafe extern "C" fn sd_get_last_error() -> *const c_char { c"diffusion compute failed".as_ptr() }
unsafe extern "C" fn sd_tensor_create(_: i32, _: usize, _: *const i64, _: *const c_void, _: usize) -> *mut Tensor { ptr::null_mut() }
unsafe extern "C" fn sd_tensor_free(_: *mut Tensor) {}
unsafe extern "C" fn sd_tensor_type(_: *const Tensor) -> i32 { TENSOR_U8 }
unsafe extern "C" fn sd_tensor_rank(_: *const Tensor) -> usize { 3 }
unsafe extern "C" fn sd_tensor_dim(_: *const Tensor, axis: usize) -> i64 { match axis { 0 => 3, 1 | 2 => 1024, _ => 0 } }
unsafe extern "C" fn sd_tensor_byte_size(_: *const Tensor) -> usize { RGB.len() }
unsafe extern "C" fn sd_tensor_data(_: *const Tensor) -> *const c_void { RGB.as_ptr().cast() }
unsafe extern "C" fn sd_ctx_opt_create() -> *mut Opt { ptr::dangling_mut() }
unsafe extern "C" fn sd_img_gen_opt_create() -> *mut Opt { ptr::dangling_mut() }
unsafe extern "C" fn sd_opt_free(_: *mut Opt) {}
unsafe extern "C" fn sd_opt_set_bool(_: *mut Opt, _: *const c_char, _: bool) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_int(_: *mut Opt, _: *const c_char, _: i64) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_float(_: *mut Opt, _: *const c_char, _: f64) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_string(_: *mut Opt, _: *const c_char, _: *const c_char) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_tensor(_: *mut Opt, _: *const c_char, _: *const Tensor) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_tensors(_: *mut Opt, _: *const c_char, _: *const *const Tensor, _: usize) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_floats(_: *mut Opt, _: *const c_char, _: *const f32, _: usize) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_opt_set_loras(_: *mut Opt, _: *const c_char, _: *const LoraRef, _: usize) -> c_int { STATUS_OK }
unsafe extern "C" fn sd_ctx_create(_: *const Opt, out: *mut *mut Ctx) -> c_int { unsafe { *out = ptr::dangling_mut() }; STATUS_OK }
unsafe extern "C" fn sd_ctx_free(_: *mut Ctx) { FREED.set(FREED.get() + 1) }
unsafe extern "C" fn sd_cancel_generation(_: *mut Ctx, mode: c_int) { CANCELLED.set(mode == CANCEL_ALL) }
unsafe extern "C" fn sd_result_get_image_count(_: *const Outcome) -> usize { 1 }
unsafe extern "C" fn sd_result_get_image(_: *const Outcome, _: usize) -> *const Tensor { ptr::dangling() }
unsafe extern "C" fn sd_result_get_generation_info(_: *const Outcome, _: usize) -> *const c_char { ptr::null() }
unsafe extern "C" fn sd_result_free(_: *mut Outcome) {}
unsafe extern "C" fn sd_set_log_callback(_: LogCb, _: *mut c_void) {}
unsafe extern "C" fn sd_list_devices(_: *mut c_char, _: usize) -> usize { 0 }
unsafe extern "C" fn sd_upscaler_opt_create() -> *mut Opt { ptr::null_mut() }
unsafe extern "C" fn sd_upscale_opt_create() -> *mut Opt { ptr::null_mut() }
unsafe extern "C" fn sd_upscaler_create(_: *const Opt, _: *mut *mut Upscaler) -> c_int { STATUS_UNSUPPORTED }
unsafe extern "C" fn sd_upscaler_free(_: *mut Upscaler) {}
unsafe extern "C" fn sd_upscale(_: *mut Upscaler, _: *const Opt, _: *mut *mut Outcome) -> c_int { STATUS_UNSUPPORTED }
unsafe extern "C" fn sd_upscaler_probe_scale(_: *const c_char) -> c_int { STATUS_UNSUPPORTED }
unsafe extern "C" fn sd_commit() -> *const c_char { c"e018b8b".as_ptr() }
unsafe extern "C" fn sd_version() -> *const c_char { c"fixture".as_ptr() }

fn engine(wire_v1: bool) -> (crate::SdcppEngine, ModelSet, MemoryBudget) {
    FREED.set(0);
    RUNS.set(0);
    LOSE.set(false);
    // A handle to this test executable keeps Library's RAII contract intact.
    // There is no lookup of a symbol, runtime path or GPU device.
    #[cfg(unix)]
    let this = libloading::os::unix::Library::this().into();
    #[cfg(windows)]
    let this = libloading::os::windows::Library::this().unwrap().into();
    let engine = crate::SdcppEngine::new(Vec::new());
    let api = Api {
        sd_get_last_error,
        sd_tensor_create,
        sd_tensor_free,
        sd_tensor_type,
        sd_tensor_rank,
        sd_tensor_dim,
        sd_tensor_byte_size,
        sd_tensor_data,
        sd_ctx_opt_create,
        sd_img_gen_opt_create,
        sd_opt_free,
        sd_opt_set_bool,
        sd_opt_set_int,
        sd_opt_set_float,
        sd_opt_set_string,
        sd_opt_set_tensor,
        sd_opt_set_tensors,
        sd_opt_set_floats,
        sd_opt_set_loras,
        sd_ctx_create,
        sd_ctx_free,
        sd_generate_image: generate,
        sd_cancel_generation,
        sd_result_get_image_count,
        sd_result_get_image,
        sd_result_get_generation_info,
        sd_result_free,
        sd_set_log_callback,
        sd_list_devices,
        sd_upscaler_opt_create,
        sd_upscale_opt_create,
        sd_upscaler_create,
        sd_upscaler_free,
        sd_upscale,
        sd_upscaler_probe_scale,
        sd_commit,
        sd_version,
    };
    let progress = if wire_v1 {
        ProgressApi::V1 { progress: legacy, preview: no_preview }
    } else { ProgressApi::V2(install) };
    *engine.library.lock().unwrap() = Some(Arc::new(Library {
        backend: BackendId::Vulkan, api, progress, _engine: this, _ggml: None,
    }));
    // slots() requires a regular file. The fake never opens it.
    let part = |role, slot: &str| ModelPart {
        role, slot: slot.into(), path: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"),
    };
    let model = ModelSet { id: "fixture".into(), family: "krea2-turbo".into(), parts: vec![
        part(Role::Diffusion, "diffusion_model"), part(Role::TextEncoder, "llm"), part(Role::Vae, "vae"),
    ] };
    let budget = MemoryBudget { vram_bytes: None, ram_bytes: 16 << 30 };
    engine.load(&model, &budget).unwrap();
    (engine, model, budget)
}

#[derive(Default)]
struct Capture {
    stop: Option<(CancelFlag, CancelKind)>,
    events: Vec<Progress>,
}

impl Sink for Capture {
    fn preview(&mut self, _: &Pixels) {}
    fn progress(&mut self, p: Progress) {
        self.events.push(p);
        EVENT_COUNT.set(self.events.len());
        if p.stage == Stage::Decoding && p.fraction > 0.94 && p.fraction < 1. {
            if let Some((cancel, kind)) = self.stop.take() {
                cancel.request(kind);
            }
        }
    }
}

fn request() -> Request {
    Request::new("krea2-turbo", Operation::Create, "a lighthouse", 1024, 1024, 8, 42100)
}

#[test]
fn native_tile_one_abort_then_soft_stop_on_the_same_context() {
    let _guard = NATIVE_LOG_TEST.lock().unwrap_or_else(|e| e.into_inner());
    for v1 in [true, false] {
        let (engine, _, _) = engine(v1);
        let cancel = CancelFlag::new();
        let mut stop = Capture { stop: Some((cancel.clone(), CancelKind::Abandon)), ..Default::default() };
        assert!(matches!(engine.run(&request(), &cancel, &mut stop), Err(EngineError::Cancelled)));
        assert_eq!(COMPLETED.get(), 1);
        assert!(CANCELLED.get());
        assert!(LISTENER.get().is_none());
        assert!(stop.events.iter().all(|p| p.fraction < 1.));
        assert!(engine.loaded().is_some());
        assert_eq!(FREED.get(), 0);

        let next = CancelFlag::new();
        FOREIGN_COUNTS.set(None);
        let mut soft = Capture { stop: Some((next.clone(), CancelKind::AfterCurrent)), ..Default::default() };
        let output = engine.run(&request(), &next, &mut soft).unwrap();
        assert!(matches!(next.requested(), Some(CancelKind::AfterCurrent)));
        assert!(!CANCELLED.get());
        assert_eq!(COMPLETED.get(), 4);
        assert_eq!(RUNS.get(), 2);
        assert_eq!(output.seed, 42100);
        assert_eq!(output.image.data.as_slice(), &RGB[..]);
        assert!(LISTENER.get().is_none());
        assert_eq!(FREED.get(), 0);
        assert_eq!(soft.events.last().unwrap().fraction, 1.);
        assert!(soft.events.windows(2).all(|w| w[0].fraction <= w[1].fraction));
        // Count all sink events, including Upscaling, not just the decoder subset.
        let (before, switched, after) = FOREIGN_COUNTS.get().expect("missing native transition");
        assert_eq!(switched, before + 1, "expected one stage transition");
        assert_eq!(after, switched, "foreign tiling leaked a progress event");
        assert_eq!(soft.events[before - 1].stage, Stage::Decoding);
        assert_eq!(soft.events[before].stage, if v1 { Stage::Decoding } else { Stage::Upscaling });
        // Four completed decoder tiles, not the unrelated tiling event.
        let tiles: Vec<_> = soft.events.iter().filter(|p| p.stage == Stage::Decoding &&
            p.step == 8 && p.steps == 8 && p.fraction > 0.94 && p.fraction < 1.).collect();
        assert_eq!(tiles.len(), 4);
        assert!(tiles.windows(2).all(|w| w[0].fraction < w[1].fraction));
        engine.unload();
        assert_eq!(FREED.get(), 1);
    }
}

#[test]
fn native_device_loss_poison_survives_cleanup_and_abort_and_requires_reload() {
    let _guard = NATIVE_LOG_TEST.lock().unwrap_or_else(|e| e.into_inner());
    for race in [false, true] {
        let (engine, set, budget) = engine(false);
        LOSE.set(true);
        let cancel = CancelFlag::new();
        let mut sink = Capture { stop: race.then(|| (cancel.clone(), CancelKind::Abandon)), ..Default::default() };
        let error = engine.run(&request(), &cancel, &mut sink).err().unwrap();
        assert!(matches!(error, EngineError::Backend { code, detail }
            if code == "device_lost" && detail.contains("waitForFences")));
        assert_eq!(cancel.abandoned(), race);
        assert!(engine.loaded().is_none());
        assert!(LISTENER.get().is_none());
        assert_eq!(FREED.get(), 0, "don't block on a lost device before the parent sees the failure");
        let next = CancelFlag::new();
        let mut fresh = Capture::default();
        assert!(matches!(engine.run(&request(), &next, &mut fresh), Err(EngineError::NotLoaded)));
        assert_eq!(RUNS.get(), 1, "a lost context was reused");
        LOSE.set(false);
        engine.load(&set, &budget).unwrap();
        assert_eq!(FREED.get(), 1);
        assert!(engine.run(&request(), &next, &mut fresh).is_ok());
        assert_eq!(RUNS.get(), 2);
        assert!(LISTENER.get().is_none());
        engine.unload();
        assert_eq!(FREED.get(), 2);
    }
}
