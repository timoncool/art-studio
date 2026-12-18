use std::fs::File;
use std::sync::Barrier;
use std::thread;

use super::*;
use crate::library::tests::new_work;

#[test]
fn each_key_field_changes_the_name() {
    let time = UNIX_EPOCH - Duration::from_secs(1);
    let source = Path::new("a/image.png");
    let bytes = b"first";
    let key = thumb_name("work", 192, source, 10, time, bytes);
    assert_eq!(key, thumb_name("work", 192, source, 10, time, bytes));
    for (field, changed) in [
        ("work ID", thumb_name("Work", 192, source, 10, time, bytes)),
        ("bucket", thumb_name("work", 384, source, 10, time, bytes)),
        ("source path", thumb_name("work", 192, Path::new("b/image.png"), 10, time, bytes)),
        ("byte length", thumb_name("work", 192, source, 11, time, bytes)),
        ("modification time", thumb_name("work", 192, source, 10, UNIX_EPOCH, bytes)),
        ("source bytes", thumb_name("work", 192, source, 10, time, b"other")),
    ] {
        assert_ne!(changed, key, "changing {field} must change the key");
    }
    assert_eq!(thumb_owner(&key), Some("work"));
}

#[test]
fn a_hit_refreshes_only_mtime() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let source = library.image(&work.id).unwrap();
    let thumb = library.thumb(&work.id, 100).unwrap();
    let cached = fs::read(&thumb).unwrap();
    let signature = source_signature(&source).unwrap();
    let original = fs::read(&source).unwrap();

    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&thumb).unwrap().set_modified(old).unwrap();
    assert_eq!(library.thumb(&work.id, 192).unwrap(), thumb);
    assert_ne!(fs::metadata(&thumb).unwrap().modified().unwrap(), old);
    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune::default());
    assert_eq!(fs::read(&thumb).unwrap(), cached);
    assert_eq!(fs::read(&source).unwrap(), original);
    assert_eq!(source_signature(&source).unwrap(), signature);
}

#[test]
fn replacement_during_validation_neither_returns_nor_publishes_a_stale_thumbnail() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let library = Library::new(data.clone());
    let work = library.add(new_work("source", 1)).unwrap();
    let source = library.image(&work.id).unwrap();
    let mut original = fs::read(&source).unwrap();
    let mut replacement = crate::library::files::dynamic(crate::library::files::decode_png(&original).unwrap().0).unwrap().into_rgb8();
    replacement.put_pixel(0, 0, image::Rgb([2, 0, 0]));
    let mut encoded = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(replacement).write_to(&mut encoded, image::ImageFormat::Png).unwrap();
    let mut changed = encoded.into_inner();
    let length = original.len().max(changed.len());
    original.resize(length, 0);
    changed.resize(length, 0);
    fs::write(&source, &original).unwrap();
    let signature = source_signature(&source).unwrap();
    let first = library.thumb(&work.id, 192).unwrap();
    let cached = fs::read(&first).unwrap();
    let cached_mtime = fs::metadata(&first).unwrap().modified().unwrap();

    for width in [192, 384] {
        fs::write(&source, &original).unwrap();
        File::options().write(true).open(&source).unwrap().set_modified(signature.1).unwrap();
        let result = library.thumb_with_snapshot_hook(&work.id, width, || {
            fs::write(&source, &changed).unwrap();
            File::options().write(true).open(&source).unwrap().set_modified(signature.1).unwrap();
            assert_eq!(source_signature(&source).unwrap(), signature);
        });
        assert!(matches!(result, Err(LibraryError::Io(_))));
        assert_eq!(fs::read(&first).unwrap(), cached);
        assert_eq!(fs::metadata(&first).unwrap().modified().unwrap(), cached_mtime);
        let stale = thumb_name(&work.id, 384, &source, signature.0, signature.1, &original);
        assert!(!first.with_file_name(stale).exists());
    }

    drop(library);
    let library = Library::new(data);
    let second = library.thumb(&work.id, 192).unwrap();
    assert_ne!(first, second);
    assert_eq!(image::open(&second).unwrap().into_rgb8().get_pixel(0, 0).0, [2, 0, 0]);
    assert_ne!(library.thumb(&work.id, 384).unwrap(), second);
    assert_eq!(fs::read(&source).unwrap(), changed);
}

