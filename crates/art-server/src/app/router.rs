use super::{files::*, jobs_api::*, setup_api::*, ui_api::*};
use crate::app::{assets_api, catalog_api, create_api, diagnostics, endpoints, guard, hub, journal, prompts_api, secrets_api, service, studio_settings, timings, tools};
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
        .route("/engines", get(create_api::engines_get))
        .route("/engines/unload", post(create_api::engines_unload))
        .route("/models", get(create_api::models_get))
        .route("/tasks", post(create_api::task_create))
        .route("/tasks/plan", post(create_api::task_plan))
        .route("/inputs", post(create_api::input_add))
        .route("/inputs/{id}", get(create_api::input_file))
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
        .route("/prompts/wildcards", get(prompts_api::wildcards_list))
        .route("/prompts/wildcards/one", get(prompts_api::wildcard_get).put(prompts_api::wildcard_put))
        .route("/prompts/wildcards/delete", post(prompts_api::wildcards_delete))
        .route("/prompts/wildcards/import", post(prompts_api::wildcards_import))
        .route("/prompts/styles", get(prompts_api::styles_list).post(prompts_api::style_create))
        .route("/prompts/styles/import", post(prompts_api::styles_import))
        .route("/prompts/styles/export", get(prompts_api::styles_export))
        .route("/prompts/styles/{id}", get(prompts_api::style_get).patch(prompts_api::style_update).delete(prompts_api::style_delete))
        .route("/prompts/styles/{id}/cover", get(prompts_api::style_cover))
        .route("/prompts/styles/{id}/preview", post(prompts_api::style_preview))
        .route("/prompts/compose", post(prompts_api::prompt_compose))
        .route("/prompts/variants", post(prompts_api::prompt_variants))
        .route("/prompts/random", get(prompts_api::prompt_random))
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
