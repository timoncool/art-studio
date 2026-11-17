//! Art Studio service and desktop embedding API.

#[macro_use]
pub mod i18n;
mod app;
mod assets;
mod catalog;
mod create;
mod engines;
mod families;
mod first_run;
mod jobs;
mod library;
mod mcp;
mod models;
mod platform;
mod projects;
mod prompts;
mod runs;
mod setup;
#[cfg(test)]
mod test_env;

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
