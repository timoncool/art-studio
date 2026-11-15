mod context;
mod create_api;
pub mod diagnostics;
mod endpoints;
mod events;
mod guard;
mod hub;
mod journal;
mod localize;
mod revisions;
mod secrets_api;
pub mod service;
mod spa;
mod studio_settings;
mod timings;
mod tools;

mod downloads;
mod engine_setup;

mod bootstrap;
mod files;
mod jobs_api;
mod router;
mod runtime;
mod setup_api;
mod state;
mod ui_api;
pub use bootstrap::{serve, serve_blocking};
#[allow(unused_imports)]
pub(crate) use files::{open_folder, reveal_in_explorer, serve_file_range};
#[allow(unused_imports)]
pub(crate) use jobs_api::enqueue_error;
pub use router::build_router;
pub use runtime::{apply_gpu_choice, augment_path_for_tools, ensure_library_path, init_proxy_route, set_ort_dylib_env};
#[allow(unused_imports)]
pub(crate) use runtime::{models_root, ort_session, point_ort};
pub use state::AppState;

pub(crate) use downloads::Downloads;
pub use hub::flush_on_exit as flush_hub_on_exit;
#[allow(unused_imports)]
pub(crate) use hub::worked as hub_worked;

mod http;
#[allow(unused_imports)]
pub(crate) use http::{joined, refuse};

#[cfg(test)]
pub(crate) use context::RequestContext;
#[allow(unused_imports)]
pub(crate) use context::{carry, carry_job, current_actor};

#[allow(unused_imports)]
pub(crate) use events::publish;

#[cfg(test)]
pub(crate) use revisions::revision;
#[allow(unused_imports)]
pub(crate) use revisions::{save_with_revision, PROJECT_CHANGED};

#[allow(unused_imports)]
pub(crate) use localize::Localize;

#[allow(unused_imports)]
pub(crate) use timings::{arrived, note, recent_timings, since_arrival};

#[cfg(test)]
pub(crate) use engine_setup::{download_components, remove_components, setup_status};
#[allow(unused_imports)]
pub(crate) use engine_setup::{ensure_components, ensure_job_components};

pub(crate) mod agent {
    pub(crate) use super::tools::{
        annotations, app_version, cut, guides, name_agent, resource, run_for_agent, seen, tools, Answer, LIMIT, SKILL, SKILL_URI,
    };
}
