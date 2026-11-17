use super::{models_root, runtime::UI_LANG_FILE};
use crate::app::{hub, spa, Downloads};
use crate::jobs::store as job_store;
use crate::{i18n, setup, JobQueue};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use std::path::Path;
use std::path::PathBuf;

#[derive(Clone)]
pub struct AppState {
    /// The program's data folder: `ART_STUDIO_ROOT`, else the working directory.
    pub repo_root: PathBuf,
    /// The projects: `<root>/data/projects/<pid>/project.json`.
    pub workspace: PathBuf,
    pub web_root: Option<PathBuf>,
    pub jobs: JobQueue,
    /// `ART_STUDIO_MODELS_ROOT`, else `<root>/models`.
    pub models_root: PathBuf,
    /// Component downloads, outside the job queue; their state is in /setup/status.
    pub downloads: Downloads,
    /// The image engines of this build and the owner of the loaded model.
    pub(crate) engines: std::sync::Arc<crate::engines::Engines>,
    /// The works: `<root>/data/works`, their index and thumbnails.
    pub(crate) library: std::sync::Arc<crate::library::Library>,
    /// The latest preview frame of every unit that runs.
    pub(crate) previews: crate::create::Previews,
    /// The tasks of the queue and what became of their pictures: `<root>/data/tasks`.
    pub(crate) tasks: crate::create::Tasks,
    /// The model sites: one client, its politeness per host, and the sites' keys.
    pub(crate) catalog: std::sync::Arc<crate::catalog::Catalog>,
    /// The model files a person added: LoRAs and the other kinds under `<root>/models/<kind>`.
    pub(crate) assets: std::sync::Arc<crate::assets::Assets>,
    /// The projects and the history of prompts.
    pub(crate) projects: std::sync::Arc<crate::projects::Projects>,
    /// The wildcards and the styles: `<root>/data/prompts`.
    pub(crate) prompts: std::sync::Arc<crate::prompts::Prompts>,
}

/// Ties the engines and the downloads: a picture is refused while a build of its engine downloads, and a download
/// of a build starts only when no run goes and the engine's library is not mapped (the start is made under the
/// engines' run lock, so no picture loads the library in between).
fn wire_engines(engines: &std::sync::Arc<crate::engines::Engines>, downloads: &Downloads) {
    let fetching = downloads.clone();
    engines.watch_updates(move |engine| {
        let components: Vec<&str> = crate::engines::builds::BUILDS.iter().filter(|build| build.engine == engine).map(|build| build.component).collect();
        fetching.unfinished_among(&components)
    });
    let weak = std::sync::Arc::downgrade(engines);
    downloads.set_gate(std::sync::Arc::new(move |ids, start| {
        let engine = crate::engines::builds::BUILDS.iter().find(|build| ids.iter().any(|id| id == build.component)).map(|build| build.engine);
        let (Some(engine), Some(engines)) = (engine, weak.upgrade()) else { return start() };
        engines.while_library_free(engine, start).unwrap_or_else(|held| match held {
            crate::engines::LibraryHeld::RunGoing => Err(setup::DlError::new("engine_busy", t!("engines-update-busy"))),
            crate::engines::LibraryHeld::Mapped => Err(setup::DlError::new("engine_in_use", t!("engines-in-use"))),
        })
    }));
}

