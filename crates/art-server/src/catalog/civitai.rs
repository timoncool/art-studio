//! Civitai through its public REST API (`civitai.com/api/v1`). Its JSON stays in this file.

use std::collections::{HashMap, HashSet};

use futures_util::future::BoxFuture;
use reqwest::Url;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::families;
use super::net::{Auth, Reply};
use super::source::{Ctx, Source, Spec};
use super::text;
use super::{Access, Card, CatalogError, Entry, Example, FileRef, Kind, Licence, Listed, Media, MediaKind, Page, Period, Query, Sort, Version};

const ID: &str = "civitai";
const HOST: &str = "civitai.com";
const API: &str = "https://civitai.com/api/v1";
/// Where "open on the site" leads while the "18+" switch is on: the same site with its adult content.
const ALL_PUBLIC_LEVELS: u32 = 1 | 2 | 4 | 8 | 16; // PG, PG-13, R, X, XXX
const ADULT_SITE: &str = "https://civitai.red";
const SITE: &str = "https://civitai.com";
/// Examples with their parameters read for the newest version of a page.
const FEED_EXAMPLES: u32 = 20;

static SPEC: Spec = Spec {
    id: ID,
    name: "Civitai",
    needs_key_for: &["download"],
    environment_variable: "CIVITAI_API_KEY",
    key_host: HOST,
    adult_toggle: true,
    many_families: true,
    sorts: &[Sort::Downloads, Sort::Newest, Sort::Rating],
    periods: true,
};

pub(crate) struct Civitai;

// ---------------------------------------------------------------- the site's JSON

