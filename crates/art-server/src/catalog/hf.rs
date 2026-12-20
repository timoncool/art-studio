//! Hugging Face through the Hub API (`huggingface.co/api/models`). Its JSON stays in this file.

use futures_util::future::BoxFuture;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use reqwest::Url;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::families;
use super::net::{Auth, Reply};
use super::source::{Ctx, Source, Spec};
use super::text;
use super::{Access, Card, CatalogError, Entry, Example, FileRef, Kind, Licence, Media, MediaKind, Page, Query, Sort, Version};

const ID: &str = "hf";
// Browse before a compatible signed engine has passed the generation gate.
// This identifier is not an installed family or a claim of runtime compatibility.
pub(super) const PREVIEW_FAMILY: &str = "ideogram4-6";
const PREVIEW_REPO: &str = "ideogram-ai/Ideogram-4.6-dev";
const HOST: &str = "huggingface.co";
const SITE: &str = "https://huggingface.co";
/// The only adult mark of the Hub: a tag, without a degree.
const ADULT_TAG: &str = "not-for-all-audiences";
/// The level a repository with the adult tag gets: explicit.
const ADULT_LEVEL: u8 = 3;
const RELATIONS: &[&str] = &["adapter", "finetune", "quantized", "merge"];
const MODEL_FILES: &[&str] = &["safetensors", "gguf", "sft", "ckpt", "pt", "pth", "bin", "onnx"];
const PICTURES: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];
const VIDEOS: &[&str] = &["mp4", "webm"];
const PATH: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');

static SPEC: Spec = Spec {
    id: ID,
    name: "Hugging Face",
    needs_key_for: &["gated", "private"],
    environment_variable: "HF_TOKEN",
    key_host: HOST,
    adult_toggle: false,
    many_families: false,
    sorts: &[Sort::Downloads, Sort::Newest],
    periods: false,
};

pub(crate) struct HuggingFace;

// ---------------------------------------------------------------- the site's JSON

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: String,
    author: Option<String>,
    sha: Option<String>,
    downloads: Option<u64>,
    likes: Option<u64>,
    last_modified: Option<String>,
    /// `false`, `"auto"` or `"manual"`.
    #[serde(default)]
    gated: Value,
    #[serde(default)]
    tags: Vec<String>,
    pipeline_tag: Option<String>,
    card_data: Option<Value>,
    siblings: Option<Vec<Sibling>>,
}

#[derive(Deserialize)]
struct Sibling {
    rfilename: String,
    size: Option<u64>,
    lfs: Option<Lfs>,
}

#[derive(Deserialize)]
struct Lfs {
    sha256: String,
}

// ---------------------------------------------------------------- mapping

fn extension(path: &str) -> String {
    path.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase()).unwrap_or_default()
}

fn encoded(path: &str) -> String {
    path.split('/').map(|segment| utf8_percent_encode(segment, PATH).to_string()).collect::<Vec<_>>().join("/")
}

fn resolve(repo: &str, revision: &str, path: &str) -> String {
    format!("{SITE}/{repo}/resolve/{revision}/{}", encoded(path))
}

/// The base a repository names in its tags: the first one with a relation (`base_model:adapter:<repo>`), else
/// the first plain `base_model:<repo>`.
fn base(tags: &[String]) -> (Option<&str>, Option<&str>) {
    let mut plain = None;
    for tag in tags {
        let Some(rest) = tag.strip_prefix("base_model:") else { continue };
        match rest.split_once(':') {
            Some((relation, repo)) if RELATIONS.contains(&relation) => return (Some(relation), Some(repo)),
            _ if plain.is_none() => plain = Some(rest),
            _ => {}
        }
    }
    (None, plain)
}

fn kind(relation: Option<&str>, model: &Model) -> Kind {
    match relation {
        Some("adapter") => Kind::Lora,
        Some(_) => Kind::Checkpoint,
        None if model.tags.iter().any(|tag| tag == "lora") => Kind::Lora,
        None if matches!(model.pipeline_tag.as_deref(), Some("text-to-image" | "image-to-image")) => Kind::Checkpoint,
        None => Kind::Other,
    }
}

fn adult_level(model: &Model) -> u8 {
    if model.tags.iter().any(|tag| tag == ADULT_TAG) {
        ADULT_LEVEL
    } else {
        0
    }
}

fn access(model: &Model) -> Access {
    match &model.gated {
        Value::String(_) | Value::Bool(true) => Access::Gated,
        _ => Access::Open,
    }
}

