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

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExportHeaderError {
    InvalidHomeRoots,
    InvalidHeader,
    KnownHomeRoot,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExportHomeRoot<'a> {
    Posix(&'a str),
    Windows(&'a str),
}

/// Checks literal occurrences of configured home roots, not whether the artifact is safe to publish.
#[allow(dead_code)]
pub(crate) fn check_export_header_for_known_home_roots(
    bytes: &[u8],
    home_roots: &[ExportHomeRoot<'_>],
) -> Result<(), ExportHeaderError> {
    if home_roots.is_empty() {
        return Err(ExportHeaderError::InvalidHomeRoots);
    }
    let roots = home_roots.iter().copied().map(HomeRoot::parse).collect::<Result<Vec<_>, _>>()?;
    header(bytes).map_err(|_| ExportHeaderError::InvalidHeader)?;
    let length = length(bytes).ok_or(ExportHeaderError::InvalidHeader)? as usize;

    // A JSON map drops earlier values for duplicate keys; scan the validated string tokens instead.
    let mut json = &bytes[8..8 + length];
    while let Some(start) = json.iter().position(|&byte| byte == b'"') {
        let mut escaped = false;
        let end = json[start + 1..].iter().position(|&byte| {
            let closing_quote = byte == b'"' && !escaped;
            escaped = byte == b'\\' && !escaped;
            closing_quote
        }).ok_or(ExportHeaderError::InvalidHeader)? + start + 1;
        let decoded: String = serde_json::from_slice(&json[start..=end])
            .map_err(|_| ExportHeaderError::InvalidHeader)?;
        if roots.iter().any(|root| root.occurs_in(&decoded)) {
            return Err(ExportHeaderError::KnownHomeRoot);
        }
        json = &json[end + 1..];
    }
    Ok(())
}

#[allow(dead_code)]
struct HomeRoot {
    path: String,
    windows: bool,
}

#[allow(dead_code)]
impl HomeRoot {
    fn parse(root: ExportHomeRoot<'_>) -> Result<Self, ExportHeaderError> {
        let invalid = ExportHeaderError::InvalidHomeRoots;
        let (path, windows) = match root {
            ExportHomeRoot::Posix(path) => (path.to_owned(), false),
            ExportHomeRoot::Windows(path) => (path.replace('\\', "/").to_lowercase(), true),
        };
        let drive = windows
            && matches!(path.as_bytes(), [letter, b':', b'/', ..] if letter.is_ascii_alphabetic());
        let double_slash = path.starts_with("//");
        let components = if drive {
            &path[3..]
        } else if double_slash {
            &path[2..]
        } else if !windows {
            path.strip_prefix('/').ok_or(invalid)?
        } else {
            return Err(invalid);
        };
        let components = components.trim_end_matches('/');
        if double_slash && (components.is_empty() || (windows && !components.contains('/'))) {
            return Err(invalid);
        }
        let invalid_component = |part: &str| {
            matches!(part, "" | "." | "..") || (windows && (
                part.ends_with([' ', '.'])
                || part.chars().any(|ch| ch.is_control() || matches!(ch, ':' | '?' | '*' | '"' | '<' | '>' | '|'))
            ))
        };
        if path.contains('\0') || (!components.is_empty() && components.split('/').any(invalid_component)) {
            return Err(ExportHeaderError::InvalidHomeRoots);
        }

        let trimmed = path.trim_end_matches('/');
        let path = if components.is_empty() {
            if drive { path[..3].to_owned() } else { "/".to_owned() }
        } else {
            trimmed.to_owned()
        };
        Ok(Self { path, windows })
    }

    fn occurs_in(&self, text: &str) -> bool {
        let normalized;
        let text = if self.windows {
            normalized = text.replace('\\', "/").to_lowercase();
            normalized.as_str()
        } else {
            text
        };
        let delimiter = |ch: char| ch.is_whitespace() || matches!(ch, '"' | '\'' | '\x60' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | '=' | ',' | ';');
        text.match_indices(self.path.as_str()).any(|(start, matched)| {
            let before = text[..start].chars().next_back();
            let suffix = &text[start + matched.len()..];
            let colon = suffix.strip_prefix(':').is_some_and(|rest| {
                self.windows || rest.chars().next().is_none_or(delimiter)
            });
            before.is_none_or(|ch| delimiter(ch) || ch == ':')
                && (self.path.ends_with('/') || colon
                    || suffix.chars().next().is_none_or(|ch| delimiter(ch) || ch == '/'))
        })
    }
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

/// The header of a file on disk, with tensor ends checked against the file length without reading weights.
pub(crate) fn header_of(path: &Path) -> Result<Map<String, Value>, HeaderError> {
    let io = |error: std::io::Error| HeaderError::Io(format!("{}: {error}", path.display()));
    let file = std::fs::File::open(path).map_err(io)?;
    let bytes = read_header(&file, path)?;
    let header = header(&bytes)?;
    let payload_bytes = file.metadata().map_err(io)?.len().checked_sub(bytes.len() as u64)
        .ok_or_else(|| HeaderError::NotSafetensors("the file ends before the header does".into()))?;
    for name in tensor_names(&header) {
        let end = header[name].get("data_offsets")
            .and_then(Value::as_array)
            .filter(|offsets| offsets.len() == 2)
            .and_then(|offsets| offsets[1].as_u64())
            .ok_or_else(|| HeaderError::NotSafetensors("a tensor has no valid data_offsets end".into()))?;
        if end > payload_bytes {
            return Err(HeaderError::NotSafetensors(format!("a tensor ends at payload byte {end}, but only {payload_bytes} payload bytes are present")));
        }
    }
    Ok(header)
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

#[cfg(test)]
mod publication_tests {
    use crate::assets::{
        check_export_header_for_known_home_roots as check, ExportHeaderError,
        ExportHomeRoot::{Posix, Windows},
    };

    fn framed(json: &str) -> Vec<u8> {
        let mut bytes = (json.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(json.as_bytes());
        bytes
    }

    #[test]
    fn publication_home_root_leaks() {
        let roots = [Windows(r"C:\Users\Example"), Posix("/home/example/")];
        for json in [
            r#"{"__metadata__":{"source":"Loaded from c:\\USERS\\Example/datasets"}}"#,
            r#"{"__metadata__":{"source":"C:/users/EXAMPLE"}}"#,
            r#"{"\u002fhome/example/weights":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}"#,
            r#"{"__metadata__":{"/home/example":"source"}}"#,
            r#"{"__metadata__":{"source":"/home/example","source":"clean"}}"#,
            r#"{"__metadata__":{"source":"permission denied at /home/example:"}}"#,
            r#"{"__metadata__":{"source":"/home/example: permission denied"}}"#,
            r#"{"__metadata__":{"source":"C:/users/example:stream"}}"#,
        ] {
            assert_eq!(check(&framed(json), &roots), Err(ExportHeaderError::KnownHomeRoot));
        }
        let clean = framed(r#"{"__metadata__":{"notes":"C:\\Users\\Example-backup /home/example2 /home/example.txt prefix/home/example /home/Example home/example"}}"#);
        assert_eq!(check(&clean, &roots), Ok(()));
        assert_eq!(check(&clean[..clean.len() - 1], &roots), Err(ExportHeaderError::InvalidHeader));
        assert_eq!(check(&framed(r#"{"__metadata__":"/home/example""#), &roots), Err(ExportHeaderError::InvalidHeader));
        for invalid in [
            &[][..],
            &[Posix("")][..],
            &[Posix("home/example")][..],
            &[Posix(r"C:\Users\Example")][..],
            &[Windows("/home/example")][..],
            &[Windows(r"C:Users\Example")][..],
            &[Windows(r"\\server")][..],
            &[Windows(r"\\?\C:\Users\Example")][..],
            &[Windows(r"\\server\share\..")][..],
        ] {
            assert_eq!(check(&clean, invalid), Err(ExportHeaderError::InvalidHomeRoots));
        }

        for (root, leaked, clean) in [
            (Posix(r"/\home/Example"), r"/\home/Example/work", "//home/Example/work"),
            (Posix("/home/Example"), "/home/Example/work", "/home/example/work"),
            (Posix("//home/Example"), "//home/Example/work", "//home/example/work"),
            (Posix("/home/example"), "/home/example/work", r"/home/example\work"),
            (Posix("/home/example"), "/home/example:", "/home/example:sibling"),
            (Windows(r"\\Server\Share\Home"), "//server/share/HOME/work", "//server/share/home-backup"),
            (Windows("//Server/Share/Home"), r"\\server\share\HOME/work", r"prefix\\server\share\home"),
        ] {
            let leaked = serde_json::json!({ "__metadata__": { "source": leaked } }).to_string();
            let clean = serde_json::json!({ "__metadata__": { "source": clean } }).to_string();
            assert_eq!(check(&framed(&leaked), &[root]), Err(ExportHeaderError::KnownHomeRoot));
            assert_eq!(check(&framed(&clean), &[root]), Ok(()));
        }
    }
}
