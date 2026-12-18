//! Per-recipe policy for the SDCPP context. The native backend may still select
//! a different kernel per layer. Never infer those decisions from the request.
use super::*;
use art_engine_api::{ParamKind, ParamSpec};

pub(super) const KEY: &str = "attn_type";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Attention {
    Auto,
    Flash,
    Disabled,
    Sage,
    Int8,
}

pub(super) fn cuda(backend: BackendId) -> bool {
    matches!(backend, BackendId::Cuda12 | BackendId::Cuda13)
}

pub(super) fn spec() -> ParamSpec {
    ParamSpec {
        key: KEY.into(),
        kind: extras::localized(ParamKind::Choice, [
            ("en", "CUDA attention", "Auto uses engine defaults. Changing this reloads the model. Unsupported layers may use another kernel."),
            ("ru", "Внимание CUDA", "Авто сохраняет настройки движка. Смена режима перезагружает модель. Для отдельных слоёв движок может выбрать другое ядро."),
            ("zh", "CUDA 注意力", "自动模式使用引擎默认值。更改模式会重新加载模型。不支持的层可能使用其他内核。"),
            ("es", "Atención CUDA", "Auto usa los ajustes del motor. Cambiar el modo recarga el modelo. Algunas capas pueden usar otro núcleo."),
            ("fr", "Attention CUDA", "Auto suit les réglages du moteur. Changer de mode recharge le modèle. Certaines couches peuvent utiliser un autre noyau."),
            ("pt", "Atenção CUDA", "Auto usa os padrões do mecanismo. Mudar o modo recarrega o modelo. Algumas camadas podem usar outro núcleo."),
        ]),
        min: None,
        max: None,
        step: None,
        default: json!("auto"),
        choices: ["auto", "flash", "sage", "int8", "disabled"].into_iter().map(String::from).collect(),
    }
}

impl Attention {
    pub(super) fn requested(request: &Request, backend: BackendId) -> Result<Self, EngineError> {
        let mode = match request.raw.get(KEY) {
            None | Some(Value::Null) => return Ok(Self::Auto),
            Some(value) => match value.as_str() {
                Some("auto") => return Ok(Self::Auto),
                Some("flash") => Self::Flash,
                Some("disabled") => Self::Disabled,
                Some("sage") => Self::Sage,
                Some("int8") => Self::Int8,
                _ => return Err(bad(KEY, "expected auto, flash, sage, int8 or disabled")),
            },
        };
        if !cuda(backend) || request.operation == Operation::Upscale {
            return Err(bad(KEY, "explicit attention requires CUDA diffusion"));
        }
        Ok(mode)
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Flash => "flash",
            Self::Disabled => "disabled",
            Self::Sage => "sage",
            Self::Int8 => "int8",
        }
    }

    pub(super) fn configure(
        self,
        mut write: impl FnMut(&str, &str) -> Result<(), EngineError>,
    ) -> Result<(), EngineError> {
        // Older libraries only have flash_attn_mode. An explicit choice must
        // fail on an unknown key, not silently repeat the baseline.
        match self {
            Self::Auto => write("flash_attn_mode", "auto"),
            Self::Flash => write(KEY, "flash"),
            Self::Disabled => write(KEY, "off"),
            Self::Sage => write(KEY, "auto,diffusion=sage"),
            Self::Int8 => write(KEY, "auto,diffusion=int8"),
        }
    }
}

pub(super) fn reported(line: &str) -> Option<&'static str> {
    if line.starts_with("Using SageAttention in the diffusion model;") {
        Some("sage")
    } else if line.starts_with("Using INT8 attention in the diffusion model;") {
        Some("int8")
    } else {
        None
    }
}

pub(super) fn cuda_device(lines: &[String]) -> bool {
    lines.iter().any(|line| {
        let device = line.split_whitespace().next().unwrap_or_default();
        device.strip_prefix("CUDA").is_some_and(|index| !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()))
    })
}

/// The worker's parent remembers the loaded set even when a run returns an error.
/// Keep its recipe, never the old handle, if the replacement fails.
pub(super) fn ensure<T>(
    active: &mut Option<(Attention, T)>,
    requested: Attention,
    create: impl FnOnce() -> Result<T, EngineError>,
) -> Result<(), EngineError> {
    if active.as_ref().is_some_and(|(current, _)| *current == requested) {
        return Ok(());
    }
    *active = None;
    *active = Some((requested, create()?));
    Ok(())
}

#[cfg(test)]
#[path = "attention_regressions.rs"]
mod tests;
