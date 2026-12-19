use super::Work;

const MAX_FILENAME_BYTES: usize = 255;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExportFormat {
    Png,
    Jpeg,
    WebP,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ExportNameError {
    UnbalancedToken,
    UnknownToken,
    InvalidStem,
    ReservedDeviceName,
    TooLong,
}

pub(crate) fn render(
    mut template: &str,
    work: &Work,
    format: ExportFormat,
) -> Result<String, ExportNameError> {
    let suffix = match format {
        ExportFormat::Png => ".png",
        ExportFormat::Jpeg => ".jpg",
        ExportFormat::WebP => ".webp",
    };
    let max_stem_bytes = MAX_FILENAME_BYTES - suffix.len();
    let mut stem = String::new();
    while !template.is_empty() {
        let (part, rest) = match template.find(['{', '}']) {
            Some(0) if template.starts_with('{') => {
                let body = &template[1..];
                match body.find(['{', '}']) {
                    Some(end) if body.as_bytes()[end] == b'}' => {
                        if &body[..end] != "id" {
                            return Err(ExportNameError::UnknownToken);
                        }
                        (work.id.as_str(), &body[end + 1..])
                    }
                    _ => return Err(ExportNameError::UnbalancedToken),
                }
            }
            Some(0) => return Err(ExportNameError::UnbalancedToken),
            Some(end) => template.split_at(end),
            None => (template, ""),
        };
        if part.len() > max_stem_bytes - stem.len() {
            return Err(ExportNameError::TooLong);
        }
        stem.push_str(part);
        template = rest;
    }

    if stem.is_empty()
        || stem.ends_with(['.', ' '])
        || stem.chars().any(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(ch))
    {
        return Err(ExportNameError::InvalidStem);
    }
    if is_reserved_device_name(&stem) {
        return Err(ExportNameError::ReservedDeviceName);
    }
    stem.push_str(suffix);
    Ok(stem)
}

fn is_reserved_device_name(stem: &str) -> bool {
    // Windows also recognizes device names before an extension, ignoring spaces before the dot.
    let end = stem.find('.').unwrap_or(stem.len());
    let base = stem[..end].trim_end_matches(' ').to_ascii_uppercase();
    matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || matches!(
            base.strip_prefix("COM").or_else(|| base.strip_prefix("LPT")),
            Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        )
}

#[cfg(test)]
mod tests {
    use crate::library::{render_export_name as render, ExportFormat, ExportNameError, Origin, Work};

    fn work(id: &str) -> Work {
        Work {
            metrics: None,
            detector: None,
            detectors: None,
            id: id.into(),
            created_at: 0,
            file: "day/source.png".into(),
            width: 1,
            height: 1,
            recipe: serde_json::Value::Null,
            prompt: "private caption".into(),
            operation: "create".into(),
            origin: Origin {
                engine: "mock".into(),
                engine_version: "0.1.0".into(),
                model: "mock".into(),
                family: "mock".into(),
                place: "local".into(),
                seed: 0,
                settings: Default::default(),
            },
            timings: Default::default(),
            parent: None,
            task: None,
            project: None,
            purpose: None,
        }
    }

    #[test]
    fn renders_literal_text_and_ids_with_the_selected_suffix() {
        let work = work("w1");
        assert_eq!(render("art-{id}", &work, ExportFormat::Jpeg).unwrap(), "art-w1.jpg");
        assert_eq!(render("art", &work, ExportFormat::Png).unwrap(), "art.png");
        assert_eq!(render("{id}-{id}", &work, ExportFormat::WebP).unwrap(), "w1-w1.webp");
    }

    #[test]
    fn rejects_unknown_and_unbalanced_tokens() {
        let work = work("w1");
        for template in ["{prompt}", "{file}", "{}", "{ID}"] {
            assert_eq!(render(template, &work, ExportFormat::Png), Err(ExportNameError::UnknownToken));
        }
        for template in ["{id", "id}", "{{id}}", "{id}}"] {
            assert_eq!(render(template, &work, ExportFormat::Png), Err(ExportNameError::UnbalancedToken));
        }
    }

    #[test]
    fn rejects_nonportable_expanded_stems() {
        let work_with_id = work("w1");
        for template in [
            "", ".", "..", "...", "art.", "art ", "../{id}", r"..\{id}", "C:{id}",
            "a<b", "a>b", "a\"b", "a|b", "a?b", "a*b", "a\0b", "a\u{85}b",
        ] {
            assert_eq!(render(template, &work_with_id, ExportFormat::Png), Err(ExportNameError::InvalidStem));
        }
        for stem in ["CON.txt", "aux", "PrN.archive.txt", "NUL .txt", "com9", "LPT¹.txt", "CONOUT$"] {
            assert_eq!(render(stem, &work_with_id, ExportFormat::Png), Err(ExportNameError::ReservedDeviceName));
        }
        assert_eq!(render("{id}", &work("../w1"), ExportFormat::Png), Err(ExportNameError::InvalidStem));
        assert_eq!(render("{id}.txt", &work("con"), ExportFormat::Png), Err(ExportNameError::ReservedDeviceName));
    }

    #[test]
    fn counts_expanded_utf8_bytes_and_the_suffix_without_truncation() {
        let work = work("w1");
        let template = format!("{}{id}", "é".repeat(124), id = "{id}");
        let name = render(&template, &work, ExportFormat::WebP).unwrap();
        assert_eq!(name, format!("{}w1.webp", "é".repeat(124)));
        assert_eq!(name.len(), 255);
        assert_eq!(render(&format!("{template}x"), &work, ExportFormat::WebP), Err(ExportNameError::TooLong));
    }
}
