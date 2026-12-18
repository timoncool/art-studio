//! The files of a work: the image with its recipe inside and the sidecar beside it.

use std::path::{Path, PathBuf};

use art_engine_api::Pixels;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::work::{LibraryError, Work};
use crate::platform::fs::write_atomic;

/// The keyword of the text chunk that carries the recipe inside the image.
pub(super) const RECIPE_KEYWORD: &str = "art-studio";
const SLUG_CHARS: usize = 48;

fn io(path: &Path, error: impl std::fmt::Display) -> LibraryError {
    LibraryError::Io(format!("{}: {error}", path.display()))
}

/// The words of a prompt as a file name part: letters and digits of any script, `-` between them.
pub(super) fn slug(prompt: &str) -> String {
    let mut out = String::new();
    let mut count = 0;
    for ch in prompt.chars() {
        if count >= SLUG_CHARS {
            break;
        }
        if ch.is_alphanumeric() {
            out.extend(ch.to_lowercase());
            count += 1;
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
            count += 1;
        }
    }
    let out = out.trim_end_matches('-');
    if out.is_empty() { "image".to_string() } else { out.to_string() }
}

/// The next number of a day's folder: one more than the largest a file there starts with.
pub(super) fn next_number(dir: &Path) -> Result<u32, LibraryError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(1),
        Err(error) => return Err(io(dir, error)),
    };
    let mut largest = 0;
    for entry in entries {
        let name = entry.map_err(|error| io(dir, error))?.file_name();
        let digits: String = name.to_string_lossy().chars().take_while(char::is_ascii_digit).collect();
        if let Ok(number) = digits.parse::<u32>() {
            largest = largest.max(number);
        }
    }
    Ok(largest + 1)
}

/// The keyword A1111, Forge and Civitai read a picture's settings from.
pub(super) const SHARED_KEYWORD: &str = "parameters";

/// Both text chunks go before the image data: readers of other programs stop collecting text there.
pub(super) fn encode_png(image: &Pixels, shared_text: &str, embedded: &Value) -> Result<Vec<u8>, LibraryError> {
    encode_png_with_metadata(image, Some((shared_text, embedded)))
}

pub(super) fn encode_clean_png(image: &Pixels) -> Result<Vec<u8>, LibraryError> {
    if !matches!(image.channels, 1 | 3 | 4) {
        return Err(LibraryError::Image("clean PNG requires grayscale, RGB or RGBA pixels".into()));
    }
    let size = (image.width as usize)
        .checked_mul(image.height as usize)
        .and_then(|area| area.checked_mul(image.channels as usize));
    if !matches!(size, Some(1..=DECODED_MAX_BYTES)) {
        return Err(LibraryError::Image("clean PNG dimensions are empty or too large".into()));
    }
    if size != Some(image.data.len()) {
        return Err(LibraryError::Image("clean PNG pixel length does not match its dimensions".into()));
    }
    encode_png_with_metadata(image, None)
}

fn encode_png_with_metadata(
    image: &Pixels,
    metadata: Option<(&str, &Value)>,
) -> Result<Vec<u8>, LibraryError> {
    art_media::encode(image, art_media::Format::Png,
        metadata.map(|(parameters,embedded)|art_media::Recipe { parameters,embedded }))
        .map_err(LibraryError::Image)
}

/// What the image carries inside: enough to repeat it where the sidecar is lost.
pub(super) fn embedded(work: &Work) -> Value {
    let mut data=json!({ "id": work.id, "recipe": work.recipe, "origin": work.origin, "parent": work.parent });
    if let Some(m)=&work.metrics {data["metrics"]=json!(m);}
    data
}

pub(super) fn sidecar_of(image: &Path) -> PathBuf {
    image.with_extension("json")
}

#[derive(Serialize, Deserialize)]
struct WorkSidecar<T, D> {
    #[serde(flatten)]
    work: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    exact_pixel_digest: Option<D>,
}

