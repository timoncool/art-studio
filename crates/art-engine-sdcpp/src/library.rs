//! The engine's shared library, loaded into the process, and its C API (`include/stable-diffusion.h`).
//!
//! The API is the opaque one: options are set by key, results are read through accessors, so no structure of
//! the library is laid out here. The only structure read by field is the progress event, three strings and
//! three numbers the header fixes.

use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use art_engine_api::{BackendId, EngineError};

pub(crate) type Opt = c_void;
pub(crate) type Ctx = c_void;
pub(crate) type Outcome = c_void;
pub(crate) type Tensor = c_void;
pub(crate) type Upscaler = c_void;

pub(crate) const STATUS_OK: c_int = 0;
pub(crate) const STATUS_UNSUPPORTED: c_int = 5;
pub(crate) const STATUS_OUT_OF_MEMORY: c_int = 6;
pub(crate) const STATUS_CANCELLED: c_int = 10;

pub(crate) const TENSOR_U8: i32 = 1;

pub(crate) const CANCEL_ALL: c_int = 0;
pub(crate) const CANCEL_RESET: c_int = 2;

const LOG_DEBUG: c_int = 0;
const LOG_VERBOSE: c_int = 1;
const LOG_INFO: c_int = 2;
const LOG_WARN: c_int = 3;

#[repr(C)]
pub(crate) struct ProgressEvent {
    pub stage: *const c_char,
    pub detail: *const c_char,
    pub unit: *const c_char,
    pub sample_pass: c_int,
    pub completed: i64,
    pub total: i64,
}

#[repr(C)]
pub(crate) struct ProgressFrames {
    pub frame_count: c_int,
    pub frames: *const *const Tensor,
}

#[repr(C)]
pub(crate) struct SamplingProgress {
    pub sample_pass: c_int,
    pub step_seconds: f32,
    pub denoised: ProgressFrames,
    pub noisy: ProgressFrames,
}

#[repr(C)]
pub(crate) struct ProgressEventV2 {
    pub stage: *const c_char,
    pub detail: *const c_char,
    pub unit: *const c_char,
    pub completed: i64,
    pub total: i64,
    pub stage_data: *const c_void,
}

#[repr(C)]
pub(crate) struct PreviewOptions {
    pub mode: *const c_char,
    pub interval: c_int,
    pub denoised: bool,
    pub noisy: bool,
}

#[repr(C)]
pub(crate) struct ProgressOptions {
    pub console_progress: bool,
    pub preview: PreviewOptions,
}

/// `sd_lora_t` of the header: a LoRA of a request. The library copies the path.
#[repr(C)]
pub(crate) struct LoraRef {
    pub is_high_noise: bool,
    pub multiplier: f32,
    pub path: *const c_char,
}

pub(crate) type LogCb = extern "C" fn(level: c_int, text: *const c_char, data: *mut c_void);
pub(crate) type ProgressCb = extern "C" fn(event: *const ProgressEvent, data: *mut c_void);
pub(crate) type ProgressCbV2 = extern "C" fn(event: *const ProgressEventV2, data: *mut c_void);
pub(crate) type PreviewCb = extern "C" fn(step: c_int, frame_count: c_int, frames: *const *const Tensor, is_noisy: bool, data: *mut c_void);
pub(crate) type SetProgressV2Fn = unsafe extern "C" fn(*mut Ctx, Option<ProgressCbV2>, *mut c_void, *const ProgressOptions) -> c_int;
pub(crate) type SetProgressV1Fn = unsafe extern "C" fn(*mut Ctx, Option<ProgressCb>, *mut c_void);
pub(crate) type SetPreviewV1Fn = unsafe extern "C" fn(Option<PreviewCb>, *const c_char, c_int, bool, bool, *mut c_void) -> c_int;

pub(crate) enum ProgressApi {
    V2(SetProgressV2Fn),
    V1 { progress: SetProgressV1Fn, preview: SetPreviewV1Fn },
}

impl ProgressApi {
    unsafe fn load(lib: &libloading::Library) -> Result<Self, libloading::Error> {
        if let Ok(symbol) = lib.get::<SetProgressV2Fn>(b"sd_ctx_set_progress_callback\0") {
            return Ok(Self::V2(*symbol));
        }
        let progress = *lib.get::<SetProgressV1Fn>(b"sd_set_generation_progress_callback\0")?;
        let preview = *lib.get::<SetPreviewV1Fn>(b"sd_set_preview_callback\0")?;
        Ok(Self::V1 { progress, preview })
    }
}

