use std::sync::OnceLock;

use crate::Preset;

/// Ready presets shipped with the engine as JSON data. Each one carries its own label cloud;
/// a person can copy it into a user preset and change labels or thresholds.
static ALL: OnceLock<Vec<Preset>> = OnceLock::new();

pub fn builtins() -> &'static [Preset] {
    ALL.get_or_init(|| {
        [
            include_str!("../../../distribution/detector/presets/builtin-style.json"),
            include_str!("../../../distribution/detector/presets/builtin-photorealism.json"),
            include_str!("../../../distribution/detector/presets/builtin-anime.json"),
            include_str!("../../../distribution/detector/presets/builtin-subject.json"),
            include_str!("../../../distribution/detector/presets/builtin-lighting.json"),
            include_str!("../../../distribution/detector/presets/builtin-palette.json"),
            include_str!("../../../distribution/detector/presets/builtin-framing.json"),
        ]
        .iter()
        .map(|text| Preset::parse(text).expect("built-in detector preset is valid"))
        .collect()
    })
    .as_slice()
}

pub fn builtin(id: &str) -> Option<Preset> {
    builtins().iter().find(|preset| preset.id == id).cloned()
}
