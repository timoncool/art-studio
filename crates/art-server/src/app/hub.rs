//! Studio Hub in Art Studio: anonymous statistics (only after the person ticked the box, off under DO_NOT_TRACK or
//! STUDIO_TELEMETRY=0) and the news feed shown on top of the bundled news. Neither goes out before the box is answered
//! or while the mode without the network is on, so the hub's own `spawn` is not used.

use std::path::Path;
use std::sync::OnceLock;

use axum::response::IntoResponse;

use crate::jobs::{JobCompletion, JobKind, JobStatus};

static HUB: OnceLock<Option<studio_hub_client::Hub>> = OnceLock::new();
static MODELS_ROOT: OnceLock<std::path::PathBuf> = OnceLock::new();

/// When the hub's background turns look, ask and report; one value in the program, shorter ones in tests.
#[derive(Clone, Copy)]
struct Pace {
    poll: std::time::Duration,
    feed_every: std::time::Duration,
    feed_retry: std::time::Duration,
    report_first: std::time::Duration,
    report_every: std::time::Duration,
}

const PACE: Pace = Pace {
    poll: std::time::Duration::from_secs(5),
    feed_every: std::time::Duration::from_secs(3600),
    feed_retry: std::time::Duration::from_secs(600),
    report_first: std::time::Duration::from_secs(60),
    report_every: std::time::Duration::from_secs(6 * 3600),
};

fn is_offline() -> bool {
    MODELS_ROOT.get().is_some_and(|root| crate::families::network(root).offline)
}

/// Whether the person has answered the statistics box (either way); read from the hub's own state route.
async fn acknowledged(hub: &studio_hub_client::Hub) -> bool {
    use tower::ServiceExt;
    let request = match axum::http::Request::get("/v1/hub/state").body(axum::body::Body::empty()) {
        Ok(request) => request,
        Err(e) => {
            tracing::error!("[ERROR] the hub's state request was not built: {e}");
            return false;
        }
    };
    let response = match hub.router::<()>().oneshot(request).await {
        Ok(response) => response,
        Err(e) => match e {},
    };
    let bytes = match axum::body::to_bytes(response.into_body(), 4 * 1024 * 1024).await {
        Ok(bytes) => bytes,
        Err(e) => {
            tracing::error!("[ERROR] the hub's state was not read: {e}");
            return false;
        }
    };
    match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(state) => state["telemetry"]["acknowledged"].as_bool().unwrap_or(false),
        Err(e) => {
            tracing::error!("[ERROR] the hub's state is not JSON: {e}");
            false
        }
    }
}

/// The feed of notices and the day's reports: nothing leaves before the person answered the statistics box, and
/// nothing leaves while the mode without the network is on (checked on every turn, so switching it on stops them).
async fn run_turns(hub: studio_hub_client::Hub, offline: impl Fn() -> bool, pace: Pace) {
    let mut next_feed = tokio::time::Instant::now();
    let mut next_report: Option<tokio::time::Instant> = None;
    loop {
        if offline() || !acknowledged(&hub).await {
            next_report = None;
        } else {
            let now = tokio::time::Instant::now();
            if now >= next_feed {
                next_feed = now + match hub.refresh().await {
                    Ok(()) => pace.feed_every,
                    Err(e) => {
                        tracing::warn!("studio hub: the feed was not fetched: {e}");
                        pace.feed_retry
                    }
                };
            }
            let due = *next_report.get_or_insert(now + pace.report_first);
            if now >= due {
                hub.send_reports().await;
                next_report = Some(tokio::time::Instant::now() + pace.report_every);
            }
        }
        tokio::time::sleep(pace.poll).await;
    }
}

/// A route of the hub's own that goes to the network when called.
fn reaches_network(path: &str) -> bool {
    path == "/v1/hub/refresh" || path == "/v1/hub/flush" || path.starts_with("/v1/hub/media/")
}

/// The code and the text of the refusal of a network route of the hub, or none when it may go out.
fn network_refusal(offline: bool, answered: bool) -> Option<(&'static str, String)> {
    if offline {
        Some(("offline", t!("hub-offline")))
    } else if !answered {
        Some(("statistics_not_answered", t!("hub-not-answered")))
    } else {
        None
    }
}

async fn gate_network(request: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    if !reaches_network(request.uri().path()) {
        return next.run(request).await;
    }
    let answered = match HUB.get().and_then(Option::as_ref) {
        Some(hub) => acknowledged(hub).await,
        None => false,
    };
    match network_refusal(is_offline(), answered) {
        Some((code, detail)) => (
            axum::http::StatusCode::CONFLICT,
            axum::Json(serde_json::json!({ "error": code, "code": code, "detail": detail })),
        )
            .into_response(),
        None => next.run(request).await,
    }
}

