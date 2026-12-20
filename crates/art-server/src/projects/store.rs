use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use serde_json::{Map, Value};

use super::bin::{Bin, SystemBin};
use super::error::ProjectError;
use super::history::{self, Global};
use super::listing::{arrange, Entry, ListQuery, ScannedProject};
use super::model::{Board, Broken, HistoryItem, Project, Shown, Summary, CANVAS_PROJECT_VERSION, NAME_MAX, VERSION};

/// The most the settings of one project may weigh once written.
pub(super) const SETTINGS_MAX_BYTES: usize = 1 << 20;

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Listing {
    pub(crate) projects: Vec<Summary>,
    /// How many projects matched the text, before the limit cut the list.
    pub(crate) total: usize,
    /// The project opened last that opens: where "continue where you stopped" goes.
    #[serde(rename = "continue")]
    pub(crate) resume: Option<String>,
}

/// What a request changes of a board; every part is optional. Works are added at the end, a work already on the
/// board is not added twice, a work not on the board is not removed twice, and an order names every work once.
#[derive(Clone, Debug, Default)]
pub(crate) struct BoardEdit {
    pub(crate) name: Option<String>,
    pub(crate) add: Vec<String>,
    pub(crate) remove: Vec<String>,
    pub(crate) order: Option<Vec<String>>,
}

/// The projects folder `<data>/projects/<pid>/project.json` and the global prompt history. One lock orders every
/// read-modify-write of those files.
pub(crate) struct Projects {
    pub(super) dir: PathBuf,
    history: PathBuf,
    pub(super) bin: Box<dyn Bin>,
    lock: Mutex<()>,
}

pub(super) fn now() -> u64 {
    crate::platform::time::unix_seconds()
}

fn read_project(dir: &Path) -> Result<Project, Broken> {
    let path = dir.join("project.json");
    let shown = path.display().to_string();
    let broken = |code: &'static str, error: String| Broken { code, path: shown.clone(), error };
    let text = std::fs::read_to_string(&path).map_err(|error| {
        let code = if error.kind() == std::io::ErrorKind::NotFound { "project_file_missing" } else { "project_unreadable" };
        broken(code, error.to_string())
    })?;
    let value: Value = serde_json::from_str(&text).map_err(|error| broken("project_bad_json", error.to_string()))?;
    match value.get("version").and_then(Value::as_u64) {
        Some(version) if version == u64::from(VERSION) || version == u64::from(CANVAS_PROJECT_VERSION) => {}
        _ => return Err(broken("project_unknown_version", value.get("version").map_or_else(|| "none".to_string(), Value::to_string))),
    }
    serde_json::from_value(value).map_err(|error| broken("project_bad_json", error.to_string()))
}

fn write_plain(dir: &Path, project: &mut Project) -> Result<(), String> {
    if !project.canvas.is_empty() {
        project.version = CANVAS_PROJECT_VERSION;
    }
    let bytes = serde_json::to_vec_pretty(project).map_err(|error| error.to_string())?;
    crate::platform::fs::write_atomic(&dir.join("project.json"), &bytes)
}

pub(super) fn clean_name(text: &str) -> Result<String, ProjectError> {
    let name = text.trim();
    if name.is_empty() {
        return Err(ProjectError::NameEmpty);
    }
    if name.chars().count() > NAME_MAX {
        return Err(ProjectError::NameLong);
    }
    Ok(name.to_string())
}

fn saved_over(pid: &str, error: String) -> ProjectError {
    if error.starts_with(crate::app::PROJECT_CHANGED) {
        ProjectError::Changed(crate::app::revision(pid))
    } else {
        ProjectError::Io(error)
    }
}

impl Projects {
    /// The projects of a data folder (`<root>/data`).
    pub(crate) fn new(data: &Path) -> Self {
        Projects { dir: data.join("projects"), history: data.join("prompt-history.json"), bin: Box::new(SystemBin), lock: Mutex::new(()) }
    }

    #[cfg(test)]
    pub(crate) fn with_bin(data: &Path, bin: Box<dyn Bin>) -> Self {
        Projects { bin, ..Projects::new(data) }
    }

