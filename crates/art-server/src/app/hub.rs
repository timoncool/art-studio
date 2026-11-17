//! Studio Hub in Art Studio: anonymous statistics (only after the first-run screen showed its checkbox, off under
//! DO_NOT_TRACK or STUDIO_TELEMETRY=0) and the news feed shown on top of the bundled news.

use std::path::Path;
use std::sync::OnceLock;

mod extra;

use crate::jobs::{JobCompletion, JobKind, JobStatus};

static HUB: OnceLock<Option<studio_hub_client::Hub>> = OnceLock::new();

pub fn start(repo_root: &Path, _workspace: &Path) {
    HUB.get_or_init(|| {
        let models_root = crate::app::models_root(repo_root);
        crate::netpolicy::follow(&models_root);
        if crate::netpolicy::offline(&models_root) {
            tracing::info!("Studio Hub is off for this run: the mode without the network is on");
            return None;
        }
        let gpu = crate::engines::hw::gpu_report();
        let name = gpu.name.clone().unwrap_or_default().to_ascii_lowercase();
        let vendor = if gpu.nvidia {
            "nvidia"
        } else if name.contains("amd") || name.contains("radeon") {
            "amd"
        } else if name.contains("intel") {
            "intel"
        } else if name.is_empty() {
            "none"
        } else {
            "other"
        };
        let http = match dub_llm::net::async_builder().dns_resolver(std::sync::Arc::new(crate::netpolicy::Offline)).build() {
            Ok(http) => http,
            Err(e) => {
                eprintln!("[ERROR] Studio Hub is off for this run, its HTTP client was not built: {e}");
                return None;
            }
        };
        let os_label = format!(
            "{} {}",
            sysinfo::System::name().unwrap_or_else(|_| std::env::consts::OS.to_string()),
            sysinfo::System::os_version().unwrap_or_default()
        )
        .to_ascii_lowercase();
        let config = studio_hub_client::HubConfig {
            app: "art".into(),
            version: crate::app::service::app_version().to_string(),
            data_dir: repo_root.to_path_buf(),
            http,
            os_label,
            gpu: studio_hub_client::Gpu {
                vendor: vendor.into(),
                vram_gb: studio_hub_client::Gpu::vram_bucket(crate::engines::hw::snapshot().total_vram),
                backend: if gpu.cuda_build.is_some() { "cuda" } else { "cpu" }.into(),
            },
            ui_lang: ui_lang(),
            urls: Vec::new(),
        };
        match studio_hub_client::Hub::new(config) {
            Ok(hub) => {
                hub.spawn();
                Some(hub)
            }
            Err(e) => {
                eprintln!("[ERROR] Studio Hub is off for this run, its state file cannot be read: {e}");
                None
            }
        }
    });
}

/// The day's statistics, sent as the studio closes instead of at its next start; at most a few seconds.
pub fn flush_on_exit() {
    let Some(hub) = HUB.get().and_then(Option::as_ref).cloned() else { return };
    match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime.block_on(hub.flush(std::time::Duration::from_secs(8))),
        Err(e) => eprintln!("[ERROR] the statistics were not sent at exit, no runtime: {e}"),
    }
}

/// Counts every call of the program's own API by its route template, an agent's calls included; unchanged when the
/// hub did not start.
pub fn track(router: axum::Router) -> axum::Router {
    match HUB.get().and_then(Option::as_ref) {
        Some(hub) => hub.track(router),
        None => router,
    }
}

/// The hub's routes for the window (`/v1/hub/*`); none when the hub did not start.
pub fn router<S: Clone + Send + Sync + 'static>() -> axum::Router<S> {
    HUB.get().and_then(Option::as_ref).map(studio_hub_client::Hub::router).unwrap_or_default()
}

/// The other programs of timoncool's on this computer and their data folders, to take models from.
pub fn neighbors() -> Vec<(String, std::path::PathBuf)> {
    HUB.get().and_then(Option::as_ref).map(|hub| hub.neighbors().into_iter().map(|n| (n.app, n.data_dir)).collect()).unwrap_or_default()
}