macro_rules! api {
    ($($name:ident: $ty:ty),* $(,)?) => {
        pub(crate) struct Api {
            $(pub(crate) $name: $ty,)*
        }
        impl Api {
            unsafe fn load(lib: &libloading::Library) -> Result<Self, libloading::Error> {
                Ok(Self {
                    $($name: *lib.get(concat!(stringify!($name), "\0").as_bytes())?,)*
                })
            }
        }
    };
}

api! {
    sd_get_last_error: unsafe extern "C" fn() -> *const c_char,
    sd_tensor_create: unsafe extern "C" fn(i32, usize, *const i64, *const c_void, usize) -> *mut Tensor,
    sd_tensor_free: unsafe extern "C" fn(*mut Tensor),
    sd_tensor_type: unsafe extern "C" fn(*const Tensor) -> i32,
    sd_tensor_rank: unsafe extern "C" fn(*const Tensor) -> usize,
    sd_tensor_dim: unsafe extern "C" fn(*const Tensor, usize) -> i64,
    sd_tensor_byte_size: unsafe extern "C" fn(*const Tensor) -> usize,
    sd_tensor_data: unsafe extern "C" fn(*const Tensor) -> *const c_void,
    sd_ctx_opt_create: unsafe extern "C" fn() -> *mut Opt,
    sd_img_gen_opt_create: unsafe extern "C" fn() -> *mut Opt,
    sd_opt_free: unsafe extern "C" fn(*mut Opt),
    sd_opt_set_bool: unsafe extern "C" fn(*mut Opt, *const c_char, bool) -> c_int,
    sd_opt_set_int: unsafe extern "C" fn(*mut Opt, *const c_char, i64) -> c_int,
    sd_opt_set_float: unsafe extern "C" fn(*mut Opt, *const c_char, f64) -> c_int,
    sd_opt_set_string: unsafe extern "C" fn(*mut Opt, *const c_char, *const c_char) -> c_int,
    sd_opt_set_tensor: unsafe extern "C" fn(*mut Opt, *const c_char, *const Tensor) -> c_int,
    sd_opt_set_tensors: unsafe extern "C" fn(*mut Opt, *const c_char, *const *const Tensor, usize) -> c_int,
    sd_opt_set_floats: unsafe extern "C" fn(*mut Opt, *const c_char, *const f32, usize) -> c_int,
    sd_opt_set_loras: unsafe extern "C" fn(*mut Opt, *const c_char, *const LoraRef, usize) -> c_int,
    sd_ctx_create: unsafe extern "C" fn(*const Opt, *mut *mut Ctx) -> c_int,
    sd_ctx_free: unsafe extern "C" fn(*mut Ctx),
    sd_generate_image: unsafe extern "C" fn(*mut Ctx, *const Opt, *mut *mut Outcome) -> c_int,
    sd_cancel_generation: unsafe extern "C" fn(*mut Ctx, c_int),
    sd_result_get_image_count: unsafe extern "C" fn(*const Outcome) -> usize,
    sd_result_get_image: unsafe extern "C" fn(*const Outcome, usize) -> *const Tensor,
    sd_result_get_generation_info: unsafe extern "C" fn(*const Outcome, usize) -> *const c_char,
    sd_result_free: unsafe extern "C" fn(*mut Outcome),
    sd_set_log_callback: unsafe extern "C" fn(LogCb, *mut c_void),
    sd_list_devices: unsafe extern "C" fn(*mut c_char, usize) -> usize,
    sd_upscaler_opt_create: unsafe extern "C" fn() -> *mut Opt,
    sd_upscale_opt_create: unsafe extern "C" fn() -> *mut Opt,
    sd_upscaler_create: unsafe extern "C" fn(*const Opt, *mut *mut Upscaler) -> c_int,
    sd_upscaler_free: unsafe extern "C" fn(*mut Upscaler),
    sd_upscale: unsafe extern "C" fn(*mut Upscaler, *const Opt, *mut *mut Outcome) -> c_int,
    sd_upscaler_probe_scale: unsafe extern "C" fn(*const c_char) -> c_int,
    sd_commit: unsafe extern "C" fn() -> *const c_char,
    sd_version: unsafe extern "C" fn() -> *const c_char,
}

