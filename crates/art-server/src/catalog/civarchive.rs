use std::collections::HashSet;

use futures_util::future::BoxFuture;
use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize};

use super::source::{bad_response, get_public, verified_install, web_url, with_mirrors, Ctx, Source, Spec};
use super::{
    civitai, families, normalize_sha256, text, Access, Card, CatalogError, Entry, FileRef, Kind,
    Licence, Media, MediaKind, Page, Query, Sort, Version,
};

const ID: &str = "civarchive";
const SITE: &str = "https://civarchive.com";
const PAGE_SIZE: usize = 50;
const MAX_HTML: usize = 4 * 1024 * 1024;
const MAX_NEXT_DATA: usize = 1024 * 1024;
const NEXT_DATA: &str = r#"<script id="__NEXT_DATA__" type="application/json">"#;
static SPEC: Spec = Spec {
    id: ID,
    name: "CivArchive",
    needs_key_for: &[],
    environment_variable: "",
    key_host: "",
    adult_toggle: true,
    many_families: false,
    sorts: &[Sort::Relevance],
    periods: false,
};

pub(crate) struct CivArchive;

#[derive(Deserialize)]
struct NextData<T> {
    props: Props<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Props<T> {
    page_props: T,
}

#[derive(Deserialize)]
struct SearchPage {
    data: SearchData,
    filters: SearchFilters,
}

#[derive(Deserialize)]
struct SearchData {
    results: Vec<Hit>,
    total_hits: usize,
}

#[derive(Deserialize)]
struct SearchFilters {
    q: String,
    rating: String,
    page: usize,
}

#[derive(Deserialize)]
struct Hit {
    name: String,
    url: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    is_nsfw: bool,
    download_count: Option<u64>,
    base_model: Option<String>,
    image_url: Option<String>,
    username: Option<String>,
}

#[derive(Deserialize)]
struct ModelPage {
    model: Model,
}

#[derive(Deserialize)]
struct HashPage {
    id: String,
    files: Vec<Mirror>,
    models: Vec<Model>,
    #[serde(rename = "isNsfw")]
    is_nsfw: bool,
}

#[derive(Deserialize)]
struct Model {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    description: Option<String>,
    username: Option<String>,
    is_nsfw: bool,
    nsfw_level: Option<u32>,
    updated_at: Option<String>,
    download_count: Option<u64>,
    version: Option<ModelVersion>,
}

#[derive(Deserialize)]
struct ModelVersion {
    id: String,
    name: String,
    base_model: Option<String>,
    created_at: Option<String>,
    is_nsfw: bool,
    images: Option<Vec<Image>>,
    files: Vec<ModelFile>,
    trigger: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Image {
    image_url: String,
    width: Option<u32>,
    height: Option<u32>,
    #[serde(rename = "nsfwLevel")]
    nsfw_level: Option<u32>,
}

#[derive(Deserialize)]
struct ModelFile {
    name: String,
    sha256: Option<String>,
    size_kb: Option<f64>,
    download_url: Option<String>,
    is_primary: bool,
    mirrors: Vec<Mirror>,
}

#[derive(Deserialize)]
struct Mirror {
    filename: String,
    url: String,
    source: String,
    model_id: Option<String>,
    model_version_id: Option<String>,
    deleted_at: Option<String>,
    is_gated: bool,
    is_paid: bool,
}

enum Target<'a> {
    Hash(String),
    Model { id: &'a str, version: Option<&'a str> },
}

fn number(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn slug(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

fn target(id: &str) -> Option<Target<'_>> {
    if let Some(hash) = normalize_sha256(id.strip_prefix("/sha256/").unwrap_or(id)) {
        return Some(Target::Hash(hash));
    }
    let (path, query) = id.split_once('?').map_or((id, None), |(path, query)| (path, Some(query)));
    let parts: Vec<_> = path.split('/').collect();
    let (id, version) = match parts.as_slice() {
        ["", "models", id] if number(id) => {
            let version = match query {
                Some(query) => Some(query.strip_prefix("modelVersionId=").filter(|value| number(value))?),
                None => None,
            };
            (*id, version)
        }
        ["", provider, "models", id, "versions", version]
            if query.is_none() && slug(provider) && slug(id) && slug(version) => (*id, Some(*version)),
        _ => return None,
    };
    Some(Target::Model { id, version })
}

fn site_url(path: &str) -> Url {
    Url::parse(&format!("{SITE}{path}")).expect("a validated CivArchive path")
}

async fn page<T: DeserializeOwned>(ctx: &Ctx<'_>, url: Url, id: Option<&str>) -> Result<T, CatalogError> {
    let reply = get_public(ctx, ID, url, id).await?;
    if reply.body.len() > MAX_HTML {
        return Err(bad_response(ID, "CivArchive HTML exceeds the metadata limit"));
    }
    let html = std::str::from_utf8(&reply.body).map_err(|error| bad_response(ID, error.to_string()))?;
    let (_, tagged) = html.split_once(NEXT_DATA).ok_or_else(|| bad_response(ID, "missing __NEXT_DATA__ script"))?;
    let (data, _) = tagged.split_once("</script>").ok_or_else(|| bad_response(ID, "unclosed __NEXT_DATA__ script"))?;
    if data.len() > MAX_NEXT_DATA {
        return Err(bad_response(ID, "CivArchive __NEXT_DATA__ exceeds the metadata limit"));
    }
    let next: NextData<T> = serde_json::from_str(data).map_err(|error| bad_response(ID, error.to_string()))?;
    Ok(next.props.page_props)
}

fn adult_level(nsfw: bool, bits: Option<u32>) -> u8 {
    civitai::adult_level(bits.unwrap_or(0)).max(if nsfw { 3 } else { 0 })
}

fn cover(address: &str, width: Option<u32>, height: Option<u32>, adult_level: u8) -> Result<Media, CatalogError> {
    Ok(Media {
        url: web_url(ID, address)?.into(),
        width,
        height,
        kind: MediaKind::Image,
        preview_url: None,
        adult_level,
    })
}

fn known_base(base: Option<&str>) -> Option<String> {
    base.and_then(families::of_civitai).map(str::to_string)
}

fn hit_card(hit: Hit) -> Result<Card, CatalogError> {
    let (id, hash, url) = match target(&hit.url).ok_or_else(|| bad_response(ID, "unrecognized CivArchive result path"))? {
        Target::Hash(hash) => {
            let url = site_url(&format!("/sha256/{hash}"));
            (hash.clone(), Some(hash), url)
        }
        Target::Model { .. } => (hit.url.clone(), None, site_url(&hit.url)),
    };
    let adult_level = adult_level(hit.is_nsfw, None);
    Ok(Card {
        source: ID,
        id,
        name: hit.name,
        author: hit.username,
        kind: hit.kind.as_deref().map_or(Kind::Other, civitai::kind),
        sub_kind: hit.kind,
        family: known_base(hit.base_model.as_deref()),
        base: hit.base_model,
        adult_level,
        cover: hit.image_url.as_deref().filter(|url| !url.is_empty())
            .map(|url| cover(url, None, None, adult_level)).transpose()?,
        downloads: hit.download_count,
        likes: None,
        updated: None,
        access: None,
        url: url.into(),
        installed: None,
        mark: None,
        hashes: hash.into_iter().collect(),
        versions: Vec::new(),
    })
}

fn missing(id: &str) -> CatalogError {
    CatalogError::NotFound { source: ID.into(), id: id.into() }
}

fn declared_bytes(file: &ModelFile) -> Result<Option<u64>, CatalogError> {
    let Some(kib) = file.size_kb else { return Ok(None) };
    let bytes = kib * 1024.0;
    if !bytes.is_finite() || !(0.0..(1_u64 << 53) as f64).contains(&bytes) {
        return Err(bad_response(ID, "invalid file size_kb"));
    }
    Ok((bytes > 0.0 && bytes.fract() == 0.0).then_some(bytes as u64))
}

fn mirror_file(name: &str, address: &str, bytes: Option<u64>, sha256: Option<String>, blocked: bool) -> Result<FileRef, CatalogError> {
    if matches!(name, "" | "." | "..") || name.contains(['/', '\\']) || name.chars().any(char::is_control) {
        return Err(bad_response(ID, "invalid file name"));
    }
    let url = if address.starts_with('/') && !address.starts_with("//") && !address.contains('\\') {
        Url::parse(SITE).expect("a constant URL").join(address).map_err(|error| bad_response(ID, error.to_string()))?
    } else {
        web_url(ID, address)?
    };
    Ok(FileRef {
        name: name.into(),
        bytes: bytes.unwrap_or(0),
        sha256,
        format: text::format(name, None),
        quant: text::quant(name),
        primary: false,
        url: url.into(),
        needs_key: Some(blocked),
        safetensors_header: None,
        installed: None,
    })
}

impl Mirror {
    fn blocked(&self) -> bool {
        self.is_gated || self.is_paid || self.deleted_at.is_some()
    }
}

fn make_entry(
    id: String,
    url: String,
    model: Option<&Model>,
    mut files: Vec<(FileRef, String)>,
    nsfw: bool,
    adult: bool,
) -> Result<Entry, CatalogError> {
    let version = model.and_then(|model| model.version.as_ref());
    let nsfw = nsfw || model.is_some_and(|model| model.is_nsfw) || version.is_some_and(|version| version.is_nsfw);
    let adult_level = adult_level(nsfw, model.and_then(|model| model.nsfw_level));
    if !adult && adult_level >= 2 {
        return Err(missing(&id));
    }
    let picture = version.and_then(|version| version.images.as_ref()).into_iter().flatten()
        .find(|image| adult || civitai::adult_level(image.nsfw_level.unwrap_or(1)) < 2);
    let cover = picture.map(|image| {
        cover(&image.image_url, image.width, image.height, civitai::adult_level(image.nsfw_level.unwrap_or(1)))
    }).transpose()?;
    let name = model.map(|model| model.name.clone())
        .or_else(|| files.first().map(|(file, _)| file.name.clone())).unwrap_or_else(|| id.clone());
    let hashes = files.iter().filter_map(|(file, _)| file.sha256.clone()).collect();
    let base = version.and_then(|version| version.base_model.clone());
    let family = known_base(base.as_deref());
    let kind = model.and_then(|model| model.kind.clone());
    let access = if !files.is_empty() && files.iter().all(|(file, _)| file.needs_key == Some(true)) {
        Access::Gated
    } else {
        Access::Open
    };
    let version_id = match version {
        Some(version) if normalize_sha256(&id).is_none() => version.id.clone(),
        _ => id.clone(),
    };
    files.sort_by_key(|(file, _)| file.needs_key == Some(true));
    let mut versions = with_mirrors(Version {
        id: version_id,
        name: version.map_or_else(|| name.clone(), |version| version.name.clone()),
        base: base.clone(),
        family: family.clone(),
        published: version.and_then(|version| version.created_at.clone()),
        access: access.clone(),
        triggers: version.and_then(|version| version.trigger.clone()).unwrap_or_default(),
        files: Vec::new(),
        examples: Vec::new(),
        installed: None,
    }, files);
    if let [only] = versions[0].files.as_mut_slice() {
        only.primary = only.needs_key != Some(true);
    }
    Ok(Entry {
        card: Card {
            source: ID,
            id,
            name,
            author: model.and_then(|model| model.username.clone()),
            kind: kind.as_deref().map_or(Kind::Other, civitai::kind),
            sub_kind: kind,
            base,
            family,
            adult_level,
            cover,
            downloads: model.and_then(|model| model.download_count),
            likes: None,
            updated: model.and_then(|model| model.updated_at.clone()),
            access: Some(access),
            url,
            installed: None,
            mark: None,
            hashes,
            versions: Vec::new(),
        },
        description: model.and_then(|model| model.description.as_deref()).and_then(text::html_to_text),
        licence: Licence { name: None, url: None, commercial: None, derivatives: None, credit_required: None },
        versions,
    })
}

async fn model_page(ctx: &Ctx<'_>, url: Url, lookup: &str, id: &str, version: Option<&str>) -> Result<Model, CatalogError> {
    let response: ModelPage = page(ctx, url, Some(lookup)).await?;
    if response.model.id != id {
        return Err(bad_response(ID, "CivArchive returned a different model ID"));
    }
    let observed = response.model.version.as_ref().ok_or_else(|| bad_response(ID, "CivArchive did not return model version metadata"))?;
    if version.is_some_and(|expected| observed.id != expected) {
        return Err(bad_response(ID, "CivArchive returned a different model version ID"));
    }
    Ok(response.model)
}

fn sizes_for(hash: &str, version: &ModelVersion) -> Result<Option<u64>, CatalogError> {
    let mut size = None;
    for file in &version.files {
        if file.sha256.as_deref().and_then(normalize_sha256).as_deref() == Some(hash) {
            if let Some(bytes) = declared_bytes(file)? {
                if size.is_some_and(|size| size != bytes) {
                    return Err(bad_response(ID, "conflicting file sizes for the exact SHA-256"));
                }
                size = Some(bytes);
            }
        }
    }
    Ok(size)
}

async fn hash_entry(ctx: &Ctx<'_>, hash: &str, adult: bool) -> Result<Entry, CatalogError> {
    let url = site_url(&format!("/sha256/{hash}"));
    let data: HashPage = page(ctx, url.clone(), Some(hash)).await?;
    let observed = normalize_sha256(&data.id).ok_or_else(|| bad_response(ID, "invalid SHA-256 in the mirror page"))?;
    if observed != hash || data.files.is_empty() || (!adult && data.is_nsfw) {
        return Err(missing(hash));
    }
    let mut checked_versions = HashSet::new();
    let mut agreed_size = None;
    for mirror in &data.files {
        let (Some(model_id), Some(version_id)) = (mirror.model_id.as_deref(), mirror.model_version_id.as_deref()) else { continue };
        if !number(model_id) || !number(version_id) || !checked_versions.insert((model_id, version_id)) {
            continue;
        }
        let embedded = data.models.iter().filter(|model| model.id == model_id)
            .filter_map(|model| model.version.as_ref()).find(|version| version.id == version_id);
        let size = match embedded {
            Some(version) => sizes_for(hash, version)?,
            None if mirror.source == "civitai" => {
                let path = format!("/models/{model_id}?modelVersionId={version_id}");
                let model = model_page(ctx, site_url(&path), &path, model_id, Some(version_id)).await?;
                model.version.as_ref().map(|version| sizes_for(hash, version)).transpose()?.flatten()
            }
            None => None,
        };
        if let Some(bytes) = size {
            if agreed_size.is_some_and(|size| size != bytes) {
                return Err(bad_response(ID, "conflicting file sizes for the exact SHA-256"));
            }
            agreed_size = Some(bytes);
        }
    }
    let files = data.files.iter().map(|mirror| {
        let file = mirror_file(&mirror.filename, &mirror.url, agreed_size, Some(hash.into()), mirror.blocked())?;
        Ok((file, mirror.source.clone()))
    }).collect::<Result<_, CatalogError>>()?;
    let model = data.models.iter().find(|model| {
        data.files.iter().any(|mirror| {
            mirror.model_id.as_deref() == Some(model.id.as_str())
                && model.version.as_ref().is_none_or(|version| mirror.model_version_id.as_deref() == Some(version.id.as_str()))
        })
    });
    make_entry(hash.into(), url.into(), model, files, data.is_nsfw, adult)
}

async fn entry(ctx: &Ctx<'_>, lookup: &str, adult: bool) -> Result<Entry, CatalogError> {
    let target = target(lookup).ok_or_else(|| CatalogError::BadQuery {
        field: "id".into(), detail: "use a CivArchive result ID or an exact SHA-256".into(),
    })?;
    let (id, version) = match target {
        Target::Hash(hash) => return hash_entry(ctx, &hash, adult).await,
        Target::Model { id, version } => (id, version),
    };
    let url = site_url(lookup);
    let model = model_page(ctx, url.clone(), lookup, id, version).await?;
    let version = model.version.as_ref().expect("the model page was checked for a version");
    if !adult && version.is_nsfw {
        return Err(missing(lookup));
    }
    let mut files = Vec::new();
    for file in &version.files {
        let hash = file.sha256.as_deref().filter(|hash| !hash.is_empty())
            .map(|hash| normalize_sha256(hash).ok_or_else(|| bad_response(ID, "invalid model file SHA-256"))).transpose()?;
        let bytes = declared_bytes(file)?;
        for mirror in &file.mirrors {
            let mut reference = mirror_file(&mirror.filename, &mirror.url, bytes, hash.clone(), mirror.blocked())?;
            reference.primary = file.is_primary && !mirror.blocked();
            files.push((reference, mirror.source.clone()));
        }
        if let Some(address) = &file.download_url {
            let mut reference = mirror_file(&file.name, address, bytes, hash, false)?;
            if !files.iter().any(|(mirror, _)| mirror.url == reference.url && mirror.sha256 == reference.sha256) {
                reference.primary = file.is_primary;
                files.push((reference, SPEC.name.into()));
            }
        }
    }
    make_entry(lookup.into(), url.into(), Some(&model), files, false, adult)
}

async fn search(ctx: &Ctx<'_>, query: &Query) -> Result<Page, CatalogError> {
    let term = query.text.as_deref().map(str::trim).unwrap_or("");
    if let Some(hash) = normalize_sha256(term) {
        if query.cursor.is_some() {
            return Err(CatalogError::BadQuery { field: "cursor".into(), detail: "a SHA-256 lookup is not paginated".into() });
        }
        let entry = hash_entry(ctx, &hash, query.adult).await?;
        return Ok(Page { items: vec![entry.card], next: None });
    }
    let offset = query.cursor.as_deref().map(str::parse::<usize>).transpose()
        .map_err(|error| CatalogError::BadQuery { field: "cursor".into(), detail: error.to_string() })?
        .unwrap_or(0);
    let page_number = offset / PAGE_SIZE + 1;
    let within = offset % PAGE_SIZE;
    let rating = if query.adult { "all" } else { "safe" };
    let mut url = site_url("/search");
    url.query_pairs_mut().append_pair("q", term).append_pair("rating", rating);
    if page_number > 1 {
        url.query_pairs_mut().append_pair("page", &page_number.to_string());
    }
    let response: SearchPage = page(ctx, url, None).await?;
    if response.filters.q != term || response.filters.rating != rating || response.filters.page != page_number {
        return Err(bad_response(ID, "CivArchive returned a different search or rating"));
    }
    let hits = response.data.results;
    let count = hits.len().saturating_sub(within).min(query.limit as usize);
    let next = offset.checked_add(count).filter(|end| *end < response.data.total_hits);
    if hits.len() > PAGE_SIZE || (next.is_some() && count == 0)
        || (hits.len() < PAGE_SIZE && (offset - within).saturating_add(hits.len()) < response.data.total_hits)
    {
        return Err(bad_response(ID, "incomplete CivArchive search page"));
    }
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for hit in hits.into_iter().skip(within).take(count) {
        if !query.adult && hit.is_nsfw {
            continue;
        }
        let card = hit_card(hit)?;
        if seen.insert(card.id.clone()) {
            items.push(card);
        }
    }
    Ok(Page { items, next: next.map(|end| end.to_string()) })
}

impl Source for CivArchive {
    fn spec(&self) -> &'static Spec { &SPEC }

    fn family_filter(&self) -> bool { false }

    fn kind_filter(&self) -> Option<&'static [Kind]> { Some(&[]) }

    fn check_install(&self, file: &FileRef) -> Result<(), CatalogError> {
        if file.needs_key == Some(true) {
            return Err(bad_response(ID, "the mirror is gated, paid or deleted"));
        }
        verified_install(ID, file)
    }

    fn search<'a>(&'a self, ctx: &'a Ctx<'a>, query: &'a Query) -> BoxFuture<'a, Result<Page, CatalogError>> {
        Box::pin(search(ctx, query))
    }

    fn entry<'a>(&'a self, ctx: &'a Ctx<'a>, id: &'a str, adult: bool) -> BoxFuture<'a, Result<Entry, CatalogError>> {
        Box::pin(entry(ctx, id, adult))
    }

    fn check_key<'a>(&'a self, _ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<(), CatalogError>> {
        Box::pin(async { Err(CatalogError::KeyRefused { source: ID.into() }) })
    }
}