#[test]
fn prune_removes_only_expired_owned_files() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune::default());
    let work = library.add(new_work("source", 1)).unwrap();
    let source = library.image(&work.id).unwrap();
    let original = fs::read(&source).unwrap();
    let expired = library.thumb(&work.id, 192).unwrap();
    let recent = library.thumb(&work.id, 384).unwrap();
    let dir = expired.parent().unwrap();
    let unrelated = dir.join(format!("{}-192-not-a-digest.webp", work.id));
    fs::write(&unrelated, b"unrelated").unwrap();
    let named_directory = dir.join(format!("{}-768.webp", work.id));
    fs::create_dir(&named_directory).unwrap();
    let now = SystemTime::now();
    let old = now - Duration::from_secs(31 * 24 * 60 * 60);
    let young = now - Duration::from_secs(29 * 24 * 60 * 60);
    for (path, modified) in [(&expired, old), (&recent, young), (&unrelated, old), (&source, old)] {
        File::options().write(true).open(path).unwrap().set_modified(modified).unwrap();
    }
    let source_modified = fs::metadata(&source).unwrap().modified().unwrap();
    #[cfg(unix)]
    let link = {
        let link = dir.join(format!("{}-1536.webp", work.id));
        std::os::unix::fs::symlink(&source, &link).unwrap();
        link
    };

    let bytes = fs::metadata(&expired).unwrap().len();
    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 1, bytes });
    assert!(!expired.exists());
    assert!(recent.is_file());
    assert_eq!(fs::read(unrelated).unwrap(), b"unrelated");
    assert!(named_directory.is_dir());
    #[cfg(unix)]
    assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
    assert_eq!(fs::read(&source).unwrap(), original);
    assert_eq!(fs::metadata(source).unwrap().modified().unwrap(), source_modified);
}

#[test]
fn prune_rejects_a_directory_replaced_after_open() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let expired = library.thumb(&work.id, 192).unwrap();
    let original = fs::read(&expired).unwrap();
    let dir = expired.parent().unwrap();
    let moved = dir.with_file_name("moved-thumbs");
    let name = expired.file_name().unwrap();
    let cutoff = SystemTime::now() - THUMB_RETENTION;
    let old = cutoff - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();

    let guard = library.lock_thumbs().unwrap();
    let result = library.sweep_thumbs_with_hooks(
        &guard, None, Some(cutoff),
        || {
            fs::rename(dir, &moved).unwrap();
            fs::create_dir(dir).unwrap();
            fs::write(&expired, b"replacement").unwrap();
            File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
        },
        || panic!("the identity check accepted a replacement directory"),
    );

    assert!(matches!(result, Err(LibraryError::Io(error)) if error.contains("directory changed")));
    assert_eq!(fs::read(&expired).unwrap(), b"replacement");
    assert_eq!(fs::read(moved.join(name)).unwrap(), original);
}

#[test]
fn prune_keeps_using_the_open_directory_after_the_identity_check() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let expired = library.thumb(&work.id, 192).unwrap();
    let original_only = library.thumb(&work.id, 384).unwrap();
    let recent = library.thumb(&work.id, 768).unwrap();
    let recent_contents = fs::read(&recent).unwrap();
    let replacement_only = recent.with_file_name(format!("{}-1536.webp", work.id));
    let dir = expired.parent().unwrap();
    let moved = dir.with_file_name("moved-thumbs");
    let cutoff = SystemTime::now() - THUMB_RETENTION;
    let old = cutoff - Duration::from_secs(60);
    let mut bytes = 0;
    for path in [&expired, &original_only] {
        File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
        bytes += fs::metadata(path).unwrap().len();
    }

    let guard = library.lock_thumbs().unwrap();
    let stats = library.sweep_thumbs_with_hooks(
        &guard, None, Some(cutoff), || {},
        || {
            fs::rename(dir, &moved).unwrap();
            fs::create_dir(dir).unwrap();
            for (path, contents) in [(&expired, "same name"), (&replacement_only, "only in replacement")] {
                fs::write(path, contents).unwrap();
                File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
            }
        },
    ).unwrap();

    assert_eq!(stats, ThumbPrune { removed: 2, bytes });
    for path in [&expired, &original_only] {
        assert!(!moved.join(path.file_name().unwrap()).try_exists().unwrap());
    }
    assert_eq!(fs::read(moved.join(recent.file_name().unwrap())).unwrap(), recent_contents);
    assert_eq!(fs::read(&expired).unwrap(), b"same name");
    assert_eq!(fs::read(&replacement_only).unwrap(), b"only in replacement");
}

