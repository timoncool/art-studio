//! Diagnostics: the version, the system, the graphics card against CUDA 13, ffmpeg,
//! every component and whether it is on disk, what the engines' DLLs are missing, and the server's latest log lines -
//! as text to copy, and as a bug-report pack (`<root>/reports/*.zip`: the diagnostics, the activity journal and the log).
//! Keys never get in: they are not in the report, and anything in the log that looks like one is masked.

use std::collections::VecDeque;
use std::io::{self, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use tracing::field::{Field, Visit};
use tracing_subscriber::layer::Context;
use tracing_subscriber::Layer;

use crate::platform::{fs::write_atomic_new_with, ids::new_id};
use crate::AppState;

/// How many of the server's latest log lines are kept for the report.
const LOG_LINES: usize = 400;

static LOG: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

/// A tracing layer keeping the latest log lines (info and above) for the report.
pub struct RecentLog;

struct Message(String);

impl Visit for Message {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            self.0 = format!("{value:?}{}", self.0);
        } else {
            self.0.push_str(&format!(" {}={value:?}", field.name()));
        }
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.0 = format!("{value}{}", self.0);
        } else {
            self.0.push_str(&format!(" {}={value}", field.name()));
        }
    }
}

impl<S: tracing::Subscriber> Layer<S> for RecentLog {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        let meta = event.metadata();
        if *meta.level() > tracing::Level::INFO {
            return;
        }
        let mut message = Message(String::new());
        event.record(&mut message);
        let line = masked(&format!("{} {:>5} {}: {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), meta.level(), meta.target(), message.0));
        to_file(&line);
        let mut lines = LOG.lock().unwrap_or_else(|p| p.into_inner());
        lines.push_back(line);
        while lines.len() > LOG_LINES {
            lines.pop_front();
        }
    }
}

/// The process's logging: the console (info and above, RUST_LOG overrides) and the latest lines kept for the report.
/// The service binary and the desktop app call it once at start.
pub fn init_logging() {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;
    let started = tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,ort=warn".into()))
        .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
        .with(RecentLog)
        .try_init();
    if let Err(e) = started {
        eprintln!("[ERROR] logging was set up before: {e}");
    }
}

/// The log on disk, `<root>/logs/art-studio.log`: a crash leaves no other trace, so every line goes straight to the
/// file (no buffer of ours to lose). Past `LOG_FILE_MAX` the file becomes `art-studio.old.log`, replacing the older.
pub const LOG_FILE: &str = "art-studio.log";
pub const LOG_FILE_OLD: &str = "art-studio.old.log";

/// Distinguish a desktop lifecycle from the worker/probe startup banners.
pub fn desktop_phase(phase: &'static str) {
    tracing::info!(pid = std::process::id(), phase, "ART_DESKTOP");
}
const LOG_FILE_MAX: u64 = 8 * 1024 * 1024;

struct LogSink {
    file: std::fs::File,
    written: u64,
}

static SINK: Mutex<Option<LogSink>> = Mutex::new(None);
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Starts writing the log to `<root>/logs` and records crashes there: a panic of any thread and, on Windows, an
/// exception nobody handles (an engine DLL running an instruction this processor lacks, a bad access) with its code
/// and the module it came from. The service binary and the desktop app call it once the data folder is known.
pub fn log_to_file(root: &Path) {
    let dir = root.join("logs");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        tracing::error!("[ERROR] {}: the log folder was not created, the log stays in memory only: {e}", dir.display());
        return;
    }
    if LOG_DIR.set(dir.clone()).is_err() {
        return;
    }
    match open_sink(&dir, true) {
        Ok(sink) => *SINK.lock().unwrap_or_else(|p| p.into_inner()) = Some(sink),
        Err(e) => {
            tracing::error!("[ERROR] {}: the log file was not opened, the log stays in memory only: {e}", dir.join(LOG_FILE).display());
            return;
        }
    }
    to_file(&format!("==== Art Studio {} started {} (pid {})", env!("CARGO_PKG_VERSION"), chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), std::process::id()));
    let earlier = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        append_apart(&format!("{} [PANIC] thread {}: {info}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), thread.name().unwrap_or("?")));
        earlier(info);
    }));
    #[cfg(windows)]
    crash::watch();
}

