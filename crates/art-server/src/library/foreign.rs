use std::collections::HashMap;
use std::fmt;
use std::io::{Cursor, Read};
use std::sync::LazyLock;

use regex::Regex;
use serde::de::{self, MapAccess, SeqAccess, Visitor};
use serde::ser::{SerializeMap, Serializer};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

#[cfg(test)]
mod tests;

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const METADATA_LIMIT: usize = 16 << 20;
const PIXEL_LIMIT: usize = 512 << 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Program {
    A1111,
    ComfyUi,
    SwarmUi,
    InvokeAi,
    NovelAi,
    EasyDiffusion,
    Fooocus,
    DrawThings,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Foreign {
    pub(crate) program: Program,
    pub(crate) prompt: String,
    pub(crate) negative: String,
    pub(crate) settings: Vec<(String, String)>,
    pub(crate) model: Option<String>,
    pub(crate) loras: Vec<ForeignLora>,
    pub(crate) raw: String,
}

#[derive(Debug, PartialEq)]
pub(crate) struct ForeignLora {
    pub(crate) name: String,
    pub(crate) weight: Option<f32>,
    pub(crate) hash: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ForeignError {
    NotPicture(String),
    Broken { program: Program, detail: String },
}

impl ForeignError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotPicture(_) => "foreign_not_picture",
            Self::Broken { .. } => "foreign_broken",
        }
    }

    pub(crate) fn detail(&self) -> &str {
        match self {
            Self::NotPicture(detail) | Self::Broken { detail, .. } => detail,
        }
    }
}

impl fmt::Display for ForeignError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.detail())
    }
}

impl std::error::Error for ForeignError {}

type Parsed<T> = Result<T, String>;
type TextChunks = Vec<(String, Parsed<String>)>;
type Dimensions = Option<(u32, u32)>;

pub(crate) fn read(bytes: &[u8]) -> Result<Option<Foreign>, ForeignError> {
    if bytes.starts_with(PNG_SIGNATURE) {
        read_png(bytes)
    } else if bytes.starts_with(b"\xff\xd8") {
        let metadata = jpeg(bytes).map_err(ForeignError::NotPicture)?;
        read_comments(metadata)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        let metadata = webp(bytes).map_err(ForeignError::NotPicture)?;
        read_comments(metadata)
    } else {
        Err(ForeignError::NotPicture("expected PNG, JPEG or WebP".into()))
    }
}

fn recognised(program: Program, parsed: Parsed<Foreign>) -> Result<Option<Foreign>, ForeignError> {
    parsed.map(Some).map_err(|detail| ForeignError::Broken { program, detail })
}

fn read_png(bytes: &[u8]) -> Result<Option<Foreign>, ForeignError> {
    use png::chunk::{eXIf as EXIF, iTXt as INTERNATIONAL_TEXT, tEXt as TEXT, zTXt as COMPRESSED_TEXT, IDAT, IEND};
    use png::Decoded;

    let mut decoder = png::StreamingDecoder::new();
    decoder.set_ignore_iccp_chunk(true);
    let mut remaining = bytes;
    let mut chunks = Vec::new();
    let mut text_keyword = None;
    let mut exif_model = None;
    let mut has_image_data = false;
    loop {
        let (consumed, event) = decoder.update(remaining, None)
            .map_err(|error| ForeignError::NotPicture(error.to_string()))?;
        remaining = &remaining[consumed..];
        if let Decoded::ChunkBegin(length, TEXT | COMPRESSED_TEXT | INTERNATIONAL_TEXT) = event {
            let prefix = &remaining[..remaining.len().min(length as usize).min(80)];
            text_keyword = prefix.iter().position(|byte| *byte == 0).map(|end| &prefix[..end]);
        } else if let Decoded::BadAncillaryChunk(chunk @ (TEXT | COMPRESSED_TEXT | INTERNATIONAL_TEXT)) = event {
            if let Some(keyword) = text_keyword.take() {
                chunks.push((latin1(keyword), Err(format!("invalid PNG {chunk:?} text chunk"))));
            }
        } else if let Decoded::ChunkComplete(chunk) = event {
            let info = decoder.info().ok_or_else(|| ForeignError::NotPicture("missing PNG header".into()))?;
            match chunk {
                IEND => break,
                IDAT => has_image_data = true,
                TEXT => {
                    if let Some(text) = info.uncompressed_latin1_text.last() {
                        chunks.push((text.keyword.clone(), Ok(text.text.clone())));
                    }
                }
                COMPRESSED_TEXT => {
                    if let Some(text) = info.compressed_latin1_text.last() {
                        let mut text = text.clone();
                        let decoded = text.decompress_text_with_limit(METADATA_LIMIT)
                            .and_then(|()| text.get_text()).map_err(|error| error.to_string());
                        chunks.push((text.keyword, decoded));
                    }
                }
                INTERNATIONAL_TEXT => {
                    if let Some(text) = info.utf8_text.last() {
                        let mut text = text.clone();
                        let decoded = text.decompress_text_with_limit(METADATA_LIMIT)
                            .and_then(|()| text.get_text()).map_err(|error| error.to_string());
                        chunks.push((text.keyword, decoded));
                    }
                }
                EXIF => {
                    if let Some(exif) = info.exif_metadata.as_deref() {
                        exif_model = exif_fields(exif).map_err(ForeignError::NotPicture)?.model;
                    }
                }
                _ => {}
            }
        } else if remaining.is_empty() && consumed == 0 {
            return Err(ForeignError::NotPicture("PNG has no complete IEND chunk".into()));
        }
    }
    if !has_image_data {
        return Err(ForeignError::NotPicture("PNG has no image data".into()));
    }
    let info = decoder.info().ok_or_else(|| ForeignError::NotPicture("missing PNG header".into()))?;
    let dimensions = Some((info.width, info.height));
    if let Some(raw) = exif_model.as_deref().filter(|raw| swarm_marker(raw)) {
        return recognised(Program::SwarmUi, swarm(raw, true));
    }

    let get = |key: &str| chunks.iter().rfind(|(name, _)| name == key).map(|(_, value)| value);
    let text = |key: &str| get(key).map(|value| value.as_deref().map_err(String::clone)).transpose();
    let native_fooocus = matches!(text("fooocus_scheme"), Ok(Some("fooocus")));
    if let Some(parameters) = get("parameters") {
        let program = if native_fooocus { Program::Fooocus } else { Program::A1111 };
        let raw = match parameters {
            Ok(raw) => raw,
            Err(detail) => return recognised(program, Err(detail.clone())),
        };
        if swarm_marker(raw) {
            return recognised(Program::SwarmUi, swarm(raw, true));
        }
        if (native_fooocus && !infotext_marker(raw))
            || (get("fooocus_scheme").is_some() && raw.trim_start().starts_with('{'))
        {
            return recognised(Program::Fooocus, fooocus(raw));
        }
        if ruined_fooocus(raw) {
            return recognised(Program::Fooocus, fooocus(raw));
        }
        return recognised(Program::A1111, a1111(raw, text("postprocessing")));
    }
    if let Some(raw) = get("postprocessing") {
        return recognised(Program::A1111, raw.as_deref().map_err(String::clone).and_then(a1111_postprocessing));
    }
    if let Some(raw) = get("sui_image_params") {
        return recognised(Program::SwarmUi, raw.as_deref().map_err(String::clone).and_then(|raw| swarm(raw, false)));
    }
    if get("negative_prompt").is_some() || get("Negative Prompt").is_some()
        || (get("prompt").is_some() && get("num_inference_steps").is_some())
    {
        return recognised(Program::EasyDiffusion, easy_diffusion_chunks(&chunks));
    }
    for key in ["invokeai_metadata", "sd-metadata", "Dream"] {
        if let Some(raw) = get(key) {
            return recognised(Program::InvokeAi, raw.as_deref().map_err(String::clone).and_then(|raw| invoke(raw, key)));
        }
    }
    if matches!(text("Software"), Ok(Some("NovelAI"))) {
        let parsed = required(text("Comment"), "Comment").and_then(|raw| {
            novel_text(raw, required(text("Description"), "Description")?, text("Source")?)
        });
        return recognised(Program::NovelAi, parsed);
    }
    if get("prompt").is_some() || get("workflow").is_some() {
        let parsed = required(text("prompt"), "ComfyUI API prompt graph").and_then(|raw| comfy(raw, dimensions));
        return recognised(Program::ComfyUi, parsed);
    }
    if native_fooocus {
        return recognised(Program::Fooocus, Err("missing Fooocus parameters".into()));
    }
    if let Some(raw) = get("Comment") {
        let raw = raw.as_deref().map_err(|detail| ForeignError::Broken { program: Program::Fooocus, detail: detail.clone() })?;
        if fooocus_marker(raw) {
            return recognised(Program::Fooocus, fooocus(raw));
        }
    }
    if let Some(raw) = get("XML:com.adobe.xmp") {
        let raw = raw.as_deref().map_err(|detail| ForeignError::Broken { program: Program::DrawThings, detail: detail.clone() })?;
        if let Some(parsed) = draw_things(raw) {
            return recognised(Program::DrawThings, parsed);
        }
    }
    if matches!(info.color_type, png::ColorType::Rgba) && info.bit_depth == png::BitDepth::Eight {
        return stealth_png(bytes, info.width, info.height);
    }
    Ok(None)
}

