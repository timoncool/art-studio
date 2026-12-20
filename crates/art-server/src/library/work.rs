use art_engine_api::{Pixels, Timings};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A work as its sidecar keeps it: the source of truth the index is rebuilt from. It names no path of this
/// computer.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Work {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) metrics: Option<super::metrics::Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) detector: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) detectors: Option<Value>,
    pub(crate) id: String,
    /// Unix seconds.
    pub(crate) created_at: u64,
    /// The image file, relative to the works folder, with `/` between its parts.
    pub(crate) file: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    /// What was asked for, enough to repeat the work: the recipe as the subsystem that made it wrote it.
    pub(crate) recipe: Value,
    pub(crate) prompt: String,
    pub(crate) operation: String,
    pub(crate) origin: Origin,
    #[serde(default)]
    pub(crate) timings: Timings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) parent: Option<Parent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) task: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project: Option<String>,
    /// Why the program made the picture when the person did not ask for it (`style_preview`); such works stay out
    /// of the library's lists unless asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) purpose: Option<String>,
}

pub(super) fn valid_recipe_cfg(cfg: f64) -> bool {
    (0.0..=f64::from(f32::MAX)).contains(&cfg)
}

pub(super) fn valid_recipe_sampler(sampler: &str) -> bool {
    !sampler.trim().is_empty() && sampler.len() <= 128 && !sampler.contains('\0')
}

#[derive(Default)]
pub(super) struct RecipeSearchFields<'a> {
    pub(super) steps: Option<u32>,
    pub(super) sampler: Option<&'a str>,
    pub(super) cfg: Option<f64>,
}

impl Work {
    pub(super) fn recipe_search_fields(&self) -> RecipeSearchFields<'_> {
        RecipeSearchFields {
            steps: self.recipe.get("steps").and_then(Value::as_u64)
                .and_then(|steps| u32::try_from(steps).ok()).filter(|&steps| steps > 0),
            sampler: self.recipe.get("sampler").and_then(Value::as_str)
                .filter(|sampler| valid_recipe_sampler(sampler)),
            // Recipe.guidance is f32. Store that engine value losslessly in SQLite REAL.
            cfg: self.recipe.get("guidance").and_then(Value::as_f64)
                .filter(|&cfg| valid_recipe_cfg(cfg))
                .map(|cfg| f64::from(cfg as f32)),
        }
    }

    pub(super) fn negative_prompt(&self) -> Result<Option<&str>, LibraryError> {
        match self.recipe.get("negative") {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(prompt)) => Ok(Some(prompt)),
            Some(_) => Err(LibraryError::Index(format!("{}: recipe.negative is not text", self.id))),
        }
    }
}

/// Where and on what a work was computed.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Origin {
    pub(crate) engine: String,
    pub(crate) engine_version: String,
    pub(crate) model: String,
    pub(crate) family: String,
    /// `local` or `cloud`.
    pub(crate) place: String,
    pub(crate) seed: u64,
    /// The settings the engine really used, by its own keys.
    #[serde(default)]
    pub(crate) settings: Map<String, Value>,
}

/// The work this one was made from and how.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Parent {
    pub(crate) work: String,
    /// `refine`, `fill`, `edit`, `upscale`, `variation`.
    pub(crate) relation: String,
}

/// A finished picture on its way into the library.
pub(crate) struct NewWork {
    pub(crate) image: Pixels,
    /// The picture's settings in the layout other programs read (A1111's `parameters`), written into the file.
    pub(crate) shared_text: String,
    pub(crate) recipe: Value,
    pub(crate) prompt: String,
    pub(crate) operation: String,
    pub(crate) origin: Origin,
    pub(crate) timings: Timings,
    pub(crate) parent: Option<Parent>,
    pub(crate) task: Option<String>,
    pub(crate) project: Option<String>,
    pub(crate) purpose: Option<String>,
}

/// A work as a list shows it: the index row, with what the person marked.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Summary {
    /// Direct child of the works directory, never the file name or a host path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) score: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) visual_score: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) detector_level: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) detector_categories: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) quality_score: Option<u8>,
    pub(crate) n: i64,
    pub(crate) id: String,
    pub(crate) created_at: u64,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) prompt: String,
    pub(crate) operation: String,
    pub(crate) model: String,
    pub(crate) seed: u64,
    pub(crate) parent: Option<String>,
    pub(crate) task: Option<String>,
    pub(crate) project: Option<String>,
    pub(crate) purpose: Option<String>,
    pub(crate) favorite: bool,
    pub(crate) disliked: bool,
    pub(crate) kept: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LibraryError {
    NotFound(String),
    /// The index knows the work, its file is not on the disk.
    FileMissing(String),
    Io(String),
    Index(String),
    Image(String),
    /// What was handed over is not a PNG, JPEG or WebP picture.
    NotPicture(String),
}

impl LibraryError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            LibraryError::NotFound(_) => "work_not_found",
            LibraryError::FileMissing(_) => "work_file_missing",
            LibraryError::Io(_) => "library_io",
            LibraryError::Index(_) => "library_index",
            LibraryError::Image(_) => "library_image",
            LibraryError::NotPicture(_) => "not_a_picture",
        }
    }

    pub(crate) fn detail(&self) -> &str {
        match self {
            LibraryError::NotFound(detail)
            | LibraryError::FileMissing(detail)
            | LibraryError::Io(detail)
            | LibraryError::Index(detail)
            | LibraryError::Image(detail)
            | LibraryError::NotPicture(detail) => detail,
        }
    }
}

impl std::fmt::Display for LibraryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code(), self.detail())
    }
}