pub(super) fn write_work(works: &Path, work: &Work, image: &Pixels, shared_text: &str) -> Result<Option<String>, LibraryError> {
    use super::exact_duplicate_fingerprint::{exact_duplicate_fingerprint, fingerprint_samples};
    let digest = match image.channels {
        4 => exact_duplicate_fingerprint(image.width, image.height, &image.data),
        channels => fingerprint_samples(image.width, image.height, channels, &image.data),
    };
    let path = works.join(&work.file);
    let dir = path.parent().ok_or_else(|| LibraryError::Io(format!("{}: no folder", path.display())))?;
    std::fs::create_dir_all(dir).map_err(|error| io(dir, error))?;
    let bytes = if let Some(format) = match path.extension().and_then(|v|v.to_str()) {
        Some("jph") => Some(art_media::Format::Jph),
        Some("jxl") => Some(art_media::Format::Jxl),
        Some("webp") => Some(art_media::Format::Webp),
        _ => None,
    } {
        art_media::encode(image, format,
            Some(art_media::Recipe { parameters: shared_text, embedded: &embedded(work) })).map_err(LibraryError::Image)?
    } else {
        encode_png(image, shared_text, &embedded(work))?
    };
    write_atomic(&path, &bytes).map_err(LibraryError::Io)?;
    let sidecar = WorkSidecar { work, exact_pixel_digest: digest.as_deref() };
    let sidecar = serde_json::to_vec_pretty(&sidecar).map_err(|error| LibraryError::Io(error.to_string()))?;
    write_atomic(&sidecar_of(&path), &sidecar).map_err(LibraryError::Io)?;
    Ok(digest)
}

pub(super) fn read_sidecar(path: &Path) -> Result<Work, LibraryError> {
    let bytes = std::fs::read(path).map_err(|error| io(path, error))?;
    serde_json::from_slice(&bytes).map_err(|error| io(path, error))
}

pub(super) fn read_indexable_sidecar(path: &Path) -> Result<(Work, Option<String>), LibraryError> {
    let bytes = std::fs::read(path).map_err(|error| io(path, error))?;
    let sidecar: WorkSidecar<Work, serde_json::Value> =
        serde_json::from_slice(&bytes).map_err(|error| io(path, error))?;
    let digest = sidecar.exact_pixel_digest
        .and_then(|value| match value {
            Value::String(digest) if super::exact_duplicate_fingerprint::valid_digest(&digest) => Some(digest),
            _ => None,
        });
    Ok((sidecar.work, digest))
}

/// Every sidecar under the works folder, oldest folder first.
pub(super) fn sidecars(works: &Path) -> Result<Vec<PathBuf>, LibraryError> {
    let mut found = Vec::new();
    let days = match std::fs::read_dir(works) {
        Ok(days) => days,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(found),
        Err(error) => return Err(io(works, error)),
    };
    for day in days {
        let day = day.map_err(|error| io(works, error))?.path();
        if !day.is_dir() {
            continue;
        }
        for file in std::fs::read_dir(&day).map_err(|error| io(&day, error))? {
            let file = file.map_err(|error| io(&day, error))?.path();
            if file.extension().is_some_and(|ext| ext == "json") {
                found.push(file);
            }
        }
    }
    found.sort();
    Ok(found)
}

/// A picture file as pixels: `channels` is 1 for a mask, 3 for a picture.
pub(crate) fn read_pixels(path: &Path, channels: u8) -> Result<Pixels, LibraryError> {
    let decoded = if matches!(path.extension().and_then(|s|s.to_str()),Some("jph"|"jxl")) {
        let file=std::fs::File::open(path).map_err(|e|io(path,e))?;
        let (pixels,_,_)=art_media::read_master(std::io::BufReader::new(file),None).map_err(LibraryError::NotPicture)?;
        if channels==pixels.channels{return Ok(pixels)}
        dynamic(pixels)?
    } else {image::open(path).map_err(|error| LibraryError::Image(format!("{}: {error}", path.display())))?};
    let (width, height) = (decoded.width(), decoded.height());
    let data = match channels {
        1 => decoded.into_luma8().into_raw(),
        3 => decoded.into_rgb8().into_raw(),
        4 => decoded.into_rgba8().into_raw(),
        other => return Err(LibraryError::Image(format!("{other} channels is not a picture"))),
    };
    Pixels::new(width, height, channels, data).ok_or_else(|| LibraryError::Image(format!("{}: an empty picture", path.display())))
}

/// The most a decoded picture of another place may weigh in memory.
const DECODED_MAX_BYTES: usize = 512 << 20;

