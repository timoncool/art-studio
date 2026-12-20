//! The memory rules a person sets: how far the weights may leave the card, how much of the card stays free,
//! a limit that makes the card behave as a smaller one, when an idle model leaves, and which weights are taken.
//! They live in the slots of `active.json` and are read at every plan and every run.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::selection;

const MIB: u64 = 1 << 20;

/// 1.5 GiB for the screen and other programs, 0.5 GiB for the engine's peaks.
pub(crate) const DEFAULT_RESERVE: u64 = 2048 * MIB;
pub(crate) const RESERVE_MB: std::ops::RangeInclusive<u64> = 512..=16_384;
pub(crate) const LIMIT_MB: std::ops::RangeInclusive<u64> = 1024..=1_048_576;
pub(crate) const DEFAULT_IDLE: Duration = Duration::ZERO;
pub(crate) const IDLE_SECONDS: std::ops::RangeInclusive<u64> = 60..=86_400;
/// Free memory of the computer a card that shares it must leave to everything else.
pub(crate) const SHARED_RAM_RESERVE: u64 = 4096 * MIB;

/// How far the weights of a model may leave the card. Each mode allows what the one before it allows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Mode {
    /// The whole model on the card, or the launch stops and offers the ways out.
    Auto,
    /// What the card does not hold is kept in the computer's memory and fed to the card in parts.
    #[default]
    Ram,
    /// And what the computer's memory does not hold is read from the disk as it is needed.
    Disk,
}

impl Mode {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Mode::Auto => "auto",
            Mode::Ram => "ram",
            Mode::Disk => "disk",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "auto" => Some(Mode::Auto),
            "ram" => Some(Mode::Ram),
            "disk" => Some(Mode::Disk),
            _ => None,
        }
    }
}

/// Which weights of a model a person wants: the quantization chosen for the card, or the full weights with
/// the part the card does not hold fed to it while the picture is computed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Weights {
    #[default]
    Quant,
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Rules {
    pub(crate) mode: Mode,
    /// Left free on the card.
    pub(crate) reserve_bytes: u64,
    #[serde(skip)]
    pub(crate) automatic_reserve: bool,
    /// The card counts as one of this size; None is the card as it is.
    pub(crate) limit_bytes: Option<u64>,
    /// A model nothing has used for this long leaves the memory; None keeps it until the program ends.
    #[serde(serialize_with = "seconds")]
    pub(crate) idle: Option<Duration>,
    /// The loaded model is never unloaded for being idle.
    pub(crate) pin: bool,
    pub(crate) weights: Weights,
}

fn seconds<S: serde::Serializer>(idle: &Option<Duration>, to: S) -> Result<S::Ok, S::Error> {
    match idle {
        Some(idle) => to.serialize_some(&idle.as_secs()),
        None => to.serialize_none(),
    }
}

impl Rules {
    /// Manual limits and "ask before offloading" are explicit user choices.
    pub(crate) fn native_placement(&self) -> bool {
        self.mode == Mode::Ram && self.limit_bytes.is_none() && self.automatic_reserve
    }
}

impl Default for Rules {
    fn default() -> Self {
        Rules { mode: Mode::Ram, reserve_bytes: DEFAULT_RESERVE, automatic_reserve: true, limit_bytes: None, idle: Some(DEFAULT_IDLE), pin: false, weights: Weights::Quant }
    }
}

/// The slots of the memory rules, for the allow-list of `POST /engine/select`.
pub(crate) fn is_key(key: &str) -> bool {
    matches!(key, "memory_mode" | "vram_reserve_mb" | "vram_limit_mb" | "idle_unload_seconds" | "pin_model" | "weights")
}

/// Whether `value` is one the slot takes; None for a key that is not a memory rule.
pub(crate) fn is_value(key: &str, value: &str) -> Option<bool> {
    let number = |range: &std::ops::RangeInclusive<u64>| value.parse::<u64>().is_ok_and(|number| number == 0 || range.contains(&number));
    Some(match key {
        "memory_mode" => Mode::parse(value).is_some(),
        "vram_reserve_mb" => value.parse::<u64>().is_ok_and(|megabytes| RESERVE_MB.contains(&megabytes)),
        "vram_limit_mb" => number(&LIMIT_MB),
        "idle_unload_seconds" => value == "queue" || number(&IDLE_SECONDS),
        "pin_model" => matches!(value, "on" | "off"),
        "weights" => matches!(value, "quant" | "full"),
        _ => return None,
    })
}

