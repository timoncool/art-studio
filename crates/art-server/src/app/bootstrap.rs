use super::{augment_path_for_tools, build_router, init_proxy_route};
use crate::app::{hub, service};
use crate::{setup, AppState};
use std::path::Path;
use std::time::Duration;

const THUMB_PRUNE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// Serves on a tokio runtime of its own until it stops. The desktop shell calls it from a background thread, so
/// the service runs inside the shell's process; the listener is already claimed by the caller
/// (`service::claim_port`).
pub fn serve_blocking(repo_root: impl AsRef<Path>, listener: std::net::TcpListener) -> anyhow::Result<()> {
    let root = repo_root.as_ref().to_path_buf();
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async move {
        augment_path_for_tools(&root);
        init_proxy_route(&root);
        serve(AppState::new(&root), listener).await
    })
}

/// Serves the API and the window's page on a claimed listener until the runtime stops.
pub async fn serve(state: AppState, listener: std::net::TcpListener) -> anyhow::Result<()> {
    listener.set_nonblocking(true)?;
    service::record_port(listener.local_addr()?.port());
    let listener = tokio::net::TcpListener::from_std(listener)?;
    if let Err(e) = crate::updates::note_start(&state.repo_root, service::app_version()) {
        tracing::error!("[ERROR] the version of this start was not noted, \"What's new\" may be shown again: {e}");
    }
    hub::start(&state.repo_root, &state.models_root);
    // models another program already has are linked in at start; only what is missing everywhere is downloaded
    let root = state.repo_root.clone();
    tokio::task::spawn_blocking(move || {
        for (id, app) in setup::import_from_neighbors(&root, &hub::neighbors(), false) {
            tracing::info!("model {id} taken from {app}, not downloaded");
        }
    });
    super::families_api::keep_fresh(state.models_root.clone());
    // a model nothing has used for a while leaves the card to other programs
    let engines = state.engines.clone();
    let jobs = state.jobs.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let checked_at = std::time::Instant::now();
            if !jobs.queue_empty_for_unload().await {
                continue;
            }
            let engines = engines.clone();
            if let Err(error) = tokio::task::spawn_blocking(move || engines.unload_idle_at(checked_at)).await {
                tracing::error!("[ERROR] the idle check of the model failed: {error}");
            }
        }
    });
    serve_with_thumbnail_pruning(state, listener, THUMB_PRUNE_EVERY).await?;
    Ok(())
}

async fn serve_with_thumbnail_pruning(
    state: AppState,
    listener: tokio::net::TcpListener,
    prune_every: Duration,
) -> std::io::Result<()> {
    let library = state.library.clone();
    let pruning = async move {
        loop {
            let library = library.clone();
            match tokio::task::spawn_blocking(move || library.prune_thumbs()).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => tracing::error!("[ERROR] thumbnail cache pruning failed: {error}"),
                Err(error) => tracing::error!("[ERROR] the thumbnail pruning task failed: {error}"),
            }
            tokio::time::sleep(prune_every).await;
        }
    };
    tokio::select! {
        result = async { axum::serve(listener, build_router(state)).await } => result,
        _ = pruning => unreachable!("thumbnail pruning loop does not exit"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::new_work;
    use std::fs;
    use std::time::SystemTime;
    use tracing::instrument::WithSubscriber;

    fn expire_thumb(path: &Path) {
        fs::OpenOptions::new().write(true).open(path).unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(31 * 24 * 60 * 60)).unwrap();
    }

    #[tokio::test]
    async fn starts_thumbnail_pruning_without_waiting_for_the_interval() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(new_work("source", 1)).unwrap();
        let expired = state.library.thumb(&work.id, 192).unwrap();
        let recent = state.library.thumb(&work.id, 384).unwrap();
        expire_thumb(&expired);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        tokio::select! {
            result = serve_with_thumbnail_pruning(state, listener, THUMB_PRUNE_EVERY) => {
                panic!("serving ended early: {result:?}");
            }
            result = tokio::time::timeout(Duration::from_secs(5), async {
                while expired.try_exists().unwrap() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }) => result.expect("expired thumbnail was not removed at startup"),
        }
        assert!(recent.is_file());
    }

    #[tokio::test]
    async fn starts_thumbnail_pruning_again_after_a_cache_error() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(new_work("source", 1)).unwrap();
        let expired = state.library.thumb(&work.id, 192).unwrap();
        expire_thumb(&expired);
        let cache = expired.parent().unwrap();
        let moved_cache = cache.with_file_name("moved-thumbs");
        fs::rename(cache, &moved_cache).unwrap();
        fs::File::create(cache).unwrap();

        let log = root.path().join("pruning.log");
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_writer(std::sync::Mutex::new(fs::File::create(&log).unwrap()))
            .finish();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/works", listener.local_addr().unwrap());
        let check = async {
            while !fs::read_to_string(&log).unwrap().contains("thumbnail cache pruning failed:") {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let response = reqwest::Client::builder().no_proxy().build().unwrap()
                .get(url).send().await.unwrap();
            assert_eq!(response.status(), reqwest::StatusCode::OK);
            let page: serde_json::Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
            assert_eq!(page["works"][0]["id"].as_str(), Some(work.id.as_str()));

            fs::remove_file(cache).unwrap();
            fs::rename(&moved_cache, cache).unwrap();
            while expired.try_exists().unwrap() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            result = serve_with_thumbnail_pruning(state, listener, Duration::from_millis(25))
                .with_subscriber(subscriber) => panic!("serving ended early: {result:?}"),
            result = tokio::time::timeout(Duration::from_secs(5), check) => {
                result.expect("pruning error was not logged, works were unavailable, or pruning did not retry");
            }
        }
    }
}
