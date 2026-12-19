//! The window's words for what the library crates report. Their errors and progress events carry a stable
//! code and its arguments and speak English in `Display` (for logs); here each becomes a message of the
//! catalogues in the language the window shows.

use dub_llm::LlmError;

/// A report of a library crate as the window reads it, in the window's language.
pub trait Localize {
    fn localize(&self) -> String;
}

fn shown(path: &std::path::Path) -> String {
    path.display().to_string()
}

fn file_name_of(path: &str) -> String {
    std::path::Path::new(path).file_name().map_or_else(|| path.to_string(), |name| name.to_string_lossy().into_owned())
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / (1u64 << 30) as f64)
}

impl Localize for art_engine_api::EngineError {
    fn localize(&self) -> String {
        use art_engine_api::EngineError;
        match self {
            EngineError::Unsupported { feature, .. } => t!("engine-unsupported", feature = feature.clone()),
            EngineError::UnknownFamily { family } => t!("engine-unknown-family", family = family.clone()),
            EngineError::GeometryRefused { requested, alternative, .. } => t!(
                "engine-geometry-refused",
                width = requested.width.to_string(),
                height = requested.height.to_string(),
                alt_width = alternative.width.to_string(),
                alt_height = alternative.height.to_string()
            ),
            EngineError::BadRequest { field, detail } => t!("engine-bad-request", field = field.clone(), detail = detail.clone()),
            EngineError::OutOfRange { field, max: Some(max), .. } if field == "source.strength" => {
                t!("engine-strength-above-max", max = format!("{}", (max * 100.0).round()))
            }
            EngineError::OutOfRange { field, min, max } => {
                let bound = |value: &Option<f64>| value.map(|value| value.to_string()).unwrap_or_default();
                let range = match (min, max) {
                    (Some(_), Some(_)) => "both",
                    (None, Some(_)) => "max",
                    _ => "min",
                };
                t!("engine-out-of-range", field = field.clone(), min = bound(min), max = bound(max), range = range)
            }
            EngineError::NotLoaded => t!("engine-not-loaded"),
            EngineError::MissingFile { path } => t!("engine-missing-file", path = path.clone()),
            EngineError::UnreadableFile { path, detail } => t!("engine-unreadable-file", path = path.clone(), detail = detail.clone()),
            EngineError::OutOfMemory { needed_bytes, budget_bytes } => {
                t!("engine-out-of-memory", needed = gigabytes(*needed_bytes), budget = gigabytes(*budget_bytes))
            }
            EngineError::Cancelled => crate::jobs::CANCELLED.to_string(),
            EngineError::Unavailable { code, detail } if code == crate::models::LOCAL_ENCODER_CHANGED => {
                t!("engine-local-encoder-changed", name = file_name_of(detail))
            },
            EngineError::Unavailable { code, detail } if code == crate::models::LOCAL_ENCODER_UNTRUSTED => {
                t!("engine-local-encoder-untrusted", name = file_name_of(detail))
            },
            EngineError::Unavailable { code, detail } => match crate::engines::failures::explain_engine(code, detail, crate::engines::failures::Distro::this_system()) {
                Some(explained) => explained.text,
                None => t!("engine-unavailable", detail = format!("{code}: {detail}")),
            },
            EngineError::LoraNotMatching { path, family, .. } => t!("create-lora-not-matching", name = file_name_of(path), family = family.clone()),
            EngineError::LoraNotApplied { path } => t!("create-lora-not-applied", name = file_name_of(path)),
            EngineError::Backend { code, .. } if code == "safety_filter_blocked" => t!("engine-safety-filter-blocked"),
            EngineError::Backend { code, detail } if code == "device_lost" => t!("engine-device-lost", detail = detail.clone()),
            EngineError::Backend { code, detail } if code == "hires_not_applied" => t!("engine-hires-not-applied", detail = detail.clone()),
            EngineError::Backend { code, detail } if code == "upscale_unchanged" => t!("engine-upscale-unchanged", detail = detail.clone()),
            EngineError::Backend { code, detail } => match crate::engines::failures::explain_engine(code, detail, crate::engines::failures::Distro::this_system()) {
                Some(explained) => explained.text,
                None => t!("engine-failed", detail = format!("{code}: {detail}")),
            },
        }
    }
}

impl Localize for crate::library::LibraryError {
    fn localize(&self) -> String {
        use crate::library::LibraryError;
        match self {
            LibraryError::NotFound(id) => t!("library-work-not-found", id = id.clone()),
            LibraryError::FileMissing(file) => t!("library-work-file-missing", file = file.clone()),
            LibraryError::Io(detail) | LibraryError::Index(detail) | LibraryError::Image(detail) => t!("library-failed", detail = detail.clone()),
            LibraryError::NotPicture(_) => t!("library-not-picture"),
        }
    }
}