#[cfg(windows)]
pub(crate) const FILE: &str = "stable-diffusion.dll";
#[cfg(target_os = "macos")]
pub(crate) const FILE: &str = "libstable-diffusion.dylib";
#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) const FILE: &str = "libstable-diffusion.so";

/// Builds that keep ggml and its backends in libraries of their own have this one beside the engine.
/// Prefixed `sd-ggml` is preferred so another ggml in the process cannot collide; bare `ggml` stays as fallback.
#[cfg(windows)]
const GGML_OWN: &str = "sd-ggml.dll";
#[cfg(target_os = "macos")]
const GGML_OWN: &str = "libsd-ggml.dylib";
#[cfg(not(any(windows, target_os = "macos")))]
const GGML_OWN: &str = "libsd-ggml.so";

#[cfg(windows)]
const GGML: &str = "ggml.dll";
#[cfg(target_os = "macos")]
const GGML: &str = "libggml.dylib";
#[cfg(not(any(windows, target_os = "macos")))]
const GGML: &str = "libggml.so";

/// The last error line of the engine's log. A failed load says why only there; calls go one at a time.
static LAST_LOGGED_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// How many tensors of each LoRA file the engine placed on the model, by the engine's own line of the log
/// (`(applied / total) LoRA tensors have been applied, lora_file_path = <path>`), one line for each module of
/// the model (text encoder, diffusion model, VAE) that took tensors of the file; the lines of a file add up.
static LORA_COUNTS: Mutex<Vec<(String, u64, u64)>> = Mutex::new(Vec::new());

/// The counts the engine told since the last call of [`forget_lora_counts`]: file path, applied, total.
pub(crate) fn lora_counts() -> Vec<(String, u64, u64)> {
    LORA_COUNTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

pub(crate) fn forget_lora_counts() {
    LORA_COUNTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clear();
}

/// `(path, applied, total)` of a line the engine writes about a LoRA's tensors; none for any other line. The
/// engine ends each line with ` --- <source file>:<line>`, which is not part of the path.
pub(crate) fn lora_count_in(line: &str) -> Option<(String, u64, u64)> {
    let (counts, rest) = line.split_once("LoRA tensors have been applied")?;
    let counts = &counts[counts.rfind('(')? + 1..];
    let (applied, total) = counts.split_once(')')?.0.split_once('/')?;
    let path = rest.split_once("lora_file_path = ")?.1;
    let path = path.rsplit_once(" --- ").map_or(path, |(path, _)| path).trim();
    Some((path.to_string(), applied.trim().parse().ok()?, total.trim().parse().ok()?))
}

fn note_lora_count(line: &str) {
    if let Some((path, applied, total)) = lora_count_in(line) {
        let mut counts = LORA_COUNTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match counts.iter_mut().find(|(known, _, _)| *known == path) {
            Some((_, seen_applied, seen_total)) => {
                *seen_applied += applied;
                *seen_total += total;
            }
            None => counts.push((path, applied, total)),
        }
    }
}

// Like the native log callback and LoRA counters, the active SDCPP run is
// process-wide. Only diffusion-model confirmations belong here: a flash probe
// can refer to a text encoder or VAE and is not evidence of a diffusion kernel.
static DIFFUSION_REPORT: Mutex<Option<&'static str>> = Mutex::new(None);

pub(crate) fn take_diffusion_report() -> Option<&'static str> {
    DIFFUSION_REPORT.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take()
}

extern "C" fn on_log(level: c_int, text: *const c_char, _data: *mut c_void) {
    if text.is_null() {
        return;
    }
    let line = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    let line = line.trim_end();
    note_lora_count(line);
    if level == LOG_INFO {
        if let Some(mode) = super::attention::reported(line) {
            *DIFFUSION_REPORT.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(mode);
        }
    }
    // SDCPP already reports Sage/INT8 diffusion and the automatic flash
    // probe at INFO. This concrete per-run fallback is normally debug-only.
    if level == LOG_DEBUG && line.starts_with("Qwen Image 2.1: Flash Attention unavailable;") {
        tracing::warn!(target: "sdcpp", "{line}");
        return;
    }
    match level {
        LOG_DEBUG => tracing::debug!(target: "sdcpp", "{line}"),
        LOG_VERBOSE => tracing::trace!(target: "sdcpp", "{line}"),
        LOG_INFO => tracing::info!(target: "sdcpp", "{line}"),
        LOG_WARN => tracing::warn!(target: "sdcpp", "{line}"),
        _ => {
            tracing::error!(target: "sdcpp", "{line}");
            let mut logged = LAST_LOGGED_ERROR.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            note_error(&mut logged, line);
        }
    }
}

