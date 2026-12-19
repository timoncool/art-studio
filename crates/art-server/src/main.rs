//! Entry point of art-server: serves axum on 127.0.0.1:8798 (port from ART_STUDIO_PORT).
//! The root folder is ART_STUDIO_ROOT, otherwise the process's working directory.

use art_server::service::{self, Claim};
use art_server::{augment_path_for_tools, init_proxy_route, serve, AppState};
use std::path::PathBuf;
use std::time::Duration;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    art_server::init_runtime_process();
    // Killing art-server.exe must leave no orphaned helper processes behind.
    let bound = art_server::process_group::bind_children_to_this_process();

    art_server::diagnostics::init_logging();
    if !bound {
        tracing::error!("the process did not join its job object: sidecars are stopped only by their own destructors");
    }

    let repo_root = std::env::var("ART_STUDIO_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().expect("cwd"));
    let _instance = service::claim_instance()?;
    art_server::diagnostics::log_to_file(&repo_root);
    art_server::ensure_library_path(&repo_root);

    let port = service::listen_port().map_err(anyhow::Error::msg)?;
    let listener = match tokio::task::spawn_blocking(move || service::claim_port(port, Duration::from_secs(20))).await? {
        Ok(Claim::Bound(l)) => l,
        Ok(Claim::AlreadyRunning(r)) => anyhow::bail!(
            "Art Studio {} is already running on 127.0.0.1:{port} ({}, repo_root={}); not starting a second service",
            r.version,
            r.service_executable,
            r.repo_root
        ),
        Err(busy) => return Err(busy.into()),
    };

    // The folders of downloaded binaries go on PATH before startup, so a download finds them without a restart.
    art_server::apply_gpu_choice(&repo_root);
    art_server::set_ort_dylib_env(&repo_root);
    augment_path_for_tools(&repo_root);
    init_proxy_route(&repo_root);

    let state = AppState::new(&repo_root);
    tracing::info!(
        "art-server {}: repo_root={}, workspace={}, web_root={:?}",
        service::app_version(),
        state.repo_root.display(),
        state.workspace.display(),
        state.web_root
    );

    tracing::info!("listening on http://{}", listener.local_addr()?);
    serve(state, listener).await
}
