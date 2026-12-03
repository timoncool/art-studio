use std::fs::{self, Metadata, OpenOptions};
use std::io::{Cursor, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use super::{Library, LibraryError, ThumbPrune, io};
use crate::platform::workspace::is_pid;

#[cfg(test)]
mod tests;

const THUMB_WIDTHS: [u32; 4] = [192, 384, 768, 1536];
const THUMB_RETENTION: Duration = Duration::from_secs(30 * 24 * 60 * 60);

impl Library {
    // Cache operations take this lock before looking up or removing a work in the index.
    pub(super) fn lock_thumbs(&self) -> Result<MutexGuard<'_, ()>, LibraryError> {
        self.thumb_lock.lock().map_err(|error| io(&self.data, error))
    }

    pub(crate) fn thumb(&self, id: &str, width: u32) -> Result<PathBuf, LibraryError> {
        self.thumb_with_snapshot_hook(id, width, || {})
    }

    fn thumb_with_snapshot_hook(
        &self,
        id: &str,
        width: u32,
        after_snapshot: impl FnOnce(),
    ) -> Result<PathBuf, LibraryError> {
        let _guard = self.lock_thumbs()?;
        let source = self.image(id)?;
        if !is_pid(id) {
            return Err(io(&source, "invalid work id for thumbnail cache"));
        }
        let width = THUMB_WIDTHS.into_iter().find(|kept| *kept >= width)
            .unwrap_or(THUMB_WIDTHS[THUMB_WIDTHS.len() - 1]);
        let (length, modified) = source_signature(&source)?;
        let source_bytes = fs::read(&source).map_err(|error| io(&source, error))?;
        let name = thumb_name(id, width, &source, length, modified, &source_bytes);
        after_snapshot();
        let validate_source = || {
            if source_signature(&source)? != (length, modified)
                || fs::read(&source).map_err(|error| io(&source, error))? != source_bytes
            {
                return Err(io(&source, "source changed while making a thumbnail"));
            }
            Ok(())
        };
        let dir = self.data.join("cache").join("thumbs");
        let path = dir.join(name);
        if self.thumb_dir_exists(&dir)? && touch_thumb(&path, &validate_source)? {
            return Ok(path);
        }

        let full = image::load_from_memory(&source_bytes)
            .map_err(|error| LibraryError::Image(format!("{}: {error}", source.display())))?;
        let small = if full.width() > width { full.thumbnail(width, u32::MAX) } else { full };
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(small.into_rgb8())
            .write_to(&mut bytes, image::ImageFormat::WebP)
            .map_err(|error| LibraryError::Image(error.to_string()))?;
        validate_source()?;
        fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
        crate::platform::fs::write_atomic(&path, bytes.get_ref()).map_err(LibraryError::Io)?;
        Ok(path)
    }

    #[cfg_attr(not(test), allow(dead_code, reason = "maintenance is not wired yet"))]
    pub(crate) fn prune_thumbs(&self) -> Result<ThumbPrune, LibraryError> {
        let guard = self.lock_thumbs()?;
        self.sweep_thumbs(&guard, None, Some(SystemTime::now() - THUMB_RETENTION))
    }

    pub(super) fn remove_thumbs(&self, guard: &MutexGuard<'_, ()>, id: &str) -> Result<(), LibraryError> {
        self.sweep_thumbs(guard, Some(id), None)?;
        Ok(())
    }

    fn sweep_thumbs(
        &self,
        _guard: &MutexGuard<'_, ()>,
        only_id: Option<&str>,
        cutoff: Option<SystemTime>,
    ) -> Result<ThumbPrune, LibraryError> {
        let dir = self.data.join("cache").join("thumbs");
        let mut stats = ThumbPrune::default();
        if !self.thumb_dir_exists(&dir)? {
            return Ok(stats);
        }
        for entry in fs::read_dir(&dir).map_err(|error| io(&dir, error))? {
            let entry = entry.map_err(|error| io(&dir, error))?;
            let name = entry.file_name();
            let Some(owner) = name.to_str().and_then(thumb_owner) else { continue };
            if only_id.is_some_and(|id| id != owner) {
                continue;
            }
            let path = entry.path();
            // Read the current age under the hit lock, not from the directory listing.
            let Some(metadata) = cache_metadata(&path)? else { continue };
            if !metadata.is_file() || is_link(&metadata) {
                continue;
            }
            if let Some(cutoff) = cutoff {
                if metadata.modified().map_err(|error| io(&path, error))? >= cutoff {
                    continue;
                }
            }
            fs::remove_file(&path).map_err(|error| io(&path, error))?;
            stats.removed += 1;
            stats.bytes += metadata.len();
        }
        Ok(stats)
    }

    fn thumb_dir_exists(&self, dir: &Path) -> Result<bool, LibraryError> {
        let cache = self.data.join("cache");
        for path in [self.data.as_path(), &cache, dir] {
            let Some(metadata) = cache_metadata(path)? else { return Ok(false) };
            if !metadata.is_dir() || is_link(&metadata) {
                return Err(io(path, "not a thumbnail cache directory"));
            }
        }
        Ok(true)
    }
}

fn source_signature(path: &Path) -> Result<(u64, SystemTime), LibraryError> {
    let metadata = fs::metadata(path).map_err(|error| io(path, error))?;
    let modified = metadata.modified().map_err(|error| io(path, error))?;
    Ok((metadata.len(), modified))
}

fn thumb_name(id: &str, width: u32, source: &Path, length: u64, modified: SystemTime, bytes: &[u8]) -> String {
    let nanos = match modified.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_nanos() as i128,
        Err(before) => -(before.duration().as_nanos() as i128),
    };
    let mut digest = Sha256::new();
    digest.update(width.to_le_bytes());
    digest.update(length.to_le_bytes());
    digest.update(nanos.to_le_bytes());
    digest.update(Sha256::digest(bytes));
    digest.update(id.as_bytes());
    digest.update([0]);
    digest.update(source.as_os_str().as_encoded_bytes());
    let digest: String = digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{id}-{width}-{digest}.webp")
}

fn thumb_owner(name: &str) -> Option<&str> {
    let mut fields = name.strip_suffix(".webp")?.split('-');
    let id = fields.next()?;
    let width = fields.next()?;
    if !is_pid(id) || width.starts_with('0') || width.starts_with('+')
        || !THUMB_WIDTHS.contains(&width.parse().ok()?)
    {
        return None;
    }
    if let Some(digest) = fields.next() {
        if digest.len() != 64 || !digest.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
            return None;
        }
    }
    fields.next().is_none().then_some(id)
}

fn cache_metadata(path: &Path) -> Result<Option<Metadata>, LibraryError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io(path, error)),
    }
}

#[cfg(windows)]
fn is_link(metadata: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link(metadata: &Metadata) -> bool {
    metadata.file_type().is_symlink()
}

fn touch_thumb(
    path: &Path,
    validate_source: impl FnOnce() -> Result<(), LibraryError>,
) -> Result<bool, LibraryError> {
    let Some(metadata) = cache_metadata(path)? else { return Ok(false) };
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io(path, "not a regular thumbnail cache file"));
    }
    let mut options = OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|error| io(path, error))?;
    let metadata = file.metadata().map_err(|error| io(path, error))?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io(path, "not a regular thumbnail cache file"));
    }
    validate_source()?;
    file.set_modified(SystemTime::now()).map_err(|error| io(path, error))?;
    Ok(true)
}
