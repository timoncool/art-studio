use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The format of `project.json`; a file of another version is listed as broken, never read half.
pub(super) const VERSION: u32 = 1;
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
    #[serde(default)]
    pub(crate) revision: u64,
    /// Who saved last: `window:<tab>`, `agent` or `api`.
    #[serde(default)]
    pub(crate) author: String,
}

impl Project {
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
    #[serde(flatten)]
    pub(crate) project: Project,
}

impl Shown {
    pub(super) fn of(id: &str, project: Project) -> Self {
        Shown { id: id.to_string(), project }
    }
}
