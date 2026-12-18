use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::error::{FileFault, PromptError};
use super::expand::{check, Env};
use super::syntax::{parse, Template};
use crate::app::Localize;
use crate::assets::{Bin, SystemBin};

const COVER_EXTENSIONS: &[&str] = &["png", "webp", "jpg", "jpeg"];

/// A LoRA a style asks for. Styles keep the list so that a style with LoRAs can be added later; today a style
/// with a LoRA is refused.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct StyleLora {
    pub(crate) asset: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) weight: Option<f32>,
}

/// A style: text that wraps a prompt. `{prompt}` is where the prompt goes; a style without it follows the
/// prompt after a comma. The negative part works the same way for the negative prompt.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Style {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) negative: Option<String>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub(crate) params: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) loras: Vec<StyleLora>,
}

/// A style as a window shows it.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Shown {
    #[serde(flatten)]
    pub(crate) style: Style,
    /// Shipped with the program: it can be liked and previewed, not changed or deleted.
    pub(crate) builtin: bool,
    pub(crate) favorite: bool,
    pub(crate) has_cover: bool,
    /// What the cover was rendered with, so a window can tell a cover of another model from the current one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cover: Option<CoverNote>,
    /// The picture that is being made for its cover.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) preview_job: Option<String>,
    /// How the last preview picture ended when it did not become the cover; kept until the next preview starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) preview_error: Option<PreviewFailure>,
}

/// A preview picture that did not become a cover: its job, a stable code and what to tell the person.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct PreviewFailure {
    pub(crate) job: String,
    pub(crate) code: String,
    pub(crate) detail: String,
}

/// The model and the subject a cover was rendered with.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct CoverNote {
    pub(crate) model: String,
    pub(crate) subject: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewStyle {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) prompt: String,
    #[serde(default)]
    pub(crate) negative: Option<String>,
    #[serde(default)]
    pub(crate) params: Map<String, Value>,
    #[serde(default)]
    pub(crate) loras: Vec<StyleLora>,
}

fn nullable<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Fields to change; what is absent stays, a `negative` of null is taken away.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StylePatch {
    pub(crate) name: Option<String>,
    pub(crate) prompt: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub(crate) negative: Option<Option<String>>,
    pub(crate) params: Option<Map<String, Value>>,
    pub(crate) loras: Option<Vec<StyleLora>>,
    pub(crate) favorite: Option<bool>,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    styles: Vec<Style>,
    #[serde(default)]
    favorites: Vec<String>,
}

#[derive(Deserialize)]
struct Builtin {
    id: String,
    names: HashMap<String, String>,
    prompt: String,
    negative: Option<String>,
}

fn builtin_all() -> &'static [Builtin] {
    static ALL: OnceLock<Vec<Builtin>> = OnceLock::new();
    ALL.get_or_init(|| serde_json::from_str(include_str!("builtin-styles.json")).expect("builtin-styles.json is a list of styles"))
}

fn builtin_style(builtin: &Builtin) -> Style {
    let language = crate::i18n::language().language.as_str().to_string();
    let name = builtin.names.get(&language).or_else(|| builtin.names.get("en")).expect("every builtin style is named in English").clone();
    Style { id: builtin.id.clone(), name, prompt: builtin.prompt.clone(), negative: builtin.negative.clone(), params: Map::new(), loras: Vec::new() }
}

