//! What is known about a model file beside it: our sidecar `<file name>.art.json`, written at install, and the
//! sidecars other managers leave (`.civitai.info`, `.metadata.json`, `.cm-info.json`), which are only ever read.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::catalog::{Kind, Licence};

const SUFFIX: &str = ".art.json";
const SCHEMA: u32 = 1;

/// Where a file came from: the site and the ids its page names it with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Origin {
    pub(crate) source: String,
    pub(crate) entry: String,
    pub(crate) version: String,
    /// The file's name on the site: what the page names a file with.
    pub(crate) file: String,
    /// The model's page.
    pub(crate) url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Sidecar {
    pub(crate) schema: u32,
    pub(crate) name: String,
    pub(crate) description: Option<String>,
    pub(crate) kind: Kind,
    /// The site's own word for the kind.
    pub(crate) sub_kind: Option<String>,
    /// The site's own word for the base model.
    pub(crate) base: Option<String>,
    /// The program's family of that base.
    pub(crate) family: Option<String>,
    pub(crate) sha256: String,
    pub(crate) bytes: u64,
    /// Whether the site stated the SHA-256 the download was checked against; false when it was computed after a
    /// download the person confirmed.
    pub(crate) verified: bool,
    pub(crate) origin: Option<Origin>,
    /// Trigger words as the site gave them.
    pub(crate) triggers: Vec<String>,
    /// The licence as the site stated it.
    pub(crate) licence: Option<Licence>,
    /// Unix seconds.
    pub(crate) installed_at: u64,
}

impl Sidecar {
    pub(crate) fn schema() -> u32 {
        SCHEMA
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

pub(crate) fn path_of(file: &Path) -> PathBuf {
    with_suffix(file, SUFFIX)
}

pub(crate) fn write(file: &Path, sidecar: &Sidecar) -> Result<(), String> {
    let body = serde_json::to_vec_pretty(sidecar).map_err(|error| error.to_string())?;
    crate::platform::fs::write_atomic(&path_of(file), &body)
}

/// Our sidecar of `file`; none when there is none. One that cannot be read is an error, not "none".
pub(crate) fn read(file: &Path) -> Result<Option<Sidecar>, String> {
    let path = path_of(file);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    serde_json::from_str(&text).map(Some).map_err(|error| format!("{}: {error}", path.display()))
}

/// What another manager's sidecar says about a file.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Foreign {
    /// `civitai.info`, `metadata.json` or `cm-info.json`.
    pub(crate) format: &'static str,
    pub(crate) name: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) sub_kind: Option<String>,
    pub(crate) base: Option<String>,
    pub(crate) triggers: Vec<String>,
    /// A model version may list several downloadable files.
    pub(crate) file_hashes: Vec<String>,
    pub(crate) origin: Option<Origin>,
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::trim).filter(|text| !text.is_empty()).map(str::to_string)
}

/// An id a manager wrote as a number or as text.
fn id(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) => Some(number.to_string()),
        other => text(other),
    }
}

fn words(value: &Value) -> Vec<String> {
    value.as_array().into_iter().flatten().filter_map(text).collect()
}

fn civitai_origin(model: Option<String>, version: Option<String>, file: &Path) -> Option<Origin> {
    let (entry, version) = (model?, version?);
    Some(Origin {
        source: "civitai".into(),
        url: format!("https://civitai.com/models/{entry}"),
        entry,
        version,
        file: file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default(),
    })
}

/// Civitai Helper: the site's answer for a model version, as it came.
fn civitai_info(body: &Value, file: &Path) -> Foreign {
    Foreign {
        format: "civitai.info",
        name: text(&body["model"]["name"]),
        description: text(&body["description"]),
        sub_kind: text(&body["model"]["type"]),
        base: text(&body["baseModel"]),
        triggers: words(&body["trainedWords"]),
        // A sibling's digest cannot rule out a file whose own digest is absent.
        file_hashes: body["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|one| text(&one["hashes"]["SHA256"]).map(|hash| hash.to_ascii_lowercase()))
            .collect::<Option<Vec<_>>>()
            .unwrap_or_default(),
        origin: civitai_origin(id(&body["modelId"]), id(&body["id"]), file),
    }
}

/// LoRA Manager: its own fields with the site's answer under `civitai`.
fn metadata_json(body: &Value, file: &Path) -> Foreign {
    let site = &body["civitai"];
    Foreign {
        format: "metadata.json",
        name: text(&body["model_name"]).or_else(|| text(&site["model"]["name"])),
        description: text(&body["modelDescription"]).or_else(|| text(&site["description"])),
        sub_kind: text(&site["model"]["type"]),
        base: text(&body["base_model"]).or_else(|| text(&site["baseModel"])),
        triggers: words(&site["trainedWords"]),
        file_hashes: text(&body["sha256"]).into_iter().map(|hash| hash.to_ascii_lowercase()).collect(),
        origin: civitai_origin(id(&site["modelId"]), id(&site["id"]), file),
    }
}

/// Stability Matrix: `ConnectedModelInfo`. Its ids are Civitai's unless `Source` names another site.
fn cm_info(body: &Value, file: &Path) -> Foreign {
    let from_civitai = text(&body["Source"]).is_none_or(|source| source.eq_ignore_ascii_case("civitai"));
    Foreign {
        format: "cm-info.json",
        name: text(&body["ModelName"]),
        description: text(&body["ModelDescription"]),
        sub_kind: text(&body["ModelType"]),
        base: text(&body["BaseModel"]),
        triggers: words(&body["TrainedWords"]),
        file_hashes: text(&body["Hashes"]["SHA256"]).into_iter().map(|hash| hash.to_ascii_lowercase()).collect(),
        origin: if from_civitai { civitai_origin(id(&body["ModelId"]), id(&body["VersionId"]), file) } else { None },
    }
}

type Reader = fn(&Value, &Path) -> Foreign;

/// The first foreign sidecar beside `file` (`<stem>.metadata.json`, `<stem>.cm-info.json`, `<stem>.civitai.info`).
/// An empty object is what a manager leaves for a file its site does not know: it says nothing.
pub(crate) fn foreign(file: &Path) -> Result<Option<Foreign>, String> {
    const FORMATS: [(&str, Reader); 3] = [(".metadata.json", metadata_json), (".cm-info.json", cm_info), (".civitai.info", civitai_info)];
    let stem = file.with_extension("");
    for (suffix, reader) in FORMATS {
        let path = with_suffix(&stem, suffix);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        let body: Value = serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
        match body.as_object() {
            Some(fields) if fields.is_empty() => continue,
            Some(_) => return Ok(Some(reader(&body, file))),
            None => return Err(format!("{}: not a JSON object", path.display())),
        }
    }
    Ok(None)
}
