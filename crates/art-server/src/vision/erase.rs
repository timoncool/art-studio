//! Local MI-GAN inference. Nothing is written to the library or the project.
use std::{borrow::Cow, io::Cursor, path::Path};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ort::value::Tensor;
use serde::{Deserialize, Serialize};

use super::{edge::sha256, DeviceSettings, Graph, VisionError};

const MAX_SIDE: u32 = 2048;
// Enough for an incompressible RGBA8 crop, PNG filters and container overhead.
const MAX_PNG: usize = 18 * 1024 * 1024;
pub(crate) const MAX_BASE64: usize = MAX_PNG.div_ceil(3) * 4;
pub(crate) const MAX_BODY_BYTES: usize = MAX_BASE64 * 2 + 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input<'a> {
    #[serde(borrow)]
    image_png: Cow<'a, str>,
    #[serde(borrow)]
    mask_png: Cow<'a, str>,
}

#[derive(Serialize)]
pub(crate) struct Answer {
    image_png: String,
}

struct Raster {
    width: u32,
    height: u32,
    channels: usize,
    bytes: Vec<u8>,
}

fn decode(encoded: &str, field: &'static str) -> Result<Raster, VisionError> {
    let invalid = || VisionError::invalid(field);
    if encoded.is_empty() || encoded.len() > MAX_BASE64 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_limits(png::Limits { bytes: MAX_PNG });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let header = decoder.read_header_info().map_err(|_| invalid())?;
    let (width, height) = (header.width, header.height);
    if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height) {
        return Err(invalid());
    }
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    if reader.info().animation_control.is_some() {
        return Err(invalid());
    }
    let count = (width * height) as usize;
    let size = reader.output_buffer_size().filter(|n| *n <= count * 4).ok_or_else(invalid)?;
    let mut bytes = vec![0; size];
    let frame = reader.next_frame(&mut bytes).map_err(|_| invalid())?;
    reader.finish().map_err(|_| invalid())?;
    let channels = frame.color_type.samples();
    if frame.bit_depth != png::BitDepth::Eight || frame.color_type == png::ColorType::Indexed
        || frame.width != width || frame.height != height || size != count * channels
    {
        return Err(invalid());
    }
    Ok(Raster { width, height, channels, bytes })
}

impl Raster {
    fn planar_rgb(&self) -> Vec<u8> {
        let len = (self.width * self.height) as usize;
        let mut planes = vec![0; len * 3];
        for (i, pixel) in self.bytes.chunks_exact(self.channels).enumerate() {
            planes[i] = pixel[0];
            planes[i + len] = if self.channels >= 3 { pixel[1] } else { pixel[0] };
            planes[i + len * 2] = if self.channels >= 3 { pixel[2] } else { pixel[0] };
        }
        planes
    }

    fn erase_mask(&self) -> Result<Vec<u8>, VisionError> {
        let mut mask = Vec::with_capacity((self.width * self.height) as usize);
        for pixel in self.bytes.chunks_exact(self.channels) {
            let (gray, alpha) = match pixel {
                [v] => (*v, 255),
                [v, a] => (*v, *a),
                [r, g, b] if r == g && g == b => (*r, 255),
                [r, g, b, a] if *a == 0 || (r == g && g == b) => (*r, *a),
                _ => return Err(VisionError::invalid("mask_png")),
            };
            // Public API: white means erase. MI-GAN: black hole, white context.
            mask.push(if u16::from(gray) * u16::from(alpha) >= 128 * 255 { 0 } else { 255 });
        }
        if !mask.contains(&0) {
            return Err(VisionError::invalid("mask_empty"));
        }
        Ok(mask)
    }
}

