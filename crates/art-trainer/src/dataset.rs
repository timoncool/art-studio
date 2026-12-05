use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};

use image::{ImageError, ImageFormat, ImageReader};
use crate::TrainerError;

const MAX_IMAGE_EDGE: u32 = 16_384;
const MAX_JPEG_BYTES: u64 = 64 * 1024 * 1024;
const MAX_CAPTION_BYTES: usize = 4 * 1024;
const MAX_SIDECAR_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Dataset {
    pub samples: Vec<Sample>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sample {
    pub image: PathBuf,
    pub width: u32,
    pub height: u32,
    pub caption: Option<String>,
}

pub fn scan_dataset(root: &Path) -> Result<Dataset, TrainerError> {
    let (directory, _pinned) = pin_caption_root(root)?;
    let mut names = fs::read_dir(&directory)
        .and_then(|entries| {
            entries
                .map(|entry| entry.map(|entry| entry.file_name()))
                .collect::<io::Result<Vec<_>>>()
        })
        .map_err(|error| TrainerError::io("list dataset", root, error))?;
    names.sort_unstable();

    let mut samples = Vec::new();
    let mut stems = HashSet::new();
    for name in names {
        let image = PathBuf::from(name);
        let path = directory.join(&image);
        let file_type = fs::symlink_metadata(&path)
            .map_err(|error| TrainerError::io("inspect dataset entry", &path, error))?
            .file_type();
        if file_type.is_symlink() {
            return Err(invalid_dataset(&path, "symbolic links are not allowed"));
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(format) = image_format(&image) else {
            continue;
        };
        if !stems.insert(image_stem(&path)?) {
            return Err(invalid_dataset(
                &path,
                "another image has the same case-insensitive stem",
            ));
        }
        let (width, height) = image_dimensions(&path, format)?;
        let caption = read_caption(&path.with_extension("txt"))?;
        samples.push(Sample {
            image,
            width,
            height,
            caption,
        });
    }

    if samples.is_empty() {
        return Err(invalid_dataset(root, "no supported images"));
    }
    Ok(Dataset { samples })
}

pub fn validate_caption(text: &str) -> Result<String, TrainerError> {
    validate_caption_at(text, None)
}

pub fn write_caption(root: &Path, image_name: &Path, caption: &str) -> Result<(), TrainerError> {
    if image_name.file_name() != Some(image_name.as_os_str()) {
        return Err(invalid_dataset(image_name, "expected a single image filename"));
    }
    #[cfg(windows)]
    if image_name.as_os_str().as_encoded_bytes().contains(&b':') {
        return Err(invalid_dataset(
            image_name,
            "alternate data streams are not image filenames",
        ));
    }

    let (root, _pinned) = pin_caption_root(root)?;
    write_caption_in(&root, image_name, caption)
}

fn write_caption_in(root: &Path, image_name: &Path, caption: &str) -> Result<(), TrainerError> {
    let image = root.join(image_name);
    let format = image_format(image_name)
        .ok_or_else(|| invalid_dataset(&image, "unsupported image extension"))?;
    let image_type = fs::symlink_metadata(&image)
        .map_err(|error| TrainerError::io("inspect selected image", &image, error))?
        .file_type();
    if !image_type.is_file() {
        return Err(invalid_dataset(
            &image,
            "selected image must be a regular file, not a link",
        ));
    }
    image_dimensions(&image, format)?;

    let sidecar = image.with_extension("txt");
    let caption = validate_caption_at(caption, Some(&sidecar))?;
    publish_caption(root, &sidecar, caption.as_bytes(), || {
        ensure_unique_caption_target(root, image_name)?;
        Ok(caption_entry(&sidecar)?.map(|(_, path)| path))
    })
}

#[cfg(windows)]
fn publish_caption(
    root: &Path,
    sidecar: &Path,
    bytes: &[u8],
    existing_caption: impl FnOnce() -> Result<Option<PathBuf>, TrainerError>,
) -> Result<(), TrainerError> {
    use std::os::windows::fs::OpenOptionsExt;

    const GENERIC_WRITE: u32 = 0x4000_0000;
    const DELETE: u32 = 0x0001_0000;
    const FILE_DISPOSITION_INFO: i32 = 4;

    let mut staged = tempfile::Builder::new()
        .disable_cleanup(true)
        .make_in(root, |path| {
            File::options()
                .write(true)
                .create_new(true)
                .access_mode(GENERIC_WRITE | DELETE)
                .share_mode(0)
                .open(path)
        })
        .map_err(|error| TrainerError::io("create temporary caption", sidecar, error))?;
    let result = (|| {
        staged
            .write_all(bytes)
            .and_then(|()| staged.as_file().sync_all())
            .map_err(|error| TrainerError::io("write temporary caption", sidecar, error))?;
        let existing = existing_caption()?;
        rename_open_file(
            staged.as_file(),
            existing.as_deref().unwrap_or(sidecar),
            existing.is_some(),
        )
        .map_err(|error| TrainerError::io("publish caption", sidecar, error))
    })();
    if let Err(cause) = result {
        let delete = 1u8;
        if let Err(cleanup) = set_file_information(
            staged.as_file(),
            FILE_DISPOSITION_INFO,
            &delete,
            size_of::<u8>() as u32,
        ) {
            return Err(TrainerError::io(
                "discard unpublished caption",
                sidecar,
                io::Error::new(cleanup.kind(), format!("{cause}; cleanup failed: {cleanup}")),
            ));
        }
        return Err(cause);
    }
    Ok(())
}

#[cfg(windows)]
fn rename_open_file(file: &File, destination: &Path, replace: bool) -> io::Result<()> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    const FILE_RENAME_INFO: i32 = 3;
    #[repr(C)]
    struct RenameInfo {
        replace_if_exists: u32,
        root_directory: *mut c_void,
        file_name_length: u32,
        file_name: [u16; 32_768],
    }
    let mut info = RenameInfo {
        replace_if_exists: u32::from(replace),
        root_directory: std::ptr::null_mut(),
        file_name_length: 0,
        file_name: [0; 32_768],
    };
    let mut length = 0;
    for unit in destination.as_os_str().encode_wide().chain([0]) {
        let slot = info.file_name.get_mut(length).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "caption destination exceeds the Windows path limit",
            )
        })?;
        *slot = unit;
        length += 1;
    }
    info.file_name_length = ((length - 1) * size_of::<u16>()) as u32;
    let size = std::mem::offset_of!(RenameInfo, file_name) + length * size_of::<u16>();
    set_file_information(file, FILE_RENAME_INFO, &info, size as u32)
}

