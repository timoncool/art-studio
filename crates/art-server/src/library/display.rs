//! The result viewer and the editable canvas open the same master at once.
//! Coalesce that conversion, but never reuse stale pixels for a replacement
//! at the same path. Export and original-file access bypass this hot slot.
use super::{files, io, Library, LibraryError};
use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

const MASTER_LIMIT: u64 = 12 << 20;
const PNG_LIMIT: usize = 24 << 20;

struct Entry {
    id: String,
    master: Vec<u8>,
    result: OnceLock<Result<Vec<u8>, LibraryError>>,
}

#[derive(Default)]
struct DisplaySlot(Mutex<Option<Arc<Entry>>>);

impl DisplaySlot {
    fn read(
        &self,
        id: &str,
        master: Vec<u8>,
        convert: impl FnOnce(&[u8]) -> Result<Vec<u8>, LibraryError>,
    ) -> Result<Vec<u8>, LibraryError> {
        let entry = {
            let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if slot.as_ref().is_none_or(|e| e.id != id || e.master != master) {
                *slot = Some(Arc::new(Entry {
                    id: id.to_owned(),
                    master,
                    result: OnceLock::new(),
                }));
            }
            Arc::clone(slot.as_ref().unwrap())
        };
        // Never block the next work or an unrelated window on this decoder.
        let png = entry.result.get_or_init(|| convert(&entry.master));
        if !matches!(png, Ok(bytes) if bytes.len() <= PNG_LIMIT) {
            let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if slot.as_ref().is_some_and(|e| Arc::ptr_eq(&entry, e)) {
                *slot = None;
            }
        }
        png.clone()
    }
}

impl Library {
    pub(crate) fn png_for_display(path: &Path, id: &str) -> Result<Vec<u8>, LibraryError> {
        static HOT: DisplaySlot = DisplaySlot(Mutex::new(None));
        let file = std::fs::File::open(path).map_err(|e| io(path, e))?;
        if file.metadata().map_err(|e| io(path, e))?.len() > MASTER_LIMIT {
            return Self::png_for_archive(path, id);
        }
        let mut master = Vec::new();
        file.take(MASTER_LIMIT + 1).read_to_end(&mut master).map_err(|e| io(path, e))?;
        if master.len() as u64 > MASTER_LIMIT {
            return Self::png_for_archive(path, id);
        }
        HOT.read(id, master, |bytes| {
            let (pixels, text, recipe) = art_media::read_master(Cursor::new(bytes), Some(id))
                .map_err(LibraryError::NotPicture)?;
            files::encode_png(&pixels, &text, &recipe)
        })
    }
}

#[test]
fn only_the_same_work_and_bytes_share_a_successful_decode() {
    let slot = DisplaySlot::default();
    let calls = std::sync::atomic::AtomicU32::new(0);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                assert_eq!(slot.read("a", vec![1], |_| {
                    calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    Ok(vec![2])
                }).unwrap(), [2]);
            });
        }
    });
    assert_eq!(calls.into_inner(), 1);
    assert_eq!(slot.read("a", vec![0], |_| Ok(vec![3])).unwrap(), [3]);
    assert!(slot.read("b", vec![0], |_| Err(LibraryError::NotPicture("invalid".into()))).is_err());
    assert_eq!(slot.read("b", vec![0], |_| Ok(vec![4])).unwrap(), [4]);
}
