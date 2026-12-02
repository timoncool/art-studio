use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{Cursor, ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, Weak},
};

use super::{Embedding, VisionError};

const MAX_ENTRIES: usize = 8;
const MAX_ENCODING_BYTES: usize = 64 * 1024 * 1024;
const MAX_DEPTH_BYTES: usize = 40 * 1024 * 1024;
type Key = blake3::Hash;
type Encoded = Result<Arc<Embedding>, VisionError>;

#[derive(Default)]
struct Flight {
    result: Mutex<Option<Encoded>>,
    ready: Condvar,
}

impl Flight {
    fn wait(&self) -> Encoded {
        let poisoned = |_| VisionError::failed("image encode");
        let result = self.result.lock().map_err(poisoned)?;
        let result = self.ready.wait_while(result, |result| result.is_none()).map_err(poisoned)?;
        result.as_ref().ok_or_else(|| VisionError::failed("image encode"))?.clone()
    }
}

#[derive(Default)]
struct EncodingTable {
    recent: VecDeque<(Key, Arc<Embedding>)>,
    active: HashMap<Key, Arc<Flight>>,
    bytes: usize,
}

#[derive(Default)]
pub(super) struct Encodings(Mutex<EncodingTable>);

impl Encodings {
    pub(super) fn get(&self, key: Key, encode: impl FnOnce() -> Result<Embedding, VisionError>) -> Encoded {
        let flight = {
            let mut table = self.0.lock().map_err(|_| VisionError::failed("encoding cache"))?;
            if let Some(position) = table.recent.iter().position(|(cached, _)| *cached == key) {
                let entry = table.recent.remove(position).ok_or_else(|| VisionError::failed("encoding cache"))?;
                let encoding = entry.1.clone();
                table.recent.push_back(entry);
                return Ok(encoding);
            }
            if let Some(flight) = table.active.get(&key).cloned() {
                drop(table);
                return flight.wait();
            }
            let flight = Arc::new(Flight::default());
            table.active.insert(key, flight.clone());
            flight
        };
        // Even a panicking adapter must publish a terminal result to callers in this flight.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(encode))
            .map_err(|_| VisionError::failed("image encode"))
            .and_then(|result| result)
            .map(Arc::new);
        let mut table = self.0.lock().map_err(|_| VisionError::failed("encoding cache"));
        let result = match &mut table {
            Ok(table) => {
                if let Ok(embedding) = &result {
                    let bytes = std::mem::size_of_val(embedding.values.as_ref());
                    if bytes <= MAX_ENCODING_BYTES {
                        table.recent.push_back((key, embedding.clone()));
                        table.bytes += bytes;
                        while table.recent.len() > MAX_ENTRIES || table.bytes > MAX_ENCODING_BYTES {
                            let (_, oldest) = table.recent.pop_front().expect("a full cache has entries");
                            table.bytes -= std::mem::size_of_val(oldest.values.as_ref());
                        }
                    }
                }
                result
            }
            Err(error) => Err(error.clone()),
        };
        *flight.result.lock().map_err(|_| VisionError::failed("image encode"))? = Some(result.clone());
        flight.ready.notify_all();
        if let Ok(mut table) = table {
            table.active.remove(&key);
        }
        result
    }
}

pub(super) fn key(source: blake3::Hash, backend: &str) -> Key {
    blake3::Hasher::new().update(source.as_bytes()).update(backend.as_bytes()).finalize()
}

#[derive(Default)]
pub(super) struct DepthCache(Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>);