#[cfg(windows)]
fn set_file_information<T>(file: &File, class: i32, info: &T, size: u32) -> io::Result<()> {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetFileInformationByHandle(
            handle: *mut c_void,
            class: i32,
            info: *const c_void,
            size: u32,
        ) -> i32;
    }
    assert!(size as usize <= size_of::<T>());
    // The caller supplies the matching Win32 structure, including the initialized name tail.
    let success = unsafe {
        SetFileInformationByHandle(file.as_raw_handle(), class, std::ptr::from_ref(info).cast(), size)
    };
    if success == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
struct EmptyStagingDirectory {
    path: PathBuf,
    identity: Option<(u64, u64)>,
}

#[cfg(target_os = "linux")]
impl Drop for EmptyStagingDirectory {
    fn drop(&mut self) {
        use std::os::unix::fs::MetadataExt;

        if let Ok(metadata) = fs::symlink_metadata(&self.path) {
            if metadata.is_dir() && Some((metadata.dev(), metadata.ino())) == self.identity {
                // The name can be replaced after this check; only an empty directory may be removed.
                drop(fs::remove_dir(&self.path));
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn publish_caption(
    root: &Path,
    sidecar: &Path,
    bytes: &[u8],
    existing_caption: impl FnOnce() -> Result<Option<PathBuf>, TrainerError>,
) -> Result<(), TrainerError> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    unsafe extern "C" {
        fn geteuid() -> u32;
    }
    let path = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(root)
        .map_err(|error| TrainerError::io("create private caption staging", sidecar, error))?
        .keep();
    let mut private = EmptyStagingDirectory { path, identity: None };
    let (directory, handle) = pin_caption_root(&private.path)?;
    let metadata = handle
        .metadata()
        .map_err(|error| TrainerError::io("inspect private caption staging", sidecar, error))?;
    // geteuid has no arguments and only reads the current process credentials.
    if metadata.uid() != unsafe { geteuid() } || metadata.mode() & 0o077 != 0 {
        return Err(invalid_dataset(&private.path, "caption staging directory is not private"));
    }
    private.identity = Some((metadata.dev(), metadata.ino()));
    let mut staged = tempfile::NamedTempFile::new_in(directory)
        .map_err(|error| TrainerError::io("create temporary caption", sidecar, error))?;
    staged
        .write_all(bytes)
        .and_then(|()| staged.as_file().sync_all())
        .map_err(|error| TrainerError::io("write temporary caption", sidecar, error))?;
    let published = match existing_caption()? {
        Some(existing) => staged.persist(existing),
        None => staged.persist_noclobber(sidecar),
    };
    published.map_err(|error| TrainerError::io("publish caption", sidecar, error.error))?;
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn publish_caption(
    _root: &Path,
    _sidecar: &Path,
    _bytes: &[u8],
    _existing_caption: impl FnOnce() -> Result<Option<PathBuf>, TrainerError>,
) -> Result<(), TrainerError> {
    unreachable!("no dataset directory can be pinned on this platform")
}

fn ensure_unique_caption_target(root: &Path, image: &Path) -> Result<(), TrainerError> {
    let stem = image_stem(image)?;
    let entries = fs::read_dir(root).map_err(|error| TrainerError::io("list dataset", root, error))?;
    let mut found = false;
    for entry in entries {
        let entry = entry.map_err(|error| TrainerError::io("list dataset", root, error))?;
        let name = entry.file_name();
        let name = Path::new(&name);
        if image_format(name).is_none() || image_stem(name)? != stem {
            continue;
        }

        let file_type = entry
            .file_type()
            .map_err(|error| TrainerError::io("inspect dataset entry", &entry.path(), error))?;
        if name == image && file_type.is_file() {
            found = true;
        } else if file_type.is_file() || file_type.is_symlink() {
            return Err(invalid_dataset(
                &entry.path(),
                format!("conflicts with the caption stem of {}", image.display()),
            ));
        }
    }
    if !found {
        return Err(invalid_dataset(
            &root.join(image),
            "selected image must match a regular dataset filename exactly",
        ));
    }
    Ok(())
}

fn invalid_dataset(path: &Path, reason: impl Into<String>) -> TrainerError {
    TrainerError::InvalidDataset {
        path: path.to_owned(),
        reason: reason.into(),
    }
}

#[cfg(target_os = "linux")]
fn pin_caption_root(root: &Path) -> Result<(PathBuf, File), TrainerError> {
    use std::os::fd::AsRawFd;

    // A trailing slash or dot must not make the open follow the final link.
    let directory: PathBuf = root.components().collect();
    let handle = no_follow_options()
        .open(directory)
        .map_err(|error| TrainerError::io("open dataset root", root, error))?;
    let opened = handle
        .metadata()
        .map_err(|error| TrainerError::io("inspect opened dataset root", root, error))?;
    if !opened.is_dir() {
        return Err(invalid_dataset(root, "dataset root must be a directory"));
    }
    // Children of this procfs entry resolve through the open directory, not its original name.
    let anchored = PathBuf::from("/proc/self/fd").join(handle.as_raw_fd().to_string());
    Ok((anchored, handle))
}

#[cfg(windows)]
fn pin_caption_root(root: &Path) -> Result<(PathBuf, Vec<File>), TrainerError> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_TRAVERSE: u32 = 0x0000_0020;
    const FILE_READ_ATTRIBUTES: u32 = 0x0000_0080;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

    let absolute = std::path::absolute(root)
        .map_err(|error| TrainerError::io("resolve dataset root", root, error))?;
    let resolve = |path: &Path| {
        fs::canonicalize(path)
            .map_err(|error| TrainerError::io("resolve dataset directory", path, error))
    };
    // Resolve the parent, not the root itself: the final component must not follow a junction.
    let anchored = match (absolute.parent(), absolute.file_name()) {
        (Some(parent), Some(name)) => resolve(parent)?.join(name),
        (None, _) => resolve(&absolute)?,
        _ => return Err(invalid_dataset(root, "expected a normalized dataset directory")),
    };

    // Pin every component of the verbatim path against replacement until publication finishes.
    let ancestors: Vec<_> = anchored.ancestors().collect();
    let mut handles = Vec::with_capacity(ancestors.len());
    for path in ancestors.into_iter().rev() {
        let handle = no_follow_options()
            .access_mode(FILE_TRAVERSE | FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(path)
            .map_err(|error| TrainerError::io("pin dataset directory", path, error))?;
        let metadata = handle
            .metadata()
            .map_err(|error| TrainerError::io("inspect pinned dataset directory", path, error))?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid_dataset(path, "expected a directory, not a reparse point"));
        }
        handles.push(handle);
    }
    Ok((anchored, handles))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn pin_caption_root(root: &Path) -> Result<(PathBuf, File), TrainerError> {
    Err(TrainerError::io(
        "pin dataset directory",
        root,
        io::Error::new(io::ErrorKind::Unsupported, "directory-anchored dataset access"),
    ))
}

fn image_format(path: &Path) -> Option<ImageFormat> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "webp" => Some(ImageFormat::WebP),
        _ => None,
    }
}

fn image_stem(path: &Path) -> Result<Vec<u8>, TrainerError> {
    path.file_stem()
        .map(folded_stem)
        .ok_or_else(|| invalid_dataset(path, "image filename has no stem"))
}

fn folded_stem(stem: &OsStr) -> Vec<u8> {
    let mut folded = Vec::new();
    for chunk in stem.as_encoded_bytes().utf8_chunks() {
        let mut text = String::new();
        for ch in chunk.valid().chars() {
            // Default case matching keeps dotless i distinct and matches both sharp s forms to ss.
            match ch {
                'ı' => text.push(ch),
                'ẞ' => text.push_str("ss"),
                _ => text.extend(ch.to_uppercase().flat_map(char::to_lowercase)),
            }
        }
        folded.extend_from_slice(text.as_bytes());
        folded.extend_from_slice(chunk.invalid());
    }
    folded
}

fn image_dimensions(path: &Path, format: ImageFormat) -> Result<(u32, u32), TrainerError> {
    let file = open_regular(path).map_err(|error| TrainerError::io("open image", path, error))?;
    let mut file = BufReader::new(file);
    let reader = ImageReader::new(&mut file)
        .with_guessed_format()
        .map_err(|error| TrainerError::io("read image signature", path, error))?;
    if reader.format() != Some(format) {
        return Err(invalid_dataset(path, "image signature does not match its extension"));
    }
    let dimensions = if format == ImageFormat::Jpeg {
        // The JPEG decoder buffers all encoded bytes before reporting dimensions.
        let input = reader.into_inner();
        let oversized = || invalid_dataset(path, "encoded JPEG exceeds 64 MiB");
        let length = input
            .get_ref()
            .metadata()
            .map_err(|error| TrainerError::io("inspect JPEG size", path, error))?
            .len();
        if length > MAX_JPEG_BYTES {
            return Err(oversized());
        }
        let mut bytes = Vec::with_capacity(length as usize);
        input
            .take(MAX_JPEG_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| TrainerError::io("read JPEG", path, error))?;
        if bytes.len() as u64 > MAX_JPEG_BYTES {
            return Err(oversized());
        }
        ImageReader::with_format(Cursor::new(bytes), format).into_dimensions()
    } else {
        reader.into_dimensions()
    };
    let dimensions = dimensions.map_err(|error| match error {
        ImageError::IoError(source) if source.kind() != io::ErrorKind::UnexpectedEof => {
            TrainerError::io("read image dimensions", path, source)
        }
        _ => invalid_dataset(path, format!("cannot read {format:?} dimensions: {error}")),
    })?;
    let (width, height) = if format == ImageFormat::WebP && (dimensions.0 == 0 || dimensions.1 == 0) {
        correct_lossless_webp_dimensions(&mut file, path, dimensions)?
    } else {
        dimensions
    };
    if !(1..=MAX_IMAGE_EDGE).contains(&width) || !(1..=MAX_IMAGE_EDGE).contains(&height) {
        return Err(invalid_dataset(
            path,
            format!("image is {width}x{height}; each edge must be between 1 and {MAX_IMAGE_EDGE}"),
        ));
    }
    Ok((width, height))
}

fn correct_lossless_webp_dimensions(
    file: &mut BufReader<File>,
    path: &Path,
    wrapped: (u32, u32),
) -> Result<(u32, u32), TrainerError> {
    let invalid = || invalid_dataset(path, "invalid lossless WebP header");
    let mut header = [0; 25];
    file.rewind()
        .and_then(|()| file.read_exact(&mut header))
        .map_err(|error| {
            if error.kind() == io::ErrorKind::UnexpectedEof {
                invalid()
            } else {
                TrainerError::io("read lossless WebP header", path, error)
            }
        })?;
    if &header[..4] != b"RIFF" || &header[8..16] != b"WEBPVP8L" || header[20] != 0x2f {
        return Err(invalid());
    }
    let riff_bytes = u64::from(u32::from_le_bytes(header[4..8].try_into().unwrap()));
    let chunk_bytes = u64::from(u32::from_le_bytes(header[16..20].try_into().unwrap()));
    let file_bytes = file
        .get_ref()
        .metadata()
        .map_err(|error| TrainerError::io("inspect lossless WebP size", path, error))?
        .len();
    if chunk_bytes <= 5
        || 12 + chunk_bytes + (chunk_bytes % 2) > riff_bytes
        || 8 + riff_bytes > file_bytes
    {
        return Err(invalid());
    }

    // image-webp 0.2.4 masks after adding one, wrapping a maximum-size VP8L edge to zero.
    const EDGE_MASK: u32 = 0x3fff;
    let bits = u32::from_le_bytes(header[21..25].try_into().unwrap());
    let width = (bits & EDGE_MASK) + 1;
    let height = ((bits >> 14) & EDGE_MASK) + 1;
    if bits >> 29 != 0 || (width & EDGE_MASK, height & EDGE_MASK) != wrapped {
        return Err(invalid());
    }
    Ok((width, height))
}

fn read_caption(path: &Path) -> Result<Option<String>, TrainerError> {
    let Some((file, _)) = caption_entry(path)? else {
        return Ok(None);
    };

    let mut bytes = Vec::new();
    file.take(MAX_SIDECAR_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| TrainerError::io("read caption", path, error))?;
    if bytes.len() as u64 > MAX_SIDECAR_BYTES {
        return Err(invalid_caption(Some(path), "sidecar exceeds 64 KiB"));
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|error| invalid_caption(Some(path), format!("must be UTF-8: {error}")))?;
    validate_caption_at(text, Some(path)).map(Some)
}

fn caption_entry(path: &Path) -> Result<Option<(File, PathBuf)>, TrainerError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return Err(invalid_caption(
                Some(path),
                "sidecar must be a regular file, not a link",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(TrainerError::io("inspect caption", path, error)),
    }

    let file = open_regular(path).map_err(|error| TrainerError::io("open caption", path, error))?;
    #[cfg(windows)]
    {
        let resolved = resolved_file_path(&file)
            .map_err(|error| TrainerError::io("resolve caption", path, error))?;
        let parent = path
            .parent()
            .ok_or_else(|| invalid_caption(Some(path), "sidecar has no parent"))?;
        let directory = fs::canonicalize(parent)
            .map_err(|error| TrainerError::io("resolve caption directory", parent, error))?;
        if resolved.parent() != Some(directory.as_path())
            || resolved.file_name().map(folded_stem) != path.file_name().map(folded_stem)
        {
            return Err(invalid_caption(
                Some(path),
                format!("sidecar resolves to a different path: {}", resolved.display()),
            ));
        }
        Ok(Some((file, resolved)))
    }
    #[cfg(not(windows))]
    Ok(Some((file, path.to_owned())))
}

fn open_regular(path: &Path) -> io::Result<File> {
    let file = no_follow_options().open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "unexpected reparse point"));
        }
    }
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "not a regular file"));
    }
    Ok(file)
}