#[derive(Default)]
struct ImageMetadata<'a> {
    exif: Option<Exif>,
    comment: Option<&'a [u8]>,
    dimensions: Dimensions,
}

fn jpeg(bytes: &[u8]) -> Parsed<ImageMetadata<'_>> {
    let mut rest = &bytes[2..];
    let mut metadata = ImageMetadata::default();
    let mut scan = false;
    loop {
        if scan {
            let marker = rest.iter().position(|byte| *byte == 0xff).ok_or("JPEG has no end marker")?;
            rest = &rest[marker..];
        }
        rest = rest.strip_prefix(b"\xff").ok_or("invalid JPEG marker")?;
        let marker = loop {
            let (&marker, tail) = rest.split_first().ok_or("truncated JPEG marker")?;
            rest = tail;
            if marker != 0xff {
                break marker;
            }
        };
        match marker {
            0xd9 => return Ok(metadata),
            0x00 | 0xd0..=0xd7 if scan => continue,
            0x01 => continue,
            0x00 | 0xd0..=0xd8 => return Err("unexpected JPEG marker".into()),
            _ => {}
        }
        let length = rest.first_chunk::<2>().map(|bytes| usize::from(u16::from_be_bytes(*bytes)))
            .filter(|length| *length >= 2).ok_or("invalid JPEG segment length")?;
        let (segment, tail) = rest.split_at_checked(length).ok_or("truncated JPEG segment")?;
        rest = tail;
        let data = &segment[2..];
        match marker {
            0xe1 if data.starts_with(b"Exif\0\0") => metadata.exif = Some(exif_fields(data)?),
            0xfe => metadata.comment = Some(data),
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                let size = data.get(1..5).ok_or("truncated JPEG frame header")?;
                metadata.dimensions = Some((u32::from(u16::from_be_bytes([size[2], size[3]])),
                                            u32::from(u16::from_be_bytes([size[0], size[1]]))));
            }
            _ => {}
        }
        scan = marker == 0xda;
    }
}

fn webp(bytes: &[u8]) -> Parsed<ImageMetadata<'_>> {
    let length = u32::from_le_bytes(bytes[4..8].try_into().expect("RIFF header")) as usize;
    let mut rest = bytes.get(8..).and_then(|bytes| bytes.get(4..length)).ok_or("invalid WebP RIFF length")?;
    let mut metadata = ImageMetadata::default();
    while !rest.is_empty() {
        let (header, tail) = rest.split_at_checked(8).ok_or("truncated WebP chunk header")?;
        let length = u32::from_le_bytes(header[4..8].try_into().expect("RIFF chunk header")) as usize;
        let (data, tail) = tail.split_at_checked(length).ok_or("truncated WebP chunk")?;
        rest = tail.get(length % 2..).ok_or("missing WebP chunk padding")?;
        match &header[..4] {
            b"EXIF" => metadata.exif = Some(exif_fields(data)?),
            b"VP8X" => {
                let size = data.get(4..10).ok_or("truncated WebP extended header")?;
                metadata.dimensions = Some((1 + u32::from_le_bytes([size[0], size[1], size[2], 0]),
                                            1 + u32::from_le_bytes([size[3], size[4], size[5], 0])));
            }
            _ => {}
        }
    }
    Ok(metadata)
}

#[derive(Default)]
struct Exif {
    model: Option<String>,
    user_comment: Option<Parsed<String>>,
}

#[derive(Clone, Copy)]
enum Endian {
    Big,
    Little,
}

impl Endian {
    fn u16(self, bytes: [u8; 2]) -> u16 {
        match self {
            Self::Big => u16::from_be_bytes(bytes),
            Self::Little => u16::from_le_bytes(bytes),
        }
    }

    fn u32(self, bytes: [u8; 4]) -> u32 {
        match self {
            Self::Big => u32::from_be_bytes(bytes),
            Self::Little => u32::from_le_bytes(bytes),
        }
    }
}

fn exif_fields(bytes: &[u8]) -> Parsed<Exif> {
    let tiff = bytes.strip_prefix(b"Exif\0\0").unwrap_or(bytes);
    let endian = match tiff.first_chunk::<4>() {
        Some(b"II\x2a\0") => Endian::Little,
        Some(b"MM\0\x2a") => Endian::Big,
        _ => return Err("invalid EXIF TIFF header".into()),
    };
    let offset = endian.u32(*tiff.get(4..).and_then(<[u8]>::first_chunk).ok_or("missing EXIF IFD offset")?);
    let mut exif = Exif::default();
    let mut next_ifd = Some(offset);
    for depth in 0..2 {
        let Some(offset) = next_ifd.take() else { break };
        if offset == 0 {
            break;
        }
        let directory = tiff.get(offset as usize..).ok_or("invalid EXIF IFD offset")?;
        let count = endian.u16(*directory.first_chunk().ok_or("truncated EXIF IFD count")?);
        let entries = directory.get(2..2 + usize::from(count) * 12).ok_or("truncated EXIF IFD")?;
        for entry in entries.as_chunks::<12>().0 {
            let tag = endian.u16([entry[0], entry[1]]);
            let kind = endian.u16([entry[2], entry[3]]);
            match (tag, kind) {
                (0x0110, 2) if depth == 0 => {
                    exif.model = Some(latin1(exif_value(tiff, entry, endian)?).trim_end_matches('\0').to_owned());
                }
                (0x8769, 4) if depth == 0 => {
                    let sub_ifd = endian.u32(entry[8..12].try_into().expect("EXIF subdirectory offset"));
                    if sub_ifd == offset {
                        return Err("cyclic EXIF subdirectory offset".into());
                    }
                    next_ifd = Some(sub_ifd);
                }
                (0x9286, 7 | 2) => {
                    exif.user_comment = Some(exif_value(tiff, entry, endian).and_then(|value| user_comment(value, endian)));
                }
                _ => {}
            }
        }
    }
    Ok(exif)
}

