use std::{
    collections::HashMap,
    ops::Range,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use image::{imageops::FilterType, RgbImage};
use regex::Regex;

use super::{edge::sha256, *};

pub(super) const IDENTITY: &str = "sam3-kitsumate-q4-1008";
const REVISION: &str = "sam3-kitsumate-q4-1008-v1";
const VISION_ROLE: &str = "sam3-vision";
const TEXT_ROLE: &str = "sam3-text";
const DECODER_ROLE: &str = "sam3-decoder";
const TOKENIZER_ROLE: &str = "sam3-tokenizer";

const DIRECTORY: &str = "KitsuMate-sam3-onnx";
const VISION_GRAPH: &str = "onnx_vision_encoder_q4.onnx";
const TEXT_GRAPH: &str = "onnx_text_encoder_q4.onnx";
const DECODER_GRAPH: &str = "onnx_decoder_q4.onnx";
const TOKENIZER_FILE: &str = "tokenizer.json";

const VISION_GRAPH_LEN: u64 = 351_751_054;
const TEXT_GRAPH_LEN: u64 = 222_146_803;
const DECODER_GRAPH_LEN: u64 = 22_485_193;
const TOKENIZER_LEN: u64 = 3_642_073;
const VISION_GRAPH_SHA256: [u8; 32] = sha256("f2c803368201e15b2f5fd72569be1710ce04d532c3a4090c22b4f75396771378");
const TEXT_GRAPH_SHA256: [u8; 32] = sha256("4da0286f1602b977b2f01d1bf083024d2fc87a3f0c7537f9d22ff602b32274b5");
const DECODER_GRAPH_SHA256: [u8; 32] = sha256("6bf39d33d5953c3430fb352c948ee7637ae8f167cb18506b0143d19cf429ce98");
const TOKENIZER_SHA256: [u8; 32] = sha256("6d9109cc838977f3ca94a379eec36aecc7c807e1785cd729660ca2fc0171fb35");

pub(super) const IMAGE_SIZE: u32 = 1008;
const IMAGE_PIXELS: usize = (IMAGE_SIZE as usize) * (IMAGE_SIZE as usize);
pub(super) const TEXT_LEN: usize = 32;
const TEXT_DIM: usize = 256;
const TEXT_FEATURES_LEN: usize = TEXT_LEN * TEXT_DIM;
const QUERIES: usize = 200;
pub(super) const MASK_SIDE: usize = 288;
const MASK_PIXELS: usize = MASK_SIDE * MASK_SIDE;
const SCORE_THRESHOLD: f32 = 0.5;

const FPN0_LEN: usize = 256 * 288 * 288;
const FPN1_LEN: usize = 256 * 144 * 144;
const FPN2_LEN: usize = 256 * 72 * 72;
pub(super) const EMBEDDING_LEN: usize = FPN0_LEN + FPN1_LEN + FPN2_LEN * 2;
pub(super) const EMBEDDING_WIDTH: u32 = 256;
pub(super) const EMBEDDING_HEIGHT: u32 = (EMBEDDING_LEN / EMBEDDING_WIDTH as usize) as u32;
const EMBEDDING_SHAPES: [&[usize]; 4] = [
    &[1, 256, 288, 288],
    &[1, 256, 144, 144],
    &[1, 256, 72, 72],
    &[1, 256, 72, 72],
];
const FPN_NAMES: [&str; 4] = [
    "fpn_hidden_state_0",
    "fpn_hidden_state_1",
    "fpn_hidden_state_2",
    "fpn_position_encoding_2",
];
const EMBEDDING_WINDOWS: [Range<usize>; 4] = [
    0..FPN0_LEN,
    FPN0_LEN..FPN0_LEN + FPN1_LEN,
    FPN0_LEN + FPN1_LEN..FPN0_LEN + FPN1_LEN + FPN2_LEN,
    FPN0_LEN + FPN1_LEN + FPN2_LEN..EMBEDDING_LEN,
];

// CLIP pre-tokenizer pattern of the pinned tokenizer.json.
const PRETOKENIZER: &str =
    r"<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+";

pub(super) fn tokenizer_installed(models_root: &Path) -> bool {
    installed(&models_root.join("aux/vision").join(DIRECTORY).join(TOKENIZER_FILE), TOKENIZER_LEN)
}

pub(super) fn vetted(models_root: &Path) -> Option<VettedGraphs> {
    let directory = models_root.join("aux").join("vision").join(DIRECTORY);
    let installed = [VISION_GRAPH, TEXT_GRAPH, DECODER_GRAPH, TOKENIZER_FILE]
        .iter()
        .all(|name| std::fs::metadata(directory.join(name)).is_ok_and(|metadata| metadata.is_file()));
    if !installed {
        tracing::warn!("vision text backend unavailable: SAM 3 graphs are not installed in {}", directory.display());
        return None;
    }
    let tokenizer = graph(TOKENIZER_ROLE, directory.join(TOKENIZER_FILE), TOKENIZER_LEN, TOKENIZER_SHA256);
    Some(VettedGraphs {
        capabilities: Capabilities { text: true, ..Capabilities::default() },
        graphs: vec![
            graph(VISION_ROLE, directory.join(VISION_GRAPH), VISION_GRAPH_LEN, VISION_GRAPH_SHA256),
            graph(TEXT_ROLE, directory.join(TEXT_GRAPH), TEXT_GRAPH_LEN, TEXT_GRAPH_SHA256),
            graph(DECODER_ROLE, directory.join(DECODER_GRAPH), DECODER_GRAPH_LEN, DECODER_GRAPH_SHA256),
        ],
        adapter: Box::new(move |run| bind(run, tokenizer.clone())),
    })
}

fn graph(role: &'static str, path: PathBuf, byte_len: u64, sha256: [u8; 32]) -> Graph {
    Graph { role, revision: REVISION, path, byte_len, sha256, data: Vec::new() }
}

struct Sam3 {
    run: Box<RunGraph>,
    tokenizer_pin: Graph,
    tokenizer: Mutex<Option<Arc<Tokenizer>>>,
}

fn bind(run: Box<RunGraph>, tokenizer_pin: Graph) -> Box<dyn VisionBackend> {
    Box::new(Sam3 { run, tokenizer_pin, tokenizer: Mutex::new(None) })
}

impl Sam3 {
    fn tokenizer(&self) -> Result<Arc<Tokenizer>, VisionError> {
        let mut slot = self.tokenizer.lock().map_err(|_| VisionError::failed("tokenizer cache"))?;
        if let Some(cached) = &*slot {
            return Ok(cached.clone());
        }
        let bytes = super::session::verified_bytes(&self.tokenizer_pin)?;
        let raw = std::str::from_utf8(&bytes).map_err(|_| VisionError::failed("tokenizer UTF-8"))?;
        let tokenizer = Arc::new(Tokenizer::parse(raw)?);
        *slot = Some(tokenizer.clone());
        Ok(tokenizer)
    }
}

impl VisionBackend for Sam3 {
    fn identity(&self) -> &str {
        IDENTITY
    }

    fn encode(&self, pixels: &Pixels) -> Result<Embedding, VisionError> {
        let input = TensorInput {
            name: "pixel_values",
            shape: vec![1, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize],
            values: TensorValues::F32(pixels_input(pixels)?),
        };
        let outputs = (self.run)(VISION_ROLE, vec![input], &FPN_NAMES)?;
        assemble_embedding(outputs, (pixels.width, pixels.height))
    }

    fn select(&self, _: &Embedding, _: &[Point], _: Option<BoxPrompt>) -> Result<Vec<MaskScores>, VisionError> {
        Err(VisionError::unavailable())
    }

    fn text(&self, embedding: &Embedding, text: &str) -> Result<Vec<MaskScores>, VisionError> {
        let tokenizer = self.tokenizer()?;
        let (input_ids, attention_mask) = tokenizer.encode(text);
        let text_outputs = (self.run)(
            TEXT_ROLE,
            vec![
                TensorInput { name: "input_ids", shape: vec![1, TEXT_LEN], values: TensorValues::I64(input_ids) },
                TensorInput {
                    name: "attention_mask",
                    shape: vec![1, TEXT_LEN],
                    values: TensorValues::I64(attention_mask.clone()),
                },
            ],
            &["text_features"],
        )?;
        let mut text_outputs = text_outputs.into_iter();
        let (shape, text_features) = text_outputs.next().ok_or_else(|| VisionError::failed("text features"))?;
        if text_outputs.next().is_some()
            || shape != [1, TEXT_LEN, TEXT_DIM]
            || text_features.len() != TEXT_FEATURES_LEN
        {
            return Err(VisionError::failed("text features"));
        }
        let mut decoder_inputs = embedding_inputs(embedding)?;
        decoder_inputs.push(TensorInput {
            name: "text_features",
            shape: vec![1, TEXT_LEN, TEXT_DIM],
            values: TensorValues::F32(text_features),
        });
        decoder_inputs.push(TensorInput {
            name: "attention_mask",
            shape: vec![1, TEXT_LEN],
            values: TensorValues::I64(attention_mask),
        });
        let outputs = (self.run)(DECODER_ROLE, decoder_inputs, &["scores", "mask_logits"])?;
        decoder_masks(outputs)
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
    let mut values = vec![0.0_f32; IMAGE_PIXELS * 3];
    for channel in 0..3 {
        let offset = channel * IMAGE_PIXELS;
        for (index, pixel) in resized.pixels().enumerate() {
            values[offset + index] = (f32::from(pixel.0[channel]) / 255.0 - 0.5) / 0.5;
        }
    }
    Ok(values)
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
    Ok(Embedding {
        source_size,
        width: EMBEDDING_WIDTH,
        height: EMBEDDING_HEIGHT,
        values: values.into_boxed_slice(),
    })
}

fn embedding_inputs(embedding: &Embedding) -> Result<Vec<TensorInput>, VisionError> {
    if embedding.values.len() != EMBEDDING_LEN
        || (embedding.width as usize).checked_mul(embedding.height as usize) != Some(EMBEDDING_LEN)
    {
        return Err(VisionError::failed("embedding shape"));
    }
    Ok((0..FPN_NAMES.len())
        .map(|index| TensorInput {
            name: FPN_NAMES[index],
            shape: EMBEDDING_SHAPES[index].to_vec(),
            values: TensorValues::F32(embedding.values[EMBEDDING_WINDOWS[index].clone()].to_vec()),
        })
        .collect())
}

pub(super) fn decoder_masks(mut outputs: Vec<TensorOutput>) -> Result<Vec<MaskScores>, VisionError> {
    if outputs.len() != 2 {
        return Err(VisionError::failed("text outputs"));
    }
    let (mask_shape, logits) = outputs.remove(1);
    let (score_shape, scores) = outputs.remove(0);
    if score_shape != [1, QUERIES] || scores.len() != QUERIES || scores.iter().any(|score| !score.is_finite()) {
        return Err(VisionError::failed("text scores"));
    }
    if mask_shape != [1, QUERIES, MASK_SIDE, MASK_SIDE] || logits.len() != QUERIES * MASK_PIXELS {
        return Err(VisionError::failed("mask shape"));
    }
    let mut masks = Vec::new();
    for (query, &score) in scores.iter().enumerate() {
        if score < SCORE_THRESHOLD {
            continue;
        }
        let start = query * MASK_PIXELS;
        let query_logits = &logits[start..start + MASK_PIXELS];
        if query_logits.iter().any(|logit| !logit.is_finite()) {
            return Err(VisionError::failed("mask logits"));
        }
        let values = query_logits.iter().map(|&logit| 1.0 / (1.0 + (-logit).exp())).collect();
        masks.push(MaskScores(Grid { width: MASK_SIDE as u32, height: MASK_SIDE as u32, values }));
    }
    Ok(masks)
}

pub(super) struct Tokenizer {
    vocabulary: HashMap<String, u32>,
    merges: HashMap<(String, String), usize>,
    pretokenizer: Regex,
    added: HashMap<String, i64>,
    end_of_word_suffix: String,
    unk_id: u32,
    bos_id: i64,
    eos_id: i64,
}

impl Tokenizer {
    pub(super) fn parse(raw: &str) -> Result<Self, VisionError> {
        let root: serde_json::Value = serde_json::from_str(raw).map_err(|_| VisionError::failed("tokenizer JSON"))?;
        let model = root.get("model").ok_or_else(|| VisionError::failed("tokenizer model"))?;
        if model.get("type").and_then(serde_json::Value::as_str) != Some("BPE") {
            return Err(VisionError::failed("tokenizer model"));
        }
        let end_of_word_suffix = model
            .get("end_of_word_suffix")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| VisionError::failed("tokenizer model"))?
            .to_owned();
        let unk_token = model
            .get("unk_token")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| VisionError::failed("tokenizer model"))?;
        let entries = model
            .get("vocab")
            .and_then(serde_json::Value::as_object)
            .ok_or_else(|| VisionError::failed("tokenizer vocab"))?;
        let mut vocabulary = HashMap::with_capacity(entries.len());
        for (token, id) in entries {
            let id = id
                .as_u64()
                .and_then(|id| u32::try_from(id).ok())
                .ok_or_else(|| VisionError::failed("tokenizer vocab"))?;
            vocabulary.insert(token.clone(), id);
        }
        let unk_id = *vocabulary.get(unk_token).ok_or_else(|| VisionError::failed("tokenizer vocab"))?;
        let merge_entries = model
            .get("merges")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(|| VisionError::failed("tokenizer merges"))?;
        let mut merges = HashMap::with_capacity(merge_entries.len());
        for (rank, entry) in merge_entries.iter().enumerate() {
            let (first, second) = match entry {
                serde_json::Value::String(pair) => {
                    pair.split_once(' ').ok_or_else(|| VisionError::failed("tokenizer merges"))?
                }
                serde_json::Value::Array(pair) if pair.len() == 2 => (
                    pair.first().and_then(serde_json::Value::as_str).ok_or_else(|| VisionError::failed("tokenizer merges"))?,
                    pair.get(1).and_then(serde_json::Value::as_str).ok_or_else(|| VisionError::failed("tokenizer merges"))?,
                ),
                _ => return Err(VisionError::failed("tokenizer merges")),
            };
            merges.entry((first.to_owned(), second.to_owned())).or_insert(rank);
        }
        let mut added = HashMap::new();
        let added_entries = root
            .get("added_tokens")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(|| VisionError::failed("tokenizer added tokens"))?;
        for token in added_entries {
            let content = token
                .get("content")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| VisionError::failed("tokenizer added tokens"))?;
            let id = token
                .get("id")
                .and_then(serde_json::Value::as_i64)
                .ok_or_else(|| VisionError::failed("tokenizer added tokens"))?;
            added.insert(content.to_owned(), id);
        }
        let bos_id = *added.get("<|startoftext|>").ok_or_else(|| VisionError::failed("tokenizer added tokens"))?;
        let eos_id = *added.get("<|endoftext|>").ok_or_else(|| VisionError::failed("tokenizer added tokens"))?;
        let pretokenizer = Regex::new(PRETOKENIZER).map_err(|_| VisionError::failed("tokenizer regex"))?;
        Ok(Self {
            vocabulary,
            merges,
            pretokenizer,
            added,
            end_of_word_suffix,
            unk_id,
            bos_id,
            eos_id,
        })
    }

    pub(super) fn encode(&self, text: &str) -> (Vec<i64>, Vec<i64>) {
        // Tokenizer NFC is skipped: interface text arrives composed, and only decomposed
        // non-ASCII input can tokenize differently.
        let normalized = text.to_lowercase();
        let mut tokens = Vec::new();
        for piece in self.pretokenizer.find_iter(&normalized) {
            let piece = piece.as_str();
            if let Some(&id) = self.added.get(piece) {
                tokens.push(id);
                continue;
            }
            let mut symbols = piece
                .as_bytes()
                .iter()
                .map(|&byte| byte_to_unicode(byte).to_string())
                .collect::<Vec<_>>();
            if let Some(last) = symbols.last_mut() {
                last.push_str(&self.end_of_word_suffix);
            }
            while symbols.len() > 1 {
                let mut best: Option<(usize, usize)> = None;
                for index in 0..symbols.len() - 1 {
                    let pair = (symbols[index].clone(), symbols[index + 1].clone());
                    let Some(&rank) = self.merges.get(&pair) else { continue };
                    if best.is_none_or(|(best_rank, _)| rank < best_rank) {
                        best = Some((rank, index));
                    }
                }
                let Some((_, index)) = best else { break };
                let merged = format!("{}{}", symbols[index], symbols[index + 1]);
                symbols.splice(index..=index + 1, [merged]);
            }
            for symbol in symbols {
                tokens.push(i64::from(self.vocabulary.get(&symbol).copied().unwrap_or(self.unk_id)));
            }
        }
        let content = &tokens[..tokens.len().min(TEXT_LEN - 2)];
        let mut input_ids = Vec::with_capacity(TEXT_LEN);
        let mut attention_mask = Vec::with_capacity(TEXT_LEN);
        input_ids.push(self.bos_id);
        attention_mask.push(1);
        for &token in content {
            input_ids.push(token);
            attention_mask.push(1);
        }
        input_ids.push(self.eos_id);
        attention_mask.push(1);
        while input_ids.len() < TEXT_LEN {
            input_ids.push(self.eos_id);
            attention_mask.push(0);
        }
        (input_ids, attention_mask)
    }
}

pub(super) fn byte_to_unicode(byte: u8) -> char {
    if matches!(byte, 33..=126 | 161..=172 | 174..=255) {
        return char::from(byte);
    }
    let index = match byte {
        0..=32 => u32::from(byte),
        127..=160 => 33 + u32::from(byte - 127),
        173 => 67,
        _ => unreachable!("printable bytes were handled"),
    };
    char::from_u32(256 + index).expect("GPT-2 byte mapping")
}
