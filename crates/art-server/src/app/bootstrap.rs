use super::{augment_path_for_tools, build_router, init_proxy_route};
use crate::app::{hub, service};
use crate::{setup, AppState};
use std::path::Path;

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

/// How long a loaded model may stay without work before it leaves the memory.
const MODEL_IDLE: std::time::Duration = std::time::Duration::from_secs(600);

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
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            tick.tick().await;
            let engines = engines.clone();
            if let Err(error) = tokio::task::spawn_blocking(move || engines.unload_idle(MODEL_IDLE)).await {
                tracing::error!("[ERROR] the idle check of the model failed: {error}");
            }
        }
    });
    axum::serve(listener, build_router(state)).await?;
    Ok(())
}