/// The log file, the one of the last start moved aside when it has grown past `LOG_FILE_MAX` (`rotate_big`).
fn open_sink(dir: &Path, rotate_big: bool) -> std::io::Result<LogSink> {
    let path = dir.join(LOG_FILE);
    if rotate_big && std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_FILE_MAX) {
        std::fs::rename(&path, dir.join(LOG_FILE_OLD))?;
    }
    let file = std::fs::OpenOptions::new().create(true).append(true).open(&path)?;
    let written = file.metadata().map(|m| m.len()).unwrap_or(0);
    Ok(LogSink { file, written })
}

/// One line to the log file through a handle of its own: a panicking or crashing thread may hold the log's lock.
fn append_apart(line: &str) {
    let Some(dir) = LOG_DIR.get() else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(LOG_FILE)) {
        let _ = writeln!(f, "{line}");
    }
}

/// One line to the log file, when there is one; past `LOG_FILE_MAX` the file is moved aside and a new one begins.
fn to_file(line: &str) {
    let Some(dir) = LOG_DIR.get() else { return };
    let mut sink = SINK.lock().unwrap_or_else(|p| p.into_inner());
    let Some(s) = sink.as_mut() else { return };
    if s.written > LOG_FILE_MAX {
        *sink = None;
        match open_sink(dir, true) {
            Ok(fresh) => *sink = Some(fresh),
            Err(e) => {
                eprintln!("[ERROR] {}: the log file was not rotated: {e}", dir.join(LOG_FILE).display());
                return;
            }
        }
    }
    let Some(s) = sink.as_mut() else { return };
    let bytes = format!("{line}\n");
    match s.file.write_all(bytes.as_bytes()) {
        Ok(()) => s.written += bytes.len() as u64,
        Err(e) => eprintln!("[ERROR] the log file did not take a line: {e}"),
    }
}

#[cfg(windows)]
mod crash {
    use windows_sys::Win32::Foundation::{EXCEPTION_ACCESS_VIOLATION, EXCEPTION_ILLEGAL_INSTRUCTION, EXCEPTION_STACK_OVERFLOW, HMODULE};
    use windows_sys::Win32::System::Diagnostics::Debug::{SetUnhandledExceptionFilter, EXCEPTION_POINTERS};
    use windows_sys::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT};

    const EXCEPTION_CONTINUE_SEARCH: i32 = 0;

    pub fn watch() {
        // SAFETY: the filter is a plain function that lives as long as the process.
        unsafe { SetUnhandledExceptionFilter(Some(on_crash)) };
    }

    /// The module holding `addr` and the offset in it, as the Windows event log names a crash.
    fn module_of(addr: usize) -> (String, usize) {
        let mut module: HMODULE = std::ptr::null_mut();
        // SAFETY: the address is only looked up; the module's refcount is left as it is.
        let found = unsafe { GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, addr as *const u16, &mut module) } != 0;
        if !found {
            return ("?".to_string(), addr);
        }
        let mut name = [0u16; 520];
        // SAFETY: the buffer's length is passed with it.
        let n = unsafe { GetModuleFileNameW(module, name.as_mut_ptr(), name.len() as u32) } as usize;
        (String::from_utf16_lossy(&name[..n.min(name.len())]), addr - module as usize)
    }

    unsafe extern "system" fn on_crash(info: *const EXCEPTION_POINTERS) -> i32 {
        // SAFETY: Windows passes the record of the exception being raised.
        let record = unsafe { info.as_ref().and_then(|i| i.ExceptionRecord.as_ref()) };
        let Some(record) = record else { return EXCEPTION_CONTINUE_SEARCH };
        let code = record.ExceptionCode;
        let what = match code {
            EXCEPTION_ILLEGAL_INSTRUCTION => " (an instruction this processor does not have)",
            EXCEPTION_ACCESS_VIOLATION => " (access violation)",
            EXCEPTION_STACK_OVERFLOW => " (stack overflow)",
            _ => "",
        };
        let (module, offset) = module_of(record.ExceptionAddress as usize);
        let line = format!(
            "{} [CRASH] exception 0x{:08x}{what} in {module} at offset 0x{offset:x}, thread {}",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
            code as u32,
            std::thread::current().name().unwrap_or("?"),
        );
        super::append_apart(&line);
        EXCEPTION_CONTINUE_SEARCH
    }
}

