//! CPU shaping and coverage for editable canvas text.

mod render;
#[cfg(test)]
mod tests;

pub(crate) use render::{installed_families, render};

use serde::Deserialize;

use crate::app::Localize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TextMaskSpec {
    pub(crate) width: u32,
    pub(crate) height: u32,
    text: String,
    x: i32,
    y: i32,
    box_width: u32,
    font: Font,
    size: f32,
    #[serde(default = "regular")]
    weight: u16,
    #[serde(default)]
    italic: bool,
    #[serde(default)]
    align: Align,
    #[serde(default)]
    letter_spacing: f32,
    #[serde(default = "line_spacing")]
    line_spacing: f32,
    #[serde(default)]
    outline_px: u32,
    #[serde(default = "opaque")]
    opacity: f32,
    #[serde(default)]
    wider_px: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Font {
    family: String,
    file_path: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Align {
    #[default]
    Left,
    Center,
    Right,
}

fn regular() -> u16 {
    400
}

fn line_spacing() -> f32 {
    1.3
}

fn opaque() -> f32 {
    1.0
}

#[derive(Debug)]
pub(crate) enum TextMaskError {
    Invalid(&'static str),
    FontMissing(String),
    Empty,
    Failed(&'static str),
}

impl TextMaskError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "text_mask_invalid",
            Self::FontMissing(_) => "text_mask_font_missing",
            Self::Empty => "text_mask_empty",
            Self::Failed(_) => "text_mask_failed",
        }
    }
}

impl Localize for TextMaskError {
    fn localize(&self) -> String {
        match self {
            Self::Invalid(detail) => t!("text-mask-invalid", detail = *detail),
            Self::FontMissing(detail) => t!("text-mask-font-missing", detail = detail.clone()),
            Self::Empty => t!("text-mask-empty"),
            Self::Failed(detail) => t!("text-mask-failed", detail = *detail),
        }
    }
}