fn exif_value<'a>(tiff: &'a [u8], entry: &'a [u8; 12], endian: Endian) -> Parsed<&'a [u8]> {
    let count = endian.u32(entry[4..8].try_into().expect("IFD entry count")) as usize;
    if count <= 4 {
        return Ok(&entry[8..8 + count]);
    }
    let offset = endian.u32(entry[8..12].try_into().expect("IFD value offset")) as usize;
    tiff.get(offset..).and_then(|bytes| bytes.get(..count)).ok_or_else(|| "truncated EXIF value".into())
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

fn user_comment(bytes: &[u8], endian: Endian) -> Parsed<String> {
    match bytes.split_at_checked(8) {
        Some((b"ASCII\0\0\0" | b"\0\0\0\0\0\0\0\0", content)) => {
            Ok(latin1(content).trim_end_matches('\0').to_owned())
        }
        Some((b"UNICODE\0", content)) => {
            let (endian, content) = match content.first_chunk::<2>() {
                Some(b"\xfe\xff") => (Endian::Big, &content[2..]),
                Some(b"\xff\xfe") => (Endian::Little, &content[2..]),
                // A1111 writes big-endian even in little-endian TIFF. The ASCII settings supply the lane.
                _ if content.windows(12).step_by(2).any(|bytes| bytes == b"S\0t\0e\0p\0s\0:\0") => (Endian::Little, content),
                _ if content.windows(12).step_by(2).any(|bytes| bytes == b"\0S\0t\0e\0p\0s\0:") => (Endian::Big, content),
                _ if content.starts_with(b"{\0") => (Endian::Little, content),
                _ if content.starts_with(b"\0{") => (Endian::Big, content),
                _ => (endian, content),
            };
            let (units, tail) = content.as_chunks::<2>();
            if !tail.is_empty() {
                return Err("odd length in EXIF Unicode UserComment".into());
            }
            let decoded = String::from_utf16(&units.iter().map(|unit| endian.u16(*unit)).collect::<Vec<_>>())
                .map_err(|error| error.to_string())?;
            Ok(decoded.trim_end_matches('\0').to_owned())
        }
        Some(_) => Ok(String::new()),
        None => Err("truncated EXIF UserComment encoding".into()),
    }
}

fn read_comments(metadata: ImageMetadata<'_>) -> Result<Option<Foreign>, ForeignError> {
    if let Some(exif) = &metadata.exif {
        if let Some(raw) = exif.model.as_deref().filter(|raw| swarm_marker(raw)) {
            return recognised(Program::SwarmUi, swarm(raw, true));
        }
    }
    if let Some(comment) = metadata.comment {
        let raw = match std::str::from_utf8(comment) {
            Ok(raw) => std::borrow::Cow::Borrowed(raw),
            Err(_) => std::borrow::Cow::Owned(latin1(comment)),
        };
        if fooocus_marker(&raw) {
            return recognised(Program::Fooocus, fooocus(&raw));
        }
        if swarm_marker(&raw) {
            return recognised(Program::SwarmUi, swarm(&raw, true));
        }
        if infotext_marker(&raw) {
            return recognised(Program::A1111, a1111(&raw, Ok(None)));
        }
    }
    if let Some(comment) = metadata.exif.and_then(|exif| exif.user_comment) {
        let raw = comment.map_err(|detail| ForeignError::Broken { program: Program::A1111, detail })?;
        if swarm_marker(&raw) {
            return recognised(Program::SwarmUi, swarm(&raw, true));
        }
        if infotext_marker(&raw) {
            return recognised(Program::A1111, a1111(&raw, Ok(None)));
        }
        if let Ok(graph) = decode_json(&raw) {
            if graph_nodes(&graph) {
                return recognised(Program::ComfyUi, comfy(&raw, metadata.dimensions));
            }
            if graph.get("num_inference_steps").is_some() || graph.get("use_stable_diffusion_model").is_some()
                || graph.get("Stable Diffusion model").is_some()
            {
                return recognised(Program::EasyDiffusion, easy_diffusion(&raw, &graph));
            }
        }
        if fooocus_marker(&raw) {
            return recognised(Program::Fooocus, fooocus(&raw));
        }
    }
    Ok(None)
}

type Fields = Vec<(String, Json)>;

// serde_json's default object map sorts keys, but both settings and graph ties use source order.
enum Json {
    Object(Fields),
    Array(Vec<Self>),
    Scalar(Value),
}

impl Json {
    fn object(&self) -> Parsed<&Fields> {
        match self {
            Self::Object(fields) => Ok(fields),
            _ => Err("expected a JSON object".into()),
        }
    }

    fn get(&self, key: &str) -> Option<&Self> {
        match self {
            Self::Object(fields) => field(fields, key),
            _ => None,
        }
    }

    fn string(&self) -> Option<&str> {
        match self {
            Self::Scalar(value) => value.as_str(),
            _ => None,
        }
    }

    fn number(&self) -> Option<&serde_json::Number> {
        match self {
            Self::Scalar(Value::Number(value)) => Some(value),
            _ => None,
        }
    }

    fn setting(&self) -> String {
        match self {
            Self::Scalar(Value::String(value)) => value.clone(),
            _ => serde_json::to_string(self).expect("parsed JSON is serializable"),
        }
    }
}

impl Serialize for Json {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Scalar(value) => value.serialize(serializer),
            Self::Array(items) => items.serialize(serializer),
            Self::Object(fields) => {
                let mut object = serializer.serialize_map(Some(fields.len()))?;
                for (name, value) in fields {
                    object.serialize_entry(name, value)?;
                }
                object.end()
            }
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct OrderedJson;

        impl<'de> Visitor<'de> for OrderedJson {
            type Value = Json;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON value")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
                let mut fields = Vec::new();
                while let Some(field) = map.next_entry()? {
                    fields.push(field);
                }
                Ok(Json::Object(fields))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
                let mut items = Vec::new();
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Json::Array(items))
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<Json, E> {
                Ok(Json::Scalar(Value::from(value)))
            }

            fn visit_i64<E: de::Error>(self, value: i64) -> Result<Json, E> {
                Ok(Json::Scalar(Value::from(value)))
            }

            fn visit_u64<E: de::Error>(self, value: u64) -> Result<Json, E> {
                Ok(Json::Scalar(Value::from(value)))
            }

            fn visit_f64<E: de::Error>(self, value: f64) -> Result<Json, E> {
                Ok(Json::Scalar(Value::from(value)))
            }

            fn visit_bool<E: de::Error>(self, value: bool) -> Result<Json, E> {
                Ok(Json::Scalar(Value::from(value)))
            }

            fn visit_unit<E: de::Error>(self) -> Result<Json, E> {
                Ok(Json::Scalar(Value::Null))
            }
        }

        deserializer.deserialize_any(OrderedJson)
    }
}