fn infer(root: &Path, device: &DeviceSettings, width: usize, height: usize, rgb: Vec<u8>, mask: Vec<u8>)
    -> Result<Vec<u8>, VisionError>
{
    let graph = Graph {
        role: "migan_erase",
        revision: "pipeline_v2",
        path: root.join("MI-GAN").join("migan_pipeline_v2.onnx"),
        byte_len: 28_079_181,
        sha256: sha256("6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b"),
        data: Vec::new(),
    };
    let session = device.plan.acquire_ort(&graph)?;
    let image = Tensor::from_array((vec![1, 3, height, width], rgb)).map_err(|_| VisionError::failed("MI-GAN image"))?;
    let mask = Tensor::from_array((vec![1, 1, height, width], mask)).map_err(|_| VisionError::failed("MI-GAN mask"))?;
    let mut session = session.lock().map_err(|_| VisionError::failed("MI-GAN session lock"))?;
    let outputs = session.run(vec![("image", image), ("mask", mask)]).map_err(|err| {
        tracing::error!("MI-GAN inference failed: {err}");
        VisionError::failed("MI-GAN inference")
    })?;
    let (shape, values) = outputs.get("result").ok_or_else(|| VisionError::failed("MI-GAN output name"))?
        .try_extract_tensor::<u8>().map_err(|_| VisionError::failed("MI-GAN output tensor"))?;
    if shape[..] != [1, 3, height as i64, width as i64] || values.len() != 3 * width * height {
        return Err(VisionError::failed("MI-GAN output shape"));
    }
    Ok(values.to_vec())
}

pub(crate) fn erase_png(root: &Path, device: &DeviceSettings, body: &[u8]) -> Result<Answer, VisionError> {
    process(body, |w, h, rgb, mask| infer(root, device, w, h, rgb, mask))
}

