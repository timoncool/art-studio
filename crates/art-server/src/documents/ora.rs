use std::collections::HashMap;
use std::fmt;
use std::io::{Cursor, Read, Write};
use std::str::{self, FromStr};

use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, Event};
use quick_xml::{Reader, Writer, XmlVersion};
use zip::read::ZipReadOptions;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MIMETYPE: &[u8] = b"image/openraster";
const STACK_XML: &str = "stack.xml";
const MERGED_IMAGE: &str = "mergedimage.png";
const THUMBNAIL: &str = "Thumbnails/thumbnail.png";
const MAX_DIMENSION: u32 = 32768;
const MAX_ENTRY_BYTES: u64 = 512 << 20;
// Walking and dropping the in-memory tree both recurse through nested groups.
pub(super) const MAX_STACK_DEPTH: usize = 32;
pub(super) const MAX_NODES: usize = 1024;
pub(crate) const MAX_ARCHIVE_BYTES: usize = 64 << 20;
pub(super) const MAX_IMAGE_BYTES: u64 = 128 << 20;
pub(super) const MAX_DOCUMENT_MEDIA: u64 = 56 << 20;
pub(super) const MAX_STACK_BYTES: u64 = 4 << 20;

#[derive(Debug, PartialEq)]
pub(crate) struct Ora {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) resolution: Option<(u32, u32)>,
    pub(crate) stack: Vec<OraNode>,
    pub(crate) merged_png: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum OraNode {
    Layer(OraLayer),
    Stack(OraStack),
}

#[derive(Debug, PartialEq)]
pub(crate) struct OraLayer {
    pub(crate) name: String,
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) opacity: f32,
    pub(crate) visible: bool,
    pub(crate) op: CompositeOp,
    pub(crate) png: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub(crate) struct OraStack {
    pub(crate) name: String,
    pub(crate) opacity: f32,
    pub(crate) visible: bool,
    pub(crate) op: CompositeOp,
    pub(crate) isolated: bool,
    pub(crate) children: Vec<OraNode>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CompositeOp {
    SrcOver,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    ColorBurn,
    HardLight,
    SoftLight,
    Difference,
    Color,
    Luminosity,
    Hue,
    Saturation,
    Plus,
    DstIn,
    DstOut,
    SrcAtop,
    DstAtop,
    Other(String),
}

impl CompositeOp {
    const SVG: [(&str, Self); 20] = [
        ("svg:src-over", Self::SrcOver),
        ("svg:multiply", Self::Multiply),
        ("svg:screen", Self::Screen),
        ("svg:overlay", Self::Overlay),
        ("svg:darken", Self::Darken),
        ("svg:lighten", Self::Lighten),
        ("svg:color-dodge", Self::ColorDodge),
        ("svg:color-burn", Self::ColorBurn),
        ("svg:hard-light", Self::HardLight),
        ("svg:soft-light", Self::SoftLight),
        ("svg:difference", Self::Difference),
        ("svg:color", Self::Color),
        ("svg:luminosity", Self::Luminosity),
        ("svg:hue", Self::Hue),
        ("svg:saturation", Self::Saturation),
        ("svg:plus", Self::Plus),
        ("svg:dst-in", Self::DstIn),
        ("svg:dst-out", Self::DstOut),
        ("svg:src-atop", Self::SrcAtop),
        ("svg:dst-atop", Self::DstAtop),
    ];

    pub(super) fn from_xml(value: String) -> Self {
        match Self::SVG.iter().find(|(name, _)| *name == value) {
            Some((_, op)) => op.clone(),
            None => Self::Other(value),
        }
    }

    pub(super) fn as_xml(&self) -> &str {
        if let Self::Other(value) = self {
            return value;
        }
        let &(name, _) = Self::SVG
            .iter()
            .find(|(_, op)| op == self)
            .expect("every standard composite operation has an SVG name");
        name
    }
}

#[derive(Debug)]
pub(crate) enum OraError {
    NotOra(String),
    Broken(String),
    TooLarge(String),
}

impl OraError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotOra(_) => "ora_not_ora",
            Self::Broken(_) => "ora_broken",
            Self::TooLarge(_) => "ora_too_large",
        }
    }
}

