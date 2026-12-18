//! Only explicitly selected works are converted. Never overwrite a destination.
use super::*;
use crate::platform::fs::write_atomic;
impl Library {
    pub(crate) fn convert_master(&self, id: &str, ext: &str) -> Result<String, LibraryError> {
        let format = match ext {
            "jph" => art_media::Format::Jph,
            "jxl" => art_media::Format::Jxl,
            "webp" => art_media::Format::Webp,
            _ => return Err(LibraryError::Image("invalid format".into())),
        };
        let work = self.get(id)?.work;
        let path = self.image(id)?;
        if path != self.works().join(&work.file)
            || !path.starts_with(self.works())
            || std::path::Path::new(&work.file)
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err(LibraryError::Io("invalid path".into()));
        }
        if path.extension().is_some_and(|v| v == ext) {
            return Ok(work.file);
        }
        let side = files::sidecar_of(&path);
        let old = std::fs::read(&path).map_err(|e| io(&path, e))?;
        let original = std::fs::read(&side).map_err(|e| io(&side, e))?;
        let mut row: serde_json::Value =
            serde_json::from_slice(&original).map_err(|e| io(&side, e))?;
        let dest = path.with_extension(ext);
        let new = std::path::Path::new(&work.file)
            .with_extension(ext)
            .to_string_lossy()
            .into_owned();
        if row["id"] != id || row["file"] != work.file {
            return Err(LibraryError::Io("stale record".into()));
        }
        row["file"] = new.clone().into();
        let side_bytes = serde_json::to_vec_pretty(&row).map_err(|e| io(&side, e))?;
        let (pixels, text, meta) = if old.starts_with(b"\x89PNG") {
            files::read_managed(std::fs::File::open(&path).map_err(|e| io(&path, e))?, id)?
        } else {
            art_media::read_master(std::io::Cursor::new(&old), Some(id))
                .map_err(LibraryError::NotPicture)?
        };
        let bytes = art_media::encode(
            &pixels,
            format,
            Some(art_media::Recipe {
                parameters: &text,
                embedded: &meta,
            }),
        )
        .map_err(LibraryError::Image)?;
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|e| io(&path, e))?;
        std::io::Write::write_all(&mut tmp, &bytes).map_err(|e| io(&path, e))?;
        tmp.as_file().sync_all().map_err(|e| io(&path, e))?;
        let check = tmp.reopen().map_err(|e| io(&path, e))?;
        if art_media::read_master(std::io::BufReader::new(check), Some(id))
            .map_err(LibraryError::NotPicture)?
            != (pixels, text, meta)
        {
            return Err(LibraryError::Image("lossless verification failed".into()));
        }
        let guard = self.index()?;
        let conn = guard.as_ref().unwrap();
        if self.image_of(conn, id)? != path
            || std::fs::read(&path).map_err(|e| io(&path, e))? != old
            || std::fs::read(&side).map_err(|e| io(&side, e))? != original
        {
            return Err(LibraryError::Io("source changed".into()));
        }
        let tx = conn.unchecked_transaction().map_err(|e| io(&path, e))?;
        if tx
            .execute(
                "UPDATE works SET file=?1 WHERE id=?2 AND file=?3",
                rusqlite::params![new, id, work.file],
            )
            .map_err(|e| io(&path, e))?
            != 1
        {
            return Err(LibraryError::Io("index changed".into()));
        }
        tmp.persist_noclobber(&dest).map_err(|e| io(&dest, e))?;
        if let Err(e) = write_atomic(&side, &side_bytes) {
            let _ = std::fs::remove_file(&dest);
            return Err(LibraryError::Io(e));
        }
        if let Err(e) = tx.commit() {
            write_atomic(&side, &original).map_err(LibraryError::Io)?;
            let _ = std::fs::remove_file(&dest);
            return Err(io(&path, e));
        }
        drop(guard);
        trash::delete(&path).map_err(|e| io(&path, e))?;
        Ok(new)
    }
}
#[test]
fn convert_preserves_pixels_and_marks() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = Library::new(tmp.path().join("data"));
    let work = lib.add(super::tests::new_work("roundtrip", 1)).unwrap();
    let id = &work.id;
    let pixels = lib.pixels(id).unwrap();
    lib.mark(id, Some(true), None).unwrap();
    for ext in ["jxl", "webp", "jph"] {
        let old = lib.image(id).unwrap();
        let new = lib.convert_master(id, ext).unwrap();
        assert!(new.ends_with(ext));
        assert!(!old.exists());
        assert_eq!(lib.pixels(id).unwrap(), pixels);
        assert!(lib.get(id).unwrap().favorite);
        assert_eq!(lib.get(id).unwrap().work.file, new);
    }
}

