//! Only explicitly selected works are converted. Never overwrite a destination.
use super::*;
use crate::platform::fs::write_atomic;
impl Library {
    pub(crate) fn convert_master(&self, id: &str, ext: &str) -> Result<String, LibraryError> {
        self.convert_with_trash(id, ext, |path| trash::delete(path).map_err(|e| io(path, e)))
    }

    fn convert_with_trash(
        &self,
        id: &str,
        ext: &str,
        recycle: impl FnOnce(&std::path::Path) -> Result<(), LibraryError>,
    ) -> Result<String, LibraryError> {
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
        // Hold the index guard until cleanup finishes. If Windows refuses to
        // recycle the old master, keep the old record and make retry possible.
        if let Err(error) = recycle(&path) {
            if path.try_exists().map_err(|e| io(&path, e))? {
                let undo = conn.unchecked_transaction().map_err(|e| io(&path, e))?;
                undo.execute(
                    "UPDATE works SET file=?1 WHERE id=?2 AND file=?3",
                    rusqlite::params![work.file, id, new],
                ).map_err(|e| io(&path, e))?;
                write_atomic(&side, &original).map_err(LibraryError::Io)?;
                if let Err(e) = undo.commit() {
                    write_atomic(&side, &side_bytes).map_err(LibraryError::Io)?;
                    return Err(io(&path, e));
                }
                std::fs::remove_file(&dest).map_err(|e| io(&dest, e))?;
                return Err(error);
            }
        }
        Ok(new)
    }
}
#[test]
fn failed_trash_leaves_original_and_allows_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let lib = Library::new(tmp.path().join("data"));
    let work = lib.add(super::tests::new_work("busy-master", 1)).unwrap();
    let path = lib.image(&work.id).unwrap();
    let side = files::sidecar_of(&path);
    let bytes = std::fs::read(&side).unwrap();
    assert!(lib.convert_with_trash(&work.id, "webp", |_| Err(LibraryError::Io("locked".into()))).is_err());
    assert_eq!(lib.image(&work.id).unwrap(), path);
    assert_eq!(std::fs::read(side).unwrap(), bytes);
    assert!(!path.with_extension("webp").exists());
    lib.convert_master(&work.id, "webp").unwrap();
    let png = Library::png_for_display(&lib.image(&work.id).unwrap(), &work.id).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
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
    let original = if std::env::var_os("ART_BENCH_TILE_4K").is_some() {
        use image::GenericImage;
        let mut tiled = image::DynamicImage::new(3840, 2160, original.color());
        for y in (0..2160).step_by(original.height() as usize) {
            for x in (0..3840).step_by(original.width() as usize) {
                let tile = original.crop_imm(0, 0, (3840 - x).min(original.width()), (2160 - y).min(original.height()));
                tiled.copy_from(&tile, x, y).unwrap();
            }
        }
        eprintln!("Tiled input, not native 4K");
        tiled
    } else {
        original
    };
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
    assert!(!tmp.path().join("data/cache/thumbs").exists());
}

#[test]
fn mixed_rgba_exports_preserve_hidden_color_and_keep_metadata_optional() {
    use art_media::Format;
    let root = tempfile::tempdir().unwrap();
    let models = root.path().join("models");
    crate::engines::selection::set_selection(&models, "image_metrics", "on").unwrap();
    let lib = Library::new(root.path().join("data"));
    let rgba = [23, 147, 59, 0, 5, 9, 12, 123, 77, 91, 101, 255].repeat(128);
    let mut works = Vec::new();
    for ext in ["jph", "jxl", "webp"] {
        crate::engines::selection::set_selection(&models, "storage_format", ext).unwrap();
        let mut input = super::tests::new_work("hidden color, лес", 7);
        input.image = art_engine_api::Pixels::new(24, 16, 4, rgba.clone()).unwrap();
        works.push(lib.add(input).unwrap());
    }
    drop(lib);
    let lib = Library::new(root.path().join("data"));
    for work in works {
        let path = lib.image(&work.id).unwrap();
        let before = std::fs::read(&path).unwrap();
        let (pixels, text, meta) = art_media::read_master(std::io::Cursor::new(&before), Some(&work.id)).unwrap();
        assert_eq!(pixels.data, rgba);
        assert_eq!(meta, files::embedded(&work));
        assert!(meta["metrics"]["score"].is_number());
        assert!(text.contains("лес"));
        for fmt in [Format::Png, Format::Webp] {
            let clean = lib.export_raster(&work.id, fmt, false).unwrap();
            assert_eq!(image::load_from_memory(&clean).unwrap().into_rgba8().into_raw(), rgba);
            let marked = lib.export_raster(&work.id, fmt, true).unwrap();
            let mut temp = tempfile::tempfile().unwrap();
            use std::io::{Seek, Write};
            temp.write_all(&marked).unwrap();
            temp.rewind().unwrap();
            let (roundtrip, parameters, record) = files::read_managed(temp, &work.id).unwrap();
            assert_eq!(roundtrip.data, rgba);
            assert_eq!(parameters, text);
            assert_eq!(record, meta);
        }
        assert!(lib.export_raster(&work.id, Format::Jpeg(95), true).is_err());
        let jpeg = lib.export_raster(&work.id, Format::Jpeg(95), false).unwrap();
        assert_eq!(image::load_from_memory(&jpeg).unwrap().color(), image::ColorType::Rgb8);
        assert_eq!(std::fs::read(path).unwrap(), before);
    }
}

#[test]
fn reviewed_copies_include_late_metadata_but_clean_copies_and_originals_do_not() {
    use art_media::Format;
    let root = tempfile::tempdir().unwrap();
    let models = root.path().join("models");
    crate::engines::selection::set_selection(&models, "image_metrics", "on").unwrap();
    let lib = Library::new(root.path().join("data"));
    for ext in ["jph", "jxl", "webp"] {
        crate::engines::selection::set_selection(&models, "storage_format", ext).unwrap();
        let work = lib.add(super::tests::new_work("evening", 7)).unwrap();
        let path = lib.image(&work.id).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(!lib.has_visual_review(&work.id).unwrap());
        lib.save_semantic_review(&work.id, "local".into(), 82, vec!["red maple".into()]).unwrap();
        assert!(lib.has_visual_review(&work.id).unwrap());
        for format in [Format::Webp, Format::Jph, Format::Jxl, Format::Png] {
            let copy = lib.export_raster(&work.id, format, true).unwrap();
            let mut temp = tempfile::tempfile().unwrap();
            use std::io::{Seek, Write};
            temp.write_all(&copy).unwrap();
            temp.rewind().unwrap();
            let (_, _, record) = files::read_managed(temp, &work.id).unwrap();
            assert_eq!(record["metrics"]["semantic"]["score"], 82);
            assert_eq!(record["metrics"]["semantic"]["tags"][0], "red maple");
            assert_eq!(record["recipe"], work.recipe);
            let clean = lib.export_raster(&work.id, format, false).unwrap();
            assert!(!clean.windows(10).any(|v| v == b"art:recipe"));
            assert!(!clean.windows(9).any(|v| v == b"red maple"));
        }
        assert_eq!(std::fs::read(path).unwrap(), before);
        let (_, _, original) = art_media::read_master(std::io::Cursor::new(before), Some(&work.id)).unwrap();
        assert!(original["metrics"]["semantic"].is_null());
    }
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
