//! Pictures a person hands to an operation without making them works: a drawn mask, a painted-over copy of a
//! work. A picture is kept by the hash of its bytes, so the same picture handed twice is one file and a recipe
//! names it by an id, never by a path.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::work::LibraryError;
use crate::platform::fs::write_atomic;

const KINDS: [(image::ImageFormat, &str); 3] = [(image::ImageFormat::Png, "png"), (image::ImageFormat::Jpeg, "jpg"), (image::ImageFormat::WebP, "webp")];

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct Input {
    pub(crate) id: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Keeps a picture in `dir` and answers its id and size. Bytes that are not a PNG, JPEG or WebP picture are
/// refused.
pub(super) fn put(dir: &Path, bytes: &[u8]) -> Result<Input, LibraryError> {
    // Input assets are consumed as PNG by the mask, canvas and browser paths.
    // Never rewrite an original or require a recipe on an imported image.
    let raster;
    let bytes = if bytes.starts_with(&[0,0,0,12]) || bytes.starts_with(&[0xff,0x0a]) {
        let pixels = art_media::decode_boxed(bytes,None).map_err(LibraryError::NotPicture)?;
        raster = art_media::encode(&pixels,art_media::Format::Png,None).map_err(LibraryError::Image)?;
        &raster[..]
    } else { bytes };
    let format = image::guess_format(bytes).map_err(|error| LibraryError::NotPicture(error.to_string()))?;
    let extension = KINDS
        .iter()
        .find(|(kind, _)| *kind == format)
        .map(|(_, extension)| *extension)
        .ok_or_else(|| LibraryError::NotPicture(format!("{format:?} is not a picture the studio takes: PNG, JPEG or WebP")))?;
    let (width, height) = image::ImageReader::with_format(std::io::Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|error| LibraryError::NotPicture(error.to_string()))?;
    let mut id = blake3::hash(bytes).to_hex().to_string();
    id.truncate(32);
    std::fs::create_dir_all(dir).map_err(|error| LibraryError::Io(format!("{}: {error}", dir.display())))?;
    let path = dir.join(format!("{id}.{extension}"));
    if !path.is_file() {
        write_atomic(&path, bytes).map_err(LibraryError::Io)?;
    }
    Ok(Input { id, width, height })
}

/// The file of an input; an id that is not one, or names nothing, is "not found".
pub(super) fn path(dir: &Path, id: &str) -> Result<PathBuf, LibraryError> {
    if is_id(id) {
        for (_, extension) in KINDS {
            let path = dir.join(format!("{id}.{extension}"));
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    Err(LibraryError::NotFound(id.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(shade: u8) -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(6, 4, image::Luma([shade]))).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn the_same_picture_is_one_input_and_an_id_never_reaches_outside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let first = put(dir.path(), &png(10)).unwrap();
        assert_eq!((first.width, first.height), (6, 4));
        assert_eq!(put(dir.path(), &png(10)).unwrap(), first);
        assert_ne!(put(dir.path(), &png(200)).unwrap().id, first.id);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
        assert!(path(dir.path(), &first.id).unwrap().ends_with(format!("{}.png", first.id)));
        for wrong in ["", "nothing", "../../etc/passwd", &"g".repeat(32), &first.id[..31]] {
            assert_eq!(path(dir.path(), wrong).unwrap_err().code(), "work_not_found", "{wrong}");
        }
    }

    #[test]
    fn bytes_that_are_not_a_picture_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(put(dir.path(), b"not a picture at all").unwrap_err().code(), "not_a_picture");
        assert!(!dir.path().join("x").exists());
    }
}

#[test]
fn references_accept_clean_studio_exports() {
    let dir=tempfile::tempdir().unwrap();
    let image=art_engine_api::Pixels::filled(64,32,4,77);
    for format in [art_media::Format::Jph,art_media::Format::Jxl] {
        let encoded=art_media::encode(&image,format,None).unwrap();
        let item=put(dir.path(),&encoded).unwrap();
        let decoded=super::read_pixels(&path(dir.path(),&item.id).unwrap(),4).unwrap();
        assert_eq!(decoded,image);
    }
}
