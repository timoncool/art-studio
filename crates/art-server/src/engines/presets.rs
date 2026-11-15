//! Presets by hardware: the card and its memory give a recommended preset, and the person applies any of them. A
//! preset is a bundle of selection slots; which model and quant a card gets is decided when a model set is
//! installed (the largest that fits), not here.

use serde::Serialize;
use std::path::Path;

pub struct Preset {
    pub id: &'static str,
    pub title: fn() -> String,
    pub subtitle: fn() -> String,
    /// The least card memory, in GB, this preset is recommended for; negative means never recommended by memory.
    pub min_vram_gb: f64,
    /// The slots of active.json the preset sets; none for "custom".
    pub keys: &'static [(&'static str, &'static str)],
}

const ON_CARD: &[(&str, &str)] = &[("local_backend", "gpu"), ("run_mode", "local")];

pub const PRESETS: &[Preset] = &[
    Preset { id: "gpu24", title: || t!("preset-art-gpu24-title"), subtitle: || t!("preset-art-card-subtitle"), min_vram_gb: 22.0, keys: ON_CARD },
    Preset { id: "gpu16", title: || t!("preset-art-gpu16-title"), subtitle: || t!("preset-art-card-subtitle"), min_vram_gb: 15.0, keys: ON_CARD },
    Preset { id: "gpu12", title: || t!("preset-art-gpu12-title"), subtitle: || t!("preset-art-card-subtitle"), min_vram_gb: 11.0, keys: ON_CARD },
    Preset { id: "gpu8", title: || t!("preset-art-gpu8-title"), subtitle: || t!("preset-art-card-subtitle"), min_vram_gb: 7.0, keys: ON_CARD },
    Preset { id: "gpu6", title: || t!("preset-art-gpu6-title"), subtitle: || t!("preset-art-small-card-subtitle"), min_vram_gb: 5.5, keys: ON_CARD },
    Preset { id: "gpu4", title: || t!("preset-art-gpu4-title"), subtitle: || t!("preset-art-small-card-subtitle"), min_vram_gb: 3.5, keys: ON_CARD },
    Preset {
        id: "vulkan",
        title: || t!("preset-art-vulkan-title"),
        subtitle: || t!("preset-art-vulkan-subtitle"),
        min_vram_gb: -1.0,
        keys: &[("local_backend", "vulkan"), ("run_mode", "local")],
    },
    Preset {
        id: "cpu",
        title: || t!("preset-art-cpu-title"),
        subtitle: || t!("preset-art-cpu-subtitle"),
        min_vram_gb: -1.0,
        keys: &[("local_backend", "cpu"), ("run_mode", "local")],
    },
    Preset {
        id: "cloud",
        title: || t!("preset-art-cloud-title"),
        subtitle: || t!("preset-art-cloud-subtitle"),
        min_vram_gb: -1.0,
        keys: &[("local_backend", "cpu"), ("run_mode", "cloud")],
    },
    Preset {
        id: "mixed",
        title: || t!("preset-art-mixed-title"),
        subtitle: || t!("preset-art-mixed-subtitle"),
        min_vram_gb: -1.0,
        keys: &[("local_backend", "auto"), ("run_mode", "mixed")],
    },
    Preset { id: "custom", title: || t!("preset-custom-title"), subtitle: || t!("preset-custom-subtitle"), min_vram_gb: -1.0, keys: &[] },
];

pub fn by_id(id: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.id == id)
}

/// The hardware and the preset recommended for it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareRecommendation {
    pub gpu_name: String,
    pub total_vram_gb: f64,
    pub total_ram_gb: f64,
    pub has_gpu: bool,
    pub recommended: &'static str,
    pub reason: String,
}

/// The preset for this computer. A card that runs a CUDA build gets the step its memory reaches; another card gets
/// Vulkan; no card gets the processor. The cloud is never recommended: it is the person's own choice.
pub fn recommend() -> HardwareRecommendation {
    let hw = crate::engines::hw::snapshot();
    let report = crate::engines::hw::gpu_report();
    let vram_gb = hw.total_vram as f64 / crate::engines::hw::GIB;
    let ram_gb = hw.total_ram as f64 / crate::engines::hw::GIB;
    let has_gpu = hw.total_vram > 0;
    let (recommended, reason) = pick(report.cuda_build.is_some(), has_gpu, vram_gb, &hw.gpu_name, crate::engines::hw::display_adapter());
    HardwareRecommendation { gpu_name: hw.gpu_name, total_vram_gb: vram_gb, total_ram_gb: ram_gb, has_gpu, recommended, reason }
}

