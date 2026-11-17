use serde_json::{json, Value};

use crate::app::Localize;

/// A place in a text a person typed: characters, not bytes, counted from 0 for `offset` and from 1 for `line`
/// and `column`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Spot {
    pub(crate) offset: u32,
    pub(crate) line: u32,
    pub(crate) column: u32,
}

impl Spot {
    pub(crate) fn at(chars: &[char], offset: usize) -> Spot {
        let before = &chars[..offset.min(chars.len())];
        let line = before.iter().filter(|c| **c == '\n').count() as u32 + 1;
        let column = before.iter().rev().take_while(|c| **c != '\n').count() as u32 + 1;
        Spot { offset: offset as u32, line, column }
    }
}

/// What a bracket of the syntax was left open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Opened {
    Brace,
    Variable,
    Wildcard,
}

/// Why a file of an import could not be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum FileFault {
    Read(String),
    Encoding,
    /// A line of a YAML file outside the subset read: lists and maps of lists.
    Yaml { line: u32 },
    Json(String),
    /// A JSON or YAML file that is not a list or a map of lists of texts.
    Shape,
    Csv { line: u32 },
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum PromptError {
    Unclosed { what: Opened, at: Spot },
    Unmatched { at: Spot },
    BadWeight { text: String, at: Spot },
    BadPick { min: usize, max: usize, options: usize, at: Spot },
    BadVariable { at: Spot },
    UnknownVariable { name: String, at: Spot },
    UnknownWildcard { name: String, at: Spot },
    TooDeep { name: String },
    TooLong { max: usize },
    VariantsFewer { total: u64, asked: u32 },
    /// A fault inside the value on line `line` of a wildcard.
    InWildcard { name: String, line: u32, inner: Box<PromptError> },
    InStyle { name: String, inner: Box<PromptError> },
    WildcardBadName(String),
    WildcardNotFound(String),
    WildcardEmpty(String),
    /// A value that would be read back as a comment: it starts with `#`.
    WildcardValue { name: String, line: u32 },
    ImportNotFound(String),
    ImportNothing(String),
    ImportFile { file: String, fault: FileFault },
    StyleNotFound(String),
    /// A field of a style that cannot be kept as it is.
    StyleBad { field: &'static str },
    StyleNameTaken(String),
    StyleBuiltin(String),
    StyleLoras,
    StyleParam(String),
    /// The preview picture of a style was cancelled before it was made.
    PreviewCancelled,
    /// The queue no longer knows the preview picture's job.
    PreviewLost,
    Io(String),
}

impl PromptError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            PromptError::Unclosed { .. } => "prompt_unclosed",
            PromptError::Unmatched { .. } => "prompt_unmatched_brace",
            PromptError::BadWeight { .. } => "prompt_bad_weight",
            PromptError::BadPick { .. } => "prompt_bad_pick",
            PromptError::BadVariable { .. } => "prompt_bad_variable",
            PromptError::UnknownVariable { .. } => "variable_unknown",
            PromptError::UnknownWildcard { .. } => "wildcard_unknown",
            PromptError::TooDeep { .. } => "prompt_too_deep",
            PromptError::TooLong { .. } => "prompt_too_long",
            PromptError::VariantsFewer { .. } => "variants_fewer",
            PromptError::InWildcard { .. } => "wildcard_syntax",
            PromptError::InStyle { .. } => "style_syntax",
            PromptError::WildcardBadName(_) => "wildcard_bad_name",
            PromptError::WildcardNotFound(_) => "wildcard_not_found",
            PromptError::WildcardEmpty(_) => "wildcard_empty",
            PromptError::WildcardValue { .. } => "wildcard_bad_value",
            PromptError::ImportNotFound(_) => "import_not_found",
            PromptError::ImportNothing(_) => "import_nothing",
            PromptError::ImportFile { .. } => "import_bad_file",
            PromptError::StyleNotFound(_) => "style_not_found",
            PromptError::StyleBad { .. } => "style_bad",
            PromptError::StyleNameTaken(_) => "style_name_taken",
            PromptError::StyleBuiltin(_) => "style_builtin",
            PromptError::StyleLoras => "style_loras_unsupported",
            PromptError::StyleParam(_) => "style_bad_param",
            PromptError::PreviewCancelled => "style_preview_cancelled",
            PromptError::PreviewLost => "style_preview_lost",
            PromptError::Io(_) => "prompts_failed",
        }
    }

    /// The request is wrong, as against the program failing to do it.
    pub(crate) fn is_refusal(&self) -> bool {
        !matches!(self, PromptError::Io(_))
    }

    pub(crate) fn is_missing(&self) -> bool {
        matches!(
            self,
            PromptError::WildcardNotFound(_) | PromptError::ImportNotFound(_) | PromptError::StyleNotFound(_)
        )
    }

    pub(crate) fn is_conflict(&self) -> bool {
        matches!(self, PromptError::StyleNameTaken(_) | PromptError::StyleBuiltin(_))
    }

    fn spot(&self) -> Option<Spot> {
        match self {
            PromptError::Unclosed { at, .. }
            | PromptError::Unmatched { at }
            | PromptError::BadWeight { at, .. }
            | PromptError::BadPick { at, .. }
            | PromptError::BadVariable { at }
            | PromptError::UnknownVariable { at, .. }
            | PromptError::UnknownWildcard { at, .. } => Some(*at),
            _ => None,
        }
    }

    /// The code and what the window needs to show where it went wrong.
    pub(crate) fn details(&self) -> Value {
        let mut details = json!({ "code": self.code() });
        if let Some(at) = self.spot() {
            details["position"] = json!(at.offset);
            details["line"] = json!(at.line);
            details["column"] = json!(at.column);
        }
        match self {
            PromptError::UnknownVariable { name, .. } | PromptError::UnknownWildcard { name, .. } | PromptError::TooDeep { name } => details["name"] = json!(name),
            PromptError::WildcardBadName(name) | PromptError::WildcardNotFound(name) | PromptError::WildcardEmpty(name) | PromptError::StyleNameTaken(name) | PromptError::StyleBuiltin(name) => {
                details["name"] = json!(name)
            }
            PromptError::VariantsFewer { total, asked } => {
                details["total"] = json!(total);
                details["asked"] = json!(asked);
            }
            PromptError::WildcardValue { name, line } => {
                details["name"] = json!(name);
                details["value_line"] = json!(line);
            }
            PromptError::InWildcard { name, line, inner } => {
                details["name"] = json!(name);
                details["value_line"] = json!(line);
                details["inner"] = inner.details();
            }
            PromptError::InStyle { name, inner } => {
                details["name"] = json!(name);
                details["inner"] = inner.details();
            }
            PromptError::StyleNotFound(id) => details["id"] = json!(id),
            PromptError::StyleBad { field } => details["field"] = json!(field),
            PromptError::StyleParam(key) => details["key"] = json!(key),
            PromptError::ImportFile { file, fault } => {
                details["file"] = json!(file);
                match fault {
                    FileFault::Yaml { line } | FileFault::Csv { line } => details["line"] = json!(line),
                    _ => {}
                }
            }
            PromptError::ImportNotFound(path) | PromptError::ImportNothing(path) => details["path"] = json!(path),
            _ => {}
        }
        details
    }
}