    pub(super) fn guard(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn dir_of(&self, pid: &str) -> Result<PathBuf, ProjectError> {
        if !crate::platform::workspace::is_pid(pid) {
            return Err(ProjectError::NotFound(pid.to_string()));
        }
        Ok(self.dir.join(pid))
    }

    pub(super) fn load(&self, pid: &str) -> Result<Project, ProjectError> {
        let dir = self.dir_of(pid)?;
        if !dir.is_dir() {
            return Err(ProjectError::NotFound(pid.to_string()));
        }
        let project = read_project(&dir).map_err(|why| ProjectError::Broken { pid: pid.to_string(), why })?;
        crate::app::seed_revision(pid, project.revision, &project.author);
        Ok(project)
    }

    pub(super) fn scan(&self) -> Result<Vec<Entry>, ProjectError> {
        self.scan_with(std::convert::identity)
    }

    pub(super) fn scan_compact(&self) -> Result<Vec<Entry<ScannedProject>>, ProjectError> {
        self.scan_with(ScannedProject::from)
    }

    fn scan_with<P>(&self, project_fields: impl Fn(Project) -> P) -> Result<Vec<Entry<P>>, ProjectError> {
        let read = match std::fs::read_dir(&self.dir) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(ProjectError::Io(format!("{}: {error}", self.dir.display()))),
        };
        let mut entries = Vec::new();
        for entry in read {
            let path = entry.map_err(|error| ProjectError::Io(format!("{}: {error}", self.dir.display())))?.path();
            let Some(pid) = path.file_name().and_then(|name| name.to_str()).filter(|name| crate::platform::workspace::is_pid(name)) else {
                continue;
            };
            if !path.is_dir() {
                continue;
            }
            let pid = pid.to_string();
            entries.push(match read_project(&path) {
                Ok(project) => Entry::Open(pid, project_fields(project)),
                Err(why) => Entry::Broken(pid, why),
            });
        }
        Ok(entries)
    }

    /// Reads every project once at the start: the revision counter goes on from what is on disk and a project that
    /// does not open is reported. Answers how many do not open; none of them stops the service.
    pub(crate) fn open(&self) -> usize {
        let entries = match self.scan_compact() {
            Ok(entries) => entries,
            Err(error) => {
                tracing::error!("[ERROR] projects: {}: {error:?}", self.dir.display());
                return 0;
            }
        };
        let mut broken = 0;
        for entry in entries {
            match entry {
                Entry::Open(pid, project) => crate::app::seed_revision(&pid, project.revision, &project.author),
                Entry::Broken(pid, why) => {
                    broken += 1;
                    tracing::error!("[ERROR] project {pid} does not open: {} {}: {}", why.code, why.path, why.error);
                }
            }
        }
        broken
    }

