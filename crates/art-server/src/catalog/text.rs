//! Text the sites give, made safe for the window: HTML and Markdown without tags, quantizations read from names.

use std::sync::OnceLock;

use regex::Regex;

use super::FileFormat;

fn decode_entities(text: &str) -> String {
    static ENTITY: OnceLock<Regex> = OnceLock::new();
    let entity = ENTITY.get_or_init(|| Regex::new(r"&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);").unwrap());
    entity
        .replace_all(text, |found: &regex::Captures| {
            let name = &found[1];
            let decoded = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if name.starts_with("#x") || name.starts_with("#X") => u32::from_str_radix(&name[2..], 16).ok().and_then(char::from_u32),
                _ if name.starts_with('#') => name[1..].parse().ok().and_then(char::from_u32),
                _ => None,
            };
            decoded.map_or_else(|| found[0].to_string(), String::from)
        })
        .into_owned()
}

fn tidy(text: &str) -> Option<String> {
    static BLANK: OnceLock<Regex> = OnceLock::new();
    let blank = BLANK.get_or_init(|| Regex::new(r"\n[ \t]*(\n[ \t]*)+").unwrap());
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let joined = blank.replace_all(&lines.join("\n"), "\n\n").trim().to_string();
    (!joined.is_empty()).then_some(joined)
}

/// The site's HTML as plain text: block ends become line breaks, every tag goes, entities are decoded.
pub(crate) fn html_to_text(html: &str) -> Option<String> {
    static BREAK: OnceLock<Regex> = OnceLock::new();
    static TAG: OnceLock<Regex> = OnceLock::new();
    static SCRIPT: OnceLock<Regex> = OnceLock::new();
    let script = SCRIPT.get_or_init(|| Regex::new(r"(?is)<(script|style)\b.*?</(script|style)\s*>").unwrap());
    let brk = BREAK.get_or_init(|| Regex::new(r"(?i)<br\s*/?>|</(p|div|li|h[1-6]|blockquote|pre|tr)\s*>").unwrap());
    let tag = TAG.get_or_init(|| Regex::new(r"(?s)<[^>]*>").unwrap());
    let text = script.replace_all(html, "");
    let text = brk.replace_all(&text, "\n");
    let text = tag.replace_all(&text, "");
    tidy(&decode_entities(&text))
}

/// A model card's Markdown as the window may show it: without the YAML front matter and without HTML tags.
pub(crate) fn markdown_to_text(markdown: &str) -> Option<String> {
    let body = markdown.replace("\r\n", "\n");
    let body = match body.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---")) {
        Some((_, rest)) => rest.trim_start_matches('-').to_string(),
        None => body,
    };
    html_to_text(&body)
}

/// The quantization a file's name states: `Q4_K_M`, `Q8_0`, `IQ4_XS`, `FP8`, `BF16`.
pub(crate) fn quant(name: &str) -> Option<String> {
    static QUANT: OnceLock<Regex> = OnceLock::new();
    let quant = QUANT.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[-_. ])(IQ[1-4]_(?:XXS|XS|NL|S|M)|TQ[12]_0|Q[2-8]_K_(?:XL|S|M|L)|Q[2-8]_K|Q[4-8]_[01]|MXFP4|NVFP4|FP8|FP16|BF16|F16|F32|INT8|INT4)(?:$|[-_. ])")
            .unwrap()
    });
    let stem = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let mut found = None;
    let mut at = 0;
    while let Some(capture) = quant.captures_at(stem, at) {
        let whole = capture.get(0).unwrap();
        found = Some(capture[1].to_ascii_uppercase());
        // the trailing separator may start the next token
        at = whole.end().saturating_sub(1).max(whole.start() + 1);
    }
    found
}

/// The format a file's name or the site's word names.
pub(crate) fn format(name: &str, site_word: Option<&str>) -> FileFormat {
    let lower = name.to_ascii_lowercase();
    match site_word.map(str::to_ascii_lowercase).as_deref() {
        Some("gguf") => return FileFormat::Gguf,
        Some("safetensor") | Some("safetensors") => return FileFormat::Safetensors,
        _ => {}
    }
    if lower.ends_with(".gguf") {
        FileFormat::Gguf
    } else if lower.ends_with(".safetensors") || lower.ends_with(".sft") {
        FileFormat::Safetensors
    } else {
        FileFormat::Other
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_becomes_plain_text() {
        let html = "<p>Use <strong>trigger</strong> &amp; enjoy</p><script>alert(1)</script><ul><li>one</li><li>two&#39;s</li></ul><br/>end&nbsp;&#x41;";
        assert_eq!(html_to_text(html).unwrap(), "Use trigger & enjoy\none\ntwo's\n\nend A");
        assert_eq!(html_to_text("<p></p>"), None);
    }

    #[test]
    fn a_readme_loses_its_front_matter_and_tags() {
        let readme = "---\ntags:\n- lora\n---\n# Title\n\n<Gallery />\n\n\n\nText";
        assert_eq!(markdown_to_text(readme).unwrap(), "# Title\n\nText");
    }

    #[test]
    fn the_quantization_is_read_from_the_name() {
        assert_eq!(quant("qwen-image-2.1-Q4_K_M.gguf").as_deref(), Some("Q4_K_M"));
        assert_eq!(quant("qwen-image-2.1-Q3_K_XL.gguf").as_deref(), Some("Q3_K_XL"));
        assert_eq!(quant("model-q8_0.gguf").as_deref(), Some("Q8_0"));
        assert_eq!(quant("flux-IQ4_XS.gguf").as_deref(), Some("IQ4_XS"));
        assert_eq!(quant("krea2_fp8_e4m3fn.safetensors").as_deref(), Some("FP8"));
        assert_eq!(quant("qwen-image-2.1-F16.gguf").as_deref(), Some("F16"));
        assert_eq!(quant("NSFW Qwen Lora.safetensors"), None);
        assert_eq!(quant("dir/Q4_K_M/model.safetensors"), None);
    }

    #[test]
    fn the_format_follows_the_site_or_the_name() {
        assert_eq!(format("x.bin", Some("SafeTensor")), FileFormat::Safetensors);
        assert_eq!(format("x.gguf", None), FileFormat::Gguf);
        assert_eq!(format("x.ckpt", Some("PickleTensor")), FileFormat::Other);
    }
}