fn card_text<'a>(model: &'a Model, key: &str) -> Option<&'a str> {
    model.card_data.as_ref()?.get(key)?.as_str().filter(|text| !text.trim().is_empty())
}

fn media_of(url: String, kind: MediaKind, level: u8) -> Media {
    Media { url, width: None, height: None, kind, preview_url: None, adult_level: level }
}

/// The examples of a card: the widget's pictures with their prompts, then the other pictures of the repository.
fn examples(model: &Model) -> Vec<Example> {
    let level = adult_level(model);
    let mut examples = Vec::new();
    let widgets = model.card_data.as_ref().and_then(|card| card.get("widget")).and_then(Value::as_array);
    for widget in widgets.into_iter().flatten() {
        let Some(url) = widget.get("output").and_then(|output| output.get("url")).and_then(Value::as_str) else { continue };
        let url = if url.starts_with("http://") || url.starts_with("https://") { url.to_string() } else { resolve(&model.id, "main", url) };
        let kind = if VIDEOS.contains(&extension(&url).as_str()) { MediaKind::Video } else { MediaKind::Image };
        let prompt = widget.get("text").and_then(Value::as_str)
            .map(|text| text.trim_start_matches("UNICODE\0").trim())
            .filter(|text| !text.is_empty() && *text != "-").map(str::to_string);
        examples.push(Example { media: media_of(url, kind, level), prompt, negative: None, params: Map::new() });
    }
    for sibling in model.siblings.iter().flatten() {
        let extension = extension(&sibling.rfilename);
        let kind = if PICTURES.contains(&extension.as_str()) {
            MediaKind::Image
        } else if VIDEOS.contains(&extension.as_str()) {
            MediaKind::Video
        } else {
            continue;
        };
        let url = resolve(&model.id, "main", &sibling.rfilename);
        if examples.iter().any(|example: &Example| example.media.url == url) {
            continue;
        }
        examples.push(Example { media: media_of(url, kind, level), prompt: None, negative: None, params: Map::new() });
    }
    examples
}

fn card(model: &Model) -> Card {
    let (relation, base) = base(&model.tags);
    let name = model.id.split_once('/').map_or(model.id.as_str(), |(_, name)| name).to_string();
    Card {
        source: ID,
        id: model.id.clone(),
        name,
        author: model.author.clone().or_else(|| model.id.split_once('/').map(|(owner, _)| owner.to_string())),
        kind: kind(relation, model),
        sub_kind: relation.map(str::to_string),
        base: base.map(str::to_string),
        // an original repository is its family itself
        family: base.and_then(families::of_hf).or_else(|| families::of_hf(&model.id)).map(str::to_string),
        adult_level: adult_level(model),
        cover: examples(model).into_iter().next().map(|example| example.media),
        downloads: model.downloads,
        likes: model.likes,
        updated: model.last_modified.clone(),
        access: Some(access(model)),
        url: format!("{SITE}/{}", model.id),
        installed: None,
        mark: None,
        hashes: model.siblings.iter().flatten().filter_map(|sibling| sibling.lfs.as_ref()).map(|lfs| lfs.sha256.to_ascii_lowercase()).collect(),
        // a repository is one version: the site lists no earlier ones to compare with
        versions: Vec::new(),
    }
}