// A failed fence is followed by generic execution and cleanup failures.
fn note_error(logged: &mut Option<String>, line: &str) {
    if !logged.as_deref().is_some_and(super::extras::device_lost) {
        *logged = Some(line.to_owned());
    }
}

fn failure_detail(said: String, logged: Option<String>) -> String {
    if said.trim().is_empty() || logged.as_deref().is_some_and(super::extras::device_lost) {
        logged.unwrap_or_else(|| "the engine gave no reason".to_string())
    } else {
        said
    }
}

type SetLogV3 = unsafe extern "C" fn(LogCb, *mut c_void, bool);

unsafe fn register_log_v3(register: SetLogV3, backend: BackendId) {
    // Vulkan can report device loss only in the log. Queuing it lets last_error()
    // see a generic failure and the next run inherit the late diagnostic.
    unsafe { register(on_log, std::ptr::null_mut(), backend != BackendId::Vulkan) };
}

pub(crate) fn forget_logged_error() {
    *LAST_LOGGED_ERROR.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

// The older c-1 and c-2 releases do not export this function. It must not
// participate in Api::load: ordinary image generation uses a different callback.
pub(crate) type UpscaleProgressFn =
    unsafe extern "C" fn(*mut Upscaler, Option<ProgressCbV2>, *mut c_void, *const ProgressOptions) -> c_int;

fn require_upscale_progress(symbol: Option<UpscaleProgressFn>) -> Result<UpscaleProgressFn, EngineError> {
    symbol.ok_or_else(|| unavailable("needs_engine_update", "upscale: sd_upscaler_set_progress_callback".into()))
}

pub(crate) struct Library {
    pub(crate) backend: BackendId,
    // The libraries outlive the function pointers taken from them: fields drop in order, `api` first.
    pub(crate) api: Api,
    pub(crate) progress: ProgressApi,
    _engine: libloading::Library,
    _ggml: Option<libloading::Library>,
}

fn unavailable(code: &str, detail: String) -> EngineError {
    EngineError::Unavailable { code: code.to_string(), detail }
}

fn chain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

fn load_failed(path: &Path, error: &libloading::Error) -> EngineError {
    unavailable("engine_library_failed", format!("{}: {}", path.display(), chain(error)))
}

/// Windows looks for a library's own dependencies beside the process's executable and on PATH, not beside
/// the library: the engine's folder and the folders of its runtimes go to the front of PATH, once.
fn on_search_path(dir: &Path) {
    if !cfg!(windows) {
        return;
    }
    let dir = dir.to_string_lossy();
    let dir = dir.strip_prefix(r"\\?\").unwrap_or(&dir);
    let current = std::env::var("PATH").unwrap_or_default();
    if current.split(';').any(|entry| entry.eq_ignore_ascii_case(dir)) {
        return;
    }
    std::env::set_var("PATH", format!("{dir};{current}"));
}

#[cfg(windows)]
unsafe fn open(path: &Path) -> Result<libloading::Library, libloading::Error> {
    use libloading::os::windows::{Library, LOAD_WITH_ALTERED_SEARCH_PATH};
    Library::load_with_flags(path, LOAD_WITH_ALTERED_SEARCH_PATH).map(Into::into)
}

#[cfg(not(windows))]
unsafe fn open(path: &Path) -> Result<libloading::Library, libloading::Error> {
    libloading::Library::new(path)
}

impl Library {
    pub(crate) fn upscale_progress(&self) -> Result<UpscaleProgressFn, EngineError> {
        // SAFETY: called only after checking the engine protocol; the approved exports
        // use the progress-v2 signature. The caller holds this library throughout upscale.
        let symbol = unsafe { self._engine.get::<UpscaleProgressFn>(b"sd_upscaler_set_progress_callback\0") };
        require_upscale_progress(symbol.ok().map(|register| *register))
    }

    /// Loads the engine from `dir`; `beside` are folders with libraries it depends on (the CUDA runtime).
    pub(crate) fn load(dir: &Path, beside: &[PathBuf], backend: BackendId) -> Result<Self, EngineError> {
        let file = dir.join(FILE);
        if !file.is_file() {
            return Err(unavailable("engine_library_missing", file.display().to_string()));
        }
        // The app ships VC++ in models/engine, older layouts next to the executable. A library loaded
        // by a full path looks in its own folder, the system folders and PATH, not in the program's.
        if let Some(program) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) {
            on_search_path(&program);
            #[cfg(windows)]
            {
                let runtime = program.join("models/engine");
                if runtime.is_dir() {
                    on_search_path(&runtime);
                }
            }
        }
        on_search_path(dir);
        for extra in beside {
            on_search_path(extra);
        }
        let ggml_file = [GGML_OWN, GGML]
            .into_iter()
            .map(|name| dir.join(name))
            .find(|path| path.is_file())
            .unwrap_or_else(|| dir.join(GGML_OWN));
        let ggml = if ggml_file.is_file() {
            let ggml = unsafe { open(&ggml_file) }.map_err(|error| load_failed(&ggml_file, &error))?;
            unsafe {
                let load_all: unsafe extern "C" fn(*const c_char) =
                    *ggml.get(b"ggml_backend_load_all_from_path\0").map_err(|error| load_failed(&ggml_file, &error))?;
                if let Ok(dir) = CString::new(dir.to_string_lossy().into_owned()) {
                    load_all(dir.as_ptr());
                }
            }
            Some(ggml)
        } else {
            None
        };
        let engine = unsafe { open(&file) }.map_err(|error| load_failed(&file, &error))?;
        let api = unsafe { Api::load(&engine) }.map_err(|error| load_failed(&file, &error))?;
        let progress = unsafe { ProgressApi::load(&engine) }.map_err(|error| load_failed(&file, &error))?;
        Ok(Library { api, backend, progress, _engine: engine, _ggml: ggml })
    }

    pub(crate) fn install_log(&self, threaded_abi: bool) -> Result<(), EngineError> {
        if threaded_abi {
            // SAFETY: only an approved sdcpp-c-3 revision takes this branch. The callback
            // and the null userdata remain valid for the lifetime of the engine.
            unsafe {
                let register = self._engine.get::<SetLogV3>(b"sd_set_log_callback\0")
                    .map_err(|error| unavailable("engine_library_missing", error.to_string()))?;
                register_log_v3(*register, self.backend);
            }
        } else {
            unsafe { (self.api.sd_set_log_callback)(on_log, std::ptr::null_mut()) };
        }
        Ok(())
    }

    pub(crate) fn commit(&self) -> String {
        unsafe { text((self.api.sd_commit)()) }
    }

    pub(crate) fn version(&self) -> String {
        unsafe { text((self.api.sd_version)()) }
    }

    /// The devices the engine computes on, one `name<TAB>description` each.
    pub(crate) fn devices(&self) -> Vec<String> {
        unsafe {
            let needed = (self.api.sd_list_devices)(std::ptr::null_mut(), 0);
            if needed == 0 {
                return Vec::new();
            }
            let mut buffer = vec![0u8; needed + 1];
            (self.api.sd_list_devices)(buffer.as_mut_ptr() as *mut c_char, buffer.len());
            let listed = CStr::from_ptr(buffer.as_ptr() as *const c_char).to_string_lossy().into_owned();
            listed.lines().filter(|line| !line.trim().is_empty()).map(str::to_string).collect()
        }
    }

    /// Prefer a device loss over the generic API failure it causes.
    pub(crate) fn last_error(&self) -> String {
        let said = unsafe { text((self.api.sd_get_last_error)()) };
        let logged = LAST_LOGGED_ERROR.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        failure_detail(said, logged)
    }
}

pub(crate) unsafe fn text(pointer: *const c_char) -> String {
    if pointer.is_null() {
        String::new()
    } else {
        CStr::from_ptr(pointer).to_string_lossy().into_owned()
    }
}

/// A set of options of one purpose, freed on drop. A setter that fails is an error with the key and the
/// library's reason: nothing is skipped quietly.
pub(crate) struct Options<'a> {
    library: &'a Library,
    raw: *mut Opt,
}

