use std::cell::RefCell;
use std::future::{poll_fn, Future};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{mpsc, Arc, TryLockError};
use std::time::{Duration, Instant};

use axum::body::{self, Body};
use axum::http::{header, Request, StatusCode};
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tokio::time::timeout;
use tower::ServiceExt;

use super::{apply_limit, reserve, Bucket};
use crate::engines::selection::set_selection;
use crate::netpolicy::{follow, limit_kbps, LIMIT_KEY, OFFLINE_KEY};
use crate::updates::{self, Progress, Stored};
use crate::AppState;

const WATCHDOG: Duration = Duration::from_secs(10);

tokio::task_local! {
    static BUDGET: FixtureBudget;
}

struct FixtureBudget {
    models_root: PathBuf,
    bucket: Arc<Bucket>,
    now: Instant,
    clock: RefCell<Option<Clock>>,
    limit_read: RefCell<Option<LimitRead>>,
}

pub(in crate::netpolicy) fn models_root() -> Option<PathBuf> {
    BUDGET.try_with(|fixture| fixture.models_root.clone()).ok()
}

pub(super) fn with_budget<T>(operation: impl FnOnce(&Bucket, Instant) -> T) -> Option<T> {
    BUDGET.try_with(|fixture| operation(&fixture.bucket, fixture.now)).ok()
}

struct LimitRead {
    started: Option<oneshot::Sender<()>>,
    observed: oneshot::Sender<u64>,
    resume: mpsc::Receiver<()>,
}

pub(super) fn observe_limit_update() {
    let started = BUDGET.try_with(|fixture| {
        fixture.limit_read.borrow_mut().as_mut().and_then(|read| read.started.take())
    });
    if let Ok(Some(started)) = started {
        started.send(()).expect("fixture limit update was not observed");
    }
}

pub(super) fn pause_after_limit_read(limit: u64) {
    if let Ok(Some(read)) = BUDGET.try_with(|fixture| fixture.limit_read.borrow_mut().take()) {
        read.observed.send(limit).expect("fixture limit read was not observed");
        read.resume.recv_timeout(WATCHDOG).expect("fixture limit publication was not released");
    }
}

pub(in crate::netpolicy) struct Clock {
    entered: Option<oneshot::Sender<Duration>>,
    elapsed: oneshot::Receiver<()>,
}

pub(in crate::netpolicy) fn take_clock() -> Option<Clock> {
    BUDGET
        .try_with(|fixture| fixture.clock.borrow_mut().take().expect("one chunk per fixture attempt"))
        .ok()
}

impl Clock {
    pub(in crate::netpolicy) async fn wait(mut self, delay: Duration) {
        poll_fn(|cx| {
            let timer = Pin::new(&mut self.elapsed).poll(cx);
            if timer.is_pending() {
                if let Some(entered) = self.entered.take() {
                    entered.send(delay).expect("fixture wait was not observed");
                }
            }
            timer
        })
        .await
        .expect("fixture clock was dropped");
    }
}

