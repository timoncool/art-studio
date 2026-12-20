//! The model catalogue of the sites: searching and reading a model's page, normalised
//! for the window. A site is one implementation of `source::Source` and one line of `source::registry`; nothing
//! of a site's own JSON leaves its adapter. A file of a page is picked here and its first bytes and pictures are
//! fetched here; the download itself is the downloader's and the installed files are `assets`.

mod civarchive;
mod civitai;
mod families;
mod hf;
mod modelscope;
mod net;
mod openmodeldb;
mod source;
mod text;

use std::path::PathBuf;
use std::sync::Arc;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::platform::credentials::{self, CredentialSource};

#[cfg(test)]
pub(crate) use net::{Fake, Reply};
pub(crate) use families::is_family;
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
    /// Families the site can only look up by name, not as exact base filters.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) name_only_families: Vec<&'static str>,
    pub(crate) family_filter: bool,
    pub(crate) kind_filter: Option<&'static [Kind]>,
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
    #[serde(rename = "early_access")]
    Early { until: Option<String> },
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
    /// The asset this card is on this computer; filled by `mark_installed`, none from a site.
    pub(crate) installed: Option<String>,
    /// `installed`, `outdated` or `newer_other_base` against the files on this computer (see `Updates`); filled
    /// by `mark_installed`. A site that lists no versions with its cards gives `installed` only.
    pub(crate) mark: Option<&'static str>,
    /// SHA-256 of the files the site listed with the card, to find it among the installed; not answered.
    #[serde(skip)]
    pub(crate) hashes: Vec<String>,
    /// The versions the site listed with the card, newest first, for the mark; not answered.
    #[serde(skip)]
    pub(crate) versions: Vec<Listed>,
}

/// A version as a site lists it with a card of a search.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Listed {
    pub(crate) base: Option<String>,
    pub(crate) family: Option<String>,
    pub(crate) hashes: Vec<String>,
}

/// A version as the marks read it.
struct Seen<'a> {
    installed: bool,
    family: Option<&'a str>,
    base: Option<&'a str>,
}

impl<'a> From<&'a Version> for Seen<'a> {
    fn from(version: &'a Version) -> Self {
        Self { installed: version.installed.is_some(), family: version.family.as_deref(), base: version.base.as_deref() }
    }
}

impl Seen<'_> {
    fn same_base(&self, other: &Self, allow_unknown_base: bool) -> bool {
        match (self.family, other.family) {
            (Some(family), Some(other_family)) => family == other_family,
            _ => match (self.base, other.base) {
                (Some(base), Some(other_base)) => {
                    (allow_unknown_base || !base.trim().is_empty()) && base.to_lowercase() == other_base.to_lowercase()
                }
                (None, None) => allow_unknown_base,
                _ => false,
            },
        }
    }
}

