use super::*;

#[test]
fn h3_cross_compatibility_is_per_file_not_a_family_alias() {
    let digest = "1ff65dc8e810abfc282c7dcbfb60906645e7ce5756c7af62ed2998ba21f87186";
    assert_eq!(extra_lora_targets(Some("minimax-h3-image"), digest), &["p-h3-image"]);
    assert!(extra_lora_targets(Some("minimax-h3-image"), &digest[..32]).is_empty());
    assert!(extra_lora_targets(Some("p-h3-image"), digest).is_empty());
}

/// A safetensors file of one four-byte tensor with `metadata` as its `__metadata__`.
pub(crate) fn tiny_safetensors(metadata: Value) -> Vec<u8> {
    let header = json!({ "__metadata__": metadata, "w": { "dtype": "F32", "shape": [1], "data_offsets": [0, 4] } }).to_string();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend_from_slice(header.as_bytes());
    bytes.extend_from_slice(&[1, 2, 3, 4]);
    bytes
}

pub(crate) fn trained() -> Value {
    json!({
        "ss_base_model_version": "krea2_turbo",
        "ss_network_module": "networks.lora",
        "ss_tag_frequency": "{\"10_ink\": {\"inkwash style\": 40, \"mountain\": 12, \"river\": 12}, \"5_more\": {\"mountain\": 9, \"Sumi-E\": 3}}",
        "modelspec.title": "Ink Wash",
        "modelspec.architecture": "krea-2/lora",
    })
}

pub(crate) fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image::RgbImage::new(width, height)).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