#[cfg(windows)]
#[test]
fn prune_skips_a_recent_thumbnail_open_without_delete_sharing() {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_SHARE_READ: u32 = 1;
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let recent = library.thumb(&work.id, 192).unwrap();
    let expired = library.thumb(&work.id, 384).unwrap();
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
    let bytes = fs::metadata(&expired).unwrap().len();
    let recent_contents = fs::read(&recent).unwrap();
    let mut reader = File::options().read(true).share_mode(FILE_SHARE_READ).open(&recent).unwrap();

    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 1, bytes });
    assert!(!expired.try_exists().unwrap());
    assert!(recent.is_file());
    let mut contents = Vec::new();
    reader.read_to_end(&mut contents).unwrap();
    assert_eq!(contents, recent_contents);
}

#[cfg(windows)]
mod attribute_acl {
    use std::ffi::c_void;
    use std::io;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, RawHandle};
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::{ACL, EqualSid, GetSecurityDescriptorDacl, GetSecurityDescriptorOwner};

    use super::{ErrorKind, File, Path, PathBuf, cache_dir, thread};

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl: *const u16, revision: u32, descriptor: *mut *mut c_void, size: *mut u32,
        ) -> i32;
        fn GetSecurityInfo(
            handle: RawHandle, object_type: u32, information: u32, owner: *mut *mut c_void,
            group: *mut *mut c_void, dacl: *mut *mut c_void, sacl: *mut *mut c_void,
            descriptor: *mut *mut c_void,
        ) -> u32;
        fn SetKernelObjectSecurity(handle: RawHandle, information: u32, descriptor: *mut c_void) -> i32;
    }

    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_LIST_DIRECTORY: u32 = 1;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_SHARE_READ: u32 = 1;
    const FILE_SHARE_WRITE: u32 = 2;
    const FILE_SHARE_DELETE: u32 = 4;
    const READ_CONTROL: u32 = 0x0002_0000;
    const WRITE_DAC: u32 = 0x0004_0000;
    const OWNER_SECURITY_INFORMATION: u32 = 1;
    const DACL_SECURITY_INFORMATION: u32 = 4;
    const SE_FILE_OBJECT: u32 = 1;

    struct Descriptor(*mut c_void);

    impl Descriptor {
        fn read(file: &File) -> io::Result<Self> {
            let mut descriptor = Self(null_mut());
            let status = unsafe {
                GetSecurityInfo(
                    file.as_raw_handle(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    null_mut(), null_mut(), null_mut(), null_mut(), &mut descriptor.0,
                )
            };
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            Ok(descriptor)
        }

        fn owner(&self) -> io::Result<*mut c_void> {
            let mut owner = null_mut();
            let mut defaulted = 0;
            if unsafe { GetSecurityDescriptorOwner(self.0, &mut owner, &mut defaulted) } == 0 {
                return Err(io::Error::last_os_error());
            }
            assert!(!owner.is_null(), "the temporary object has no owner SID");
            Ok(owner)
        }

        fn dacl_bytes(&self) -> io::Result<&[u8]> {
            let mut dacl: *mut ACL = null_mut();
            let mut present = 0;
            let mut defaulted = 0;
            if unsafe { GetSecurityDescriptorDacl(self.0, &mut present, &mut dacl, &mut defaulted) } == 0 {
                return Err(io::Error::last_os_error());
            }
            if present == 0 || dacl.is_null() {
                return Ok(&[]);
            }
            Ok(unsafe { std::slice::from_raw_parts(dacl.cast(), usize::from((*dacl).AclSize)) })
        }

        fn apply(&self, file: &File) -> io::Result<()> {
            let set = unsafe { SetKernelObjectSecurity(file.as_raw_handle(), DACL_SECURITY_INFORMATION, self.0) };
            if set == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe { LocalFree(self.0) };
        }
    }

    pub(super) struct RestoreDacl {
        path: PathBuf,
        file: File,
        original: Descriptor,
    }

    impl Drop for RestoreDacl {
        fn drop(&mut self) {
            let result = self.original.apply(&self.file).and_then(|()| {
                let restored = Descriptor::read(&self.file)?;
                if restored.dacl_bytes()? != self.original.dacl_bytes()? {
                    return Err(io::Error::other("restored DACL differs from original"));
                }
                Ok(())
            });
            if let Err(error) = result {
                if thread::panicking() {
                    eprintln!("[ERROR] restoring DACL for {}: {error}", self.path.display());
                } else {
                    panic!("restoring DACL for {}: {error}", self.path.display());
                }
            }
        }
    }

    fn deny_access(path: &Path, access: u32) -> RestoreDacl {
        let sddl: Vec<u16> = format!("D:(D;;0x{access:x};;;WD)(A;;FA;;;OW)")
            .encode_utf16().chain([0]).collect();
        let mut denied = Descriptor(null_mut());
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut denied.0, null_mut())
        };
        assert_ne!(converted, 0, "{}", io::Error::last_os_error());
        let file = File::options()
            .access_mode(READ_CONTROL | WRITE_DAC)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
            .unwrap();
        let original = Descriptor::read(&file).unwrap();
        let restore = RestoreDacl { path: path.to_path_buf(), file, original };
        denied.apply(&restore.file).unwrap();
        let applied = Descriptor::read(&restore.file).unwrap();
        assert_eq!(applied.dacl_bytes().unwrap(), denied.dacl_bytes().unwrap(), "{}", path.display());
        assert_ne!(
            unsafe { EqualSid(applied.owner().unwrap(), restore.original.owner().unwrap()) },
            0, "owner changed for {}", path.display(),
        );
        restore
    }

    pub(super) fn with_directory_attribute_reads_denied(path: &Path, check: impl FnOnce(File)) {
        let parent_path = path.parent().unwrap();
        let grandparent = cache_dir::open(parent_path.parent().unwrap(), None, false).unwrap();
        let parent = cache_dir::open(parent_path, Some(&grandparent), false).unwrap();
        let open_attributes = |enumerate| {
            cache_dir::open_for_attribute_probe(&parent, path.file_name().unwrap(), enumerate)
        };
        assert!(cache_dir::is_ntfs(&open_attributes(false).unwrap()).unwrap(), "test requires NTFS");

        // NTFS can grant a child attribute-only open through the parent's listing right.
        let parent_acl = deny_access(parent_path, FILE_LIST_DIRECTORY);
        let target_acl = deny_access(path, FILE_READ_ATTRIBUTES);
        let list_error = cache_dir::open(parent_path, Some(&grandparent), true).unwrap_err();
        assert_eq!(list_error.kind(), ErrorKind::PermissionDenied, "{list_error}");
        let error = open_attributes(false).expect_err("FILE_READ_ATTRIBUTES must be denied");
        assert_eq!(error.kind(), ErrorKind::PermissionDenied, "{error}");
        let error = open_attributes(true).expect_err("FILE_LIST_DIRECTORY must not grant FILE_READ_ATTRIBUTES");
        assert_eq!(error.kind(), ErrorKind::PermissionDenied, "{error}");
        check(cache_dir::open(path, Some(&parent), true).unwrap());
        drop(target_acl);
        drop(parent_acl);
        drop(open_attributes(false).unwrap());
    }

    pub(super) fn deny_attribute_reads(path: &Path) -> RestoreDacl {
        deny_access(path, FILE_READ_ATTRIBUTES)
    }
}