/// What an import of styles did.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct Imported {
    pub(crate) created: Vec<String>,
    /// Names that are taken: kept as they were.
    pub(crate) skipped: Vec<String>,
    pub(crate) failed: Vec<Failed>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Failed {
    pub(crate) name: String,
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

/// The styles of a person (`<dir>/styles.json`), the covers of every style (`<dir>/covers/<id>.<ext>`) and the
/// styles shipped with the program.
pub(crate) struct Styles {
    file: PathBuf,
    covers: PathBuf,
    bin: Arc<dyn Bin>,
    write: Mutex<()>,
    previewing: Mutex<HashMap<String, String>>,
    failed: Mutex<HashMap<String, PreviewFailure>>,
}

fn io(path: &Path, error: impl std::fmt::Display) -> PromptError {
    PromptError::Io(format!("{}: {error}", path.display()))
}

impl Styles {
    pub(crate) fn new(dir: PathBuf) -> Self {
        Styles::with_bin(dir, Arc::new(SystemBin))
    }

    pub(crate) fn with_bin(dir: PathBuf, bin: Arc<dyn Bin>) -> Self {
        Styles { file: dir.join("styles.json"), covers: dir.join("covers"), bin, write: Mutex::new(()), previewing: Mutex::new(HashMap::new()), failed: Mutex::new(HashMap::new()) }
    }

    fn locked(&self) -> MutexGuard<'_, ()> {
        self.write.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn load(&self) -> Result<Stored, PromptError> {
        match std::fs::read_to_string(&self.file) {
            Ok(text) => serde_json::from_str(&text).map_err(|error| io(&self.file, error)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Stored::default()),
            Err(error) => Err(io(&self.file, error)),
        }
    }

    fn save(&self, stored: &Stored) -> Result<(), PromptError> {
        if let Some(parent) = self.file.parent() {
            std::fs::create_dir_all(parent).map_err(|error| io(parent, error))?;
        }
        let text = serde_json::to_string_pretty(stored).map_err(|error| io(&self.file, error))?;
        crate::platform::fs::write_atomic(&self.file, text.as_bytes()).map_err(PromptError::Io)
    }

    fn all(&self, stored: &Stored) -> Vec<Style> {
        builtin_all().iter().map(builtin_style).chain(stored.styles.iter().cloned()).collect()
    }

    pub(crate) fn cover_path(&self, id: &str) -> Option<PathBuf> {
        COVER_EXTENSIONS.iter().map(|ext| self.covers.join(format!("{id}.{ext}"))).find(|path| path.is_file())
    }

    fn shown(&self, style: Style, stored: &Stored) -> Result<Shown, PromptError> {
        let previews = self.previewing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let preview_job = previews.get(&style.id).cloned();
        let preview_error = self.failed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(&style.id).cloned();
        let has_cover = self.cover_path(&style.id).is_some();
        drop(previews);
        let cover = if has_cover { self.read_note(&style.id)? } else { None };
        Ok(Shown { builtin: style.id.starts_with("builtin-"), favorite: stored.favorites.contains(&style.id), has_cover, cover, preview_job, preview_error, style })
    }

    fn read_note(&self, id: &str) -> Result<Option<CoverNote>, PromptError> {
        let path = self.note_path(id);
        match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).map(Some).map_err(|error| io(&path, error)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io(&path, error)),
        }
    }

    fn note_path(&self, id: &str) -> PathBuf {
        self.covers.join(format!("{id}.json"))
    }

    pub(crate) fn list(&self, text: Option<&str>, favorites_only: bool) -> Result<Vec<Shown>, PromptError> {
        let stored = self.load()?;
        let wanted = text.map(|text| text.trim().to_lowercase()).filter(|text| !text.is_empty());
        self.all(&stored)
            .into_iter()
            .filter(|style| wanted.as_ref().is_none_or(|wanted| style.name.to_lowercase().contains(wanted.as_str()) || style.prompt.to_lowercase().contains(wanted.as_str())))
            .filter(|style| !favorites_only || stored.favorites.contains(&style.id))
            .map(|style| self.shown(style, &stored))
            .collect()
    }

    pub(crate) fn get(&self, id: &str) -> Result<Shown, PromptError> {
        let stored = self.load()?;
        let style = self.all(&stored).into_iter().find(|style| style.id == id).ok_or_else(|| PromptError::StyleNotFound(id.to_string()))?;
        self.shown(style, &stored)
    }

    /// The styles of these ids in this order.
    pub(crate) fn resolve(&self, ids: &[String]) -> Result<Vec<Style>, PromptError> {
        let stored = self.load()?;
        let all = self.all(&stored);
        ids.iter().map(|id| all.iter().find(|style| style.id == *id).cloned().ok_or_else(|| PromptError::StyleNotFound(id.clone()))).collect()
    }

    /// The settings of the styles, a later style over an earlier one.
    pub(crate) fn params_of(&self, ids: &[String]) -> Result<Map<String, Value>, PromptError> {
        let mut merged = Map::new();
        for style in self.resolve(ids)? {
            merged.extend(style.params);
        }
        Ok(merged)
    }

    fn checked(stored: &Stored, id: Option<&str>, style: &Style) -> Result<(), PromptError> {
        let name = style.name.trim();
        if name.is_empty() || name.chars().count() > 120 {
            return Err(PromptError::StyleBad { field: "name" });
        }
        let taken = builtin_all().iter().map(builtin_style).chain(stored.styles.iter().cloned()).any(|other| Some(other.id.as_str()) != id && other.name.trim().to_lowercase() == name.to_lowercase());
        if taken {
            return Err(PromptError::StyleNameTaken(name.to_string()));
        }
        if style.prompt.trim().is_empty() && style.negative.as_deref().is_none_or(|negative| negative.trim().is_empty()) {
            return Err(PromptError::StyleBad { field: "prompt" });
        }
        for text in [Some(style.prompt.as_str()), style.negative.as_deref()].into_iter().flatten() {
            parse(text, true).map_err(|inner| PromptError::InStyle { name: name.to_string(), inner: Box::new(inner) })?;
        }
        if !style.loras.is_empty() {
            return Err(PromptError::StyleLoras);
        }
        for (key, value) in &style.params {
            let fits = match key.as_str() {
                "width" | "height" | "steps" => value.as_u64().is_some_and(|number| number > 0),
                "guidance" => value.as_f64().is_some_and(|number| number >= 0.0),
                "sampler" | "scheduler" => value.as_str().is_some_and(|text| !text.trim().is_empty()),
                _ => false,
            };
            if !fits {
                return Err(PromptError::StyleParam(key.clone()));
            }
        }
        Ok(())
    }

    pub(crate) fn create(&self, new: NewStyle) -> Result<Shown, PromptError> {
        let _write = self.locked();
        let mut stored = self.load()?;
        let style = Style {
            id: crate::platform::ids::new_id(),
            name: new.name.trim().to_string(),
            prompt: new.prompt.trim().to_string(),
            negative: new.negative.map(|negative| negative.trim().to_string()).filter(|negative| !negative.is_empty()),
            params: new.params,
            loras: new.loras,
        };
        Self::checked(&stored, None, &style)?;
        stored.styles.push(style.clone());
        self.save(&stored)?;
        self.shown(style, &stored)
    }

    pub(crate) fn update(&self, id: &str, patch: StylePatch) -> Result<(Shown, bool), PromptError> {
        let _write = self.locked();
        let mut stored = self.load()?;
        let builtin = builtin_all().iter().any(|builtin| builtin.id == id);
        if builtin && (patch.name.is_some() || patch.prompt.is_some() || patch.negative.is_some() || patch.params.is_some() || patch.loras.is_some()) {
            return Err(PromptError::StyleBuiltin(id.to_string()));
        }
        let mut composition = false;
        if !builtin {
            let at = stored.styles.iter().position(|style| style.id == id).ok_or_else(|| PromptError::StyleNotFound(id.to_string()))?;
            let before = &stored.styles[at];
            let mut style = before.clone();
            if let Some(name) = patch.name {
                style.name = name.trim().to_string();
            }
            if let Some(prompt) = patch.prompt {
                style.prompt = prompt.trim().to_string();
            }
            if let Some(negative) = patch.negative {
                style.negative = negative.map(|negative| negative.trim().to_string()).filter(|negative| !negative.is_empty());
            }
            if let Some(params) = patch.params {
                style.params = params;
            }
            if let Some(loras) = patch.loras {
                style.loras = loras;
            }
            Self::checked(&stored, Some(id), &style)?;
            let guidance = |style: &Style| style.params.get("guidance").and_then(Value::as_f64).map(|value| value as f32);
            composition = before.prompt != style.prompt
                || before.negative != style.negative
                || guidance(before) != guidance(&style);
            stored.styles[at] = style;
        }
        if let Some(favorite) = patch.favorite {
            stored.favorites.retain(|liked| liked != id);
            if favorite {
                stored.favorites.push(id.to_string());
            }
        }
        self.save(&stored)?;
        let style = self.all(&stored).into_iter().find(|style| style.id == id).expect("the style was just found");
        Ok((self.shown(style, &stored)?, composition))
    }

    /// Deletes a style of the person's with its cover; the cover goes to the system's bin.
    pub(crate) fn delete(&self, id: &str) -> Result<(), PromptError> {
        let _write = self.locked();
        let mut stored = self.load()?;
        if builtin_all().iter().any(|builtin| builtin.id == id) {
            return Err(PromptError::StyleBuiltin(id.to_string()));
        }
        let at = stored.styles.iter().position(|style| style.id == id).ok_or_else(|| PromptError::StyleNotFound(id.to_string()))?;
        stored.styles.remove(at);
        stored.favorites.retain(|liked| liked != id);
        self.save(&stored)?;
        if let Some(cover) = self.cover_path(id) {
            let note = self.note_path(id);
            let files: Vec<PathBuf> = std::iter::once(cover).chain(note.is_file().then_some(note)).collect();
            self.bin.discard(&files).map_err(PromptError::Io)?;
        }
        Ok(())
    }

    /// Keeps a picture as the cover of a style, in place of the one it had.
    #[cfg(test)]
    pub(crate) fn set_cover(&self, id: &str, picture: &Path, note: &CoverNote) -> Result<(), PromptError> {
        let _write = self.locked();
        self.write_cover(id, picture, note)
    }

    /// Keeps the picture `job` made as the cover only while `job` is still the preview the style waits for, so an
    /// earlier job that ends late cannot overwrite the cover of a later one. False when it was not.
    #[cfg(test)]
    pub(crate) fn set_preview_cover(&self, id: &str, job: &str, picture: &Path, note: &CoverNote) -> Result<bool, PromptError> {
        let _write = self.locked();
        let previews = self.previewing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.cover_if_current(&previews, id, job, picture, note)
    }

    /// `set_preview_cover` that also ends the preview it covered, under the same lock as the style's view reads,
    /// so no reader sees the new cover while the preview still runs. False when `job` was not the current preview.
    pub(crate) fn finish_preview_with_cover(&self, id: &str, job: &str, picture: &Path, note: &CoverNote) -> Result<bool, PromptError> {
        let _write = self.locked();
        let mut previews = self.previewing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !self.cover_if_current(&previews, id, job, picture, note)? {
            return Ok(false);
        }
        previews.remove(id);
        self.failed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(id);
        Ok(true)
    }

    fn cover_if_current(&self, previews: &HashMap<String, String>, id: &str, job: &str, picture: &Path, note: &CoverNote) -> Result<bool, PromptError> {
        if previews.get(id).map(String::as_str) != Some(job) {
            return Ok(false);
        }
        self.write_cover(id, picture, note).map(|()| true)
    }

    fn write_cover(&self, id: &str, picture: &Path, note: &CoverNote) -> Result<(), PromptError> {
        let stored = self.load()?;
        if !self.all(&stored).iter().any(|style| style.id == id) {
            return Err(PromptError::StyleNotFound(id.to_string()));
        }
        let (extension,bytes)=if matches!(picture.extension().and_then(|v|v.to_str()),Some("jph"|"jxl")){
            let img=crate::library::open_picture(picture).map_err(|e|io(picture,e))?;
            ("png".to_owned(),art_media::encode_raw(img.as_bytes(),img.width(),img.height(),img.color().channel_count(),art_media::Format::Png,None).map_err(|e|io(picture,e))?)
        }else{
        let extension = picture.extension().and_then(|ext| ext.to_str()).map(str::to_lowercase).filter(|ext| COVER_EXTENSIONS.contains(&ext.as_str())).ok_or_else(|| io(picture, "not a picture file"))?;
        let bytes = std::fs::read(picture).map_err(|error| io(picture, error))?;
            (extension,bytes)
        };
        std::fs::create_dir_all(&self.covers).map_err(|error| io(&self.covers, error))?;
        for other in COVER_EXTENSIONS.iter().filter(|other| **other != extension) {
            let old = self.covers.join(format!("{id}.{other}"));
            if old.is_file() {
                std::fs::remove_file(&old).map_err(|error| io(&old, error))?;
            }
        }
        let text = serde_json::to_string(note).map_err(|error| io(&self.note_path(id), error))?;
        crate::platform::fs::write_atomic(&self.note_path(id), text.as_bytes()).map_err(PromptError::Io)?;
        crate::platform::fs::write_atomic(&self.covers.join(format!("{id}.{extension}")), &bytes).map_err(PromptError::Io)
    }

    /// A preview picture of the style is being made; a later one replaces an earlier one, and an earlier failure is
    /// forgotten.
    pub(crate) fn start_preview(&self, id: &str, job: &str) {
        self.previewing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.to_string(), job.to_string());
        self.failed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(id);
    }

    /// The preview picture `job` ended, with its failure when it did not become the cover. Only the job the style
    /// still waits for changes the style's state; the answer says whether it was that one.
    pub(crate) fn end_preview(&self, id: &str, job: &str, failure: Option<PreviewFailure>) -> bool {
        let mut previews = self.previewing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if previews.get(id).map(String::as_str) != Some(job) {
            return false;
        }
        previews.remove(id);
        let mut failed = self.failed.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match failure {
            Some(failure) => failed.insert(id.to_string(), failure),
            None => failed.remove(id),
        };
        true
    }

    /// The styles of the person as A1111's `styles.csv` (`name,prompt,negative_prompt`) or as JSON.
    pub(crate) fn export(&self, format: ExportFormat) -> Result<(String, usize), PromptError> {
        let stored = self.load()?;
        let count = stored.styles.len();
        let text = match format {
            ExportFormat::Csv => {
                let quoted = |field: &str| format!("\"{}\"", field.replace('"', "\"\""));
                let mut text = String::from("name,prompt,negative_prompt\n");
                for style in &stored.styles {
                    text.push_str(&format!("{},{},{}\n", quoted(&style.name), quoted(&style.prompt), quoted(style.negative.as_deref().unwrap_or_default())));
                }
                text
            }
            ExportFormat::Json => {
                let list: Vec<Value> = stored.styles.iter().map(|style| json!({ "name": style.name, "prompt": style.prompt, "negative_prompt": style.negative, "params": style.params })).collect();
                serde_json::to_string_pretty(&list).map_err(|error| io(&self.file, error))?
            }
        };
        Ok((text, count))
    }

    /// Takes styles from a `csv` (A1111's columns) or a `json` file: a SwarmUI presets export (a map of title to
    /// preset, the texts in `param_map.prompt` and `param_map.negativeprompt`) or a list of objects with `prompt` and
    /// `negative_prompt`. `{value}` of a SwarmUI preset is read as `{prompt}`.
    pub(crate) fn import(&self, file: &Path) -> Result<Imported, PromptError> {
        let shown = file.display().to_string();
        let extension = file.extension().and_then(|ext| ext.to_str()).map(str::to_lowercase).unwrap_or_default();
        if !matches!(extension.as_str(), "csv" | "json") {
            return Err(PromptError::ImportNothing(shown));
        }
        if !file.is_file() {
            return Err(PromptError::ImportNotFound(shown));
        }
        let fault = |fault: FileFault| PromptError::ImportFile { file: shown.clone(), fault };
        let text = super::import::read_text(file).map_err(&fault)?;
        let rows = if extension == "csv" { rows_of_csv(&text).map_err(|line| fault(FileFault::Csv { line }))? } else { rows_of_json(&text).map_err(&fault)? };
        let mut report = Imported::default();
        for (name, prompt, negative) in rows {
            let swap = |text: String| text.replace("{value}", "{prompt}");
            let new = NewStyle { name: name.clone(), prompt: swap(prompt), negative: negative.map(swap), params: Map::new(), loras: Vec::new() };
            match self.create(new) {
                Ok(_) => report.created.push(name),
                Err(PromptError::StyleNameTaken(_)) => report.skipped.push(name),
                Err(error) if error.is_refusal() => report.failed.push(Failed { name, code: error.code(), detail: error.localize() }),
                Err(error) => return Err(error),
            }
        }
        Ok(report)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ExportFormat {
    Csv,
    Json,
}

type Row = (String, String, Option<String>);

fn rows_of_json(text: &str) -> Result<Vec<Row>, FileFault> {
    let value: Value = serde_json::from_str(text).map_err(|error| FileFault::Json(error.to_string()))?;
    let row = |key: Option<&str>, entry: &Value| -> Result<Row, FileFault> {
        let object = entry.as_object().ok_or(FileFault::Shape)?;
        let fields = object.get("param_map").and_then(Value::as_object).unwrap_or(object);
        let name = object.get("title").or_else(|| object.get("name")).and_then(Value::as_str).or(key).ok_or(FileFault::Shape)?;
        let text = |keys: &[&str]| keys.iter().find_map(|key| fields.get(*key).and_then(Value::as_str)).map(str::to_string);
        let prompt = text(&["prompt"]).unwrap_or_default();
        Ok((name.to_string(), prompt, text(&["negative_prompt", "negative", "negativeprompt"]).filter(|negative| !negative.trim().is_empty())))
    };
    match &value {
        Value::Array(list) => list.iter().map(|entry| row(None, entry)).collect(),
        Value::Object(map) => map.iter().map(|(key, entry)| row(Some(key), entry)).collect(),
        _ => Err(FileFault::Shape),
    }
}

/// The records of a CSV: fields in quotes may hold commas, quotes (doubled) and line breaks. Fails with the line
/// where a quote is left open.
fn records(text: &str) -> Result<Vec<Vec<String>>, u32> {
    let (mut records, mut record, mut field) = (Vec::new(), Vec::new(), String::new());
    let (mut quoted, mut line, mut quote_line) = (false, 1u32, 1u32);
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                field.push('"');
            }
            '"' if quoted => quoted = false,
            '"' if field.is_empty() => {
                quoted = true;
                quote_line = line;
            }
            ',' if !quoted => record.push(std::mem::take(&mut field)),
            '\r' if !quoted => {}
            '\n' if !quoted => {
                line += 1;
                record.push(std::mem::take(&mut field));
                if record.iter().any(|field| !field.is_empty()) {
                    records.push(std::mem::take(&mut record));
                } else {
                    record.clear();
                }
            }
            other => {
                if other == '\n' {
                    line += 1;
                }
                field.push(other);
            }
        }
    }
    if quoted {
        return Err(quote_line);
    }
    record.push(field);
    if record.iter().any(|field| !field.is_empty()) {
        records.push(record);
    }
    Ok(records)
}