fn sha_of(bytes: &[u8]) -> String {
    <sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn put(root: &Path, rel: &str, bytes: &[u8]) -> PathBuf {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    path
}

/// Two scans: a file put by hand is taken by the second.
fn settled(assets: &Assets) -> Scan {
    assets.scan().unwrap();
    assets.scan().unwrap()
}

/// Moves what is discarded into a folder of its own, or refuses.
pub(crate) struct FakeBin {
    pub(crate) dir: PathBuf,
    pub(crate) refuses: bool,
    pub(crate) took: Mutex<Vec<PathBuf>>,
}

impl Bin for FakeBin {
    fn discard(&self, paths: &[PathBuf]) -> Result<(), String> {
        if self.refuses {
            return Err("the bin is full".into());
        }
        std::fs::create_dir_all(&self.dir).unwrap();
        for (at, path) in paths.iter().enumerate() {
            std::fs::rename(path, self.dir.join(at.to_string())).unwrap();
            self.took.lock().unwrap().push(path.clone());
        }
        Ok(())
    }
}

struct FakePictures;

impl Pictures for FakePictures {
    fn get(&self, url: &str) -> Result<Vec<u8>, String> {
        match url {
            url if url.ends_with("gone.png") => Err("HTTP 404".into()),
            url if url.ends_with("page.html") => Ok(b"<html>".to_vec()),
            _ => Ok(png(800, 400)),
        }
    }
}

fn picture(url: &str, prompt: Option<&str>) -> Picture {
    Picture { url: url.into(), prompt: prompt.map(str::to_string), negative: None, params: Map::new(), width: Some(800), height: Some(400), adult_level: 0 }
}

fn install(name: &str, family: Option<&str>) -> Install {
    Install {
        name: name.into(),
        description: Some("Ink strokes.".into()),
        kind: Kind::Lora,
        sub_kind: Some("LORA".into()),
        base: Some("Krea 2 Turbo".into()),
        family: family.map(str::to_string),
        origin: Origin { source: "civitai".into(), entry: "3054036".into(), version: "3473695".into(), file: "ink_wash.safetensors".into(), url: "https://civitai.com/models/3054036".into() },
        triggers: vec!["inkwash style".into()],
        licence: Some(Licence { name: None, url: None, commercial: Some(true), derivatives: Some(false), credit_required: Some(true) }),
        verified: true,
        cover: Some(picture("https://image.civitai.com/a/cover.png", None)),
        examples: vec![picture("https://image.civitai.com/a/one.png", Some("an ink mountain")), picture("https://image.civitai.com/a/gone.png", None), picture("https://image.civitai.com/a/page.html", None)],
    }
}

#[test]
fn assets_lie_by_kind_and_family_and_a_taken_name_gets_a_number() {
    assert_eq!(layout::dest_rel(Kind::Lora, Some("krea2-turbo"), "ink.safetensors", 1), "models/lora/krea2-turbo/ink.safetensors");
    assert_eq!(layout::dest_rel(Kind::Lora, None, "ink.safetensors", 1), "models/lora/other/ink.safetensors");
    assert_eq!(layout::dest_rel(Kind::Checkpoint, Some("flux3-klein"), "m.Q4_K_M.gguf", 3), "models/checkpoint/flux3-klein/m.Q4_K_M-3.gguf");
    assert_eq!(layout::dest_rel(Kind::Embedding, None, "noext", 2), "models/embedding/other/noext-2");
    assert_eq!(layout::file_name("loras/sub\\ink: wash?.safetensors"), "ink_ wash_.safetensors", "a site's folders and what a name cannot hold are dropped");
    assert_eq!(layout::file_name(" .. "), "model");

    let root = tempfile::tempdir().unwrap();
    let assets = Assets::new(root.path());
    let place = |sha256: Option<&str>| assets.place(Kind::Lora, Some("krea2-turbo"), "ink.safetensors", sha256).unwrap();
    assert_eq!(place(None), Place::Free("models/lora/krea2-turbo/ink.safetensors".into()));
    let there = tiny_safetensors(json!({}));
    put(root.path(), "models/lora/krea2-turbo/ink.safetensors", &there);
    assert_eq!(place(Some(&"0".repeat(64))), Place::Free("models/lora/krea2-turbo/ink-2.safetensors".into()), "another file holds the name, even before it is hashed");
    settled(&assets);
    assert_eq!(place(Some(&"0".repeat(64))), Place::Free("models/lora/krea2-turbo/ink-2.safetensors".into()));
    assert_eq!(place(None), Place::Free("models/lora/krea2-turbo/ink-2.safetensors".into()));
    assert_eq!(place(Some(&sha_of(&there).to_uppercase())), Place::Installed(sha_of(&there)[..32].to_string()), "the same content is installed already");
    put(root.path(), "models/lora/krea2-turbo/ink-2.safetensors", b"x");
    assert_eq!(place(None), Place::Free("models/lora/krea2-turbo/ink-3.safetensors".into()));
}

#[test]
fn our_sidecar_comes_back_as_it_was_written() {
    let root = tempfile::tempdir().unwrap();
    let file = put(root.path(), "models/lora/other/a.safetensors", b"x");
    assert_eq!(sidecar::read(&file).unwrap(), None);
    let written = sidecar::Sidecar {
        schema: sidecar::Sidecar::schema(),
        name: "Ink Wash".into(),
        description: Some("Strokes.".into()),
        kind: Kind::Lora,
        sub_kind: Some("LoCon".into()),
        base: Some("Krea 2 Turbo".into()),
        family: Some("krea2-turbo".into()),
        sha256: "ab".repeat(32),
        bytes: 1,
        verified: false,
        origin: Some(Origin { source: "hf".into(), entry: "a/b".into(), version: "0123".into(), file: "a.safetensors".into(), url: "https://huggingface.co/a/b".into() }),
        triggers: vec!["inkwash style".into()],
        licence: Some(Licence { name: Some("apache-2.0".into()), url: None, commercial: None, derivatives: None, credit_required: None }),
        installed_at: 1_763_300_000,
    };
    sidecar::write(&file, &written).unwrap();
    assert!(root.path().join("models/lora/other/a.safetensors.art.json").is_file());
    assert_eq!(sidecar::read(&file).unwrap(), Some(written));
    std::fs::write(sidecar::path_of(&file), b"{ not json").unwrap();
    assert!(sidecar::read(&file).is_err(), "a sidecar that cannot be read is not the same as none");
}

#[test]
fn the_sidecars_of_other_managers_are_read_and_never_written() {
    let root = tempfile::tempdir().unwrap();
    let cases = [
        ("ink_wash.civitai.info", include_str!("../../tests/fixtures/assets/civitai_info.json"), "civitai.info"),
        ("paper_cut.metadata.json", include_str!("../../tests/fixtures/assets/metadata_json.json"), "metadata.json"),
        ("neon_sign.cm-info.json", include_str!("../../tests/fixtures/assets/cm_info.json"), "cm-info.json"),
    ];
    let mut read = Vec::new();
    for (name, body, format) in cases {
        let stem = name.split('.').next().unwrap();
        let file = put(root.path(), &format!("models/lora/other/{stem}.safetensors"), &tiny_safetensors(json!({ "made_for": stem })));
        let beside = put(root.path(), &format!("models/lora/other/{name}"), body.as_bytes());
        let foreign = sidecar::foreign(&file).unwrap().unwrap();
        assert_eq!(foreign.format, format);
        assert_eq!(std::fs::read_to_string(&beside).unwrap(), body, "{name} is untouched");
        read.push(foreign);
    }
    let (info, manager, matrix) = (&read[0], &read[1], &read[2]);
    assert_eq!((info.name.as_deref(), info.base.as_deref(), info.sub_kind.as_deref()), (Some("Ink Wash"), Some("Krea 2 Turbo"), Some("LORA")));
    assert_eq!(info.triggers, ["inkwash style", "sumi-e"]);
    assert_eq!(info.file_hashes.first().map(String::as_str), Some("ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12"));
    let origin = info.origin.as_ref().unwrap();
    assert_eq!((origin.source.as_str(), origin.entry.as_str(), origin.version.as_str(), origin.url.as_str()), ("civitai", "3054036", "3473695", "https://civitai.com/models/3054036"));
    assert_eq!((manager.name.as_deref(), manager.base.as_deref(), manager.sub_kind.as_deref(), manager.description.as_deref()), (Some("Paper Cut"), Some("Flux.3 Klein"), Some("LoCon"), Some("Layered paper.")));
    assert_eq!(manager.triggers, ["papercut", "layered paper"]);
    assert_eq!(manager.origin.as_ref().unwrap().version, "777002");
    assert_eq!((matrix.name.as_deref(), matrix.base.as_deref()), (Some("Neon Sign"), Some("Krea 2")));
    assert_eq!((matrix.triggers.clone(), matrix.origin.as_ref().unwrap().entry.as_str()), (vec!["neon sign".to_string()], "424242"));

    let assets = Assets::new(root.path());
    let listed = settled(&assets).assets;
    let by_name = |name: &str| listed.iter().find(|asset| asset.name == name).unwrap_or_else(|| panic!("{name} of {listed:?}"));
    assert_eq!((by_name("Ink Wash").sidecar, by_name("Ink Wash").family.as_deref()), (Some("civitai.info"), Some("krea2-turbo")), "the site's base word becomes the program's family");
    assert_eq!(by_name("Paper Cut").family.as_deref(), Some("flux3-klein"));
    assert_eq!(by_name("Neon Sign").triggers, [Trigger { word: "neon sign".into(), from: "sidecar" }]);
    let names: Vec<String> = std::fs::read_dir(root.path().join("models/lora/other")).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|name| !name.ends_with(".art.json")), "reading a foreign sidecar writes nothing beside it: {names:?}");

    let empty = put(root.path(), "models/lora/other/unknown.safetensors", b"y");
    put(root.path(), "models/lora/other/unknown.civitai.info", b"{}");
    assert_eq!(sidecar::foreign(&empty).unwrap(), None, "an empty info is what a manager leaves for a file its site does not know");
    put(root.path(), "models/lora/other/unknown.cm-info.json", b"[1]");
    assert!(sidecar::foreign(&empty).is_err());
}

