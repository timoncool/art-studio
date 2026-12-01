use serde_json::{json, Value};

use super::*;
use crate::region::Mask;

fn spec() -> Value {
    json!({
        "width": 128, "height": 96, "text": "Жук\nДа", "x": -8, "y": -3, "box_width": 96,
        "font": { "family": "Onest" }, "size": 24
    })
}

fn raster(value: Value) -> Result<Mask, TextMaskError> {
    render(&serde_json::from_value(value).unwrap())
}

#[test]
fn shaping_aligns_both_lines_and_clips_to_the_canvas() {
    let mut text = spec();
    let left = raster(text.clone()).unwrap();
    text["align"] = json!("center");
    let center = raster(text.clone()).unwrap();
    text["align"] = json!("right");
    let right = raster(text).unwrap();
    assert_eq!(center.size(), (128, 96));
    assert_eq!(center.data()[95 * 128 + 127], 0);
    assert!(left.data().chunks_exact(128).any(|row| row[0] != 0));
    assert!(center.data().iter().any(|&coverage| (1..255).contains(&coverage)));
    assert!(center.data().contains(&255));
    for rows in [0..28, 30..62] {
        let first_ink = |mask: &Mask| {
            mask.data().chunks_exact(128).skip(rows.start).take(rows.len())
                .filter_map(|row| row.iter().position(|&coverage| coverage != 0)).min().unwrap()
        };
        assert!(first_ink(&left) < first_ink(&center) && first_ink(&center) < first_ink(&right));
    }
}

#[test]
fn outline_and_widening_add_support_without_changing_glyph_coverage() {
    let mut text = spec();
    let original = raster(text.clone()).unwrap();
    text["outline_px"] = json!(1);
    let outlined = raster(text.clone()).unwrap();
    text["wider_px"] = json!(2);
    let widened = raster(text.clone()).unwrap();
    let supported = |mask: &Mask| mask.data().iter().filter(|&&coverage| coverage != 0).count();
    assert!(supported(&original) < supported(&outlined));
    assert!(supported(&outlined) < supported(&widened));
    for (&ink, &widened) in original.data().iter().zip(widened.data()) {
        if ink != 0 {
            assert_eq!(widened, ink);
        } else {
            assert!(matches!(widened, 0 | 255));
        }
    }
    text["opacity"] = json!(0.5);
    let faded = raster(text).unwrap();
    assert_eq!(faded.data().iter().copied().max(), Some(128));
}

#[test]
fn a_supplied_file_isolated_from_installed_fonts_honors_its_actual_faces() {
    let folder = tempfile::tempdir().unwrap();
    let font = folder.path().join("Onest.ttf");
    std::fs::write(&font, include_bytes!("../../fonts/Onest.ttf")).unwrap();
    let mut text = spec();
    text["font"]["file_path"] = json!(font);
    let regular = raster(text.clone()).unwrap();
    assert_eq!(regular, raster(spec()).unwrap());
    text["weight"] = json!(700);
    assert_ne!(regular, raster(text.clone()).unwrap());
    text["italic"] = json!(true);
    assert_eq!(raster(text.clone()).unwrap_err().code(), "text_mask_font_missing");
    text["italic"] = json!(false);
    text["font"]["family"] = json!("Wrong Family");
    assert_eq!(raster(text.clone()).unwrap_err().code(), "text_mask_font_missing");
    text["font"]["family"] = json!("Onest");
    std::fs::write(font, b"not a font").unwrap();
    assert_eq!(raster(text).unwrap_err().code(), "text_mask_font_missing");

    let mut text = spec();
    text["text"] = json!("A🦄");
    assert_eq!(raster(text).unwrap_err().code(), "text_mask_font_missing");
}

#[test]
fn no_visible_text_and_invalid_settings_are_distinct() {
    for (field, value, code) in [
        ("text", json!("  \n"), "text_mask_empty"),
        ("x", json!(i32::MAX), "text_mask_empty"),
        ("opacity", json!(0), "text_mask_empty"),
        ("outline_px", json!(129), "text_mask_invalid"),
        ("weight", json!(1001), "text_mask_invalid"),
        ("line_spacing", json!(0), "text_mask_invalid"),
    ] {
        let mut text = spec();
        text[field] = value;
        assert_eq!(raster(text).unwrap_err().code(), code, "{field}");
    }
}