/// A PNG made by this program: its pixels and the settings text other programs read. A file of any other kind
/// (not a PNG, 16 bits, a palette) is `NotPicture`.
pub(super) fn decode_png(bytes: &[u8]) -> Result<(Pixels, String), LibraryError> {
    if bytes.starts_with(b"RIFF") || bytes.starts_with(&[0,0,0,12]) {
        return art_media::read_master(std::io::Cursor::new(bytes), None)
            .map(|(pixels, text, _)| (pixels, text)).map_err(LibraryError::NotPicture);
    }
    decode_png_reader(std::io::Cursor::new(bytes), None).map(|(p,text,_)|(p,text))
}

pub(super) fn decode_managed_png(file: std::fs::File, id: &str) -> Result<Pixels, LibraryError> {
    read_managed(file, id).map(|(pixels, _, _)| pixels)
}

pub(super) fn read_managed(file: std::fs::File, id: &str) -> Result<(Pixels, String, Value), LibraryError> {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(file);
    let head=reader.fill_buf().map_err(|e|LibraryError::Io(e.to_string()))?;
    if head.starts_with(b"RIFF") || head.starts_with(&[0,0,0,12]) {
        return art_media::read_master(reader, Some(id)).map_err(LibraryError::NotPicture);
    }
    decode_png_reader(reader, Some(id))
}

fn decode_png_reader(
    source: impl std::io::BufRead + std::io::Seek,
    managed_id: Option<&str>,
) -> Result<(Pixels, String, Value), LibraryError> {
    let refused = |detail: String| LibraryError::NotPicture(detail);
    let mut reader = png::Decoder::new(source).read_info().map_err(|error| refused(error.to_string()))?;
    if managed_id.is_some() && (reader.info().animation_control.is_some() || reader.info().trns.is_some()) {
        return Err(refused("not a single raster written by this program".into()));
    }
    let (color, depth) = reader.output_color_type();
    let channels = match (color, depth) {
        (png::ColorType::Grayscale, png::BitDepth::Eight) => 1,
        (png::ColorType::Rgb, png::BitDepth::Eight) => 3,
        (png::ColorType::Rgba, png::BitDepth::Eight) => 4,
        other => return Err(refused(format!("{other:?} is not a picture of this program"))),
    };
    let size = reader.output_buffer_size().filter(|size| *size <= DECODED_MAX_BYTES).ok_or_else(|| refused("the picture is too large".into()))?;
    let mut data = vec![0; size];
    let frame = reader.next_frame(&mut data).map_err(|error| refused(error.to_string()))?;
    data.truncate(frame.buffer_size());
    let text = reader.info().utf8_text.iter().find(|chunk| chunk.keyword == SHARED_KEYWORD).map(|chunk| chunk.get_text()).transpose().map_err(|error| refused(error.to_string()))?;
    let metadata = if let Some(id) = managed_id {
        reader.finish().map_err(|error| refused(error.to_string()))?;
        let embedded = reader.info().utf8_text.iter().find(|chunk| chunk.keyword == RECIPE_KEYWORD)
            .ok_or_else(|| refused("missing embedded work identity".into()))?
            .get_text().map_err(|error| refused(error.to_string()))?;
        let embedded: Value = serde_json::from_str(&embedded).map_err(|error| refused(error.to_string()))?;
        if embedded.get("id").and_then(Value::as_str) != Some(id) {
            return Err(refused("embedded work identity does not match the index".into()));
        }
        embedded
    } else {Value::Null};
    let pixels = Pixels::new(frame.width, frame.height, channels, data).ok_or_else(|| refused("an empty picture".into()))?;
    Ok((pixels, text.unwrap_or_default(), metadata))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_png_preserves_grayscale_rgb_and_rgba_pixels_without_text() {
        for (channels, data) in [
            (1, vec![64, 255]),
            (3, vec![17, 42, 91, 200, 50, 1]),
            (4, vec![17, 42, 91, 0, 200, 50, 1, 127]),
        ] {
            let pixels = Pixels::new(2, 1, channels, data).unwrap();
            let bytes = encode_clean_png(&pixels).unwrap();
            let (decoded, _) = decode_png(&bytes).unwrap();
            assert_eq!((decoded.width, decoded.height, decoded.channels), (2, 1, channels));
            assert_eq!(decoded.data, pixels.data);

            let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
            reader.finish().unwrap();
            let info = reader.info();
            assert!(info.utf8_text.is_empty());
            assert!(info.uncompressed_latin1_text.is_empty());
            assert!(info.compressed_latin1_text.is_empty());
        }
    }

    #[test]
    fn recorded_png_preserves_both_original_text_chunks() {
        let pixels = Pixels::filled(1, 1, 4, 255);
        let shared_text = "A red kite\nSteps: 20";
        let recipe = json!({ "id": "work-1", "recipe": { "prompt": "Рыжий кот" } });
        let bytes = encode_png(&pixels, shared_text, &recipe).unwrap();
        let reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let chunks = &reader.info().utf8_text;
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].keyword, SHARED_KEYWORD);
        assert_eq!(chunks[0].get_text().unwrap(), shared_text);
        assert_eq!(chunks[1].keyword, RECIPE_KEYWORD);
        assert_eq!(chunks[1].get_text().unwrap(), recipe.to_string());
    }

    #[test]
    fn clean_png_refuses_invalid_or_oversized_pixels() {
        for (width, height, channels, data, expected) in [
            (1, 1, 2, vec![0, 0], "clean PNG requires grayscale, RGB or RGBA pixels"),
            (0, 1, 4, vec![], "clean PNG dimensions are empty or too large"),
            (16_384, 8_193, 4, vec![], "clean PNG dimensions are empty or too large"),
            (u32::MAX, u32::MAX, 4, vec![], "clean PNG dimensions are empty or too large"),
            (1, 1, 4, vec![0; 3], "clean PNG pixel length does not match its dimensions"),
        ] {
            let pixels = Pixels { width, height, channels, data };
            assert!(matches!(encode_clean_png(&pixels), Err(LibraryError::Image(detail)) if detail == expected));
        }
    }

    #[test]
    fn a_slug_keeps_the_words_of_any_script_and_drops_the_rest() {
        assert_eq!(slug("A red kite, over the sea!"), "a-red-kite-over-the-sea");
        assert_eq!(slug("  Рыжий кот / на крыше  "), "рыжий-кот-на-крыше");
        assert_eq!(slug("<>:\"|?*"), "image");
        assert_eq!(slug(""), "image");
        assert!(slug(&"word ".repeat(40)).chars().count() <= SLUG_CHARS);
    }

    #[test]
    fn numbers_continue_from_the_largest_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(next_number(&dir.path().join("absent")).unwrap(), 1);
        for name in ["0001-a.png", "0001-a.json", "0007-b.png", "notes.txt"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        assert_eq!(next_number(dir.path()).unwrap(), 8);
    }
}