/// Anything that looks like a key masked: OpenRouter, the studio's own API, Google, fal, Hugging Face, bearer headers.
fn masked(text: &str) -> String {
    static KEYS: OnceLock<regex::Regex> = OnceLock::new();
    let keys = KEYS.get_or_init(|| regex::Regex::new(r"(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|hf_[A-Za-z0-9]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{20,}|(?i:bearer)\s+[A-Za-z0-9._-]{12,})").expect("key pattern"));
    keys.replace_all(text, "[key]").into_owned()
}

pub(super) fn recent_log() -> Vec<String> {
    LOG.lock().unwrap_or_else(|p| p.into_inner()).iter().cloned().collect()
}

/// The diagnostics as data.
fn report(root: &Path, gate: &Result<Vec<String>, String>) -> Value {
    let gpu = crate::engines::hw::gpu_report();
    let hw = crate::engines::hw::snapshot();
    let setup = super::engine_setup::setup_status_gated(root, gate.as_deref().unwrap_or_default());
    let components: Vec<Value> = setup.components.iter().map(|c| json!({ "id": c.id, "installed": c.installed, "size": c.size, "on_disk": c.bytes_on_disk })).collect();
    #[cfg(windows)]
    // ffmpeg found on PATH counts as installed (setup's rule), so its own files are not checked
    let installed: Vec<&str> = setup.components.iter().filter(|c| c.installed && !(c.id == "ffmpeg" && crate::setup::ffmpeg_on_path() && c.bytes_on_disk == 0)).map(|c| c.id.as_str()).collect();
    #[cfg(windows)]
    let dll = match crate::setup::dll_imports::check_components(root, &|id| installed.contains(&id), &mut |_, _| {}) {
        Ok(missing) => json!(missing),
        Err(e) => json!([format!("the check failed: {e}")]),
    };
    #[cfg(not(windows))]
    let dll = json!([]);
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "os": format!("{} ({})", sysinfo::System::long_os_version().or_else(|_| sysinfo::System::name()).unwrap_or_else(|_| std::env::consts::OS.to_string()), std::env::consts::ARCH),
        "gpu": gpu,
        "memory": { "vram_total": hw.total_vram, "vram_free": hw.free_vram, "ram_total": hw.total_ram, "ram_used": hw.used_ram },
        "ffmpeg_on_path": crate::setup::ffmpeg_on_path(),
        "models_dir": setup.models_dir,
        "free_bytes": setup.free_bytes,
        "ready": gate.is_ok().then_some(setup.ready),
        "first_run_error": gate.as_ref().err(),
        "components": components,
        "dll_missing": dll,
        "data_dir": root.to_string_lossy(),
    })
}