fn field<'a>(fields: &'a Fields, key: &str) -> Option<&'a Json> {
    fields.iter().rfind(|(name, _)| name == key).map(|(_, value)| value)
}

fn decode_json(raw: &str) -> Parsed<Json> {
    serde_json::from_str(raw).map_err(|error| error.to_string())
}

fn required<T>(value: Parsed<Option<T>>, name: &str) -> Parsed<T> {
    value?.ok_or_else(|| format!("missing {name}"))
}

fn optional_text<'a>(value: Option<&'a Json>, key: &str) -> Parsed<Option<&'a str>> {
    match value {
        None | Some(Json::Scalar(Value::Null)) => Ok(None),
        Some(value) => value.string().map(Some).ok_or_else(|| format!("{key} is not text")),
    }
}

fn prompts<'a>(fields: &'a Fields, positive: &str, negative: &str) -> Parsed<(&'a str, &'a str)> {
    Ok((required(optional_text(field(fields, positive), positive), positive)?,
        optional_text(field(fields, negative), negative)?.unwrap_or_default()))
}

fn json_settings(fields: &Fields, excluded: &[&str]) -> Vec<(String, String)> {
    fields.iter().filter(|(name, _)| !excluded.contains(&name.as_str()))
        .map(|(name, value)| (name.clone(), value.setting())).collect()
}

fn model_name(value: Option<&Json>) -> Parsed<Option<String>> {
    let value = match value {
        Some(Json::Object(fields)) => ["model_name", "name", "key"].into_iter().find_map(|name| field(fields, name)),
        other => other,
    };
    Ok(optional_text(value, "model")?.filter(|name| !name.is_empty()).map(str::to_owned))
}

impl Foreign {
    fn new(program: Program, raw: &str, prompt: &str, negative: &str) -> Parsed<Self> {
        let mut result = Self {
            program,
            prompt: prompt.trim().to_owned(),
            negative: negative.trim().to_owned(),
            settings: Vec::new(),
            model: None,
            loras: Vec::new(),
            raw: raw.to_owned(),
        };
        static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<lora:([^:<>]+):([^:<>]+)(?::[^<>]+)?>").expect("LoRA tag pattern"));
        for text in [&result.prompt, &result.negative] {
            for tag in TAG.captures_iter(text) {
                let name = tag[1].trim();
                if name.is_empty() {
                    return Err("empty LoRA name".into());
                }
                let weight = lora_weight(&tag[2])?;
                result.loras.push(ForeignLora { name: name.into(), weight: Some(weight), hash: None });
            }
        }
        Ok(result)
    }

    fn lora(&mut self, name: &str, weight: Option<f32>, hash: Option<&str>) {
        if let Some(existing) = self.loras.iter_mut().find(|lora| lora.name == name) {
            if weight.is_some() {
                existing.weight = weight;
            }
            if let Some(hash) = hash {
                existing.hash = Some(hash.to_owned());
            }
        } else {
            self.loras.push(ForeignLora { name: name.into(), weight, hash: hash.map(str::to_owned) });
        }
    }
}

fn lora_weight(raw: &str) -> Parsed<f32> {
    raw.trim().parse::<f32>().ok().filter(|weight| weight.is_finite())
        .ok_or_else(|| format!("invalid LoRA weight {raw}"))
}

fn infotext_marker(raw: &str) -> bool {
    raw.lines().any(|line| line.starts_with("Steps:") || line.starts_with("Negative prompt:"))
}

fn infotext_settings(mut raw: &str) -> Parsed<Vec<(String, String)>> {
    let mut settings = Vec::new();
    while !raw.is_empty() {
        let (name, rest) = raw.split_once(':').ok_or("expected name: value in settings")?;
        let name = name.trim();
        if name.is_empty() || name.contains([',', '\n', '"']) {
            return Err("invalid infotext setting name".into());
        }
        let rest = rest.trim_start();
        let (value, tail) = if let Some(quoted) = rest.strip_prefix('"') {
            let mut escaped = false;
            let end = quoted.char_indices().find_map(|(index, ch)| {
                let closes = ch == '"' && !escaped;
                escaped = ch == '\\' && !escaped;
                closes.then_some(index + 1)
            }).ok_or("unterminated quoted infotext value")?;
            let (quoted, tail) = rest.split_at(end + 1);
            let value = serde_json::from_str::<String>(quoted).map_err(|error| error.to_string())?;
            let tail = if tail.is_empty() { "" } else { tail.strip_prefix(", ").ok_or("expected separator after quoted value")? };
            (value, tail)
        } else {
            let (value, tail) = rest.split_once(", ").unwrap_or((rest, ""));
            (value.trim().to_owned(), tail)
        };
        settings.push((name.to_owned(), value));
        raw = tail.trim_start();
    }
    Ok(settings)
}

fn a1111(raw: &str, postprocessing: Parsed<Option<&str>>) -> Parsed<Foreign> {
    let mut offset = 0;
    let mut negative = None;
    let mut settings = None;
    for line in raw.split_inclusive('\n') {
        if line.starts_with("Steps:") {
            settings = Some(offset);
            break;
        }
        if negative.is_none() && line.starts_with("Negative prompt:") {
            negative = Some(offset);
        }
        offset += line.len();
    }
    let start = settings.ok_or("missing Steps settings line")?;
    let prompt = &raw[..negative.unwrap_or(start)];
    let negative = negative.map_or("", |offset| &raw[offset + "Negative prompt:".len()..start]);
    let mut result = Foreign::new(Program::A1111, raw, prompt, negative)?;
    result.settings = infotext_settings(raw[start..].trim())?;
    if result.settings[0].1.parse::<u32>().is_err() {
        return Err("invalid Steps setting".into());
    }
    if let Some(postprocessing) = postprocessing? {
        result.settings.extend(infotext_settings(postprocessing.trim())?);
    }
    result.model = result.settings.iter().find(|(name, _)| name == "Model")
        .map(|(_, value)| value.clone());
    let hashes: Vec<_> = result.settings.iter().filter(|(name, _)| name.eq_ignore_ascii_case("Lora hashes"))
        .map(|(_, hashes)| hashes.clone()).collect();
    for hashes in hashes {
        for pair in hashes.split(',').filter(|pair| !pair.trim().is_empty()) {
            let (name, hash) = pair.split_once(':').ok_or("invalid Lora hashes entry")?;
            if name.trim().is_empty() || hash.trim().is_empty() {
                return Err("invalid Lora hashes entry".into());
            }
            result.lora(name.trim(), None, Some(hash.trim()));
        }
    }
    Ok(result)
}

fn a1111_postprocessing(raw: &str) -> Parsed<Foreign> {
    let mut result = Foreign::new(Program::A1111, raw, "", "")?;
    result.settings = infotext_settings(raw.trim())?;
    if result.settings.is_empty() {
        return Err("missing postprocessing settings".into());
    }
    Ok(result)
}