impl AppState {
    pub fn new(repo_root: impl AsRef<Path>) -> Self {
        let repo_root = repo_root.as_ref().to_path_buf();
        let workspace = repo_root.join("data").join("projects");
        if let Err(e) = std::fs::create_dir_all(&workspace) {
            tracing::error!("[ERROR] {}: {e}", workspace.display());
        }
        // the language the window last showed, so what the studio says before a window opens is in it too
        match std::fs::read_to_string(repo_root.join(UI_LANG_FILE)) {
            Ok(code) => {
                if let Err(e) = i18n::set_language(code.trim()) {
                    tracing::error!("[ERROR] {UI_LANG_FILE}: {e}");
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::error!("[ERROR] {UI_LANG_FILE}: {e}"),
        }
        let interrupted = job_store::recover(&workspace);
        if interrupted > 0 {
            tracing::info!("[jobs] interrupted project jobs: {interrupted} (they can be resumed)");
        }
        let web_root = spa::find_web_root(&repo_root);
        let mroot = models_root(&repo_root);
        crate::families::open(&repo_root);
        setup::remove_retired(&repo_root, &mroot);
        let downloads = Downloads::open(&repo_root);
        let catalog = std::sync::Arc::new(crate::catalog::Catalog::new(crate::platform::credentials::secrets_dir()));
        let assets = std::sync::Arc::new(crate::assets::Assets::new(&repo_root));
        downloads.set_file_hooks(super::assets_api::installer(&catalog, &assets));
        let projects = std::sync::Arc::new(crate::projects::Projects::new(&repo_root.join("data")));
        let broken = projects.open();
        if broken > 0 {
            tracing::error!("[ERROR] projects that do not open: {broken}; the list shows why");
        }
        let library = std::sync::Arc::new(crate::library::Library::new(repo_root.join("data")));
        let (tasks, unfinished) = crate::create::Tasks::open(&repo_root.join("data"), &library);
        if unfinished > 0 {
            tracing::info!("[jobs] interrupted pictures of tasks: {unfinished} (they can be continued)");
        }
        let jobs = JobQueue::with_completion_observer(hub::job_ended);
        tasks.attach(&jobs);
        let stall_root = mroot.clone();
        jobs.set_stall(move || crate::engines::selection::stall_limit(&stall_root));
        let engines = std::sync::Arc::new(crate::engines::Engines::new(&repo_root));
        wire_engines(&engines, &downloads);
        AppState {
            projects,
            engines,
            library,
            previews: crate::create::Previews::default(),
            tasks,
            catalog,
            assets,
            prompts: std::sync::Arc::new(crate::prompts::Prompts::new(repo_root.join("data"))),
            repo_root,
            workspace,
            web_root,
            jobs,
            models_root: mroot,
            downloads,
        }
    }

    /// Other engines (a test's) for the routes, tied to the downloads as the real ones are.
    #[cfg(test)]
    pub(crate) fn set_engines(&mut self, engines: std::sync::Arc<crate::engines::Engines>) {
        wire_engines(&engines, &self.downloads);
        self.engines = engines;
    }

    /// Another catalogue (a test's, with saved answers) for the routes and for what finishes an install.
    #[cfg(test)]
    pub(crate) fn set_catalog(&mut self, catalog: crate::catalog::Catalog) {
        self.catalog = std::sync::Arc::new(catalog);
        self.downloads.set_file_hooks(super::assets_api::installer(&self.catalog, &self.assets));
    }

    /// Other projects (a test's, with a bin of its own) for the routes.
    #[cfg(test)]
    pub(crate) fn set_projects(&mut self, projects: crate::projects::Projects) {
        self.projects = std::sync::Arc::new(projects);
    }

    /// Other assets (a test's, with a bin of its own) for the routes and for what finishes an install.
    #[cfg(test)]
    pub(crate) fn set_assets(&mut self, assets: crate::assets::Assets) {
        self.assets = std::sync::Arc::new(assets);
        self.downloads.set_file_hooks(super::assets_api::installer(&self.catalog, &self.assets));
    }

    pub(super) fn proj_dir(&self, pid: &str) -> Result<PathBuf, super::fail::Fail> {
        // the id is checked before it touches the file system: no separators, no `..`
        if !crate::platform::workspace::is_pid(pid) {
            return Err(super::fail::Fail::of((StatusCode::NOT_FOUND, "project not found").into_response()));
        }
        let d = self.workspace.join(pid);
        if !d.exists() {
            return Err(super::fail::Fail::of((StatusCode::NOT_FOUND, "project not found").into_response()));
        }
        Ok(d)
    }
}