#[cfg(windows)]
#[test]
fn prune_and_trash_handle_thumbnails_with_attribute_reads_denied() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let image = library.image(&work.id).unwrap();
    let sidecar = super::super::files::sidecar_of(&image);
    let recent = library.thumb(&work.id, 192).unwrap();
    let expired = library.thumb(&work.id, 384).unwrap();
    let unrestricted = library.thumb(&work.id, 768).unwrap();
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    let mut bytes = 0;
    for path in [&expired, &unrestricted] {
        File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
        bytes += fs::metadata(path).unwrap().len();
    }

    let recent_acl = attribute_acl::deny_attribute_reads(&recent);
    let expired_acl = attribute_acl::deny_attribute_reads(&expired);
    let dir = super::cache_dir::open(recent.parent().unwrap(), None, true).unwrap();
    for path in [&recent, &expired] {
        let file = super::cache_dir::open_for_delete(&dir, path.file_name().unwrap()).unwrap();
        let error = file.metadata().unwrap_err();
        assert_eq!(error.kind(), ErrorKind::PermissionDenied);
    }

    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 2, bytes });
    // NTFS completes legacy deletion after the last handle closes.
    drop(expired_acl);
    let remaining = fs::read_dir(recent.parent().unwrap()).unwrap()
        .map(|entry| entry.unwrap().path()).collect::<Vec<_>>();
    assert_eq!(remaining, std::slice::from_ref(&recent));
    library.trash(&work.id).unwrap();
    drop(recent_acl);
    for path in [recent, image, sidecar] {
        assert!(!path.try_exists().unwrap());
    }
}