#[cfg(windows)]
fn no_follow_options() -> OpenOptions {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    let mut options = File::options();
    options.read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    options
}

#[cfg(target_os = "linux")]
fn no_follow_options() -> OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;

    let no_follow = match std::env::consts::ARCH {
        "aarch64" | "arm" | "powerpc" | "powerpc64" => 0x8000,
        _ => 0x20000,
    };
    let nonblock = match std::env::consts::ARCH {
        "mips" | "mips64" | "mips32r6" | "mips64r6" => 0x80,
        "sparc" | "sparc64" => 0x4000,
        _ => 0x800,
    };
    let mut options = File::options();
    options.read(true).custom_flags(no_follow | nonblock);
    options
}

#[cfg(not(any(windows, target_os = "linux")))]
fn no_follow_options() -> OpenOptions {
    unreachable!("no dataset directory can be pinned on this platform")
}

#[cfg(windows)]
fn resolved_file_path(file: &File) -> io::Result<PathBuf> {
    use std::ffi::{c_void, OsString};
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFinalPathNameByHandleW(handle: *mut c_void, path: *mut u16, size: u32, flags: u32) -> u32;
    }
    // Null output with capacity zero queries the UTF-16 buffer size for this handle.
    let required = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), std::ptr::null_mut(), 0, 0)
    };
    if required == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut path = vec![0; required as usize];
    let length = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), path.as_mut_ptr(), required, 0)
    };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length >= required {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "caption path changed during lookup"));
    }
    Ok(PathBuf::from(OsString::from_wide(&path[..length as usize])))
}