impl fmt::Display for OraError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::NotOra(detail) | Self::Broken(detail) | Self::TooLarge(detail)) = self;
        write!(formatter, "{}: {detail}", self.code())
    }
}

impl std::error::Error for OraError {}

#[cfg(test)]
pub(crate) fn masked(name: &str, content: OraNode, mut mask: OraLayer) -> OraStack {
    mask.op = CompositeOp::DstIn;
    OraStack {
        name: name.to_owned(),
        opacity: 1.0,
        visible: true,
        op: CompositeOp::SrcOver,
        isolated: true,
        children: vec![OraNode::Layer(mask), content],
    }
}

fn check_dimensions(width: u64, height: u64) -> Result<(), OraError> {
    if width.max(height) > u64::from(MAX_DIMENSION) {
        return Err(OraError::TooLarge(format!("image dimensions {width}×{height} exceed {MAX_DIMENSION}")));
    }
    if width == 0 || height == 0 {
        return Err(OraError::Broken(format!("empty image dimensions {width}×{height}")));
    }
    Ok(())
}

fn check_stack_depth(depth: usize) -> Result<(), OraError> {
    if depth > MAX_STACK_DEPTH {
        return Err(OraError::TooLarge(format!("stack nesting exceeds {MAX_STACK_DEPTH}")));
    }
    Ok(())
}

fn check_entry_size(name: &str, size: u64) -> Result<(), OraError> {
    if size > MAX_ENTRY_BYTES {
        return Err(OraError::TooLarge(format!("{name} exceeds 512 MiB")));
    }
    Ok(())
}

fn check_opacity(opacity: f32) -> Result<f32, OraError> {
    if !(0.0..=1.0).contains(&opacity) {
        return Err(OraError::Broken(format!("opacity is outside 0..=1: {opacity}")));
    }
    Ok(opacity)
}

fn xml_error(error: impl fmt::Display) -> OraError {
    OraError::Broken(format!("{STACK_XML}: {error}"))
}

pub(crate) fn check_merged_png_header(merged_png: &[u8]) -> Result<(), OraError> {
    let mut header = png::Decoder::new(Cursor::new(merged_png));
    let info = header
        .read_header_info()
        .map_err(|error| OraError::Broken(format!("{MERGED_IMAGE}: {error}")))?;
    check_dimensions(u64::from(info.width), u64::from(info.height))?;
    if u64::from(info.width) * u64::from(info.height) * 4 > MAX_IMAGE_BYTES {
        return Err(OraError::TooLarge(MERGED_IMAGE.into()));
    }
    if info.bit_depth != png::BitDepth::Eight {
        return Err(OraError::Broken(format!("{MERGED_IMAGE} must be an 8-bit PNG")));
    }
    Ok(())
}

pub(super) fn thumbnail(merged_png: &[u8]) -> Result<Vec<u8>, OraError> {
    check_merged_png_header(merged_png)?;
    let merged = image::load_from_memory_with_format(merged_png, image::ImageFormat::Png)
        .map_err(|error| match error {
            image::ImageError::Limits(_) => OraError::TooLarge(format!("{MERGED_IMAGE}: {error}")),
            _ => OraError::Broken(format!("{MERGED_IMAGE}: {error}")),
        })?;
    let scaled = if merged.width().max(merged.height()) > 256 {
        // image rounds the scaled short side to the nearest pixel, with a minimum of one.
        merged.thumbnail(256, 256)
    } else {
        merged
    };
    let mut bytes = Cursor::new(Vec::new());
    scaled
        .write_to(&mut bytes, image::ImageFormat::Png)
        .map_err(|error| OraError::Broken(format!("{THUMBNAIL}: {error}")))?;
    Ok(bytes.into_inner())
}