#[cfg(windows)]
#[test]
fn prune_and_trash_do_not_need_to_read_cache_ancestor_attributes() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let library = Library::new(data.clone());
    let work = library.add(new_work("source", 1)).unwrap();
    let image = library.image(&work.id).unwrap();
    let sidecar = super::super::files::sidecar_of(&image);
    assert!(image.is_file());
    assert!(sidecar.is_file());
    let expired = library.thumb(&work.id, 192).unwrap();
    let recent = library.thumb(&work.id, 384).unwrap();
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
    let bytes = fs::metadata(&expired).unwrap().len();

    let cache = data.join("cache");
    attribute_acl::with_directory_attribute_reads_denied(&cache, |_listing| {
        assert_eq!(fs::read_dir(recent.parent().unwrap()).unwrap().count(), 2);
        assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 1, bytes });
        assert!(!expired.try_exists().unwrap());
        assert!(recent.is_file());
        library.trash(&work.id).unwrap();
        for path in [recent, image, sidecar] {
            assert!(!path.try_exists().unwrap());
        }
    });
}

#[cfg(windows)]
#[test]
fn prune_and_trash_can_list_thumbs_without_attribute_access() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let image = library.image(&work.id).unwrap();
    let sidecar = super::super::files::sidecar_of(&image);
    assert!(image.is_file());
    assert!(sidecar.is_file());
    let expired = library.thumb(&work.id, 192).unwrap();
    let recent = library.thumb(&work.id, 384).unwrap();
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
    let bytes = fs::metadata(&expired).unwrap().len();

    let thumbs = expired.parent().unwrap();
    attribute_acl::with_directory_attribute_reads_denied(thumbs, |listing| {
        let names = super::cache_dir::candidates(&listing, None).unwrap();
        assert_eq!(names.len(), 2);
        for path in [&expired, &recent] {
            assert!(names.iter().any(|name| name.as_os_str() == path.file_name().unwrap()));
        }
        drop(listing);

        assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 1, bytes });
        assert!(!expired.try_exists().unwrap());
        assert!(recent.is_file());
        library.trash(&work.id).unwrap();
        for path in [recent, image, sidecar] {
            assert!(!path.try_exists().unwrap());
        }
    });
}

#[cfg(windows)]
#[test]
fn prune_and_trash_remove_readonly_thumbnails() {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_SHARE_READ: u32 = 1;
    const FILE_SHARE_DELETE: u32 = 4;

    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let image = library.image(&work.id).unwrap();
    let sidecar = super::super::files::sidecar_of(&image);
    let expired = library.thumb(&work.id, 192).unwrap();
    let recent = library.thumb(&work.id, 384).unwrap();
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
    let original = fs::read(&expired).unwrap();
    for path in [&expired, &recent] {
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(path, permissions).unwrap();
    }
    let mut reader = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
        .open(&expired)
        .unwrap();

    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune { removed: 1, bytes: original.len() as u64 });
    assert!(!expired.try_exists().unwrap());
    assert_eq!(library.thumb(&work.id, 192).unwrap(), expired);
    assert_eq!(fs::read(&expired).unwrap(), original);
    let mut contents = Vec::new();
    reader.read_to_end(&mut contents).unwrap();
    assert_eq!(contents, original);
    assert!(fs::metadata(&recent).unwrap().permissions().readonly());
    library.trash(&work.id).unwrap();
    for path in [expired, recent, image, sidecar] {
        assert!(!path.try_exists().unwrap());
    }
}