fn rows_of_csv(text: &str) -> Result<Vec<Row>, u32> {
    let mut records = records(text.strip_prefix('\u{feff}').unwrap_or(text))?.into_iter();
    let Some(header) = records.next() else { return Ok(Vec::new()) };
    let column = |names: &[&str]| header.iter().position(|title| names.contains(&title.trim().to_lowercase().as_str()));
    let (Some(name), Some(prompt)) = (column(&["name"]), column(&["prompt"])) else { return Err(1) };
    let negative = column(&["negative_prompt", "negative", "negativeprompt"]);
    Ok(records
        .map(|record| {
            let field = |at: usize| record.get(at).cloned().unwrap_or_default();
            (field(name), field(prompt), negative.map(field).filter(|negative| !negative.trim().is_empty()))
        })
        .collect())
}

/// The styles and the environment of one composition: what `compose` needs to check a style's own text.
pub(super) fn parsed(style: &Style) -> Result<(Template, Option<Template>), PromptError> {
    let inside = |inner: PromptError| PromptError::InStyle { name: style.name.clone(), inner: Box::new(inner) };
    let prompt = parse(&style.prompt, true).map_err(&inside)?;
    let negative = style.negative.as_deref().map(|negative| parse(negative, true).map_err(&inside)).transpose()?;
    Ok((prompt, negative))
}

