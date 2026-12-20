use std::path::Path;

use image::{imageops::FilterType, RgbImage};

use super::*;

pub(super) const IDENTITY: &str = "edgetam-fp32v-int8d-1024";
const REVISION: &str = "edgetam-fp32v-int8d-1024-v2";
const VISION_ROLE: &str = "edgetam-vision";
const PROMPT_ROLE: &str = "edgetam-prompt";

const IMAGE_SIZE: u32 = 1024;
const IMAGE_PIXELS: usize = (IMAGE_SIZE as usize) * (IMAGE_SIZE as usize);
const MASK_SIDE: usize = 256;
const MASK_PIXELS: usize = MASK_SIDE * MASK_SIDE;

const EMBEDDING_0: usize = 32 * 256 * 256;
const EMBEDDING_1: usize = 64 * 128 * 128;
const EMBEDDING_2: usize = 256 * 64 * 64;
pub(super) const EMBEDDING_LEN: usize = EMBEDDING_0 + EMBEDDING_1 + EMBEDDING_2;
const EMBEDDING_WIDTH: u32 = 4096;
const EMBEDDING_HEIGHT: u32 = 1024;

const EMBEDDING_SHAPES: [&[usize]; 3] = [&[1, 32, 256, 256], &[1, 64, 128, 128], &[1, 256, 64, 64]];
const EMBEDDING_WINDOWS: [std::ops::Range<usize>; 3] = [
    0..EMBEDDING_0,
    EMBEDDING_0..EMBEDDING_0 + EMBEDDING_1,
    EMBEDDING_0 + EMBEDDING_1..EMBEDDING_LEN,
];

const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

const VISION_GRAPH: &str = "vision_encoder.onnx";
const VISION_DATA: &str = "vision_encoder.onnx_data";
const PROMPT_GRAPH: &str = "onnx_prompt_encoder_mask_decoder_int8.onnx";
const PROMPT_DATA: &str = "prompt_encoder_mask_decoder_int8.onnx_data";
const VISION_GRAPH_LEN: u64 = 192_225;
const VISION_DATA_LEN: u64 = 19_532_576;
const PROMPT_GRAPH_LEN: u64 = 289_884;
const PROMPT_DATA_LEN: u64 = 8_662_016;
const VISION_GRAPH_SHA256: [u8; 32] = sha256("ed068218eba96760fe02d04ce899c449660ac813a088d80ed7f42c8bb01e7cec");
const VISION_DATA_SHA256: [u8; 32] = sha256("21e75dba7077dfcb53e8c9a6e99977156f2240ff3f1f9cddc43d66aa1ecb528e");
const PROMPT_GRAPH_SHA256: [u8; 32] = sha256("c645a65e15e10076078e0b4a26a1e51bf7879f28eacd92bd3af20d49d891ec5a");
const PROMPT_DATA_SHA256: [u8; 32] = sha256("f10132c5f6fbdf2c4f7e9f0148ce8fde4b7d8887f6f512f58fe0b693a89d985f");

const fn sha256_nibble(byte: u8) -> u8 {
    match byte {
        b'0'..=b'9' => byte - b'0',
        b'a'..=b'f' => byte - b'a' + 10,
        b'A'..=b'F' => byte - b'A' + 10,
        _ => panic!("invalid SHA-256 hex digit"),
    }
}

pub(super) const fn sha256(hex: &str) -> [u8; 32] {
    let bytes = hex.as_bytes();
    assert!(bytes.len() == 64, "SHA-256 hex length");
    let mut digest = [0_u8; 32];
    let mut index = 0;
    while index < 32 {
        digest[index] = (sha256_nibble(bytes[index * 2]) << 4) | sha256_nibble(bytes[index * 2 + 1]);
        index += 1;
    }
    digest
}