pub(super) fn dynamic(p:Pixels)->Result<image::DynamicImage,LibraryError>{
    use image::DynamicImage as I;
    let (w,h)=(p.width,p.height);
    match p.channels{
        1=>image::GrayImage::from_raw(w,h,p.data).map(I::ImageLuma8),
        3=>image::RgbImage::from_raw(w,h,p.data).map(I::ImageRgb8),
        _=>image::RgbaImage::from_raw(w,h,p.data).map(I::ImageRgba8)
    }.ok_or_else(||LibraryError::NotPicture("invalid image".into()))
}

pub(crate) fn open_picture(path: impl AsRef<Path>)->Result<image::DynamicImage,String>{
    let path=path.as_ref();
    if matches!(path.extension().and_then(|s|s.to_str()),Some("jph"|"jxl")){
        let file=std::fs::File::open(path).map_err(|e|e.to_string())?;
        let (pixels,_,_)=art_media::read_master(std::io::BufReader::new(file),None)?;
        return dynamic(pixels).map_err(|e|format!("{e:?}"))
    }
    image::open(path).map_err(|e|e.to_string())
}
pub(crate) fn dimensions(path: impl AsRef<Path>)->Result<(u32,u32),String>{
    let path=path.as_ref();
    if matches!(path.extension().and_then(|s|s.to_str()),Some("jph"|"jxl")){
        return art_media::dimensions(path)
    }
    image::image_dimensions(path).map_err(|e|e.to_string())
}