fn swarm_marker(raw: &str) -> bool {
    raw.trim_start().starts_with('{') && raw.contains("\"sui_image_params\"")
}

fn swarm(raw: &str, wrapped: bool) -> Parsed<Foreign> {
    let data = decode_json(raw)?;
    let fields = if wrapped || data.get("sui_image_params").is_some() {
        data.get("sui_image_params").ok_or("missing sui_image_params")?.object()?
    } else {
        data.object()?
    };
    let (prompt, negative) = prompts(fields, "prompt", "negativeprompt")?;
    let mut result = Foreign::new(Program::SwarmUi, raw, prompt, negative)?;
    result.settings = json_settings(fields, &["prompt", "negativeprompt"]);
    result.model = model_name(field(fields, "model"))?;
    if let Some(loras) = field(fields, "loras") {
        let loras = string_list(loras)?;
        let weights = field(fields, "loraweights").map(string_list).transpose()?;
        if weights.as_ref().is_some_and(|weights| weights.len() != loras.len()) {
            return Err("SwarmUI LoRA counts and weights differ".into());
        }
        for (index, name) in loras.iter().enumerate() {
            let weight = weights.as_ref().map(|weights| lora_weight(&weights[index])).transpose()?;
            result.lora(name, weight, None);
        }
    }
    Ok(result)
}

fn string_list(value: &Json) -> Parsed<Vec<String>> {
    match value {
        Json::Scalar(Value::String(value)) => Ok(value.split(',').map(str::trim).filter(|name| !name.is_empty()).map(str::to_owned).collect()),
        Json::Array(values) => Ok(values.iter().map(Json::setting).collect()),
        _ => Err("expected a list or comma-separated text".into()),
    }
}

fn easy_diffusion_chunks(chunks: &TextChunks) -> Parsed<Foreign> {
    let fields = chunks.iter().map(|(name, text)| {
        let text = text.clone()?;
        Ok((name.clone(), Json::Scalar(Value::String(text))))
    }).collect::<Parsed<Fields>>()?;
    let data = Json::Object(fields);
    let raw = serde_json::to_string(&data).expect("PNG text fields are serializable");
    easy_diffusion(&raw, &data)
}

fn easy_diffusion(raw: &str, data: &Json) -> Parsed<Foreign> {
    let fields = data.object()?;
    let (positive_key, negative_key, model_key) = if data.get("prompt").is_some() {
        ("prompt", "negative_prompt", "use_stable_diffusion_model")
    } else {
        ("Prompt", "Negative Prompt", "Stable Diffusion model")
    };
    let (prompt, negative) = prompts(fields, positive_key, negative_key)?;
    let mut result = Foreign::new(Program::EasyDiffusion, raw, prompt, negative)?;
    result.settings = json_settings(fields, &[positive_key, negative_key]);
    result.model = model_name(data.get(model_key))?.map(|path| {
        path.rsplit(['/', '\\']).next().expect("a path has a final component").to_owned()
    });
    Ok(result)
}

fn fooocus_marker(raw: &str) -> bool {
    raw.trim_start().starts_with('{') && (raw.contains("\"base_model\"") || raw.contains("\"Base Model\"")
        || raw.contains("Fooocus") || (raw.contains("\"prompt\"") && raw.contains("\"negative_prompt\"")))
}

fn ruined_fooocus(raw: &str) -> bool {
    raw.trim_start().starts_with('{') && raw.contains("\"RuinedFooocus\"")
}

fn fooocus(raw: &str) -> Parsed<Foreign> {
    let data = decode_json(raw)?;
    let fields = data.object()?;
    let (positive, negative, model_key) = if data.get("software").and_then(Json::string) == Some("RuinedFooocus") {
        ("Prompt", "Negative", "base_model_name")
    } else if data.get("Prompt").is_some() {
        ("Prompt", "Negative Prompt", "Base Model")
    } else {
        ("prompt", "negative_prompt", "base_model")
    };
    let (prompt, negative_prompt) = prompts(fields, positive, negative)?;
    let mut result = Foreign::new(Program::Fooocus, raw, prompt, negative_prompt)?;
    result.settings = json_settings(fields, &[positive, negative]);
    result.model = model_name(data.get(model_key))?;
    for (key, value) in fields {
        if key.strip_prefix("LoRA ").or_else(|| key.strip_prefix("lora_combined_"))
            .is_some_and(|index| index.parse::<u16>().is_ok())
        {
            let value = value.string().ok_or("Fooocus LoRA is not text")?;
            if value.trim().is_empty() || value.trim() == "None" {
                continue;
            }
            let (name, weight) = value.rsplit_once(':').ok_or("Fooocus LoRA has no weight")?;
            let name = name.trim();
            if !name.is_empty() && name != "None" {
                result.lora(name, Some(lora_weight(weight)?), None);
            }
        }
    }
    json_loras(&mut result, data.get("loras"))?;
    Ok(result)
}

fn json_loras(result: &mut Foreign, loras: Option<&Json>) -> Parsed<()> {
    let Some(loras) = loras.filter(|value| !matches!(value, Json::Scalar(Value::Null))) else { return Ok(()) };
    let Json::Array(loras) = loras else { return Err("expected a LoRA array".into()) };
    for lora in loras {
        let name = match lora {
            Json::Scalar(Value::String(name)) => Some(name.clone()),
            _ => model_name(lora.get("lora").or_else(|| lora.get("model")).or_else(|| lora.get("file")).or_else(|| lora.get("name")))?,
        }.ok_or("missing LoRA name")?;
        let weight = lora.get("weight").map(|weight| lora_weight(&weight.setting())).transpose()?;
        let hash = optional_text(lora.get("hash"), "LoRA hash")?;
        result.lora(&name, weight, hash);
    }
    Ok(())
}

fn invoke(raw: &str, key: &str) -> Parsed<Foreign> {
    if key == "Dream" {
        return invoke_dream(raw);
    }
    let data = decode_json(raw)?;
    let fields = data.object()?;
    if key == "sd-metadata" {
        let image = data.get("image").ok_or("missing InvokeAI image settings")?;
        let image_fields = image.object()?;
        let prompt = image.get("prompt").ok_or("missing InvokeAI image prompt")?;
        let prompt = match prompt {
            Json::Array(items) => items.first().and_then(|item| item.get("prompt")).and_then(Json::string),
            other => other.string(),
        }.ok_or("invalid InvokeAI image prompt")?;
        let (positive, negative) = invoke_prompts(prompt);
        let mut result = Foreign::new(Program::InvokeAi, raw, positive, negative)?;
        for (name, value) in fields {
            if name == "image" {
                result.settings.extend(json_settings(image_fields, &["prompt"]));
            } else {
                result.settings.push((name.clone(), value.setting()));
            }
        }
        result.model = model_name(data.get("model_weights"))?;
        json_loras(&mut result, image.get("loras"))?;
        Ok(result)
    } else {
        let (prompt, negative) = prompts(fields, "positive_prompt", "negative_prompt")?;
        let mut result = Foreign::new(Program::InvokeAi, raw, prompt, negative)?;
        result.settings = json_settings(fields, &["positive_prompt", "negative_prompt"]);
        result.model = model_name(data.get("model"))?;
        json_loras(&mut result, data.get("loras"))?;
        Ok(result)
    }
}