/// A model download finished: the step between installing the studio and the first creation.
pub fn setup_ready() {
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        hub.setup_ready();
    }
}

/// A model download failed: its error code (network, disk_space, hash_mismatch...), the components and the host it
/// failed on. The detail itself is in the window's language and would split one cause into rows per language.
pub fn setup_failed(code: &str, ids: &[String], detail: &str) {
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        hub.setup_failed(&setup_failure(code, ids, detail));
    }
}

/// The language the window shows, two letters, as the hub's report names it.
fn ui_lang() -> String {
    crate::i18n::language().language.as_str().to_string()
}

/// The window's language changed.
pub(crate) fn set_ui_lang(lang: &str) {
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        hub.set_ui_lang(lang);
    }
}

/// One picture the engine made on its own (the queue gives it to one run at a time, so the seconds are the
/// engine's, not the wait behind another job): counted as `<kind>_work_s` with the seconds the engine took, and
/// with the model set it ran on. A picture has no seconds of result, so `worked` of the client, which needs them, is
/// not used; the work goes into the megapixel-steps of the report's new fields.
pub(crate) struct UnitWork<'a> {
    pub(crate) kind: &'a str,
    pub(crate) set: &'a str,
    pub(crate) components: Vec<String>,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) steps: u32,
    pub(crate) engine: std::time::Duration,
}

pub(crate) fn unit_done(work: &UnitWork) {
    extra::add_work(&chrono::Utc::now().format("%Y-%m-%d").to_string(), work.set, work.width, work.height, work.steps);
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        record_unit(hub, work);
    }
}

fn record_unit(hub: &studio_hub_client::Hub, work: &UnitWork) {
    static WORK_S: std::sync::Mutex<std::collections::BTreeMap<String, f64>> = std::sync::Mutex::new(std::collections::BTreeMap::new());
    let counter = format!("{}_work_s", work.kind);
    let whole = {
        let mut totals = WORK_S.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        whole_seconds_added(totals.entry(counter.clone()).or_default(), work.engine.as_secs_f64())
    };
    if whole > 0 {
        hub.count(&counter, whole);
    }
    hub.used_models(Some(work.set), &work.components, 1);
}

/// Adds `seconds` to the running `total` of a counter that takes whole seconds and gives the whole seconds the sum
/// gained: the counter carries the real sum, short pictures included, less the fraction not yet whole.
fn whole_seconds_added(total: &mut f64, seconds: f64) -> u64 {
    let before = total.floor();
    *total += seconds.max(0.0);
    (total.floor() - before) as u64
}

/// GET /hub/outgoing: today's report as it would leave now, whether this build adds the new fields to it, and
/// `report` null when nothing is recorded or the statistics are off.
pub(super) async fn outgoing_route(axum::extract::State(st): axum::extract::State<crate::AppState>) -> axum::Json<serde_json::Value> {
    let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let report = HUB.get().and_then(Option::as_ref).and_then(|hub| outgoing(hub, &day, &st.models_root));
    axum::Json(serde_json::json!({ "report": report, "new_fields": extra::SEND_NEW_FIELDS, "started": HUB.get().is_some_and(Option::is_some) }))
}

/// The report of `day` as it would leave now: the client's, with the new fields when this build sends them.
pub(crate) fn outgoing(hub: &studio_hub_client::Hub, day: &str, models_root: &Path) -> Option<serde_json::Value> {
    let report = serde_json::to_value(hub.report_for(day)?).ok()?;
    let hw = crate::engines::hw::snapshot();
    let mode = crate::engines::selection::load_selection(models_root).get("run_mode").and_then(serde_json::Value::as_str).unwrap_or("local").to_string();
    let fields = extra::fields(day, hw.total_vram, hw.total_ram, &mode);
    Some(extra::merged(report, &fields, extra::SEND_NEW_FIELDS))
}

