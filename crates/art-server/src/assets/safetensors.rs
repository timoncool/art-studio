//! The header of a safetensors file, read without its weights: 8 bytes of the header's length, then that many
//! bytes of JSON whose `__metadata__` holds what the trainer wrote. The same reader takes a file on disk and the
//! first bytes of a download.

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::catalog::Kind;

/// No header of a real model comes near it; a larger length is a file that is not safetensors.
pub(crate) const MOST_HEADER: u64 = 64 * 1024 * 1024;
const KEPT_TAGS: usize = 20;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum HeaderError {
    NotSafetensors(String),
    TooLarge { header_bytes: u64 },
    Io(String),
}

fn length(bytes: &[u8]) -> Option<u64> {
    bytes.get(..8).map(|head| u64::from_le_bytes(head.try_into().expect("eight bytes")))
}

/// Whether `bytes` hold the whole header. A length no header has also ends the reading: more bytes would not
/// make it one.
pub(crate) fn complete(bytes: &[u8]) -> bool {
    length(bytes).is_some_and(|length| length > MOST_HEADER || bytes.len() as u64 >= 8 + length)
}

/// The whole header at the start of `bytes`: every tensor under its name, and `__metadata__`.
pub(crate) fn header(bytes: &[u8]) -> Result<Map<String, Value>, HeaderError> {
    let length = length(bytes).ok_or_else(|| HeaderError::NotSafetensors("the file is shorter than 8 bytes".into()))?;
    if length > MOST_HEADER {
        return Err(HeaderError::TooLarge { header_bytes: length });
    }
    let json = bytes.get(8..8 + length as usize).ok_or_else(|| HeaderError::NotSafetensors(format!("the header is {length} bytes and the file ends before it does")))?;
    serde_json::from_slice(json).map_err(|error| HeaderError::NotSafetensors(error.to_string()))
}

/// `__metadata__` of a header; empty when the file carries none.
pub(crate) fn metadata_in(header: &Map<String, Value>) -> Result<Map<String, Value>, HeaderError> {
    match header.get("__metadata__") {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(metadata)) => Ok(metadata.clone()),
        Some(other) => Err(HeaderError::NotSafetensors(format!("__metadata__ is not an object: {other}"))),
    }
}

/// The names of the tensors a header lists.
pub(crate) fn tensor_names(header: &Map<String, Value>) -> impl Iterator<Item = &str> + Clone {
    header.keys().map(String::as_str).filter(|name| *name != "__metadata__")
}

/// `__metadata__` of the header at the start of `bytes`; empty when the file carries none.
pub(crate) fn metadata(bytes: &[u8]) -> Result<Map<String, Value>, HeaderError> {
    metadata_in(&header(bytes)?)
}

/// The header of a file on disk: only its header is read.
pub(crate) fn header_of(path: &Path) -> Result<Map<String, Value>, HeaderError> {
    let file = std::fs::File::open(path).map_err(|error| HeaderError::Io(format!("{}: {error}", path.display())))?;
    header(&read_header(&file, path)?)
}

/// The exact bounded header bytes, including their length prefix, from an already opened file.
pub(crate) fn read_header(mut file: &std::fs::File, path: &Path) -> Result<Vec<u8>, HeaderError> {
    let io = |error: std::io::Error| HeaderError::Io(format!("{}: {error}", path.display()));
    let mut head = [0u8; 8];
    if let Err(error) = file.read_exact(&mut head) {
        return match error.kind() {
            std::io::ErrorKind::UnexpectedEof => Err(HeaderError::NotSafetensors("the file is shorter than 8 bytes".into())),
            _ => Err(io(error)),
        };
    }
    let length = u64::from_le_bytes(head);
    if length > MOST_HEADER {
        return Err(HeaderError::TooLarge { header_bytes: length });
    }
    let mut bytes = head.to_vec();
    file.take(length).read_to_end(&mut bytes).map_err(io)?;
    Ok(bytes)
}


/// `__metadata__` of a file on disk.
#[cfg(test)]
pub(crate) fn metadata_of(path: &Path) -> Result<Map<String, Value>, HeaderError> {
    metadata_in(&header_of(path)?)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Tag {
    pub(crate) word: String,
    pub(crate) count: u64,
}

/// What the trainer wrote into the header.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Facts {
    /// `ss_base_model_version`, else `modelspec.architecture`.
    pub(crate) base: Option<String>,
    /// `ss_network_module`: `networks.lora`, `lycoris.kohya`.
    pub(crate) network: Option<String>,
    /// A LoRA when the trainer named a network module or the architecture says so; none when the header does
    /// not tell.
    pub(crate) kind: Option<Kind>,
    /// The tags of the training captions, most frequent first.
    pub(crate) tags: Vec<Tag>,
    /// The `modelspec.*` fields without the prefix.
    pub(crate) modelspec: Map<String, Value>,
}

fn text(metadata: &Map<String, Value>, key: &str) -> Option<String> {
    metadata.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()).map(str::to_string)
}

/// `ss_tag_frequency` is JSON inside a string: `{folder: {tag: count}}`. The folders are summed.
fn tags(metadata: &Map<String, Value>) -> Vec<Tag> {
    let Some(folders) = metadata.get("ss_tag_frequency").and_then(Value::as_str).and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok()) else {
        return Vec::new();
    };
    let mut counts: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    for (word, count) in folders.values().filter_map(Value::as_object).flatten() {
        let word = word.trim();
        if !word.is_empty() {
            *counts.entry(word.to_string()).or_default() += count.as_u64().unwrap_or(0);
        }
    }
    let mut tags: Vec<Tag> = counts.into_iter().map(|(word, count)| Tag { word, count }).collect();
    tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.word.cmp(&b.word)));
    tags.truncate(KEPT_TAGS);
    tags
}

pub(crate) fn facts(metadata: &Map<String, Value>) -> Facts {
    let network = text(metadata, "ss_network_module");
    let architecture = text(metadata, "modelspec.architecture");
    let lora = network.is_some() || architecture.as_deref().is_some_and(|architecture| architecture.to_ascii_lowercase().contains("lora"));
    Facts {
        base: text(metadata, "ss_base_model_version").or(architecture),
        network,
        kind: lora.then_some(Kind::Lora),
        tags: tags(metadata),
        modelspec: metadata.iter().filter_map(|(key, value)| Some((key.strip_prefix("modelspec.")?.to_string(), value.clone()))).collect(),
    }
}