impl<'a> Options<'a> {
    pub(crate) fn context(library: &'a Library) -> Result<Self, EngineError> {
        Self::made(library, unsafe { (library.api.sd_ctx_opt_create)() })
    }

    pub(crate) fn image(library: &'a Library) -> Result<Self, EngineError> {
        Self::made(library, unsafe { (library.api.sd_img_gen_opt_create)() })
    }

    /// The options that load an image upscaler (`model_path`).
    pub(crate) fn upscaler_load(library: &'a Library) -> Result<Self, EngineError> {
        Self::made(library, unsafe { (library.api.sd_upscaler_opt_create)() })
    }

    /// The options of one upscaling (`image`).
    pub(crate) fn upscaling(library: &'a Library) -> Result<Self, EngineError> {
        Self::made(library, unsafe { (library.api.sd_upscale_opt_create)() })
    }

    fn made(library: &'a Library, raw: *mut Opt) -> Result<Self, EngineError> {
        if raw.is_null() {
            return Err(EngineError::Backend { code: "options".into(), detail: library.last_error() });
        }
        Ok(Options { library, raw })
    }

    pub(crate) fn raw(&self) -> *const Opt {
        self.raw
    }

    fn key(key: &str) -> CString {
        CString::new(key).expect("option keys are literals without a zero byte")
    }