pub(super) fn check_style(style: &Style, env: &Env) -> Result<(), PromptError> {
    let (prompt, negative) = parsed(style)?;
    for template in [Some(prompt), negative].into_iter().flatten() {
        check(&template, env).map_err(|inner| PromptError::InStyle { name: style.name.clone(), inner: Box::new(inner) })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::assets::tests::FakeBin;

    fn store(root: &Path) -> (Styles, Arc<FakeBin>) {
        let bin = Arc::new(FakeBin { dir: root.join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
        (Styles::with_bin(root.join("prompts"), bin.clone()), bin)
    }

    fn new(name: &str, prompt: &str) -> NewStyle {
        NewStyle { name: name.into(), prompt: prompt.into(), negative: None, params: Map::new(), loras: Vec::new() }
    }

    #[test]
    fn eighteen_styles_ship_with_the_program_named_in_every_language() {
        assert_eq!(builtin_all().len(), 18);
        for builtin in builtin_all() {
            for language in crate::i18n::LANGUAGES {
                assert!(builtin.names.get(language).is_some_and(|name| !name.is_empty()), "{} in {language}", builtin.id);
            }
            assert!(builtin.prompt.contains("{prompt}"), "{}", builtin.id);
            assert!(parse(&builtin.prompt, true).is_ok() && parse(builtin.negative.as_deref().unwrap_or_default(), true).is_ok(), "{}", builtin.id);
        }
        let ids: std::collections::HashSet<&str> = builtin_all().iter().map(|builtin| builtin.id.as_str()).collect();
        assert_eq!(ids.len(), 18);
    }

    #[test]
    fn styles_are_created_changed_liked_and_deleted_and_the_shipped_ones_are_only_liked() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let (styles, _) = store(root.path());
        assert_eq!(styles.list(None, false).unwrap().len(), 18);
        let made = styles.create(NewStyle { negative: Some(" blur ".into()), params: json!({ "steps": 12, "guidance": 3.5, "sampler": "euler" }).as_object().unwrap().clone(), ..new(" Ink noir ", " {prompt}, black ink ") }).unwrap();
        assert_eq!((made.style.name.as_str(), made.style.prompt.as_str(), made.style.negative.as_deref()), ("Ink noir", "{prompt}, black ink", Some("blur")));
        assert!(!made.builtin && !made.favorite && !made.has_cover);
        assert_eq!(styles.get(&made.style.id).unwrap().style, made.style);

        let (changed, composition) = styles.update(&made.style.id, StylePatch { name: Some("Ink".into()), negative: Some(None), favorite: Some(true), ..Default::default() }).unwrap();
        assert_eq!((changed.style.name.as_str(), changed.style.negative.clone(), changed.favorite), ("Ink", None, true));
        assert!(composition);
        assert_eq!(styles.list(None, true).unwrap().len(), 1);
        assert_eq!(styles.list(Some("black ink"), false).unwrap().len(), 1);

        let (liked, composition) = styles.update("builtin-anime", StylePatch { favorite: Some(true), ..Default::default() }).unwrap();
        assert!(liked.builtin && liked.favorite);
        assert!(!composition);
        assert_eq!(styles.update("builtin-anime", StylePatch { name: Some("x".into()), ..Default::default() }).unwrap_err().code(), "style_builtin");
        assert_eq!(styles.delete("builtin-anime").unwrap_err().code(), "style_builtin");
        assert_eq!(styles.list(None, true).unwrap().len(), 2);

        styles.delete(&made.style.id).unwrap();
        assert_eq!(styles.get(&made.style.id).unwrap_err().code(), "style_not_found");
        assert_eq!(styles.list(None, true).unwrap().len(), 1, "a liked style that is gone is not listed");
    }

    #[test]
    fn what_a_style_cannot_hold_is_refused_with_a_code() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let (styles, _) = store(root.path());
        assert_eq!(styles.create(new("  ", "x")).unwrap_err(), PromptError::StyleBad { field: "name" });
        assert_eq!(styles.create(new("A", "  ")).unwrap_err(), PromptError::StyleBad { field: "prompt" });
        assert_eq!(styles.create(new("anime", "x")).unwrap_err(), PromptError::StyleNameTaken("anime".into()));
        assert_eq!(styles.create(new("B", "{prompt")).unwrap_err().code(), "style_syntax");
        assert_eq!(styles.create(NewStyle { loras: vec![StyleLora { asset: "x".into(), weight: None }], ..new("C", "x") }).unwrap_err(), PromptError::StyleLoras);
        for (key, value) in [("seed", json!(1)), ("steps", json!(0)), ("steps", json!("ten")), ("guidance", json!(-1)), ("sampler", json!(""))] {
            let params = json!({ key: value }).as_object().unwrap().clone();
            assert_eq!(styles.create(NewStyle { params, ..new("D", "x") }).unwrap_err(), PromptError::StyleParam(key.into()));
        }
        styles.create(new("E", "x")).unwrap();
        assert_eq!(styles.create(new("e", "y")).unwrap_err().code(), "style_name_taken", "names differ by more than case");
        assert!(styles.list(None, false).unwrap().iter().filter(|shown| !shown.builtin).count() == 1);
    }

    #[test]
    fn a_cover_is_kept_replaced_and_goes_to_the_bin_with_its_style() {
        let root = tempfile::tempdir().unwrap();
        let (styles, bin) = store(root.path());
        let made = styles.create(new("Ink", "{prompt}, ink")).unwrap();
        let png = root.path().join("a.png");
        std::fs::write(&png, b"png-bytes").unwrap();
        let note = CoverNote { model: "mock".into(), subject: "a lighthouse".into() };
        styles.set_cover(&made.style.id, &png, &note).unwrap();
        assert!(styles.get(&made.style.id).unwrap().has_cover);
        assert_eq!(styles.get(&made.style.id).unwrap().cover, Some(note.clone()), "the cover says what it was rendered with");
        let webp = root.path().join("b.webp");
        std::fs::write(&webp, b"webp-bytes").unwrap();
        styles.set_cover(&made.style.id, &webp, &note).unwrap();
        let cover = styles.cover_path(&made.style.id).unwrap();
        assert_eq!((cover.extension().unwrap(), std::fs::read(&cover).unwrap()), (std::ffi::OsStr::new("webp"), b"webp-bytes".to_vec()));
        assert!(!root.path().join("prompts/covers").join(format!("{}.png", made.style.id)).exists());
        styles.set_cover("builtin-anime", &png, &note).unwrap();
        assert!(styles.get("builtin-anime").unwrap().has_cover);
        assert_eq!(styles.set_cover("nothing", &png, &note).unwrap_err().code(), "style_not_found");
        assert_eq!(styles.set_cover(&made.style.id, &root.path().join("x.txt"), &note).unwrap_err().code(), "prompts_failed");
        let note_file = root.path().join("prompts/covers").join(format!("{}.json", made.style.id));
        std::fs::write(&note_file, "{broken").unwrap();
        assert_eq!(styles.get(&made.style.id).unwrap_err().code(), "prompts_failed", "a corrupt note is an error, not a cover without a model");
        assert_eq!(styles.list(None, false).unwrap_err().code(), "prompts_failed");
        std::fs::remove_file(&note_file).unwrap();
        let shown = styles.get(&made.style.id).unwrap();
        assert_eq!((shown.has_cover, shown.cover), (true, None), "a missing note is only a cover of unknown model");
        styles.set_cover(&made.style.id, &webp, &note).unwrap();
        styles.delete(&made.style.id).unwrap();
        assert_eq!(bin.took.lock().unwrap().len(), 2, "the cover and its note go to the bin");
        assert!(styles.cover_path(&made.style.id).is_none());
        styles.start_preview("builtin-anime", "job1");
        assert_eq!(styles.get("builtin-anime").unwrap().preview_job.as_deref(), Some("job1"));
        styles.start_preview("builtin-anime", "job2");
        let failure = |job: &str| PreviewFailure { job: job.into(), code: "style_preview_cancelled".into(), detail: "cancelled".into() };
        assert!(!styles.end_preview("builtin-anime", "job1", Some(failure("job1"))), "an earlier job does not end the later one");
        let shown = styles.get("builtin-anime").unwrap();
        assert_eq!((shown.preview_job.as_deref(), shown.preview_error.is_none()), (Some("job2"), true));
        assert!(styles.end_preview("builtin-anime", "job2", Some(failure("job2"))));
        let shown = styles.get("builtin-anime").unwrap();
        assert!(shown.preview_job.is_none());
        assert_eq!(shown.preview_error, Some(failure("job2")));
        styles.start_preview("builtin-anime", "job3");
        assert!(styles.get("builtin-anime").unwrap().preview_error.is_none(), "a new preview forgets the old failure");
    }

    #[test]
    fn an_older_preview_that_ends_late_leaves_the_cover_of_the_newer_one() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let (styles, _) = store(root.path());
        let (first, second) = (root.path().join("one.png"), root.path().join("two.png"));
        std::fs::write(&first, b"one").unwrap();
        std::fs::write(&second, b"two").unwrap();
        let (note1, note2) = (CoverNote { model: "m1".into(), subject: "s".into() }, CoverNote { model: "m2".into(), subject: "s".into() });
        styles.start_preview("builtin-anime", "job1");
        styles.start_preview("builtin-anime", "job2");
        assert!(styles.set_preview_cover("builtin-anime", "job2", &second, &note2).unwrap());
        assert!(styles.end_preview("builtin-anime", "job2", None));
        assert!(!styles.set_preview_cover("builtin-anime", "job1", &first, &note1).unwrap(), "job1 is no longer the preview of the style");
        assert!(!styles.end_preview("builtin-anime", "job1", None));
        let shown = styles.get("builtin-anime").unwrap();
        assert_eq!(shown.cover, Some(note2));
        assert!(shown.preview_error.is_none());
        let cover = styles.cover_path("builtin-anime").unwrap();
        assert_eq!(std::fs::read(cover).unwrap(), b"two");
    }

    #[test]
    fn styles_leave_and_come_in_as_csv_and_json_and_a_taken_name_is_skipped() {
        let _language = crate::i18n::test_language("en");
        let root = tempfile::tempdir().unwrap();
        let (styles, _) = store(root.path());
        styles.create(NewStyle { negative: Some("blur, \"bad\"".into()), ..new("Ink, noir", "{prompt}\nmore, \"ink\"") }).unwrap();
        let (csv, count) = styles.export(ExportFormat::Csv).unwrap();
        assert_eq!(count, 1);
        assert!(csv.starts_with("name,prompt,negative_prompt\n\"Ink, noir\","), "{csv}");

        let (other, _) = store(&root.path().join("other"));
        let file = root.path().join("styles.csv");
        std::fs::write(&file, &csv).unwrap();
        let report = other.import(&file).unwrap();
        assert_eq!((report.created.clone(), report.skipped.len()), (vec!["Ink, noir".to_string()], 0));
        let back = other.list(Some("ink, noir"), false).unwrap().remove(0).style;
        assert_eq!((back.prompt.as_str(), back.negative.as_deref()), ("{prompt}\nmore, \"ink\"", Some("blur, \"bad\"")));
        assert_eq!(other.import(&file).unwrap().skipped, ["Ink, noir"]);

        let json = root.path().join("presets.json");
        let export = r#"{"Moody":{"title":"Moody","author":"someone","description":"dark mood","param_map":{"prompt":"{value}, moody","negativeprompt":"bright"},"preview_image":"data:image/jpeg;base64,/9j/4AAQ","is_starred":false},"Bad":{"title":"Bad","author":"","description":"","param_map":{"prompt":"{open"},"preview_image":"","is_starred":true}}"#;
        std::fs::write(&json, export).unwrap();
        let report = other.import(&json).unwrap();
        assert_eq!(report.created, ["Moody"]);
        assert_eq!(report.failed.iter().map(|failed| (failed.name.as_str(), failed.code)).collect::<Vec<_>>(), [("Bad", "style_syntax")]);
        let moody = other.list(Some("moody"), false).unwrap().remove(0).style;
        assert_eq!((moody.prompt.as_str(), moody.negative.as_deref()), ("{prompt}, moody", Some("bright")));

        std::fs::write(&file, "title,text\nx,y\n").unwrap();
        assert_eq!(other.import(&file).unwrap_err().details()["line"], 1);
        std::fs::write(&file, "name,prompt\n\"open,x\n").unwrap();
        assert_eq!(other.import(&file).unwrap_err().details()["line"], 2);
        assert_eq!(other.import(&root.path().join("nothing.csv")).unwrap_err().code(), "import_not_found");
        assert_eq!(other.import(&root.path().join("styles.txt")).unwrap_err().code(), "import_nothing");
    }
}