#[test]
fn the_header_of_a_safetensors_file_is_read_without_its_weights() {
    let bytes = tiny_safetensors(trained());
    let header_end = 8 + u64::from_le_bytes(bytes[..8].try_into().unwrap()) as usize;
    assert!(!safetensors::complete(&bytes[..7]) && !safetensors::complete(&bytes[..header_end - 1]) && safetensors::complete(&bytes[..header_end]));
    let facts = safetensors::facts(&safetensors::metadata(&bytes[..header_end]).unwrap());
    assert_eq!((facts.base.as_deref(), facts.network.as_deref(), facts.kind), (Some("krea2_turbo"), Some("networks.lora"), Some(Kind::Lora)));
    let tags: Vec<(&str, u64)> = facts.tags.iter().map(|tag| (tag.word.as_str(), tag.count)).collect();
    assert_eq!(tags, [("inkwash style", 40), ("mountain", 21), ("river", 12), ("Sumi-E", 3)], "the folders are summed, most frequent first");
    assert_eq!(facts.modelspec["title"], "Ink Wash");

    let root = tempfile::tempdir().unwrap();
    let mut large = bytes.clone();
    large.extend(std::iter::repeat_n(0u8, 300_000));
    let file = put(root.path(), "a.safetensors", &large);
    assert_eq!(safetensors::facts(&safetensors::metadata_of(&file).unwrap()), facts);
    assert_eq!(safetensors::metadata(&tiny_safetensors(Value::Null)).unwrap(), Map::new(), "a file without metadata has none");

    assert!(matches!(safetensors::metadata(b"abc"), Err(HeaderError::NotSafetensors(_))));
    assert!(matches!(safetensors::metadata(&bytes[..header_end - 3]), Err(HeaderError::NotSafetensors(_))));
    let mut not_json = 5u64.to_le_bytes().to_vec();
    not_json.extend_from_slice(b"GGUF!");
    assert!(matches!(safetensors::metadata(&not_json), Err(HeaderError::NotSafetensors(_))));
    let huge = u64::MAX.to_le_bytes();
    assert!(safetensors::complete(&huge), "a length no header has ends the reading");
    assert_eq!(safetensors::metadata(&huge), Err(HeaderError::TooLarge { header_bytes: u64::MAX }));
    assert_eq!(peek(&huge, &[]).unwrap_err().code(), "header_too_large");
    assert_eq!(peek(b"GGUF", &[]).unwrap_err().code(), "not_safetensors");
    assert!(matches!(safetensors::metadata_of(&put(root.path(), "short.safetensors", b"abc")), Err(HeaderError::NotSafetensors(_))));
}

#[test]
fn local_tensor_header_refuses_truncated_payload() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let prefix = &bytes[..bytes.len() - 4];
    assert!(peek(prefix, &[]).is_ok());
    let header = safetensors::header(prefix).unwrap();
    let exact = put(root.path(), "exact.safetensors", &bytes);
    assert_eq!(safetensors::header_of(&exact).unwrap(), header);
    assert_eq!(peek(prefix, &[]).unwrap().metadata, trained().as_object().unwrap().clone());

    let truncated = put(root.path(), "truncated.safetensors", &bytes[..bytes.len() - 1]);
    assert!(matches!(safetensors::header_of(&truncated), Err(HeaderError::NotSafetensors(_))));

    let with_empty_tensor = |end: u64| {
        let mut header = header.clone();
        header.insert("empty".into(), json!({ "dtype": "F32", "shape": [0], "data_offsets": [4, end] }));
        let json = serde_json::to_vec(&header).unwrap();
        let mut file = (json.len() as u64).to_le_bytes().to_vec();
        file.extend_from_slice(&json);
        file.extend_from_slice(&bytes[prefix.len()..]);
        file
    };
    let empty_at_eof = put(root.path(), "empty-at-eof.safetensors", &with_empty_tensor(4));
    assert!(safetensors::header_of(&empty_at_eof).is_ok());
    let beyond_eof = put(root.path(), "beyond-eof.safetensors", &with_empty_tensor(u64::MAX));
    assert!(matches!(safetensors::header_of(&beyond_eof), Err(HeaderError::NotSafetensors(_))));

    let oversized = put(root.path(), "oversized.safetensors", &u64::MAX.to_le_bytes());
    assert_eq!(safetensors::header_of(&oversized), Err(HeaderError::TooLarge { header_bytes: u64::MAX }));
}

