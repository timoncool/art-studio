//! The pictures of a model kept on this computer: `models/.previews/<id>/cover.<ext>`, `ex-<n>.<ext>` and
//! `examples.json` with each example's prompt and parameters. They are fetched after the file, and a picture
//! that does not come is written down, not a reason to fail the install.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const INDEX: &str = "examples.json";
const THUMB_WIDTH: u32 = 384;
/// Pictures another manager leaves beside a model: `<stem>.preview.<ext>` or `<stem>.<ext>`.
const BESIDE: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

/// A picture of a model's page to keep, with what the page says about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Picture {
    pub(crate) url: String,
    pub(crate) prompt: Option<String>,
    pub(crate) negative: Option<String>,
    #[serde(default)]
    pub(crate) params: Map<String, Value>,
    pub(crate) width: Option<u32>,
    pub(crate) height: Option<u32>,
    pub(crate) adult_level: u8,
}

/// An example kept on disk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Kept {
    pub(crate) n: u32,
    pub(crate) file: String,
    #[serde(flatten)]
    pub(crate) picture: Picture,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Failed {
    pub(crate) url: String,
    pub(crate) error: String,
}

/// `examples.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Index {
    pub(crate) cover: Option<String>,
    pub(crate) examples: Vec<Kept>,
    /// The pictures that did not come, with why.
    pub(crate) failed: Vec<Failed>,
}

/// Fetches a picture of a site.
pub(crate) trait Pictures {
    fn get(&self, url: &str) -> Result<Vec<u8>, String>;
}

fn extension(bytes: &[u8]) -> Result<&'static str, String> {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => Ok("png"),
        Ok(image::ImageFormat::Jpeg) => Ok("jpg"),
        Ok(image::ImageFormat::WebP) => Ok("webp"),
        Ok(other) => Err(format!("a picture of a kind the studio does not keep: {other:?}")),
        Err(error) => Err(format!("not a picture: {error}")),
    }
}

fn keep(dir: &Path, stem: &str, url: &str, pictures: &dyn Pictures) -> Result<String, String> {
    let bytes = pictures.get(url)?;
    let name = format!("{stem}.{}", extension(&bytes)?);
    crate::platform::fs::write_atomic(&dir.join(&name), &bytes)?;
    Ok(name)
}

/// Fetches and keeps the cover and the examples in `dir`. `Err` only when the folder itself cannot be written.
pub(crate) fn store(dir: &Path, cover: Option<&Picture>, examples: &[Picture], pictures: &dyn Pictures) -> Result<Index, String> {
    std::fs::create_dir_all(dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    let mut index = Index::default();
    if let Some(cover) = cover {
        match keep(dir, "cover", &cover.url, pictures) {
            Ok(name) => index.cover = Some(name),
            Err(error) => index.failed.push(Failed { url: cover.url.clone(), error }),
        }
    }
    for (at, picture) in examples.iter().enumerate() {
        let n = at as u32 + 1;
        match keep(dir, &format!("ex-{n}"), &picture.url, pictures) {
            Ok(file) => index.examples.push(Kept { n, file, picture: picture.clone() }),
            Err(error) => index.failed.push(Failed { url: picture.url.clone(), error }),
        }
    }
    let body = serde_json::to_vec_pretty(&index).map_err(|error| error.to_string())?;
    crate::platform::fs::write_atomic(&dir.join(INDEX), &body)?;
    Ok(index)
}

/// The index of `dir`; the empty one when nothing was kept there.
pub(crate) fn index(dir: &Path) -> Result<Index, String> {
    let path = dir.join(INDEX);
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Index::default()),
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

/// The picture another manager left beside a model file.
pub(crate) fn beside(file: &Path) -> Option<PathBuf> {
    let stem = file.with_extension("");
    let name = stem.file_name()?.to_string_lossy().into_owned();
    BESIDE
        .iter()
        .flat_map(|extension| [format!("{name}.preview.{extension}"), format!("{name}.{extension}")])
        .map(|candidate| stem.with_file_name(candidate))
        .find(|candidate| candidate.is_file())
}

/// A small copy of `picture`, made once into `dir`.
pub(crate) fn thumb(dir: &Path, picture: &Path) -> Result<PathBuf, String> {
    let stem = picture.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let out = dir.join(format!("thumb-{stem}.webp"));
    if out.is_file() {
        return Ok(out);
    }
    let image = image::open(picture).map_err(|error| format!("{}: {error}", picture.display()))?;
    let small = image.thumbnail(THUMB_WIDTH, THUMB_WIDTH * 4).to_rgba8();
    let mut bytes = Vec::new();
    image::codecs::webp::WebPEncoder::new_lossless(&mut bytes)
        .encode(small.as_raw(), small.width(), small.height(), image::ExtendedColorType::Rgba8)
        .map_err(|error| format!("{}: {error}", out.display()))?;
    std::fs::create_dir_all(dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    crate::platform::fs::write_atomic(&out, &bytes)?;
    Ok(out)
}
