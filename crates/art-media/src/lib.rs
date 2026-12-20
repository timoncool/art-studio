//! File codecs only. Raw previews never go through this layer.
use art_engine_api::Pixels;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;
use std::io::{BufRead, Seek};

#[derive(Clone, Copy)]
pub enum Format {
    Jph,
    Jxl,
    Png,
    Webp,
    Jpeg(u8),
}
mod boxed;
pub use boxed::decode as decode_boxed;
pub fn read_scaled(bytes: &[u8], id: &str, width: u32) -> Result<Pixels, String> {
    boxed::read(bytes, Some(id), Some(width)).map(|entry| entry.0)
}
pub const MAX_WEBP_SIDE: u32 = 16384;
const MAX_DECODE: usize = 512 << 20;
const XMP_OPEN: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:art="https://timoncool.github.io/art-studio/1.0/"><art:recipe>"#;
const XMP_CLOSE: &str = "</art:recipe></rdf:Description></rdf:RDF></x:xmpmeta>";

/// Only the saved master and explicit parameter exports receive metadata.
pub struct Recipe<'a> {
    pub parameters: &'a str,
    pub embedded: &'a Value,
}

pub fn encode(
    pixels: &Pixels,
    format: Format,
    recipe: Option<Recipe<'_>>,
) -> Result<Vec<u8>, String> {
    encode_raw(
        &pixels.data,
        pixels.width,
        pixels.height,
        pixels.channels,
        format,
        recipe,
    )
}

