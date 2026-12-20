/// Identity of a cached detector input, not an integrity check. No model bytes are read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ModelStamp {
    len: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    id: (u64, u64, i64, i64),
    #[cfg(windows)]
    id: (u32, u32, u32, i64),
}

pub fn model_stamp(path: &std::path::Path) -> std::io::Result<ModelStamp> {
    #[cfg(windows)]
    let (meta, id) = windows_stamp(path)?;
    #[cfg(not(windows))]
    let meta = std::fs::metadata(path)?;
    #[cfg(unix)]
    let id = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
    };
    Ok(ModelStamp {
        len: meta.len(),
        modified: meta.modified()?,
        #[cfg(any(windows, unix))]
        id,
    })
}

// MetadataExt::file_index is unstable. Query one handle so an atomic replacement
// cannot combine the name's old file identity and the new file's timestamps.
#[cfg(windows)]
fn windows_stamp(path: &std::path::Path) -> std::io::Result<(std::fs::Metadata, (u32, u32, u32, i64))> {
    use std::ffi::c_void;
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};

    #[repr(C)]
    #[derive(Default)]
    struct FileInfo {
        attributes: u32,
        times: [u32; 6], // three FILETIMEs
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct BasicInfo {
        creation: i64,
        access: i64,
        write: i64,
        change: i64,
        attributes: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInfo) -> i32;
        fn GetFileInformationByHandleEx(handle: *mut c_void, class: i32, out: *mut c_void, size: u32) -> i32;
    }
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_BASIC_INFO: i32 = 0;
    let file = std::fs::OpenOptions::new().access_mode(FILE_READ_ATTRIBUTES).open(path)?;
    let mut info = FileInfo::default();
    let mut basic = BasicInfo::default();
    let handle = file.as_raw_handle();
    // SAFETY: file owns a live handle through both synchronous queries. The writable
    // buffers match BY_HANDLE_FILE_INFORMATION and FILE_BASIC_INFO respectively.
    unsafe {
        if GetFileInformationByHandle(handle, &mut info) == 0 ||
            GetFileInformationByHandleEx(handle, FILE_BASIC_INFO, std::ptr::addr_of_mut!(basic).cast(),
                std::mem::size_of::<BasicInfo>() as u32) == 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok((file.metadata()?, (info.volume, info.index_high, info.index_low, basic.change)))
}
