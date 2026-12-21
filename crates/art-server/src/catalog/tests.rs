use super::*;

const LORA_LIST: &str = include_str!("../../tests/fixtures/catalog/civitai_models_lora.json");
const EARLY: &str = include_str!("../../tests/fixtures/catalog/civitai_model_early_access.json");
const MINI_EARLY: &str = include_str!("../../tests/fixtures/catalog/civitai_mini_early_access.json");
const IMAGES_EMPTY: &str = include_str!("../../tests/fixtures/catalog/civitai_images_empty.json");
const HF_LORAS: &str = include_str!("../../tests/fixtures/catalog/hf_models_lora.json");

fn catalog(fake: Arc<Fake>, secrets: &std::path::Path) -> Catalog {
    Catalog::with_transport(fake, Some(secrets.to_path_buf()))
}

#[tokio::test]
async fn a_search_goes_to_its_site_and_comes_back_normalised() {
    let secrets = tempfile::tempdir().unwrap();
    let mut link = Reply::ok(HF_LORAS);
    link.link = Some("<https://huggingface.co/api/models?cursor=abc%3D>; rel=\"next\"".into());
    let fake = Fake::new(vec![("civitai.com/api/v1/models?", vec![Ok(Reply::ok(LORA_LIST))]), ("huggingface.co/api/models?", vec![Ok(link)])]);
    let catalog = catalog(fake.clone(), secrets.path());
    let page = catalog.search("civitai", &Query { kind: Some(Kind::Lora), families: vec!["krea2-raw".into()], ..Query::default() }).await.unwrap();
    assert_eq!(page.items.len(), 3);
    assert!(page.items.iter().all(|card| card.source == "civitai"));
    let page = catalog.search("hf", &Query { kind: Some(Kind::Lora), families: vec!["qwen-image-21".into()], ..Query::default() }).await.unwrap();
    assert_eq!(page.next.as_deref(), Some("abc="));
    assert_eq!(fake.requests().len(), 2);
}

#[tokio::test]
async fn what_a_site_cannot_answer_is_refused_before_anything_is_sent() {
    let secrets = tempfile::tempdir().unwrap();
    let fake = Fake::new(Vec::new());
    let catalog = catalog(fake.clone(), secrets.path());
    let refusals = [
        ("hf", Query { sort: Sort::Rating, ..Query::default() }, "unsupported_sort"),
        ("civitai", Query { sort: Sort::Relevance, ..Query::default() }, "unsupported_sort"),
        ("hf", Query { period: Some(Period::Week), ..Query::default() }, "unsupported_filter"),
        ("hf", Query { families: vec!["krea2-raw".into(), "qwen-image-21".into()], ..Query::default() }, "unsupported_filter"),
        ("civitai", Query { families: vec!["sdxl".into()], ..Query::default() }, "bad_query"),
        ("civitai", Query { limit: 0, ..Query::default() }, "bad_query"),
        ("civitai", Query { limit: MAX_LIMIT + 1, ..Query::default() }, "bad_query"),
        ("tensorart", Query::default(), "unknown_source"),
    ];
    for (source, query, code) in refusals {
        let error = catalog.search(source, &query).await.unwrap_err();
        assert_eq!(error.code(), code, "{source} {query:?}");
        assert!(error.is_refusal());
    }
    assert!(fake.requests().is_empty());
}

#[tokio::test]
async fn civitai_red_loads_all_levels_and_keeps_x_and_xxx_examples_distinct() {
    let secrets = tempfile::tempdir().unwrap();
    let feed = r#"{"items":[
        {"url":"https://image.civitai.com/sample/one/x.jpeg","nsfwLevel":"X","browsingLevel":8},
        {"url":"https://image.civitai.com/sample/two/xxx.jpeg","nsfwLevel":"X","browsingLevel":16}
    ]}"#;
    let fake = Fake::new(vec![
        ("/api/v1/models/3054036?nsfw=true", vec![Ok(Reply::ok(EARLY))]),
        ("/api/v1/model-versions/mini/3473695", vec![Ok(Reply::ok(MINI_EARLY))]),
        ("/api/v1/images?modelVersionId=3473695", vec![Ok(Reply::ok(feed))]),
    ]);
    let catalog = catalog(fake.clone(), secrets.path());
    let entry = catalog.entry("civitai", "3054036", true).await.unwrap();
    assert_eq!(entry.card.url, "https://civitai.red/models/3054036");
    let version = &entry.versions[0];
    assert_eq!(version.files[0].needs_key, Some(true));
    let levels: Vec<_> = version.examples.iter().map(|item| item.media.adult_level).collect();
    assert!(levels.ends_with(&[3, 4]), "{levels:?}");
    assert!(fake.requests().iter().any(|(url, _)| url.contains("browsingLevel=31")));
}