impl Localize for PromptError {
    fn localize(&self) -> String {
        match self {
            PromptError::Unclosed { what: Opened::Brace, at } => t!("prompt-unclosed-brace", line = at.line, column = at.column),
            PromptError::Unclosed { what: Opened::Variable, at } => t!("prompt-unclosed-variable", line = at.line, column = at.column),
            PromptError::Unclosed { what: Opened::Wildcard, at } => t!("prompt-unclosed-wildcard", line = at.line, column = at.column),
            PromptError::Unmatched { at } => t!("prompt-unmatched-brace", line = at.line, column = at.column),
            PromptError::BadWeight { text, at } => t!("prompt-bad-weight", text = text.clone(), line = at.line, column = at.column),
            PromptError::BadPick { min, max, options, at } => {
                if min > max || *max == 0 {
                    t!("prompt-bad-pick-range", min = *min as u64, max = *max as u64, line = at.line, column = at.column)
                } else {
                    t!("prompt-bad-pick-count", max = *max as u64, options = *options as u64, line = at.line, column = at.column)
                }
            }
            PromptError::BadVariable { at } => t!("prompt-bad-variable", line = at.line, column = at.column),
            PromptError::UnknownVariable { name, at } => t!("prompt-unknown-variable", name = name.clone(), line = at.line, column = at.column),
            PromptError::UnknownWildcard { name, at } => t!("prompt-unknown-wildcard", name = name.clone(), line = at.line, column = at.column),
            PromptError::TooDeep { name } => t!("prompt-too-deep", name = name.clone()),
            PromptError::TooLong { max } => t!("prompt-too-long", max = *max as u64),
            PromptError::VariantsFewer { total, asked } => t!("prompts-variants-fewer", total = *total, asked = *asked as u64),
            PromptError::InWildcard { name, line, inner } => t!("prompts-in-wildcard", name = name.clone(), line = *line as u64, detail = inner.localize()),
            PromptError::InStyle { name, inner } => t!("prompts-in-style", name = name.clone(), detail = inner.localize()),
            PromptError::WildcardBadName(name) => t!("wildcard-bad-name", name = name.clone()),
            PromptError::WildcardNotFound(name) => t!("wildcard-not-found", name = name.clone()),
            PromptError::WildcardEmpty(name) => t!("wildcard-empty", name = name.clone()),
            PromptError::WildcardValue { name, line } => t!("wildcard-bad-value", name = name.clone(), line = *line as u64),
            PromptError::ImportNotFound(path) => t!("import-not-found", path = path.clone()),
            PromptError::ImportNothing(path) => t!("import-nothing", path = path.clone()),
            PromptError::ImportFile { file, fault } => match fault {
                FileFault::Read(error) => t!("import-read", file = file.clone(), error = error.clone()),
                FileFault::Encoding => t!("import-encoding", file = file.clone()),
                FileFault::Yaml { line } => t!("import-bad-yaml", file = file.clone(), line = *line as u64),
                FileFault::Json(error) => t!("import-bad-json", file = file.clone(), error = error.clone()),
                FileFault::Shape => t!("import-bad-shape", file = file.clone()),
                FileFault::Csv { line } => t!("import-bad-csv", file = file.clone(), line = *line as u64),
            },
            PromptError::StyleNotFound(id) => t!("style-not-found", id = id.clone()),
            PromptError::StyleBad { field } => t!("style-bad", field = *field),
            PromptError::StyleNameTaken(name) => t!("style-name-taken", name = name.clone()),
            PromptError::StyleBuiltin(name) => t!("style-builtin", name = name.clone()),
            PromptError::StyleLoras => t!("style-loras-unsupported"),
            PromptError::StyleParam(key) => t!("style-bad-param", key = key.clone()),
            PromptError::PreviewCancelled => t!("style-preview-cancelled"),
            PromptError::PreviewLost => t!("style-preview-lost"),
            PromptError::Io(detail) => t!("prompts-failed", detail = detail.clone()),
        }
    }
}