/// The diagnostics as text to paste into an issue.
fn text(report: &Value, log: &[String]) -> String {
    let gb = |b: &Value| b.as_u64().map(|b| format!("{:.1} GB", b as f64 / 1e9)).unwrap_or_else(|| "?".into());
    let gib = |b: &Value| b.as_u64().map(|b| format!("{:.1} GB", b as f64 / crate::engines::hw::GIB)).unwrap_or_else(|| "?".into());
    let gpu = &report["gpu"];
    let mut out = String::new();
    out.push_str(&format!("Art Studio {}\n", report["version"].as_str().unwrap_or_default()));
    out.push_str(&format!("OS: {}\n", report["os"].as_str().unwrap_or_default()));
    out.push_str(&format!(
        "GPU: {} · driver {} · CUDA {} · CC {} · CUDA 13 build: {}\n",
        gpu["name"].as_str().unwrap_or("none"),
        gpu["driverVersion"].as_str().unwrap_or("?"),
        gpu["cudaDriver"].as_str().unwrap_or("?"),
        gpu["compute"].as_str().unwrap_or("?"),
        if gpu["cuda13Ok"] == true { "yes".to_string() } else { format!("no ({})", gpu["reason"].as_str().unwrap_or("?")) },
    ));
    out.push_str(&format!("VRAM: {} free of {} · RAM: {} used of {}\n", gib(&report["memory"]["vram_free"]), gib(&report["memory"]["vram_total"]), gib(&report["memory"]["ram_used"]), gib(&report["memory"]["ram_total"])));
    out.push_str(&format!("ffmpeg on PATH: {}\n", report["ffmpeg_on_path"]));
    out.push_str(&format!("Models: {} · free {} · ready: {}\n", report["models_dir"].as_str().unwrap_or_default(), gb(&report["free_bytes"]), report["ready"]));
    if let Some(error) = report["first_run_error"].as_str() {
        out.push_str(&format!("First run record unreadable: {error}\n"));
    }
    out.push_str("Components:\n");
    for c in report["components"].as_array().into_iter().flatten() {
        out.push_str(&format!("  {} {}\n", if c["installed"] == true { "[OK]" } else { "[--]" }, c["id"].as_str().unwrap_or_default()));
    }
    let missing = report["dll_missing"].as_array().cloned().unwrap_or_default();
    out.push_str(&format!("DLL check: {}\n", if missing.is_empty() { "nothing missing".to_string() } else { missing.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; ") }));
    out.push_str(&format!("\nLatest log ({} lines):\n", log.len()));
    for line in log {
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// GET /diagnostics: the report and its text.
pub async fn get(State(st): State<AppState>) -> Response {
    match tokio::task::spawn_blocking(move || report(&st.repo_root, &gate_of(&st))).await {
        Ok(report) => {
            let log = recent_log();
            Json(json!({ "text": text(&report, &log), "report": report })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

fn previous_crash(root: &Path) -> Option<crate::engines::failures::Crash> {
    let read = |name: &str| match std::fs::read_to_string(root.join("logs").join(name)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => {
            tracing::error!("[ERROR] the log {name} is unreadable, so a crash in it is not seen: {e}");
            String::new()
        }
    };
    crate::engines::failures::previous_run_crash(&format!("{}\n{}", read(LOG_FILE_OLD), read(LOG_FILE)))
}

/// The answer of `GET /diagnostics/crash`: the crash of the previous run with its words, and the whole table.
fn crash_answer(crash: Option<crate::engines::failures::Crash>) -> Value {
    let last = crash.map(|crash| {
        let explained = crash.code.as_deref().and_then(crate::engines::failures::explain_exception);
        json!({ "crash": crash, "explained": explained })
    });
    let table: Vec<Value> = crate::engines::failures::crash_table().into_iter().map(|(code, explained)| json!({ "code": code, "cause": explained.cause, "text": explained.text })).collect();
    json!({ "last": last, "table": table })
}

/// GET /diagnostics/crash: whether the previous run ended in a crash, what its code means, and the table of codes.
pub async fn crash(State(st): State<AppState>) -> Response {
    let root = st.repo_root.clone();
    match tokio::task::spawn_blocking(move || crash_answer(previous_crash(&root))).await {
        Ok(answer) => Json(answer).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// What the first run waits for on this computer, so that `ready` here is the one of `/setup/status`; the record
/// of the first run that cannot be read is named in the report, which is still made.
fn gate_of(st: &AppState) -> Result<Vec<String>, String> {
    let saved = crate::first_run::saved(&st.repo_root).map_err(|e| e.detail)?;
    Ok(crate::first_run::gate(&st.repo_root, &st.models_root, &super::families_api::EngineRuns::of(&st.engines), saved.low_memory))
}

fn pack(
    root: &Path,
    timestamp: &str,
    id: &str,
    write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
) -> Result<PathBuf, String> {
    let dir = root.join("reports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join(format!("art-studio-report-{timestamp}-{id}.zip"));
    write_atomic_new_with(&path, write)?;
    Ok(path)
}

fn write_pack(file: impl Write + Seek, root: &Path, report: &Value, log: &[String]) -> io::Result<()> {
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut put = |name: &str, body: &[u8]| -> io::Result<()> {
        zip.start_file(name, options).map_err(io::Error::other)?;
        zip.write_all(body)
    };
    put("diagnostics.txt", text(report, log).as_bytes())?;
    put("diagnostics.json", &serde_json::to_vec_pretty(report).map_err(io::Error::other)?)?;

    let mut warnings = String::new();
    let mut attach = |name: &str, source: io::Result<String>| -> io::Result<()> {
        match source {
            Ok(contents) => put(name, masked(&contents).as_bytes()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => {
                warnings.push_str(&format!("Skipped {name}: {error}\n"));
                Ok(())
            }
        }
    };
    attach("journal.jsonl", std::fs::read_to_string(root.join("journal.jsonl")))?;
    for name in [LOG_FILE_OLD, LOG_FILE] {
        let source = std::fs::read(root.join("logs").join(name))
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
        attach(name, source)?;
    }
    if !warnings.is_empty() {
        put("attachment-warnings.txt", masked(&warnings).as_bytes())?;
    }
    zip.finish().map_err(io::Error::other)?;
    Ok(())
}

/// POST /diagnostics/report: packs the bug report into the data folder and answers its path.
pub async fn make_report(State(st): State<AppState>) -> Response {
    make_report_with(move || {
        let root = &st.repo_root;
        let report = report(root, &gate_of(&st));
        let log = recent_log();
        let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        pack(root, &timestamp, &new_id(), |file| write_pack(file, root, &report, &log))
    })
    .await
}

async fn make_report_with(build: impl FnOnce() -> Result<PathBuf, String> + Send + 'static) -> Response {
    match tokio::task::spawn_blocking(build).await {
        Ok(Ok(path)) => Json(json!({ "path": path.to_string_lossy() })).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "report_failed", "detail": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

fn is_report_path(dir: &Path, path: &Path) -> bool {
    path.parent().is_some_and(|parent| parent == dir)
        && path.extension().is_some_and(|extension| extension == "zip")
        && path.is_file()
}

/// POST /diagnostics/report/reveal {path}: shows a report of the data folder in the file manager.
pub async fn reveal_report(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let dir = st.repo_root.join("reports");
    let asked = PathBuf::from(body.get("path").and_then(Value::as_str).unwrap_or_default());
    if !is_report_path(&dir, &asked) {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "no_report", "detail": asked.to_string_lossy() }))).into_response();
    }
    crate::app::reveal_in_explorer(asked.to_string_lossy().into_owned());
    Json(json!({ "ok": true })).into_response()
}

pub async fn reveal_logs(State(st): State<AppState>) -> Response {
    let dir = st.repo_root.join("logs");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "io", "detail": format!("{}: {e}", dir.display()) }))).into_response();
    }
    // open the folder itself; `reveal_in_explorer` would run `explorer /select,<dir>`, which selects the folder in
    // its parent and, on a path with a space, is misparsed into opening Documents instead (#20).
    if let Err(e) = crate::app::open_folder(&dir) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "io", "detail": format!("{}: {e}", dir.display()) }))).into_response();
    }
    Json(json!({ "ok": true })).into_response()
}

#[cfg(test)]
mod tests {
    use std::fs::{self, File};
    use std::io::{Read, SeekFrom};

    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use axum::routing::post;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    const REPORT_TIMESTAMP: &str = "20261117-100500";
    const FIRST_ID: &str = "0000000001";
    const SECOND_ID: &str = "0000000002";

    async fn post_report(
        build: impl FnOnce() -> Result<PathBuf, String> + Clone + Send + Sync + 'static,
    ) -> (StatusCode, Value) {
        let response = Router::new()
            .route("/diagnostics/report", post(move || make_report_with(build)))
            .oneshot(Request::post("/diagnostics/report").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), 1 << 16).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    fn test_pack(root: &Path, id: &str, report: &Value) -> Result<PathBuf, String> {
        pack(root, REPORT_TIMESTAMP, id, |file| write_pack(file, root, report, &[]))
    }

    #[tokio::test]
    async fn reports_in_the_same_second_publish_separate_complete_archives() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let request = |id, version| {
            let root = root.to_owned();
            post_report(move || test_pack(&root, id, &json!({ "version": version })))
        };
        let (status, first) = request(FIRST_ID, "first").await;
        assert_eq!(status, StatusCode::OK);

        let logs = root.join("logs");
        fs::create_dir(&logs).unwrap();
        let sources = [
            (root.join("journal.jsonl"), "journal.jsonl"),
            (logs.join(LOG_FILE_OLD), LOG_FILE_OLD),
            (logs.join(LOG_FILE), LOG_FILE),
        ];
        for (source, _) in &sources {
            fs::write(source, b"key sk-or-v1-abcdef1234567890 used\n").unwrap();
        }
        let (status, second) = request(SECOND_ID, "second").await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(first["path"], second["path"]);

        for (answer, version, entry_count) in [(first, "first", 2), (second, "second", 5)] {
            let path = Path::new(answer["path"].as_str().unwrap());
            assert!(is_report_path(&root.join("reports"), path));
            assert!(path.file_name().unwrap().to_str().unwrap().starts_with("art-studio-report-20261117-100500-"));
            let mut zip = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
            assert_eq!(zip.len(), entry_count);
            let report = json!({ "version": version });
            let mut contents = String::new();
            zip.by_name("diagnostics.txt").unwrap().read_to_string(&mut contents).unwrap();
            assert_eq!(contents, text(&report, &[]));
            let saved: Value = serde_json::from_reader(zip.by_name("diagnostics.json").unwrap()).unwrap();
            assert_eq!(saved, report);
            if version == "second" {
                for (_, name) in &sources {
                    contents.clear();
                    zip.by_name(name).unwrap().read_to_string(&mut contents).unwrap();
                    assert_eq!(contents, "key [key] used\n");
                }
            }
        }
    }

    #[tokio::test]
    async fn report_name_collision_returns_an_error_without_replacing_the_archive() {
        let root = tempfile::tempdir().unwrap();
        let first = test_pack(root.path(), FIRST_ID, &json!({ "version": "first" })).unwrap();
        let original = fs::read(&first).unwrap();
        let report_root = root.path().to_owned();
        let (status, answer) = post_report(move || test_pack(&report_root, FIRST_ID, &json!({ "version": "second" }))).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(answer["error"], "report_failed");
        assert!(answer["detail"].as_str().unwrap().contains(first.to_str().unwrap()));
        assert_eq!(fs::read(&first).unwrap(), original);
        assert_eq!(fs::read_dir(root.path().join("reports")).unwrap().count(), 1);
    }

    struct FailingWriter<'a> {
        file: &'a mut File,
        fail_on: &'static [u8],
    }

    impl Write for FailingWriter<'_> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if bytes.starts_with(self.fail_on) {
                return Err(io::Error::other("injected ZIP write failure"));
            }
            self.file.write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.file.flush()
        }
    }

    impl Seek for FailingWriter<'_> {
        fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
            self.file.seek(position)
        }
    }

    #[tokio::test]
    async fn report_writer_failure_returns_report_failed_and_publishes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let first = test_pack(root.path(), FIRST_ID, &json!({ "version": "first" })).unwrap();
        let original = fs::read(&first).unwrap();
        let reports = root.path().join("reports");
        let second = reports.join(format!("art-studio-report-{REPORT_TIMESTAMP}-{SECOND_ID}.zip"));

        // The second entry name is written while adding entries; the central directory is written only by finish.
        let fail_points: [&[u8]; 2] = [b"diagnostics.json", b"PK\x01\x02"];
        for fail_on in fail_points {
            let report_root = root.path().to_owned();
            let (status, answer) = post_report(move || {
                pack(&report_root, REPORT_TIMESTAMP, SECOND_ID, |file| {
                    write_pack(FailingWriter { file, fail_on }, &report_root, &json!({ "version": "second" }), &[])
                })
            })
            .await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(answer["error"], "report_failed");
            assert!(answer["detail"].as_str().unwrap().contains("injected ZIP write failure"), "{answer}");
            assert!(!second.exists());
            assert_eq!(fs::read(&first).unwrap(), original);
            assert_eq!(fs::read_dir(&reports).unwrap().count(), 1);
        }
    }

    #[tokio::test]
    async fn unreadable_attachments_are_reported_without_losing_available_data() {
        for (unreadable_log, available_log) in [(LOG_FILE_OLD, LOG_FILE), (LOG_FILE, LOG_FILE_OLD)] {
            let root = tempfile::tempdir().unwrap();
            let journal = root.path().join("journal.jsonl");
            fs::write(&journal, [0xff]).unwrap();
            let journal_error = fs::read_to_string(&journal).unwrap_err();
            let logs = root.path().join("logs");
            let unreadable_path = logs.join(unreadable_log);
            fs::create_dir_all(&unreadable_path).unwrap();
            let log_error = fs::read(&unreadable_path).unwrap_err();
            fs::write(logs.join(available_log), b"key sk-or-v1-abcdef1234567890 used\n").unwrap();

            let report = json!({ "version": "test" });
            let report_root = root.path().to_owned();
            let request_report = report.clone();
            let (status, answer) = post_report(move || test_pack(&report_root, FIRST_ID, &request_report)).await;
            assert_eq!(status, StatusCode::OK);

            let mut zip = zip::ZipArchive::new(File::open(answer["path"].as_str().unwrap()).unwrap()).unwrap();
            assert_eq!(zip.len(), 4);
            let saved: Value = serde_json::from_reader(zip.by_name("diagnostics.json").unwrap()).unwrap();
            assert_eq!(saved, report);
            let mut contents = String::new();
            zip.by_name("diagnostics.txt").unwrap().read_to_string(&mut contents).unwrap();
            assert_eq!(contents, text(&report, &[]));
            contents.clear();
            zip.by_name(available_log).unwrap().read_to_string(&mut contents).unwrap();
            assert_eq!(contents, "key [key] used\n");
            contents.clear();
            zip.by_name("attachment-warnings.txt").unwrap().read_to_string(&mut contents).unwrap();
            assert_eq!(contents, format!("Skipped journal.jsonl: {journal_error}\nSkipped {unreadable_log}: {log_error}\n"));
            assert!(zip.by_name("journal.jsonl").is_err());
            assert!(zip.by_name(unreadable_log).is_err());
        }
    }

    #[test]
    fn keys_are_masked_in_the_log() {
        assert_eq!(masked("key sk-or-v1-abcdef1234567890 used"), "key [key] used");
        assert_eq!(masked("Authorization: Bearer abcdefghijklmnop"), "Authorization: [key]");
        assert_eq!(masked("AIzaSyA1234567890abcdefghijk ok"), "[key] ok");
        assert_eq!(masked("job 12 finished in 3.2 s"), "job 12 finished in 3.2 s");
    }

    #[test]
    fn a_log_grown_past_its_limit_is_moved_aside_at_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(LOG_FILE), vec![b'x'; LOG_FILE_MAX as usize + 1]).unwrap();
        std::fs::write(dir.path().join(LOG_FILE_OLD), b"older").unwrap();
        let sink = open_sink(dir.path(), true).unwrap();
        assert_eq!(sink.written, 0);
        assert_eq!(std::fs::metadata(dir.path().join(LOG_FILE_OLD)).unwrap().len(), LOG_FILE_MAX + 1, "the older one is replaced");
        drop(sink);
        std::fs::write(dir.path().join(LOG_FILE), b"small").unwrap();
        let sink = open_sink(dir.path(), true).unwrap();
        assert_eq!(sink.written, 5, "a small log is kept and appended to");
    }

    #[test]
    fn the_crash_of_the_previous_run_is_told_with_its_words_and_the_table_comes_with_it() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("logs")).unwrap();
        std::fs::write(
            root.path().join("logs").join(LOG_FILE),
            "==== Art Studio 1 started t (pid 1)\n2026-11-17 10:05:00 [CRASH] exception 0xc0000135 in C:\\a\\x.dll at offset 0x1, thread t\n==== Art Studio 1 started t (pid 2)\nfine\n",
        )
        .unwrap();
        let answer = crash_answer(previous_crash(root.path()));
        assert_eq!(answer["last"]["crash"]["code"], "0xC0000135");
        assert!(answer["last"]["explained"]["text"].as_str().unwrap().contains("Visual C++"), "{answer}");
        assert!(answer["table"].as_array().unwrap().len() >= 9);
        let clean = crash_answer(None);
        assert!(clean["last"].is_null() && !clean["table"].as_array().unwrap().is_empty());
    }

    #[test]
    fn the_text_names_the_card_and_every_component() {
        let report = json!({ "version": "1.0.0", "os": "Windows 11", "gpu": { "name": "RTX 4090", "driverVersion": "581.29", "cudaDriver": "13.0", "compute": "8.9", "cuda13Ok": true },
            "memory": { "vram_total": 24_000_000_000u64, "vram_free": 20_000_000_000u64, "ram_total": 64_000_000_000u64, "ram_used": 10_000_000_000u64 },
            "ffmpeg_on_path": true, "models_dir": "D:/m", "free_bytes": 100_000_000_000u64, "ready": true,
            "components": [{ "id": "model-a", "installed": true }, { "id": "model-b", "installed": false }], "dll_missing": [] });
        let t = text(&report, &["a log line".into()]);
        assert!(t.contains("RTX 4090") && t.contains("[OK] model-a") && t.contains("[--] model-b") && t.contains("nothing missing") && t.contains("a log line"));
    }
}
