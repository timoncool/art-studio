use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{ErrorKind};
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
        if self.thumb_dir_exists(&dir)? && touch_thumb(&path, validate_source)? {
            return Ok(path);
        }

        let full = super::files::dynamic(super::files::decode_png(&source_bytes)?.0)?;
        let small = if full.width() > width { full.thumbnail(width, u32::MAX) } else { full };
        let small = small.into_rgb8();
        let bytes = art_media::encode_raw(small.as_raw(), small.width(), small.height(), 3, art_media::Format::Webp, None)
            .map_err(|error| LibraryError::Image(error.to_string()))?;
        validate_source()?;
        fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
        crate::platform::fs::write_atomic(&path, &bytes).map_err(LibraryError::Io)?;
        Ok(path)
    }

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
        guard: &MutexGuard<'_, ()>,
        only_id: Option<&str>,
        cutoff: Option<SystemTime>,
    ) -> Result<ThumbPrune, LibraryError> {
        self.sweep_thumbs_with_hooks(guard, only_id, cutoff, || {}, || {})
    }

    fn sweep_thumbs_with_hooks(
        &self,
        _guard: &MutexGuard<'_, ()>,
        only_id: Option<&str>,
        cutoff: Option<SystemTime>,
        after_open: impl FnOnce(),
        after_identity_check: impl FnOnce(),
    ) -> Result<ThumbPrune, LibraryError> {
        let dir = self.data.join("cache").join("thumbs");
        let mut stats = ThumbPrune::default();
        let Some(opened) = self.open_thumb_dir()? else {
            return Ok(stats);
        };
        after_open();
        let identity = cache_dir::identity(&opened).map_err(|error| io(&dir, error))?;
        let current_identity = self.open_thumb_dir()?.as_ref().map(cache_dir::identity)
            .transpose().map_err(|error| io(&dir, error))?;
        if current_identity != Some(identity) {
            return Err(io(&dir, "thumbnail cache directory changed during cleanup"));
        }
        after_identity_check();
        // The path can change after validation; only the open directory authorizes access.
        for name in cache_dir::candidates(&opened, cutoff).map_err(|error| io(&dir, error))? {
            let Some(owner) = name.to_str().and_then(thumb_owner) else { continue };
            if only_id.is_some_and(|id| id != owner) {
                continue;
            }
            let Some(bytes) = cache_dir::remove(&opened, &name, cutoff)
                .map_err(|error| io(&dir.join(&name), error))? else {
                continue;
            };
            stats.removed += 1;
            stats.bytes += bytes;
        }
        Ok(stats)
    }

    fn open_thumb_dir(&self) -> Result<Option<File>, LibraryError> {
        let cache = self.data.join("cache");
        let thumbs = cache.join("thumbs");
        let mut parent = None;
        for (path, enumerate) in [(&self.data, false), (&cache, false), (&thumbs, true)] {
            let file = match cache_dir::open(path, parent.as_ref(), enumerate) {
                Ok(file) => file,
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(io(path, error)),
            };
            if !cache_dir::is_plain_directory(&file).map_err(|error| io(path, error))? {
                return Err(io(path, "not a thumbnail cache directory"));
            }
            parent = Some(file);
        }
        Ok(parent)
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

#[cfg(unix)]
mod cache_dir {
    use std::ffi::{CStr, CString, OsStr, OsString};
    use std::io;
    use std::mem::MaybeUninit;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::os::unix::fs::MetadataExt;

    use super::{File, Path, SystemTime, UNIX_EPOCH};

    #[cfg(any(target_os = "linux", target_os = "android", target_os = "redox"))]
    const TRAVERSE: libc::c_int = libc::O_PATH;
    #[cfg(any(target_vendor = "apple", target_os = "freebsd", target_os = "netbsd", target_os = "solaris", target_os = "illumos"))]
    const TRAVERSE: libc::c_int = libc::O_SEARCH;
    #[cfg(target_os = "hurd")]
    const TRAVERSE: libc::c_int = libc::O_EXEC;

    pub(super) fn open(path: &Path, parent: Option<&File>, enumerate: bool) -> io::Result<File> {
        let (parent_fd, name) = match parent {
            Some(parent) => (parent.as_raw_fd(), path.file_name().expect("cache component has a basename")),
            None => (libc::AT_FDCWD, path.as_os_str()),
        };
        let name = CString::new(name.as_bytes())?;
        let access = if enumerate { libc::O_RDONLY } else { TRAVERSE };
        let flags = access | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        let fd = unsafe { libc::openat(parent_fd, name.as_ptr(), flags) };
        if fd == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub(super) fn is_plain_directory(file: &File) -> io::Result<bool> {
        let metadata = file.metadata()?;
        Ok(metadata.is_dir() && !super::is_link(&metadata))
    }

    pub(super) fn identity(dir: &File) -> io::Result<(u64, u64)> {
        let metadata = dir.metadata()?;
        Ok((metadata.dev(), metadata.ino()))
    }

    pub(super) fn candidates(dir: &File, _cutoff: Option<SystemTime>) -> io::Result<Vec<OsString>> {
        struct Stream(*mut libc::DIR);
        impl Drop for Stream {
            fn drop(&mut self) {
                unsafe { libc::closedir(self.0) };
            }
        }

        let fd = unsafe { libc::fcntl(dir.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
        if fd == -1 {
            return Err(io::Error::last_os_error());
        }
        let stream = unsafe { libc::fdopendir(fd) };
        if stream.is_null() {
            let error = io::Error::last_os_error();
            unsafe { libc::close(fd) };
            return Err(error);
        }
        let stream = Stream(stream);
        #[cfg(any(target_os = "linux", target_os = "hurd", target_os = "redox"))]
        use libc::__errno_location as errno;
        #[cfg(any(target_vendor = "apple", target_os = "freebsd"))]
        use libc::__error as errno;
        #[cfg(any(target_os = "android", target_os = "netbsd"))]
        use libc::__errno as errno;
        #[cfg(any(target_os = "solaris", target_os = "illumos"))]
        use libc::___errno as errno;

        let mut names = Vec::new();
        loop {
            unsafe { *errno() = 0 };
            let entry = unsafe { libc::readdir(stream.0) };
            if entry.is_null() {
                let code = unsafe { *errno() };
                return if code == 0 { Ok(names) } else { Err(io::Error::from_raw_os_error(code)) };
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            names.push(OsString::from_vec(name.to_bytes().to_vec()));
        }
    }

    pub(super) fn remove(dir: &File, name: &OsStr, cutoff: Option<SystemTime>) -> io::Result<Option<u64>> {
        let name = CString::new(name.as_bytes())?;
        let mut metadata = MaybeUninit::<libc::stat>::uninit();
        let fd = dir.as_raw_fd();
        if unsafe { libc::fstatat(fd, name.as_ptr(), metadata.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) } == -1 {
            let error = io::Error::last_os_error();
            return if error.kind() == io::ErrorKind::NotFound { Ok(None) } else { Err(error) };
        }
        let metadata = unsafe { metadata.assume_init() };
        if metadata.st_mode & libc::S_IFMT != libc::S_IFREG {
            return Ok(None);
        }
        if let Some(cutoff) = cutoff {
            let cutoff = match cutoff.duration_since(UNIX_EPOCH) {
                Ok(duration) => duration.as_nanos() as i128,
                Err(error) => -(error.duration().as_nanos() as i128),
            };
            let modified = i128::from(metadata.st_mtime) * 1_000_000_000 + i128::from(metadata.st_mtime_nsec);
            if modified >= cutoff {
                return Ok(None);
            }
        }
        if unsafe { libc::unlinkat(fd, name.as_ptr(), 0) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(Some(metadata.st_size as u64))
    }
}

#[cfg(windows)]
mod cache_dir {
    use std::ffi::{OsStr, OsString, c_void};
    use std::io;
    use std::mem::{offset_of, size_of, size_of_val};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{
        ERROR_INVALID_FUNCTION, ERROR_NOT_A_REPARSE_POINT, ERROR_NOT_SUPPORTED,
        STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_INFO_CLASS, STATUS_INVALID_PARAMETER,
        STATUS_NOT_IMPLEMENTED, STATUS_NOT_SUPPORTED,
    };

    use super::{Duration, File, OpenOptions, Path, SystemTime, UNIX_EPOCH};

    const FILE_LIST_DIRECTORY: u32 = 1;
    const FILE_ATTRIBUTE_READONLY: u32 = 1;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const NON_THUMB_ATTRIBUTES: u32 = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT;
    const DELETE: u32 = 0x10000;
    const SYNCHRONIZE: u32 = 0x100000;
    const SHARE_READ_WRITE: u32 = 3;
    const SHARE_DELETE: u32 = 4;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
    const OBJ_CASE_INSENSITIVE: u32 = 0x40;
    const FILE_DIRECTORY_INFORMATION: u32 = 1;
    const FILE_STANDARD_INFORMATION: u32 = 5;
    const FILE_INTERNAL_INFORMATION: u32 = 6;
    const FILE_DISPOSITION_INFORMATION: u32 = 13;
    const FILE_ID_INFORMATION: u32 = 59;
    const FILE_DISPOSITION_INFORMATION_EX: u32 = 64;
    const FILE_DISPOSITION_DELETE: u32 = 1;
    const FILE_DISPOSITION_POSIX_SEMANTICS: u32 = 2;
    const FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE: u32 = 0x10;
    const FILE_FS_VOLUME_INFORMATION: u32 = 1;
    const FILE_FS_ATTRIBUTE_INFORMATION: u32 = 5;
    const FILE_SUPPORTS_REPARSE_POINTS: u32 = 0x80;
    const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00a8;
    const MAXIMUM_REPARSE_DATA_BUFFER_SIZE: usize = 16 * 1024;
    const STATUS_NO_MORE_FILES: i32 = 0x8000_0006_u32 as i32;
    const STATUS_NO_SUCH_FILE: i32 = 0xc000_000f_u32 as i32;

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        capacity: u16,
        buffer: *const u16,
    }

    #[repr(C)]
    struct ObjectAttributes {
        length: u32,
        root: RawHandle,
        name: *const UnicodeString,
        attributes: u32,
        security_descriptor: *const c_void,
        security_quality_of_service: *const c_void,
    }

    #[derive(Default)]
    #[repr(C)]
    struct IoStatus {
        status_or_pointer: usize,
        information: usize,
    }

    #[repr(C, align(8))]
    struct DirectoryEntry {
        next_offset: u32,
        index: u32,
        created: i64,
        accessed: i64,
        modified: i64,
        changed: i64,
        size: i64,
        allocation_size: i64,
        attributes: u32,
        name_length: u32,
        name: [u16; 256],
    }

    #[repr(C)]
    #[derive(Default)]
    struct StandardInformation {
        allocation_size: i64,
        end_of_file: i64,
        number_of_links: u32,
        delete_pending: u8,
        directory: u8,
    }

    #[repr(C)]
    struct VolumeInformation {
        creation_time: i64,
        serial: u32,
        label_length: u32,
        supports_objects: u8,
        label: [u16; 256],
    }

    #[repr(C)]
    struct FileSystemAttributes {
        attributes: u32,
        max_component_length: i32,
        name_length: u32,
        name: [u16; 256],
    }

    #[derive(PartialEq, Eq)]
    pub(super) enum DirectoryIdentity {
        Extended([u64; 3]),
        Legacy { volume_serial: u32, index: u64 },
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtOpenFile(
            handle: *mut RawHandle, access: u32, attributes: *const ObjectAttributes,
            status: *mut IoStatus, share: u32, options: u32,
        ) -> i32;
        fn NtQueryDirectoryFile(
            handle: RawHandle, event: RawHandle, apc: *const c_void, context: *const c_void,
            status: *mut IoStatus, info: *mut DirectoryEntry, length: u32, class: u32,
            single_entry: u8, pattern: *const UnicodeString, restart: u8,
        ) -> i32;
        fn NtQueryInformationFile(
            handle: RawHandle, status: *mut IoStatus, info: *mut c_void, length: u32, class: u32,
        ) -> i32;
        fn NtQueryVolumeInformationFile(
            handle: RawHandle, status: *mut IoStatus, info: *mut c_void, length: u32, class: u32,
        ) -> i32;
        fn NtSetInformationFile(
            handle: RawHandle, status: *mut IoStatus, info: *const c_void, length: u32, class: u32,
        ) -> i32;
        fn RtlNtStatusToDosError(status: i32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn DeviceIoControl(
            handle: RawHandle, control_code: u32, input: *const c_void, input_length: u32,
            output: *mut c_void, output_length: u32, returned: *mut u32, overlapped: *mut c_void,
        ) -> i32;
    }

    fn check_status(status: i32) -> io::Result<()> {
        if status < 0 {
            return Err(io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32));
        }
        Ok(())
    }

    pub(super) fn open(path: &Path, parent: Option<&File>, enumerate: bool) -> io::Result<File> {
        let access = if enumerate { FILE_LIST_DIRECTORY } else { 0 };
        let share = SHARE_READ_WRITE | SHARE_DELETE;
        let Some(parent) = parent else {
            return OpenOptions::new()
                .access_mode(access | SYNCHRONIZE)
                .share_mode(share)
                .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
                .open(path);
        };
        open_relative(
            parent,
            path.file_name().expect("cache component has a basename"),
            access,
            share,
            OBJ_CASE_INSENSITIVE,
        )
    }

    fn open_relative(parent: &File, name: &OsStr, access: u32, share: u32, attributes: u32) -> io::Result<File> {
        let name: Vec<_> = name.encode_wide().collect();
        let length = u16::try_from(size_of_val(name.as_slice()))
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
        let name = UnicodeString { length, capacity: length, buffer: name.as_ptr() };
        let attributes = ObjectAttributes {
            length: size_of::<ObjectAttributes>() as u32,
            root: parent.as_raw_handle(),
            name: &name,
            attributes,
            security_descriptor: null(),
            security_quality_of_service: null(),
        };
        let mut handle = null_mut();
        let status = unsafe {
            NtOpenFile(
                &mut handle, access | SYNCHRONIZE, &attributes, &mut IoStatus::default(),
                share, SYNCHRONOUS_IO_NONALERT | OPEN_REPARSE_POINT,
            )
        };
        check_status(status)?;
        Ok(unsafe { File::from_raw_handle(handle) })
    }

    #[cfg(test)]
    pub(super) fn open_for_attribute_probe(parent: &File, name: &OsStr, enumerate: bool) -> io::Result<File> {
        const FILE_READ_ATTRIBUTES: u32 = 0x80;
        let access = FILE_READ_ATTRIBUTES | if enumerate { FILE_LIST_DIRECTORY } else { 0 };
        open_relative(parent, name, access, SHARE_READ_WRITE | SHARE_DELETE, OBJ_CASE_INSENSITIVE)
    }

    pub(super) fn is_plain_directory(file: &File) -> io::Result<bool> {
        let mut info = StandardInformation::default();
        let status = unsafe {
            NtQueryInformationFile(
                file.as_raw_handle(), &mut IoStatus::default(), std::ptr::from_mut(&mut info).cast(),
                size_of::<StandardInformation>() as u32, FILE_STANDARD_INFORMATION,
            )
        };
        check_status(status)?;
        if info.directory == 0 {
            return Ok(false);
        }

        let mut buffer = [0_u8; MAXIMUM_REPARSE_DATA_BUFFER_SIZE];
        let mut bytes_returned = 0;
        let result = unsafe {
            DeviceIoControl(
                file.as_raw_handle(), FSCTL_GET_REPARSE_POINT, null(), 0,
                buffer.as_mut_ptr().cast(), buffer.len() as u32, &mut bytes_returned, null_mut(),
            )
        };
        if result != 0 {
            return Ok(false);
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_NOT_A_REPARSE_POINT) => Ok(true),
            // An unsupported FSCTL alone is not evidence that this directory is plain.
            Some(ERROR_INVALID_FUNCTION | ERROR_NOT_SUPPORTED)
                if file_system_attributes(file)?.attributes & FILE_SUPPORTS_REPARSE_POINTS == 0 => Ok(true),
            _ => Err(error),
        }
    }

    fn file_system_attributes(file: &File) -> io::Result<FileSystemAttributes> {
        let mut info = FileSystemAttributes {
            attributes: 0, max_component_length: 0, name_length: 0, name: [0; 256],
        };
        let status = unsafe {
            NtQueryVolumeInformationFile(
                file.as_raw_handle(), &mut IoStatus::default(), std::ptr::from_mut(&mut info).cast(),
                size_of::<FileSystemAttributes>() as u32, FILE_FS_ATTRIBUTE_INFORMATION,
            )
        };
        check_status(status)?;
        Ok(info)
    }

    #[cfg(test)]
    pub(super) fn is_ntfs(file: &File) -> io::Result<bool> {
        let info = file_system_attributes(file)?;
        let name = [u16::from(b'N'), u16::from(b'T'), u16::from(b'F'), u16::from(b'S')];
        Ok(info.name_length as usize == size_of_val(&name) && info.name.starts_with(&name))
    }

    pub(super) fn identity(dir: &File) -> io::Result<DirectoryIdentity> {
        // FILE_ID_INFORMATION contains the volume serial number followed by a 128-bit file ID.
        let mut identity = [0_u64; 3];
        let status = unsafe {
            NtQueryInformationFile(
                dir.as_raw_handle(), &mut IoStatus::default(), identity.as_mut_ptr().cast(),
                size_of_val(&identity) as u32, FILE_ID_INFORMATION,
            )
        };
        if status >= 0 && (identity[1] != 0 || identity[2] != 0) {
            return Ok(DirectoryIdentity::Extended(identity));
        }
        // Portable filesystems can omit the extended ID while still exposing a file index.
        match status {
            STATUS_INVALID_INFO_CLASS | STATUS_INVALID_DEVICE_REQUEST | STATUS_INVALID_PARAMETER
            | STATUS_NOT_IMPLEMENTED | STATUS_NOT_SUPPORTED => {}
            _ => check_status(status)?,
        }

        let mut index = 0_u64;
        let status = unsafe {
            NtQueryInformationFile(
                dir.as_raw_handle(), &mut IoStatus::default(), std::ptr::from_mut(&mut index).cast(),
                size_of::<u64>() as u32, FILE_INTERNAL_INFORMATION,
            )
        };
        check_status(status)?;
        if index == 0 {
            return Err(io::Error::new(io::ErrorKind::Unsupported, "cache directory has no file identity"));
        }

        let mut volume = VolumeInformation {
            creation_time: 0, serial: 0, label_length: 0, supports_objects: 0, label: [0; 256],
        };
        let status = unsafe {
            NtQueryVolumeInformationFile(
                dir.as_raw_handle(), &mut IoStatus::default(), std::ptr::from_mut(&mut volume).cast(),
                size_of::<VolumeInformation>() as u32, FILE_FS_VOLUME_INFORMATION,
            )
        };
        check_status(status)?;
        Ok(DirectoryIdentity::Legacy { volume_serial: volume.serial, index })
    }

    fn windows_nanos(time: SystemTime) -> i128 {
        let windows_epoch = UNIX_EPOCH - Duration::from_secs(11_644_473_600);
        match time.duration_since(windows_epoch) {
            Ok(duration) => duration.as_nanos() as i128,
            Err(error) => -(error.duration().as_nanos() as i128),
        }
    }

    fn next_entry(
        dir: &File,
        pattern: Option<&UnicodeString>,
        first: bool,
    ) -> io::Result<Option<(OsString, DirectoryEntry)>> {
        let mut entry = DirectoryEntry {
            next_offset: 0, index: 0, created: 0, accessed: 0, modified: 0, changed: 0,
            size: 0, allocation_size: 0, attributes: 0, name_length: 0, name: [0; 256],
        };
        let mut io_status = IoStatus::default();
        let status = unsafe {
            NtQueryDirectoryFile(
                dir.as_raw_handle(), null_mut(), null(), null(), &mut io_status,
                &mut entry, size_of::<DirectoryEntry>() as u32, FILE_DIRECTORY_INFORMATION,
                1, pattern.map_or(null(), std::ptr::from_ref), 0,
            )
        };
        if status == STATUS_NO_MORE_FILES || (first && status == STATUS_NO_SUCH_FILE) {
            return Ok(None);
        }
        check_status(status)?;
        let name_length = entry.name_length as usize;
        let name_offset = offset_of!(DirectoryEntry, name);
        if name_length == 0 || !name_length.is_multiple_of(size_of::<u16>())
            || name_length > io_status.information.saturating_sub(name_offset)
        {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid cache directory entry"));
        }
        let length = name_length / size_of::<u16>();
        let name = entry.name.get(..length)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid cache entry name length"))?;
        Ok(Some((OsString::from_wide(name), entry)))
    }

    pub(super) fn candidates(dir: &File, cutoff: Option<SystemTime>) -> io::Result<Vec<OsString>> {
        let cutoff_nanos = cutoff.map(windows_nanos);
        let mut names = Vec::new();
        let mut first = true;
        while let Some((name, entry)) = next_entry(dir, None, first)? {
            first = false;
            if entry.attributes & NON_THUMB_ATTRIBUTES == 0
                && !cutoff_nanos.is_some_and(|cutoff| i128::from(entry.modified) * 100 >= cutoff)
            {
                names.push(name);
            }
        }
        Ok(names)
    }

    fn named_entry(dir: &File, name: &OsStr) -> io::Result<DirectoryEntry> {
        // An empty name relative to the directory reopens it with a separate search cursor.
        let dir = open_relative(dir, OsStr::new(""), FILE_LIST_DIRECTORY, SHARE_READ_WRITE | SHARE_DELETE, 0)?;
        let wide: Vec<_> = name.encode_wide().collect();
        let length = u16::try_from(size_of_val(wide.as_slice()))
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
        let filter = UnicodeString { length, capacity: length, buffer: wide.as_ptr() };
        let Some((found, entry)) = next_entry(&dir, Some(&filter), true)? else {
            return Err(io::Error::new(io::ErrorKind::NotFound, "locked thumbnail missing from cache directory"));
        };
        if found != name {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "cache entry has an unexpected name"));
        }
        Ok(entry)
    }

    pub(super) fn open_for_delete(dir: &File, name: &OsStr) -> io::Result<File> {
        // Do not share DELETE: the checked file cannot be renamed before disposition.
        open_relative(dir, name, DELETE, SHARE_READ_WRITE, 0)
    }

    pub(super) fn remove(dir: &File, name: &OsStr, cutoff: Option<SystemTime>) -> io::Result<Option<u64>> {
        let file = match open_for_delete(dir, name) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        // The directory permits listing, and the child handle excludes renames while it is queried.
        let entry = named_entry(dir, name)?;
        if entry.attributes & NON_THUMB_ATTRIBUTES != 0 {
            return Ok(None);
        }
        if cutoff.is_some_and(|cutoff| i128::from(entry.modified) * 100 >= windows_nanos(cutoff)) {
            return Ok(None);
        }
        let bytes = u64::try_from(entry.size)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let status = if entry.attributes & FILE_ATTRIBUTE_READONLY != 0 {
            let flags = FILE_DISPOSITION_DELETE
                | FILE_DISPOSITION_POSIX_SEMANTICS
                | FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE;
            unsafe {
                NtSetInformationFile(
                    file.as_raw_handle(), &mut IoStatus::default(), (&flags as *const u32).cast(),
                    size_of::<u32>() as u32, FILE_DISPOSITION_INFORMATION_EX,
                )
            }
        } else {
            let delete = 1_u8;
            unsafe {
                NtSetInformationFile(
                    file.as_raw_handle(), &mut IoStatus::default(), (&delete as *const u8).cast(),
                    size_of::<u8>() as u32, FILE_DISPOSITION_INFORMATION,
                )
            }
        };
        check_status(status)?;
        Ok(Some(bytes))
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


type Key = (PathBuf, u32, u64, SystemTime);
type Buffer = axum::body::Bytes;

#[derive(Default)]
pub(super) struct Recent {
    items: std::collections::VecDeque<(Key, Buffer)>,
    bytes: usize,
}

impl Recent {
    fn hit(&mut self, key: &Key) -> Option<Buffer> {
        let i = self.items.iter().position(|(k, _)| k == key)?;
        let item = self.items.remove(i)?;
        let data = item.1.clone();
        self.items.push_front(item);
        Some(data)
    }

    fn put(&mut self, key: Key, data: Buffer) {
        if self.hit(&key).is_some() { return; }
        self.bytes += data.len();
        self.items.push_front((key, data));
        while self.bytes > 48 * 1024 * 1024 || self.items.len() > 512 {
            let Some((_, old)) = self.items.pop_back() else { break };
            self.bytes -= old.len();
        }
    }
}

impl Library {
    pub(crate) fn preview_bytes(&self, id: &str, width: u32) -> Result<Buffer, LibraryError> {
        let path = self.image(id)?;
        let width = width.clamp(1, 1536);
        let (len, modified) = source_signature(&path)?;
        if len > 512 << 20 { return Err(io(&path, "oversized work")); }
        let key = (path.clone(), width, len, modified);
        let cache = || self.preview_cache.lock().unwrap_or_else(|e|e.into_inner());
        if let Some(data) = cache().hit(&key) { return Ok(data); }
        // Never lock the cache during I/O or CPU decoding. JPH skips the unused resolution levels.
        let bytes = fs::read(&path).map_err(|e|io(&path,e))?;
        let pixels = if bytes.starts_with(&[0,0,0,12]) {
            art_media::read_scaled(&bytes,id,width).map_err(LibraryError::NotPicture)?
        } else if bytes.starts_with(b"RIFF") {
            art_media::read_master(std::io::Cursor::new(&bytes),Some(id)).map_err(LibraryError::NotPicture)?.0
        } else {
            super::files::decode_png(&bytes)?.0
        };
        let full = super::files::dynamic(pixels)?;
        let small = if full.width()>width { full.thumbnail(width,u32::MAX) } else { full };
        let data = Buffer::from(art_media::encode_raw(small.as_bytes(),small.width(),small.height(),
            small.color().channel_count(),art_media::Format::Png,None).map_err(LibraryError::Image)?);
        if source_signature(&path)? != (len,modified) { return Err(io(&path,"work changed")); }
        cache().put(key,data.clone());
        Ok(data)
    }
}