type OraZipWriter = ZipWriter<Cursor<Vec<u8>>>;
type OraZipReader<'a> = ZipArchive<Cursor<&'a [u8]>>;
type StackReader<'a> = Reader<&'a [u8]>;

fn write_entry(
    archive: &mut OraZipWriter,
    name: &str,
    bytes: &[u8],
    method: CompressionMethod,
) -> Result<(), OraError> {
    check_entry_size(name, bytes.len() as u64)?;
    let options = SimpleFileOptions::default().compression_method(method);
    archive
        .start_file(name, options)
        .map_err(|error| OraError::Broken(format!("{name}: {error}")))?;
    archive
        .write_all(bytes)
        .map_err(|error| OraError::Broken(format!("{name}: {error}")))
}

pub(super) fn valid_xml_text(value: &str) -> bool {
    value.chars().all(|character| {
        matches!(character, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')
    })
}

fn text_attribute(element: &mut BytesStart<'_>, key: &str, value: &str) -> Result<(), OraError> {
    if !valid_xml_text(value) {
        return Err(xml_error(format!("invalid XML character in {key}")));
    }
    let escaped = quick_xml::escape::escape(value);
    // Literal tabs and line breaks in attributes are normalized to spaces by XML readers.
    if value.contains(['\t', '\n', '\r']) {
        let escaped = escaped.replace('\t', "&#9;").replace('\n', "&#10;").replace('\r', "&#13;");
        element.push_attribute((key.as_bytes(), escaped.as_bytes()));
    } else {
        element.push_attribute((key.as_bytes(), escaped.as_bytes()));
    }
    Ok(())
}

fn write_style(
    element: &mut BytesStart<'_>,
    name: &str,
    opacity: f32,
    visible: bool,
    op: &CompositeOp,
) -> Result<(), OraError> {
    text_attribute(element, "name", name)?;
    element.push_attribute(("opacity", check_opacity(opacity)?.to_string().as_str()));
    element.push_attribute(("visibility", if visible { "visible" } else { "hidden" }));
    text_attribute(element, "composite-op", op.as_xml())
}

fn write_children(
    xml: &mut Writer<Vec<u8>>,
    archive: &mut OraZipWriter,
    children: &[OraNode],
    layer_index: &mut usize,
    depth: usize,
) -> Result<(), OraError> {
    check_stack_depth(depth)?;
    for child in children {
        match child {
            OraNode::Layer(layer) => {
                let path = format!("data/layer{layer_index}.png");
                *layer_index += 1;
                let mut element = BytesStart::new("layer");
                element.push_attribute(("src", path.as_str()));
                element.push_attribute(("x", layer.x.to_string().as_str()));
                element.push_attribute(("y", layer.y.to_string().as_str()));
                write_style(&mut element, &layer.name, layer.opacity, layer.visible, &layer.op)?;
                xml.write_event(Event::Empty(element)).map_err(xml_error)?;
                write_entry(archive, &path, &layer.png, CompressionMethod::Deflated)?;
            }
            OraNode::Stack(stack) => {
                let mut element = BytesStart::new("stack");
                write_style(&mut element, &stack.name, stack.opacity, stack.visible, &stack.op)?;
                element.push_attribute(("isolation", if stack.isolated { "isolate" } else { "auto" }));
                xml.write_event(Event::Start(element)).map_err(xml_error)?;
                write_children(xml, archive, &stack.children, layer_index, depth + 1)?;
                xml.write_event(Event::End(BytesEnd::new("stack"))).map_err(xml_error)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn write(document: &Ora) -> Result<Vec<u8>, OraError> {
    check_dimensions(u64::from(document.width), u64::from(document.height))?;
    check_entry_size(MERGED_IMAGE, document.merged_png.len() as u64)?;
    let thumbnail_png = thumbnail(&document.merged_png)?;
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    write_entry(&mut archive, "mimetype", MIMETYPE, CompressionMethod::Stored)?;

    let mut xml = Writer::new(Vec::new());
    let mut image = BytesStart::new("image");
    image.push_attribute(("version", "0.0.6"));
    image.push_attribute(("w", document.width.to_string().as_str()));
    image.push_attribute(("h", document.height.to_string().as_str()));
    if let Some((xres, yres)) = document.resolution {
        image.push_attribute(("xres", xres.to_string().as_str()));
        image.push_attribute(("yres", yres.to_string().as_str()));
    }
    xml.write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), None)))
        .map_err(xml_error)?;
    xml.write_event(Event::Start(image)).map_err(xml_error)?;
    xml.write_event(Event::Start(BytesStart::new("stack"))).map_err(xml_error)?;
    let mut layer_index = 0;
    write_children(&mut xml, &mut archive, &document.stack, &mut layer_index, 0)?;
    xml.write_event(Event::End(BytesEnd::new("stack"))).map_err(xml_error)?;
    xml.write_event(Event::End(BytesEnd::new("image"))).map_err(xml_error)?;

    let deflated = CompressionMethod::Deflated;
    let stack = xml.into_inner();
    if stack.len() as u64 > MAX_STACK_BYTES {
        return Err(OraError::TooLarge(STACK_XML.into()));
    }
    write_entry(&mut archive, STACK_XML, &stack, deflated)?;
    write_entry(&mut archive, MERGED_IMAGE, &document.merged_png, deflated)?;
    write_entry(&mut archive, THUMBNAIL, &thumbnail_png, deflated)?;
    let bytes = archive
        .finish()
        .map(Cursor::into_inner)
        .map_err(|error| OraError::Broken(format!("ZIP: {error}")))?;
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(OraError::TooLarge("ZIP".into()));
    }
    Ok(bytes)
}

