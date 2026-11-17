//! The processor floor of the engine's builds (rule 14 of the spec): AVX2, FMA, F16C and BMI2. Under it the
//! program opens and the engine refuses with words.

use serde::Serialize;

/// The instructions every build of the engine needs.
pub(crate) const FLOOR: &[&str] = &["avx2", "fma", "f16c", "bmi2"];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Floor {
    pub(crate) ok: bool,
    pub(crate) missing: Vec<&'static str>,
}

/// `have` says whether the processor has an instruction; `hidden` names the ones to pretend it lacks (the flag that
/// emulates an old processor for tests of the refusal).
pub(crate) fn floor_of(have: &dyn Fn(&str) -> bool, hidden: &str) -> Floor {
    let hidden: Vec<String> = hidden.split(',').map(|name| name.trim().to_ascii_lowercase()).filter(|name| !name.is_empty()).collect();
    let missing: Vec<&'static str> = FLOOR.iter().copied().filter(|name| hidden.iter().any(|h| h == name) || !have(name)).collect();
    Floor { ok: missing.is_empty(), missing }
}

#[cfg(target_arch = "x86_64")]
fn detected(name: &str) -> bool {
    match name {
        "avx2" => std::arch::is_x86_feature_detected!("avx2"),
        "fma" => std::arch::is_x86_feature_detected!("fma"),
        "f16c" => std::arch::is_x86_feature_detected!("f16c"),
        "bmi2" => std::arch::is_x86_feature_detected!("bmi2"),
        _ => false,
    }
}

/// An ARM processor has its own baseline, which the builds for it are made for: the floor is of x86.
#[cfg(not(target_arch = "x86_64"))]
fn detected(_name: &str) -> bool {
    true
}

/// The floor of this processor. `ART_STUDIO_EMULATE_NO_CPU` (a list such as `avx2,bmi2`) hides instructions from it.
pub(crate) fn floor() -> Floor {
    let hidden = std::env::var("ART_STUDIO_EMULATE_NO_CPU").unwrap_or_default();
    floor_of(&detected, &hidden)
}