pub fn start(repo_root: &Path, models_root: &Path) {
    HUB.get_or_init(|| {
        let _ = MODELS_ROOT.set(models_root.to_path_buf());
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
        let http = match dub_llm::net::async_builder().build() {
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
            ui_lang: "en".into(),
            urls: Vec::new(),
        };
        match studio_hub_client::Hub::new(config) {
            Ok(hub) => {
                tokio::spawn(run_turns(hub.clone(), is_offline, PACE));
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
    if is_offline() {
        return;
    }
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
    HUB.get()
        .and_then(Option::as_ref)
        .map(|hub| hub.router().layer(axum::middleware::from_fn(gate_network)))
        .unwrap_or_default()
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

/// Whether anonymous statistics are being counted now: the person ticked the box and nothing turned it off.
pub fn statistics_on() -> bool {
    HUB.get().and_then(Option::as_ref).is_some_and(studio_hub_client::Hub::telemetry_on)
}

/// A model download failed: its error code (network, disk_space, hash_mismatch...), the components and the host it
/// failed on. The detail itself is in the window's language and would split one cause into rows per language.
pub fn setup_failed(code: &str, ids: &[String], detail: &str) {
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        hub.setup_failed(&setup_failure(code, ids, detail));
    }
}

/// Work that had the engine to itself (the job queue runs one job at a time): the seconds of output it made and the
/// seconds the engine took, for the speed of each class of card.
#[expect(dead_code, reason = "reports job timings to the hub (hub counters stage)")]
pub(crate) fn worked(kind: &str, media_secs: f64, work: std::time::Duration) {
    if let Some(hub) = HUB.get().and_then(Option::as_ref) {
        hub.worked(kind, media_secs, work);
    }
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
    if kind == JobKind::Download {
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
        }
        assert_eq!(completion_counter(JobKind::Image, JobStatus::Done).as_deref(), Some("image_done"));
        assert_eq!(completion_counter(JobKind::Edit, JobStatus::Error).as_deref(), Some("edit_failed"));
        assert_eq!(completion_counter(JobKind::Upscale, JobStatus::Cancelled).as_deref(), Some("upscale_cancelled"));
        assert_eq!(completion_counter(JobKind::Train, JobStatus::Done).as_deref(), Some("train_done"));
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

    async fn fake_hub() -> (String, std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>) {
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let kept = seen.clone();
        let app = axum::Router::new().fallback(move |request: axum::extract::Request| {
            let kept = kept.clone();
            async move {
                kept.lock().unwrap().push((request.method().to_string(), request.uri().path().to_string()));
                axum::Json(serde_json::json!({ "ok": true }))
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, seen)
    }

    #[tokio::test]
    async fn nothing_is_sent_to_the_hub_until_the_box_is_answered_and_never_offline() {
        let mut env = crate::test_env::EnvGuard::take().await;
        let (url, seen) = fake_hub().await;
        let data = tempfile::tempdir().unwrap();
        env.set("TIMONCOOL_SHARED_DIR", data.path().join("shared"));
        for name in ["STUDIO_HUB_URL", "DO_NOT_TRACK", "STUDIO_TELEMETRY"] {
            env.remove(name);
        }
        let hub = studio_hub_client::Hub::new(studio_hub_client::HubConfig {
            app: "art".into(),
            version: "0.0.0".into(),
            data_dir: data.path().to_path_buf(),
            http: reqwest::Client::new(),
            os_label: "test".into(),
            gpu: studio_hub_client::Gpu { vendor: "none".into(), vram_gb: "?".into(), backend: "cpu".into() },
            ui_lang: "en".into(),
            urls: vec![url],
        })
        .unwrap();
        let ms = std::time::Duration::from_millis;
        let pace = Pace { poll: ms(30), feed_every: ms(150), feed_retry: ms(150), report_first: ms(100), report_every: ms(200) };
        let offline = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = offline.clone();
        let turns = tokio::spawn(run_turns(hub.clone(), move || flag.load(std::sync::atomic::Ordering::SeqCst), pace));
        let requests = || seen.lock().unwrap().clone();

        tokio::time::sleep(ms(600)).await;
        assert!(requests().is_empty(), "a request of any method left before the person answered: {:?}", requests());

        hub.acknowledge(false);
        tokio::time::sleep(ms(500)).await;
        assert!(requests().iter().any(|(method, path)| method == "GET" && path == "/v1/feed/art"), "no feed after the answer");
        assert!(requests().iter().all(|(method, _)| method == "GET"), "a report left although the box stayed empty: {:?}", requests());

        hub.acknowledge(true);
        hub.count("image_done", 1);
        tokio::time::sleep(ms(700)).await;
        assert!(requests().iter().any(|(method, path)| method == "POST" && path == "/v1/report"), "no report after the tick: {:?}", requests());

        offline.store(true, std::sync::atomic::Ordering::SeqCst);
        tokio::time::sleep(ms(150)).await;
        let before = requests().len();
        hub.count("image_done", 1);
        tokio::time::sleep(ms(800)).await;
        assert_eq!(requests().len(), before, "a request left in the mode without the network: {:?}", requests());
        turns.abort();
    }

    #[test]
    fn the_hub_routes_that_reach_the_network_are_refused_offline_and_before_the_answer() {
        assert!(reaches_network("/v1/hub/refresh") && reaches_network("/v1/hub/flush") && reaches_network("/v1/hub/media/a.png"));
        assert!(!reaches_network("/v1/hub/state") && !reaches_network("/v1/hub/telemetry"));
        assert_eq!(network_refusal(true, true).map(|r| r.0), Some("offline"));
        assert_eq!(network_refusal(false, false).map(|r| r.0), Some("statistics_not_answered"));
        assert!(network_refusal(false, true).is_none());
    }
}
