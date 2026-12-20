//! Match an installed derivative to a working SDCPP diffusion slot, not merely
//! to the base name claimed by a site. No user-supplied paths in recipes.
use std::{collections::BTreeMap, fs::File, io::{BufReader, Read}, path::{Path, PathBuf}};
use art_engine_api::{EngineError, ModelSet, Role};
#[cfg(test)]
use sha2::{Digest, Sha256};
use super::{scan::Index, sidecar, Kind};

pub(crate) const PREFIX: &str = "checkpoint-";

pub(crate) struct Installed {
    pub family: String,
    pub path: PathBuf,
    pub id: String,
    pub name: String,
    pub format: String,
}

pub(crate) fn installed(root: &Path) -> Vec<Installed> {
    let Ok(canonical) = root.canonicalize() else { return vec![] };
    let selection = crate::engines::selection::load_selection(&crate::app::models_root(root));
    Index::known_checkpoints(root).into_iter().filter_map(|(path, known)| {
        let relative = path.strip_prefix(root).ok()?;
        if relative.components().count() != 4 || !path.symlink_metadata().ok()?.is_file()
            || path.canonicalize().ok()? != canonical.join(relative)
            || !sidecar::path_of(&path).symlink_metadata().ok()?.is_file() {
            return None;
        }
        let record = sidecar::read(&path).ok()??;
        let folder = record.family.as_deref().unwrap_or(super::layout::NO_FAMILY);
        if record.kind != Kind::Checkpoint || !record.verified || record.bytes != known.bytes
            || known.header_error.is_some() || known.sha256.len() != 64
            || !known.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || !record.sha256.eq_ignore_ascii_case(&known.sha256)
            || !matches!(record.origin?.source.as_str(), "hf" | "civitai")
            || path.parent()? != root.join("models/checkpoint").join(folder) {
            return None;
        }
        let name = path.file_stem()?.to_str()?.to_owned();
        let format = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "gguf" => name.split(['.', '-', ' ']).rev().find(|token| {
                let upper = token.to_ascii_uppercase();
                upper.starts_with('Q') && upper.as_bytes().get(1).is_some_and(u8::is_ascii_digit)
                    || matches!(upper.as_str(), "BF16" | "F16" | "F32")
            }).unwrap_or("GGUF").to_uppercase(),
            "safetensors" | "sft" => "SafeTensors".to_owned(),
            _ => return None,
        };
        let id = format!("{PREFIX}{}", known.sha256.to_lowercase());
        // A manual choice changes only the recipe, never the verified file path.
        let family = selection.get(&id).and_then(|value| value.as_str())
            .filter(|value| *value != "auto").or(record.family.as_deref())?.to_owned();
        Some(Installed { family, path, id, name, format })
    }).collect()
}

/// Recheck the exact queued file, even if the engine already has a warm set.
pub(crate) fn verify(root: &Path, set: &ModelSet) -> Result<(), EngineError> {
    let Some((id, _)) = set.id.split_once('@').filter(|(id,_)| id.starts_with(PREFIX)) else {
        return Ok(());
    };
    if installed(root).iter().any(|entry| entry.id == id && entry.family == set.family
        && set.parts.iter().any(|part| part.role == Role::Diffusion && part.path == entry.path)) {
        Ok(())
    } else {
        Err(EngineError::Unavailable { code: "checkpoint_changed".into(), detail: id.into() })
    }
}

type Layout = BTreeMap<String, Vec<u64>>;

fn integer<const N: usize>(reader: &mut impl Read) -> Option<[u8; N]> {
    let mut value = [0; N];
    reader.read_exact(&mut value).ok()?;
    Some(value)
}
fn word(reader: &mut impl Read) -> Option<u32> { Some(u32::from_le_bytes(integer(reader)?)) }
fn long(reader: &mut impl Read) -> Option<u64> { Some(u64::from_le_bytes(integer(reader)?)) }

fn skip(reader: &mut impl Read, bytes: u64) -> Option<()> {
    (std::io::copy(&mut reader.take(bytes), &mut std::io::sink()).ok()? == bytes).then_some(())
}

// GGUF v2/v3 metadata. Ignore arbitrary strings and tokenizer arrays without
// allocating their declared lengths; nested arrays are not accepted.
fn skip_value(reader: &mut impl Read, kind: u32, array: bool) -> Option<()> {
    match kind {
        0 | 1 | 7 => skip(reader, 1),
        2 | 3 => skip(reader, 2),
        4..=6 => skip(reader, 4),
        10..=12 => skip(reader, 8),
        8 => { let n = long(reader)?; skip(reader, n) }
        9 if !array => {
            let element = word(reader)?;
            let n = long(reader)?;
            if n > 1_000_000 { return None; }
            for _ in 0..n { skip_value(reader, element, true)?; }
            Some(())
        }
        _ => None,
    }
}

