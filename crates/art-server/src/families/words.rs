//! The words of the catalogue in the language of the window. Names of models and files are the document's own;
//! everything else a person reads is said here by a stable code.

use super::doc::PartRole;

pub(crate) fn role(role: PartRole) -> String {
    match role {
        PartRole::Diffusion => t!("families-role-diffusion"),
        PartRole::UncondDiffusion => t!("families-role-uncond-diffusion"),
        PartRole::TextEncoder => t!("families-role-text-encoder"),
        PartRole::Projector => t!("families-role-projector"),
        PartRole::Vae => t!("families-role-vae"),
        PartRole::PreviewDecoder => t!("families-role-preview-decoder"),
        PartRole::Connector => t!("families-role-connector"),
        PartRole::Tokenizer => t!("families-role-tokenizer"),
        PartRole::Lora => t!("families-role-lora"),
        PartRole::Detector => t!("families-role-detector"),
    }
}

/// What a download of the catalogue is for: its role and the models that use it.
pub(crate) fn purpose(part: PartRole, models: &[&str]) -> String {
    if part == PartRole::Detector {
        return t!("families-purpose-detector");
    }
    t!("families-purpose", role = role(part), models = models.join(", "))
}

/// A file's name for a person. The document gives a model's own name and the quantization; what kind of part
/// it is, is said in the window's language. A model itself is called by its name alone.
pub(crate) fn title(part: PartRole, name: &str) -> String {
    match part {
        PartRole::Diffusion => name.to_string(),
        _ => t!("families-part-name", role = role(part), name = name.to_string()),
    }
}

/// "FLUX.3 Image Klein needs a file: VAE".
pub(crate) fn needs(model: &str, part: PartRole) -> String {
    t!("families-needs-part", model = model.to_string(), part = role(part))
}

/// Why a quantization is the one chosen for the card.
pub(crate) fn pick(reason: &str) -> String {
    match reason {
        "installed" => t!("families-pick-installed"),
        "chosen" => t!("families-pick-chosen"),
        "largest_that_fits" => t!("families-pick-largest-that-fits"),
        "largest_with_swap" => t!("families-pick-largest-with-swap"),
        "smallest_with_offload" => t!("families-pick-smallest-with-offload"),
        "smallest_nothing_fits" => t!("families-pick-smallest-nothing-fits"),
        _ => t!("families-pick-smallest-no-card"),
    }
}

/// What a set is for.
pub(crate) fn set_role(role: &str) -> String {
    match role {
        "main" => t!("families-set-main"),
        "light" => t!("families-set-light"),
        "top" => t!("families-set-top"),
        "text" => t!("families-set-text"),
        "composition" => t!("families-set-composition"),
        "photo" => t!("families-set-photo"),
        _ => t!("families-set-other"),
    }
}

/// A weight format in plain words: how much memory it takes and how fast it is.
pub(crate) fn format(id: &str) -> String {
    match id {
        "fp8" => t!("families-format-fp8"),
        "q8" => t!("families-format-q8"),
        "q5" => t!("families-format-q5"),
        "q4" => t!("families-format-q4"),
        _ => t!("families-format-full"),
    }
}

pub(crate) const FORMATS: [&str; 5] = ["full", "fp8", "q8", "q5", "q4"];

pub(crate) fn lora_any_format() -> String {
    t!("families-format-lora")
}

/// Why a file or a family works, installs without running, or is not supported.
pub(crate) fn state(reason: &str, name: &str) -> String {
    match reason {
        "works" => t!("families-state-works"),
        "family_not_enabled" => t!("families-state-family-not-enabled", family = name.to_string()),
        "needs_program_update" => t!("families-state-needs-program-update", family = name.to_string()),
        "needs_engine_update" => t!("families-state-needs-engine-update", family = name.to_string()),
        "no_set" => t!("families-state-no-set", family = name.to_string()),
        "lora_not_enabled" => t!("families-state-lora-not-enabled", family = name.to_string()),
        "check_on_load" => t!("families-state-check-on-load"),
        "own_files_not_used" => t!("families-state-own-files-not-used"),
        "multipart_gguf" => t!("families-state-multipart-gguf"),
        "format" => t!("families-state-format", file = name.to_string()),
        _ => t!("families-state-no-recipe"),
    }
}