fn pick(cuda: bool, has_gpu: bool, vram_gb: f64, gpu_name: &str, other_card: Option<String>) -> (&'static str, String) {
    if cuda && has_gpu {
        return match PRESETS.iter().filter(|p| p.min_vram_gb >= 0.0).find(|p| vram_gb >= p.min_vram_gb) {
            Some(p) => (p.id, t!("preset-reason-by-vram", gpu = gpu_name.to_string(), vram = format!("{vram_gb:.0}"), preset = (p.title)())),
            None => ("cpu", t!("preset-art-reason-low-vram", gpu = gpu_name.to_string(), vram = format!("{vram_gb:.0}"))),
        };
    }
    match other_card {
        Some(card) => ("vulkan", t!("preset-art-reason-other-card", gpu = card)),
        None => ("cpu", t!("preset-art-reason-no-card")),
    }
}

/// Writes the preset's slots into active.json and returns what it wrote; "custom" writes nothing.
pub fn apply(models_root: &Path, id: &str) -> Result<Vec<(String, String)>, String> {
    let preset = by_id(id).ok_or_else(|| t!("preset-unknown", id = id.to_string()))?;
    let mut applied = Vec::new();
    for (k, v) in preset.keys {
        crate::engines::selection::set_selection(models_root, k, v).map_err(|e| t!("common-write", what = k.to_string(), error = e.to_string()))?;
        applied.push((k.to_string(), v.to_string()));
    }
    Ok(applied)
}

/// The preset the settings are on now: one whose every slot active.json holds. Presets with the same slots (the
/// card steps) are told apart by `recommended`; settings no preset gives are "custom".
pub fn current(models_root: &Path, recommended: &str) -> &'static str {
    let sel = crate::engines::selection::load_selection(models_root);
    let holds = |p: &Preset| !p.keys.is_empty() && p.keys.iter().all(|(k, v)| sel.get(*k).and_then(serde_json::Value::as_str) == Some(*v));
    let matching: Vec<&'static str> = PRESETS.iter().filter(|&p| holds(p)).map(|p| p.id).collect();
    matching.iter().copied().find(|id| *id == recommended).or_else(|| matching.first().copied()).unwrap_or("custom")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preset_is_the_current_one_until_a_setting_changes() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(current(root.path(), "gpu24"), "custom");
        apply(root.path(), "cloud").unwrap();
        assert_eq!(current(root.path(), "gpu24"), "cloud");
        assert_eq!(crate::engines::selection::local_backend(root.path()), "cpu");
        apply(root.path(), "gpu12").unwrap();
        assert_eq!(current(root.path(), "gpu12"), "gpu12");
        assert_eq!(current(root.path(), "gpu8"), "gpu8");
        assert_eq!(current(root.path(), "vulkan"), "gpu24", "card steps share their slots; an unrelated recommendation names the first");
        crate::engines::selection::set_selection(root.path(), "run_mode", "mixed").unwrap();
        assert_eq!(current(root.path(), "gpu12"), "custom");
    }

    #[test]
    fn the_recommendation_follows_the_card_and_never_names_the_cloud() {
        let _lang = crate::i18n::test_language("en");
        assert_eq!(pick(true, true, 24.0, "RTX 4090", None).0, "gpu24");
        assert_eq!(pick(true, true, 16.0, "RTX 4080", None).0, "gpu16");
        assert_eq!(pick(true, true, 8.0, "RTX 4060", None).0, "gpu8");
        assert_eq!(pick(true, true, 6.0, "RTX 2060", None).0, "gpu6");
        assert_eq!(pick(true, true, 4.0, "GTX 1650", None).0, "gpu4");
        assert_eq!(pick(true, true, 2.0, "GT 1030", None).0, "cpu");
        assert_eq!(pick(false, false, 0.0, "", Some("AMD Radeon RX 7800 XT".into())).0, "vulkan");
        assert_eq!(pick(false, false, 0.0, "", None).0, "cpu");
    }
}