fn check_mimetype(archive: &mut OraZipReader<'_>) -> Result<(), OraError> {
    let entry = archive
        .by_name_with_options("mimetype", ZipReadOptions::default().enforce_header_consistency(true))
        .map_err(|error| OraError::NotOra(format!("mimetype: {error}")))?;
    if entry.header_start() != 0
        || entry.compression() != CompressionMethod::Stored
        || entry.size() != MIMETYPE.len() as u64
        || entry.compressed_size() != MIMETYPE.len() as u64
        || !entry.is_file()
    {
        return Err(OraError::NotOra("the first ZIP entry must be a stored OpenRaster mimetype".into()));
    }
    let mut actual = Vec::new();
    entry
        .take(MIMETYPE.len() as u64 + 1)
        .read_to_end(&mut actual)
        .map_err(|error| OraError::NotOra(format!("mimetype: {error}")))?;
    if actual != MIMETYPE {
        return Err(OraError::NotOra("mimetype is not image/openraster".into()));
    }
    Ok(())
}

fn read_entry(archive: &mut OraZipReader<'_>, name: &str, budget: &mut u64) -> Result<Vec<u8>, OraError> {
    let mut entry = archive
        .by_name(name)
        .map_err(|error| OraError::Broken(format!("{name}: {error}")))?;
    let size = entry.size();
    check_entry_size(name, size)?;
    *budget = budget.checked_sub(size).ok_or_else(|| OraError::TooLarge(name.into()))?;
    if !entry.is_file() {
        return Err(OraError::Broken(format!("{name} is not a file")));
    }
    let mut bytes = Vec::new();
    (&mut entry)
        .take(size)
        .read_to_end(&mut bytes)
        .map_err(|error| OraError::Broken(format!("{name}: {error}")))?;
    let extra = entry.read(&mut [0]).map_err(|error| OraError::Broken(format!("{name}: {error}")))?;
    if bytes.len() as u64 != size || extra != 0 {
        return Err(OraError::Broken(format!("{name} does not match its ZIP size")));
    }
    Ok(bytes)
}

