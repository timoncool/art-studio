//! Where a model file lies: `models/<kind>/<family or "other">/<file name>`, and where its pictures are kept.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{Asset, AssetError, Assets, Filter};
use crate::catalog::Kind;

const FOLDERS: [(Kind, &str); 6] = [
    (Kind::Lora, "lora"),
    (Kind::Checkpoint, "checkpoint"),
    (Kind::Vae, "vae"),
    (Kind::Upscaler, "upscaler"),
    (Kind::Embedding, "embedding"),
    (Kind::Other, "other"),
];
const MODEL_FILES: [&str; 8] = ["safetensors", "gguf", "sft", "ckpt", "pt", "pth", "bin", "onnx"];
/// The folder of a file whose base the program has no family for.
pub(crate) const NO_FAMILY: &str = "other";
const ID_LENGTH: usize = 32;
const COMPONENT_ID_PREFIX: &str = "component-";

pub(crate) fn kinds() -> impl Iterator<Item = (Kind, &'static str)> {
    FOLDERS.into_iter()
}

pub(crate) fn folder(kind: Kind) -> &'static str {
    FOLDERS.iter().find(|(one, _)| *one == kind).map(|(_, folder)| *folder).expect("every kind has a folder")
}

pub(crate) fn is_model_file(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| MODEL_FILES.contains(&extension.to_ascii_lowercase().as_str()))
}

/// An asset's id: the first 32 hex digits of its SHA-256.
pub(crate) fn id_of(sha256: &str) -> String {
    sha256.chars().take(ID_LENGTH).collect::<String>().to_ascii_lowercase()
}

pub(crate) fn is_id(text: &str) -> bool {
    text.len() == ID_LENGTH && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// The name a site's file gets on disk: its last path part, without what a file name cannot hold.
pub(crate) fn file_name(site_name: &str) -> String {
    let last = site_name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim_matches([' ', '.']);
    if clean.is_empty() {
        "model".to_string()
    } else {
        clean.to_string()
    }
}

/// `models/<kind>/<family or "other">/<name>` for the first copy; `<stem>-<copy>.<extension>` for the next ones.
pub(crate) fn dest_rel(kind: Kind, family: Option<&str>, name: &str, copy: u32) -> String {
    let name = if copy <= 1 {
        name.to_string()
    } else {
        match name.rsplit_once('.') {
            Some((stem, extension)) if !stem.is_empty() => format!("{stem}-{copy}.{extension}"),
            _ => format!("{name}-{copy}"),
        }
    };
    format!("models/{}/{}/{name}", folder(kind), family.unwrap_or(NO_FAMILY))
}

pub(crate) fn previews_root(root: &Path) -> PathBuf {
    root.join("models").join(".previews")
}

pub(crate) fn previews_dir(root: &Path, id: &str) -> PathBuf {
    previews_root(root).join(id)
}

/// A path under the root as it is stored and answered: with `/`.
pub(crate) fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

impl Assets {
    pub(crate) fn is_component_id(id: &str) -> bool {
        id.strip_prefix(COMPONENT_ID_PREFIX).is_some_and(is_id)
    }

    pub(crate) fn image_components(&self, filter: &Filter) -> Result<Vec<Asset>, AssetError> {
        if filter.family.is_some() || filter.kind.is_some_and(|kind| kind != Kind::Other) {
            return Ok(Vec::new());
        }
        let folder = self.root.join("models/image");
        let io = |error| AssetError::Io(format!("{}: {error}", folder.display()));
        let entries = match std::fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(io(error)),
        };
        let mut found = Vec::new();
        for entry in entries {
            let entry = entry.map_err(io)?;
            let path = entry.path();
            if !is_model_file(&path) {
                continue;
            }
            let meta = entry.metadata().map_err(io)?;
            if !meta.is_file() {
                continue;
            }
            let name = entry.file_name().into_string().map_err(|name| {
                AssetError::Io(format!("{}: non-Unicode component name {name:?}", folder.display()))
            })?;
            let file = format!("models/image/{name}");
            // Component ids name paths in a separate namespace, never content in the deletable inventory.
            let hash: String = Sha256::digest(file.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
            let id = format!("{COMPONENT_ID_PREFIX}{}", id_of(&hash));
            let asset = Asset {
                id, name, kind: Kind::Other, sub_kind: None, family: None, also_fits: &[], base: None, file, bytes: meta.len(),
                sha256: String::new(), verified: false, origin: None, triggers: Vec::new(), licence: None,
                description: None, installed_at: None, sidecar: None, header: None, cover: false,
                examples: Vec::new(), copies: Vec::new(), problems: Vec::new(),
            };
            if filter.takes(&asset) {
                found.push(asset);
            }
        }
        found.sort_by(|left, right| left.file.cmp(&right.file));
        Ok(found)
    }
}