fn invoke_prompts(prompt: &str) -> (&str, &str) {
    if let Some((positive, negative)) = prompt.trim_end().strip_suffix(']').and_then(|prompt| prompt.split_once('[')) {
        (positive, negative)
    } else {
        (prompt, "")
    }
}

fn invoke_dream(raw: &str) -> Parsed<Foreign> {
    static DREAM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?s)"((?:\\.|[^"\\])*)"\s*(.*)$"#).expect("Dream prompt pattern"));
    static FLAGS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?:^|\s)-([\w-]+)(?:\s+("(?:\\.|[^"\\])*"|[^\s]+))?"#).expect("Dream flags pattern"));
    let record = DREAM.captures(raw).ok_or("missing quoted Dream prompt")?;
    let (positive, negative) = invoke_prompts(&record[1]);
    let mut result = Foreign::new(Program::InvokeAi, raw, positive, negative)?;
    for flag in FLAGS.captures_iter(&record[2]) {
        let value = flag.get(2).map_or("", |value| value.as_str().trim_matches('"'));
        result.settings.push((flag[1].to_owned(), value.to_owned()));
    }
    if !result.settings.iter().any(|(name, value)| name == "s" && value.parse::<u32>().is_ok()) {
        return Err("missing or invalid Dream steps (-s)".into());
    }
    Ok(result)
}

fn novel_text(raw: &str, description: &str, source: Option<&str>) -> Parsed<Foreign> {
    let data = decode_json(raw)?;
    let fields = data.object()?;
    let negative = optional_text(data.get("uc"), "uc")?.unwrap_or_default();
    let mut result = Foreign::new(Program::NovelAi, raw, description, negative)?;
    result.settings = json_settings(fields, &["prompt", "uc"]);
    result.model = model_name(data.get("model"))?.or_else(|| source.map(str::to_owned));
    Ok(result)
}

fn stealth_png(bytes: &[u8], width: u32, height: u32) -> Result<Option<Foreign>, ForeignError> {
    const COMPRESSED: &[u8] = b"stealth_pngcomp";
    const PLAIN: &[u8] = b"stealth_pnginfo";
    if u64::from(width) * u64::from(height) < (COMPRESSED.len() * 8) as u64 {
        return Ok(None);
    }
    let not_picture = |error: png::DecodingError| ForeignError::NotPicture(error.to_string());
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let mut reader = decoder.read_info().map_err(not_picture)?;
    let size = reader.output_buffer_size().filter(|size| *size <= PIXEL_LIMIT)
        .ok_or_else(|| ForeignError::NotPicture("PNG is too large to inspect its alpha channel".into()))?;
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).map_err(not_picture)?;
    let (width, height) = (frame.width as usize, frame.height as usize);
    // Stealth bits run down each column before moving to the next column.
    let mut hidden = (0..width * height / 8).map(|index| {
        (0..8).fold(0u8, |byte, bit| {
            let position = index * 8 + bit;
            let (x, y) = (position / height, position % height);
            (byte << 1) | (pixels[(y * width + x) * 4 + 3] & 1)
        })
    });
    let magic: Vec<_> = hidden.by_ref().take(COMPRESSED.len()).collect();
    if magic != COMPRESSED && magic != PLAIN {
        return Ok(None);
    }
    let parse = || {
        let length: [u8; 4] = hidden.by_ref().take(4).collect::<Vec<_>>().try_into()
            .map_err(|_| "truncated NovelAI stealth length")?;
        let bits = u32::from_be_bytes(length) as usize;
        let length = bits / 8;
        if !bits.is_multiple_of(8) || length > METADATA_LIMIT || length > hidden.len() {
            return Err("invalid NovelAI stealth payload length".into());
        }
        let payload: Vec<_> = hidden.take(length).collect();
        let raw = if magic == COMPRESSED {
            let mut decoded = Vec::new();
            flate2::read::GzDecoder::new(payload.as_slice()).take((METADATA_LIMIT + 1) as u64)
                .read_to_end(&mut decoded).map_err(|error| error.to_string())?;
            if decoded.len() > METADATA_LIMIT {
                return Err("NovelAI stealth metadata exceeds the decompression limit".into());
            }
            decoded
        } else {
            payload
        };
        let raw = String::from_utf8(raw).map_err(|error| error.to_string())?;
        novel_stealth(&raw)
    };
    recognised(Program::NovelAi, parse())
}

fn novel_stealth(raw: &str) -> Parsed<Foreign> {
    let data = decode_json(raw)?;
    let fields = data.object()?;
    let comment = optional_text(data.get("Comment"), "Comment")?.map(decode_json).transpose()?;
    let detail = comment.as_ref().map(Json::object).transpose()?;
    let get = |key| detail.and_then(|fields| field(fields, key)).or_else(|| data.get(key));
    let prompt = optional_text(get("prompt"), "prompt")?
        .or(optional_text(data.get("Description"), "Description")?).ok_or("missing NovelAI prompt")?;
    let negative = optional_text(get("uc"), "uc")?.unwrap_or_default();
    let mut result = Foreign::new(Program::NovelAi, raw, prompt, negative)?;
    for (name, value) in fields {
        if name == "Comment" {
            if let Some(detail) = detail {
                result.settings.extend(json_settings(detail, &["prompt", "uc"]));
            }
        } else if !["Description", "prompt", "uc"].contains(&name.as_str()) {
            result.settings.push((name.clone(), value.setting()));
        }
    }
    result.model = model_name(get("model").or_else(|| data.get("Source")))?;
    Ok(result)
}

fn draw_things(xmp: &str) -> Option<Parsed<Foreign>> {
    static COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<exif:UserComment(?:\s[^>]*)?>(.*?)</exif:UserComment\s*>").expect("XMP comment pattern"));
    static DESCRIPTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<dc:description(?:\s[^>]*)?>(.*?)</dc:description\s*>").expect("XMP description pattern"));
    static ITEM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<rdf:li(?:\s[^>]*)?>(.*?)</rdf:li\s*>").expect("XMP list item pattern"));
    let declared = xmp.contains("Draw Things") || xmp.contains("DrawThings");
    for pattern in [&*COMMENT, &*DESCRIPTION] {
        let Some(container) = pattern.captures(xmp).and_then(|capture| capture.get(1)) else { continue };
        let container = container.as_str();
        let text = ITEM.captures(container).and_then(|capture| capture.get(1)).map_or(container, |text| text.as_str());
        let raw = match xml_text(text) {
            Ok(raw) => raw,
            Err(error) if declared || (text.contains("&quot;c&quot;") && text.contains("&quot;uc&quot;")) => return Some(Err(error)),
            Err(_) => continue,
        };
        if !(declared || (raw.trim_start().starts_with('{') && raw.contains("\"c\"") && raw.contains("\"uc\""))) {
            continue;
        }
        return Some((|| {
            let data = decode_json(&raw)?;
            let fields = data.object()?;
            let (prompt, negative) = prompts(fields, "c", "uc")?;
            let mut result = Foreign::new(Program::DrawThings, &raw, prompt, negative)?;
            result.settings = json_settings(fields, &["c", "uc"]);
            result.model = model_name(data.get("model"))?;
            json_loras(&mut result, data.get("loras"))?;
            Ok(result)
        })());
    }
    declared.then(|| Err("missing Draw Things XMP description".into()))
}