fn triggers(model: &Model) -> Vec<String> {
    match model.card_data.as_ref().and_then(|card| card.get("instance_prompt")) {
        Some(Value::String(text)) if !text.trim().is_empty() => vec![text.trim().to_string()],
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn licence(model: &Model) -> Licence {
    let named = card_text(model, "license_name").map(str::to_string).or_else(|| {
        match model.card_data.as_ref()?.get("license")? {
            Value::String(text) => Some(text.clone()),
            Value::Array(items) => items.first().and_then(Value::as_str).map(str::to_string),
            _ => None,
        }
    });
    Licence { name: named, url: card_text(model, "license_link").map(str::to_string), commercial: None, derivatives: None, credit_required: None }
}

fn entry(model: Model, readme: Option<String>) -> Result<Entry, CatalogError> {
    let card = card(&model);
    let revision = model.sha.clone().unwrap_or_else(|| "main".into());
    let gated = matches!(card.access, Some(Access::Gated));
    let model_files: Vec<&Sibling> =
        model.siblings.iter().flatten().filter(|sibling| MODEL_FILES.contains(&extension(&sibling.rfilename).as_str())).collect();
    let mut files = Vec::new();
    for sibling in &model_files {
        let bytes = sibling.size.ok_or_else(|| CatalogError::BadResponse { source: ID.into(), detail: format!("{} has no size", sibling.rfilename) })?;
        files.push(FileRef {
            name: sibling.rfilename.clone(),
            bytes,
            sha256: sibling.lfs.as_ref().map(|lfs| lfs.sha256.to_ascii_lowercase()),
            format: text::format(&sibling.rfilename, None),
            quant: text::quant(&sibling.rfilename),
            primary: model_files.len() == 1,
            url: resolve(&model.id, &revision, &sibling.rfilename),
            needs_key: Some(gated),
            safetensors_header: None,
            installed: None,
        });
    }
    let version = Version {
        id: revision,
        name: "main".into(),
        base: card.base.clone(),
        family: card.family.clone(),
        published: model.last_modified.clone(),
        access: access(&model),
        triggers: triggers(&model),
        files,
        examples: examples(&model),
        installed: None,
    };
    Ok(Entry { description: readme.as_deref().and_then(text::markdown_to_text), licence: licence(&model), versions: vec![version], card })
}

/// The cursor of the next page from the `Link` header.
fn next_cursor(link: Option<&str>) -> Option<String> {
    link?.split(',').find(|part| part.contains("rel=\"next\"")).and_then(|part| {
        let address = part.split_once('<')?.1.split_once('>')?.0;
        Url::parse(address).ok()?.query_pairs().find(|(name, _)| name == "cursor").map(|(_, value)| value.into_owned())
    })
}

// ---------------------------------------------------------------- requests

fn failed(reply: &Reply, id: &str, keyed: bool) -> CatalogError {
    match reply.status {
        404 => CatalogError::NotFound { source: ID.into(), id: id.to_string() },
        401 | 403 if reply.error_code.as_deref() == Some("GatedRepo") => CatalogError::Gated { url: format!("{SITE}/{id}") },
        401 | 403 if keyed => CatalogError::KeyRefused { source: ID.into() },
        // the Hub answers 401 to an anonymous request for a repository that does not exist or is private
        401 => CatalogError::NotFound { source: ID.into(), id: id.to_string() },
        403 => CatalogError::KeyRequired { source: ID.into() },
        status => CatalogError::BadResponse { source: ID.into(), detail: format!("HTTP {status}: {}", reply.excerpt()) },
    }
}

fn read<T: DeserializeOwned>(reply: &Reply, id: &str, keyed: bool) -> Result<T, CatalogError> {
    if !(200..=299).contains(&reply.status) {
        return Err(failed(reply, id, keyed));
    }
    serde_json::from_slice(&reply.body).map_err(|error| CatalogError::BadResponse { source: ID.into(), detail: error.to_string() })
}

pub(crate) fn search_url(query: &Query) -> Result<Url, CatalogError> {
    let unsupported = |filter: &str| CatalogError::UnsupportedFilter { source: ID.into(), filter: filter.into() };
    let family = query.families.first().and_then(|id| {
        // Derivatives reference the original model, not the Comfy packaging used for installation.
        match id.as_str() {
            PREVIEW_FAMILY => Some(PREVIEW_REPO),
            "p-h3-image" => Some(families::PRUNA_REPO),
            _ => families::family(id).map(|f| f.hf),
        }
    });
    let filters: Vec<String> = match (family, query.kind) {
        (Some(family), Some(Kind::Lora)) => vec![format!("base_model:adapter:{family}")],
        // The Hub's parent tag includes fine-tunes, merges and quantizations.
        (Some(family), Some(Kind::Checkpoint) | None) => vec![format!("base_model:{family}")],
        (None, Some(Kind::Lora)) => vec!["lora".into(), "text-to-image".into()],
        (None, Some(Kind::Checkpoint)) => vec!["gguf".into(), "text-to-image".into()],
        (None, None) => vec!["text-to-image".into()],
        (_, Some(_)) => return Err(unsupported("kind")),
    };
    let sort = match query.sort {
        Sort::Downloads => "downloads",
        Sort::Newest => "createdAt",
        Sort::Rating | Sort::Relevance => return Err(CatalogError::UnsupportedSort { source: ID.into(), sort: query.sort.word().into() }),
    };
    let mut params: Vec<(&str, String)> = Vec::new();
    if let Some(text) = query.text.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        params.push(("search", text.to_string()));
    }
    params.extend(filters.into_iter().map(|filter| ("filter", filter)));
    params.extend([("sort", sort.to_string()), ("direction", "-1".into()), ("limit", query.limit.to_string()), ("full", "true".into()), ("cardData", "true".into())]);
    if let Some(cursor) = &query.cursor {
        params.push(("cursor", cursor.clone()));
    }
    Ok(Url::parse_with_params(&format!("{SITE}/api/models"), &params).expect("a URL of constant parts"))
}

fn is_repo_id(id: &str) -> bool {
    let part = |text: &str| !text.is_empty() && text != "." && text != ".." && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte));
    id.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name) && !id.contains(".."))
}

