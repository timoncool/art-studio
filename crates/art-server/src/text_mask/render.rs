use std::{collections::BTreeMap, fs, io::Read, path::Path, sync::{Arc, OnceLock}};

use cosmic_text::{fontdb, skrifa::{FontRef, MetadataProvider, Tag}, Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, SwashContent, Wrap};

use super::{Align, TextMaskError, TextMaskSpec};
use crate::region::{grow, Mask};

const ONEST: &[u8] = include_bytes!("../../fonts/Onest.ttf");
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 32 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 4096;
const MAX_RADIUS: u32 = 128;
const MAX_FONT_BYTES: u64 = 32 * 1024 * 1024;

fn validate(spec: &TextMaskSpec) -> Result<(), TextMaskError> {
    let side = 1..=MAX_SIDE;
    if !side.contains(&spec.width) || !side.contains(&spec.height)
        || u64::from(spec.width) * u64::from(spec.height) > MAX_PIXELS
    {
        return Err(TextMaskError::Invalid("width × height ≤ 33554432; 1 ≤ width, height ≤ 8192"));
    }
    for (ok, detail) in [
        (side.contains(&spec.box_width), "1 ≤ box_width ≤ 8192"),
        (spec.text.len() <= MAX_TEXT_BYTES, "text ≤ 4096 UTF-8 bytes"),
        ((1.0..=512.0).contains(&spec.size), "1 ≤ size ≤ 512"),
        ((1..=1000).contains(&spec.weight), "1 ≤ weight ≤ 1000"),
        ((-512.0..=512.0).contains(&spec.letter_spacing), "−512 ≤ letter_spacing ≤ 512"),
        ((0.25..=8.0).contains(&spec.line_spacing), "0.25 ≤ line_spacing ≤ 8"),
        ((0.0..=1.0).contains(&spec.opacity), "0 ≤ opacity ≤ 1"),
        (spec.outline_px <= MAX_RADIUS && spec.wider_px <= MAX_RADIUS, "outline_px, wider_px ≤ 128"),
    ] {
        if !ok {
            return Err(TextMaskError::Invalid(detail));
        }
    }
    if spec.text.trim().is_empty() || spec.opacity == 0.0 {
        return Err(TextMaskError::Empty);
    }
    Ok(())
}

fn installed_fonts() -> &'static fontdb::Database {
    static FONTS: OnceLock<fontdb::Database> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_font_source(fontdb::Source::Binary(Arc::new(ONEST)));
        if !cfg!(test) {
            db.load_system_fonts();
        }
        db
    })
}

pub(crate) fn installed_families() -> Vec<String> {
    canonical_families(
        installed_fonts()
            .faces()
            .flat_map(|face| face.families.iter().map(|(name, _)| name.as_str())),
    )
}

pub(super) fn canonical_families<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut families = BTreeMap::<String, &str>::new();
    for name in names.into_iter().filter(|name| !name.trim().is_empty()) {
        // Use the same spelling found in the font metadata so the rasterizer can select it.
        // Keep the bundled name when another face advertises a differently cased spelling.
        let canonical = families.entry(name.to_lowercase()).or_insert(name);
        if name == "Onest" || (*canonical != "Onest" && name < *canonical) {
            *canonical = name;
        }
    }
    families.into_values().map(str::to_owned).collect()
}

fn file_fonts(path: &Path) -> Result<fontdb::Database, TextMaskError> {
    let missing = || TextMaskError::FontMissing("font.file_path".into());
    #[cfg(windows)]
    if matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if !matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err(missing());
    }
    let meta = fs::metadata(path).map_err(|_| missing())?;
    if !meta.is_file() || meta.len() > MAX_FONT_BYTES {
        return Err(missing());
    }
    let mut bytes = Vec::new();
    fs::File::open(path).map_err(|_| missing())?.take(MAX_FONT_BYTES + 1).read_to_end(&mut bytes).map_err(|_| missing())?;
    if bytes.len() as u64 > MAX_FONT_BYTES {
        return Err(missing());
    }
    let mut db = fontdb::Database::new();
    if db.load_font_source(fontdb::Source::Binary(Arc::new(bytes))).is_empty() {
        return Err(missing());
    }
    Ok(db)
}

fn face_supports_weight(db: &fontdb::Database, face: &fontdb::FaceInfo, weight: u16) -> bool {
    face.weight.0 == weight || db.with_face_data(face.id, |bytes, index| {
        FontRef::from_index(bytes, index).ok().and_then(|font| font.axes().get_by_tag(Tag::new(b"wght")))
            .is_some_and(|axis| (axis.min_value()..=axis.max_value()).contains(&f32::from(weight)))
    }) == Some(true)
}