    fn done(&self, key: &str, status: c_int) -> Result<(), EngineError> {
        if status == STATUS_OK {
            return Ok(());
        }
        Err(EngineError::BadRequest { field: key.to_string(), detail: self.library.last_error() })
    }

    pub(crate) fn bool(&self, key: &str, value: bool) -> Result<(), EngineError> {
        let status = unsafe { (self.library.api.sd_opt_set_bool)(self.raw, Self::key(key).as_ptr(), value) };
        self.done(key, status)
    }

    pub(crate) fn int(&self, key: &str, value: i64) -> Result<(), EngineError> {
        let status = unsafe { (self.library.api.sd_opt_set_int)(self.raw, Self::key(key).as_ptr(), value) };
        self.done(key, status)
    }

    pub(crate) fn float(&self, key: &str, value: f64) -> Result<(), EngineError> {
        let status = unsafe { (self.library.api.sd_opt_set_float)(self.raw, Self::key(key).as_ptr(), value) };
        self.done(key, status)
    }

    pub(crate) fn string(&self, key: &str, value: &str) -> Result<(), EngineError> {
        let value = CString::new(value).map_err(|_| EngineError::BadRequest { field: key.to_string(), detail: "a zero byte in the text".into() })?;
        let status = unsafe { (self.library.api.sd_opt_set_string)(self.raw, Self::key(key).as_ptr(), value.as_ptr()) };
        self.done(key, status)
    }

    pub(crate) fn floats(&self, key: &str, values: &[f32]) -> Result<(), EngineError> {
        let status = unsafe { (self.library.api.sd_opt_set_floats)(self.raw, Self::key(key).as_ptr(), values.as_ptr(), values.len()) };
        self.done(key, status)
    }

    /// LoRA files with their weights.
    pub(crate) fn loras(&self, key: &str, values: &[(PathBuf, f32)]) -> Result<(), EngineError> {
        let paths = values
            .iter()
            .map(|(path, _)| CString::new(path.to_string_lossy().into_owned()).map_err(|_| EngineError::BadRequest { field: key.to_string(), detail: "a zero byte in a path".into() }))
            .collect::<Result<Vec<_>, _>>()?;
        let refs: Vec<LoraRef> = values.iter().zip(&paths).map(|((_, weight), path)| LoraRef { is_high_noise: false, multiplier: *weight, path: path.as_ptr() }).collect();
        let status = unsafe { (self.library.api.sd_opt_set_loras)(self.raw, Self::key(key).as_ptr(), refs.as_ptr(), refs.len()) };
        self.done(key, status)
    }

    pub(crate) fn path(&self, key: &str, value: &Path) -> Result<(), EngineError> {
        self.string(key, &value.to_string_lossy())
    }

    fn tensor(&self, key: &str, width: u32, height: u32, channels: u8, data: &[u8]) -> Result<*mut Tensor, EngineError> {
        let shape = [channels as i64, width as i64, height as i64];
        let tensor = unsafe { (self.library.api.sd_tensor_create)(TENSOR_U8, shape.len(), shape.as_ptr(), data.as_ptr() as *const c_void, data.len()) };
        if tensor.is_null() {
            return Err(EngineError::BadRequest { field: key.to_string(), detail: self.library.last_error() });
        }
        Ok(tensor)
    }