async fn search(ctx: &Ctx<'_>, query: &Query) -> Result<Page, CatalogError> {
    let mut page = query.clone();
    let checkpoint = query.kind == Some(Kind::Checkpoint) && !query.families.is_empty();
    // Skip adapter-only pages without discarding the Hub cursor or scanning an unbounded feed.
    for attempt in 0..4 {
        let reply = ctx.net.get(search_url(&page)?, Auth { host: HOST, key: ctx.key.as_deref() }).await?;
        let models: Vec<Model> = read(&reply, "", ctx.key.is_some())?;
        let items: Vec<_> = models.iter().map(card).filter(|item| !checkpoint || item.kind == Kind::Checkpoint).collect();
        let next = next_cursor(reply.link.as_deref()).filter(|cursor| Some(cursor) != page.cursor.as_ref());
        if !items.is_empty() || next.is_none() || attempt == 3 || !checkpoint {
            return Ok(Page { items, next });
        }
        page.cursor = next;
    }
    unreachable!()
}

async fn load(ctx: &Ctx<'_>, id: &str) -> Result<Entry, CatalogError> {
    if !is_repo_id(id) {
        return Err(CatalogError::BadQuery { field: "id".into(), detail: "a Hugging Face repository is owner/name".into() });
    }
    let auth = || Auth { host: HOST, key: ctx.key.as_deref() };
    let url = Url::parse(&format!("{SITE}/api/models/{id}?blobs=true")).expect("a checked repository id");
    let model: Model = read(&ctx.net.get(url, auth()).await?, id, ctx.key.is_some())?;
    // the card of a gated repository is behind its terms; the page says it is gated instead
    let readme = if matches!(access(&model), Access::Gated) {
        None
    } else {
        let url = Url::parse(&format!("{SITE}/{id}/raw/main/README.md")).expect("a checked repository id");
        let reply = ctx.net.get(url, auth()).await?;
        match reply.status {
            200..=299 => Some(String::from_utf8_lossy(&reply.body).into_owned()),
            404 => None,
            _ => return Err(failed(&reply, id, ctx.key.is_some())),
        }
    };
    entry(model, readme)
}

async fn check_key(ctx: &Ctx<'_>) -> Result<(), CatalogError> {
    let url = Url::parse(&format!("{SITE}/api/whoami-v2")).expect("a constant URL");
    let reply = ctx.net.get(url, Auth { host: HOST, key: ctx.key.as_deref() }).await?;
    match reply.status {
        200..=299 => Ok(()),
        401 | 403 => Err(CatalogError::KeyRefused { source: ID.into() }),
        _ => Err(failed(&reply, "whoami", true)),
    }
}

