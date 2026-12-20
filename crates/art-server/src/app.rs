mod assets_api;
mod assistant_api;
mod assistant_runtime;
mod catalog_api;
mod colour_api;
mod context;
mod control_api;
mod create_api;
mod detector_api;
mod documents_api;
mod editor_api;
pub mod diagnostics;
mod endpoints;
mod engines_api;
mod events;
mod families_api;
pub(crate) use families_api::exact_part_download_bytes;
mod first_run_api;
mod grids_api;
mod guard;
pub(crate) use guard::local_origin;
mod hub;
mod journal;
mod localize;
mod machine_api;
mod memory_api;
mod network_api;
pub(crate) mod cloud_policy;
mod cloud_policy_api;
mod openrouter_catalog;
pub(crate) mod cloud_generation;
mod cloud_quote;
mod pipelines_api;
mod plugins_api;
mod pose_api;
mod projects_api;
mod prompts_api;
mod prompt_group_pages;
mod library_duplicate_maintenance;
mod library_duplicates_api;
mod prompt_groups_api;
mod queue_api;
mod region_api;
mod revisions;
mod secrets_api;
pub mod service;
mod spa;
mod studio_settings;
mod text_fonts_api;
mod text_mask_api;
mod timings;
mod tools;
mod updates_api;
mod upscale_api;
mod vision_api;
mod voice_api;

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
pub(crate) use files::{open_folder, reveal_in_explorer, serve_file_range};
pub use router::build_router;
pub use runtime::{apply_gpu_choice, augment_path_for_tools, ensure_library_path, init_proxy_route, set_ort_dylib_env};
pub(crate) use runtime::{models_root, point_ort, UI_LANG_FILE};
pub use state::AppState;

pub(crate) use downloads::Downloads;
pub use hub::flush_on_exit as flush_hub_on_exit;
pub(crate) use hub::{unit_done as hub_unit_done, UnitWork as HubUnitWork};

mod fail;
mod http;

pub(crate) use context::{carry, carry_job, output_folder};
#[cfg(test)]
pub(crate) use context::RequestContext;
pub(crate) use revisions::{last_author, revision, save_with_revision, seed as seed_revision, PROJECT_CHANGED};

pub(crate) fn check_project_revision(dir: &std::path::Path) -> Result<(), String> {
    if context::save_origin().expected.is_none() {
        return Ok(());
    }
    const CHECKED: &str = "revision check without a write";
    match save_with_revision(dir, |_, _| Err(CHECKED.into())) {
        Err(error) if error == CHECKED => Ok(()),
        Err(error) => Err(error),
        Ok(()) => unreachable!("the check never publishes a revision"),
    }
}

pub(crate) use events::publish;
#[cfg(test)]
pub(crate) use events::subscribe as subscribe_events;

pub(crate) use localize::Localize;

pub(crate) use timings::note as note_timing;

#[cfg(all(test, windows))]
pub(crate) use engine_setup::download_components;
#[cfg(test)]
pub(crate) use engine_setup::{remove_components, setup_status};

pub(crate) mod agent {
    pub(crate) use super::tools::{
        annotations, app_version, cut, guides, name_agent, resource, run_for_agent, seen, tools, Answer, LIMIT, SKILL, SKILL_URI,
        validate_mcp_scene, with_api, PoseValidation,
    };
}