#[cfg(unix)]
#[test]
fn prune_and_trash_do_not_need_to_list_cache_ancestors() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let library = Library::new(data.clone());
    let work = library.add(new_work("source", 1)).unwrap();
    let image = library.image(&work.id).unwrap();
    let sidecar = super::super::files::sidecar_of(&image);
    let expired = library.thumb(&work.id, 192).unwrap();
    let recent = library.thumb(&work.id, 384).unwrap();
    let cache = data.join("cache");
    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&expired).unwrap().set_modified(old).unwrap();
    let bytes = fs::metadata(&expired).unwrap().len();
    let data_permissions = fs::metadata(&data).unwrap().permissions();
    let cache_permissions = fs::metadata(&cache).unwrap().permissions();

    fs::set_permissions(&cache, fs::Permissions::from_mode(0o111)).unwrap();
    fs::set_permissions(&data, fs::Permissions::from_mode(0o311)).unwrap();
    let data_listing = fs::read_dir(&data);
    let cache_listing = fs::read_dir(&cache);
    let pruning = library.prune_thumbs();
    let expired_exists = expired.try_exists();
    let recent_exists = recent.try_exists();
    let trashing = library.trash(&work.id);
    fs::set_permissions(&data, data_permissions).unwrap();
    fs::set_permissions(&cache, cache_permissions).unwrap();

    if unsafe { libc::geteuid() } != 0 {
        for listing in [data_listing, cache_listing] {
            assert_eq!(listing.expect_err("ancestor must not be listable").kind(), ErrorKind::PermissionDenied);
        }
    }
    assert_eq!(pruning.unwrap(), ThumbPrune { removed: 1, bytes });
    assert!(!expired_exists.unwrap());
    assert!(recent_exists.unwrap());
    trashing.unwrap();
    for path in [recent, image, sidecar] {
        assert!(!path.try_exists().unwrap());
    }
}

#[test]
fn removal_for_a_work_includes_all_versions_and_old_names() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let other = library.add(new_work("other", 2)).unwrap();
    let source = library.image(&work.id).unwrap();
    let first = library.thumb(&work.id, 192).unwrap();
    let other_thumb = library.thumb(&other.id, 192).unwrap();
    File::options().write(true).open(&source).unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
    let second = library.thumb(&work.id, 192).unwrap();
    assert_ne!(first, second);
    let old_name = first.with_file_name(format!("{}-192.webp", work.id));
    fs::copy(&first, &old_name).unwrap();

    let guard = library.lock_thumbs().unwrap();
    library.remove_thumbs(&guard, &work.id).unwrap();
    for path in [first, second, old_name] {
        assert!(!path.exists());
    }
    assert!(other_thumb.is_file());
    assert!(source.is_file());
}

#[test]
fn concurrent_hits_and_pruning_leave_a_complete_thumbnail() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let thumb = library.thumb(&work.id, 192).unwrap();
    File::options().write(true).open(&thumb).unwrap()
        .set_modified(SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60)).unwrap();

    let start = Barrier::new(5);
    thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                start.wait();
                let path = library.thumb(&work.id, 192).unwrap();
                assert_eq!(path, thumb);
                assert_eq!(image::open(&path).unwrap().width(), 16);
            });
        }
        start.wait();
        library.prune_thumbs().unwrap();
    });
    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune::default());
}

#[test]
fn a_blocked_destination_leaves_an_earlier_valid_version_intact() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let source = library.image(&work.id).unwrap();
    let first = library.thumb(&work.id, 192).unwrap();
    let valid = fs::read(&first).unwrap();
    File::options().write(true).open(&source).unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
    let (length, modified) = source_signature(&source).unwrap();
    let source_bytes = fs::read(&source).unwrap();
    let blocked = first.with_file_name(thumb_name(&work.id, 192, &source, length, modified, &source_bytes));
    fs::create_dir(&blocked).unwrap();

    assert!(matches!(library.thumb(&work.id, 192), Err(LibraryError::Io(_))));
    assert!(blocked.is_dir());
    assert_eq!(fs::read(&first).unwrap(), valid);
    assert_eq!(fs::read_dir(first.parent().unwrap()).unwrap().count(), 2);
}
