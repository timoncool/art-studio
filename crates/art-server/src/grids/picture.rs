//! The picture of a grid: the works of one page side by side, the values of the first axis over the columns, of
//! the second beside the rows, the third axis paged. The labels are set in the window's font, Onest, and in the
//! computer's fonts for the scripts Onest lacks.

use std::sync::{Arc, Mutex, OnceLock};

use cosmic_text::{fontdb, Align, Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, SwashCache, Wrap};
use image::{imageops, Rgba, RgbaImage};

use super::{Axis, GridError};

const ONEST: &[u8] = include_bytes!("../../fonts/Onest.ttf");

/// The longest side of a cell's picture.
const CELL_SIDE: u32 = 512;
const GAP: u32 = 4;
const MOST_HEADER_LINES: usize = 3;
const PAPER: Rgba<u8> = Rgba([255, 255, 255, 255]);
const EMPTY: Rgba<u8> = Rgba([230, 230, 230, 255]);
const INK: Color = Color::rgba(26, 26, 26, 255);

fn fonts() -> &'static Mutex<(FontSystem, SwashCache)> {
    static FONTS: OnceLock<Mutex<(FontSystem, SwashCache)>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let onest = fontdb::Source::Binary(Arc::new(ONEST));
        // the computer's fonts take seconds to read in a debug build; the tests set Latin and Cyrillic only
        let system = if cfg!(test) {
            let mut db = fontdb::Database::new();
            db.load_font_source(onest);
            FontSystem::new_with_locale_and_db("en-US".into(), db)
        } else {
            FontSystem::new_with_fonts([onest])
        };
        Mutex::new((system, SwashCache::new()))
    })
}

/// What an axis compares, for the title of the picture.
pub(crate) fn axis_name(axis: &Axis) -> String {
    match axis {
        Axis::Value { field, .. } => match field.as_str() {
            "steps" => t!("grid-field-steps"),
            "guidance" => t!("grid-field-guidance"),
            "seed" => t!("grid-field-seed"),
            "sampler" => t!("grid-field-sampler"),
            "scheduler" => t!("grid-field-scheduler"),
            "width" => t!("grid-field-width"),
            "height" => t!("grid-field-height"),
            "size" => t!("grid-field-size"),
            raw => t!("grid-axis-value", what = raw.trim_start_matches("raw.").to_string()),
        },
        Axis::Model { .. } => t!("grid-axis-model"),
        Axis::LoraWeight { asset, .. } => t!("grid-axis-lora", what = asset.clone()),
        Axis::Replace { find, .. } => t!("grid-axis-replace", what = find.clone()),
        Axis::Matrix { .. } => t!("grid-axis-matrix"),
        Axis::Drop { .. } => t!("grid-axis-drop"),
    }
}

/// Text laid out in a box `width` wide, at most `lines` lines.
struct Block {
    buffer: Buffer,
    height: u32,
}

fn block(system: &mut FontSystem, text: &str, width: u32, size: f32, lines: usize, align: Align) -> Block {
    let line_height = (size * 1.3).ceil();
    let mut buffer = Buffer::new(system, Metrics::new(size, line_height));
    buffer.set_wrap(Wrap::WordOrGlyph);
    buffer.set_size(Some(width as f32), Some(line_height * lines as f32));
    buffer.set_text(text, &Attrs::new().family(Family::Name("Onest")), Shaping::Advanced, Some(align));
    buffer.shape_until_scroll(system, false);
    let shown = buffer.layout_runs().count().clamp(1, lines);
    Block { buffer, height: (line_height * shown as f32).ceil() as u32 }
}

fn draw(page: &mut RgbaImage, fonts: &mut (FontSystem, SwashCache), mut block: Block, left: u32, top: u32) {
    let (system, cache) = fonts;
    let (width, height) = (page.width() as i64, page.height() as i64);
    let bottom = top as i64 + block.height as i64;
    block.buffer.draw(system, cache, INK, |x, y, w, h, color| {
        let alpha = u32::from(color.a());
        if alpha == 0 {
            return;
        }
        for dy in 0..h as i64 {
            for dx in 0..w as i64 {
                let (px, py) = (left as i64 + x as i64 + dx, top as i64 + y as i64 + dy);
                if px < 0 || py < 0 || px >= width || py >= height || py >= bottom {
                    continue;
                }
                let pixel = page.get_pixel_mut(px as u32, py as u32);
                for (channel, ink) in pixel.0.iter_mut().zip([color.r(), color.g(), color.b()]) {
                    *channel = ((u32::from(*channel) * (255 - alpha) + u32::from(ink) * alpha) / 255) as u8;
                }
            }
        }
    });
}

