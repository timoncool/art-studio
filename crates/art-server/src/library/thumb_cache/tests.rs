use std::fs::File;
use std::sync::Barrier;
use std::thread;

use super::*;
use crate::library::tests::new_work;

#[test]
fn each_key_field_changes_the_name() {
    let time = UNIX_EPOCH - Duration::from_secs(1);
    let source = Path::new("a/image.png");
    let key = thumb_name("work", 192, source, 10, time);
    assert_eq!(key, thumb_name("work", 192, source, 10, time));
    for (field, changed) in [
        ("work ID", thumb_name("Work", 192, source, 10, time)),
        ("bucket", thumb_name("work", 384, source, 10, time)),
        ("source path", thumb_name("work", 192, Path::new("b/image.png"), 10, time)),
        ("byte length", thumb_name("work", 192, source, 11, time)),
        ("modification time", thumb_name("work", 192, source, 10, UNIX_EPOCH)),
    ] {
        assert_ne!(changed, key, "changing {field} must change the key");
    }
    assert_eq!(thumb_owner(&key), Some("work"));
}

#[test]
fn a_hit_refreshes_only_mtime_and_does_not_decode_the_source() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::new(root.path().join("data"));
    let work = library.add(new_work("source", 1)).unwrap();
    let source = library.image(&work.id).unwrap();
    let thumb = library.thumb(&work.id, 100).unwrap();
    let cached = fs::read(&thumb).unwrap();
    let signature = source_signature(&source).unwrap();
    let invalid_png = vec![0; signature.0 as usize];
    fs::write(&source, &invalid_png).unwrap();
    File::options().write(true).open(&source).unwrap().set_modified(signature.1).unwrap();
    assert_eq!(source_signature(&source).unwrap(), signature);
    assert!(image::open(&source).is_err());

    let old = SystemTime::now() - THUMB_RETENTION - Duration::from_secs(60);
    File::options().write(true).open(&thumb).unwrap().set_modified(old).unwrap();
    assert_eq!(library.thumb(&work.id, 192).unwrap(), thumb);
    assert_ne!(fs::metadata(&thumb).unwrap().modified().unwrap(), old);
    assert_eq!(library.prune_thumbs().unwrap(), ThumbPrune::default());
    assert_eq!(fs::read(&thumb).unwrap(), cached);
    assert_eq!(fs::read(&source).unwrap(), invalid_png);
    assert_eq!(source_signature(&source).unwrap(), signature);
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
    let blocked = first.with_file_name(thumb_name(&work.id, 192, &source, length, modified));
    fs::create_dir(&blocked).unwrap();

    assert!(matches!(library.thumb(&work.id, 192), Err(LibraryError::Io(_))));
    assert!(blocked.is_dir());
    assert_eq!(fs::read(&first).unwrap(), valid);
    assert_eq!(fs::read_dir(first.parent().unwrap()).unwrap().count(), 2);
}