/// The rules of a selection. A slot that is empty takes its default; a slot that holds what the route would
/// have refused (a file edited by hand) takes its default too and says so in the log.
pub(crate) fn of(selection: &Value) -> Rules {
    let slot = |key: &str| -> Option<&str> {
        let value = selection.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty())?;
        if is_value(key, value) == Some(true) {
            Some(value)
        } else {
            tracing::error!("[ERROR] {key} = {value:?} in active.json is not a value the setting takes; its default is used");
            None
        }
    };
    let megabytes = |key: &str| slot(key).and_then(|value| value.parse::<u64>().ok());
    let defaults = Rules::default();
    Rules {
        mode: slot("memory_mode").and_then(Mode::parse).unwrap_or(defaults.mode),
        automatic_reserve: megabytes("vram_reserve_mb").is_none(),
        reserve_bytes: megabytes("vram_reserve_mb").map_or(defaults.reserve_bytes, |megabytes| megabytes * MIB),
        limit_bytes: megabytes("vram_limit_mb").filter(|megabytes| *megabytes > 0).map(|megabytes| megabytes * MIB),
        idle: match megabytes("idle_unload_seconds") {
            None => defaults.idle,
            Some(0) => None,
            Some(seconds) => Some(Duration::from_secs(seconds)),
        },
        pin: slot("pin_model") == Some("on"),
        weights: if slot("weights") == Some("full") { Weights::Full } else { Weights::Quant },
    }
}

pub(crate) fn load(models_root: &Path) -> Rules {
    of(&selection::load_selection(models_root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_placement_preserves_manual_controls() {
        assert!(of(&json!({})).native_placement());
        assert!(of(&json!({"memory_mode":"ram","vram_limit_mb":"0"})).native_placement());
        for setting in [json!({"memory_mode":"auto"}), json!({"vram_limit_mb":"8192"}), json!({"vram_reserve_mb":"2048"})] {
            assert!(!of(&setting).native_placement(), "{setting}");
        }
    }

    #[test]
    fn an_empty_selection_is_the_spec_s_defaults() {
        let rules = of(&json!({}));
        assert_eq!(rules, Rules::default());
        assert_eq!(rules.reserve_bytes, 2 << 30, "free memory minus 2 GiB");
        assert_eq!(rules.idle, Some(Duration::ZERO));
        assert_eq!(is_value("idle_unload_seconds", "queue"), Some(true));
        assert_eq!(of(&json!({ "idle_unload_seconds": "queue" })).idle, Some(Duration::ZERO));
        assert_eq!(of(&json!({ "idle_unload_seconds": "600" })).idle, Some(Duration::from_secs(600)));
        assert_eq!(rules.mode, Mode::Ram);
        assert_eq!(of(&json!({"memory_mode": "auto"})).mode, Mode::Auto);
    }

    #[test]
    fn the_slots_set_every_rule() {
        let rules = of(&json!({
            "memory_mode": "ram", "vram_reserve_mb": "1024", "vram_limit_mb": "8192",
            "idle_unload_seconds": "120", "pin_model": "on", "weights": "full"
        }));
        assert_eq!(
            rules,
            Rules { mode: Mode::Ram, reserve_bytes: 1 << 30, automatic_reserve: false, limit_bytes: Some(8 << 30), idle: Some(Duration::from_secs(120)), pin: true, weights: Weights::Full }
        );
    }

    #[test]
    fn zero_turns_the_limit_and_the_idle_unload_off() {
        let rules = of(&json!({ "vram_limit_mb": "0", "idle_unload_seconds": "0" }));
        assert_eq!((rules.limit_bytes, rules.idle), (None, None));
    }

    #[test]
    fn a_value_out_of_range_is_refused_and_never_applied() {
        assert_eq!(is_value("vram_reserve_mb", "100"), Some(false));
        assert_eq!(is_value("vram_reserve_mb", "0"), Some(false), "the reserve cannot be switched off");
        assert_eq!(is_value("vram_limit_mb", "512"), Some(false));
        assert_eq!(is_value("idle_unload_seconds", "30"), Some(false));
        assert_eq!(is_value("memory_mode", "fast"), Some(false));
        assert_eq!(is_value("stall_seconds", "600"), None);
        let rules = of(&json!({ "vram_reserve_mb": "100", "memory_mode": "fast" }));
        assert_eq!(rules, Rules::default());
    }

    #[test]
    fn each_mode_allows_what_the_one_before_allows() {
        assert!(Mode::Auto < Mode::Ram && Mode::Ram < Mode::Disk);
    }
}