impl Source for HuggingFace {
    fn spec(&self) -> &'static Spec {
        &SPEC
    }

    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>> {
        Box::pin(search(ctx, query))
    }

    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, _adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>> {
        Box::pin(load(ctx, id))
    }

    fn check_key<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>> {
        Box::pin(check_key(ctx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::FileFormat;

    fn fixture<T: DeserializeOwned>(text: &str) -> T {
        serde_json::from_str(text).unwrap()
    }

    const LORAS: &str = include_str!("../../tests/fixtures/catalog/hf_models_lora.json");
    const ADULT_LIST: &str = include_str!("../../tests/fixtures/catalog/hf_models_adult.json");
    const GGUF: &str = include_str!("../../tests/fixtures/catalog/hf_model_gguf.json");
    const GATED: &str = include_str!("../../tests/fixtures/catalog/hf_model_gated.json");
    const LORA: &str = include_str!("../../tests/fixtures/catalog/hf_model_lora.json");
    const README: &str = include_str!("../../tests/fixtures/catalog/hf_model_lora_readme.md");

    #[test]
    fn loras_of_a_family_become_cards() {
        let models: Vec<Model> = fixture(LORAS);
        let cards: Vec<Card> = models.iter().map(card).collect();
        assert_eq!(cards[0].id, "lightx2v/Qwen-Image-2.1-Lightning");
        assert_eq!((cards[0].name.as_str(), cards[0].author.as_deref()), ("Qwen-Image-2.1-Lightning", Some("lightx2v")));
        for card in &cards {
            assert_eq!((card.kind, card.sub_kind.as_deref()), (Kind::Lora, Some("adapter")));
            assert_eq!((card.base.as_deref(), card.family.as_deref()), (Some("Qwen/Qwen-Image-2.1"), Some("qwen-image-21")));
            assert_eq!(card.access, Some(Access::Open));
            assert_eq!(card.url, format!("https://huggingface.co/{}", card.id));
        }
        assert!(cards.windows(2).all(|pair| pair[0].downloads >= pair[1].downloads), "most downloaded first");
    }

    #[test]
    fn the_adult_tag_is_marked_not_hidden() {
        let models: Vec<Model> = fixture(ADULT_LIST);
        let card = card(&models[0]);
        assert_eq!(card.adult_level, ADULT_LEVEL);
        let cover = card.cover.unwrap();
        assert_eq!(cover.url, "https://huggingface.co/f23gg/NSFW-LORA-Qwen-Image-2.1/resolve/main/images/CopyQ.yzlOCU.png");
        assert_eq!(cover.adult_level, ADULT_LEVEL);
    }

    #[test]
    fn a_gguf_repository_lists_every_quant_with_size_and_hash() {
        let entry = entry(fixture(GGUF), None).unwrap();
        assert_eq!((entry.card.kind, entry.card.family.as_deref()), (Kind::Checkpoint, Some("qwen-image-21")));
        let files = &entry.versions[0].files;
        assert_eq!(files.len(), 12);
        let quants: Vec<&str> = files.iter().map(|file| file.quant.as_deref().unwrap()).collect();
        for wanted in ["F16", "Q2_K", "Q3_K_M", "Q3_K_S", "Q3_K_XL", "Q4_K_M", "Q4_K_S", "Q5_K_M", "Q5_K_S", "Q6_K", "Q6_K_XL", "Q8_0"] {
            assert!(quants.contains(&wanted), "{wanted} in {quants:?}");
        }
        let q4 = files.iter().find(|file| file.quant.as_deref() == Some("Q4_K_M")).unwrap();
        assert_eq!((q4.format, q4.bytes, q4.primary, q4.needs_key), (FileFormat::Gguf, 4_199_565_024, false, Some(false)));
        assert_eq!(q4.sha256.as_ref().map(String::len), Some(64));
        assert!(q4.url.starts_with("https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/") && q4.url.ends_with("/qwen-image-2.1-Q4_K_M.gguf"));
        assert!(!q4.url.contains("/main/"), "the address is pinned to the revision");
        assert_eq!(entry.licence.name.as_deref(), Some("qwen-research"));
        assert_eq!(entry.licence.url.as_deref(), Some("https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE"));
        let examples = &entry.versions[0].examples;
        assert!(examples[0].prompt.as_deref().is_some_and(|prompt| prompt.contains("barista")));
        assert_eq!(examples.len(), 5, "two widget pictures with prompts and three more pictures of the repository");
    }

    #[test]
    fn a_gated_repository_says_so_and_its_files_need_a_key() {
        let entry = entry(fixture(GATED), None).unwrap();
        assert_eq!(entry.card.access, Some(Access::Gated));
        assert_eq!(entry.versions[0].access, Access::Gated);
        assert!(entry.versions[0].files.iter().all(|file| file.needs_key == Some(true)));
        assert_eq!(entry.licence.name.as_deref(), Some("krea-2-community-license"));
        assert_eq!((entry.card.base.as_deref(), entry.card.family.as_deref()), (None, Some("krea2-raw")), "the original is its family");
        assert!(entry.versions[0].examples.iter().any(|example| example.prompt.is_some()));
    }

    #[test]
    fn a_lora_page_reads_its_card_without_markup() {
        let entry = entry(fixture(LORA), Some(README.to_string())).unwrap();
        let description = entry.description.unwrap();
        assert!(description.starts_with("# NSFW LORA Qwen Image 2.1") && !description.contains('<'), "{description}");
        let file = &entry.versions[0].files[0];
        assert_eq!(file.name, "NSFW Qwen Lora.safetensors");
        assert!(file.primary && file.url.ends_with("/NSFW%20Qwen%20Lora.safetensors"), "{}", file.url);
        assert_eq!(entry.card.adult_level, ADULT_LEVEL);
        assert_eq!(entry.versions[0].examples.len(), 1, "the widget's picture is not listed twice");
    }

    #[test]
    fn pruna_renamed_its_hf_base_but_old_cards_still_resolve() {
        for base in ["PrunaAI/P-H3-Image", "PrunaAI/P-Image-OSS"] {
            assert_eq!(families::of_hf(base), Some("p-h3-image"));
        }
        let query = Query { kind: Some(Kind::Lora), families: vec!["p-h3-image".into()], ..Query::default() };
        let url = search_url(&query).unwrap();
        assert!(url.query_pairs().any(|(k, v)| k == "filter" && v == "base_model:adapter:PrunaAI/P-Image-OSS"));
    }

    #[test]
    fn the_search_uses_the_hubs_base_model_filters() {
        let query = Query { kind: Some(Kind::Lora), families: vec!["qwen-image-21".into()], ..Query::default() };
        let url = search_url(&query).unwrap();
        let pairs: Vec<(String, String)> = url.query_pairs().map(|(a, b)| (a.into_owned(), b.into_owned())).collect();
        assert!(pairs.contains(&("filter".into(), "base_model:adapter:Qwen/Qwen-Image-2.1".into())), "{url}");
        assert!(pairs.contains(&("sort".into(), "downloads".into())) && pairs.contains(&("direction".into(), "-1".into())));
        let checkpoints = Query { kind: Some(Kind::Checkpoint), families: vec!["krea2-turbo".into()], ..Query::default() };
        assert!(search_url(&checkpoints).unwrap().as_str().contains("base_model%3Akrea%2FKrea-2-Turbo"));
        assert_eq!(search_url(&Query { kind: Some(Kind::Vae), ..Query::default() }).unwrap_err().code(), "unsupported_filter");
        assert_eq!(search_url(&Query { sort: Sort::Rating, ..Query::default() }).unwrap_err().code(), "unsupported_sort");
    }

    #[test]
    fn browse_new_family_and_find_older_checkpoint_derivatives_without_loras() {
        let query = Query { kind: Some(Kind::Checkpoint), families: vec![PREVIEW_FAMILY.into()], ..Query::default() };
        let url = search_url(&query).unwrap();
        assert!(url.query_pairs().any(|(key, value)| key == "filter" && value == format!("base_model:{PREVIEW_REPO}")));
        for (relation, expected) in [("finetune", Kind::Checkpoint), ("merge", Kind::Checkpoint),
            ("quantized", Kind::Checkpoint), ("adapter", Kind::Lora)] {
            let model: Model = serde_json::from_value(serde_json::json!({
                "id":"example/variant", "tags":[format!("base_model:{PREVIEW_REPO}"), format!("base_model:{relation}:{PREVIEW_REPO}")]
            })).unwrap();
            assert_eq!(card(&model).kind, expected);
        }
    }

    #[test]
    fn the_next_page_comes_from_the_link_header() {
        let line = include_str!("../../tests/fixtures/catalog/hf_models_lora_link.txt");
        let link = line.split_once(':').unwrap().1.trim();
        let cursor = next_cursor(Some(link)).unwrap();
        assert!(cursor.starts_with("eyIk") && cursor.ends_with("=") && !cursor.contains('%'), "{cursor}");
        assert_eq!(next_cursor(None), None);
    }

    #[test]
    fn a_status_is_read_as_what_it_means() {
        let mut gated = Reply::status(401, "");
        gated.error_code = Some("GatedRepo".into());
        assert_eq!(failed(&gated, "krea/Krea-2-Raw", false), CatalogError::Gated { url: "https://huggingface.co/krea/Krea-2-Raw".into() });
        let anonymous = Reply::status(401, include_str!("../../tests/fixtures/catalog/hf_unauthorized.json"));
        assert_eq!(failed(&anonymous, "a/b", false).code(), "not_found");
        assert_eq!(failed(&anonymous, "a/b", true).code(), "key_refused");
        assert!(is_repo_id("Qwen/Qwen-Image-2.1") && !is_repo_id("../x") && !is_repo_id("a/b/c") && !is_repo_id("a/.."));
    }
}