    /// An RGB or grey picture as the engine's image tensor: bytes interleaved by channel, rows top to bottom.
    pub(crate) fn picture(&self, key: &str, width: u32, height: u32, channels: u8, data: &[u8]) -> Result<(), EngineError> {
        let tensor = self.tensor(key, width, height, channels, data)?;
        let status = unsafe { (self.library.api.sd_opt_set_tensor)(self.raw, Self::key(key).as_ptr(), tensor) };
        unsafe { (self.library.api.sd_tensor_free)(tensor) };
        self.done(key, status)
    }

    /// Several RGB pictures under one key; they may differ in size.
    pub(crate) fn pictures(&self, key: &str, images: &[(u32, u32, Vec<u8>)]) -> Result<(), EngineError> {
        let mut tensors: Vec<*mut Tensor> = Vec::with_capacity(images.len());
        let mut made = Ok(());
        for (width, height, data) in images {
            match self.tensor(key, *width, *height, 3, data) {
                Ok(tensor) => tensors.push(tensor),
                Err(error) => {
                    made = Err(error);
                    break;
                }
            }
        }
        let status = made.map(|()| {
            let borrowed: Vec<*const Tensor> = tensors.iter().map(|tensor| *tensor as *const Tensor).collect();
            unsafe { (self.library.api.sd_opt_set_tensors)(self.raw, Self::key(key).as_ptr(), borrowed.as_ptr(), borrowed.len()) }
        });
        for tensor in tensors {
            unsafe { (self.library.api.sd_tensor_free)(tensor) };
        }
        self.done(key, status?)
    }
}

impl Drop for Options<'_> {
    fn drop(&mut self) {
        unsafe { (self.library.api.sd_opt_free)(self.raw) };
    }
}

/// A picture read out of an image tensor; `None` when the tensor is not bytes of `[channels, width, height]`.
pub(crate) unsafe fn preview_of(library: &Library, tensor: *const Tensor) -> Option<art_engine_api::Pixels> {
    use art_engine_api::{Pixels, PreviewLayout};
    if tensor.is_null() || (library.api.sd_tensor_type)(tensor) != TENSOR_U8 || (library.api.sd_tensor_rank)(tensor) != 3 {
        tracing::warn!("SDCPP preview is not a packed byte image");
        return None;
    }
    let channels = (library.api.sd_tensor_dim)(tensor, 0);
    let layout = match channels {
        1 => PreviewLayout::Gray,
        3 => PreviewLayout::Rgb,
        4 => PreviewLayout::Rgba,
        _ => {
            tracing::warn!(channels, "Unknown SDCPP preview layout");
            return None;
        }
    };
    let width = u32::try_from((library.api.sd_tensor_dim)(tensor, 1)).ok()?;
    let height = u32::try_from((library.api.sd_tensor_dim)(tensor, 2)).ok()?;
    let bytes = (library.api.sd_tensor_byte_size)(tensor);
    let data = (library.api.sd_tensor_data)(tensor) as *const u8;
    let stride = (width as usize).checked_mul(channels as usize)?;
    if data.is_null() || bytes > isize::MAX as usize || stride.checked_mul(height as usize)? != bytes {
        tracing::warn!(width, height, channels, bytes, "Unexpected SDCPP preview dimensions");
        return None;
    }
    Pixels::from_preview(width, height, layout, stride, std::slice::from_raw_parts(data, bytes))
}

pub(crate) unsafe fn picture_of(library: &Library, tensor: *const Tensor) -> Option<art_engine_api::Pixels> {
    if tensor.is_null() || (library.api.sd_tensor_type)(tensor) != TENSOR_U8 || (library.api.sd_tensor_rank)(tensor) != 3 {
        return None;
    }
    let channels = (library.api.sd_tensor_dim)(tensor, 0);
    let width = (library.api.sd_tensor_dim)(tensor, 1);
    let height = (library.api.sd_tensor_dim)(tensor, 2);
    let bytes = (library.api.sd_tensor_byte_size)(tensor);
    let data = (library.api.sd_tensor_data)(tensor) as *const u8;
    if data.is_null() || channels <= 0 || width <= 0 || height <= 0 {
        return None;
    }
    let width = u32::try_from(width).ok()?;
    let height = u32::try_from(height).ok()?;
    let channels = u8::try_from(channels).ok()?;
    if !matches!(channels, 1 | 3 | 4) || bytes > isize::MAX as usize
        || (width as usize).checked_mul(height as usize)?.checked_mul(channels as usize)? != bytes {
        return None;
    }
    art_engine_api::Pixels::new(width, height, channels, std::slice::from_raw_parts(data, bytes).to_vec())
}

