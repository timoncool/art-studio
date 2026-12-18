//! Boxed lossless formats. No intermediate raster files or color conversions.
use super::*;
use j2k::*;
const JXL: &[u8] = b"\0\0\0\x0cJXL \r\n\x87\n\0\0\0\x14ftypjxl \0\0\0\0jxl ";
const JPH: &[u8] = b"\0\0\0\x0cjP  \r\n\x87\n";
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn put(out: &mut Vec<u8>, tag: &[u8; 4], payload: &[u8]) -> Result<(), String> {
    let n = u32::try_from(payload.len() + 8).map_err(err)?;
    out.extend(n.to_be_bytes());
    out.extend(tag);
    out.extend(payload);
    Ok(())
}
pub(super) fn encode(
    data: &[u8],
    w: u32,
    h: u32,
    c: u8,
    format: Format,
    recipe: Option<Recipe<'_>>,
) -> Result<Vec<u8>, String> {
    let mut out = if matches!(format, Format::Jph) {
        let samples = J2kLosslessSamples::new(data, w, h, c.into(), 8, false).map_err(err)?;
        let mut opt = J2kLosslessEncodeOptions::default();
        opt.backend = EncodeBackendPreference::CpuOnly;
        opt.block_coding_mode = J2kBlockCodingMode::HighThroughput;
        opt.progression = J2kProgressionOrder::Rlcp;
        opt.max_decomposition_levels = Some(5);
        opt.validation = J2kEncodeValidation::External;
        let stream = encode_j2k_lossless(samples, &opt).map_err(err)?;
        wrap_j2k_codestream(&stream.codestream, J2kFileWrapOptions::jph()).map_err(err)?
    } else {
        use zune_core::{bit_depth::BitDepth, colorspace::ColorSpace, options::EncoderOptions};
        let color = match c {
            1 => ColorSpace::Luma,
            3 => ColorSpace::RGB,
            _ => ColorSpace::RGBA,
        };
        let mut out = JXL.to_vec();
        let pos = out.len();
        put(&mut out, b"jxlc", &[])?;
        let opt = EncoderOptions::new(w as usize, h as usize, color, BitDepth::Eight);
        zune_jpegxl::JxlSimpleEncoder::new(data, opt)
            .encode(&mut out)
            .map_err(|e| format!("{e:?}"))?;
        let len = u32::try_from(out.len() - pos).map_err(err)?;
        out[pos..pos + 4].copy_from_slice(&len.to_be_bytes());
        out
    };
    if let Some(r) = recipe {
        let body =
            STANDARD.encode(serde_json::to_vec(&(c, r.parameters, r.embedded)).map_err(err)?);
        put(
            &mut out,
            b"xml ",
            format!("{XMP_OPEN}{body}{XMP_CLOSE}").as_bytes(),
        )?;
    }
    Ok(out)
}
fn recipe(mut data: &[u8]) -> Result<(u8, String, Value), String> {
    while data.len() >= 8 {
        let len = u32::from_be_bytes(data[..4].try_into().unwrap()) as usize;
        if len < 8 || len > data.len() {
            return Err("invalid box size".into());
        }
        if &data[4..8] == b"xml " && len <= 16 << 20 {
            let xml = std::str::from_utf8(&data[8..len]).map_err(err)?;
            if let Some(body) = xml
                .strip_prefix(XMP_OPEN)
                .and_then(|s| s.strip_suffix(XMP_CLOSE))
            {
                return serde_json::from_slice(&STANDARD.decode(body).map_err(err)?).map_err(err);
            }
        }
        data = &data[len..];
    }
    Err("missing recipe".into())
}
fn size(w: u32, h: u32, c: u8) -> Result<usize, String> {
    (w as usize)
        .checked_mul(h as usize)
        .and_then(|v| v.checked_mul(c as usize))
        .filter(|n| *n > 0 && *n <= MAX_DECODE)
        .ok_or("oversized raster".into())
}
pub(crate) fn read(
    bytes: &[u8],
    id: Option<&str>,
    target: Option<u32>,
) -> Result<(Pixels, String, Value), String> {
    if bytes.len() > MAX_DECODE {
        return Err("oversized work".into());
    }
    let (c, text, value) = recipe(bytes)?;
    if !matches!(c, 1 | 3 | 4) || id.is_some_and(|id| value["id"].as_str() != Some(id)) {
        return Err("invalid master identity or channels".into());
    }
    let pixels = decode(bytes, target)?;
    if pixels.channels != c {
        return Err("wrong channel count".into());
    }
    Ok((pixels, text, value))
}