fn gguf(path: &Path) -> Option<Layout> {
    let file = File::open(path).ok()?;
    let bytes = file.metadata().ok()?.len();
    let mut r = BufReader::new(file).take(super::MOST_HEADER);
    if integer::<4>(&mut r)? != *b"GGUF" || !matches!(word(&mut r)?, 2 | 3) { return None; }
    let count = long(&mut r)?;
    let metadata = long(&mut r)?;
    if !(1..=100_000).contains(&count) || metadata > 100_000 { return None; }
    for _ in 0..metadata {
        let n = long(&mut r)?;
        skip(&mut r, n)?;
        let kind = word(&mut r)?;
        skip_value(&mut r, kind, false)?;
    }
    let mut names = Layout::new();
    let mut last = 0;
    for _ in 0..count {
        let len = long(&mut r)?;
        if !(1..=1024).contains(&len) { return None; }
        let mut name = vec![0; len as usize];
        r.read_exact(&mut name).ok()?;
        let dims = word(&mut r)?;
        if !(1..=4).contains(&dims) { return None; }
        let mut shape = (0..dims).map(|_| long(&mut r)).collect::<Option<Vec<_>>>()?;
        shape.reverse();
        let _ty = word(&mut r)?;
        last = last.max(long(&mut r)?);
        if names.insert(String::from_utf8(name).ok()?, shape).is_some() { return None; }
    }
    let end = super::MOST_HEADER - r.limit();
    (end.checked_add(last)? < bytes).then_some(names)
}

// Check the container, not the engine's tensor naming, fusion or optional layers.
pub(crate) fn readable(path: &Path) -> Option<()> {
    let tensors = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "gguf" => gguf(path)?,
        "safetensors" | "sft" => {
            let mut tensors = Layout::new();
            for (name, info) in super::tensor_header(path).ok()? {
                if name == "__metadata__" { continue; }
                let dims = info["shape"].as_array()?.iter().map(|v| v.as_u64()).collect::<Option<Vec<_>>>()?;
                tensors.insert(name, dims);
            }
            tensors
        }
        _ => return None,
    };
    (!tensors.is_empty() && tensors.values().flatten().all(|d| *d > 0)).then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::Assets;
    use serde_json::json;

    #[test]
    fn verified_hub_and_civitai_downloads_require_a_matching_index_and_live_file() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("models/checkpoint/krea2-turbo");
        std::fs::create_dir_all(&dir).unwrap();
        for (source, verified) in [("hf", true), ("civitai", true), ("unverified", false)] {
            let path = dir.join(format!("{source}.safetensors"));
            let bytes = crate::assets::tests::tiny_safetensors(json!({"name":source}));
            std::fs::write(&path, &bytes).unwrap();
            sidecar::write(&path, &sidecar::Sidecar {
                schema: sidecar::Sidecar::schema(), name: source.to_owned(), description: None,
                kind: Kind::Checkpoint, sub_kind: None, base: None, family: Some("krea2-turbo".into()),
                sha256: Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect(), bytes: bytes.len() as u64, verified,
                origin: Some(sidecar::Origin {
                    source: if verified { source } else { "hf" }.into(), entry: "sample".into(),
                    version: "1".into(), file: "sample.safetensors".into(), url: "https://example.invalid".into(),
                }), triggers: vec![], licence: None, installed_at: 0,
            }).unwrap();
        }
        assert!(installed(root.path()).is_empty());
        Assets::new(root.path()).scan().unwrap();
        let found = installed(root.path());
        assert_eq!(found.len(), 2);
        assert_ne!(found[0].id, found[1].id);
        assert!(found.iter().all(|entry| readable(&entry.path).is_some()));
        let mut routes = crate::models::checkpoint_fixture(root.path());
        crate::models::include_checkpoints(root.path(), &mut routes, None);
        assert_eq!(routes.len(), 3);
        assert_eq!(routes[1].0.id, found[0].id);
        assert_eq!(routes[2].0.id, found[1].id);
        assert_eq!(routes[1].1.model.set.parts[0].path, found[0].path);
        assert_eq!(routes[2].1.model.set.parts[0].path, found[1].path);
        assert_eq!(routes[2].1.model.set.parts[1], routes[0].1.model.set.parts[1]);
        assert_ne!(routes[1].1.model.set.id, routes[2].1.model.set.id);
        let set = ModelSet {
            id: format!("{}@base", found[0].id), family: found[0].family.clone(),
            parts: vec![art_engine_api::ModelPart { slot:"diffusion".into(), path:found[0].path.clone(), role:Role::Diffusion }],
        };
        verify(root.path(), &set).unwrap();
        let settings = crate::app::models_root(root.path());
        crate::engines::selection::set_selection(&settings, &found[0].id, "krea2-raw").unwrap();
        assert!(verify(root.path(), &set).is_err());
        assert_eq!(installed(root.path()).iter().find(|e| e.id == found[0].id).unwrap().family, "krea2-raw");
        crate::engines::selection::set_selection(&settings, &found[0].id, "auto").unwrap();
        verify(root.path(), &set).unwrap();
        std::fs::write(&found[0].path, b"replaced").unwrap();
        assert!(verify(root.path(), &set).is_err());
        assert_eq!(installed(root.path()).len(), 1);
    }

    #[test]
    fn different_tensor_shapes_are_left_to_engine_but_truncated_headers_are_rejected() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("example-Q8_0.gguf");
        let safe = root.path().join("example.safetensors");
        std::fs::write(&safe, crate::assets::tests::tiny_safetensors(json!({}))).unwrap();
        let mut bytes = b"GGUF".to_vec();
        bytes.extend(3u32.to_le_bytes());
        bytes.extend(1u64.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.extend(1u64.to_le_bytes());
        bytes.push(b'w');
        bytes.extend(1u32.to_le_bytes());
        bytes.extend(1u64.to_le_bytes());
        bytes.extend(0u32.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.resize(68, 0);
        std::fs::write(&path, &bytes).unwrap();
        assert!(readable(&safe).is_some());
        assert_eq!(readable(&path), readable(&safe));
        bytes[37] = 4;
        std::fs::write(&path, &bytes).unwrap();
        assert!(readable(&path).is_some());
        std::fs::write(&path, &bytes[..35]).unwrap();
        assert!(readable(&path).is_none());
    }
}
