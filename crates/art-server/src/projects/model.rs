use std::collections::BTreeMap;

use serde::{ser::SerializeMap, Deserialize, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::documents::CanvasHistory;

/// The format of `project.json`; a file of another version is listed as broken, never read half.
pub(super) const VERSION: u32 = 1;
pub(super) const CANVAS_PROJECT_VERSION: u32 = 2;
/// How many prompts a history keeps.
pub(crate) const HISTORY_KEPT: usize = 100;
pub(crate) const NAME_MAX: usize = 120;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct HistoryItem {
    pub(crate) prompt: String,
    /// Unix seconds.
    pub(crate) at: u64,
}

/// A named, ordered list of works.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Board {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) works: Vec<String>,
}

/// What `project.json` keeps. The times are Unix seconds. `revision` and `author` are the service's: a request
/// never sets them.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Project {
    pub(crate) version: u32,
    pub(crate) name: String,
    pub(crate) created_at: u64,
    pub(crate) opened_at: u64,
    pub(crate) changed_at: u64,
    #[serde(default)]
    pub(crate) pinned: bool,
    /// The form values this project overrides; every other value follows the person's defaults.
    #[serde(default)]
    pub(crate) settings: Map<String, Value>,
    /// Newest first.
    #[serde(default)]
    pub(crate) prompt_history: Vec<HistoryItem>,
    #[serde(default)]
    pub(crate) boards: Vec<Board>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) canvas: BTreeMap<String, CanvasHistory>,
    /// None predates the distinction between a project and loose-work storage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) canvas_storage: Option<bool>,
    #[serde(default)]
    pub(crate) revision: u64,
    /// Who saved last: `window:<tab>`, `agent` or `api`.
    #[serde(default)]
    pub(crate) author: String,
}

impl Project {
    pub(super) fn is_canvas_storage(&self) -> bool {
        if self.pinned || !self.settings.is_empty() || !self.prompt_history.is_empty() || !self.boards.is_empty()
            || self.canvas.is_empty() || self.canvas.values().any(|doc| doc.source_work.is_none())
        {
            return false;
        }
        if let Some(storage) = self.canvas_storage {
            return storage;
        }
        // A legacy loose open created one project and its first work document
        // in the same write. Never infer storage from a numbered name alone.
        let Some((prefix, number)) = self.name.rsplit_once(' ') else { return false };
        if !matches!(prefix, "Project" | "Проект" | "Proyecto" | "Projet" | "Projeto" | "项目")
            || !number.parse::<u32>().is_ok_and(|n| n > 0 && n.to_string() == number)
            || self.canvas.len() != 1 || self.opened_at != self.created_at
        {
            return false;
        }
        self.canvas.values().all(|doc| {
            let Some(first) = doc.steps.first() else { return false };
            first.info.at == self.created_at && first.info.parent.is_none()
                && doc.source_work.as_ref().is_some_and(|work| first.document.work_ids.contains(work))
                && ((self.revision == 1 && doc.head_revision == 0) || self.revision == doc.head_revision)
        })
    }

    pub(super) fn fresh(name: String, now: u64) -> Self {
        Project {
            version: VERSION,
            name,
            created_at: now,
            opened_at: now,
            changed_at: now,
            pinned: false,
            settings: Map::new(),
            prompt_history: Vec::new(),
            boards: Vec::new(),
            canvas: BTreeMap::new(),
            canvas_storage: Some(false),
            revision: 0,
            author: String::new(),
        }
    }
}

/// Why a project does not open.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Broken {
    pub(crate) code: &'static str,
    pub(crate) path: String,
    pub(crate) error: String,
}

/// The groups of a list, in the order they are shown.
pub(crate) const GROUPS: [&str; 4] = ["pinned", "today", "week", "earlier"];

/// A project as a list shows it.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Summary {
    pub(crate) id: String,
    /// The id for a project that does not open.
    pub(crate) name: String,
    pub(crate) created_at: u64,
    pub(crate) opened_at: u64,
    pub(crate) changed_at: u64,
    pub(crate) pinned: bool,
    pub(crate) revision: u64,
    pub(crate) boards: usize,
    pub(crate) is_canvas_storage: bool,
    pub(crate) group: &'static str,
    /// How many pictures of the project are queued or being made.
    pub(crate) running: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) broken: Option<BrokenShown>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct BrokenShown {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

/// A project with its id, which is the name of its folder and is not kept in the file.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Shown {
    pub(crate) id: String,
    #[serde(flatten, serialize_with = "show_project")]
    pub(crate) project: Project,
}

fn show_project<S: Serializer>(project: &Project, serializer: S) -> Result<S::Ok, S::Error> {
    let mut out = serializer.serialize_map(None)?;
    out.serialize_entry("version", &project.version)?;
    out.serialize_entry("name", &project.name)?;
    out.serialize_entry("created_at", &project.created_at)?;
    out.serialize_entry("opened_at", &project.opened_at)?;
    out.serialize_entry("changed_at", &project.changed_at)?;
    out.serialize_entry("pinned", &project.pinned)?;
    out.serialize_entry("settings", &project.settings)?;
    out.serialize_entry("prompt_history", &project.prompt_history)?;
    out.serialize_entry("boards", &project.boards)?;
    out.serialize_entry("revision", &project.revision)?;
    out.serialize_entry("author", &project.author)?;
    if !project.canvas.is_empty() {
        let heads: BTreeMap<_, _> = project.canvas.iter().map(|(id, canvas)| (id, &canvas.head)).collect();
        out.serialize_entry("canvas", &heads)?;
    }
    out.end()
}

impl Shown {
    pub(super) fn of(id: &str, project: Project) -> Self {
        Shown { id: id.to_string(), project }
    }
}