fn select_font(spec: &TextMaskSpec) -> Result<(FontSystem, fontdb::ID, String), TextMaskError> {
    let mut db = match &spec.font.file_path {
        Some(path) => file_fonts(Path::new(path))?,
        None => installed_fonts().clone(),
    };
    let style = if spec.italic { fontdb::Style::Italic } else { fontdb::Style::Normal };
    let missing = || TextMaskError::FontMissing(format!("font.family={}; weight={}; italic={}", spec.font.family, spec.weight, spec.italic));
    let (id, family) = db.faces().find_map(|face| {
        let (family, _) = face.families.iter().find(|(name, _)| name.eq_ignore_ascii_case(&spec.font.family))?;
        (face.style == style && face_supports_weight(&db, face, spec.weight)).then(|| (face.id, family.clone()))
    }).ok_or_else(missing)?;
    // Shaping may look for fallbacks; the selected face must be its only candidate.
    let others: Vec<_> = db.faces().map(|face| face.id).filter(|&other| other != id).collect();
    for other in others {
        db.remove_face(other);
    }
    let mut system = FontSystem::new_with_locale_and_db("en-US".into(), db);
    system.get_font(id, fontdb::Weight(spec.weight)).ok_or_else(missing)?;
    Ok((system, id, family))
}

pub(crate) fn render(spec: &TextMaskSpec) -> Result<Mask, TextMaskError> {
    validate(spec)?;
    let (mut system, face, family) = select_font(spec)?;
    let style = if spec.italic { fontdb::Style::Italic } else { fontdb::Style::Normal };
    let attrs = Attrs::new().family(Family::Name(&family)).weight(fontdb::Weight(spec.weight)).style(style)
        .letter_spacing(spec.letter_spacing / spec.size);
    let align = match spec.align {
        Align::Left => cosmic_text::Align::Left,
        Align::Center => cosmic_text::Align::Center,
        Align::Right => cosmic_text::Align::Right,
    };
    let mut buffer = Buffer::new(&mut system, Metrics::new(spec.size, spec.size * spec.line_spacing));
    buffer.set_wrap(Wrap::WordOrGlyph);
    buffer.set_size(Some(spec.box_width as f32), None);
    buffer.set_text(&spec.text, &attrs, Shaping::Advanced, Some(align));
    buffer.shape_until_scroll(&mut system, false);

    // Ink up to the combined growth radius outside the canvas can still reach it.
    let margin = spec.outline_px + spec.wider_px;
    let plane_width = spec.width + 2 * margin;
    let plane_height = spec.height + 2 * margin;
    let mut pixels = vec![0u8; plane_width as usize * plane_height as usize];
    let mut cache = SwashCache::new();
    for run in buffer.layout_runs() {
        let line = buffer.lines[run.line_i].text();
        for glyph in run.glyphs {
            if glyph.font_id != face || glyph.glyph_id == 0 {
                let cluster = &line[glyph.start..glyph.end];
                return Err(TextMaskError::FontMissing(format!("{family}: {cluster}")));
            }
            let physical = glyph.physical((0.0, run.line_y), 1.0);
            if cache.image_cache.len() >= 64 {
                cache.image_cache.clear();
            }
            let Some(image) = cache.get_image(&mut system, physical.cache_key) else {
                // A shaped glyph can have no ink (for example, a space).
                continue;
            };
            let alpha = match image.content {
                SwashContent::Mask => 0,
                SwashContent::Color => 3,
                SwashContent::SubpixelMask => return Err(TextMaskError::Failed("glyph coverage")),
            };
            let left = i64::from(spec.x) + i64::from(margin) + i64::from(physical.x) + i64::from(image.placement.left);
            let top = i64::from(spec.y) + i64::from(margin) + i64::from(physical.y) - i64::from(image.placement.top);
            let width = i64::from(image.placement.width);
            let height = i64::from(image.placement.height);
            for y in top.max(0)..(top + height).min(i64::from(plane_height)) {
                for x in left.max(0)..(left + width).min(i64::from(plane_width)) {
                    let src = ((y - top) * width + (x - left)) as usize;
                    let coverage = u32::from(image.data[src * (alpha + 1) + alpha]);
                    let dst = &mut pixels[y as usize * plane_width as usize + x as usize];
                    *dst += ((u32::from(255 - *dst) * coverage + 127) / 255) as u8;
                }
            }
        }
    }
    if !pixels.iter().any(|&coverage| coverage != 0) {
        return Err(TextMaskError::Empty);
    }

    for radius in [spec.outline_px, spec.wider_px].into_iter().filter(|&radius| radius > 0) {
        let mask = Mask::new(plane_width, plane_height, pixels).map_err(|_| TextMaskError::Failed("mask dimensions"))?;
        let grown = grow(&mask, radius);
        pixels = mask.data().iter().zip(grown.data()).map(|(&ink, &added)| if ink == 0 { added } else { ink }).collect();
    }
    if margin > 0 {
        let width = spec.width as usize;
        let margin = margin as usize;
        for row in 0..spec.height as usize {
            let start = (row + margin) * plane_width as usize + margin;
            pixels.copy_within(start..start + width, row * width);
        }
        pixels.truncate(width * spec.height as usize);
    }
    if spec.opacity < 1.0 {
        for coverage in &mut pixels {
            *coverage = (f32::from(*coverage) * spec.opacity).round() as u8;
        }
    }
    if !pixels.iter().any(|&coverage| coverage != 0) {
        return Err(TextMaskError::Empty);
    }
    Mask::new(spec.width, spec.height, pixels).map_err(|_| TextMaskError::Failed("mask dimensions"))
}
