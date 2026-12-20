//! Krea 2 Turbo's style-reference path (not Identity Edit or img2img).
//! SDCPP binds ref_images to Qwen3-VL media and clean VAE latents at timestep
//! zero. The matching Ostris LoRA is a per-generation option, not a model path.
use super::bad;
use art_engine_api::{EngineError, Lora, Request};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub(super) const STYLE: &str = "krea_style_lora";

fn same_file(a: &Path, b: &Path) -> bool {
    if a == b { return true; }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b || (cfg!(windows) && a.as_os_str().eq_ignore_ascii_case(b.as_os_str())),
        _ => false,
    }
}

/// Plan and execute must agree. Never activate an adapter from a previous
/// request, or silently turn a missing reference dependency into txt2img.
pub(super) fn effective_loras<'a>(
    request: &'a Request, files: &BTreeMap<String, PathBuf>,
) -> Result<Cow<'a, [Lora]>, EngineError> {
    if request.family != "krea2-turbo" || request.references.is_empty() {
        return Ok(Cow::Borrowed(&request.loras));
    }
    let required = |slot: &str| {
        let path = files.get(slot).ok_or_else(|| bad("references", format!("Krea 2 Turbo style references require {slot}")))?;
        if !path.is_file() {
            return Err(EngineError::MissingFile { path: path.display().to_string() });
        }
        Ok(path)
    };
    required("llm_vision")?;
    let style = required(STYLE)?;
    let mut stack = Vec::with_capacity(request.loras.len() + 1);
    let mut manual = false;
    for item in &request.loras {
        if same_file(&item.path, style) {
            if manual { continue; }
            if !item.weight.is_finite() || item.weight == 0.0 {
                return Err(bad("loras", "Krea style references require an active style LoRA"));
            }
            manual = true;
        } else if item.path.file_name().zip(style.file_name()).is_some_and(|(a, b)| a.eq_ignore_ascii_case(b)) {
            // SDCPP attribution matches file names. A second file with the
            // same name could mask a zero applied-tensor count for this one.
            return Err(bad("loras", "ambiguous Krea style LoRA file name"));
        }
        stack.push(item.clone());
    }
    if !manual {
        stack.push(Lora { path: style.clone(), weight: 1.0 });
    }
    Ok(Cow::Owned(stack))
}

#[cfg(test)]
mod tests {
    use super::*;
    use art_engine_api::{Operation, Pixels, Reference};

    fn request() -> Request {
        let mut request = Request::new("krea2-turbo", Operation::Create, "a lake", 1024, 1024, 8, 1);
        request.references.push(Reference { image: Pixels::filled(256, 256, 3, 70), weight: 1.0 });
        request
    }

    // Existing files stand in for installed components. No DLL or weights required.
    fn installed() -> BTreeMap<String, PathBuf> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        BTreeMap::from([
            ("llm_vision".to_owned(), root.join("Cargo.toml")),
            (STYLE.to_owned(), root.join("src/krea.rs")),
        ])
    }

    #[test]
    fn style_is_per_request_and_manual_weight_wins_without_duplicates() {
        let files = installed();
        let mut request = request();
        let other = Lora { path: "other.safetensors".into(), weight: 0.7 };
        request.loras.push(other.clone());
        let mut style = Lora { path: files[STYLE].clone(), weight: 1.0 };
        assert_eq!(&*effective_loras(&request, &files).unwrap(), &[other.clone(), style.clone()]);
        request.references.clear();
        assert_eq!(&*effective_loras(&request, &files).unwrap(), std::slice::from_ref(&other));
        request.references.push(Reference { image: Pixels::filled(256, 256, 3, 20), weight: 1.0 });
        style.weight = 0.65;
        request.loras.extend([style.clone(), style.clone()]);
        assert_eq!(&*effective_loras(&request, &files).unwrap(), &[other, style]);
        request.loras[1].weight = 0.0;
        assert!(effective_loras(&request, &files).is_err());
    }

    #[test]
    fn missing_style_component_never_silently_falls_back_to_plain_generation() {
        let mut files = installed();
        let mut request = request();
        files.insert(STYLE.to_owned(), files[STYLE].with_extension("missing"));
        assert!(matches!(effective_loras(&request, &files), Err(EngineError::MissingFile { .. })));
        request.family = "flux3-klein".into();
        assert!(effective_loras(&request, &files).unwrap().is_empty());
    }
}