/// Read a reference or stripped export; no studio metadata required.
pub fn decode(bytes: &[u8], target: Option<u32>) -> Result<Pixels, String> {
    if bytes.len() > MAX_DECODE {
        return Err("oversized work".into());
    }
    let (w, h, data) = if bytes.starts_with(JPH) {
        let mut dec = J2kDecoder::new(bytes).map_err(err)?;
        let (w, h) = dec.info().dimensions;
        size(w, h, 4)?;
        let shift = target
            .map(|n| (w / n.max(1)).max(1).ilog2().min(5) as u8)
            .unwrap_or(0);
        let raster = if shift > 0 {
            dec.decode_region_srgb8_at_reduction(Rect { x: 0, y: 0, w, h }, shift)
                .or_else(|_| dec.decode_srgb8())
        } else {
            dec.decode_srgb8()
        }
        .map_err(err)?;
        let (w, h) = raster.dimensions();
        (w, h, raster.into_data())
    } else if bytes.starts_with(&JXL[..12]) || bytes.starts_with(&[0xff, 0x0a]) {
        let dec = jxl_oxide::JxlImage::read_with_defaults(bytes).map_err(err)?;
        let (w, h) = (dec.width(), dec.height());
        let c = dec.pixel_format().channels() as u8;
        if !matches!(c, 1 | 3 | 4) {
            return Err("wrong channels".into());
        }
        let mut data = vec![0; size(w, h, c)?];
        let frame = dec.render_frame(0).map_err(err)?;
        if frame.stream().write_to_buffer(&mut data) != data.len() {
            return Err("short JXL frame".into());
        }
        (w, h, data)
    } else {
        return Err("unknown container".into());
    };
    let n = (w as usize)
        .checked_mul(h as usize)
        .filter(|&n| n != 0)
        .ok_or("invalid raster")?;
    let channels = u8::try_from(data.len() / n).map_err(err)?;
    Pixels::new(w, h, channels, data).ok_or("invalid pixels".into())
}
#[test]
fn lossless_roundtrip() {
    for fmt in [Format::Jph, Format::Jxl, Format::Webp] {
        for (w, h) in [(1, 1), (7, 9), (257, 129)] {
            if w == 1 && matches!(fmt, Format::Jxl) {
                continue;
            } // zune-jpegxl minimum side is 2
            for c in [1, 3, 4] {
                let mut data: Vec<u8> = (0..w * h * c as u32)
                    .map(|v| v.wrapping_mul(173) as u8)
                    .collect();
                if c == 4 {
                    data[3] = 0
                }
                let p = Pixels::new(w, h, c, data).unwrap();
                let meta =
                    serde_json::json!({"id":"x","recipe":{"seed":99999999,"prompt":"猫 🦊 <>&"}});
                let bytes = super::encode(
                    &p,
                    fmt,
                    Some(Recipe {
                        parameters: "Проба",
                        embedded: &meta,
                    }),
                )
                .unwrap();
                let (got, params, obj) =
                    read_master(std::io::Cursor::new(&bytes), Some("x")).unwrap();
                assert_eq!(got, p, "format={:?}, c={c}", std::mem::discriminant(&fmt));
                assert_eq!(params, "Проба");
                assert_eq!(obj, meta);
                assert!(read_master(std::io::Cursor::new(&bytes), Some("z")).is_err());
                if matches!(fmt, Format::Jph) && w == 257 {
                    assert_eq!(read(&bytes, None, Some(64)).unwrap().0.width, 65);
                }
            }
        }
    }
}

#[test]
fn independent_ht_decoder() {
    use pnj2k::decode::PixelFormat;
    for (channels, layout) in [(3, PixelFormat::Rgb8), (4, PixelFormat::Rgba8)] {
        let mut bytes = vec![0; 257 * 133 * channels];
        let mut seed = 65123u32;
        for b in &mut bytes {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            *b = (seed >> 24) as u8;
        }
        if channels == 4 {
            bytes[3] = 0;
        }
        let encoded =
            super::encode_raw(&bytes, 257, 133, channels as u8, Format::Jph, None).unwrap();
        let start = encoded.windows(4).position(|p| p == b"jp2c").unwrap() + 4;
        let stream = &encoded[start..];
        let cs = pnj2k::Codestream::parse(stream, pnj2k::Mode::Strict).unwrap();
        let image = pnj2k::Decoder::new()
            .decode(&cs, stream, &pnj2k::DecodeRequest::new().format(layout))
            .unwrap();
        assert_eq!(image.as_u8().unwrap(), bytes.as_slice());
    }
}

#[test]
fn stripped_exports_and_multigroup_frames() {
    let p = Pixels::new(
        1024,
        1024,
        4,
        (0..1024 * 1024u32)
            .flat_map(|i| {
                [
                    i as u8,
                    (i >> 8) as u8,
                    (i >> 16) as u8,
                    if i % 7 == 0 { 0 } else { 255 },
                ]
            })
            .collect(),
    )
    .unwrap();
    for fmt in [Format::Jph, Format::Jxl] {
        let bytes = super::encode(&p, fmt, None).unwrap();
        assert_eq!(decode(&bytes, None).unwrap(), p);
        assert!(read(&bytes, None, None).is_err());
    }
}