#[derive(Deserialize)]
struct List {
    items: Vec<Model>,
    metadata: ListMeta,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListMeta {
    next_cursor: Option<Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CommercialUse {
    Many(Vec<String>),
    One(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: u64,
    name: String,
    description: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    nsfw_level: Option<u32>,
    allow_no_credit: Option<bool>,
    allow_commercial_use: Option<CommercialUse>,
    allow_derivatives: Option<bool>,
    stats: Option<Stats>,
    creator: Option<Creator>,
    model_versions: Vec<ModelVersion>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    download_count: Option<u64>,
    thumbs_up_count: Option<u64>,
}

#[derive(Deserialize)]
struct Creator {
    username: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelVersion {
    id: u64,
    name: String,
    base_model: Option<String>,
    published_at: Option<String>,
    availability: Option<String>,
    paid_access: Option<PaidAccess>,
    early_access_ends_at: Option<String>,
    trained_words: Option<Vec<String>>,
    #[serde(default)]
    files: Vec<File>,
    #[serde(default)]
    images: Vec<Image>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaidAccess {
    permanent: bool,
    ends_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    name: String,
    #[serde(rename = "sizeKB")]
    size_kb: f64,
    primary: Option<bool>,
    metadata: Option<FileMeta>,
    hashes: Option<HashMap<String, String>>,
    download_url: String,
}

#[derive(Deserialize)]
struct FileMeta {
    format: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Image {
    url: String,
    nsfw_level: Option<u32>,
    meta: Option<Value>,
    width: Option<u32>,
    height: Option<u32>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mini {
    require_auth: bool,
}

#[derive(Deserialize)]
struct Feed {
    items: Vec<FeedImage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedImage {
    url: String,
    width: Option<u32>,
    height: Option<u32>,
    #[serde(rename = "type")]
    kind: Option<String>,
    browsing_level: Option<u32>,
    meta: Option<Value>,
}

// ---------------------------------------------------------------- mapping

/// Civitai's levels are bits (1 PG, 2 PG-13, 4 R, 8 X, 16 XXX, 32 blocked); a model's level is the union of its
/// pictures'. The highest bit set is the level: 0 none, 1 suggestive, 2 mature, 3 explicit, 4 extreme.
pub(crate) fn adult_level(bits: u32) -> u8 {
    match bits {
        0..=1 => 0,
        2..=3 => 1,
        4..=7 => 2,
        8..=15 => 3,
        _ => 4,
    }
}

pub(super) fn kind(word: &str) -> Kind {
    match word {
        "Checkpoint" => Kind::Checkpoint,
        "LORA" | "LoCon" | "DoRA" => Kind::Lora,
        "VAE" => Kind::Vae,
        "Upscaler" => Kind::Upscaler,
        "TextualInversion" => Kind::Embedding,
        _ => Kind::Other,
    }
}

fn types(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Checkpoint => &["Checkpoint"],
        Kind::Lora => &["LORA", "LoCon", "DoRA"],
        Kind::Vae => &["VAE"],
        Kind::Upscaler => &["Upscaler"],
        Kind::Embedding => &["TextualInversion"],
        Kind::Other => &["Other"],
    }
}

fn sort_word(sort: Sort) -> Option<&'static str> {
    match sort {
        Sort::Downloads => Some("Most Downloaded"),
        Sort::Newest => Some("Newest"),
        Sort::Rating => Some("Highest Rated"),
        Sort::Relevance => None,
    }
}

fn period_word(period: Period) -> &'static str {
    match period {
        Period::AllTime => "AllTime",
        Period::Year => "Year",
        Period::Month => "Month",
        Period::Week => "Week",
        Period::Day => "Day",
    }
}

fn access(version: &ModelVersion) -> Access {
    match &version.paid_access {
        Some(PaidAccess { permanent: true, .. }) => Access::Paid,
        Some(PaidAccess { permanent: false, ends_at }) => Access::Early { until: ends_at.clone().or_else(|| version.early_access_ends_at.clone()) },
        None if version.availability.as_deref() == Some("EarlyAccess") => Access::Early { until: version.early_access_ends_at.clone() },
        None => Access::Open,
    }
}

fn media_kind(word: Option<&str>) -> MediaKind {
    if word == Some("video") {
        MediaKind::Video
    } else {
        MediaKind::Image
    }
}

/// The CDN serves a smaller copy of a picture when the URL asks for a width instead of the original.
fn preview(url: &str, kind: MediaKind) -> Option<String> {
    (kind == MediaKind::Image && url.contains("/original=true/")).then(|| url.replace("/original=true/", "/width=450/"))
}

fn media(url: &str, width: Option<u32>, height: Option<u32>, kind: Option<&str>, level: u8) -> Media {
    let kind = media_kind(kind);
    Media { url: url.to_string(), width, height, kind, preview_url: preview(url, kind), adult_level: level }
}

/// The picture's own id in a CDN address: `image.civitai.com/<key>/<uuid>/...`.
fn picture_key(url: &str) -> Option<&str> {
    url.split('/').nth(4)
}

fn page_url(id: u64, adult: bool) -> String {
    format!("{}/models/{id}", if adult { ADULT_SITE } else { SITE })
}

fn card(model: &Model, adult: bool) -> Card {
    let newest = model.model_versions.first();
    let base = newest.and_then(|version| version.base_model.clone());
    Card {
        source: ID,
        id: model.id.to_string(),
        name: model.name.clone(),
        author: model.creator.as_ref().and_then(|creator| creator.username.clone()),
        kind: kind(&model.kind),
        sub_kind: Some(model.kind.clone()),
        family: base.as_deref().and_then(families::of_civitai).map(str::to_string),
        base,
        adult_level: adult_level(model.nsfw_level.unwrap_or(0)),
        cover: newest
            .and_then(|version| version.images.first())
            .map(|image| media(&image.url, image.width, image.height, image.kind.as_deref(), adult_level(image.nsfw_level.unwrap_or(0)))),
        downloads: model.stats.as_ref().and_then(|stats| stats.download_count),
        likes: model.stats.as_ref().and_then(|stats| stats.thumbs_up_count),
        updated: newest.and_then(|version| version.published_at.clone()),
        access: newest.map(access),
        url: page_url(model.id, adult),
        installed: None,
        mark: None,
        hashes: model
            .model_versions
            .iter()
            .flat_map(|version| &version.files)
            .filter_map(|file| file.hashes.as_ref()?.get("SHA256"))
            .map(|hash| hash.to_ascii_lowercase())
            .collect(),
        versions: model
            .model_versions
            .iter()
            .map(|version| Listed {
                family: version.base_model.as_deref().and_then(families::of_civitai).map(str::to_string),
                base: version.base_model.clone(),
                hashes: version.files.iter().filter_map(|file| file.hashes.as_ref()?.get("SHA256")).map(|hash| hash.to_ascii_lowercase()).collect(),
            })
            .collect(),
    }
}

fn file(file: &File, needs_key: Option<bool>) -> FileRef {
    let site_format = file.metadata.as_ref().and_then(|meta| meta.format.as_deref());
    FileRef {
        name: file.name.clone(),
        bytes: (file.size_kb * 1024.0).round() as u64,
        sha256: file.hashes.as_ref().and_then(|hashes| hashes.get("SHA256")).map(|hash| hash.to_ascii_lowercase()),
        format: text::format(&file.name, site_format),
        quant: text::quant(&file.name),
        primary: file.primary.unwrap_or(false),
        url: file.download_url.clone(),
        needs_key,
        safetensors_header: None,
        installed: None,
    }
}

/// Only a local display name, never an external resource locator or a path.
fn model_name(value: &Value) -> Option<&str> {
    let raw = value.as_str()?.trim();
    if raw.contains([':', '?', '#', '<', '>']) || raw.starts_with("//") || raw.chars().any(char::is_control) {
        return None;
    }
    let name = raw.rsplit(['/', '\\']).next()?.trim();
    (!matches!(name, "" | "." | "..") && name.len() <= 512).then_some(name)
}

fn model_hash(value: &Value) -> Option<String> {
    let hash = value.as_str()?.trim();
    (matches!(hash.len(), 8 | 10 | 12 | 64) && hash.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| hash.to_ascii_lowercase())
}

/// A preview of a LoRA is usually made with a different checkpoint. Never
/// treat the first resource, its hash, or the gallery's base family as that model.
fn checkpoint(meta: &Value, params: &mut Map<String, Value>) {
    let name = meta.get("Model").and_then(model_name);
    let hash = ["Model hash", "modelHash", "model_hash"].iter()
        .find_map(|key| meta.get(*key).and_then(model_hash))
        .or_else(|| meta.get("hashes")?.get("model").and_then(model_hash));
    let mut candidates = meta.get("resources").and_then(Value::as_array).into_iter().flatten()
        .filter(|resource| {
            let Some(kind) = resource.get("type").and_then(Value::as_str) else { return false };
            if !(kind.eq_ignore_ascii_case("checkpoint") || kind.eq_ignore_ascii_case("model")) {
                return false;
            }
            let other = resource.get("name").and_then(model_name);
            let digest = resource.get("hash").and_then(model_hash);
            if let (Some(expected), Some(found)) = (&hash, digest.as_ref()) {
                return expected.starts_with(found.as_str()) || found.starts_with(expected.as_str());
            }
            name.is_none_or(|expected| other.is_some_and(|found| found.eq_ignore_ascii_case(expected)))
        });
    let first = candidates.next();
    let resource = first.filter(|_| candidates.next().is_none());
    let name = name.or_else(|| resource?.get("name").and_then(model_name));
    let hash = hash.or_else(|| resource?.get("hash").and_then(model_hash));
    let quant = |source: &Value| {
        ["quant", "quantization", "Quantization"].iter()
            .find_map(|key| text::quant(model_name(source.get(*key)?)?))
    };
    let quant = quant(meta).or_else(|| resource.and_then(quant)).or_else(|| name.and_then(text::quant));
    if let Some(name) = name {
        params.insert("model".into(), json!(name));
    }
    if let Some(hash) = hash {
        params.insert("model_hash".into(), json!(hash));
    }
    if let Some(quant) = quant {
        params.insert("quant".into(), json!(quant));
    }
}

/// The parameters of an example as its `meta` gives them.
fn params(meta: &Value) -> Map<String, Value> {
    let mut params = Map::new();
    checkpoint(meta, &mut params);
    for (from, to) in [("steps", "steps"), ("cfgScale", "cfg"), ("sampler", "sampler"), ("scheduler", "scheduler"), ("seed", "seed")] {
        if let Some(value) = meta.get(from).filter(|value| value.is_number() || value.is_string()) {
            params.insert(to.into(), value.clone());
        }
    }
    let size = meta.get("Size").and_then(Value::as_str).map(str::to_string).or_else(|| {
        let (width, height) = (meta.get("width")?.as_u64()?, meta.get("height")?.as_u64()?);
        Some(format!("{width}x{height}"))
    });
    if let Some(size) = size {
        params.insert("size".into(), json!(size));
    }
    let mut loras = Vec::new();
    for (list, weight) in [("resources", "weight"), ("additionalResources", "strength")] {
        for resource in meta.get(list).and_then(Value::as_array).into_iter().flatten() {
            if resource.get("type").and_then(Value::as_str).is_some_and(|kind| kind.eq_ignore_ascii_case("lora")) {
                let Some(name) = resource.get("name").and_then(model_name) else { continue };
                let weight = resource.get(weight).filter(|value| value.is_number() || value.is_string());
                loras.push(json!({ "name": name, "weight": weight }));
            }
        }
    }
    if !loras.is_empty() {
        params.insert("loras".into(), Value::Array(loras));
    }
    params
}

fn shown_example(image: &Image) -> Example {
    let level = adult_level(image.nsfw_level.unwrap_or(0));
    example(media(&image.url, image.width, image.height, image.kind.as_deref(), level), image.meta.as_ref())
}

fn feed_example(image: &FeedImage) -> Example {
    let level = adult_level(image.browsing_level.unwrap_or(0));
    example(media(&image.url, image.width, image.height, image.kind.as_deref(), level), image.meta.as_ref())
}

fn example(media: Media, meta: Option<&Value>) -> Example {
    let text = |key: &str| meta.and_then(|meta| meta.get(key)).and_then(Value::as_str).map(str::to_string);
    Example {
        media,
        prompt: text("prompt"),
        negative: text("negativePrompt"),
        params: meta.map(params).unwrap_or_default(),
    }
}

fn licence(model: &Model) -> Licence {
    let uses = match &model.allow_commercial_use {
        Some(CommercialUse::Many(uses)) => Some(uses.clone()),
        Some(CommercialUse::One(one)) => Some(vec![one.clone()]),
        None => None,
    };
    Licence {
        name: None,
        url: None,
        commercial: uses.map(|uses| uses.iter().any(|one| one != "None")),
        derivatives: model.allow_derivatives,
        credit_required: model.allow_no_credit.map(|free| !free),
    }
}

/// A model's page: `requireAuth` of the newest version and the examples with parameters people posted with it
/// come beside the creator's own pictures.
fn entry(model: Model, mini: Option<Mini>, feed: Option<Feed>, adult: bool) -> Entry {
    let card = card(&model, adult);
    let description = model.description.as_deref().and_then(text::html_to_text);
    let licence = licence(&model);
    let versions = model
        .model_versions
        .iter()
        .enumerate()
        .map(|(at, version)| {
            let needs_key = if at == 0 { mini.as_ref().map(|mini| mini.require_auth) } else { None };
            let mut examples: Vec<Example> = version.images.iter().map(shown_example).collect();
            if at == 0 {
                let mut shown: HashSet<String> = version.images.iter().filter_map(|image| picture_key(&image.url)).map(str::to_string).collect();
                for image in feed.iter().flat_map(|feed| &feed.items) {
                    if picture_key(&image.url).is_none_or(|key| shown.insert(key.to_string())) {
                        examples.push(feed_example(image));
                    }
                }
            }
            Version {
                id: version.id.to_string(),
                name: version.name.clone(),
                family: version.base_model.as_deref().and_then(families::of_civitai).map(str::to_string),
                base: version.base_model.clone(),
                published: version.published_at.clone(),
                access: access(version),
                triggers: version.trained_words.clone().unwrap_or_default(),
                files: version.files.iter().map(|one| file(one, needs_key)).collect(),
                examples,
                installed: None,
            }
        })
        .collect();
    Entry { card, description, licence, versions }
}

fn page(list: List, adult: bool) -> Page {
    let next = list.metadata.next_cursor.and_then(|cursor| match cursor {
        Value::String(text) if !text.is_empty() => Some(text),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    });
    Page { items: list.items.iter().map(|model| card(model, adult)).collect(), next }
}

// ---------------------------------------------------------------- requests

fn read<T: DeserializeOwned>(reply: &Reply, id: &str, keyed: bool) -> Result<T, CatalogError> {
    match reply.status {
        200..=299 => serde_json::from_slice(&reply.body).map_err(|error| CatalogError::BadResponse { source: ID.into(), detail: error.to_string() }),
        404 => Err(CatalogError::NotFound { source: ID.into(), id: id.to_string() }),
        401 | 403 if keyed => Err(CatalogError::KeyRefused { source: ID.into() }),
        401 | 403 => Err(CatalogError::KeyRequired { source: ID.into() }),
        status => Err(CatalogError::BadResponse { source: ID.into(), detail: format!("HTTP {status}: {}", reply.excerpt()) }),
    }
}

fn url(path: &str, params: &[(&str, String)]) -> Url {
    Url::parse_with_params(&format!("{API}{path}"), params).expect("a URL of constant parts")
}

pub(crate) fn search_url(query: &Query) -> Result<Url, CatalogError> {
    let sort = sort_word(query.sort).ok_or_else(|| CatalogError::UnsupportedSort { source: ID.into(), sort: query.sort.word().into() })?;
    let mut params = vec![("limit", query.limit.to_string()), ("sort", sort.to_string())];
    if let Some(period) = query.period {
        params.push(("period", period_word(period).to_string()));
    }
    // Civitai has a single text query, not an OR of names. Keep its baseModels
    // filter exact; a missing base is not proof of compatibility with a sibling.
    let text = query.text.as_deref().unwrap_or_default().trim();
    let by_name = match query.families.as_slice() {
        [id] => families::family(id).filter(|family| family.civitai.is_empty()),
        _ => None,
    };
    if let Some(family) = &by_name {
        let name = family.name;
        let term = if text.to_lowercase().contains(&name.to_lowercase()) { text.to_string() } else { format!("{name} {text}").trim_end().to_owned() };
        params.push(("query", term));
    } else if !text.is_empty() {
        params.push(("query", text.to_string()));
    }
    if let Some(kind) = query.kind {
        params.extend(types(kind).iter().map(|word| ("types", word.to_string())));
    }
    let bases: Vec<&str> = query.families.iter().filter_map(|id| families::family(id)).flat_map(|family| family.civitai).collect();
    if by_name.is_none() && !query.families.is_empty() && bases.is_empty() {
        return Err(CatalogError::UnsupportedFilter { source: ID.into(), filter: format!("family {}", query.families.join(",")) });
    }
    params.extend(bases.into_iter().map(|base| ("baseModels", base.to_string())));
    if query.adult {
        params.push(("nsfw", "true".into()));
    }
    if let Some(cursor) = &query.cursor {
        params.push(("cursor", cursor.clone()));
    }
    Ok(url("/models", &params))
}

async fn get<T: DeserializeOwned>(ctx: &Ctx<'_>, url: Url, id: &str) -> Result<T, CatalogError> {
    let reply = ctx.net.get(url, Auth { host: HOST, key: ctx.key.as_deref() }).await?;
    read(&reply, id, ctx.key.is_some())
}

async fn search(ctx: &Ctx<'_>, query: &Query) -> Result<Page, CatalogError> {
    let list: List = get(ctx, search_url(query)?, "").await?;
    Ok(page(list, query.adult))
}

async fn load(ctx: &Ctx<'_>, id: &str, adult: bool) -> Result<Entry, CatalogError> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(CatalogError::BadQuery { field: "id".into(), detail: "a Civitai model id is a number".into() });
    }
    let adult_flag: Vec<(&str, String)> = if adult { vec![("nsfw", "true".into())] } else { Vec::new() };
    let model: Model = get(ctx, url(&format!("/models/{id}"), &adult_flag), id).await?;
    let (mini, feed) = match model.model_versions.first() {
        Some(newest) => {
            let version = newest.id.to_string();
            let mini: Mini = get(ctx, url(&format!("/model-versions/mini/{version}"), &[]), &version).await?;
            let mut params = vec![("modelVersionId", version.clone()), ("withMeta", "true".into()), ("limit", FEED_EXAMPLES.to_string())];
            if adult {
                // Images use a level mask, unlike the boolean on /models.
                params.push(("browsingLevel", ALL_PUBLIC_LEVELS.to_string()));
            }
            let feed: Feed = get(ctx, url("/images", &params), &version).await?;
            (Some(mini), Some(feed))
        }
        None => (None, None),
    };
    Ok(entry(model, mini, feed, adult))
}

async fn check_key(ctx: &Ctx<'_>) -> Result<(), CatalogError> {
    let _: Value = get(ctx, url("/me", &[]), "me").await?;
    Ok(())
}

impl Source for Civitai {
    fn spec(&self) -> &'static Spec {
        &SPEC
    }

    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>> {
        Box::pin(search(ctx, query))
    }

    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>> {
        Box::pin(load(ctx, id, adult))
    }

    fn check_key<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>> {
        Box::pin(check_key(ctx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture<T: DeserializeOwned>(text: &str) -> T {
        serde_json::from_str(text).unwrap()
    }

    const LORA_LIST: &str = include_str!("../../tests/fixtures/catalog/civitai_models_lora.json");
    const ADULT_LIST: &str = include_str!("../../tests/fixtures/catalog/civitai_models_adult.json");
    const SDXL_LIST: &str = include_str!("../../tests/fixtures/catalog/civitai_models_sdxl.json");
    const MULTI: &str = include_str!("../../tests/fixtures/catalog/civitai_model_multi.json");
    const EARLY: &str = include_str!("../../tests/fixtures/catalog/civitai_model_early_access.json");
    const ADULT: &str = include_str!("../../tests/fixtures/catalog/civitai_model_adult.json");

    #[test]
    fn a_list_of_loras_becomes_cards_with_covers_and_a_cursor() {
        let page = page(fixture(LORA_LIST), false);
        assert_eq!(page.next.as_deref(), Some("27020|483|565034"));
        assert_eq!(page.items.len(), 3);
        let card = &page.items[1];
        assert_eq!((card.id.as_str(), card.name.as_str()), ("2761113", "Krea 2 Identity Edit"));
        assert_eq!((card.kind, card.sub_kind.as_deref()), (Kind::Lora, Some("LORA")));
        assert_eq!((card.base.as_deref(), card.family.as_deref()), (Some("Krea 2"), Some("krea2-raw")));
        assert_eq!(card.author.as_deref(), Some("conrad_locke"));
        assert_eq!(card.access, Some(Access::Open));
        assert_eq!(card.url, "https://civitai.com/models/2761113");
        assert!(card.downloads.unwrap() > 0 && card.likes.unwrap() > 0);
        let cover = card.cover.as_ref().unwrap();
        assert!(cover.url.starts_with("https://image.civitai.com/"));
        assert!(cover.width.is_some() && cover.height.is_some());
        assert!(page.items.iter().all(|card| card.cover.is_some()));
    }


    #[test]
    fn a_card_of_a_recorded_search_is_marked_by_the_versions_the_site_lists_with_it() {
        struct Have(String);
        impl crate::catalog::Installed for Have {
            fn by_sha256(&self, sha256: &str) -> Option<String> {
                (sha256 == self.0).then(|| "asset".to_string())
            }
            fn by_page(&self, _source: &str, _entry: &str) -> Option<String> {
                None
            }
        }
        let page = page(fixture(LORA_LIST), false);
        let card = &page.items[1];
        assert_eq!(card.versions.len(), 4, "the site lists every version with the card, newest first");
        assert!(card.versions.iter().all(|version| version.base.as_deref() == Some("Krea 2") && !version.hashes.is_empty()));
        let marked = |hash: &str| {
            let mut card = card.clone();
            card.mark_installed(&Have(hash.to_string()));
            (card.installed.is_some(), card.mark)
        };
        assert_eq!(marked(&card.versions[3].hashes[0]), (true, Some("outdated")), "the oldest version is here: newer ones of the same base exist");
        assert_eq!(marked(&card.versions[0].hashes[0]), (true, Some("installed")));
        assert_eq!(marked(&"0".repeat(64)), (false, None));
    }

    #[test]
    fn all_public_image_levels_survive_the_civitai_feed() {
        assert_eq!(ALL_PUBLIC_LEVELS, 31);
        for (bits, expected) in [(1, 0), (2, 1), (4, 2), (8, 3), (16, 4)] {
            let image: FeedImage = serde_json::from_value(serde_json::json!({
                "url": "https://image.civitai.com/example.jpeg",
                "browsingLevel": bits,
                "nsfwLevel": if bits >= 8 { "X" } else { "None" }
            })).unwrap();
            assert_eq!(feed_example(&image).media.adult_level, expected);
        }
    }

    #[test]
    fn an_adult_list_keeps_the_levels_and_links_to_the_adult_site() {
        let page = page(fixture(ADULT_LIST), true);
        let card = page.items.iter().find(|card| card.id == "1952560").unwrap();
        assert_eq!(card.adult_level, 4, "nsfwLevel 60 has the XXX bit");
        assert_eq!(card.family.as_deref(), Some("qwen-image-21"));
        assert_eq!(card.url, "https://civitai.red/models/1952560");
        assert_eq!(adult_level(1), 0);
        assert_eq!(adult_level(7), 2);
        assert_eq!(adult_level(31), 4);
    }

    #[test]
    fn a_base_without_a_family_is_said_and_kept() {
        let page = page(fixture(SDXL_LIST), false);
        let card = &page.items[0];
        assert_eq!((card.kind, card.base.as_deref(), card.family.as_deref()), (Kind::Checkpoint, Some("SDXL 1.0"), None));
    }

    #[test]
    fn a_page_with_several_versions_and_files() {
        let mini: Mini = fixture(include_str!("../../tests/fixtures/catalog/civitai_mini_open.json"));
        let feed: Feed = fixture(include_str!("../../tests/fixtures/catalog/civitai_images_empty.json"));
        let entry = entry(fixture(MULTI), Some(mini), Some(feed), false);
        assert_eq!(entry.versions.len(), 4);
        let description = entry.description.as_deref().unwrap();
        assert!(description.starts_with("Krea 2 Identity Edit V2 + General Edit V2\n"), "{description}");
        assert!(!description.contains("<p>") && !description.contains("<a ") && !description.contains("</"), "{description}");
        assert!(description.contains("currently <$1M/yr"), "entities are decoded");
        assert_eq!(entry.licence, Licence { name: None, url: None, commercial: Some(true), derivatives: Some(true), credit_required: Some(true) });
        let newest = &entry.versions[0];
        assert_eq!((newest.id.as_str(), newest.name.as_str()), ("3409322", "v2.0"));
        assert_eq!(newest.files.len(), 2);
        let primary = newest.files.iter().find(|file| file.primary).unwrap();
        assert_eq!(primary.name, "krea2_general_edit_v2.safetensors");
        assert_eq!(primary.sha256.as_deref(), Some("fb5315477444c8df6dea2ad347a852bd90e97ab0f9109f4100a39714a7a09356"));
        assert_eq!(primary.format, super::super::FileFormat::Safetensors);
        assert!(primary.bytes > 1_000_000_000 && primary.url.starts_with("https://civitai.com/api/download/models/3409322"));
        assert!(newest.files.iter().all(|file| file.needs_key == Some(true)), "the site says requireAuth");
        assert!(entry.versions[1].files.len() == 3 && entry.versions[1].files.iter().all(|file| file.needs_key.is_none()));
        assert!(newest.examples.iter().any(|example| example.media.kind == MediaKind::Video));
        assert!(newest.examples.iter().all(|example| example.prompt.is_none()));
        let picture = newest.examples.iter().find(|example| example.media.kind == MediaKind::Image).unwrap();
        assert!(picture.media.preview_url.as_deref().is_some_and(|url| url.contains("/width=450/")));
    }

    #[test]
    fn early_access_says_until_when_and_its_files_need_a_key() {
        let mini: Mini = fixture(include_str!("../../tests/fixtures/catalog/civitai_mini_early_access.json"));
        let feed: Feed = fixture(include_str!("../../tests/fixtures/catalog/civitai_images_empty.json"));
        let entry = entry(fixture(EARLY), Some(mini), Some(feed), false);
        let version = &entry.versions[0];
        assert_eq!(version.access, Access::Early { until: Some("2026-11-18T19:26:25.711Z".into()) });
        assert_eq!(json!(version.access), json!({ "kind": "early_access", "until": "2026-11-18T19:26:25.711Z" }), "the word the window reads");
        assert_eq!(entry.card.access, Some(version.access.clone()));
        assert_eq!(version.triggers, vec!["@irokohaku".to_string()]);
        assert_eq!(version.files[0].needs_key, Some(true));
        assert_eq!(version.family, None, "Anima has no recipe in the program");
        assert_eq!(version.base.as_deref(), Some("Anima"));
    }

    #[test]
    fn creator_and_feed_share_normalized_checkpoint_metadata() {
        let row = json!({
            "url": "https://image.civitai.com/a/fixture/preview.png",
            "meta": {
                "prompt": "a garden", "negativePrompt": "fog", "steps": 9,
                "resources": [
                    {"type":"lora", "name":"style", "hash":"1111111111", "weight":0.5},
                    {"type":"Checkpoint", "name":"folder\\Bright-Q4_K_M.gguf", "hash":"ABCD012345"}
                ],
                "raw": {"private":"never copy me"}
            }
        });
        let shown = shown_example(&serde_json::from_value(row.clone()).unwrap());
        let feed = feed_example(&serde_json::from_value(row).unwrap());
        assert_eq!(shown.prompt.as_deref(), Some("a garden"));
        assert_eq!(shown.negative.as_deref(), Some("fog"));
        assert_eq!(shown.params, feed.params);
        assert_eq!(shown.params["model"], "Bright-Q4_K_M.gguf");
        assert_eq!(shown.params["model_hash"], "abcd012345");
        assert_eq!(shown.params["quant"], "Q4_K_M");
        assert_eq!(shown.params["loras"][0]["name"], "style");
        assert!(!shown.params.contains_key("raw"));
    }

    #[test]
    fn checkpoint_lookup_does_not_mix_models_or_pass_untrusted_objects() {
        let direct = params(&json!({
            "Model":"Current", "hashes":{"model":"AABBCCDDEE"}, "quant":"q8_0",
            "resources":[{"type":"model", "name":"Other", "hash":"8888888888"}]
        }));
        assert_eq!(direct["model"], "Current");
        assert_eq!(direct["model_hash"], "aabbccddee");
        assert_eq!(direct["quant"], "Q8_0");
        let fallback = params(&json!({"resources":[{"type":"model", "name":"Sky", "hash":"FF00112233"}]}));
        assert_eq!(fallback["model"], "Sky");
        assert_eq!(fallback["model_hash"], "ff00112233");
        assert!(!fallback.contains_key("quant"));
        assert!(params(&json!({
            "Model":"https://example.invalid/x", "Model hash":"not a hash", "quant":{"value":"Q8_0"},
            "steps":{"raw":"unexpected"}, "resources":[
                {"type":"model","name":"One"}, {"type":"checkpoint","name":"Two"},
                {"type":"lora","name":{"raw":"payload"}}
            ]
        })).is_empty());
    }

    #[test]
    fn examples_with_parameters_come_after_the_creators_pictures() {
        let mini: Mini = fixture(include_str!("../../tests/fixtures/catalog/civitai_mini_adult.json"));
        let feed: Feed = fixture(include_str!("../../tests/fixtures/catalog/civitai_images_adult.json"));
        let entry = entry(fixture(ADULT), Some(mini), Some(feed), true);
        let examples = &entry.versions[0].examples;
        assert_eq!(examples.len(), 3 + 3);
        assert!(examples[..3].iter().all(|example| example.prompt.is_none()));
        let with_prompt = examples.iter().find(|example| example.prompt.is_some()).unwrap();
        assert!(with_prompt.params.contains_key("steps") && with_prompt.params.contains_key("seed"));
        assert_eq!(with_prompt.params["model"], "feralFurry_v20");
        assert_eq!(with_prompt.params["model_hash"], "3cd56cbb5c");
        assert!(examples.iter().any(|example| example.negative.is_some()));
        let named = examples.iter().find_map(|example| example.params.get("loras")).unwrap();
        assert!(named[0]["name"].is_string() && named[0]["weight"].is_number(), "{named}");
        assert!(examples.iter().any(|example| example.media.adult_level >= 2));
        assert_eq!(entry.card.adult_level, 4);
    }

    #[test]
    fn the_search_asks_only_for_what_the_query_says() {
        let query = Query { kind: Some(Kind::Lora), families: vec!["krea2-raw".into(), "krea2-turbo".into()], period: Some(Period::Month), ..Query::default() };
        let url = search_url(&query).unwrap().to_string();
        assert!(url.contains("types=LORA&types=LoCon&types=DoRA"), "{url}");
        assert!(url.contains("baseModels=Krea+2&baseModels=Krea+2+Turbo") || url.contains("baseModels=Krea+2+Turbo&baseModels=Krea+2"), "{url}");
        assert!(url.contains("sort=Most+Downloaded") && url.contains("period=Month"), "{url}");
        assert!(!url.contains("nsfw"), "without the switch the request is as the API answers by default: {url}");
        let adult = search_url(&Query { adult: true, ..Query::default() }).unwrap().to_string();
        assert!(adult.contains("nsfw=true"), "{adult}");
    }

    #[test]
    fn missing_civitai_base_uses_one_name_query_without_claiming_compatibility() {
        assert!(families::name_only_families().contains(&"p-h3-image"));
        for (id, text, expected) in [
            ("p-h3-image", "", "P-H3-Image"),
            ("p-h3-image", "  ink & oil ", "P-H3-Image ink & oil"),
            ("p-h3-image", "p-h3-image", "p-h3-image"),
            ("qwen-image-21-turbo", "", "Qwen-Image 2.1 Turbo"),
        ] {
            let url = search_url(&Query { families: vec![id.into()], text: Some(text.into()), kind: Some(Kind::Lora), cursor: Some("next".into()), ..Query::default() }).unwrap();
            let params = url.query_pairs().collect::<Vec<_>>();
            assert_eq!(params.iter().filter(|(k, _)| k == "query").map(|(_, v)| v.as_ref()).collect::<Vec<_>>(), [expected]);
            assert!(!params.iter().any(|(k, _)| k == "baseModels"));
            assert!(params.iter().any(|(k, v)| k == "types" && v == "LORA"));
            assert!(params.iter().any(|(k, v)| k == "cursor" && v == "next"));
        }
        let none = search_url(&Query { families: vec!["unknown".into()], ..Query::default() }).unwrap_err();
        assert_eq!(none.code(), "unsupported_filter");
    }

    #[test]
    fn a_status_is_read_as_what_it_means() {
        let missing = Reply::status(404, include_str!("../../tests/fixtures/catalog/civitai_not_found.json"));
        assert_eq!(read::<Value>(&missing, "999999999", false).unwrap_err().code(), "not_found");
        assert_eq!(read::<Value>(&Reply::status(401, "{}"), "1", false).unwrap_err().code(), "key_required");
        assert_eq!(read::<Value>(&Reply::status(401, "{}"), "1", true).unwrap_err().code(), "key_refused");
        assert_eq!(read::<Model>(&Reply::ok("{\"id\":1}"), "1", false).err().map(|error| error.code()), Some("bad_response"));
    }
}