fn marks(versions: &[Seen<'_>], anchor: usize, allow_unknown_base: bool) -> (&'static str, Vec<&'static str>) {
    let installed = &versions[anchor];
    let each: Vec<&'static str> = versions
        .iter()
        .enumerate()
        .map(|(at, version)| match () {
            _ if version.installed => "installed",
            _ if at > anchor => "older",
            _ if version.same_base(installed, allow_unknown_base) => "newer",
            _ => "newer_other_base",
        })
        .collect();
    let mark = match () {
        _ if each.contains(&"newer") => "outdated",
        _ if each.contains(&"newer_other_base") => "newer_other_base",
        _ => "installed",
    };
    (mark, each)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
    /// LoRA before the download): none in a page, `GET /catalog/peek` reads it for one file.
    pub(crate) safetensors_header: Option<Map<String, Value>>,
    /// The asset with this SHA-256 on this computer; filled by `mark_installed`.
    pub(crate) installed: Option<String>,
}

impl FileRef {
    pub(crate) fn normalized_sha256(&self) -> Option<String> {
        self.sha256.as_deref().and_then(normalize_sha256)
    }

    pub(crate) fn can_peek(&self) -> bool {
        self.format == FileFormat::Safetensors && text::format(&self.name, None) == FileFormat::Safetensors
    }
}

fn normalize_sha256(hash: &str) -> Option<String> {
    let hash = hash.trim();
    (hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| hash.to_ascii_lowercase())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Example {
    pub(crate) media: Media,
    pub(crate) prompt: Option<String>,
    pub(crate) negative: Option<String>,
    /// Model name, hash, quant, steps, cfg, sampler, scheduler, seed, size and named LoRAs when supplied.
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
    /// The asset one of this version's files is on this computer; filled by `mark_installed`.
    pub(crate) installed: Option<String>,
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


/// What the installed assets are asked about a card: by the hash of a file, or by the page it came from when the
/// site listed no hash with the card.
pub(crate) trait Installed {
    fn by_sha256(&self, sha256: &str) -> Option<String>;
    fn by_page(&self, source: &str, entry: &str) -> Option<String>;
}

impl Card {
    pub(crate) fn mark_installed(&mut self, installed: &dyn Installed) {
        self.installed = self.hashes.iter().find_map(|hash| installed.by_sha256(hash)).or_else(|| installed.by_page(self.source, &self.id));
        let seen: Vec<Seen<'_>> = self.versions.iter().map(|version| Seen { installed: version.hashes.iter().any(|hash| installed.by_sha256(hash).is_some()), family: version.family.as_deref(), base: version.base.as_deref() }).collect();
        self.mark = seen.iter().position(|version| version.installed)
            .map(|anchor| marks(&seen, anchor, true).0)
            .or_else(|| self.installed.is_some().then_some("installed"));
    }
}

impl Page {
    pub(crate) fn mark_installed(&mut self, installed: &dyn Installed) {
        for card in &mut self.items {
            card.mark_installed(installed);
        }
    }
}

impl Entry {
    /// A file is installed by its SHA-256, a version by any of its files, the card by any of its versions.
    pub(crate) fn mark_installed(&mut self, installed: &dyn Installed) {
        for version in &mut self.versions {
            for file in &mut version.files {
                file.installed = file.normalized_sha256().as_deref().and_then(|hash| installed.by_sha256(hash));
            }
            version.installed = version.files.iter().find_map(|file| file.installed.clone());
        }
        self.card.installed = self.versions.iter().find_map(|version| version.installed.clone()).or_else(|| installed.by_page(self.card.source, &self.card.id));
        self.card.mark = self.updates().mark;
    }
}


/// A model's versions relative to an installed version.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Updates {
    /// `installed`, `outdated` (a newer version of the same base exists) or `newer_other_base` (newer versions
    /// exist, none of the same base); none when no version is installed.
    pub(crate) mark: Option<&'static str>,
    /// The newest version of the installed one's base, when it is newer than the installed one.
    pub(crate) update: Option<String>,
    /// Every version, newest first; without an anchor, only installed versions are marked.
    pub(crate) versions: Vec<(String, Option<&'static str>)>,
}

impl Entry {
    /// Reads the marks after `mark_installed`.
    pub(crate) fn updates(&self) -> Updates {
        let seen: Vec<_> = self.versions.iter().map(Seen::from).collect();
        let anchor = seen.iter().position(|version| version.installed);
        self.updates_from(&seen, anchor, true)
    }

    pub(crate) fn updates_for_file(&self, sha256: &str, origin_version: &str, family: Option<&str>, base: Option<&str>) -> Updates {
        let doc = crate::families::doc();
        let family_of_base = |base: &str| doc.family_of_base(base).map(|family| family.id.as_str());
        let seen: Vec<_> = self.versions.iter().map(|version| {
            let mut version = Seen::from(version);
            version.family = version.family.or_else(|| version.base.and_then(family_of_base));
            version
        }).collect();
        let matching: Vec<_> = self.versions.iter().enumerate()
            .filter(|(_, version)| version.files.iter().any(|file| file.normalized_sha256().as_deref() == Some(sha256)))
            .map(|(at, _)| at)
            .collect();
        let anchor = match matching.as_slice() {
            [] => None,
            [only] => Some(*only),
            [first, rest @ ..] => matching.iter().copied()
                .find(|&at| self.versions[at].id == origin_version)
                .or_else(|| {
                    rest.iter().all(|&at| seen[*first].same_base(&seen[at], false)).then_some(*first)
                }),
        };
        let anchor = anchor.filter(|&at| {
            let version = &seen[at];
            let family_conflicts = family.zip(version.family).is_some_and(|(local, remote)| local != remote);
            let base_conflicts = base.zip(version.base).is_some_and(|(local, remote)| {
                !local.trim().is_empty() && !remote.trim().is_empty()
                    && local.to_lowercase() != remote.to_lowercase()
                    && !family_of_base(local).zip(family_of_base(remote)).is_some_and(|(local, remote)| local == remote)
            });
            !family_conflicts && !base_conflicts
        });
        self.updates_from(&seen, anchor, false)
    }

    fn updates_from(&self, seen: &[Seen<'_>], anchor: Option<usize>, allow_unknown_base: bool) -> Updates {
        let Some(anchor) = anchor else {
            let mark = self.card.installed.is_some().then_some("installed");
            let versions = self.versions.iter()
                .map(|version| (version.id.clone(), version.installed.is_some().then_some("installed")))
                .collect();
            return Updates { mark, update: None, versions };
        };
        let (mark, each) = marks(seen, anchor, allow_unknown_base);
        let versions: Vec<(String, Option<&'static str>)> = self.versions.iter().zip(each).map(|(version, mark)| (version.id.clone(), Some(mark))).collect();
        let update = versions.iter().find(|(_, mark)| *mark == Some("newer")).map(|(id, _)| id.clone());
        Updates { mark: Some(mark), update, versions }
    }
}

/// One file of a model's page, with the page it is on.
#[derive(Debug, Clone)]
pub(crate) struct Picked {
    pub(crate) entry: Entry,
    version: usize,
    file: usize,
}

impl Picked {
    pub(crate) fn version(&self) -> &Version {
        &self.entry.versions[self.version]
    }

    pub(crate) fn file(&self) -> &FileRef {
        &self.version().files[self.file]
    }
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

pub(crate) fn source_ids() -> Vec<&'static str> {
    source::registry().iter().map(|source| source.spec().id).collect()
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
                    name_only_families: if spec.id == "civitai" { families::name_only_families() } else { Vec::new() },
                    family_filter: source.family_filter(),
                    kind_filter: source.kind_filter(),
                    sorts: spec.sorts.to_vec(),
                    periods: spec.periods,
                }
            })
            .collect()
    }

    pub(crate) async fn search(&self, source: &str, query: &Query) -> Result<Page, CatalogError> {
        let site = self.source(source)?;
        check_query(site, query)?;
        site.search(&self.ctx(source), query).await
    }

    pub(crate) fn default_sort(&self, source: &str) -> Result<Sort, CatalogError> {
        Ok(self.source(source)?.spec().sorts[0])
    }

    pub(crate) async fn entry(&self, source: &str, id: &str, adult: bool) -> Result<Entry, CatalogError> {
        let site = self.source(source)?;
        site.entry(&self.ctx(source), id.trim(), adult).await
    }


    /// One file of a model's page by what the page names it with: the version's id and the file's name.
    pub(crate) async fn pick(&self, source: &str, entry: &str, version: &str, file: &str, adult: bool) -> Result<Picked, CatalogError> {
        let mut picked = self.select_files(source, entry, version, &[file.to_string()], adult).await?;
        Ok(picked.remove(0))
    }

    /// Several files of one version, read with one look at the model's page; in the order asked.
    pub(crate) async fn picks(&self, source: &str, entry: &str, version: &str, files: &[String], adult: bool) -> Result<Vec<Picked>, CatalogError> {
        let picked = self.select_files(source, entry, version, files, adult).await?;
        let site = self.source(source)?;
        for one in &picked {
            site.check_install(one.file())?;
        }
        Ok(picked)
    }

    async fn select_files(&self, source: &str, entry: &str, version: &str, files: &[String], adult: bool) -> Result<Vec<Picked>, CatalogError> {
        let id = entry.trim();
        let entry = self.entry(source, id, adult).await?;
        let missing = |file: &str| CatalogError::NotFound { source: source.to_string(), id: format!("{id} / {version} / {file}") };
        let version_at = entry.versions.iter().position(|one| one.id == version).ok_or_else(|| missing(files.first().map_or("", String::as_str)))?;
        files
            .iter()
            .map(|file| {
                let file_at = entry.versions[version_at].files.iter().position(|one| &one.name == file).ok_or_else(|| missing(file))?;
                Ok(Picked { entry: entry.clone(), version: version_at, file: file_at })
            })
            .collect()
    }

    /// The key a download of `url` may carry: the site's stored key, only when the address is on the site's own
    /// host.
    pub(crate) fn download_key(&self, source: &str, url: &str) -> Option<String> {
        let host = self.source(source).ok()?.spec().key_host;
        let address = Url::parse(url).ok()?;
        net::is_key_origin(&address, host).then(|| self.key(source)).flatten().map(|(key, _)| key)
    }

    /// The first bytes of a file at its download address with one `Range` request: read until `enough` says so
    /// and never past `most`.
    pub(crate) async fn prefix(&self, source: &str, file: &FileRef, most: u64, enough: fn(&[u8]) -> bool) -> Result<Vec<u8>, CatalogError> {
        let host = self.source(source)?.spec().key_host;
        let url = &file.url;
        let address = Url::parse(url).map_err(|error| CatalogError::BadResponse { source: source.to_string(), detail: format!("{url}: {error}") })?;
        let key = self.key(source).map(|(key, _)| key);
        let span = net::Span { first: 0, last: most.max(1) - 1, size: (file.bytes > 0).then_some(file.bytes), enough };
        let reply = self.net.get_span(address, net::Auth { host, key: key.as_deref() }, span).await?;
        match reply.status {
            200 | 206 => Ok(reply.body),
            401 | 403 if host.is_empty() => Err(source::http_error(source, &reply)),
            401 | 403 if key.is_some() => Err(CatalogError::KeyRefused { source: source.to_string() }),
            401 | 403 => Err(CatalogError::KeyRequired { source: source.to_string() }),
            404 => Err(CatalogError::NotFound { source: source.to_string(), id: url.to_string() }),
            status => Err(CatalogError::BadResponse { source: source.to_string(), detail: format!("HTTP {status}: {}", reply.excerpt()) }),
        }
    }

    /// A picture of a site (a cover, an example) under the same politeness per host. No key goes with it.
    pub(crate) async fn picture(&self, url: &str) -> Result<Vec<u8>, CatalogError> {
        let address = Url::parse(url).map_err(|error| CatalogError::BadResponse { source: "picture".into(), detail: format!("{url}: {error}") })?;
        let host = address.host_str().unwrap_or_default().to_string();
        let reply = self.net.get(address, net::Auth { host: "", key: None }).await?;
        match reply.status {
            200..=299 => Ok(reply.body),
            status => Err(CatalogError::BadResponse { source: host, detail: format!("HTTP {status}") }),
        }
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
        if self.source(source)?.spec().environment_variable.is_empty() {
            return Err(CatalogError::KeyRefused { source: source.to_string() });
        }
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
fn check_query(site: &dyn Source, query: &Query) -> Result<(), CatalogError> {
    let spec = site.spec();
    if query.limit == 0 || query.limit > MAX_LIMIT {
        return Err(CatalogError::BadQuery { field: "limit".into(), detail: format!("1..={MAX_LIMIT}") });
    }
    if let Some(unknown) = query.families.iter().find(|family| {
        !(families::is_family(family) || (spec.id == "hf" && family.as_str() == hf::PREVIEW_FAMILY))
    }) {
        return Err(CatalogError::BadQuery { field: "family".into(), detail: format!("{unknown} is not a family of the program") });
    }
    if !spec.sorts.contains(&query.sort) {
        return Err(CatalogError::UnsupportedSort { source: spec.id.into(), sort: query.sort.word().into() });
    }
    if query.period.is_some() && !spec.periods {
        return Err(CatalogError::UnsupportedFilter { source: spec.id.into(), filter: "period".into() });
    }
    if (!query.families.is_empty() && !site.family_filter()) || (query.families.len() > 1 && !spec.many_families) {
        return Err(CatalogError::UnsupportedFilter { source: spec.id.into(), filter: "family".into() });
    }
    if let (Some(kind), Some(kinds)) = (query.kind, site.kind_filter()) {
        if !kinds.contains(&kind) {
            return Err(CatalogError::UnsupportedFilter { source: spec.id.into(), filter: "kind".into() });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