fn process(body: &[u8], run: impl FnOnce(usize, usize, Vec<u8>, Vec<u8>) -> Result<Vec<u8>, VisionError>)
    -> Result<Answer, VisionError>
{
    let request: Input<'_> = serde_json::from_slice(body).map_err(|_| VisionError::invalid("image_png / mask_png"))?;
    let image = decode(&request.image_png, "image_png")?;
    let mask = decode(&request.mask_png, "mask_png")?;
    if (image.width, image.height) != (mask.width, mask.height) {
        return Err(VisionError::invalid("mask_size"));
    }
    let keep = mask.erase_mask()?;
    drop(mask);
    let len = keep.len();
    let result = run(image.width as usize, image.height as usize, image.planar_rgb(), keep.clone())?;
    if result.len() != len * 3 {
        return Err(VisionError::failed("MI-GAN output length"));
    }
    // Do not depend on the graph's reconstruction of the unselected pixels.
    let mut rgb = Vec::with_capacity(len * 3);
    for (i, source) in image.bytes.chunks_exact(image.channels).enumerate() {
        if keep[i] == 0 {
            rgb.extend_from_slice(&[result[i], result[len + i], result[2 * len + i]]);
        } else if image.channels < 3 {
            rgb.extend_from_slice(&[source[0]; 3]);
        } else {
            rgb.extend_from_slice(&source[..3]);
        }
    }
    let png = art_media::encode_raw(&rgb, image.width, image.height, 3, art_media::Format::Png, None)
        .map_err(|_| VisionError::failed("MI-GAN PNG"))?;
    Ok(Answer { image_png: STANDARD.encode(png) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(data: &[u8], w: u32, h: u32, channels: u8) -> String {
        STANDARD.encode(art_media::encode_raw(data, w, h, channels, art_media::Format::Png, None).unwrap())
    }

    #[test]
    #[ignore = "needs installed MI-GAN via ART_VISION_TEST_MODELS and ORT_DYLIB_PATH"]
    fn live_erase_preserves_context_and_reconstructs_a_flat_background() {
        let root = std::path::PathBuf::from(std::env::var_os("ART_VISION_TEST_MODELS").unwrap());
        let temp = tempfile::tempdir().unwrap();
        let device = DeviceSettings::load(temp.path(), std::env::var_os("ART_VISION_TEST_CUDA").is_some());
        let mut image = vec![170; 512 * 512 * 3];
        let mut mask = vec![0; 512 * 512];
        for y in 192..320 {
            for x in 192..320 {
                let i = y * 512 + x;
                mask[i] = 255;
                if x > 200 && x < 312 && y > 200 && y < 312 {
                    image[3*i..3*i+3].copy_from_slice(&[240, 30, 10]);
                }
            }
        }
        let body = request(&png(&image, 512, 512, 3), &png(&mask, 512, 512, 1));
        for _ in 0..2 {
            let start = std::time::Instant::now();
            let answer = erase_png(&root, &device, &body).unwrap();
            let elapsed = start.elapsed();
            let out = decode(&answer.image_png, "output").unwrap();
            let mut error = 0_u64;
            for (i, pixel) in out.bytes.as_chunks::<3>().0.iter().enumerate() {
                if mask[i] == 0 {
                    assert_eq!(pixel, &image[i*3..i*3+3]);
                } else {
                    error += pixel.iter().map(|&c| u64::from(c.abs_diff(170))).sum::<u64>();
                }
            }
            let mae = error as f64 / (128. * 128. * 3.);
            println!("MI-GAN elapsed={elapsed:?}; masked MAE={mae:.3}; outside change=0");
            assert!(mae < 35., "expected removal, not an unchanged patch");
        }
    }

    fn request(image: &str, mask: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({ "image_png": image, "mask_png": mask })).unwrap()
    }

    #[test]
    fn planar_rgb_keep_polarity_and_unselected_pixels_are_exact() {
        let image = png(&[1,2,3,255, 4,5,6,255, 7,8,9,1, 10,11,12,255, 13,14,15,255, 16,17,18,255], 3, 2, 4);
        let mask = png(&[0,255,0, 0,0,255], 3, 2, 1);
        let answer = process(&request(&image, &mask), |w, h, rgb, mask| {
            assert_eq!((w, h), (3, 2));
            assert_eq!(rgb, [1,4,7,10,13,16, 2,5,8,11,14,17, 3,6,9,12,15,18]);
            assert_eq!(mask, [255,0,255, 255,255,0]);
            // A graph that would change the entire frame must still affect only the two holes.
            Ok([vec![40; 6], vec![50; 6], vec![60; 6]].concat())
        }).unwrap();
        let result = decode(&answer.image_png, "result").unwrap();
        assert_eq!((result.width, result.height, result.channels), (3, 2, 3));
        assert_eq!(result.bytes, [1,2,3, 40,50,60, 7,8,9, 10,11,12, 13,14,15, 40,50,60]);
    }

    #[test]
    fn transparent_white_is_not_a_hole_and_ort_errors_are_not_hidden() {
        let image = png(&[1,2,3, 4,5,6], 2, 1, 3);
        let mask = png(&[255,255,255,0, 255,255,255,255], 2, 1, 4);
        let result = process(&request(&image, &mask), |_, _, _, mask| {
            assert_eq!(mask, [255, 0]);
            Err(VisionError::unavailable())
        });
        assert_eq!(result.err().unwrap().code, "vision_unavailable");
        let truncated = process(&request(&image, &mask), |_, _, _, _| Ok(vec![0; 3]));
        assert_eq!(truncated.err().unwrap().code, "vision_failed");
    }

    #[test]
    fn oversized_base64_rejected_before_decoding() {
        let encoded = "A".repeat(MAX_BASE64 + 1);
        assert_eq!(decode(&encoded, "image_png").err().unwrap().code, "vision_invalid");
    }

    #[test]
    fn bad_inputs_never_load_the_graph() {
        let image = png(&[5,6], 2, 1, 1);
        let too_wide = png(&[0; 2049], 2049, 1, 1);
        let wrong_size = png(&[0,255], 1, 2, 1);
        let empty = png(&[0,0], 2, 1, 1);
        let colour = png(&[255,0,255, 255,255,255], 2, 1, 3);
        let mut truncated = STANDARD.decode(&image).unwrap();
        truncated.truncate(truncated.len() - 12);
        for body in [
            request(&too_wide, &too_wide), request(&image, &wrong_size), request(&image, &empty),
            request(&image, &colour), request(&image, "!!!"), request(&STANDARD.encode(truncated), &image),
            request(&format!("data:image/png;base64,{image}"), &image), request(&image, "YWJj"),
            br#"{"image_png":"a","mask_png":"b","extra":true}"#.to_vec(),
        ] {
            let failed = process(&body, |_, _, _, _| panic!("invalid input reached inference"));
            assert_eq!(failed.err().unwrap().code, "vision_invalid");
        }
    }
}