impl Localize for crate::catalog::CatalogError {
    fn localize(&self) -> String {
        use crate::catalog::{source_name, CatalogError};
        let site = |source: &str| source_name(source).to_string();
        match self {
            CatalogError::RateLimited { host, retry_after_seconds } => t!("catalog-rate-limited", host = host.clone(), seconds = *retry_after_seconds),
            CatalogError::Unreachable { host, .. } => t!("catalog-unreachable", host = host.clone()),
            CatalogError::NotFound { source, id } => t!("catalog-not-found", site = site(source), id = id.clone()),
            CatalogError::KeyRequired { source } => t!("catalog-key-required", site = site(source)),
            CatalogError::KeyRefused { source } => t!("catalog-key-refused", site = site(source)),
            CatalogError::Gated { url } => t!("catalog-gated", url = url.clone()),
            CatalogError::BadResponse { source, detail } => t!("catalog-bad-response", site = site(source), detail = detail.clone()),
            CatalogError::UnsupportedSort { source, sort } => t!("catalog-unsupported-sort", site = site(source), sort = sort.clone()),
            CatalogError::UnsupportedFilter { source, filter } => t!("catalog-unsupported-filter", site = site(source), filter = filter.clone()),
            CatalogError::BadQuery { field, detail } => t!("catalog-bad-query", field = field.clone(), detail = detail.clone()),
            CatalogError::UnknownSource { source } => t!("catalog-unknown-source", site = source.clone()),
            CatalogError::EnvironmentKey { source, variable } => t!("catalog-environment-key", site = site(source), variable = variable.clone()),
            CatalogError::KeyStore { detail } => t!("catalog-key-store-failed", detail = detail.clone()),
        }
    }
}


impl Localize for crate::assets::AssetError {
    fn localize(&self) -> String {
        use crate::assets::AssetError;
        match self {
            AssetError::NotFound(id) => t!("assets-not-found", id = id.clone()),
            AssetError::NoPicture { .. } => t!("assets-no-picture"),
            AssetError::Unverified { file, missing } => t!("assets-unverified", file = file.clone(), missing = missing.join(", ")),
            AssetError::NotSafetensors(detail) => t!("assets-not-safetensors", detail = detail.clone()),
            AssetError::HeaderTooLarge { header_bytes } => t!("assets-header-too-large", megabytes = header_bytes >> 20),
            AssetError::Io(detail) => t!("assets-failed", detail = detail.clone()),
            AssetError::Bin(detail) => t!("assets-bin-failed", detail = detail.clone()),
        }
    }
}

impl Localize for LlmError {
    fn localize(&self) -> String {
        match self {
            LlmError::Spawn(error) => t!("llm-spawn-failed", error = error.clone()),
            LlmError::BinaryMissing(path) => t!("llm-llama-server-missing", path = shown(path)),
            LlmError::ModelMissing(path) => t!("llm-gguf-missing", path = shown(path)),
            LlmError::LogFile { path, error } => t!("llm-log-file", path = shown(path), error = error.clone()),
            LlmError::ExitedEarly { status, stderr } => t!("llm-exited-early", status = status.clone(), stderr = stderr.clone()),
            LlmError::NotReady { secs, port, stderr } => t!("llm-not-ready", secs = *secs, port = *port, stderr = stderr.clone()),
            LlmError::NoGpuDevice { detail } => t!("llm-no-gpu-device", detail = detail.clone()),
            LlmError::Http(error) => t!("llm-http", error = error.clone()),
            LlmError::Api(error) => t!("llm-api", error = error.clone()),
            LlmError::Unreachable { host, error } => t!("llm-unreachable", host = host.clone(), error = error.clone()),
            LlmError::Rejected { status, body, .. } => t!("llm-rejected", status = status.clone(), body = body.clone()),
            LlmError::EmptyAnswer { model, finish_reason } if finish_reason.is_empty() => t!("llm-empty-answer", model = model.clone()),
            LlmError::EmptyAnswer { model, finish_reason } => {
                t!("llm-empty-answer-reason", model = model.clone(), reason = finish_reason.clone())
            }
            LlmError::CutShort { model, max_tokens } => t!("llm-cut-short", model = model.clone(), max_tokens = *max_tokens),
            LlmError::PromptCut { read, chars } => t!("llm-prompt-cut", read = *read, chars = *chars),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Localize;

    #[test]
    fn a_missing_model_file_is_named_with_its_path_and_what_to_do() {
        let _language = crate::i18n::test_language("en");
        let missing = art_engine_api::EngineError::MissingFile { path: "models/flux/ae.safetensors".into() };
        assert_eq!(
            missing.localize(),
            "A file of the model is missing: models/flux/ae.safetensors. Download the model or the part this path names again in Models, or put the file back at this path, then try again."
        );
        for lang in crate::i18n::LANGUAGES {
            crate::i18n::set_language(lang).unwrap();
            let text = missing.localize();
            let after = text.split_once("models/flux/ae.safetensors").map(|(_, after)| after.trim()).unwrap_or_default();
            assert!(after.chars().count() > 20, "{lang}: the path is kept and an action follows it: {text}");
        }
    }
}