#[test]
fn trigger_words_come_from_the_site_the_sidecar_and_the_header_each_once() {
    let words = |list: &[&str]| list.iter().map(|word| word.to_string()).collect::<Vec<_>>();
    assert_eq!(merge_triggers(&words(&["ΟΣ"]), &words(&["οσ"]), &[]).len(), 1);
    let merged = merge_triggers(&words(&["inkwash style", " Sumi-e "]), &words(&["sumi-E", "brush"]), &words(&["INKWASH STYLE", "mountain", ""]));
    let shown: Vec<(&str, &str)> = merged.iter().map(|trigger| (trigger.word.as_str(), trigger.from)).collect();
    assert_eq!(shown, [("inkwash style", "site"), ("Sumi-e", "site"), ("brush", "sidecar"), ("mountain", "header")]);

    let seen = peek(&tiny_safetensors(trained()), &words(&["Mountain"])).unwrap();
    let shown: Vec<(&str, &str)> = seen.triggers.iter().map(|trigger| (trigger.word.as_str(), trigger.from)).collect();
    assert_eq!(shown, [("Mountain", "site"), ("inkwash style", "header"), ("river", "header"), ("Sumi-E", "header")]);
    assert_eq!(seen.metadata["ss_network_module"], "networks.lora");

    // an asset: our sidecar holds the site's words, the header adds its tags
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink.safetensors", &bytes);
    let assets = Assets::new(root.path());
    let mut plain = install("Ink Wash", Some("krea2-turbo"));
    (plain.cover, plain.examples) = (None, Vec::new());
    let asset = assets.finish_install(&plain, &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    let shown: Vec<(&str, &str)> = asset.triggers.iter().map(|trigger| (trigger.word.as_str(), trigger.from)).collect();
    assert_eq!(shown, [("inkwash style", "site"), ("mountain", "header"), ("river", "header"), ("Sumi-E", "header")]);
}

#[test]
fn installed_asset_triggers_merge_three_sources_and_report_broken_sidecars() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink.safetensors", &bytes);
    let foreign = put(
        root.path(),
        "models/lora/krea2-turbo/ink.civitai.info",
        json!({
            "model": { "name": "Foreign title", "type": "LoCon" },
            "modelId": 1,
            "id": 2,
            "baseModel": "Flux.3 Klein",
            "description": "Foreign description.",
            "trainedWords": ["mountain", "brush", "RIVER"],
        }).to_string().as_bytes(),
    );
    let assets = Assets::new(root.path());
    let mut plain = install("Catalogue title", None);
    plain.base = None;
    plain.description = None;
    plain.sub_kind = None;
    plain.triggers = vec![" Mountain ".into(), "site-only word".into()];
    (plain.cover, plain.examples) = (None, Vec::new());
    let asset = assets.finish_install(&plain, &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    let shown = |asset: &Asset| {
        asset.triggers.iter().map(|trigger| (trigger.word.clone(), trigger.from)).collect::<Vec<_>>()
    };
    let expected = [
        ("Mountain".to_string(), "site"),
        ("site-only word".to_string(), "site"),
        ("brush".to_string(), "sidecar"),
        ("RIVER".to_string(), "sidecar"),
        ("inkwash style".to_string(), "header"),
        ("Sumi-E".to_string(), "header"),
    ];
    assert_eq!(shown(&asset), expected);
    assert!(asset.problems.is_empty());
    assert_eq!(asset.sidecar, Some("art.json"));
    assert_eq!(asset.name, plain.name);
    assert_eq!(asset.origin.as_ref(), Some(&plain.origin));
    assert_eq!(asset.family.as_deref(), Some("krea2-turbo"));
    assert_eq!(asset.base.as_deref(), Some("krea2_turbo"));
    assert!(asset.description.is_none() && asset.sub_kind.is_none());

    for (digest, accepted) in [("0".repeat(64), false), (sha_of(&bytes).to_uppercase(), true)] {
        let data = json!({"files": [{"hashes": {"SHA256": "1".repeat(64)}}, {"hashes": {"SHA256": digest}}], "trainedWords": ["foreign-only"]});
        std::fs::write(&foreign, data.to_string()).unwrap();
        assets.scan().unwrap();
        let card = assets.get(&asset.id).unwrap();
        assert_eq!(card.triggers.iter().any(|tag| tag.word == "foreign-only"), accepted);
    }

    let partial = json!({"files": [{"name": "ink.safetensors"}, {"hashes": {"SHA256": "1".repeat(64)}}], "trainedWords": ["partial"]});
    std::fs::write(&foreign, partial.to_string()).unwrap();
    assets.scan().unwrap();
    assert!(assets.get(&asset.id).unwrap().triggers.iter().any(|tag| tag.word == "partial"));

    std::fs::write(&foreign, b"{ not json").unwrap();
    assets.scan().unwrap();
    let card = assets.get(&asset.id).unwrap();
    let [problem] = card.problems.as_slice() else {
        panic!("expected one sidecar problem: {:?}", card.problems);
    };
    let named = format!("{}: ", foreign.display()).replace('\\', "/");
    assert!(problem.replace('\\', "/").starts_with(&named), "{problem}");
    assert_eq!(shown(&card), [
        ("Mountain".to_string(), "site"),
        ("site-only word".to_string(), "site"),
        ("inkwash style".to_string(), "header"),
        ("river".to_string(), "header"),
        ("Sumi-E".to_string(), "header"),
    ]);
}

#[test]
fn a_file_put_by_hand_is_an_asset_once_it_stopped_growing_and_is_hashed_once() {
    let root = tempfile::tempdir().unwrap();
    let assets = Assets::new(root.path());
    assert!(assets.scan().unwrap().assets.is_empty(), "no folders yet is no assets, not a failure");
    let rel = "models/lora/krea2-turbo/by_hand.safetensors";
    let mut bytes = tiny_safetensors(trained());
    let file = put(root.path(), rel, &bytes[..40]);
    put(root.path(), "models/lora/krea2-turbo/notes.txt", b"not a model");
    put(root.path(), "models/image/component.safetensors", b"a manifest component is not an asset");
    let first = assets.scan().unwrap();
    assert_eq!((first.assets.len(), first.pending.clone()), (0, vec![rel.to_string()]));
    std::fs::write(&file, &bytes).unwrap();
    let second = assets.scan().unwrap();
    assert_eq!((second.assets.len(), second.pending.clone()), (0, vec![rel.to_string()]), "its length changed between the scans: still being copied");
    let third = assets.list(&Filter::default()).unwrap();
    assert_eq!(third.len(), 1);
    let asset = &third[0];
    assert_eq!((asset.id.as_str(), asset.sha256.as_str()), (&sha_of(&bytes)[..32], sha_of(&bytes).as_str()));
    assert_eq!((asset.kind, asset.family.as_deref(), asset.name.as_str(), asset.file.as_str()), (Kind::Lora, Some("krea2-turbo"), "Ink Wash", rel));
    assert_eq!((asset.base.as_deref(), asset.sidecar, asset.verified), (Some("krea2_turbo"), None, false));
    assert!(assets.get(&asset.id).is_ok());
    assert_eq!(assets.get("nothing").unwrap_err().code(), "asset_not_found");

    // the hash is kept by path, length and time: a new Assets reads it from the cache, with the file's content replaced behind it
    let cache = std::fs::read_to_string(root.path().join("models/.assets.json")).unwrap();
    assert!(cache.contains(&sha_of(&bytes)));
    let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
    bytes.reverse();
    std::fs::write(&file, &bytes).unwrap();
    std::fs::File::options().write(true).open(&file).unwrap().set_modified(modified).unwrap();
    let reopened = Assets::new(root.path());
    assert_eq!(reopened.scan().unwrap().assets[0].id, asset.id, "nothing was hashed again");

    let filtered = |filter: Filter| assets.list(&filter).unwrap().len();
    assert_eq!(filtered(Filter { kind: Some(Kind::Checkpoint), ..Default::default() }), 0);
    assert_eq!(filtered(Filter { family: Some("flux3-klein".into()), ..Default::default() }), 0);
    assert_eq!(filtered(Filter { kind: Some(Kind::Lora), family: Some("krea2-turbo".into()), text: Some("MOUNTAIN".into()) }), 1);
    std::fs::remove_file(&file).unwrap();
    assert_eq!(assets.get(&asset.id).unwrap_err().code(), "asset_not_found", "a file deleted behind the program is gone at once");
}

#[test]
fn profile_file_availability_requires_a_readable_header_for_the_approved_slot() {
    use crate::families::{self, Folder, Presence};

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("studio");
    let doc = families::doc();
    let family = doc.family("flux3-klein").unwrap();
    let slot = family.slots.iter().find(|slot| slot.slot == "llm").unwrap();
    let encoder = || {
        let disk = Folder::new(&root);
        let pick = families::pick(doc, family, 0, &disk, None).unwrap();
        families::files_of(doc, family, &pick.chosen, &disk)
            .into_iter()
            .find(|part| part.slot.as_deref() == Some(slot.slot.as_str()))
            .unwrap()
    };

    assert!(!root.exists());
    let missing = encoder();
    assert_eq!(missing.presence, Presence::Missing);
    assert!(slot.files.contains(&missing.id));

    let header = json!({
        "model.language_model.embed_tokens.weight": { "shape": [4, 2560] },
        "model.language_model.layers.0.input_layernorm.weight": { "shape": [2560] },
        "model.language_model.layers.0.self_attn.q_proj.weight": { "shape": [2560, 2560] },
        "model.visual.patch_embed.proj.weight": { "shape": [16, 3, 2, 16, 16] },
        "model.visual.deepstack_merger_list.0.linear_fc2.weight": { "shape": [2560, 16] }
    }).to_string();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend_from_slice(header.as_bytes());
    let relative = "models/image/profile.safetensors";
    let file = put(&root, relative, &bytes[..bytes.len() - 1]);
    let partial = encoder();
    assert_eq!((partial.id, partial.presence), (missing.id, Presence::Missing));

    std::fs::write(file, &bytes).unwrap();
    let available = encoder();
    assert_eq!(available.id, format!("local:{relative}"));
    assert_eq!(available.presence, Presence::Installed);
}

#[test]
fn an_install_writes_the_sidecar_and_keeps_the_pictures_that_came() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink_wash.safetensors", &bytes);
    let assets = Assets::new(root.path());
    let asset = assets.finish_install(&install("Ink Wash", Some("krea2-turbo")), &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    assert_eq!((asset.sidecar, asset.verified, asset.family.as_deref(), asset.sub_kind.as_deref()), (Some("art.json"), true, Some("krea2-turbo"), Some("LORA")));
    assert!(asset.installed_at.is_some() && asset.licence.as_ref().unwrap().commercial == Some(true));
    assert_eq!(asset.origin.as_ref().unwrap().version, "3473695");
    assert!(asset.cover);
    assert_eq!(asset.examples.len(), 1);
    assert_eq!((asset.examples[0].n, asset.examples[0].file.as_str(), asset.examples[0].picture.prompt.as_deref()), (1, "ex-1.png", Some("an ink mountain")));
    assert_eq!(asset.problems.len(), 2, "the pictures that did not come are named: {:?}", asset.problems);
    let dir = root.path().join("models/.previews").join(&asset.id);
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("examples.json")).unwrap()).unwrap();
    assert_eq!((kept["cover"].as_str(), kept["examples"][0]["prompt"].as_str(), kept["failed"].as_array().unwrap().len()), (Some("cover.png"), Some("an ink mountain"), 2));

    assert_eq!(assets.cover(&asset.id, false).unwrap(), dir.join("cover.png"));
    let thumb = assets.cover(&asset.id, true).unwrap();
    assert_eq!(image::image_dimensions(&thumb).unwrap(), (384, 192));
    assert_eq!(assets.example(&asset.id, 1, false).unwrap(), dir.join("ex-1.png"));
    assert_eq!(assets.example(&asset.id, 2, false).unwrap_err().code(), "asset_no_picture");

    let installed = assets.installed().unwrap();
    assert_eq!(installed.by_sha256(&sha_of(&bytes).to_uppercase()), Some(asset.id.clone()));
    assert_eq!(installed.by_page("civitai", "3054036"), Some(asset.id.clone()));
    assert_eq!((installed.by_sha256(&"0".repeat(64)), installed.by_page("hf", "3054036")), (None, None));

    // a file with a picture another manager left beside it shows that picture
    let other = tiny_safetensors(json!({ "x": "1" }));
    put(root.path(), "models/lora/other/neon.safetensors", &other);
    put(root.path(), "models/lora/other/neon.preview.png", &png(16, 16));
    let neon = settled(&assets).assets.into_iter().find(|one| one.file.ends_with("neon.safetensors")).unwrap();
    assert!(neon.cover && neon.examples.is_empty());
    assert!(assets.cover(&neon.id, false).unwrap().ends_with("neon.preview.png"));
}