pub(crate) fn vetted(models_root: &Path) -> Option<VettedGraphs> {
    let directory = models_root.join("aux").join("vision").join("EdgeTAM-ONNX");
    let installed = [VISION_GRAPH, VISION_DATA, PROMPT_GRAPH, PROMPT_DATA].iter()
        .all(|name| std::fs::metadata(directory.join(name)).is_ok_and(|metadata| metadata.is_file()));
    if !installed {
        tracing::warn!("vision backend unavailable: EdgeTAM graphs are not installed in {}", directory.display());
        return None;
    }
    Some(VettedGraphs {
        capabilities: Capabilities { points: true, ..Capabilities::default() },
        graphs: vec![
            Graph {
                role: VISION_ROLE,
                revision: REVISION,
                path: directory.join(VISION_GRAPH),
                byte_len: VISION_GRAPH_LEN,
                sha256: VISION_GRAPH_SHA256,
                data: vec![DataFile { name: VISION_DATA, byte_len: VISION_DATA_LEN, sha256: VISION_DATA_SHA256 }],
            },
            Graph {
                role: PROMPT_ROLE,
                revision: REVISION,
                path: directory.join(PROMPT_GRAPH),
                byte_len: PROMPT_GRAPH_LEN,
                sha256: PROMPT_GRAPH_SHA256,
                data: vec![DataFile { name: PROMPT_DATA, byte_len: PROMPT_DATA_LEN, sha256: PROMPT_DATA_SHA256 }],
            },
        ],
        adapter: Box::new(bind),
    })
}

pub(super) const TINY: &str = "sam2.1-hiera-tiny-fp32-1024-v1";

// Both exports use the same three embedding planes and prompt tensor contract.
// Select a complete pair only; never mix an encoder with another model's decoder.
pub(crate) fn vetted_on(models_root: &Path, cuda: bool) -> Option<VettedGraphs> {
    let directory = models_root.join("aux/vision/sam2.1-hiera-tiny-ONNX");
    if !cuda || ![VISION_GRAPH, VISION_DATA, "prompt_encoder_mask_decoder.onnx", "prompt_encoder_mask_decoder.onnx_data"]
        .iter().all(|name| directory.join(name).is_file())
    {
        return vetted(models_root);
    }
    let tiny = VettedGraphs {
        capabilities: Capabilities { points: true, ..Capabilities::default() },
        graphs: vec![
            Graph {
                role: VISION_ROLE,
                revision: TINY,
                path: directory.join("vision_encoder.onnx"),
                byte_len: 354238,
                sha256: sha256("4f30aacd3aaefbca81a0b7fe4c1fc96345570ea0a6f80ced599493d1b3be2e8c"),
                data: vec![DataFile {
                    name: "vision_encoder.onnx_data",
                    byte_len: 134084864,
                    sha256: sha256("e83df9866a5afe68ea7f0f721f18f65137fc3acbf0da1c74e946d363e09c69cc"),
                }],
            },
            Graph {
                role: PROMPT_ROLE,
                revision: TINY,
                path: directory.join("prompt_encoder_mask_decoder.onnx"),
                byte_len: 213114,
                sha256: sha256("874414704c5d686db7d206a35f6e15d26563d50c8c4468fccc6739bd7e491dcf"),
                data: vec![DataFile {
                    name: "prompt_encoder_mask_decoder.onnx_data",
                    byte_len: 20958208,
                    sha256: sha256("e9874d900dd4134ed60eab1e97910327c2419e0b2954485d8fd6e7f1a1470f47"),
                }],
            },
        ],
        adapter: Box::new(|run| Box::new(EdgeTam { run, identity: TINY })),
    };
    if tiny.complete() { Some(tiny) } else { vetted(models_root) }
}

struct EdgeTam {
    identity: &'static str,
    run: Box<RunGraph>,
}

fn bind(run: Box<RunGraph>) -> Box<dyn VisionBackend> {
    Box::new(EdgeTam { run, identity: IDENTITY })
}

impl VisionBackend for EdgeTam {
    fn identity(&self) -> &str {
        self.identity
    }

    fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError> {
        let input = TensorInput {
            name: "pixel_values",
            shape: vec![1, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize],
            values: TensorValues::F32(pixels_input(pixels)?),
        };
        let outputs = (self.run)(
            VISION_ROLE,
            vec![input],
            &["image_embeddings.0", "image_embeddings.1", "image_embeddings.2"],
        )?;
        assemble_embedding(outputs, (pixels.width, pixels.height))
    }

    fn select(&self, embedding: &Embedding, points: &[Point], area: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError> {
        let outputs = (self.run)(PROMPT_ROLE, build_inputs(embedding, points, area)?, &["iou_scores", "pred_masks"])?;
        if outputs.len() != 2 {
            return Err(VisionError::failed("selection outputs"));
        }
        let mut outputs = outputs.into_iter();
        let (iou_shape, iou_scores) = outputs.next().ok_or_else(|| VisionError::failed("selection outputs"))?;
        let (mask_shape, mask_logits) = outputs.next().ok_or_else(|| VisionError::failed("selection outputs"))?;
        select_masks(&iou_shape, &iou_scores, &mask_shape, &mask_logits)
    }

    fn text(&self, _: &Embedding, _: &str) -> Result<Vec<MaskScores>, VisionError> {
        Err(VisionError::unavailable())
    }

    fn foreground(&self, _: &Pixels, _: BackgroundMode) -> Result<MaskScores, VisionError> {
        Err(VisionError::unavailable())
    }

    fn depth(&self, _: &Pixels) -> Result<DepthScores, VisionError> {
        Err(VisionError::unavailable())
    }
}

pub(super) fn pixels_input(pixels: &Pixels) -> Result<Vec<f32>, VisionError> {
    if pixels.channels != 3 || pixels.width == 0 || pixels.height == 0 {
        return Err(VisionError::failed("vision input pixels"));
    }
    let expected = (pixels.width as usize)
        .checked_mul(pixels.height as usize)
        .and_then(|count| count.checked_mul(3))
        .ok_or_else(|| VisionError::failed("vision input pixels"))?;
    if pixels.data.len() != expected {
        return Err(VisionError::failed("vision input pixels"));
    }
    let image = RgbImage::from_raw(pixels.width, pixels.height, pixels.data.clone())
        .ok_or_else(|| VisionError::failed("vision input pixels"))?;
    let resized = image::imageops::resize(&image, IMAGE_SIZE, IMAGE_SIZE, FilterType::Triangle);
    Ok(normalized(&resized))
}

fn normalized(image: &RgbImage) -> Vec<f32> {
    let mut values = vec![0.0_f32; IMAGE_PIXELS * 3];
    for channel in 0..3 {
        let offset = channel * IMAGE_PIXELS;
        for (index, pixel) in image.pixels().enumerate() {
            values[offset + index] = (f32::from(pixel.0[channel]) / 255.0 - MEAN[channel]) / STD[channel];
        }
    }
    values
}

pub(super) fn assemble_embedding(outputs: Vec<TensorOutput>, source_size: (u32, u32)) -> Result<Embedding, VisionError> {
    if outputs.len() != EMBEDDING_SHAPES.len() {
        return Err(VisionError::failed("embedding outputs"));
    }
    let mut values = Vec::with_capacity(EMBEDDING_LEN);
    for ((shape, part), expected) in outputs.into_iter().zip(EMBEDDING_SHAPES) {
        if shape.as_slice() != expected {
            return Err(VisionError::failed("embedding shape"));
        }
        values.extend(part);
    }
    if values.len() != EMBEDDING_LEN {
        return Err(VisionError::failed("embedding length"));
    }
    Ok(Embedding { source_size, width: EMBEDDING_WIDTH, height: EMBEDDING_HEIGHT, values: values.into_boxed_slice() })
}

pub(super) fn build_inputs(embedding: &Embedding, points: &[Point], area: Option<BoxPrompt>) -> Result<Vec<TensorInput>, VisionError> {
    if embedding.values.len() != EMBEDDING_LEN {
        return Err(VisionError::failed("embedding shape"));
    }
    let (source_width, source_height) = embedding.source_size;
    if source_width == 0 || source_height == 0 {
        return Err(VisionError::failed("embedding source"));
    }
    if points.is_empty() && area.is_none() {
        return Err(VisionError::invalid("points / box"));
    }
    let scale_x = IMAGE_SIZE as f32 / source_width as f32;
    let scale_y = IMAGE_SIZE as f32 / source_height as f32;
    let mut coordinates = Vec::with_capacity(points.len() * 2);
    let mut labels = Vec::with_capacity(points.len());
    for point in points {
        coordinates.push(point.x as f32 * scale_x);
        coordinates.push(point.y as f32 * scale_y);
        labels.push(match point.label {
            PointLabel::Positive => 1_i64,
            PointLabel::Negative => 0_i64,
        });
    }
    let boxes = match area {
        Some(area) => {
            if area.width == 0 || area.height == 0 {
                return Err(VisionError::invalid("box"));
            }
            let right = u64::from(area.x) + u64::from(area.width);
            let bottom = u64::from(area.y) + u64::from(area.height);
            vec![
                area.x as f32 * scale_x,
                area.y as f32 * scale_y,
                right as f32 * scale_x,
                bottom as f32 * scale_y,
            ]
        }
        None => Vec::new(),
    };
    let point_count = points.len();
    let box_count = usize::from(area.is_some());
    let embedding_input = |index: usize| TensorInput {
        name: match index {
            0 => "image_embeddings.0",
            1 => "image_embeddings.1",
            _ => "image_embeddings.2",
        },
        shape: EMBEDDING_SHAPES[index].to_vec(),
        values: TensorValues::F32(embedding.values[EMBEDDING_WINDOWS[index].clone()].to_vec()),
    };
    Ok(vec![
        TensorInput { name: "input_points", shape: vec![1, 1, point_count, 2], values: TensorValues::F32(coordinates) },
        TensorInput { name: "input_labels", shape: vec![1, 1, point_count], values: TensorValues::I64(labels) },
        TensorInput { name: "input_boxes", shape: vec![1, box_count, 4], values: TensorValues::F32(boxes) },
        embedding_input(0),
        embedding_input(1),
        embedding_input(2),
    ])
}

pub(super) fn select_masks(
    iou_shape: &[usize], iou_scores: &[f32], mask_shape: &[usize], mask_logits: &[f32],
) -> Result<Vec<MaskScores>, VisionError> {
    if iou_shape.len() != 3 || iou_shape[0] != 1 || iou_shape[2] != 3
        || iou_scores.len() != iou_shape[1] * 3
        || iou_scores.iter().any(|score| !score.is_finite())
    {
        return Err(VisionError::failed("iou scores"));
    }
    let objects = iou_shape[1];
    if mask_shape.len() != 5 || mask_shape[0] != 1 || mask_shape[1] != objects || mask_shape[2] != 3
        || mask_shape[3] != MASK_SIDE || mask_shape[4] != MASK_SIDE
    {
        return Err(VisionError::failed("mask shape"));
    }
    if mask_logits.len() != objects * 3 * MASK_PIXELS {
        return Err(VisionError::failed("mask shape"));
    }
    let mut masks = Vec::with_capacity(objects);
    for object in 0..objects {
        let scores = &iou_scores[object * 3..object * 3 + 3];
        let mut best = 0;
        for candidate in 1..3 {
            if scores[candidate] > scores[best] {
                best = candidate;
            }
        }
        let offset = (object * 3 + best) * MASK_PIXELS;
        let logits = &mask_logits[offset..offset + MASK_PIXELS];
        if logits.iter().any(|logit| !logit.is_finite()) {
            return Err(VisionError::failed("mask logits"));
        }
        let values = logits.iter().map(|&logit| 1.0 / (1.0 + (-logit).exp())).collect();
        masks.push(MaskScores(Grid { width: MASK_SIDE as u32, height: MASK_SIDE as u32, values }));
    }
    Ok(masks)
}
