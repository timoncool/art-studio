//! One text model generation and its prompt vectors share a lifetime. In-flight
//! scans may finish on an old generation but cannot insert into the new cache.
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};

use crate::{DetectorError, TextEncoder};

pub const FILES: [&str; 3] = ["mobileclip2_s2_text.onnx", "vocab.json", "merges.txt"];
const FOLDERS: usize = 2;
const PROMPTS: usize = 4096;
type Stamp = [crate::ModelStamp; FILES.len()];
type Key = [u8; 32];
type Registry = Mutex<VecDeque<Arc<Snapshot>>>;

pub(super) struct Snapshot {
    dir: PathBuf,
    stamp: Stamp,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    encoder: Option<TextEncoder>,
    vectors: HashMap<Key, Vec<f32>>,
    fifo: VecDeque<Key>,
}

impl State {
    fn get_or_encode(
        &mut self,
        text: &str,
        encode: impl FnOnce(&mut Option<TextEncoder>) -> Result<Vec<f32>, DetectorError>,
    ) -> Result<Vec<f32>, DetectorError> {
        // Cap key storage independently of arbitrary search query lengths.
        let key: Key = Sha256::digest(text.as_bytes()).into();
        if let Some(vector) = self.vectors.get(&key) {
            return Ok(vector.clone());
        }
        let vector = encode(&mut self.encoder)?;
        if self.fifo.len() == PROMPTS {
            if let Some(old) = self.fifo.pop_front() {
                self.vectors.remove(&old);
            }
        }
        self.fifo.push_back(key);
        self.vectors.insert(key, vector.clone());
        Ok(vector)
    }
}

impl Snapshot {
    pub(super) fn embed(&self, text: &str) -> Result<Vec<f32>, DetectorError> {
        let mut state = self.state.lock().map_err(|_| DetectorError::Failed("text cache lock".into()))?;
        state.get_or_encode(text, |slot| {
            if slot.is_none() {
                let encoder = TextEncoder::open(&self.dir)?;
                // A replacing installer must not put a new tokenizer or model into an old generation.
                if stamp(&self.dir)? != self.stamp {
                    return Err(DetectorError::Unavailable("text components changed while loading".into()));
                }
                *slot = Some(encoder);
            }
            slot.as_ref().ok_or_else(|| DetectorError::Failed("text encoder".into()))?.embed(text)
        })
    }
}

fn stamp(dir: &Path) -> Result<Stamp, DetectorError> {
    let read = |name: &str| crate::input_stamp(&dir.join(name))
        .map_err(|_| DetectorError::Unavailable(name.into()));
    let [graph, vocab, merges] = FILES;
    Ok([read(graph)?, read(vocab)?, read(merges)?])
}

pub(super) fn snapshot(dir: &Path) -> Result<Arc<Snapshot>, DetectorError> {
    static CACHE: Registry = Mutex::new(VecDeque::new());
    resolve(&CACHE, dir)
}

fn resolve(cache: &Registry, dir: &Path) -> Result<Arc<Snapshot>, DetectorError> {
    // Serialize only metadata and directory selection, never ORT open, Run or session destruction.
    let mut registry = cache.lock().map_err(|_| DetectorError::Failed("text registry lock".into()))?;
    let previous = registry.iter().position(|entry| entry.dir == dir).and_then(|i| registry.remove(i));
    let current = match stamp(dir) {
        Ok(stamp) => stamp,
        Err(error) => {
            drop(registry);
            return Err(error);
        }
    };
    let generation = match &previous {
        Some(entry) if entry.stamp == current => Arc::clone(entry),
        _ => Arc::new(Snapshot { dir: dir.into(), stamp: current, state: Mutex::default() }),
    };
    let retired = if registry.len() == FOLDERS { registry.pop_front() } else { None };
    registry.push_back(Arc::clone(&generation));
    drop(registry);
    drop(retired);
    Ok(generation)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_changed_component_owns_a_new_prompt_cache_and_missing_files_fail_closed() {
        let root = std::env::temp_dir().join(format!("art-detector-text-{}", std::process::id()));
        let cache = Registry::default();
        std::fs::create_dir(&root).unwrap();
        for name in FILES {
            std::fs::write(root.join(name), b"test").unwrap();
        }
        let mut generation = resolve(&cache, &root).unwrap();
        for name in FILES {
            assert!(Arc::ptr_eq(&generation, &resolve(&cache, &root).unwrap()));
            let path = root.join(name);
            let modified = path.metadata().unwrap().modified().unwrap();
            let replacement = root.join("replacement");
            std::fs::write(&replacement, b"edit").unwrap();
            std::fs::File::options().write(true).open(&replacement).unwrap().set_modified(modified).unwrap();
            std::fs::rename(&replacement, &path).unwrap();
            assert_eq!(path.metadata().unwrap().modified().unwrap(), modified);
            assert_eq!(path.metadata().unwrap().len(), 4);
            let new = resolve(&cache, &root).unwrap();
            assert!(!Arc::ptr_eq(&generation, &new));
            generation.state.lock().unwrap().get_or_encode("late", |_| Ok(vec![1.0])).unwrap();
            assert!(new.state.lock().unwrap().vectors.is_empty());
            generation = new;
        }
        std::fs::remove_file(root.join("vocab.json")).unwrap();
        assert!(matches!(resolve(&cache, &root), Err(DetectorError::Unavailable(_))));
        assert!(cache.lock().unwrap().is_empty());
        for index in 0..=FOLDERS {
            let dir = root.join(index.to_string());
            std::fs::create_dir(&dir).unwrap();
            for name in FILES {
                std::fs::write(dir.join(name), b"test").unwrap();
            }
            resolve(&cache, &dir).unwrap();
        }
        assert_eq!(cache.lock().unwrap().len(), FOLDERS);
        assert!(cache.lock().unwrap().iter().all(|entry| entry.dir != root.join("0")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn prompt_cache_reuses_hits_and_bounds_successful_entries_only() {
        let mut state = State::default();
        assert!(state.get_or_encode("0", |_| Err(DetectorError::Failed("test".into()))).is_err());
        for i in 0..PROMPTS {
            state.get_or_encode(&i.to_string(), |_| Ok(vec![i as f32])).unwrap();
        }
        assert_eq!(state.get_or_encode("0", |_| panic!("re-encoded")).unwrap(), [0.0]);
        state.get_or_encode("extra", |_| Ok(vec![2.0])).unwrap();
        assert_eq!(state.get_or_encode("0", |_| Ok(vec![3.0])).unwrap(), [3.0]);
        assert_eq!(state.vectors.len(), PROMPTS);
        assert_eq!(state.fifo.len(), PROMPTS);
    }
}