#[test]
fn a_same_size_replacement_does_not_inherit_verified_origin() {
    let root = tempfile::tempdir().unwrap();
    let original = tiny_safetensors(json!({}));
    let file = put(root.path(), "models/lora/other/replaced.safetensors", &original);
    let assets = Assets::new(root.path());
    let mut record = install("Catalogue Name", Some("krea2-turbo"));
    record.cover = None;
    record.examples.clear();
    let original_digest = sha_of(&original);
    let asset = assets.finish_install(&record, &file, &original_digest, original.len() as u64, &FakePictures).unwrap();
    assert!(asset.verified);
    let original_index = assets.installed().unwrap();
    assert_eq!(original_index.by_sha256(&original_digest), Some(asset.id.clone()));
    assert_eq!(original_index.by_page(&record.origin.source, &record.origin.entry), Some(asset.id));
    let sidecar_path = sidecar::path_of(&file);
    let sidecar_bytes = std::fs::read(&sidecar_path).unwrap();

    let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
    let mut replacement = original;
    *replacement.last_mut().unwrap() ^= 1;
    std::fs::write(&file, &replacement).unwrap();
    std::fs::File::options().write(true).open(&file).unwrap()
        .set_modified(modified - std::time::Duration::from_secs(60)).unwrap();

    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;

        let locked = std::fs::File::options().read(true).share_mode(0).open(&file).unwrap();
        let error = assets.list(&Filter::default()).unwrap_err();
        assert!(matches!(error, AssetError::Io(detail) if detail.replace(char::from(92), "/").contains(&file.display().to_string().replace(char::from(92), "/"))));
        drop(locked);
    }

    let replacement_digest = sha_of(&replacement);
    let reopened = Assets::new(root.path());
    for inventory in [&assets, &reopened] {
        let listed = inventory.list(&Filter::default()).unwrap();
        assert_eq!(listed.len(), 1);
        let current = &listed[0];
        assert_eq!(current.sha256, replacement_digest);
        assert_eq!(current.id, replacement_digest[..32]);
        assert!(!current.verified);
        assert!(current.origin.is_none() && current.sidecar.is_none());
        assert_eq!(current.name, "replaced");
        assert!(current.description.is_none() && current.triggers.is_empty());

        let installed = inventory.installed().unwrap();
        assert_eq!(installed.by_sha256(&original_digest), None);
        assert_eq!(installed.by_page(&record.origin.source, &record.origin.entry), None);
        assert_eq!(installed.by_sha256(&replacement_digest), Some(current.id.clone()));
    }
    assert_eq!(std::fs::read(sidecar_path).unwrap(), sidecar_bytes);
}