impl AppState {
    // Cargo does not set cfg(test) for the server when it is linked into the desktop unit tests.
    #[doc(hidden)]
    pub async fn assert_updater_pacing<Callback>(test_name: &str, make_callback: impl Fn() -> Callback)
    where
        Callback: FnMut(usize, Option<u64>) + Send + 'static,
    {
        if std::env::var_os("ART_STUDIO_MODELS_ROOT").is_some() {
            // AppState::new can remove retired files from the chosen models directory.
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", test_name])
                .env_remove("ART_STUDIO_MODELS_ROOT")
                .output()
                .expect("fixture test process did not start");
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(output.status.success() && stdout.contains("1 passed;"), "{}\n{stdout}\n{stderr}", output.status);
            return;
        }

        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let models_root = root.path().join("models");
        assert_eq!(state.models_root, models_root);
        let app = crate::build_router(state);
        set_selection(&models_root, LIMIT_KEY, "256").unwrap();
        let budget = Arc::new(Bucket::new());
        let now = Instant::now();
        let model_delay = Duration::from_secs(3);
        let combined_delay = Duration::from_secs(4);

        let start_attempt = |now, reserve_model, limit_read| {
            let repo_root = root.path().to_owned();
            let mut callback = make_callback();
            let (entered, waiting) = oneshot::channel();
            let (advance, elapsed) = oneshot::channel();
            let fixture = FixtureBudget {
                models_root: models_root.clone(),
                bucket: Arc::clone(&budget),
                now,
                clock: RefCell::new(Some(Clock { entered: Some(entered), elapsed })),
                limit_read: RefCell::new(None),
            };
            let attempt = tokio::spawn(BUDGET.scope(fixture, async move {
                if reserve_model {
                    BUDGET.with(|fixture| apply_limit(&fixture.models_root));
                    assert_eq!(reserve(768_000), model_delay);
                }
                BUDGET.with(|fixture| *fixture.limit_read.borrow_mut() = limit_read);
                let mut launched = false;
                let installed = AppState::download_and_install_update(&repo_root, async {
                    callback(256_000, Some(256_000));
                    AppState::commit_update_install();
                    launched = true;
                    Ok::<_, std::io::Error>(())
                })
                .await;
                (installed, launched)
            }));
            (waiting, advance, attempt)
        };

        let (observed, old_read) = oneshot::channel();
        let (publish_old, resume) = mpsc::channel();
        let (waiting, advance, attempt) = start_attempt(now, true, Some(LimitRead {
            started: None,
            observed,
            resume,
        }));
        assert_eq!(timeout(WATCHDOG, old_read).await.unwrap().unwrap(), 256_000);

        let (started, publishing) = oneshot::channel();
        let (observed, new_read) = oneshot::channel();
        let (publish_new, resume) = mpsc::channel();
        let new_settings = FixtureBudget {
            models_root: models_root.clone(),
            bucket: Arc::clone(&budget),
            now,
            clock: RefCell::new(None),
            limit_read: RefCell::new(Some(LimitRead { started: Some(started), observed, resume })),
        };
        let request = Request::post("/engine/select")
            .header(header::HOST, "127.0.0.1:8798")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "key": LIMIT_KEY, "value": "512" }).to_string()))
            .unwrap();
        let runtime = tokio::runtime::Handle::current();
        let mut acknowledge = tokio::task::spawn_blocking(move || {
            runtime.block_on(BUDGET.scope(new_settings, async move {
                let response = app.oneshot(request).await.unwrap();
                let limit_at_response = BUDGET.with(|fixture| fixture.bucket.limit());
                (response, limit_at_response)
            }))
        });
        tokio::select! {
            biased;
            result = &mut acknowledge => panic!("POST /engine/select completed without publishing: {:?}", result.unwrap().0.status()),
            started = timeout(WATCHDOG, publishing) => {
                started.expect("POST /engine/select did not reach publication")
                    .expect("POST /engine/select dropped the publication probe");
            }
        }
        assert_eq!(limit_kbps(&models_root), 512);
        assert_eq!(budget.limit(), 256_000);
        assert!(matches!(budget.limit_updates.try_lock(), Err(TryLockError::WouldBlock)));
        assert!(!acknowledge.is_finished(), "the request returned while the old read held publication");
        publish_old.send(()).unwrap();

        assert_eq!(timeout(WATCHDOG, new_read).await.unwrap().unwrap(), 512_000);
        assert_eq!(timeout(WATCHDOG, waiting).await.unwrap().unwrap(), combined_delay);
        assert_eq!(budget.limit(), 256_000, "the new limit has been read but not published");
        assert!(!acknowledge.is_finished(), "the request returned before publishing the new limit");
        publish_new.send(()).unwrap();

        let (response, limit_at_response) = timeout(WATCHDOG, acknowledge).await.unwrap().unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let selection: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(selection[LIMIT_KEY].as_str(), Some("512"));
        assert_eq!(limit_at_response, 512_000);
        assert_eq!(budget.limit(), 512_000);

        let new_cost = Duration::from_millis(500);
        assert!(!attempt.is_finished(), "the updater must still be waiting with its clock frozen");
        assert_eq!(budget.reserve_at(256_000, now), combined_delay + new_cost);
        advance.send(()).unwrap();
        assert_eq!(timeout(WATCHDOG, attempt).await.unwrap().unwrap(), (true, true));
        assert_eq!(budget.limit(), 512_000);

        set_selection(&models_root, LIMIT_KEY, "256").unwrap();
        let now = now + combined_delay + new_cost;
        let (waiting, advance, attempt) = start_attempt(now, true, None);
        assert_eq!(timeout(WATCHDOG, waiting).await.unwrap().unwrap(), combined_delay);
        set_selection(&models_root, OFFLINE_KEY, "on").unwrap();
        follow(&models_root);
        let cancelled = timeout(WATCHDOG, attempt).await;
        set_selection(&models_root, OFFLINE_KEY, "off").unwrap();
        follow(&models_root);
        drop(advance);
        assert_eq!(
            cancelled.expect("offline must interrupt the wait before the clock advances").unwrap(),
            (false, false),
        );
        let progress = updates::view("0.0.0", &Stored::default(), Vec::new(), 0).progress;
        assert!(matches!(progress, Progress::Failed { code, .. } if code == "offline"));

        let (waiting, advance, attempt) = start_attempt(now + combined_delay, false, None);
        assert_eq!(timeout(WATCHDOG, waiting).await.unwrap().unwrap(), Duration::from_secs(1));
        advance.send(()).unwrap();
        assert_eq!(timeout(WATCHDOG, attempt).await.unwrap().unwrap(), (true, true));
    }
}
