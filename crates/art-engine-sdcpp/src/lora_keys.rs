//! Whether a LoRA file's tensor names are ones the engine can place on a model of the program. The engine
//! (`convert_tensor_name` of the fork's `name_conversion.cpp`) maps a fixed set of key styles; a file whose keys
//! match none loads without an error and changes nothing. This reads the header of the file and says so before the
//! run. The engine's own count of applied tensors, read after the run, is the final word: this is the first gate.

use std::io::Read;
use std::path::Path;

use art_engine_api::EngineError;
use serde_json::{Map, Value};

/// No header of a real file comes near it; the same limit the program's asset scan uses.
const MOST_HEADER: u64 = 64 * 1024 * 1024;

/// What a key's suffix says about the tensor: the engine's `lora_suffix_map`.
const SUFFIXES: &[&str] = &[
    ".lora_down.weight", ".lora_mid.weight", ".lora_up.weight", ".lora.down.weight", ".lora.mid.weight", ".lora.up.weight",
    "_lora.down.weight", "_lora.mid.weight", "_lora.up.weight", ".lora_A.weight", ".lora_B.weight", ".lora_A.default.weight",
    ".lora_B.default.weight", ".lora_A", ".lora_B", ".lora_linear", ".alpha", ".scale", ".diff", ".diff_b", ".hada_w1_a",
    ".hada_w1_b", ".hada_w2_a", ".hada_w2_b", ".hada_t1", ".hada_t2", ".lokr_w1", ".lokr_w1_a", ".lokr_w1_b", ".lokr_w2",
    ".lokr_w2_a", ".lokr_w2_b",
];

/// Names that only a UNet (Stable Diffusion 1 and XL) has; every family of the program is a transformer.
const UNET_TOKENS: &[&str] = &["down_blocks", "up_blocks", "mid_block", "input_blocks", "output_blocks", "middle_block", "conv_in", "conv_out", "time_embedding"];

#[derive(Debug, PartialEq, Eq)]
enum Place {
    Diffusion,
    TextEncoder,
    Other,
}

fn place_of(key: &str) -> Option<(Place, &str)> {
    let suffix = SUFFIXES.iter().find(|suffix| key.ends_with(**suffix))?;
    let (rest, lycoris) = if let Some(rest) = key.strip_prefix("lora.") {
        (rest, false)
    } else if let Some(rest) = key.strip_prefix("lora_") {
        (rest, false)
    } else if let Some(rest) = key.strip_prefix("lycoris_") {
        (rest, true)
    } else if let Some(rest) = key.strip_prefix("lycoris.") {
        (rest, false)
    } else {
        (key, false)
    };
    let base = rest.get(..rest.len().checked_sub(suffix.len())?)?;
    let underline = !lycoris && ["unet_", "te_", "te1_", "te2_", "te3_", "vae_"].iter().any(|prefix| base.starts_with(prefix));
    let place = if underline || lycoris {
        match () {
            _ if base.starts_with("unet_") || base.starts_with("diffusion_model_") || (lycoris && base.starts_with("transformer_")) => Place::Diffusion,
            _ if ["te_", "te1_", "te2_", "te3_"].iter().any(|prefix| base.starts_with(prefix)) => Place::TextEncoder,
            _ => Place::Other,
        }
    } else if ["transformer_blocks", "single_transformer_blocks", "token_refiner", "diffusion_model.", "model.diffusion_model.", "unet.", "transformer."].iter().any(|prefix| base.starts_with(prefix)) {
        Place::Diffusion
    } else if ["text_encoders.", "text_encoder.", "te.", "te1.", "te2.", "te3.", "clip_l.", "clip_g.", "conditioner."].iter().any(|prefix| base.starts_with(prefix)) {
        Place::TextEncoder
    } else {
        Place::Other
    };
    Some((place, base))
}

/// `Ok` when at least one key is a LoRA tensor the engine places on a transformer or its text encoder and none is
/// a UNet's; else what is wrong, in the engine's own terms.
pub(crate) fn classify<'a>(names: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let (mut recognised, mut placed, mut unet) = (0usize, 0usize, false);
    let mut first_unplaced: Option<&str> = None;
    for name in names {
        let Some((place, base)) = place_of(name) else { continue };
        recognised += 1;
        if UNET_TOKENS.iter().any(|token| base.contains(token)) {
            unet = true;
        } else if place == Place::Other {
            first_unplaced.get_or_insert(name);
        } else {
            placed += 1;
        }
    }
    match () {
        _ if recognised == 0 => Err("no key has the ending of a LoRA tensor (lora_A / lora_B, lora_down / lora_up, alpha, diff, hada, lokr)".into()),
        _ if unet => Err("the keys are those of a UNet model (Stable Diffusion 1 or XL), the family is a transformer".into()),
        _ if placed == 0 => Err(format!("no key starts with a name the engine places on this family (diffusion_model., transformer., unet., lora_unet_ or a text encoder's); the first is {}", first_unplaced.unwrap_or("none"))),
        _ => Ok(()),
    }
}