struct Attributes<'a>(HashMap<&'a str, String>);

impl<'a> Attributes<'a> {
    fn read(element: &'a BytesStart<'_>, reader: &StackReader<'_>) -> Result<Self, OraError> {
        let mut values = HashMap::new();
        for attribute in element.attributes() {
            let attribute = attribute.map_err(xml_error)?;
            let key = str::from_utf8(attribute.key.into_inner()).map_err(xml_error)?;
            let value = attribute
                .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
                .map_err(xml_error)?;
            values.insert(key, value.into_owned());
        }
        Ok(Self(values))
    }

    fn take(&mut self, key: &str) -> Option<String> {
        self.0.remove(key)
    }

    fn required(&mut self, key: &str) -> Result<String, OraError> {
        self.take(key).ok_or_else(|| xml_error(format!("missing {key}")))
    }

    fn number<T: FromStr>(&self, key: &str) -> Result<Option<T>, OraError> {
        self.0
            .get(key)
            .map(|value| value.parse().map_err(|_| xml_error(format!("invalid {key}: {value:?}"))))
            .transpose()
    }

    fn opacity(&self) -> Result<f32, OraError> {
        check_opacity(self.number("opacity")?.unwrap_or(1.0))
    }

    fn visible(&self) -> Result<bool, OraError> {
        match self.0.get("visibility").map(String::as_str) {
            None | Some("visible") => Ok(true),
            Some("hidden") => Ok(false),
            Some(value) => Err(xml_error(format!("invalid visibility: {value:?}"))),
        }
    }

    fn isolated(&self) -> Result<bool, OraError> {
        match self.0.get("isolation").map(String::as_str) {
            None | Some("isolate") => Ok(true),
            Some("auto") => Ok(false),
            Some(value) => Err(xml_error(format!("invalid isolation: {value:?}"))),
        }
    }

    fn op(&mut self) -> CompositeOp {
        self.take("composite-op").map_or(CompositeOp::SrcOver, CompositeOp::from_xml)
    }
}

fn next_markup<'a>(reader: &mut StackReader<'a>) -> Result<Event<'a>, OraError> {
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Comment(_) | Event::PI(_) => {}
            Event::Text(text) if text.iter().all(|byte| matches!(byte, b' ' | b'\t' | b'\n' | b'\r')) => {}
            event => return Ok(event),
        }
    }
}

fn start_element<'a>(event: Event<'a>, name: &str) -> Result<BytesStart<'a>, OraError> {
    match event {
        Event::Start(element) if element.name().as_ref() == name.as_bytes() => Ok(element),
        _ => Err(xml_error(format!("expected <{name}>"))),
    }
}

fn end_element(event: Event<'_>, name: &str) -> Result<(), OraError> {
    match event {
        Event::End(element) if element.name().as_ref() == name.as_bytes() => Ok(()),
        _ => Err(xml_error(format!("expected </{name}>"))),
    }
}

fn read_layer(archive: &mut OraZipReader<'_>, mut attrs: Attributes<'_>, budget: &mut u64) -> Result<OraLayer, OraError> {
    let src = attrs.required("src")?;
    if !src.strip_prefix("data/").is_some_and(|path| {
        path.ends_with(".png")
            && !path.contains('\\')
            && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
    }) {
        return Err(xml_error(format!("invalid layer src: {src:?}")));
    }
    Ok(OraLayer {
        name: attrs.take("name").unwrap_or_default(),
        x: attrs.number("x")?.unwrap_or(0),
        y: attrs.number("y")?.unwrap_or(0),
        opacity: attrs.opacity()?,
        visible: attrs.visible()?,
        op: attrs.op(),
        png: read_entry(archive, &src, budget)?,
    })
}