// Progress and LoRA tests share the process-wide SDCPP log buffers.
#[cfg(test)]
static NATIVE_LOG_TEST: Mutex<()> = Mutex::new(());

#[cfg(test)]
#[path = "native_runtime_fixture.rs"]
mod native_runtime_fixture;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_upscale_requires_the_additional_callback() {
        unsafe extern "C" fn present(_: *mut Upscaler, _: Option<ProgressCbV2>, _: *mut c_void, _: *const ProgressOptions) -> c_int {
            STATUS_OK
        }
        assert!(require_upscale_progress(Some(present)).is_ok());
        assert!(matches!(require_upscale_progress(None),
            Err(EngineError::Unavailable { code, detail })
                if code == "needs_engine_update" && detail.contains("sd_upscaler_set_progress_callback")));
    }

    #[test]
    fn vulkan_device_loss_does_not_wait_for_the_c3_output_thread() {
        // A stalled output thread delivers none of the queued messages before last_error().
        unsafe extern "C" fn register(callback: LogCb, data: *mut c_void, queued: bool) {
            if !queued {
                callback(4, c"ggml: ggml_vulkan: device lost on Vulkan0".as_ptr(), data);
                callback(4, c"scheduler cleanup failed: vk::Queue::submit: ErrorDeviceLost".as_ptr(), data);
            }
        }
        let _guard = NATIVE_LOG_TEST.lock().unwrap_or_else(|e| e.into_inner());
        let generic = "diffusion compute failed";
        for (backend, expected) in [
            (BackendId::Vulkan, "ggml: ggml_vulkan: device lost on Vulkan0"),
            (BackendId::Cuda12, generic),
            (BackendId::Cuda13, generic),
        ] {
            forget_logged_error();
            unsafe { register_log_v3(register, backend) };
            let logged = LAST_LOGGED_ERROR.lock().unwrap_or_else(|e| e.into_inner()).take();
            assert_eq!(failure_detail(generic.into(), logged), expected, "{backend:?}");
        }
    }

    #[test]
    fn a_vulkan_fence_failure_survives_cleanup_and_the_generic_api_error() {
        let mut log = None;
        let fence = "Vulkan0: vk::Device::waitForFences: ErrorDeviceLost";
        note_error(&mut log, "allocation failed");
        note_error(&mut log, fence);
        note_error(&mut log, "scheduler cleanup failed");
        assert_eq!(failure_detail("diffusion compute failed".into(), log.take()), fence);
        note_error(&mut log, "unrelated");
        assert_eq!(failure_detail("bad option".into(), log), "bad option");
    }

    #[test]
    fn the_engine_s_count_of_a_loras_tensors_is_read_from_both_forms_of_its_line_and_its_modules_add_up() {
        let path = r"D:\models\lora\a.safetensors";
        assert_eq!(lora_count_in(&format!("(0 / 304) LoRA tensors have been applied, lora_file_path = {path}")), Some((path.to_string(), 0, 304)));
        assert_eq!(lora_count_in(&format!("Only (12 / 304) LoRA tensors have been applied, lora_file_path = {path}")), Some((path.to_string(), 12, 304)));
        assert_eq!(lora_count_in(&format!("(516 / 516) LoRA tensors have been applied, lora_file_path = {path} --- lora.hpp:1054")), Some((path.to_string(), 516, 516)), "the engine's origin suffix is cut off");
        assert_eq!(lora_count_in(&format!("(3 / 304) incompatible LoRA tensors have been skipped, lora_file_path = {path}")), None);
        assert_eq!(lora_count_in("sampling 3/16"), None);
        let _guard = NATIVE_LOG_TEST.lock().unwrap_or_else(|e| e.into_inner());
        forget_lora_counts();
        note_lora_count(&format!("(0 / 12) LoRA tensors have been applied, lora_file_path = {path}"));
        note_lora_count(&format!("(304 / 304) LoRA tensors have been applied, lora_file_path = {path}"));
        assert_eq!(lora_counts(), [(path.to_string(), 304, 316)]);
        forget_lora_counts();
        assert!(lora_counts().is_empty());
    }
}