#[test]
#[ignore = "ART_BENCH_IMAGE points to a real master; run in release mode"]
fn real_master_cost() {
    let input = std::env::var_os("ART_BENCH_IMAGE").expect("ART_BENCH_IMAGE");
    let original = super::open_picture(std::path::Path::new(&input)).unwrap();
    let channels = original.color().channel_count();
    let pixels = art_engine_api::Pixels::new(original.width(), original.height(), channels, original.into_bytes()).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let lib = Library::new(tmp.path().join("data"));
    for ext in ["jph", "jxl", "webp"] {
        crate::engines::selection::set_selection(&tmp.path().join("models"), "storage_format", ext).unwrap();
        let mut new = super::tests::new_work("benchmark", 7);
        new.image = pixels.clone();
        let start = std::time::Instant::now();
        let work = lib.add(new).unwrap();
        let write = start.elapsed();
        let path = lib.image(&work.id).unwrap();
        assert!(work.file.ends_with(ext));
        let start = std::time::Instant::now();
        let file = std::io::BufReader::new(std::fs::File::open(&path).unwrap());
        let (decoded, params, record) = art_media::read_master(file, Some(&work.id)).unwrap();
        let read = start.elapsed();
        assert!(decoded == pixels, "{ext}: {}x{}x{} vs {}x{}x{}", decoded.width, decoded.height, decoded.channels, pixels.width, pixels.height, channels);
        assert_eq!(record["recipe"], work.recipe);
        assert!(params.contains("benchmark"));
        let start = std::time::Instant::now();
        let small = lib.preview_bytes(&work.id, 256).unwrap();
        let grid = start.elapsed();
        assert_eq!(image::load_from_memory(&small).unwrap().width(), 256);
        eprintln!("{}x{}x{} {ext}: write {write:?}, read {read:?}, grid {grid:?}, {} bytes", pixels.width, pixels.height, channels, path.metadata().unwrap().len());
    }
}

#[test]
fn new_work_setting_and_mixed_thumbnails() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = Library::new(tmp.path().join("data"));
    let mut works = Vec::new();
    for ext in ["webp", "jxl", "jph"] {
        crate::engines::selection::set_selection(&tmp.path().join("models"), "storage_format", ext)
            .unwrap();
        let work = lib.add(super::tests::new_work("mixed", 7)).unwrap();
        assert!(work.file.ends_with(ext));
        works.push(work);
    }
    drop(lib);
    let lib = Library::new(tmp.path().join("data"));
    for work in works {
        assert_eq!(lib.get(&work.id).unwrap().work.recipe, work.recipe);
        let one = lib.preview_bytes(&work.id, 8).unwrap();
        let two = lib.preview_bytes(&work.id, 8).unwrap();
        assert_eq!(one.as_ptr(), two.as_ptr());
        assert_eq!(image::load_from_memory(&one).unwrap().width(), 8);
        assert_eq!(lib.pixels(&work.id).unwrap().data[0], 7);
    }
    assert!(!tmp.path().join("data/thumbs").exists());
}

#[test]
fn conversion_never_clobbers_an_existing_destination() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = Library::new(tmp.path().join("data"));
    let work = lib.add(super::tests::new_work("collision", 1)).unwrap();
    let src = lib.image(&work.id).unwrap();
    let before = std::fs::read(&src).unwrap();
    let dest = src.with_extension("webp");
    std::fs::write(&dest, b"other work").unwrap();
    assert!(lib.convert_master(&work.id, "webp").is_err());
    assert_eq!(std::fs::read(&src).unwrap(), before);
    assert_eq!(std::fs::read(&dest).unwrap(), b"other work");
    assert_eq!(lib.image(&work.id).unwrap(), src);
    assert_eq!(lib.get(&work.id).unwrap().work.file, work.file);
}