fn read_children(
    reader: &mut StackReader<'_>,
    archive: &mut OraZipReader<'_>,
    depth: usize,
    remaining_nodes: &mut usize,
    budget: &mut u64,
) -> Result<Vec<OraNode>, OraError> {
    check_stack_depth(depth)?;
    let mut children = Vec::new();
    loop {
        match next_markup(reader)? {
            Event::Start(element) => {
                *remaining_nodes = remaining_nodes.checked_sub(1).ok_or_else(|| OraError::TooLarge(STACK_XML.into()))?;
                let name = element.name();
                let child = match name.as_ref() {
                    b"layer" => {
                        let attrs = Attributes::read(&element, reader)?;
                        end_element(next_markup(reader)?, "layer")?;
                        OraNode::Layer(read_layer(archive, attrs, budget)?)
                    }
                    b"stack" => {
                        let mut attrs = Attributes::read(&element, reader)?;
                        OraNode::Stack(OraStack {
                            name: attrs.take("name").unwrap_or_default(),
                            opacity: attrs.opacity()?,
                            visible: attrs.visible()?,
                            op: attrs.op(),
                            isolated: attrs.isolated()?,
                            children: read_children(reader, archive, depth + 1, remaining_nodes, budget)?,
                        })
                    }
                    _ => return Err(xml_error(format!(
                        "unsupported element <{}> in stack",
                        String::from_utf8_lossy(name.as_ref())
                    ))),
                };
                children.push(child);
            }
            Event::End(element) if element.name().as_ref() == b"stack" => return Ok(children),
            _ => return Err(xml_error("expected a layer, stack, or </stack>")),
        }
    }
}

pub(crate) fn read(bytes: &[u8]) -> Result<Ora, OraError> {
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(OraError::TooLarge("ZIP".into()));
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|error| OraError::NotOra(format!("ZIP: {error}")))?;
    check_mimetype(&mut archive)?;
    for index in 0..archive.len() {
        let entry = archive.by_index_data(index).map_err(|error| OraError::Broken(format!("ZIP: {error}")))?;
        if entry.size() > MAX_ENTRY_BYTES {
            let name = String::from_utf8_lossy(entry.name_raw());
            return Err(OraError::TooLarge(format!("{name} exceeds 512 MiB")));
        }
    }

    let mut xml_budget = MAX_STACK_BYTES;
    let stack_xml = read_entry(&mut archive, STACK_XML, &mut xml_budget)?;
    let mut budget = MAX_DOCUMENT_MEDIA;
    let mut remaining_nodes = MAX_NODES;
    let mut reader = Reader::from_str(str::from_utf8(&stack_xml).map_err(xml_error)?);
    reader.config_mut().expand_empty_elements = true;
    let mut first = next_markup(&mut reader)?;
    if matches!(first, Event::Decl(_)) {
        first = next_markup(&mut reader)?;
    }
    let image = start_element(first, "image")?;
    let attrs = Attributes::read(&image, &reader)?;
    let width = attrs.number("w")?.ok_or_else(|| xml_error("missing w"))?;
    let height = attrs.number("h")?.ok_or_else(|| xml_error("missing h"))?;
    check_dimensions(width, height)?;
    let resolution = match (attrs.number("xres")?, attrs.number("yres")?) {
        (Some(xres), Some(yres)) => Some((xres, yres)),
        (None, None) => None,
        _ => return Err(xml_error("xres and yres must both be present")),
    };
    let root = start_element(next_markup(&mut reader)?, "stack")?;
    Attributes::read(&root, &reader)?;
    let stack = read_children(&mut reader, &mut archive, 0, &mut remaining_nodes, &mut budget)?;
    end_element(next_markup(&mut reader)?, "image")?;
    if !matches!(next_markup(&mut reader)?, Event::Eof) {
        return Err(xml_error("unexpected content after </image>"));
    }
    Ok(Ora {
        width: width as u32,
        height: height as u32,
        resolution,
        stack,
        merged_png: read_entry(&mut archive, MERGED_IMAGE, &mut budget)?,
    })
}