fn invalid_caption(path: Option<&Path>, reason: impl Into<String>) -> TrainerError {
    TrainerError::InvalidCaption {
        location: path.map_or_else(|| "input".into(), |path| path.display().to_string()),
        reason: reason.into(),
    }
}

pub(super) fn validate_caption_at(text: &str, path: Option<&Path>) -> Result<String, TrainerError> {
    let invalid = |reason| invalid_caption(path, reason);
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\n' | '\t' => {}
            '\r' if chars.next_if_eq(&'\n').is_some() => {}
            _ if ch.is_control() => return Err(invalid("unsupported control character")),
            _ => {}
        }
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(invalid("caption is empty"));
    }
    // CRLF normalization can remove at most one byte for every two input bytes.
    if trimmed.len() > 2 * MAX_CAPTION_BYTES {
        return Err(invalid("caption exceeds 4096 UTF-8 bytes"));
    }
    let normalized = trimmed.replace("\r\n", "\n");
    if normalized.len() > MAX_CAPTION_BYTES {
        return Err(invalid("caption exceeds 4096 UTF-8 bytes"));
    }
    Ok(normalized)
}

#[cfg(test)]
#[test]
fn enforces_caption_limits_in_utf8_bytes() {
    let limit = "é".repeat(2048);
    assert_eq!(validate_caption(&limit).unwrap(), limit);
    let crlf = format!("a{}z", "\r\n".repeat(MAX_CAPTION_BYTES - 2));
    assert_eq!(validate_caption(&crlf).unwrap().len(), MAX_CAPTION_BYTES);
    for text in [" \r\n\t".into(), "\u{7f}text".into(), "a\rb".into(), limit + "x"] {
        assert!(matches!(
            validate_caption(&text),
            Err(TrainerError::InvalidCaption { .. })
        ));
    }
}