fn xml_text(mut text: &str) -> Parsed<String> {
    if let Some(cdata) = text.trim().strip_prefix("<![CDATA[").and_then(|text| text.strip_suffix("]]>")) {
        return Ok(cdata.to_owned());
    }
    let mut decoded = String::new();
    while let Some((prefix, reference)) = text.split_once('&') {
        decoded.push_str(prefix);
        let (entity, rest) = reference.split_once(';').ok_or("unterminated XML entity")?;
        let character = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => {
                let (number, radix) = if let Some(number) = entity.strip_prefix("#x") {
                    (number, 16)
                } else if let Some(number) = entity.strip_prefix('#') {
                    (number, 10)
                } else {
                    return Err(format!("unsupported XML entity &{entity};"));
                };
                u32::from_str_radix(number, radix).ok().and_then(char::from_u32)
            }
        }.ok_or("invalid XML character reference")?;
        decoded.push(character);
        text = rest;
    }
    decoded.push_str(text);
    Ok(decoded)
}

#[derive(Clone, Copy)]
struct ComfyNode<'a> {
    id: &'a str,
    kind: &'a str,
    inputs: &'a Fields,
    data: &'a Json,
}

impl<'a> ComfyNode<'a> {
    fn new(id: &'a str, data: &'a Json) -> Parsed<Self> {
        let kind = data.get("class_type").and_then(Json::string).ok_or_else(|| format!("missing class_type for node {id}"))?;
        let inputs = data.get("inputs").and_then(|inputs| inputs.object().ok()).ok_or_else(|| format!("missing inputs for node {id}"))?;
        Ok(Self { id, kind, inputs, data })
    }

    fn input(self, key: &str) -> Parsed<&'a Json> {
        field(self.inputs, key).ok_or_else(|| format!("missing {key} on node {}", self.id))
    }

    fn is_sampler(self) -> bool {
        matches!(self.kind, "KSampler" | "KSamplerAdvanced" | "KSampler (Efficient)")
            || (["steps", "cfg", "sampler_name", "scheduler", "positive", "negative"]
                .into_iter().all(|key| field(self.inputs, key).is_some())
                && (field(self.inputs, "seed").is_some() || field(self.inputs, "noise_seed").is_some()))
    }

    fn checkpoint(self) -> bool {
        matches!(self.kind, "CheckpointLoader" | "CheckpointLoaderSimple" | "unCLIPCheckpointLoader"
            | "Checkpoint Loader (Simple)" | "UNETLoader" | "DiffusionModelLoader")
    }

    fn lora_loader(self) -> bool {
        matches!(self.kind, "LoraLoader" | "LoraLoaderModelOnly" | "LoRALoader")
    }
}

struct ComfyGraph<'a>(HashMap<&'a str, &'a Json>);

impl<'a> ComfyGraph<'a> {
    fn link(&self, value: &Json) -> Parsed<(ComfyNode<'a>, u64)> {
        let Json::Array(link) = value else { return Err("expected a ComfyUI node reference".into()) };
        let [id, slot] = link.as_slice() else { return Err("invalid ComfyUI node reference".into()) };
        let number;
        let id = if let Some(id) = id.string() {
            id
        } else {
            number = id.number().and_then(serde_json::Number::as_u64).ok_or("invalid ComfyUI node id")?.to_string();
            &number
        };
        let slot = slot.number().and_then(serde_json::Number::as_u64).ok_or("invalid ComfyUI output slot")?;
        let (&id, &node) = self.0.get_key_value(id).ok_or_else(|| format!("missing ComfyUI node {id}"))?;
        let node = ComfyNode::new(id, node)?;
        let outputs = match node.kind {
            "CheckpointLoader" | "CheckpointLoaderSimple" => 3,
            "LoraLoader" | "ControlNetApplyAdvanced" | "SDXLPromptStyler" => 2,
            "SDPromptReader" => 12,
            "SDParameterGenerator" => 17,
            "KSampler" | "KSamplerAdvanced" | "VAEDecode" | "EmptyLatentImage" | "LoraLoaderModelOnly"
            | "CLIPTextEncode" | "CLIPTextEncodeSDXL" | "CLIPTextEncodeSDXLRefiner" | "ConditioningCombine"
            | "ConditioningConcat" | "CR Seed" => 1,
            _ => u64::MAX,
        };
        if slot >= outputs {
            return Err(format!("invalid output slot {slot} on ComfyUI node {id}"));
        }
        Ok((node, slot))
    }

    fn walk(&self, node: ComfyNode<'a>, flow: &mut Vec<ComfyNode<'a>>, active: &mut Vec<&'a str>) -> Parsed<()> {
        if active.len() >= 64 || flow.len() >= 2048 || active.contains(&node.id) {
            return Err(format!("cycle or traversal limit at ComfyUI node {}", node.id));
        }
        active.push(node.id);
        flow.push(node);
        if node.is_sampler() {
            if let Some(model) = field(node.inputs, "model") {
                let (loader, slot) = self.link(model)?;
                self.walk_model(loader, slot, flow, active)?;
            }
            if let Some(latent) = field(node.inputs, "latent_image") {
                let (latent, _) = self.link(latent)?;
                self.walk(latent, flow, active)?;
            }
        } else if !node.checkpoint() && !node.lora_loader() {
            let key = match node.kind {
                "SaveImage" | "Image Save" | "SDPromptSaver" => Some("images"),
                "VAEEncode" | "VAEEncodeForInpaint" => Some("pixels"),
                "VAEDecode" | "LatentUpscale" | "LatentUpscaleBy" => Some("samples"),
                "ImageScale" | "ImageUpscaleWithModel" | "FaceDetailer" | "UltimateSDUpscale" => Some("image"),
                "EmptyLatentImage" | "EmptySD3LatentImage" | "EmptyFlux2LatentImage" | "LoadImage" => None,
                _ => return Err(format!("unsupported ComfyUI flow node {}", node.kind)),
            };
            if let Some(key) = key {
                let (source, _) = self.link(node.input(key)?)?;
                self.walk(source, flow, active)?;
            }
        }
        active.pop();
        Ok(())
    }