fn header_names(path: &Path) -> Result<Option<Map<String, Value>>, EngineError> {
    let unreadable = |detail: String| EngineError::UnreadableFile { path: path.display().to_string(), detail };
    let mut file = std::fs::File::open(path).map_err(|error| unreadable(error.to_string()))?;
    let mut head = [0u8; 8];
    if file.read_exact(&mut head).is_err() {
        return Ok(None);
    }
    let length = u64::from_le_bytes(head);
    if length > MOST_HEADER {
        return Ok(None);
    }
    let mut json = vec![0u8; length as usize];
    if file.read_exact(&mut json).is_err() {
        return Ok(None);
    }
    Ok(serde_json::from_slice(&json).ok())
}

/// Reads the header of a safetensors LoRA and refuses a file the engine could not place. A file that is not
/// safetensors (a GGUF LoRA) is not read here: the engine's count after the run says whether it applied.
pub(crate) fn check(path: &Path, family: &str) -> Result<(), EngineError> {
    #[cfg(test)]
    if tests::OFF.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(());
    }
    let Some(header) = header_names(path)? else { return Ok(()) };
    classify(header.keys().map(String::as_str).filter(|name| *name != "__metadata__"))
        .map_err(|detail| EngineError::LoraNotMatching { path: path.display().to_string(), family: family.to_string(), detail })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Lets a real-engine test put a file the first gate refuses through to the engine, to see what it counts.
    pub(crate) static OFF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    fn verdict(names: &[&str]) -> Result<(), String> {
        classify(names.iter().copied())
    }

    #[test]
    fn a_diffusers_lora_of_a_transformer_is_placed() {
        assert!(verdict(&["transformer.transformer_blocks.0.attn.to_q.lora_A.weight", "transformer.transformer_blocks.0.attn.to_q.lora_B.weight"]).is_ok());
        assert!(verdict(&["transformer_blocks.0.attn.to_q.lora_A.weight"]).is_ok());
        assert!(verdict(&["transformer.single_transformer_blocks.3.attn.to_qkv_mlp_proj.lora_B.weight"]).is_ok());
    }

    #[test]
    fn a_comfyui_and_a_kohya_lora_of_a_transformer_are_placed() {
        assert!(verdict(&["diffusion_model.double_blocks.0.img_attn.qkv.lora_down.weight", "diffusion_model.double_blocks.0.img_attn.qkv.alpha"]).is_ok());
        assert!(verdict(&["lora_unet_double_blocks_0_img_attn_qkv.lora_down.weight", "lora_unet_double_blocks_0_img_attn_qkv.alpha"]).is_ok());
        assert!(verdict(&["lora_te_text_model_encoder_layers_0_self_attn_q_proj.lora_up.weight"]).is_ok());
    }

    #[test]
    fn a_unet_lora_is_refused_on_a_transformer_family() {
        let refused = verdict(&["lora_unet_down_blocks_0_attentions_0_proj_in.lora_down.weight", "lora_unet_down_blocks_0_attentions_0_proj_in.alpha"]).unwrap_err();
        assert!(refused.contains("UNet"), "{refused}");
    }

    #[test]
    fn a_file_whose_keys_have_no_place_or_no_lora_ending_is_refused() {
        assert!(verdict(&["base_model.model.transformer_blocks.0.attn.to_q.lora_A.weight"]).unwrap_err().contains("base_model.model"));
        assert!(verdict(&["transformer_blocks.0.attn.to_q.weight", "final_layer.bias"]).unwrap_err().contains("ending of a LoRA tensor"));
        assert!(verdict(&[]).is_err());
    }

    #[test]
    fn a_header_on_disk_is_read_and_a_missing_or_foreign_file_is_told_apart() {
        let folder = std::env::temp_dir().join(format!("art-lora-keys-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let write = |name: &str, header: &str| {
            let path = folder.join(name);
            let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
            bytes.extend_from_slice(header.as_bytes());
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let good = write("good.safetensors", r#"{"__metadata__":{"a":"b"},"transformer.transformer_blocks.0.attn.to_q.lora_A.weight":{"dtype":"F16","shape":[4,4],"data_offsets":[0,32]}}"#);
        assert!(check(&good, "flux3-klein").is_ok());
        let sdxl = write("sdxl.safetensors", r#"{"lora_unet_down_blocks_0_attentions_0_proj_in.lora_down.weight":{"dtype":"F16","shape":[4,4],"data_offsets":[0,32]}}"#);
        let refused = check(&sdxl, "flux3-klein").unwrap_err();
        assert_eq!(refused.code(), "lora_not_matching");
        assert!(matches!(refused, EngineError::LoraNotMatching { family, .. } if family == "flux3-klein"));
        let gguf = folder.join("a.gguf");
        std::fs::write(&gguf, b"GGUF\xff\xff\xff\xff\xff\xff\xff\xff").unwrap();
        assert!(check(&gguf, "flux3-klein").is_ok(), "a file that is not safetensors is left to the engine's count");
        assert_eq!(check(&folder.join("none.safetensors"), "flux3-klein").unwrap_err().code(), "unreadable_file");
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
