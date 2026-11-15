//! The model catalogue of the sites: searching Civitai and Hugging Face and reading a model's page, normalised
//! for the window. A site is one implementation of `source::Source` and one line of `source::registry`; nothing
//! of a site's own JSON leaves its adapter. Installing files and the local library are not here.

mod civitai;
mod families;
mod hf;
mod net;
mod source;
mod text;

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::platform::credentials::{self, CredentialSource};

#[cfg(test)]
pub(crate) use net::{Fake, Reply};
pub(crate) use net::Transport;
use source::{Ctx, Source};

// ---------------------------------------------------------------- the query

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Checkpoint,
    /// LoRA, LoCon and DoRA; the exact kind is the card's `sub_kind`.
    Lora,
    Vae,
    Upscaler,
    Embedding,
    Other,
}

impl Kind {
    pub(crate) fn parse(text: &str) -> Option<Kind> {
        Some(match text {
            "checkpoint" => Kind::Checkpoint,
            "lora" => Kind::Lora,
            "vae" => Kind::Vae,
            "upscaler" => Kind::Upscaler,
            "embedding" => Kind::Embedding,
            "other" => Kind::Other,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Sort {
    Downloads,
    Newest,
    Rating,
    Relevance,
}

impl Sort {
    pub(crate) fn parse(text: &str) -> Option<Sort> {
        Some(match text {
            "downloads" => Sort::Downloads,
            "newest" => Sort::Newest,
            "rating" => Sort::Rating,
            "relevance" => Sort::Relevance,
            _ => return None,
        })
    }

    fn word(self) -> &'static str {
        match self {
            Sort::Downloads => "downloads",
            Sort::Newest => "newest",
            Sort::Rating => "rating",
            Sort::Relevance => "relevance",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Period {
    AllTime,
    Year,
    Month,
    Week,
    Day,
}

impl Period {
    pub(crate) fn parse(text: &str) -> Option<Period> {
        Some(match text {
            "all_time" => Period::AllTime,
            "year" => Period::Year,
            "month" => Period::Month,
            "week" => Period::Week,
            "day" => Period::Day,
            _ => return None,
        })
    }
}

pub(crate) const MAX_LIMIT: u32 = 100;
pub(crate) const DEFAULT_LIMIT: u32 = 30;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Query {
    pub(crate) text: Option<String>,
    pub(crate) kind: Option<Kind>,
    /// Family ids of the program; empty means every base.
    pub(crate) families: Vec<String>,
    pub(crate) sort: Sort,
    pub(crate) period: Option<Period>,
    /// The window's "18+" switch.
    pub(crate) adult: bool,
    pub(crate) cursor: Option<String>,
    pub(crate) limit: u32,
}

impl Default for Query {
    fn default() -> Self {
        Query { text: None, kind: None, families: Vec::new(), sort: Sort::Downloads, period: None, adult: false, cursor: None, limit: DEFAULT_LIMIT }
    }
}

// ---------------------------------------------------------------- what the window reads

#[derive(Debug, Clone, Serialize)]
pub(crate) struct SourceInfo {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    /// What the site gives only with a key.
    pub(crate) needs_key_for: Vec<&'static str>,
    pub(crate) key_set: bool,
    pub(crate) key_source: Option<CredentialSource>,
    pub(crate) environment_variable: &'static str,
    /// Whether the "18+" switch changes what the site answers.
    pub(crate) adult_toggle: bool,
    /// Whether one search may name several families.
    pub(crate) many_families: bool,
    pub(crate) sorts: Vec<Sort>,
    pub(crate) periods: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Page {
    pub(crate) items: Vec<Card>,
    /// The cursor of the next page; none on the last one.
    pub(crate) next: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MediaKind {
    Image,
    Video,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Media {
    pub(crate) url: String,
    pub(crate) width: Option<u32>,
    pub(crate) height: Option<u32>,
    pub(crate) kind: MediaKind,
    /// A smaller copy the site serves, for a grid.
    pub(crate) preview_url: Option<String>,
    /// 0 none, 1 suggestive, 2 mature, 3 explicit, 4 extreme (see `docs/ARCHITECTURE.md`).
    pub(crate) adult_level: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Access {
    Open,
    /// Paid until the date, free after it.
    EarlyAccess { until: Option<String> },
    Paid,
    /// The repository's terms are accepted on its page first.
    Gated,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Card {
    pub(crate) source: &'static str,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) author: Option<String>,
    pub(crate) kind: Kind,
    /// The site's own word for the kind (`LoCon`, `DoRA`, `adapter`, `quantized`).
    pub(crate) sub_kind: Option<String>,
    /// The site's own word for the base model.
    pub(crate) base: Option<String>,
    /// The program's family of that base; none when the program has no recipe for it.
    pub(crate) family: Option<String>,
    pub(crate) adult_level: u8,
    pub(crate) cover: Option<Media>,
    pub(crate) downloads: Option<u64>,
    pub(crate) likes: Option<u64>,
    pub(crate) updated: Option<String>,
    /// The access of the newest version; none when the site lists no version.
    pub(crate) access: Option<Access>,
    /// The page on the site.
    pub(crate) url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Licence {
    pub(crate) name: Option<String>,
    pub(crate) url: Option<String>,
    pub(crate) commercial: Option<bool>,
    pub(crate) derivatives: Option<bool>,
    pub(crate) credit_required: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FileFormat {
    Gguf,
    Safetensors,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct FileRef {
    pub(crate) name: String,
    pub(crate) bytes: u64,
    pub(crate) sha256: Option<String>,
    pub(crate) format: FileFormat,
    /// Read from the file's name: `Q4_K_M`, `Q8_0`, `FP8`.
    pub(crate) quant: Option<String>,
    pub(crate) primary: bool,
    /// The download address.
    pub(crate) url: String,
    /// What the site says before a download; none when it was not asked for this version.
    pub(crate) needs_key: Option<bool>,
    /// The safetensors header read by a range request of the first kilobytes (base, trigger words, kind of
    /// LoRA before the download): filled by the download part, always none here.
    pub(crate) safetensors_header: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Example {
    pub(crate) media: Media,
    pub(crate) prompt: Option<String>,
    pub(crate) negative: Option<String>,
    /// steps, cfg, sampler, scheduler, seed, size and the LoRAs it names with their weights, as the site gives them.
    pub(crate) params: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Version {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) base: Option<String>,
    pub(crate) family: Option<String>,
    pub(crate) published: Option<String>,
    pub(crate) access: Access,
    pub(crate) triggers: Vec<String>,
    pub(crate) files: Vec<FileRef>,
    pub(crate) examples: Vec<Example>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Entry {
    #[serde(flatten)]
    pub(crate) card: Card,
    /// Plain text: the site's HTML or Markdown without tags.
    pub(crate) description: Option<String>,
    pub(crate) licence: Licence,
    /// Newest first.
    pub(crate) versions: Vec<Version>,
}

// ---------------------------------------------------------------- errors

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum CatalogError {
    /// The host said "too often"; nothing goes to it before the moment it named.
    RateLimited { host: String, retry_after_seconds: u64 },
    /// The request did not reach the site or the site failed (5xx): never "not found".
    Unreachable { host: String, detail: String },
    NotFound { source: String, id: String },
    KeyRequired { source: String },
    KeyRefused { source: String },
    /// The repository's terms are accepted on its page first.
    Gated { url: String },
    BadResponse { source: String, detail: String },
    UnsupportedSort { source: String, sort: String },
    UnsupportedFilter { source: String, filter: String },
    BadQuery { field: String, detail: String },
    UnknownSource { source: String },
    /// A key comes from the environment, which wins over the stored one.
    EnvironmentKey { source: String, variable: String },
    KeyStore { detail: String },
}

impl CatalogError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            CatalogError::RateLimited { .. } => "rate_limited",
            CatalogError::Unreachable { .. } => "unreachable",
            CatalogError::NotFound { .. } => "not_found",
            CatalogError::KeyRequired { .. } => "key_required",
            CatalogError::KeyRefused { .. } => "key_refused",
            CatalogError::Gated { .. } => "gated",
            CatalogError::BadResponse { .. } => "bad_response",
            CatalogError::UnsupportedSort { .. } => "unsupported_sort",
            CatalogError::UnsupportedFilter { .. } => "unsupported_filter",
            CatalogError::BadQuery { .. } => "bad_query",
            CatalogError::UnknownSource { .. } => "unknown_source",
            CatalogError::EnvironmentKey { .. } => "environment_key",
            CatalogError::KeyStore { .. } => "key_store_failed",
        }
    }

    /// The machine-readable part beside the words: the code and the fields the window acts on.
    pub(crate) fn details(&self) -> Value {
        let mut details = match self {
            CatalogError::RateLimited { host, retry_after_seconds } => json!({ "host": host, "retry_after_seconds": retry_after_seconds }),
            CatalogError::Unreachable { host, detail } => json!({ "host": host, "cause": detail }),
            CatalogError::NotFound { source, id } => json!({ "source": source, "id": id }),
            CatalogError::KeyRequired { source } | CatalogError::KeyRefused { source } | CatalogError::UnknownSource { source } => {
                json!({ "source": source })
            }
            CatalogError::Gated { url } => json!({ "url": url }),
            CatalogError::BadResponse { source, detail } => json!({ "source": source, "cause": detail }),
            CatalogError::UnsupportedSort { source, sort } => json!({ "source": source, "sort": sort }),
            CatalogError::UnsupportedFilter { source, filter } => json!({ "source": source, "filter": filter }),
            CatalogError::BadQuery { field, detail } => json!({ "field": field, "cause": detail }),
            CatalogError::EnvironmentKey { source, variable } => json!({ "source": source, "variable": variable }),
            CatalogError::KeyStore { detail } => json!({ "cause": detail }),
        };
        details["code"] = json!(self.code());
        details
    }

    /// The request itself is wrong, as against the site or the program failing.
    pub(crate) fn is_refusal(&self) -> bool {
        matches!(
            self,
            CatalogError::UnsupportedSort { .. } | CatalogError::UnsupportedFilter { .. } | CatalogError::BadQuery { .. } | CatalogError::UnknownSource { .. }
        )
    }
}

impl std::fmt::Display for CatalogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code(), self.details())
    }
}

/// The name a person reads for a source id.
pub(crate) fn source_name(id: &str) -> &str {
    source::registry().into_iter().find(|source| source.spec().id == id).map_or(id, |source| source.spec().name)
}

// ---------------------------------------------------------------- the subsystem

/// The sites, one client for all of them with its politeness per host, and where their keys are stored.
pub(crate) struct Catalog {
    net: net::Net,
    sources: Vec<Box<dyn Source>>,
    /// The secrets folder; none when this computer has no per-user folder for it.
    secrets: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct KeyState {
    pub(crate) source: &'static str,
    pub(crate) set: bool,
    pub(crate) key_source: Option<CredentialSource>,
    pub(crate) environment_variable: &'static str,
}

impl Catalog {
    /// The client carries the person's proxy settings.
    pub(crate) fn new(secrets: Option<PathBuf>) -> Self {
        Catalog::with_transport(Arc::new(net::Http::new()), secrets)
    }

    pub(crate) fn with_transport(transport: Arc<dyn Transport>, secrets: Option<PathBuf>) -> Self {
        Catalog { net: net::Net::new(transport), sources: source::registry(), secrets }
    }

    fn source(&self, id: &str) -> Result<&dyn Source, CatalogError> {
        self.sources
            .iter()
            .find(|source| source.spec().id == id)
            .map(|source| source.as_ref())
            .ok_or_else(|| CatalogError::UnknownSource { source: id.to_string() })
    }

    fn key(&self, source: &str) -> Option<(String, CredentialSource)> {
        credentials::site_key_in(self.secrets.as_deref(), source)
    }

    fn ctx(&self, source: &str) -> Ctx<'_> {
        Ctx { net: &self.net, key: self.key(source).map(|(key, _)| key) }
    }

    pub(crate) fn sources(&self) -> Vec<SourceInfo> {
        self.sources
            .iter()
            .map(|source| {
                let spec = source.spec();
                let key = self.key(spec.id);
                SourceInfo {
                    id: spec.id,
                    name: spec.name,
                    needs_key_for: spec.needs_key_for.to_vec(),
                    key_set: key.is_some(),
                    key_source: key.map(|(_, from)| from),
                    environment_variable: spec.environment_variable,
                    adult_toggle: spec.adult_toggle,
                    many_families: spec.many_families,
                    sorts: spec.sorts.to_vec(),
                    periods: spec.periods,
                }
            })
            .collect()
    }

    pub(crate) async fn search(&self, source: &str, query: &Query) -> Result<Page, CatalogError> {
        let site = self.source(source)?;
        check_query(site.spec(), query)?;
        site.search(&self.ctx(source), query).await
    }

    pub(crate) async fn entry(&self, source: &str, id: &str, adult: bool) -> Result<Entry, CatalogError> {
        let site = self.source(source)?;
        site.entry(&self.ctx(source), id.trim(), adult).await
    }

    pub(crate) fn keys(&self) -> Vec<KeyState> {
        self.sources
            .iter()
            .map(|source| {
                let spec = source.spec();
                let key = self.key(spec.id);
                KeyState { source: spec.id, set: key.is_some(), key_source: key.map(|(_, from)| from), environment_variable: spec.environment_variable }
            })
            .collect()
    }

    /// Stores a key after its site accepted it with one authorised call.
    pub(crate) async fn set_key(&self, source: &str, key: &str) -> Result<Vec<KeyState>, CatalogError> {
        let site = self.source(source)?;
        let key = key.trim();
        if key.is_empty() || key.contains(['\r', '\n']) {
            return Err(CatalogError::BadQuery { field: "key".into(), detail: "a key is one non-empty line".into() });
        }
        self.writable(source)?;
        site.check_key(&Ctx { net: &self.net, key: Some(key.to_string()) }).await?;
        self.store(source, Some(key))
    }

    pub(crate) fn delete_key(&self, source: &str) -> Result<Vec<KeyState>, CatalogError> {
        self.source(source)?;
        self.writable(source)?;
        self.store(source, None)
    }

    fn writable(&self, source: &str) -> Result<(), CatalogError> {
        if let Some((_, CredentialSource::Environment)) = self.key(source) {
            let variable = self.source(source)?.spec().environment_variable;
            return Err(CatalogError::EnvironmentKey { source: source.to_string(), variable: variable.to_string() });
        }
        Ok(())
    }

    fn store(&self, source: &str, key: Option<&str>) -> Result<Vec<KeyState>, CatalogError> {
        let dir = self.secrets.as_deref().ok_or_else(|| CatalogError::KeyStore { detail: "no per-user folder for secrets on this computer".into() })?;
        credentials::store_site_key_in(dir, source, key).map_err(|error| CatalogError::KeyStore { detail: format!("{error:#}") })?;
        Ok(self.keys())
    }
}

/// What a site cannot answer is refused before anything is sent.
fn check_query(spec: &source::Spec, query: &Query) -> Result<(), CatalogError> {
    if query.limit == 0 || query.limit > MAX_LIMIT {
        return Err(CatalogError::BadQuery { field: "limit".into(), detail: format!("1..={MAX_LIMIT}") });
    }
    if let Some(unknown) = query.families.iter().find(|family| !families::is_family(family)) {
        return Err(CatalogError::BadQuery { field: "family".into(), detail: format!("{unknown} is not a family of the program") });
    }
    if !spec.sorts.contains(&query.sort) {
        return Err(CatalogError::UnsupportedSort { source: spec.id.into(), sort: query.sort.word().into() });
    }
    if query.period.is_some() && !spec.periods {
        return Err(CatalogError::UnsupportedFilter { source: spec.id.into(), filter: "period".into() });
    }
    if query.families.len() > 1 && !spec.many_families {
        return Err(CatalogError::UnsupportedFilter { source: spec.id.into(), filter: "family".into() });
    }
    Ok(())
}

#[cfg(test)]
mod tests;