impl DepthCache {
    pub(super) fn get(
        &self, project: &Path, key: Key, size: (u32, u32), render: impl FnOnce() -> Result<Vec<u8>, VisionError>,
    ) -> Result<(Vec<u8>, bool), VisionError> {
        let project = fs::canonicalize(project).map_err(|_| VisionError::failed("depth cache project directory"))?;
        let directory = project.join("vision");
        let filename = format!("depth-v1-{}.png", key.to_hex());
        let path = directory.join(&filename);
        let gate = {
            let mut active = self.0.lock().map_err(|_| VisionError::failed("depth cache lock"))?;
            active.retain(|_, gate| gate.strong_count() > 0);
            if let Some(gate) = active.get(&path).and_then(Weak::upgrade) {
                gate
            } else {
                let gate = Arc::new(Mutex::new(()));
                active.insert(path.clone(), Arc::downgrade(&gate));
                gate
            }
        };
        let _guard = gate.lock().map_err(|_| VisionError::failed("depth cache lock"))?;
        if let Some(directory) = checked_cache_node(&directory, true, "depth cache directory")? {
            if let Some(path) = checked_cache_node(&directory.join(&filename), false, "depth cache entry")? {
                let file = fs::File::open(&path).map_err(|_| VisionError::failed("depth cache read"))?;
                let mut bytes = Vec::new();
                file.take((MAX_DEPTH_BYTES + 1) as u64).read_to_end(&mut bytes)
                    .map_err(|_| VisionError::failed("depth cache read"))?;
                validate_depth_png(&bytes, size)?;
                return Ok((bytes, true));
            }
        }

        let bytes = render()?;
        // Rendering can outlast the checked location; revalidate before creating or staging anything.
        if checked_cache_node(&project, true, "depth cache project directory")?.as_deref() != Some(project.as_path()) {
            return Err(VisionError::failed("depth cache project directory"));
        }
        let directory = match checked_cache_node(&directory, true, "depth cache directory")? {
            Some(directory) => directory,
            None => {
                match fs::create_dir(&directory) {
                    Ok(()) => {}
                    Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(VisionError::failed("depth cache directory")),
                }
                checked_cache_node(&directory, true, "depth cache directory")?
                    .ok_or_else(|| VisionError::failed("depth cache directory"))?
            }
        };
        let path = directory.join(filename);
        checked_cache_node(&path, false, "depth cache entry")?;
        crate::platform::fs::write_atomic(&path, &bytes).map_err(|_| VisionError::failed("depth cache write"))?;
        Ok((bytes, false))
    }
}

fn checked_cache_node(path: &Path, directory: bool, stage: &'static str) -> Result<Option<PathBuf>, VisionError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(VisionError::failed(stage)),
    };
    let expected_kind = if directory { metadata.is_dir() } else { metadata.is_file() };
    // On Windows, is_symlink covers name-surrogate tags, not cloud placeholders.
    if !expected_kind || metadata.file_type().is_symlink() {
        return Err(VisionError::failed(stage));
    }
    let resolved = fs::canonicalize(path).map_err(|_| VisionError::failed(stage))?;
    let same_name = match (path.file_name(), resolved.file_name()) {
        (Some(requested), Some(actual)) if cfg!(windows) => requested.eq_ignore_ascii_case(actual),
        (requested, actual) => requested == actual,
    };
    if resolved.parent() != path.parent() || !same_name {
        return Err(VisionError::failed(stage));
    }
    Ok(Some(resolved))
}

fn validate_depth_png(bytes: &[u8], size: (u32, u32)) -> Result<(), VisionError> {
    let corrupt = || VisionError::failed("depth cache PNG");
    if bytes.len() > MAX_DEPTH_BYTES {
        return Err(corrupt());
    }
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().map_err(|_| corrupt())?;
    let info = reader.info();
    if (info.width, info.height) != size || info.color_type != png::ColorType::Grayscale
        || info.bit_depth != png::BitDepth::Sixteen || info.animation_control.is_some()
    {
        return Err(corrupt());
    }
    let mut decoded = vec![0; reader.output_buffer_size().ok_or_else(corrupt)?];
    reader.next_frame(&mut decoded).map_err(|_| corrupt())?;
    reader.finish().map_err(|_| corrupt())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn depth_cache_uses_the_resolved_project_path_for_its_active_lock() {
        let root = tempfile::tempdir().unwrap();
        let subdir = root.path().join("subdir");
        fs::create_dir(&subdir).unwrap();
        let alias = subdir.join("..");
        let resolved = fs::canonicalize(root.path()).unwrap().join("vision");
        let cache = DepthCache::default();
        let key = blake3::hash(b"source and model");
        let result = cache.get(&alias, key, (1, 1), || {
            let active = cache.0.lock().unwrap();
            let expected = resolved.join(format!("depth-v1-{}.png", key.to_hex()));
            assert!(active.contains_key(&expected));
            Err(VisionError::failed("test render"))
        });
        assert_eq!(result.unwrap_err().code, "vision_failed");
    }
}
