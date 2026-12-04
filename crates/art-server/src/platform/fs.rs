use std::{fs::File, io::Write, path::Path};

use tempfile::TempPath;

/// The caller owns parent creation and synchronization of read-modify-write operations.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_with(path, |file| file.write_all(bytes))
}

pub(crate) fn write_atomic_with(path: &Path, write: impl FnOnce(&mut File) -> std::io::Result<()>) -> Result<(), String> {
    write_staged(path, write, |staged, target| staged.persist(target))
}

pub(crate) fn write_atomic_new_with(path: &Path, write: impl FnOnce(&mut File) -> std::io::Result<()>) -> Result<(), String> {
    write_staged(path, write, |staged, target| staged.persist_noclobber(target))
}

#[cfg(windows)]
fn windows_write_target(path: &Path) -> Result<std::path::PathBuf, String> {
    use std::{
        ffi::OsString,
        os::windows::ffi::{OsStrExt, OsStringExt},
        path::{Component, Prefix},
    };

    if matches!(path.components().next(), Some(Component::Prefix(prefix))
        if prefix.kind().is_verbatim() || matches!(prefix.kind(), Prefix::DeviceNS(_)))
    {
        if path.as_os_str().as_encoded_bytes().contains(&0) {
            return Err(format!("{}: file paths cannot contain NUL", path.display()));
        }
        return Ok(path.to_path_buf());
    }

    // Verbatim paths do not apply Win32's final-component alias rules.
    let invalid_name = || format!("{}: expected an unambiguous file name", path.display());
    let name = path.file_name()
        .filter(|name| {
            let bytes = name.as_encoded_bytes();
            Path::new(*name).file_name() == Some(*name)
                && path.as_os_str().as_encoded_bytes().ends_with(bytes)
                && !bytes.ends_with(b".") && !bytes.ends_with(b" ")
        })
        .ok_or_else(&invalid_name)?;

    // GetFullPathNameW resolves the entire path lexically without querying ancestor names.
    let absolute = std::path::absolute(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if !absolute.is_absolute() || absolute.file_name() != Some(name) {
        return Err(invalid_name());
    }
    let Some(Component::Prefix(prefix)) = absolute.components().next() else {
        return Err(invalid_name());
    };
    let (extended_prefix, skip) = match prefix.kind() {
        Prefix::Disk(_) => (r"\\?\", 0),
        Prefix::UNC(..) => (r"\\?\UNC\", 2),
        _ => return Err(invalid_name()),
    };

    // Either spelling can expose a directory suffix that would select a neighbor in the other namespace.
    if path.components().chain(absolute.components()).any(|component| {
        let name = match component {
            Component::Normal(name) => name,
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::UNC(_, share) => share,
                _ => return false,
            },
            _ => return false,
        };
        let bytes = name.as_encoded_bytes();
        bytes.ends_with(b".") || bytes.ends_with(b" ")
    }) {
        return Err(format!("{}: expected an unambiguous parent path", path.display()));
    }

    let wide: Vec<u16> = extended_prefix.encode_utf16()
        .chain(absolute.as_os_str().encode_wide().skip(skip))
        .collect();
    Ok(OsString::from_wide(&wide).into())
}

fn write_staged(
    path: &Path,
    write: impl FnOnce(&mut File) -> std::io::Result<()>,
    publish: impl FnOnce(TempPath, &Path) -> Result<(), tempfile::PathPersistError>,
) -> Result<(), String> {
    #[cfg(windows)]
    let extended_target = windows_write_target(path)?;
    #[cfg(windows)]
    let target = extended_target.as_path();
    #[cfg(windows)]
    let parent = target.parent().filter(|parent| parent.is_absolute())
        .ok_or_else(|| format!("{}: expected an absolute parent path", path.display()))?;
    #[cfg(not(windows))]
    let target = path;
    #[cfg(not(windows))]
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    // A unique sibling prevents collisions and keeps publication on the same filesystem.
    let mut staged = tempfile::Builder::new()
        .prefix(".atomic-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    if let Err(error) = write(staged.as_file_mut()).and_then(|()| staged.as_file().sync_all()) {
        return Err(cleanup(staged.into_temp_path(), format!("{}: {error}", path.display())));
    }
    // An open handle to a published file can block a concurrent replacement on Windows.
    match publish(staged.into_temp_path(), target) {
        Ok(()) => Ok(()),
        Err(error) => Err(cleanup(error.path, format!("{}: {}", path.display(), error.error))),
    }
}

fn cleanup(staged: TempPath, cause: String) -> String {
    let path = staged.to_path_buf();
    match staged.close() {
        Ok(()) => cause,
        Err(error) => format!("{cause}; {}: {error}", path.display()),
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs, io,
        sync::{Arc, Barrier},
    };

    use super::*;

    fn files(dir: &Path) -> Vec<std::path::PathBuf> {
        let mut files = fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().path()).collect::<Vec<_>>();
        files.sort();
        files
    }

    #[test]
    fn creates_and_replaces_a_file_without_leaving_staging_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("словарь.json");
        write_atomic(&path, b"first\x00\xff").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"first\x00\xff");
        write_atomic(&path, b"next").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"next");
        write_atomic(&path, b"").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"");
        assert_eq!(files(dir.path()), vec![path]);
    }

    #[test]
    fn a_partial_write_keeps_the_previous_file_and_removes_the_staging_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.tmp");
        fs::write(&path, b"previous").unwrap();
        let error = write_atomic_with(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("injected write failure"))
        })
        .unwrap_err();
        assert!(error.contains(&path.display().to_string()) && error.contains("injected write failure"));
        assert_eq!(fs::read(&path).unwrap(), b"previous");
        assert_eq!(files(dir.path()), vec![path]);
    }

    #[test]
    fn a_failed_first_write_does_not_publish_a_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("project.json");
        let error = write_atomic_with(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("injected write failure"))
        })
        .unwrap_err();
        assert!(error.contains("injected write failure"));
        assert!(!path.exists());
        assert!(files(dir.path()).is_empty());
    }

    #[test]
    fn publication_failure_preserves_the_destination_and_cleans_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("directory");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("keep.txt"), b"keep").unwrap();
        let error = write_atomic(&path, b"replacement").unwrap_err();
        assert!(error.contains(&path.display().to_string()));
        assert_eq!(fs::read(path.join("keep.txt")).unwrap(), b"keep");
        assert_eq!(files(dir.path()), vec![path]);
    }

    #[test]
    fn a_missing_parent_is_reported_without_creating_directories() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing").join("state.json");
        let error = write_atomic(&path, b"state").unwrap_err();
        assert!(error.contains(&path.display().to_string()));
        assert!(files(dir.path()).is_empty());
    }

    #[test]
    fn simultaneous_saves_with_the_same_stem_keep_each_files_contents() {
        let dir = tempfile::tempdir().unwrap();
        let ready = Arc::new(Barrier::new(3));
        let release = Arc::new(Barrier::new(3));
        std::thread::scope(|scope| {
            let one = |name: &str, contents: &'static [u8]| {
                let path = dir.path().join(name);
                let ready = ready.clone();
                let release = release.clone();
                scope.spawn(move || {
                    write_atomic_with(&path, |file| {
                        file.write_all(contents)?;
                        ready.wait();
                        release.wait();
                        Ok(())
                    })
                    .unwrap();
                    path
                })
            };
            let json = one("work.json", b"card");
            let text = one("work.txt", b"transcript");
            ready.wait();
            let unpublished = !dir.path().join("work.json").exists() && !dir.path().join("work.txt").exists();
            release.wait();
            assert_eq!(fs::read(json.join().unwrap()).unwrap(), b"card");
            assert_eq!(fs::read(text.join().unwrap()).unwrap(), b"transcript");
            assert!(unpublished);
        });
        assert_eq!(files(dir.path()).len(), 2);
    }

    #[test]
    fn competing_saves_keep_a_complete_result_and_report_rejected_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("project.json");
        fs::write(&path, b"previous").unwrap();
        let barrier = Arc::new(Barrier::new(2));
        let first = vec![b'a'; 128 * 1024];
        let second = vec![b'b'; 128 * 1024];
        let results = std::thread::scope(|scope| {
            let mut writers = Vec::new();
            for contents in [&first, &second] {
                let barrier = barrier.clone();
                let path = &path;
                writers.push(scope.spawn(move || {
                    write_atomic_with(path, |file| {
                        file.write_all(contents)?;
                        barrier.wait();
                        Ok(())
                    })
                }));
            }
            writers.into_iter().map(|writer| writer.join().unwrap()).collect::<Vec<_>>()
        });
        assert!(results.iter().any(Result::is_ok));
        for error in results.into_iter().filter_map(Result::err) {
            assert!(error.contains(&path.display().to_string()));
        }
        let saved = fs::read(&path).unwrap();
        assert!(saved == first || saved == second);
        assert_eq!(files(dir.path()), vec![path]);
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_lock_preserves_the_old_file_and_reports_the_failure() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.json");
        fs::write(&path, b"previous").unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        let error = write_atomic(&path, b"replacement").unwrap_err();
        assert!(error.contains(&path.display().to_string()));
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), b"previous");
        assert_eq!(files(dir.path()), vec![path]);
    }

    #[cfg(windows)]
    #[test]
    fn normal_unc_target_is_extended_without_an_existing_share() {
        let path = Path::new(r"\\art-studio-lexical.invalid/share/skip/../папка/./画.png");
        let target = windows_write_target(path).unwrap();
        assert_eq!(
            target.as_os_str(),
            Path::new(r"\\?\UNC\art-studio-lexical.invalid\share\папка\画.png").as_os_str(),
        );
        assert_eq!(
            target.parent().unwrap().as_os_str(),
            Path::new(r"\\?\UNC\art-studio-lexical.invalid\share\папка").as_os_str(),
        );

        for path in [
            r"\\art-studio-lexical.invalid\share\folder \state.json",
            r"\\art-studio-lexical.invalid\share\folder.\state.json",
        ] {
            let error = windows_write_target(Path::new(path)).unwrap_err();
            assert!(error.contains("expected an unambiguous parent path"), "{error}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_destination_over_max_path_preserves_atomic_write_semantics() {
        use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt};

        let dir = tempfile::tempdir().unwrap();
        let units = |path: &Path| path.as_os_str().encode_wide().count();
        let padding = 197usize.checked_sub(units(&dir.path().join("x"))).expect("short temporary root");
        let parent = dir.path().join("x".repeat(padding + 1));
        fs::create_dir(&parent).unwrap();
        let path = parent.join(format!("{}.png", "a".repeat(64)));
        assert!(!path.as_os_str().as_encoded_bytes().starts_with(br"\\?\"));
        assert_eq!(units(&parent), 197);
        assert_eq!(units(&path), 266);

        let verbatim_parent = parent.canonicalize().unwrap();
        write_atomic_new_with(&path, |file| {
            let staged = files(&verbatim_parent);
            assert_eq!(staged.len(), 1);
            assert!(units(&staged[0]) < 260);
            assert!(!path.exists());
            file.write_all(b"first\x00\xff")
        }).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"first\x00\xff");
        assert_eq!(files(&parent), vec![path.clone()]);

        write_atomic(&path, b"replacement").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"replacement");
        assert_eq!(files(&parent), vec![path.clone()]);

        write_atomic_new_with(&path, |file| file.write_all(b"no clobber")).unwrap_err();
        assert_eq!(fs::read(&path).unwrap(), b"replacement");
        assert_eq!(files(&parent), vec![path.clone()]);

        let error = write_atomic_with(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("injected write failure"))
        }).unwrap_err();
        assert!(error.contains("injected write failure"));
        assert_eq!(fs::read(&path).unwrap(), b"replacement");
        assert_eq!(files(&parent), vec![path.clone()]);

        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        let mut wrote_staging_file = false;
        let error = write_atomic_with(&path, |file| {
            file.write_all(b"blocked")?;
            wrote_staging_file = true;
            Ok(())
        }).unwrap_err();
        assert!(wrote_staging_file && error.contains(&path.display().to_string()));
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), b"replacement");
        assert_eq!(files(&parent), vec![path]);
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_relative_path_keeps_the_unicode_file_name() {
        let dir = tempfile::tempdir_in(".").unwrap();
        let child = dir.path().join("папка");
        fs::create_dir(&child).unwrap();
        let name = "словарь-画.json";
        let path = Path::new(dir.path().file_name().unwrap()).join("папка").join("..").join(name);
        assert!(path.is_relative());

        let target = dir.path().join(name);
        write_atomic(&path, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        write_atomic(&path, b"replacement").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"replacement");
        assert!(files(&child).is_empty());
        assert_eq!(files(dir.path()), vec![child, target]);
    }

    #[cfg(windows)]
    #[test]
    fn ambiguous_win32_file_names_are_rejected_before_staging() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("state.json");
        fs::write(&target, b"previous").unwrap();

        for name in ["state.json.", "state.json "] {
            let alias = dir.path().join(name);
            assert!(!alias.as_os_str().as_encoded_bytes().starts_with(br"\\?\"));
            assert_eq!(fs::read(&alias).unwrap(), b"previous");
            let error = write_atomic_with(&alias, |_| panic!("ambiguous name was staged")).unwrap_err();
            assert!(error.contains("expected an unambiguous file name"), "{error}");
            let error = write_atomic_new_with(&alias, |_| panic!("ambiguous name was staged")).unwrap_err();
            assert!(error.contains("expected an unambiguous file name"), "{error}");
            assert_eq!(fs::read(&alias).unwrap(), b"previous");
            assert_eq!(fs::read(&target).unwrap(), b"previous");
            assert_eq!(files(dir.path()), vec![target.clone()]);
        }
    }

    #[cfg(windows)]
    #[test]
    fn ambiguous_win32_parent_is_rejected_before_staging_without_touching_its_neighbor() {
        use std::os::windows::ffi::OsStrExt;

        let dir = tempfile::tempdir().unwrap();
        let verbatim_root = dir.path().canonicalize().unwrap();
        let neighbor_parent = verbatim_root.join("folder");
        let spaced_parent = verbatim_root.join("folder ");
        fs::create_dir(&neighbor_parent).unwrap();
        fs::create_dir(&spaced_parent).unwrap();
        let neighbor = neighbor_parent.join("state.json");
        let target = spaced_parent.join("state.json");
        fs::write(&neighbor, b"neighbor").unwrap();
        fs::write(&target, b"original").unwrap();

        let ordinary_neighbor = dir.path().join(r"folder\state.json");
        let ordinary_target = dir.path().join(r"folder \state.json");
        assert!(!ordinary_target.as_os_str().as_encoded_bytes().starts_with(br"\\?\"));
        assert!(ordinary_target.as_os_str().encode_wide().count() < 248);
        assert_eq!(fs::read(&ordinary_neighbor).unwrap(), b"neighbor");
        assert_eq!(fs::read(&ordinary_target).unwrap(), b"original");

        let error = write_atomic_with(&ordinary_target, |_| panic!("ambiguous parent was staged")).unwrap_err();
        assert!(error.contains("expected an unambiguous parent path"), "{error}");
        assert_eq!(fs::read(&ordinary_target).unwrap(), b"original");
        assert_eq!(fs::read(&ordinary_neighbor).unwrap(), b"neighbor");
        assert_eq!(files(&spaced_parent), vec![target.clone()]);
        assert_eq!(files(&neighbor_parent), vec![neighbor.clone()]);

        fs::remove_file(&neighbor).unwrap();
        assert_eq!(fs::read(&ordinary_neighbor).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read(&ordinary_target).unwrap(), b"original");
        let error = write_atomic_new_with(&ordinary_target, |_| panic!("ambiguous parent was staged")).unwrap_err();
        assert!(error.contains("expected an unambiguous parent path"), "{error}");
        assert_eq!(fs::read(&ordinary_target).unwrap(), b"original");
        assert!(files(&neighbor_parent).is_empty());
        assert_eq!(files(&spaced_parent), vec![target.clone()]);

        write_atomic(&target, b"verbatim replacement").unwrap();
        assert_eq!(fs::read(&ordinary_target).unwrap(), b"verbatim replacement");
        assert!(files(&neighbor_parent).is_empty());
        assert_eq!(files(&spaced_parent), vec![target]);
    }

    #[cfg(windows)]
    #[test]
    fn explicit_windows_verbatim_names_keep_their_suffixes() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().canonicalize().unwrap();
        let ordinary = dir.path().join("state.json");
        fs::write(&ordinary, b"ordinary").unwrap();

        for name in ["state.json.", "state.json "] {
            let target = parent.join(name);
            write_atomic_new_with(&target, |file| file.write_all(b"first")).unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"first");
            write_atomic(&target, b"replacement").unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"replacement");
            assert_eq!(fs::read(&ordinary).unwrap(), b"ordinary");
        }
        assert_eq!(files(&parent), vec![parent.join("state.json"), parent.join("state.json "), parent.join("state.json.")]);
    }
}