    fn walk_model(&self, mut node: ComfyNode<'a>, mut slot: u64, flow: &mut Vec<ComfyNode<'a>>, active: &[&'a str]) -> Parsed<()> {
        let start = flow.len();
        loop {
            if active.len() + flow.len() - start >= 64 || active.contains(&node.id)
                || flow[start..].iter().any(|previous| previous.id == node.id)
            {
                return Err(format!("cycle or traversal limit at ComfyUI model node {}", node.id));
            }
            flow.push(node);
            if slot != 0 {
                return Err(format!("invalid model output slot on ComfyUI node {}", node.id));
            }
            if node.checkpoint() {
                return Ok(());
            }
            if !node.lora_loader() && !matches!(node.kind, "CR Apply LoRA Stack" | "ModelSamplingDiscrete" | "ModelSamplingSD3" | "ModelSamplingFlux" | "DifferentialDiffusion") {
                return Err(format!("unsupported ComfyUI model node {}", node.kind));
            }
            (node, slot) = self.link(node.input("model")?)?;
        }
    }

    fn text(&self, value: &Json) -> Parsed<String> {
        if let Some(text) = value.string() {
            return Ok(text.to_owned());
        }
        let (node, slot) = self.link(value)?;
        match node.kind {
            "SDXLPromptStyler" => {
                let key = if slot == 0 { "text_positive" } else { "text_negative" };
                Ok(required(optional_text(Some(node.input(key)?), key), key)?.to_owned())
            }
            "SDPromptReader" if matches!(slot, 2 | 3) => {
                let Some(Json::Array(values)) = node.data.get("is_changed") else { return Err("missing SDPromptReader properties".into()) };
                let json = decode_json(values.first().and_then(Json::string).ok_or("invalid SDPromptReader properties")?)?;
                let key = if slot == 2 { "positive" } else { "negative" };
                Ok(required(optional_text(json.get(key), key), key)?.to_owned())
            }
            _ => Err(format!("unsupported ComfyUI text node {}", node.kind)),
        }
    }

    fn conditioning(&self, value: &Json, depth: usize, budget: &mut usize) -> Parsed<String> {
        if depth >= 64 || *budget == 0 {
            return Err("cycle or traversal limit in ComfyUI conditioning".into());
        }
        *budget -= 1;
        let (node, slot) = self.link(value)?;
        match node.kind {
            "CLIPTextEncode" | "CLIPTextEncodeSDXLRefiner" => self.text(node.input("text")?),
            "CLIPTextEncodeSDXL" => {
                let global = self.text(node.input("text_g")?)?;
                let local = self.text(node.input("text_l")?)?;
                let channels = [global.trim_matches([' ', ',']), local.trim_matches([' ', ','])];
                if channels[0] == channels[1] {
                    Ok(channels[0].to_owned())
                } else {
                    Ok(channels.into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join(",\n"))
                }
            }
            "ConditioningCombine" | "ConditioningConcat" => {
                let (first, second) = if node.kind == "ConditioningCombine" {
                    ("conditioning_1", "conditioning_2")
                } else {
                    ("conditioning_to", "conditioning_from")
                };
                Ok(format!("{}\n{}", self.conditioning(node.input(first)?, depth + 1, budget)?,
                    self.conditioning(node.input(second)?, depth + 1, budget)?))
            }
            "ControlNetApplyAdvanced" => {
                let key = if slot == 0 { "positive" } else { "negative" };
                self.conditioning(node.input(key)?, depth + 1, budget)
            }
            _ if field(node.inputs, "conditioning").is_some() => {
                self.conditioning(node.input("conditioning")?, depth + 1, budget)
            }
            _ => Err(format!("unsupported ComfyUI conditioning node {}", node.kind)),
        }
    }

    fn parameter(&self, name: &str, value: &Json) -> Parsed<String> {
        let value = if matches!(value, Json::Array(_)) {
            let (node, _) = self.link(value)?;
            let key = if node.kind == "CR Seed" && name == "noise_seed" { "seed" } else { name };
            node.input(key)?
        } else {
            value
        };
        let valid = match name {
            "steps" | "seed" | "noise_seed" | "cfg" => value.number().is_some(),
            "sampler_name" | "scheduler" => value.string().is_some(),
            _ => matches!(value, Json::Scalar(_)),
        };
        if !valid {
            return Err(format!("invalid ComfyUI sampler parameter {name}"));
        }
        Ok(value.setting())
    }
}

fn graph_nodes(data: &Json) -> bool {
    if let Ok(fields) = data.object() {
        let mut nodes = fields.iter().filter(|(id, _)| !matches!(id.as_str(), "extra" | "extraMetadata")).peekable();
        nodes.peek().is_some() && nodes.all(|(id, node)| ComfyNode::new(id, node).is_ok())
    } else {
        false
    }
}

fn comfy(raw: &str, dimensions: Dimensions) -> Parsed<Foreign> {
    let data = decode_json(raw)?;
    let fields = data.object()?;
    let graph = ComfyGraph(fields.iter().map(|(id, data)| (id.as_str(), data)).collect());
    let mut longest = Vec::new();
    let mut selected = Ok(());
    for (id, data) in fields {
        let kind = data.get("class_type").and_then(Json::string);
        let node = match ComfyNode::new(id, data) {
            Ok(node) => node,
            Err(error) if matches!(kind, Some("KSampler" | "KSamplerAdvanced" | "KSampler (Efficient)" | "SaveImage")) => return Err(error),
            Err(_) => continue,
        };
        if node.is_sampler() || node.kind == "SaveImage" {
            let mut flow = Vec::new();
            let walk = graph.walk(node, &mut flow, &mut Vec::new());
            if flow.len() > longest.len() {
                longest = flow;
                selected = walk;
            }
        }
    }
    selected?;
    let mut conditioning = None;
    let mut settings = Vec::new();
    let mut model = None;
    let mut loras = Vec::new();
    for node in longest {
        if node.is_sampler() {
            let mut budget = 2048;
            let positive = graph.conditioning(node.input("positive")?, 0, &mut budget)?;
            let negative = graph.conditioning(node.input("negative")?, 0, &mut budget)?;
            conditioning = Some((positive, negative));
            for key in ["steps", "cfg", "sampler_name", "scheduler"] {
                node.input(key)?;
            }
            if field(node.inputs, "seed").is_none() && field(node.inputs, "noise_seed").is_none() {
                return Err(format!("missing seed on ComfyUI node {}", node.id));
            }
            for (name, value) in node.inputs {
                if !["positive", "negative", "model", "latent_image", "vae", "script"].contains(&name.as_str()) {
                    settings.push((name.clone(), graph.parameter(name, value)?));
                }
            }
        } else if node.checkpoint() {
            let name = field(node.inputs, "ckpt_name").or_else(|| field(node.inputs, "unet_name"));
            let name = required(optional_text(name, "ckpt_name"), "checkpoint name")?;
            model.get_or_insert_with(|| name.to_owned());
            settings.extend(json_settings(node.inputs, &[]));
        } else if node.lora_loader() {
            let name = required(optional_text(Some(node.input("lora_name")?), "lora_name"), "LoRA name")?;
            let weight = field(node.inputs, "strength_model").map(|value| lora_weight(&value.setting())).transpose()?;
            loras.push((name, weight));
            settings.extend(json_settings(node.inputs, &["model", "clip"]));
        } else if matches!(node.kind, "EmptyLatentImage" | "EmptySD3LatentImage" | "EmptyFlux2LatentImage" | "LatentUpscale" | "LatentUpscaleBy" | "ImageScale") {
            settings.extend(json_settings(node.inputs, &["samples", "image"]));
        }
    }
    let (prompt, negative) = conditioning.ok_or("no supported sampler in the selected ComfyUI flow")?;
    let mut result = Foreign::new(Program::ComfyUi, raw, &prompt, &negative)?;
    if let Some((width, height)) = dimensions.filter(|_| !settings.iter().any(|(name, _)| name == "width")) {
        settings.push(("width".into(), width.to_string()));
        settings.push(("height".into(), height.to_string()));
    }
    result.settings = settings;
    result.model = model;
    for (name, weight) in loras {
        result.lora(name, weight, None);
    }
    Ok(result)
}
