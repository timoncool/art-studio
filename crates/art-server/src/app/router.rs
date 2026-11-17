use super::{files::*, jobs_api::*, setup_api::*, ui_api::*};
use crate::app::{assets_api, catalog_api, create_api, diagnostics, endpoints, guard, hub, journal, projects_api, queue_api, secrets_api, service, studio_settings, timings, tools};
use crate::{mcp, AppState};
use axum::routing::{get, post};
use axum::Router;

#[cfg(test)]
mod tests;

/// Every route of the service. A route the window calls is a tool an agent calls: the test of `tools` compares
/// this list with the tool catalogue in both directions.
pub fn build_router(state: AppState) -> Router {
    journal::open(&state.repo_root);
    let api = Router::new()
        .route("/health", get(service::health))
        .route("/app/paths", get(studio_settings::app_paths))
        .route("/settings/ui-lang", axum::routing::put(set_ui_lang))
        .route("/engine/settings", get(studio_settings::engine_settings))
        .route("/engine/select", post(endpoints::select_model))
        .route("/engine/presets", get(endpoints::presets_list))
        .route("/engine/preset", post(endpoints::preset_apply))
        .route(
            "/engine/openrouter/settings",
            get(secrets_api::openrouter_settings)
                .put(secrets_api::update_openrouter_settings)
                .delete(secrets_api::delete_openrouter_settings),
        )
        .route("/engine/openrouter/verify", post(endpoints::openrouter_verify))
        .route("/engine/proxy/settings", get(secrets_api::proxy_settings).put(secrets_api::update_proxy_settings))
        .route("/engine/proxy/test", post(endpoints::proxy_test))
        .route("/setup/status", get(setup_status))
        .route("/setup/download", post(setup_download))
        .route("/setup/cancel", post(setup_cancel))
        .route("/setup/remove", post(setup_remove))
        .route("/setup/open-models", post(setup_open_models))
        .route("/setup/browse", post(setup_browse))
        .route("/setup/import", post(setup_import))
        .route("/pick-folder", post(pick_folder))
        .route("/hw/snapshot", get(studio_settings::hw_snapshot))
        .route("/timings", get(timings::route))
        .route("/diagnostics", get(diagnostics::get))
        .route("/diagnostics/report", post(diagnostics::make_report))
        .route("/diagnostics/report/reveal", post(diagnostics::reveal_report))
        .route("/diagnostics/logs/reveal", post(diagnostics::reveal_logs))
        .route("/journal", get(journal::read).post(journal::write).delete(journal::clear))
        .route("/journal/{id}", axum::routing::delete(journal::remove))
        .route("/jobs", get(jobs_list))
        .route("/jobs/{job_id}", get(job_get))
        .route("/jobs/{job_id}/cancel", post(job_cancel))
        .route("/jobs/{job_id}/events", get(job_events))
        .route("/jobs/{job_id}/preview", get(create_api::job_preview))
        .route("/jobs/{job_id}/move", post(queue_api::job_move))
        .route("/jobs/{job_id}/remove", post(queue_api::job_remove))
        .route("/jobs/{job_id}/restore", post(queue_api::job_restore))
        .route("/jobs/clear", post(queue_api::history_clear))
        .route("/queue", get(queue_api::queue_get))
        .route("/queue/pause", post(queue_api::queue_pause))
        .route("/queue/resume", post(queue_api::queue_resume))
        .route("/queue/cancel", post(queue_api::queue_cancel))
        .route("/queue/save", post(queue_api::queue_save))
        .route("/queue/load", post(queue_api::queue_load))
        .route("/tasks/{id}", get(queue_api::task_get))
        .route("/tasks/{id}/stop", post(queue_api::task_stop))
        .route("/tasks/{id}/move", post(queue_api::task_move))
        .route("/tasks/{id}/remove", post(queue_api::task_remove))
        .route("/tasks/{id}/restore", post(queue_api::task_restore))
        .route("/tasks/{id}/repeat", post(queue_api::task_repeat))
        .route("/tasks/{id}/duplicate", post(queue_api::task_duplicate))
        .route("/tasks/{id}/retry", post(queue_api::task_retry))
        .route("/tasks/{id}/continue", post(queue_api::task_continue))
        .route("/tasks/{id}/discard", post(queue_api::task_discard))
        .route("/engines", get(create_api::engines_get))
        .route("/engines/unload", post(create_api::engines_unload))
        .route("/models", get(create_api::models_get))
        .route("/tasks", get(queue_api::tasks_list).post(create_api::task_create))
        .route("/tasks/plan", post(create_api::task_plan))
        .route("/inputs", post(create_api::input_add))
        .route("/inputs/{id}", get(create_api::input_file))
        .route("/projects", get(projects_api::list).post(projects_api::create))
        .route("/projects/{pid}", get(projects_api::get).put(projects_api::put).patch(projects_api::patch).delete(projects_api::delete))
        .route("/projects/{pid}/open", post(projects_api::open))
        .route("/projects/{pid}/restore", post(projects_api::restore))
        .route("/projects/{pid}/duplicate", post(projects_api::duplicate))
        .route("/projects/{pid}/export", post(projects_api::export))
        .route("/projects/import", post(projects_api::import))
        .route("/projects/{pid}/boards", post(projects_api::board_create))
        .route("/projects/{pid}/boards/{bid}", axum::routing::patch(projects_api::board_update).delete(projects_api::board_delete))
        .route("/prompts/history", get(projects_api::prompt_history))
        .route("/works", get(create_api::works_list))
        .route("/works/{id}", get(create_api::work_get).patch(create_api::work_mark).delete(create_api::work_delete))
        .route("/works/{id}/file", get(create_api::work_file))
        .route("/works/{id}/thumb", get(create_api::work_thumb))
        .route("/catalog/sources", get(catalog_api::sources))
        .route("/catalog/search", get(catalog_api::search))
        .route("/catalog/entry", get(catalog_api::entry))
        .route("/catalog/keys", get(catalog_api::keys))
        .route("/catalog/keys/{source}", axum::routing::put(catalog_api::key_set).delete(catalog_api::key_delete))
        .route("/catalog/install", post(assets_api::install))
        .route("/catalog/peek", get(assets_api::peek))
        .route("/assets", get(assets_api::list))
        .route("/assets/scan", post(assets_api::scan))
        .route("/assets/{id}", get(assets_api::get).delete(assets_api::delete))
        .route("/assets/{id}/cover", get(assets_api::cover))
        .route("/assets/{id}/examples/{n}", get(assets_api::example))
        .fallback(spa_fallback)
        .layer(axum::extract::DefaultBodyLimit::disable())
        .layer(axum::middleware::from_fn(tools::track))
        .merge(hub::router())
        .with_state(state);
    // counted before the MCP tools take the router, so an agent's calls count as the features they use
    let api = hub::track(api);
    tools::install(api.clone());
    api.route("/mcp", post(mcp::handle))
        .route("/mcp/status", get(tools::status))
        .route("/mcp/window", get(tools::window_events))
        .route(
            "/mcp/window/result",
            post(tools::window_result).layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/mcp/window/focus", post(tools::window_focus))
        .layer(guard::cors())
        .layer(axum::middleware::from_fn(guard::origin_guard))
}
