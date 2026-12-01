//! Art Studio service and desktop embedding API.

#[macro_use]
pub mod i18n;
mod app;
mod assets;
mod catalog;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-colour-api"))]
mod colour;
mod create;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-doc-store"))]
mod documents;
mod engines;
mod families;
mod first_run;
mod grids;
mod jobs;
pub mod launch;
mod library;
mod mcp;
mod models;
mod netpolicy;
mod platform;
mod projects;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-region-pipe"))]
mod region;
mod prompts;
mod runs;
mod setup;
#[cfg_attr(not(test), expect(dead_code, reason = "wired by art-upscale-svc"))]
mod upscale;
#[cfg(test)]
mod test_env;
pub mod updates;

/// Whether the mode without the network is on for the data folder `repo_root`: the shell asks it before it asks the
/// updater's address.
pub fn network_offline(repo_root: &std::path::Path) -> bool {
    netpolicy::offline(&app::models_root(repo_root))
}

pub use app::flush_hub_on_exit;
pub use app::{
    apply_gpu_choice, augment_path_for_tools, build_router, diagnostics, ensure_library_path, init_proxy_route, serve, serve_blocking, service,
    set_ort_dylib_env, AppState,
};
pub use dub_llm::net;
pub use jobs::JobQueue;
pub use platform::process_group;
#[cfg(windows)]
pub use setup::windows_downloads;
pub use setup::{Download, Extract, FileSpec, Requirement};