    pub(crate) fn list(&self, query: &ListQuery, today_start: u64, running: &HashMap<String, u32>) -> Result<Listing, ProjectError> {
        let entries = {
            let _guard = self.guard();
            self.scan_compact()?
        };
        let resume = entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::Open(pid, project) if !project.is_canvas_storage => Some((project.opened_at, pid.clone())),
                _ => None,
            })
            .max()
            .map(|(_, pid)| pid);
        let (projects, total) = arrange(entries, query, today_start, running);
        Ok(Listing { projects, total, resume })
    }

    pub(crate) fn get(&self, pid: &str) -> Result<Shown, ProjectError> {
        let _guard = self.guard();
        self.load(pid).map(|project| Shown::of(pid, project))
    }

    /// Whether a project opens, for work that is about to name it.
    pub(crate) fn check(&self, pid: &str) -> Result<(), ProjectError> {
        self.get(pid).map(|_| ())
    }

    pub(super) fn check_write_revision(&self, pid: &str) -> Result<(), ProjectError> {
        crate::app::check_project_revision(&self.dir_of(pid)?).map_err(|error| saved_over(pid, error))
    }

    pub(super) fn write_revised(&self, pid: &str, project: &mut Project) -> Result<(), ProjectError> {
        self.write_revised_with_head(pid, project, None)
    }

    pub(super) fn write_revised_with_head(&self, pid: &str, project: &mut Project, document: Option<&str>) -> Result<(), ProjectError> {
        let dir = self.dir_of(pid)?;
        crate::app::save_with_revision(&dir, |revision, author| {
            project.revision = revision;
            project.author = author.to_string();
            if let Some(id) = document {
                project.canvas.get_mut(id).expect("the edited canvas is in its project").head_revision = revision;
            }
            write_plain(&dir, project)
        })
        .map_err(|error| saved_over(pid, error))
    }

    pub(super) fn default_name(&self) -> Result<String, ProjectError> {
        let taken: Vec<String> = self
            .scan_compact()?
            .into_iter()
            .filter_map(|entry| match entry {
                Entry::Open(_, project) => Some(project.name),
                Entry::Broken(..) => None,
            })
            .collect();
        let name = (1u32..).map(|n| t!("project-default-name", n = n.to_string())).find(|name| !taken.contains(name));
        Ok(name.expect("a number is free"))
    }

    pub(super) fn fresh_pid(&self) -> String {
        loop {
            let candidate = crate::platform::ids::new_id();
            if !self.dir.join(&candidate).exists() {
                return candidate;
            }
        }
    }

    /// A new project; an empty name takes the next numbered default name.
    pub(crate) fn create(&self, name: Option<&str>) -> Result<Shown, ProjectError> {
        let _guard = self.guard();
        self.create_locked(name, |_, _| Ok(())).map(|(shown, ())| shown)
    }

    pub(super) fn create_locked<T, E: From<ProjectError>>(
        &self,
        name: Option<&str>,
        stage: impl FnOnce(&Path, &mut Project) -> Result<T, E>,
    ) -> Result<(Shown, T), E> {
        let name = match name.map(str::trim).filter(|name| !name.is_empty()) {
            Some(name) => clean_name(name)?,
            None => self.default_name()?,
        };
        let pid = self.fresh_pid();
        let dir = self.dir.join(&pid);
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::create_dir(&dir))
            .map_err(|error| ProjectError::Io(format!("{}: {error}", dir.display())))?;
        let mut project = Project::fresh(name, now());
        let staged = stage(&dir, &mut project).and_then(|value| {
            self.write_revised(&pid, &mut project)?;
            Ok(value)
        });
        match staged {
            Ok(value) => Ok((Shown::of(&pid, project), value)),
            Err(error) => {
                if let Err(cleanup) = std::fs::remove_dir_all(&dir) {
                    tracing::error!("[ERROR] {}: {cleanup}", dir.display());
                }
                Err(error)
            }
        }
    }

    /// Stamps the time a project was opened. It is not an edit: the revision stays, so a window that has the project
    /// open does not find it changed.
    pub(crate) fn open_project(&self, pid: &str) -> Result<Shown, ProjectError> {
        let _guard = self.guard();
        let mut project = self.load(pid)?;
        project.opened_at = now();
        write_plain(&self.dir_of(pid)?, &mut project).map_err(ProjectError::Io)?;
        Ok(Shown::of(pid, project))
    }

    fn edit(&self, pid: &str, change: impl FnOnce(&mut Project) -> Result<(), ProjectError>) -> Result<Shown, ProjectError> {
        let _guard = self.guard();
        let mut project = self.load(pid)?;
        let old_name = project.name.clone();
        change(&mut project)?;
        if project.name != old_name || project.pinned || !project.settings.is_empty() || !project.boards.is_empty() {
            project.canvas_storage = Some(false);
        }
        project.changed_at = now();
        self.write_revised(pid, &mut project)?;
        Ok(Shown::of(pid, project))
    }

    /// The autosave of a window: the settings the project overrides, replaced as a whole, and the name.
    pub(crate) fn replace(&self, pid: &str, name: Option<&str>, settings: Option<Map<String, Value>>) -> Result<Shown, ProjectError> {
        let name = name.map(clean_name).transpose()?;
        if let Some(settings) = &settings {
            let weight = serde_json::to_vec(settings).map_err(|error| ProjectError::Io(error.to_string()))?.len();
            if weight > SETTINGS_MAX_BYTES {
                return Err(ProjectError::BadSettings);
            }
        }
        self.edit(pid, |project| {
            if let Some(name) = name {
                project.name = name;
            }
            if let Some(settings) = settings {
                project.settings = settings;
            }
            Ok(())
        })
    }

    pub(crate) fn patch(&self, pid: &str, name: Option<&str>, pinned: Option<bool>) -> Result<Shown, ProjectError> {
        let name = name.map(clean_name).transpose()?;
        self.edit(pid, |project| {
            if let Some(name) = name {
                project.name = name;
            }
            if let Some(pinned) = pinned {
                project.pinned = pinned;
            }
            Ok(())
        })
    }

    /// Moves a project's folder to the bin. `running` is how many of its pictures are queued or being made: such a
    /// project is not deleted. The pictures themselves stay in the library.
    pub(crate) fn delete(&self, pid: &str, running: u32) -> Result<(), ProjectError> {
        let _guard = self.guard();
        match self.load(pid) {
            Ok(project) if running > 0 => Err(ProjectError::Busy(project.name)),
            Ok(_) | Err(ProjectError::Broken { .. }) => self.bin.discard(&self.dir_of(pid)?),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn restore(&self, pid: &str) -> Result<Shown, ProjectError> {
        let _guard = self.guard();
        let dir = self.dir_of(pid)?;
        if dir.exists() {
            return Err(ProjectError::Exists);
        }
        self.bin.restore(&dir)?;
        self.load(pid).map(|project| Shown::of(pid, project))
    }

    pub(crate) fn board_create(&self, pid: &str, name: &str, works: Vec<String>) -> Result<(Shown, Board), ProjectError> {
        let name = clean_name(name)?;
        let mut made = None;
        let project = self.edit(pid, |project| {
            let mut board = Board { id: crate::platform::ids::new_id(), name, works: Vec::new() };
            for work in works {
                if !board.works.contains(&work) {
                    board.works.push(work);
                }
            }
            made = Some(board.clone());
            project.boards.push(board);
            Ok(())
        })?;
        Ok((project, made.expect("the closure ran")))
    }

    pub(crate) fn board_update(&self, pid: &str, board: &str, change: BoardEdit) -> Result<Shown, ProjectError> {
        let name = change.name.as_deref().map(clean_name).transpose()?;
        self.edit(pid, |project| {
            let found = project.boards.iter_mut().find(|candidate| candidate.id == board).ok_or_else(|| ProjectError::BoardNotFound(board.to_string()))?;
            if let Some(name) = name {
                found.name = name;
            }
            found.works.retain(|work| !change.remove.contains(work));
            for work in change.add {
                if !found.works.contains(&work) {
                    found.works.push(work);
                }
            }
            if let Some(order) = change.order {
                let mut sorted = order.clone();
                let mut present = found.works.clone();
                sorted.sort();
                present.sort();
                if sorted != present {
                    return Err(ProjectError::BoardOrder);
                }
                found.works = order;
            }
            Ok(())
        })
    }

    pub(crate) fn board_delete(&self, pid: &str, board: &str) -> Result<Shown, ProjectError> {
        self.edit(pid, |project| {
            let before = project.boards.len();
            project.boards.retain(|candidate| candidate.id != board);
            if project.boards.len() == before {
                return Err(ProjectError::BoardNotFound(board.to_string()));
            }
            Ok(())
        })
    }

    fn read_global(&self) -> Result<Global, ProjectError> {
        let shown = self.history.display().to_string();
        let broken = |error: String| ProjectError::History(Broken { code: "history_broken", path: shown.clone(), error });
        let text = match std::fs::read_to_string(&self.history) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Global::empty()),
            Err(error) => return Err(broken(error.to_string())),
        };
        let global: Global = serde_json::from_str(&text).map_err(|error| broken(error.to_string()))?;
        if global.version != VERSION {
            return Err(broken(format!("version {}", global.version)));
        }
        Ok(global)
    }

    fn record_global(&self, prompt: &str) -> Result<(), ProjectError> {
        let mut global = self.read_global()?;
        history::push(&mut global.items, prompt, now());
        let bytes = serde_json::to_vec_pretty(&global).map_err(|error| ProjectError::Io(error.to_string()))?;
        crate::platform::fs::write_atomic(&self.history, &bytes).map_err(ProjectError::Io)
    }

    fn record_in(&self, pid: &str, prompt: &str) -> Result<(), ProjectError> {
        let mut project = self.load(pid)?;
        history::push(&mut project.prompt_history, prompt, now());
        write_plain(&self.dir_of(pid)?, &mut project).map_err(ProjectError::Io)
    }

    /// Puts a prompt into the global history and into the project's. Neither is an edit: the project's revision
    /// stays. Both are tried; the first failure is answered.
    pub(crate) fn record_prompt(&self, project: Option<&str>, prompt: &str) -> Result<(), ProjectError> {
        if prompt.trim().is_empty() {
            return Ok(());
        }
        let _guard = self.guard();
        let global = self.record_global(prompt);
        let own = project.map_or(Ok(()), |pid| self.record_in(pid, prompt));
        global.and(own)
    }

    /// The prompts of a project, or of all work without one, that contain `query`, newest first.
    pub(crate) fn prompt_history(&self, project: Option<&str>, query: Option<&str>, limit: usize) -> Result<Vec<HistoryItem>, ProjectError> {
        let _guard = self.guard();
        let items = match project {
            Some(pid) => self.load(pid)?.prompt_history,
            None => self.read_global()?.items,
        };
        Ok(history::search(&items, query, limit))
    }
}