#[tokio::test]
async fn a_civitai_page_asks_the_model_its_newest_version_and_its_examples() {
    let secrets = tempfile::tempdir().unwrap();
    let fake = Fake::new(vec![
        ("/api/v1/models/3054036", vec![Ok(Reply::ok(EARLY))]),
        ("/api/v1/model-versions/mini/3473695", vec![Ok(Reply::ok(MINI_EARLY))]),
        ("/api/v1/images?modelVersionId=3473695", vec![Ok(Reply::ok(IMAGES_EMPTY))]),
    ]);
    let catalog = catalog(fake.clone(), secrets.path());
    let entry = catalog.entry("civitai", "3054036", false).await.unwrap();
    assert_eq!(entry.versions[0].files[0].needs_key, Some(true));
    let asked: Vec<String> = fake.requests().into_iter().map(|(url, _)| url).collect();
    assert_eq!(asked.len(), 3, "{asked:?}");
    assert!(asked.iter().all(|url| !url.contains("nsfw")), "{asked:?}");
    assert_eq!(catalog.entry("civitai", "x1", false).await.unwrap_err().code(), "bad_query");
}

#[tokio::test]
async fn a_failure_is_never_an_empty_page() {
    let secrets = tempfile::tempdir().unwrap();
    let fake = Fake::new(vec![("civitai.com", vec![Err("timed out".into())]), ("huggingface.co", vec![Ok(Reply::status(200, "not json"))])]);
    let catalog = catalog(fake, secrets.path());
    assert_eq!(catalog.search("civitai", &Query::default()).await.unwrap_err().code(), "unreachable");
    assert_eq!(catalog.search("hf", &Query::default()).await.unwrap_err().code(), "bad_response");
    assert_eq!(catalog.entry("civitai", "1", false).await.unwrap_err().code(), "unreachable");
}

#[tokio::test]
async fn a_key_is_stored_only_after_its_site_accepted_it_and_is_never_shown() {
    if std::env::var_os("CIVITAI_API_KEY").is_some() {
        return;
    }
    let secrets = tempfile::tempdir().unwrap();
    let fake = Fake::new(vec![("civitai.com/api/v1/me", vec![Ok(Reply::status(401, "{}")), Ok(Reply::ok("{\"id\":1}"))])]);
    let catalog = catalog(fake.clone(), secrets.path());
    assert!(!catalog.keys().iter().any(|key| key.set));
    assert_eq!(catalog.set_key("civitai", "bad-key").await.unwrap_err().code(), "key_refused");
    assert!(!catalog.keys()[0].set, "a refused key is not stored");
    let keys = catalog.set_key("civitai", " good-key ").await.unwrap();
    assert!(keys.iter().find(|key| key.source == "civitai").unwrap().set);
    assert!(!serde_json::to_string(&keys).unwrap().contains("good-key"));
    assert!(!serde_json::to_string(&catalog.sources()).unwrap().contains("good-key"));
    assert_eq!(fake.requests()[1].1.as_deref(), Some("good-key"));
    assert_eq!(catalog.set_key("civitai", "a\nb").await.unwrap_err().code(), "bad_query");
    let keys = catalog.delete_key("civitai").unwrap();
    assert!(!keys.iter().find(|key| key.source == "civitai").unwrap().set);
    assert_eq!(catalog.delete_key("nowhere").unwrap_err().code(), "unknown_source");
}

#[test]
fn every_error_has_a_stable_code_and_its_details() {
    let error = CatalogError::RateLimited { host: "civitai.com".into(), retry_after_seconds: 42 };
    let details = error.details();
    assert_eq!((details["code"].as_str(), details["retry_after_seconds"].as_u64()), (Some("rate_limited"), Some(42)));
    assert_eq!(source_name("hf"), "Hugging Face");
}