#[test]
fn a_deleted_asset_goes_to_the_bin_with_its_sidecar_and_pictures() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink_wash.safetensors", &bytes);
    put(root.path(), "models/lora/krea2-turbo/ink_wash.civitai.info", b"{}");
    let refusing = Assets::with_bin(root.path(), Arc::new(FakeBin { dir: root.path().join("bin"), refuses: true, took: Mutex::new(Vec::new()) }));
    let asset = refusing.finish_install(&install("Ink Wash", Some("krea2-turbo")), &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    assert_eq!(refusing.delete(&asset.id).unwrap_err(), AssetError::Bin("the bin is full".into()));
    assert!(file.is_file() && refusing.get(&asset.id).is_ok(), "nothing is deleted another way when the bin refuses");

    let bin = Arc::new(FakeBin { dir: root.path().join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
    let assets = Assets::with_bin(root.path(), bin.clone());
    let deleted = assets.delete(&asset.id).unwrap();
    assert_eq!((deleted.freed_bytes, deleted.name.as_str()), (bytes.len() as u64, "Ink Wash"));
    assert_eq!(deleted.files, ["models/lora/krea2-turbo/ink_wash.safetensors".to_string(), "models/lora/krea2-turbo/ink_wash.safetensors.art.json".to_string(), format!("models/.previews/{}", asset.id)]);
    assert_eq!(bin.took.lock().unwrap().len(), 3);
    assert!(!file.exists() && !sidecar::path_of(&file).exists() && !root.path().join("models/.previews").join(&asset.id).exists());
    assert!(root.path().join("models/lora/krea2-turbo/ink_wash.civitai.info").is_file(), "another manager's sidecar is not ours to move");
    assert_eq!(assets.get(&asset.id).unwrap_err().code(), "asset_not_found");
    assert_eq!(assets.delete(&asset.id).unwrap_err().code(), "asset_not_found");
    assert!(assets.list(&Filter::default()).unwrap().is_empty());
}


#[test]
fn deleting_a_stale_digest_never_moves_the_replacement() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink_wash.safetensors", &bytes);
    let bin = Arc::new(FakeBin { dir: root.path().join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
    let assets = Assets::with_bin(root.path(), bin.clone());
    let asset = assets.finish_install(&install("Ink Wash", Some("krea2-turbo")), &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    let sidecar = sidecar::path_of(&file);
    let preview_dir = layout::previews_dir(root.path(), &asset.id);
    let cover = assets.cover(&asset.id, false).unwrap();
    let sidecar_bytes = std::fs::read(&sidecar).unwrap();
    let cover_bytes = std::fs::read(&cover).unwrap();
    let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
    let mut replacement = bytes.clone();
    *replacement.last_mut().unwrap() ^= 1;
    std::fs::write(&file, &replacement).unwrap();
    std::fs::File::options().write(true).open(&file).unwrap().set_modified(modified).unwrap();
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), modified);

    assert_eq!(assets.delete(&asset.id).unwrap_err(), AssetError::NotFound(asset.id.clone()));
    assert!(bin.took.lock().unwrap().is_empty());
    assert!(!bin.dir.exists());
    assert_eq!(std::fs::read(&file).unwrap(), replacement);
    assert_eq!(std::fs::read(&sidecar).unwrap(), sidecar_bytes);
    assert_eq!(std::fs::read(&cover).unwrap(), cover_bytes);

    std::fs::write(&file, &bytes).unwrap();
    let deleted = assets.delete(&asset.id).unwrap();
    assert_eq!(deleted.freed_bytes, bytes.len() as u64);
    assert_eq!(deleted.files, [asset.file, layout::relative(root.path(), &sidecar), layout::relative(root.path(), &preview_dir)]);
    assert_eq!(*bin.took.lock().unwrap(), [file, sidecar, preview_dir]);
}

#[test]
fn deleting_a_missing_cached_path_never_moves_an_identical_copy() {
    let root = tempfile::tempdir().unwrap();
    let bytes = tiny_safetensors(trained());
    let file = put(root.path(), "models/lora/krea2-turbo/ink_wash.safetensors", &bytes);
    let bin = Arc::new(FakeBin { dir: root.path().join("bin"), refuses: false, took: Mutex::new(Vec::new()) });
    let assets = Assets::with_bin(root.path(), bin.clone());
    let asset = assets.finish_install(&install("Ink Wash", Some("krea2-turbo")), &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    let sidecar = sidecar::path_of(&file);
    let cover = assets.cover(&asset.id, false).unwrap();
    let sidecar_bytes = std::fs::read(&sidecar).unwrap();
    let cover_bytes = std::fs::read(&cover).unwrap();

    std::fs::remove_file(&file).unwrap();
    assert_eq!(assets.delete(&asset.id).unwrap_err(), AssetError::NotFound(asset.id.clone()));
    assert!(bin.took.lock().unwrap().is_empty());
    assert_eq!(std::fs::read(&sidecar).unwrap(), sidecar_bytes);
    assert_eq!(std::fs::read(&cover).unwrap(), cover_bytes);

    std::fs::write(&file, &bytes).unwrap();
    let copy_path = "models/lora/krea2-turbo/ink_wash_copy.safetensors";
    let copy = put(root.path(), copy_path, &bytes);
    let indexed = settled(&assets);
    assert_eq!(indexed.assets[0].file, asset.file);
    assert_eq!(indexed.assets[0].copies, [copy_path.to_string()]);

    std::fs::remove_file(&file).unwrap();
    assert_eq!(assets.delete(&asset.id).unwrap_err(), AssetError::NotFound(asset.id.clone()));
    assert!(bin.took.lock().unwrap().is_empty());
    assert!(!bin.dir.exists());
    assert_eq!(std::fs::read(&copy).unwrap(), bytes);
    assert_eq!(std::fs::read(&sidecar).unwrap(), sidecar_bytes);
    assert_eq!(std::fs::read(&cover).unwrap(), cover_bytes);

    std::fs::write(&file, &bytes).unwrap();
    let deleted = assets.delete(&asset.id).unwrap();
    assert_eq!(deleted.freed_bytes, bytes.len() as u64);
    assert_eq!(deleted.files, [asset.file, layout::relative(root.path(), &sidecar)]);
    assert_eq!(*bin.took.lock().unwrap(), [file, sidecar]);
    assert_eq!(std::fs::read(&copy).unwrap(), bytes);
    assert_eq!(std::fs::read(&cover).unwrap(), cover_bytes);
}

/// A safetensors file of one tensor named `tensor`, with `metadata` as its `__metadata__`.
fn named_tensor(tensor: &str, metadata: Value) -> Vec<u8> {
    let header = json!({ "__metadata__": metadata, tensor: { "dtype": "F32", "shape": [1], "data_offsets": [0, 4] } }).to_string();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend_from_slice(header.as_bytes());
    bytes.extend_from_slice(&[1, 2, 3, 4]);
    bytes
}

#[test]
fn a_file_put_by_hand_is_bound_to_its_family_by_its_tensors_and_by_the_base_its_header_names() {
    let root = tempfile::tempdir().unwrap();
    let assets = Assets::new(root.path());
    // the header names a base the way trainers do: the catalogue's aliases bind it
    put(root.path(), "models/lora/other/by_header.safetensors", &named_tensor("w", json!({ "ss_base_model_version": "flux3", "ss_network_module": "networks.lora" })));
    // the header lies about the base; the names of the tensors are FLUX.3's
    put(
        root.path(),
        "models/lora/other/by_tensors.safetensors",
        &named_tensor("lora_unet_txt_mode_blocks_0_q_proj.lora_down.weight", json!({ "ss_base_model_version": "sdxl_base_v1-0", "ss_network_module": "networks.lora" })),
    );
    // a base the program has no family for stays without one
    put(root.path(), "models/lora/other/stranger.safetensors", &named_tensor("lora_unet_down_blocks_0.lora_down.weight", json!({ "ss_base_model_version": "sdxl_base_v1-0", "ss_network_module": "networks.lora" })));
    let found = settled(&assets).assets;
    let family = |name: &str| found.iter().find(|asset| asset.file.ends_with(name)).unwrap_or_else(|| panic!("no {name}")).family.clone();
    assert_eq!(family("by_header.safetensors").as_deref(), Some("flux3-klein"));
    assert_eq!(family("by_tensors.safetensors").as_deref(), Some("flux3-klein"));
    assert_eq!(family("stranger.safetensors"), None);
    let base = found.iter().find(|asset| asset.file.ends_with("by_tensors.safetensors")).unwrap().base.clone();
    assert_eq!(base.as_deref(), Some("sdxl_base_v1-0"), "the header's word is shown as it is");
}

#[test]
fn the_family_a_site_states_stays_though_the_tensors_are_named_like_a_sibling_family() {
    let root = tempfile::tempdir().unwrap();
    let assets = Assets::new(root.path());
    // FLUX.3 Klein and Klein Base name their tensors alike, and only Klein lists the markers
    let klein_tensors = |made_for: &str| named_tensor("lora_unet_txt_mode_blocks_0_q_proj.lora_down.weight", json!({ "ss_network_module": "networks.lora", "made_for": made_for }));
    // installed by the program from a page of the site that says Klein Base
    let bytes = klein_tensors("the site");
    let file = put(root.path(), "models/lora/flux3-klein-base/from_site.safetensors", &bytes);
    let from_site = Install { base: Some("Flux.3 Klein-base".into()), ..install("From The Site", Some("flux3-klein-base")) };
    let installed = assets.finish_install(&from_site, &file, &sha_of(&bytes), bytes.len() as u64, &FakePictures).unwrap();
    assert_eq!(installed.family.as_deref(), Some("flux3-klein-base"));
    // put by another manager with the site's record beside it
    put(root.path(), "models/lora/other/by_manager.safetensors", &klein_tensors("a manager"));
    put(root.path(), "models/lora/other/by_manager.civitai.info", json!({ "model": { "name": "By Manager", "type": "LORA" }, "baseModel": "Flux.3 Klein-base" }).to_string().as_bytes());
    // put by hand with nothing beside it: no site speaks for it, the tensors do
    put(root.path(), "models/lora/other/by_hand.safetensors", &klein_tensors("a person"));
    let found = settled(&assets).assets;
    let family = |name: &str| found.iter().find(|asset| asset.file.ends_with(name)).unwrap_or_else(|| panic!("no {name}")).family.clone();
    assert_eq!(family("from_site.safetensors").as_deref(), Some("flux3-klein-base"), "the program's own record of the site");
    assert_eq!(family("by_manager.safetensors").as_deref(), Some("flux3-klein-base"), "another program's record of the site");
    assert_eq!(family("by_hand.safetensors").as_deref(), Some("flux3-klein"));
}

#[test]
fn krea_2_is_one_family_whether_a_header_a_sidecar_or_the_site_names_it() {
    let root = tempfile::tempdir().unwrap();
    let assets = Assets::new(root.path());
    // Civitai's "Krea 2" is the base the LoRAs are trained on (`catalog::families` maps it); the fast model
    // has its own name there
    let site = "krea2-raw";
    // the files carry no tensor of a known family: only the name of the base speaks
    for (at, word) in ["Krea 2", "krea2", "krea-2", "Krea_2"].into_iter().enumerate() {
        put(root.path(), &format!("models/lora/other/header_{at}.safetensors"), &named_tensor("w", json!({ "ss_base_model_version": word, "ss_network_module": "networks.lora", "n": at })));
    }
    put(root.path(), "models/lora/other/sidecar.safetensors", &named_tensor("w", json!({ "ss_network_module": "networks.lora", "n": "sidecar" })));
    put(root.path(), "models/lora/other/sidecar.civitai.info", json!({ "model": { "name": "Beside", "type": "LORA" }, "baseModel": "Krea 2" }).to_string().as_bytes());
    let found = settled(&assets).assets;
    assert_eq!(found.len(), 5);
    for asset in &found {
        assert_eq!(asset.family.as_deref(), Some(site), "{}", asset.file);
    }
}

#[test]
fn optional_lora_needs_exact_identity_and_a_unique_catalogue_base() {
    let mut doc = crate::families::doc().clone();
    let index = doc.families.iter().position(|f| f.id == "qwen-image-21-uncensored").unwrap();
    let extra = doc.families[index].extras.iter().find(|e| e.file == "image-lora-qwen21-omni-turbo-4step").unwrap().clone();
    let file = doc.file(&extra.file).unwrap().clone();
    let identify = |d: &crate::families::Doc| catalogue_lora(d, file.bytes, &file.sha256.to_uppercase()).map(|(id, name)| (id.to_owned(), name.to_owned()));
    assert_eq!(identify(&doc), Some((doc.families[index].id.clone(), file.name.clone())));
    assert_eq!(catalogue_lora(&doc, file.bytes + 1, &file.sha256), None);
    assert_eq!(catalogue_lora(&doc, file.bytes, &"0".repeat(64)), None);
    doc.families.iter_mut().find(|f| f.id == "qwen-image-21-turbo").unwrap().extras.push(extra);
    assert_eq!(identify(&doc), None);
}