#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests {
    use image::RgbImage;
    use tempfile::tempdir;

    use super::*;

    fn image(root: &Path, name: &str, format: ImageFormat) {
        RgbImage::new(3, 2)
            .save_with_format(root.join(name), format)
            .unwrap();
    }

    #[test]
    fn scans_supported_images_in_filename_order_with_optional_captions() {
        let root = tempdir().unwrap();
        let root = root.path();
        image(root, "z.WEbP", ImageFormat::WebP);
        image(root, "b.JPEG", ImageFormat::Jpeg);
        image(root, "m.jpg", ImageFormat::Jpeg);
        image(root, "a.PNG", ImageFormat::Png);
        fs::write(root.join("a.txt"), " 雪の山\r\nwith trees\tand a river ").unwrap();
        fs::write(root.join("ignore.gif"), b"not an image").unwrap();
        let subdir = root.join("nested.png");
        fs::create_dir(&subdir).unwrap();
        image(&subdir, "inside.png", ImageFormat::Png);

        let dataset = scan_dataset(root).unwrap();
        let names: Vec<_> = dataset
            .samples
            .iter()
            .map(|sample| sample.image.as_path())
            .collect();
        assert_eq!(names, ["a.PNG", "b.JPEG", "m.jpg", "z.WEbP"].map(Path::new));
        assert!(dataset
            .samples
            .iter()
            .all(|sample| (sample.width, sample.height) == (3, 2)));
        assert_eq!(
            dataset.samples[0].caption.as_deref(),
            Some("雪の山\nwith trees\tand a river")
        );
        assert!(dataset.samples[1..]
            .iter()
            .all(|sample| sample.caption.is_none()));
    }

    #[test]
    fn refuses_empty_datasets_and_case_insensitive_stem_collisions() {
        let root = tempdir().unwrap();
        assert!(matches!(
            scan_dataset(root.path()),
            Err(TrainerError::InvalidDataset { .. })
        ));
        image(root.path(), "Straße.png", ImageFormat::Png);
        image(root.path(), "STRASSE.jpg", ImageFormat::Jpeg);
        let error = scan_dataset(root.path()).unwrap_err();
        assert!(error.to_string().contains("same case-insensitive stem"));
    }

    #[test]
    fn refuses_wrong_signatures_truncated_headers_and_oversized_images() {
        let root = tempdir().unwrap();
        let root = root.path();
        let path = root.join("sample.png");
        image(root, "sample.png", ImageFormat::Jpeg);
        let error = scan_dataset(root).unwrap_err();
        assert!(error.to_string().contains("signature"));

        fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(matches!(
            scan_dataset(root),
            Err(TrainerError::InvalidDataset { .. })
        ));

        RgbImage::new(MAX_IMAGE_EDGE + 1, 1).save(&path).unwrap();
        let error = scan_dataset(root).unwrap_err();
        assert!(error.to_string().contains("16385x1"));
    }

    #[test]
    fn scans_and_edits_lossless_webp_at_the_maximum_edge() {
        let root = tempdir().unwrap();
        let root = root.path();
        for (name, width, height) in [
            ("wide.webp", MAX_IMAGE_EDGE, 1),
            ("tall.webp", 1, MAX_IMAGE_EDGE),
        ] {
            RgbImage::new(width, height).save(root.join(name)).unwrap();
            write_caption(root, Path::new(name), "Boundary caption").unwrap();
        }

        let data = scan_dataset(root).unwrap();
        let dimensions: Vec<_> = data.samples.iter().map(|sample| (sample.width, sample.height)).collect();
        assert_eq!(dimensions, [(1, MAX_IMAGE_EDGE), (MAX_IMAGE_EDGE, 1)]);
        assert!(data
            .samples
            .iter()
            .all(|sample| sample.caption.as_deref() == Some("Boundary caption")));
    }

    #[test]
    fn rejects_invalid_utf8_and_non_file_sidecars() {
        let root = tempdir().unwrap();
        let root = root.path();
        image(root, "sample.png", ImageFormat::Png);
        let caption = root.join("sample.txt");
        fs::write(&caption, [0xff]).unwrap();
        assert!(matches!(
            scan_dataset(root),
            Err(TrainerError::InvalidCaption { .. })
        ));
        fs::remove_file(&caption).unwrap();
        fs::create_dir(&caption).unwrap();
        assert!(matches!(
            scan_dataset(root),
            Err(TrainerError::InvalidCaption { .. })
        ));
    }

    #[test]
    fn refuses_oversized_encoded_jpegs_when_scanning_or_editing() {
        let root = tempdir().unwrap();
        let root = root.path();
        let name = Path::new("sample.jpg");
        image(root, "sample.jpg", ImageFormat::Jpeg);
        File::options()
            .write(true)
            .open(root.join(name))
            .unwrap()
            .set_len(MAX_JPEG_BYTES + 1)
            .unwrap();

        for error in [
            scan_dataset(root).unwrap_err(),
            write_caption(root, name, "Caption").unwrap_err(),
        ] {
            assert!(error.to_string().contains("encoded JPEG exceeds 64 MiB"));
        }
        assert!(!root.join("sample.txt").exists());
    }

    #[test]
    fn refuses_oversized_sidecar_before_normalization() {
        let root = tempdir().unwrap();
        let root = root.path();
        image(root, "sample.png", ImageFormat::Png);
        let mut padded = vec![b' '; MAX_SIDECAR_BYTES as usize];
        padded[0] = b'A';
        fs::write(root.join("sample.txt"), &padded).unwrap();
        assert_eq!(
            scan_dataset(root).unwrap().samples[0].caption.as_deref(),
            Some("A")
        );

        padded.push(b' ');
        fs::write(root.join("sample.txt"), padded).unwrap();
        let error = scan_dataset(root).unwrap_err();
        assert!(matches!(error, TrainerError::InvalidCaption { .. }));
        assert!(error.to_string().contains("sidecar exceeds 64 KiB"));
    }

    #[test]
    fn refuses_ambiguous_caption_edits_without_replacing_sidecars() {
        let root = tempdir().unwrap();
        let root = root.path();
        let selected = Path::new("sample.png");
        let sidecar = root.join("sample.txt");
        image(root, "sample.png", ImageFormat::Png);
        fs::create_dir(root.join("sample.webp")).unwrap();
        write_caption(root, selected, "Keep this caption").unwrap();
        image(root, "SAMPLE.jpg", ImageFormat::Jpeg);

        for name in [selected, Path::new("SAMPLE.jpg")] {
            let error = write_caption(root, name, "Replace the caption").unwrap_err();
            assert!(matches!(error, TrainerError::InvalidDataset { .. }));
            assert!(error.to_string().contains("conflicts with the caption stem"));
        }
        assert_eq!(fs::read(&sidecar).unwrap(), b"Keep this caption");
    }

    #[test]
    fn edits_caption_atomically_without_changing_the_image() {
        let root = tempdir().unwrap();
        let root = root.path();
        let name = Path::new("sample.PNG");
        image(root, "sample.PNG", ImageFormat::Png);
        let original_image = fs::read(root.join(name)).unwrap();
        write_caption(root, name, "A first caption").unwrap();
        write_caption(root, name, "  Снежная гора\r\n雪の山\tétoiles  ").unwrap();
        let expected = "Снежная гора\n雪の山\tétoiles";
        assert_eq!(
            scan_dataset(root).unwrap().samples[0].caption.as_deref(),
            Some(expected)
        );

        assert!(write_caption(root, name, "invalid\0caption").is_err());
        assert_eq!(fs::read(root.join("sample.txt")).unwrap(), expected.as_bytes());
        assert_eq!(fs::read(root.join(name)).unwrap(), original_image);
    }

    #[test]
    fn refuses_paths_other_than_an_existing_single_component_image() {
        let root = tempdir().unwrap();
        let dataset = root.path().join("dataset");
        fs::create_dir(&dataset).unwrap();
        image(root.path(), "outside.png", ImageFormat::Png);
        image(&dataset, "inside.png", ImageFormat::Png);
        for name in [
            Path::new("../outside.png"),
            &root.path().join("outside.png"),
            Path::new("./inside.png"),
            Path::new("inside.png/"),
            Path::new("missing.png"),
        ] {
            assert!(write_caption(&dataset, name, "caption").is_err(), "{name:?}");
        }
        #[cfg(windows)]
        assert!(write_caption(&dataset, Path::new("inside.png:alternate.png"), "caption").is_err());
        assert!(!root.path().join("outside.txt").exists());
        assert!(!dataset.join("inside.txt").exists());
        assert!(!dataset.join("missing.png").exists());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn pinned_caption_root_does_not_follow_a_replacement_symlink() {
        let workspace = tempdir().unwrap();
        let root = workspace.path().join("dataset");
        let other = workspace.path().join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&other).unwrap();
        image(&root, "sample.png", ImageFormat::Png);
        image(&other, "sample.png", ImageFormat::Png);
        fs::write(other.join("sample.txt"), "Keep").unwrap();
        let (pinned, _handle) = pin_caption_root(&root).unwrap();
        let relocated = workspace.path().join("original");
        fs::rename(&root, &relocated).unwrap();
        std::os::unix::fs::symlink(&other, &root).unwrap();

        write_caption_in(&pinned, Path::new("sample.png"), "Original only").unwrap();
        assert_eq!(fs::read(relocated.join("sample.txt")).unwrap(), b"Original only");
        assert_eq!(fs::read(other.join("sample.txt")).unwrap(), b"Keep");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_staging_cleanup_leaves_replacement_directory_alone() {
        let workspace = tempdir().unwrap();
        let root = workspace.path().join("dataset");
        let relocated = workspace.path().join("relocated-staging");
        fs::create_dir(&root).unwrap();
        let (root, _handle) = pin_caption_root(&root).unwrap();
        let sidecar = root.join("sample.txt");
        let mut marker = PathBuf::new();

        publish_caption(&root, &sidecar, b"Staged", || {
            let stage = fs::read_dir(&root).unwrap().next().unwrap().unwrap().path();
            fs::rename(&stage, &relocated).unwrap();
            fs::create_dir(&stage).unwrap();
            marker = stage.join("keep.txt");
            fs::write(&marker, b"Do not delete").unwrap();
            Ok(None)
        })
        .unwrap();

        assert_eq!(fs::read(&sidecar).unwrap(), b"Staged");
        assert_eq!(fs::read(&marker).unwrap(), b"Do not delete");
        assert!(fs::read_dir(relocated).unwrap().next().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn pins_caption_root_against_rename_until_publication() {
        let workspace = tempdir().unwrap();
        let root = workspace.path().join("dataset");
        let renamed = workspace.path().join("renamed");
        fs::create_dir(&root).unwrap();
        image(&root, "sample.png", ImageFormat::Png);
        let (pinned, handles) = pin_caption_root(&root).unwrap();
        assert!(fs::rename(&root, &renamed).is_err());
        write_caption_in(&pinned, Path::new("sample.png"), "Original only").unwrap();
        drop(handles);
        fs::rename(&root, &renamed).unwrap();
        assert_eq!(fs::read(renamed.join("sample.txt")).unwrap(), b"Original only");
    }

    #[cfg(windows)]
    #[test]
    fn reads_and_saves_in_a_dataset_below_an_unlistable_ancestor() {
        use std::ffi::c_void;
        use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};

        const FILE_PERSISTENT_ACLS: u32 = 0x0000_0008;

        #[repr(C)]
        struct SecurityAttributes {
            length: u32,
            descriptor: *mut c_void,
            inherit_handle: i32,
        }

        #[repr(C)]
        struct Luid {
            low_part: u32,
            high_part: i32,
        }

        #[repr(C)]
        struct LuidAndAttributes {
            luid: Luid,
            attributes: u32,
        }

        #[repr(C)]
        struct PrivilegeSet {
            privilege_count: u32,
            control: u32,
            privilege: [LuidAndAttributes; 1],
        }

        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text: *const u16,
                revision: u32,
                descriptor: *mut *mut c_void,
                size: *mut u32,
            ) -> i32;
            fn OpenProcessToken(
                process_handle: *mut c_void,
                desired_access: u32,
                token_handle: *mut *mut c_void,
            ) -> i32;
            fn LookupPrivilegeValueW(
                system_name: *const u16,
                name: *const u16,
                luid: *mut Luid,
            ) -> i32;
            fn PrivilegeCheck(
                client_token: *mut c_void,
                required_privileges: *mut PrivilegeSet,
                result: *mut i32,
            ) -> i32;
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CreateDirectoryW(path: *const u16, security: *const SecurityAttributes) -> i32;
            fn LocalFree(memory: *mut c_void) -> *mut c_void;
            fn GetCurrentProcess() -> *mut c_void;
            fn CloseHandle(handle: *mut c_void) -> i32;
            fn GetVolumeInformationByHandleW(
                handle: *mut c_void,
                volume_name: *mut u16,
                volume_name_size: u32,
                serial_number: *mut u32,
                max_component_length: *mut u32,
                flags: *mut u32,
                filesystem_name: *mut u16,
                filesystem_name_size: u32,
            ) -> i32;
        }

        fn has_backup_privilege() -> bool {
            const TOKEN_QUERY: u32 = 0x0008;
            const PRIVILEGE_SET_ALL_NECESSARY: u32 = 1;
            let mut token = std::ptr::null_mut();
            if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
                return false;
            }
            let name: Vec<u16> = "SeBackupPrivilege".encode_utf16().chain([0]).collect();
            let mut luid = Luid { low_part: 0, high_part: 0 };
            let mut held = 0;
            let ok = unsafe { LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid) } != 0;
            if ok {
                let mut set = PrivilegeSet {
                    privilege_count: 1,
                    control: PRIVILEGE_SET_ALL_NECESSARY,
                    privilege: [LuidAndAttributes { luid, attributes: 0 }],
                };
                unsafe {
                    PrivilegeCheck(token, &mut set, &mut held);
                }
            }
            unsafe {
                CloseHandle(token);
            }
            held != 0
        }

        let workspace = tempdir().unwrap();
        let directory = no_follow_options().open(workspace.path()).unwrap();
        let mut flags = 0;
        // Only flags are requested; the other outputs are optional.
        let queried = unsafe {
            GetVolumeInformationByHandleW(
                directory.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut flags,
                std::ptr::null_mut(),
                0,
            )
        };
        assert_ne!(queried, 0, "{}", io::Error::last_os_error());
        drop(directory);
        if flags & FILE_PERSISTENT_ACLS == 0 {
            eprintln!("Windows ACL fixture unavailable on this volume");
            return;
        }

        let ancestor = fs::canonicalize(workspace.path()).unwrap().join("traverse-only");
        let ancestor_path: Vec<_> = ancestor.as_os_str().encode_wide().chain([0]).collect();
        // The non-inherited deny ACE denies FILE_LIST_DIRECTORY, not traversal or metadata.
        let sddl: Vec<_> = "D:P(D;;0x1;;;WD)(A;;FA;;;WD)".encode_utf16().chain([0]).collect();
        let mut descriptor = std::ptr::null_mut();
        // The input is NUL-terminated and the descriptor is returned in a caller-owned slot.
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(converted, 0, "{}", io::Error::last_os_error());
        let security = SecurityAttributes {
            length: size_of::<SecurityAttributes>() as u32,
            descriptor,
            inherit_handle: 0,
        };
        // The path and security descriptor remain valid across directory creation.
        let created = unsafe { CreateDirectoryW(ancestor_path.as_ptr(), &security) };
        let create_error = io::Error::last_os_error();
        // Conversion allocated the descriptor with LocalAlloc.
        assert!(unsafe { LocalFree(descriptor) }.is_null());
        assert_ne!(created, 0, "{create_error}");

        let dataset = ancestor.join("dataset");
        fs::create_dir(&dataset).unwrap();
        image(&dataset, "sample.png", ImageFormat::Png);
        // Directory enumeration requests FILE_LIST_DIRECTORY; processes with SeBackupPrivilege bypass deny ACEs.
        match fs::read_dir(&ancestor) {
            Err(error) => assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}"),
            Ok(_) if has_backup_privilege() => {
                eprintln!("Windows ACL fixture bypassed by SeBackupPrivilege");
            }
            Ok(_) => panic!("ACL fixture granted FILE_LIST_DIRECTORY to the test process"),
        }
        assert_eq!(scan_dataset(&dataset).unwrap().samples.len(), 1);
        write_caption(&dataset, Path::new("sample.png"), "Caption").unwrap();
        assert_eq!(fs::read(dataset.join("sample.txt")).unwrap(), b"Caption");
        fs::remove_file(dataset.join("sample.txt")).unwrap();
        fs::remove_file(dataset.join("sample.png")).unwrap();
        fs::remove_dir(dataset).unwrap();
        fs::remove_dir(ancestor).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_staging_cannot_be_renamed_and_is_discarded_on_failure() {
        let workspace = tempdir().unwrap();
        let (root, _handles) = pin_caption_root(workspace.path()).unwrap();
        let destination = root.join("sample.txt");
        let error = publish_caption(&root, &destination, b"Staged", || {
            let staging_name = fs::read_dir(&root).unwrap().next().unwrap().unwrap().path();
            assert!(fs::rename(staging_name, root.join("substitute.txt")).is_err());
            Err(invalid_dataset(&destination, "injected validation failure"))
        })
        .unwrap_err();
        assert!(matches!(error, TrainerError::InvalidDataset { .. }));
        assert!(fs::read_dir(&root).unwrap().next().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn saves_and_replaces_captions_on_long_windows_paths() {
        use std::os::windows::ffi::OsStrExt;

        let workspace = tempdir().unwrap();
        let directory = "nested".repeat(19);
        let root = workspace.path().join(&directory).join(&directory).join(directory);
        fs::create_dir_all(&root).unwrap();
        assert!(root.join("sample.txt").as_os_str().encode_wide().count() > 260);
        image(&root, "sample.png", ImageFormat::Png);
        for caption in ["First caption", "Replacement"] {
            write_caption(&root, Path::new("sample.png"), caption).unwrap();
        }
        assert_eq!(fs::read(root.join("sample.txt")).unwrap(), b"Replacement");
    }

    #[cfg(windows)]
    #[test]
    fn rejects_a_short_filename_alias_for_another_images_sidecar() {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetShortPathNameW(long: *const u16, short: *mut u16, size: u32) -> u32;
        }

        let workspace = tempdir().unwrap();
        let root = workspace.path();
        image(root, "LongImageNameForCaption.jpg", ImageFormat::Jpeg);
        let sidecar = root.join("LongImageNameForCaption.txt");
        fs::write(&sidecar, "Keep the original").unwrap();
        let long: Vec<_> = fs::canonicalize(&sidecar)
            .unwrap()
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect();
        // A null output queries the required UTF-16 capacity, including the terminator.
        let size = unsafe { GetShortPathNameW(long.as_ptr(), std::ptr::null_mut(), 0) };
        assert!(size > 0, "{}", io::Error::last_os_error());
        let mut short = vec![0; size as usize];
        let length = unsafe { GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), size) };
        assert!(length > 0 && length < size, "{}", io::Error::last_os_error());
        let resolved = PathBuf::from(OsString::from_wide(&short[..length as usize]));
        let short_name = Path::new(resolved.file_name().unwrap());
        if image_stem(&sidecar).unwrap() == image_stem(short_name).unwrap() {
            eprintln!("short filename fixture unavailable on this volume");
            return;
        }

        let alias_image = short_name.with_extension("png");
        image(root, alias_image.to_str().unwrap(), ImageFormat::Png);
        for error in [
            scan_dataset(root).unwrap_err(),
            write_caption(root, &alias_image, "Wrong image").unwrap_err(),
        ] {
            assert!(matches!(error, TrainerError::InvalidCaption { .. }));
            assert!(error.to_string().contains("sidecar resolves to a different path"));
        }
        assert_eq!(fs::read(&sidecar).unwrap(), b"Keep the original");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn refuses_image_caption_and_root_symlinks() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let root = tempdir().unwrap();
        let dataset = root.path().join("dataset");
        fs::create_dir(&dataset).unwrap();
        image(root.path(), "outside.png", ImageFormat::Png);
        image(&dataset, "inside.png", ImageFormat::Png);
        let outside_caption = root.path().join("outside.txt");
        fs::write(&outside_caption, "keep").unwrap();
        let link = dataset.join("linked.png");
        let created = symlink_file(root.path().join("outside.png"), &link);
        #[cfg(windows)]
        if let Err(error) = &created {
            if error.raw_os_error() == Some(1314) {
                eprintln!("symbolic link fixture unavailable: {error}");
                return;
            }
        }
        created.unwrap();
        #[cfg(any(windows, target_os = "linux"))]
        assert!(open_regular(&link).is_err());
        assert!(scan_dataset(&dataset).is_err());
        assert!(write_caption(&dataset, Path::new("linked.png"), "caption").is_err());
        fs::remove_file(link).unwrap();

        let linked_caption = dataset.join("inside.txt");
        symlink_file(&outside_caption, &linked_caption).unwrap();
        #[cfg(any(windows, target_os = "linux"))]
        assert!(open_regular(&linked_caption).is_err());
        assert!(scan_dataset(&dataset).is_err());
        assert!(write_caption(&dataset, Path::new("inside.png"), "caption").is_err());
        assert_eq!(fs::read_to_string(&outside_caption).unwrap(), "keep");
        fs::remove_file(linked_caption).unwrap();

        let linked_root = root.path().join("linked-root");
        symlink_dir(&dataset, &linked_root).unwrap();
        assert!(scan_dataset(&linked_root).is_err());
        assert!(scan_dataset(&linked_root.join(".")).is_err());
        assert!(write_caption(&linked_root, Path::new("inside.png"), "caption").is_err());
    }
}