fn setup_failure(code: &str, ids: &[String], detail: &str) -> String {
    let host = detail.split("://").nth(1).map(|rest| rest.split(['/', ':', ' ', ')']).next().unwrap_or("")).unwrap_or("");
    [code, &ids.join(","), host].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" ")
}

/// A finished job, counted as `<kind>_done`, `<kind>_failed` or `<kind>_cancelled`; a failure keeps its reason,
/// which the hub client scrubs. Downloads are counted by `setup_ready` and `setup_failed`.
pub(crate) fn job_ended(completion: &JobCompletion) {
    record_job(HUB.get().and_then(Option::as_ref), completion);
}

fn completion_counter(kind: JobKind, status: JobStatus) -> Option<String> {
    if matches!(kind, JobKind::Download | JobKind::Benchmark) {
        return None;
    }
    let outcome = match status {
        JobStatus::Done => "done",
        JobStatus::Cancelled => "cancelled",
        _ => "failed",
    };
    Some(format!("{}_{outcome}", kind.as_str()))
}

fn record_job(hub: Option<&studio_hub_client::Hub>, completion: &JobCompletion) {
    let Some(hub) = hub else { return };
    let Some(counter) = completion_counter(completion.kind, completion.status) else { return };
    hub.count(&counter, 1);
    if completion.status == JobStatus::Error {
        hub.failed(completion.kind.as_str(), &crate::i18n::in_english(completion.error.as_deref().unwrap_or("")));
    }
}

#[cfg(test)]
mod wire_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_failure_names_its_components_and_host() {
        let ids = vec!["model-a".to_string(), "engine-runtime".to_string()];
        let detail = "https://huggingface.co/owner/x/resolve/abc/m.gguf: io: connection reset";
        assert_eq!(setup_failure("network", &ids, detail), "network model-a,engine-runtime huggingface.co");
        assert_eq!(setup_failure("disk_space", &[], "not enough disk space"), "disk_space");
    }

    #[test]
    fn completion_counters_keep_outcomes_and_leave_downloads_out() {
        for status in [JobStatus::Done, JobStatus::Error, JobStatus::Cancelled] {
            assert_eq!(completion_counter(JobKind::Download, status), None);
            assert_eq!(completion_counter(JobKind::Benchmark, status), None, "the check of the machine is not a picture");
        }
        assert_eq!(completion_counter(JobKind::Image, JobStatus::Done).as_deref(), Some("image_done"));
        assert_eq!(completion_counter(JobKind::Edit, JobStatus::Error).as_deref(), Some("edit_failed"));
        assert_eq!(completion_counter(JobKind::Upscale, JobStatus::Cancelled).as_deref(), Some("upscale_cancelled"));
        assert_eq!(completion_counter(JobKind::Train, JobStatus::Done).as_deref(), Some("train_done"));
    }

    #[test]
    fn the_engine_seconds_add_up_as_they_are_and_not_rounded_per_picture() {
        let mut total = 0.0;
        assert_eq!((whole_seconds_added(&mut total, 0.4), whole_seconds_added(&mut total, 0.4)), (0, 0), "two short pictures are not a second yet");
        assert_eq!(whole_seconds_added(&mut total, 0.4), 1, "the third makes 1.2 s");
        assert_eq!(whole_seconds_added(&mut total, 2.5), 2, "3.7 s in all");
        assert_eq!(whole_seconds_added(&mut total, 0.3), 1, "4.0 s in all");
        assert!((total - 4.0).abs() < 1e-9);
    }

    #[tokio::test]
    async fn missing_hub_completion_observer_keeps_job_results() {
        let queue = crate::jobs::JobQueue::with_completion_observer(|completion| record_job(None, completion));
        for expected in [Ok(serde_json::json!({"done":true})), Err("job error".to_string())] {
            let answer = expected.clone();
            let (_, result) = queue
                .enqueue_awaitable(crate::jobs::JobMeta::new(JobKind::Image, None), Box::new(move |_| answer))
                .await.unwrap();
            let actual = tokio::time::timeout(std::time::Duration::from_secs(5), result).await.unwrap().unwrap();
            assert_eq!(actual, expected);
        }
    }
}