/// The picture of page `page` of a grid with these axes and labels. `cells` holds the place of each cell on the
/// axes and its picture, None for a cell not made.
pub(crate) fn compose(axes: &[Axis], labels: &[Vec<String>], cells: &[(Vec<usize>, Option<RgbaImage>)], page: usize) -> Result<RgbaImage, GridError> {
    let pages = labels.get(2).map_or(1, Vec::len);
    if page >= pages {
        return Err(GridError::new("bad_page", format!("page {page}, the grid has {pages}")));
    }
    let columns = labels.first().map_or(1, Vec::len);
    let rows = labels.get(1).map_or(1, Vec::len);
    let here: Vec<&(Vec<usize>, Option<RgbaImage>)> = cells.iter().filter(|(at, _)| at.get(2).copied().unwrap_or(0) == page).collect();
    let (cell_width, cell_height) = here
        .iter()
        .find_map(|(_, image)| image.as_ref())
        .map(|image| {
            let scale = (CELL_SIDE as f32 / image.width().max(image.height()) as f32).min(1.0);
            (((image.width() as f32 * scale).round() as u32).max(1), ((image.height() as f32 * scale).round() as u32).max(1))
        })
        .unwrap_or((256, 256));
    let size = (cell_width as f32 / 18.0).clamp(14.0, 26.0);
    let pad = (size * 0.6).round() as u32;

    let mut fonts = fonts().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let row_width = if rows > 1 { (cell_width / 2).max(160) } else { 0 };
    let mut title = axes.iter().take(2).map(axis_name).collect::<Vec<_>>().join(" × ");
    if let (Some(axis), Some(values)) = (axes.get(2), labels.get(2)) {
        title = format!("{title} · {}: {}", axis_name(axis), values[page]);
    }
    let width = row_width + columns as u32 * (cell_width + GAP) + GAP;
    let title = block(&mut fonts.0, &title, width - 2 * pad, size * 1.15, 2, Align::Left);
    let heads: Vec<Block> = labels[0].iter().map(|label| block(&mut fonts.0, label, cell_width - GAP, size, MOST_HEADER_LINES, Align::Center)).collect();
    let head_height = heads.iter().map(|head| head.height).max().unwrap_or(0);
    let top = pad + title.height + pad + head_height + pad / 2;
    let height = top + rows as u32 * (cell_height + GAP) + GAP;

    let head_top = pad + title.height + pad;
    let mut picture = RgbaImage::from_pixel(width, height, PAPER);
    draw(&mut picture, &mut fonts, title, pad, pad);
    for (column, head) in heads.into_iter().enumerate() {
        let left = row_width + GAP + column as u32 * (cell_width + GAP);
        let shift = head_height - head.height;
        draw(&mut picture, &mut fonts, head, left, head_top + shift);
    }
    if let Some(values) = labels.get(1) {
        for (row, label) in values.iter().enumerate() {
            let lines = ((cell_height as f32 / (size * 1.3)).floor() as usize).max(1);
            let side = block(&mut fonts.0, label, row_width - pad, size, lines, Align::Right);
            let cell_top = top + GAP + row as u32 * (cell_height + GAP);
            let middle = cell_top + cell_height.saturating_sub(side.height) / 2;
            draw(&mut picture, &mut fonts, side, 0, middle);
        }
    }
    for (at, image) in here {
        let (column, row) = (at.first().copied().unwrap_or(0) as u32, at.get(1).copied().unwrap_or(0) as u32);
        let (left, cell_top) = (row_width + GAP + column * (cell_width + GAP), top + GAP + row * (cell_height + GAP));
        match image {
            Some(image) => {
                let scaled = imageops::resize(image, cell_width, cell_height, imageops::FilterType::Triangle);
                imageops::overlay(&mut picture, &scaled, i64::from(left), i64::from(cell_top));
            }
            None => imageops::overlay(&mut picture, &RgbaImage::from_pixel(cell_width, cell_height, EMPTY), i64::from(left), i64::from(cell_top)),
        }
    }
    Ok(picture)
}