pub fn encode_raw(
    data: &[u8],
    width: u32,
    height: u32,
    channels: u8,
    format: Format,
    recipe: Option<Recipe<'_>>,
) -> Result<Vec<u8>, String> {
    if width == 0
        || height == 0
        || !matches!(channels, 1 | 3 | 4)
        || (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(channels as usize))
            != Some(data.len())
    {
        return Err("invalid raster dimensions or channels".into());
    }
    let mut output = Vec::new();
    match format {
        Format::Jph | Format::Jxl => {
            return boxed::encode(data, width, height, channels, format, recipe)
        }
        Format::Webp => {
            if width.max(height) > MAX_WEBP_SIDE {
                return Err("WebP size limit exceeded".into());
            }
            let mut enc = image_webp::WebPEncoder::new(&mut output);
            if let Some(info) = recipe {
                // Base64 keeps arbitrary prompt text out of XML syntax, including control characters.
                let json = serde_json::to_vec(&(channels, info.parameters, info.embedded))
                    .map_err(|e| e.to_string())?;
                enc.set_xmp_metadata(
                    format!("{XMP_OPEN}{}{XMP_CLOSE}", STANDARD.encode(json)).into_bytes(),
                );
            }
            use image_webp::ColorType as C;
            enc.encode(
                data,
                width,
                height,
                match channels {
                    1 => C::L8,
                    3 => C::Rgb8,
                    _ => C::Rgba8,
                },
            )
            .map_err(|e| e.to_string())?;
        }
        Format::Png => {
            let mut enc = png::Encoder::new(&mut output, width, height);
            enc.set_color(match channels {
                1 => png::ColorType::Grayscale,
                3 => png::ColorType::Rgb,
                _ => png::ColorType::Rgba,
            });
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fastest);
            if let Some(info) = recipe {
                enc.add_itxt_chunk("parameters".into(), info.parameters.into())
                    .map_err(|e| e.to_string())?;
                enc.add_itxt_chunk("art-studio".into(), info.embedded.to_string())
                    .map_err(|e| e.to_string())?;
            }
            let mut writer = enc.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(data).map_err(|e| e.to_string())?;
            writer.finish().map_err(|e| e.to_string())?;
        }
        Format::Jpeg(quality) => {
            if recipe.is_some() {
                return Err("JPEG does not store a studio recipe".into());
            }
            let rgb;
            let bytes = if channels == 4 {
                // JPEG has no alpha. Only flatten on an explicit JPEG export.
                rgb = data
                    .as_chunks::<4>().0.iter()
                    .flat_map(|px| {
                        let a = u32::from(px[3]);
                        [px[0], px[1], px[2]]
                            .map(|v| ((u32::from(v) * a + 255 * (255 - a) + 127) / 255) as u8)
                    })
                    .collect::<Vec<_>>();
                &rgb[..]
            } else {
                data
            };
            jpeg_encoder::Encoder::new(&mut output, quality)
                .encode(
                    bytes,
                    width.try_into().map_err(|_| "JPEG width")?,
                    height.try_into().map_err(|_| "JPEG height")?,
                    if channels == 1 {
                        jpeg_encoder::ColorType::Luma
                    } else {
                        jpeg_encoder::ColorType::Rgb
                    },
                )
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(output)
}

/// Library masters must carry the same identity as the library row. Do not accept arbitrary images here.
pub fn read_master(
    mut source: impl BufRead + Seek,
    id: Option<&str>,
) -> Result<(Pixels, String, Value), String> {
    if source
        .fill_buf()
        .map_err(|e| e.to_string())?
        .starts_with(&[0, 0, 0, 12])
    {
        let mut bytes = Vec::new();
        use std::io::Read;
        source
            .take(MAX_DECODE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        return boxed::read(&bytes, id, None);
    }
    let mut dec = image_webp::WebPDecoder::new(source).map_err(|e| e.to_string())?;
    dec.set_memory_limit(MAX_DECODE);
    if dec.is_lossy() {
        return Err("lossy WebP is not a library master".into());
    }
    if dec.is_animated() {
        return Err("animated work".into());
    }
    let (width, height) = dec.dimensions();
    let len = dec
        .output_buffer_size()
        .filter(|n| *n > 0 && *n <= MAX_DECODE)
        .ok_or("oversized work")?;
    let xml = dec
        .xmp_metadata()
        .map_err(|e| e.to_string())?
        .ok_or("missing recipe")?;
    let body = std::str::from_utf8(&xml)
        .map_err(|e| e.to_string())?
        .strip_prefix(XMP_OPEN)
        .and_then(|s| s.strip_suffix(XMP_CLOSE))
        .ok_or("invalid recipe")?;
    let (channels, params, recipe): (u8, String, Value) =
        serde_json::from_slice(&STANDARD.decode(body).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if let Some(id) = id {
        if recipe.get("id").and_then(Value::as_str) != Some(id) {
            return Err("embedded work identity does not match the index".into());
        }
    }
    let mut bytes = vec![0; len];
    dec.read_image(&mut bytes).map_err(|e| e.to_string())?;
    if channels == 1 && !dec.has_alpha() {
        for i in 0..len / 3 {
            bytes[i] = bytes[i * 3];
        }
        bytes.truncate(len / 3);
    } else if channels == 4 && !dec.has_alpha() {
        bytes = bytes
            .as_chunks::<3>().0.iter()
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect();
    } else if channels != if dec.has_alpha() { 4 } else { 3 } {
        return Err("inconsistent channel count".into());
    }
    let pixels = Pixels::new(width, height, channels, bytes).ok_or("invalid pixels")?;
    Ok((pixels, params, recipe))
}

/// Lossless step storage. Feed native pixels directly; never quantize to a palette.
pub fn write_progress(
    writer: impl std::io::Write,
    width: u32,
    height: u32,
    channels: u8,
    frames: impl ExactSizeIterator<Item = impl AsRef<[u8]>>,
) -> Result<(), String> {
    let count = u32::try_from(frames.len()).map_err(|_| "too many frames")?;
    if count < 2 { return Err("not enough frames".into()); }
    let mut encoder = png::Encoder::new(writer, width, height);
    encoder.set_color(match channels {
        1 => png::ColorType::Grayscale,
        3 => png::ColorType::Rgb,
        4 => png::ColorType::Rgba,
        _ => return Err("unsupported preview layout".into()),
    });
    encoder.set_compression(png::Compression::Fast);
    let err = |e: png::EncodingError| e.to_string();
    encoder.set_animated(count, 0).map_err(err)?;
    encoder.set_blend_op(png::BlendOp::Source).map_err(err)?;
    let mut out = encoder.write_header().map_err(err)?;
    for (index, frame) in frames.enumerate() {
        let ms = if index + 1 == count as usize { 1400 } else { (6000 / count).clamp(1, 500) };
        out.set_frame_delay(ms as u16, 1000).map_err(err)?;
        out.write_image_data(frame.as_ref()).map_err(err)?;
    }
    out.finish().map_err(err)
}

pub fn dimensions(path: &std::path::Path) -> Result<(u32, u32), String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > MAX_DECODE as u64 {
        return Err("oversized file".into());
    }
    if path.extension().is_some_and(|e| e == "jxl") {
        let img = jxl_oxide::JxlImage::read_with_defaults(std::io::BufReader::new(file))
            .map_err(|e| e.to_string())?;
        return Ok((img.width(), img.height()));
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take(MAX_DECODE as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(j2k::J2kDecoder::new(&bytes)
        .map_err(|e| e.to_string())?
        .info()
        .dimensions)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lossless_including_hidden_color_and_identity() {
        for (channels, data) in [
            (1, vec![3, 11]),
            (3, vec![1, 2, 3, 6, 7, 8]),
            (4, vec![57, 21, 12, 0, 11, 255, 80, 199]),
            (4, vec![3, 5, 9, 255, 6, 7, 8, 255]),
        ] {
            let pixels = Pixels::new(2, 1, channels, data).unwrap();
            let recipe = serde_json::json!({"id":"test","seed":7});
            let bytes = encode(
                &pixels,
                Format::Webp,
                Some(Recipe {
                    parameters: "雪<&",
                    embedded: &recipe,
                }),
            )
            .unwrap();
            assert_eq!(&bytes[8..12], b"WEBP");
            assert!(bytes.windows(4).any(|s| s == b"VP8L"));
            assert_eq!(
                read_master(std::io::Cursor::new(&bytes), Some("test")).unwrap(),
                (pixels, "雪<&".to_owned(), recipe)
            );
            assert!(read_master(std::io::Cursor::new(&bytes), Some("other")).is_err());
        }
    }
}
