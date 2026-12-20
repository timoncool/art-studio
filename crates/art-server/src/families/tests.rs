use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::compat::{of_family, of_file};
use super::doc::{self, Doc};
use super::sets::{self, Disk, Fit, Presence};
use super::store::{self, Origin, Store, Taken};
use super::*;
use crate::catalog::Kind;

const GIB: u64 = 1 << 30;

fn shipped() -> Doc {
    doc().clone()
}

fn text(doc: &Doc) -> String {
    serde_json::to_string(doc).unwrap()
}

/// A data folder told by a table of lengths, and of the hashes of the files that were read whole.
#[derive(Default)]
struct Lengths(HashMap<String, u64>, HashMap<String, String>);

impl Disk for Lengths {
    fn len(&self, dest: &str) -> Option<u64> {
        self.0.get(dest).copied()
    }

    fn sha256(&self, dest: &str) -> Option<String> {
        self.1.get(dest).cloned()
    }
}

impl Lengths {
    fn with(doc: &Doc, ids: &[&str]) -> Lengths {
        Lengths(ids.iter().map(|id| doc.file(id).unwrap()).map(|file| (file.dest.clone(), file.bytes)).collect(), HashMap::new())
    }
}

/// Engines that run the named families, and LoRAs on those of `loras`.
struct Engines(&'static [&'static str], &'static [&'static str]);

impl Runs for Engines {
    fn family(&self, family: &str) -> bool {
        self.0.contains(&family)
    }

    fn lora(&self, family: &str) -> bool {
        self.1.contains(&family)
    }
}

#[test]
fn cards_and_quant_rows_use_the_same_profile_without_changing_the_signed_recipe() {
    struct Profile(art_engine_api::Defaults);
    impl Runs for Profile {
        fn family(&self, id: &str) -> bool { id == "qwen-image-21-uncensored" }
        fn lora(&self, _: &str) -> bool { false }
        fn profile(&self, engine: &str, id: &str) -> Option<&art_engine_api::Defaults> {
            (engine == "sdcpp" && self.family(id)).then_some(&self.0)
        }
    }
    let loaded = Store::shipped().current();
    let doc = loaded.doc;
    let id = "qwen-image-21-uncensored";
    let original = doc.family(id).unwrap().defaults.clone();
    let runs = Profile(art_engine_api::Defaults {
        steps: 35, guidance: Some(5.0), sampler: Some("er_sde".into()),
        width: 1024, height: 1024, ..Default::default()
    });
    let disk = Lengths::default();
    let cards = super::Cards::from(24 * GIB);
    let chosen = |_: &str| None;
    let mut answer = view::overview(loaded, Default::default(), cards, &disk, &runs, &chosen);
    answer.add_selection(doc, cards, &disk, &runs, &chosen, false, None).unwrap();
    let card = answer.families.iter().find(|card| card.id == id).unwrap();
    assert_eq!(card.defaults.steps, Some(35));
    assert_eq!(card.defaults.guidance, Some(5.0));
    assert_eq!(card.defaults.sampler.as_deref(), Some("er_sde"));
    assert_eq!(card.defaults.size_multiple, original.size_multiple);
    let rows = serde_json::to_value(card).unwrap();
    let rows = rows["selection"].as_array().unwrap();
    assert!(!rows.is_empty() && rows.iter().all(|row| row["default_steps"] == 35));
    assert_eq!(doc.family(id).unwrap().defaults, original);
    let other = answer.families.iter().find(|card| card.id == "krea2-turbo").unwrap();
    assert_eq!(other.defaults, doc.family(&other.id).unwrap().defaults);
}

#[test]
fn selection_rows_keep_catalogue_criteria_and_historical_evidence_on_the_same_variant() {
    let loaded = Store::shipped().current();
    let doc = loaded.doc;
    let family = doc.family("krea2-turbo").unwrap();
    let disk = Lengths::default();
    let runs = Engines(&["krea2-turbo"], &["krea2-turbo"]);
    let cards = super::Cards::from(12 * GIB);
    let chosen = |_: &str| None;
    let mut answer = view::overview(loaded, Default::default(), cards, &disk, &runs, &chosen);
    answer.add_selection(doc, cards, &disk, &runs, &chosen, false, None).unwrap();
    let krea = answer.families.iter().find(|family| family.id == "krea2-turbo").unwrap();
    let serialized = serde_json::to_value(krea).unwrap();
    let rows = serialized["selection"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    let row = &rows[0];
    assert_eq!(row["quant"], "Q4_K_M");
    assert_eq!(row["bytes"], doc.file("image-krea2-turbo").unwrap().bytes);
    assert_eq!(row["need"], serde_json::to_value(krea.variants[0].need).unwrap());
    assert!(row["need"]["resident_bytes"].as_u64().unwrap() > row["need"]["swap_bytes"].as_u64().unwrap());
    assert_eq!(row["licence"], serde_json::to_value(&family.licence).unwrap());
    assert_eq!(row["access"], "open");
    assert_eq!(row["original_access"], "on_request");
    assert_eq!(row["default_steps"], 8);
    assert_eq!(row["edit_claims"], serde_json::json!(["edit_by_references"]));
    assert_eq!(row["control_claims"], serde_json::json!([]));
    assert_eq!(row["lora_enabled_here"], true);
    assert_eq!(row["lora_weight"], 1.5);
    assert_eq!(krea.lora_weight, 1.5);
    let platforms = row["platforms"].as_array().unwrap();
    for version in ["b0d4b74", "4da3dd9"] {
        let build = platforms.iter().find(|build| build["release"] == version && build["build"] == "sd-engine-cuda12").unwrap();
        assert_eq!(build["status"], "unverified");
    }
    let records = row["recorded"].as_array().unwrap();
    assert_eq!(records.len(), 1);
    let measured = &records[0];
    assert_eq!(measured["platform"], "windows-x86_64");
    assert_eq!(measured["release"], "b0d4b74");
    assert_eq!(measured["build"], "sd-engine-cuda12");
    assert_eq!(measured["modes"], serde_json::json!(["create"]));
    assert_eq!(measured["components"], serde_json::json!(["Qwen3-VL 4B Q4_K_M", "Wan 2.1 VAE"]));
    assert!(measured["identity"].is_null());
    assert!(measured["step_range"].is_null());
    assert!(measured["source"].as_str().unwrap().ends_with("docs/DECISIONS.md#L541-L549"));
}

#[test]
fn selection_evidence_rejects_unknown_variants_and_unpinned_sources() {
    let evidence = include_str!("../../../../docs/components/1/selection-evidence.json");
    let doc = shipped();
    let invalid = evidence.replacen("\"quant\": \"Q4_K_M\"", "\"quant\": \"not-in-catalogue\"", 1);
    let error = view::parse_selection_evidence(&doc, &invalid).unwrap_err();
    assert!(error.starts_with("unknown selection variant") && error.contains("not-in-catalogue"));
    let invalid = evidence.replacen("/blob/5c5b575a0e099d2329d1111075c73d61c6bffadd/", "/blob/main/", 1);
    assert!(view::parse_selection_evidence(&doc, &invalid).unwrap_err().starts_with("invalid or duplicate selection evidence"));
}

#[test]
fn additional_quantizations_are_explicit_options_not_new_automatic_downloads() {
    let doc = doc();
    let empty = Lengths::default();
    for (id, quant, bytes) in [
        ("ideogram4-6", "Q5_K_M", 8_972_756_704u64),
        ("ideogram4-6", "Q6_K", 9_580_017_376),
        ("ideogram4-6", "Q8_0", 10_140_666_976),
        ("qwen-image-21", "Q6_K_XL", 6_718_506_720),
        ("qwen-image-21-turbo", "Q6_K_XL", 6_718_506_816),
        ("minimax-h3-image", "Q5_K_S", 13_934_375_648),
        ("minimax-h3-image", "UD-Q5_K_XL", 15_472_470_752),
    ] {
        let family = doc.family(id).unwrap();
        let choice = sets::pick(doc, family, 24 * GIB, &empty, Some(quant)).unwrap();
        let files = files_of(doc, family, &choice.chosen, &empty);
        let weights = files.iter().find(|file| file.role == PartRole::Diffusion).unwrap();
        assert_eq!(weights.quant.as_deref(), Some(quant));
        assert_eq!(weights.bytes, bytes);
        assert!(weights.required);
        assert!(files.iter().any(|file| file.role == PartRole::TextEncoder));
        assert!(files.iter().any(|file| file.role == PartRole::Vae));
        assert!(!files.iter().any(|file| matches!(file.role, PartRole::Projector | PartRole::Lora)));
        let mut baseline = family.clone();
        baseline.variants.retain(|variant| variant.quant != quant);
        for gb in [0, 8, 12, 16, 24, 48] {
            let before = sets::pick(doc, &baseline, gb * GIB, &empty, None).unwrap();
            let after = sets::pick(doc, family, gb * GIB, &empty, None).unwrap();
            assert_eq!(before.chosen.variant.quant, after.chosen.variant.quant, "{id}: {gb} GB");
        }
        let only = Lengths::with(doc, &[&weights.id]);
        assert_eq!(sets::pick(doc, family, 24 * GIB, &only, None).unwrap().chosen.variant.quant, quant);
        let both = Lengths::with(doc, &[&weights.id, &family.variants[0].files["diffusion_model"]]);
        assert_ne!(sets::pick(doc, family, 24 * GIB, &both, None).unwrap().chosen.variant.quant, quant);
        assert_eq!(sets::in_use(doc, family, 24 * GIB, &both, Some(quant)).unwrap().chosen.variant.quant, quant);
    }
}

#[test]
fn the_shipped_catalogue_names_every_file_with_its_revision_size_and_hash() {
    let doc = shipped();
    assert_eq!(doc.schema_version, doc::SCHEMA_VERSION);
    assert_eq!(doc.sets.len(), 13, "the curated sets including Ideogram 4.6");
    for file in doc.files.iter().filter(|file| file.role != doc::PartRole::Detector) {
        assert!(!doc.users(&file.id).is_empty(), "{} belongs to no family", file.id);
    }
    for family in doc.families.iter().filter(|family| !family.variants.is_empty()) {
        assert!(family.slots.iter().any(|slot| slot.required), "{}", family.id);
        assert!(doc.sets.iter().any(|set| set.families.contains(&family.id)) || family.can.iter().any(|can| can == "training_base"), "{} is in no set", family.id);
    }
}


#[test]
fn the_slots_of_a_family_are_the_slots_of_the_engines_recipe() {
    let recipes = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../art-engine-sdcpp/recipes");
    let doc = shipped();
    for family in doc.families.iter().filter(|family| !family.slots.is_empty()) {
        let file = recipes.join(format!("{}.json", family.id));
        let recipe: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()))).unwrap();
        let declared: Vec<(&str, bool)> = recipe["slots"].as_array().unwrap().iter().map(|slot| (slot["id"].as_str().unwrap(), slot["required"].as_bool().unwrap())).collect();
        for slot in &family.slots {
            let required = declared.iter().find(|(id, _)| *id == slot.slot).unwrap_or_else(|| panic!("{}: the recipe has no slot {}", family.id, slot.slot)).1;
            assert_eq!(slot.required, required, "{}: {}", family.id, slot.slot);
        }
        for (id, _) in declared.iter().filter(|(_, required)| *required) {
            assert!(family.slots.iter().any(|slot| slot.slot == *id), "{}: the required slot {id} has no files", family.id);
        }
        let groups: Vec<Vec<&str>> = recipe["required_any"].as_array().into_iter().flatten().map(|group| group.as_array().unwrap().iter().map(|slot| slot.as_str().unwrap()).collect()).collect();
        for group in &groups {
            let members: Vec<&doc::Slot> = family.slots.iter().filter(|slot| group.contains(&slot.slot.as_str())).collect();
            assert!(!members.is_empty(), "{}: no file for any of {group:?}", family.id);
            assert!(members.iter().all(|slot| slot.one_of.is_some() && slot.one_of == members[0].one_of), "{}: {group:?} is one group", family.id);
        }
        for slot in family.slots.iter().filter(|slot| slot.one_of.is_some()) {
            assert!(groups.iter().any(|group| group.contains(&slot.slot.as_str())), "{}: the recipe needs no one of a group with {}", family.id, slot.slot);
        }
    }
}

#[test]
fn files_a_neighbour_program_has_keep_its_name_size_and_hash() {
    // Dungeon Ultimate's `du-server/src/setup.rs`: the same four values, or the neighbour's file is not taken
    let doc = shipped();
    let pinned = |id: &str| {
        let file = doc.file(id).unwrap();
        (file.dest.as_str(), file.bytes, file.sha256.as_str(), file.url.as_str())
    };
    assert_eq!(
        pinned("image-krea2-turbo"),
        (
            "models/image/krea2-turbo-Q4_K_M.gguf",
            7_216_993_376,
            "273a98be1afe317bc7228403b6434647eaf866cebe6aff1980c401b950473807",
            "https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf"
        )
    );
    assert_eq!(
        pinned("image-encoder-qwen3-vl-4b"),
        (
            "models/image/qwen3-vl-4b-abliterated-Q4_K_M.gguf",
            2_497_282_240,
            "9789bbc02e77bf3b9cfe7b54a6b212a1e8904ffc77df61243353a05fcb203167",
            "https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf"
        )
    );
    assert_eq!(
        pinned("image-vae-wan21"),
        (
            "models/image/wan_2.1_vae.safetensors",
            253_815_318,
            "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
            "https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors"
        )
    );
    assert_eq!(
        pinned("image-lora-krea2-identity-edit"),
        (
            "models/image/krea2-identity-edit-r128.safetensors",
            914_159_744,
            "f53db0bb4b081d638f196865cbc9f055379704fafb788336784fc1ccde18d825",
            "https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors"
        )
    );
}

#[test]
fn vision_external_data_is_pinned_and_paired_in_the_same_directory() {
    let mut catalogue = shipped();
    let mut graph = catalogue.files.iter().find(|file| file.role == doc::PartRole::Detector).unwrap().clone();
    graph.id = "vision-test-graph".into();
    graph.dest = "models/aux/vision/example/onnx_decoder.onnx".into();
    let mut data = graph.clone();
    data.id = "vision-test-data".into();
    data.dest = "models/aux/vision/example/decoder.onnx_data".into();
    let index = catalogue.files.len();
    catalogue.files.push(data.clone());
    assert_eq!(doc::parse(&text(&catalogue)).unwrap_err().code, "bad_destination");
    catalogue.files.push(graph);
    doc::parse(&text(&catalogue)).unwrap();
    catalogue.files[index + 1].dest = "models/aux/vision/example/decoder.onnx".into();
    doc::parse(&text(&catalogue)).unwrap();
    let reject = |change: &dyn Fn(&mut doc::FileEntry), expected| {
        let mut invalid = catalogue.clone();
        change(&mut invalid.files[index]);
        assert_eq!(doc::parse(&text(&invalid)).unwrap_err().code, expected);
    };
    reject(&|file| file.url = format!("https://huggingface.co/a/b/resolve/main/{}/x.onnx_data", "a".repeat(40)), "file_unpinned");
    reject(&|file| file.url = format!("https://example.org/x?ref=/{}/x", "a".repeat(40)), "file_unpinned");
    reject(&|file| file.sha256.clear(), "file_without_sha256");
    reject(&|file| file.bytes = 0, "file_without_size");
    reject(&|file| file.role = doc::PartRole::Diffusion, "bad_destination");
    for dest in ["models/aux/vision/other/decoder.onnx_data", "models/aux/vision/example/../decoder.onnx_data",
                 "models/aux/vision/example/decoder.onnx_data:payload", "models/image/decoder.onnx_data",
                 "models/image/NUL.gguf", "models/image/COM1./model.gguf", "models/image/a?/model.gguf"] {
        reject(&|file| file.dest = dest.into(), "bad_destination");
    }
}

#[test]
fn a_document_that_could_write_outside_the_models_or_is_not_pinned_is_refused() {
    let good = shipped();
    assert!(doc::parse(&text(&good)).is_ok());
    let refused = |change: &dyn Fn(&mut Doc)| {
        let mut doc = good.clone();
        change(&mut doc);
        doc::parse(&text(&doc)).unwrap_err().code
    };
    assert_eq!(refused(&|doc| doc.schema_version = 2), "schema_version");
    assert_eq!(refused(&|doc| doc.revision = 0), "bad_document");
    assert_eq!(refused(&|doc| doc.files[0].url = doc.files[0].url.replace("bd53e520a64472adaff780da0b2f2d7eb1605e30", "main")), "file_unpinned");
    assert_eq!(refused(&|doc| doc.files[0].url = doc.files[0].url.replace("https://", "http://")), "file_unpinned");
    assert_eq!(refused(&|doc| doc.files[0].bytes = 0), "file_without_size");
    assert_eq!(refused(&|doc| doc.files[0].sha256 = "abc".into()), "file_without_sha256");
    assert_eq!(refused(&|doc| doc.files[0].sha256 = doc.files[0].sha256.to_uppercase()), "file_without_sha256");
    for dest in ["../models/image/a.gguf", "models/image/../../a.gguf", "C:/models/image/a.gguf", "/models/image/a.gguf", "models/engine/sd-vulkan/stable-diffusion.dll", "models/image/a.exe", "models/image/.hidden.gguf", "models\\image\\a.gguf", "tools/a.gguf"] {
        assert_eq!(refused(&|doc| doc.files[0].dest = dest.into()), "bad_destination", "{dest}");
    }
    assert_eq!(refused(&|doc| doc.files[1].id = doc.files[0].id.clone()), "file_twice");
    assert_eq!(refused(&|doc| doc.files[1].dest = doc.files[0].dest.to_uppercase().replace("MODELS/IMAGE", "models/image").replace(".GGUF", ".gguf")), "destination_twice");
    assert_eq!(refused(&|doc| doc.families[0].variants[0].files.insert("diffusion_model".into(), "nope".into()).map(|_| ()).unwrap()), "unknown_file");
    assert_eq!(refused(&|doc| doc.families[0].variants[0].files.clear()), "variant_slots");
    assert_eq!(refused(&|doc| {
        let mut duplicate = doc.families[0].variants[0].clone();
        duplicate.quant.make_ascii_lowercase();
        doc.families[0].variants.push(duplicate);
    }), "bad_quant");
    assert_eq!(refused(&|doc| doc.sets[0].families.push("nope".into())), "unknown_family");
    assert_eq!(doc::parse("{").unwrap_err().code, "bad_json");
    assert_eq!(doc::parse("{\"schema_version\":1}").unwrap_err().code, "bad_document");
}

#[test]
fn a_base_is_bound_to_its_family_by_the_names_headers_and_sites_use() {
    let doc = shipped();
    let family = |base: &str| doc.family_of_base(base).map(|family| family.id.as_str());
    assert_eq!(family("flux3"), Some("flux3-klein"));
    assert_eq!(family("FLUX.3"), Some("flux3-klein"));
    assert_eq!(family("Flux.3 Klein"), Some("flux3-klein"));
    assert_eq!(family("black-forest-labs/flux-3-image-klein-base"), Some("flux3-klein-base"));
    assert_eq!(family("Qwen 2.1"), Some("qwen-image-21"));
    // "Krea 2" is the base on the site, in a sidecar and in a header alike; the fast model is named in full
    for word in ["krea2", "Krea 2", "krea-2", "krea/Krea-2-Raw"] {
        assert_eq!(family(word), Some("krea2-raw"), "{word}");
    }
    for word in ["krea2_turbo", "Krea 2 Turbo", "krea/Krea-2-Turbo"] {
        assert_eq!(family(word), Some("krea2-turbo"), "{word}");
    }
    assert_eq!(family("sdxl_base_v1-0"), None);
    assert_eq!(family(""), None);
    // no name belongs to two families, however it is written: such a document is not taken
    let mut twice = doc.clone();
    twice.families.iter_mut().find(|family| family.id == "krea2-turbo").unwrap().base.aliases.push("KREA_2".into());
    let refused = doc::parse(&text(&twice)).unwrap_err();
    assert_eq!(refused.code, "base_name_twice", "{refused}");
    assert!(doc::parse(&text(&doc)).is_ok());
    let tensors = |names: &[&str]| doc.family_of_tensors(names.iter().copied()).map(|family| family.id.as_str());
    assert_eq!(tensors(&["lora_unet_txt_mode_blocks_0_q_proj.lora_down.weight"]), Some("flux3-klein"));
    assert_eq!(tensors(&["transformer_blocks.3.img_mlp.gate_up.lora_A.weight"]), Some("qwen-image-21"));
    assert_eq!(tensors(&["token_refiner.refiner_blocks.0.lora_A.weight"]), Some("minimax-h3-image"));
    assert_eq!(tensors(&["txt_in.individual_token_refiner.blocks.0.lora_A.weight"]), None, "Hunyuan's refiner is not H3's");
    assert_eq!(tensors(&["blocks.4.attn.wq.lora_down.weight"]), Some("krea2-turbo"));
    assert_eq!(tensors(&["lora_unet_down_blocks_0_attentions_0.lora_down.weight"]), None);
}

fn picked(doc: &Doc, family: &str, gigabytes: u64, disk: &dyn Disk) -> (String, String, &'static str, Fit) {
    let family = doc.family(family).unwrap();
    let pick = sets::pick(doc, family, gigabytes * GIB, disk, None).unwrap();
    let encoder = pick.chosen.parts.iter().find(|(slot, _)| slot.slot == "llm").map(|(_, file)| file.quant.clone().unwrap()).unwrap();
    (pick.chosen.variant.quant.clone(), encoder, pick.reason, pick.fit)
}

#[test]
fn the_quantization_for_a_card_is_the_largest_that_fits_and_never_replaces_one_on_disk() {
    let doc = shipped();
    let empty = Lengths::default();
    let klein = |gigabytes| picked(&doc, "flux3-klein", gigabytes, &empty);
    // FLUX.3 Klein, the light set of the spec, "for 4-6 GB with a part in the computer's memory": 4 and 6 GB take
    // its smallest files that way, 8 GB takes it with the encoder leaving first, 3 GB is below the set
    assert_eq!(klein(0), ("Q4_K_M".into(), "Q4_K_M".into(), "smallest_no_card", Fit::NoCard));
    assert_eq!(klein(3), ("Q4_K_M".into(), "Q4_K_M".into(), "smallest_nothing_fits", Fit::TooLarge));
    assert_eq!(klein(4), ("Q4_K_M".into(), "Q4_K_M".into(), "smallest_with_offload", Fit::FitsWithOffload));
    assert_eq!(klein(6), ("Q4_K_M".into(), "Q4_K_M".into(), "smallest_with_offload", Fit::FitsWithOffload));
    let family = doc.family("flux3-klein").unwrap();
    let on_six = sets::pick(&doc, family, 6 * GIB, &empty, None).unwrap();
    let offload = on_six.offload.expect("what lies where");
    assert_eq!((offload.card_bytes, offload.card_bytes + offload.ram_bytes), (6 * GIB - sets::RESERVE, on_six.need.swap_bytes), "the card is filled to its reserve, the rest is in the computer's memory");
    assert!(offload.ram_bytes > 0 && sets::pick(&doc, family, 8 * GIB, &empty, None).unwrap().offload.is_none());
    // every quantization gets the state on such a card, each with its own bytes
    let view = super::view::family(&doc, family, 6 * GIB, &empty, &Engines(&[], &[]), None);
    assert!(view.variants.iter().all(|variant| variant.fit == Fit::FitsWithOffload && variant.offload.is_some_and(|offload| offload.card_bytes + offload.ram_bytes == variant.need.swap_bytes)));
    assert_eq!(view.pick.as_ref().map(|pick| (pick.fit, pick.offload)), Some((Fit::FitsWithOffload, Some(offload))));
    // a family of no set has no such card
    assert_eq!(sets::offload_from(&doc, doc.family("flux3-klein-base").unwrap()), None);
    assert_eq!(picked(&doc, "flux3-klein-base", 6, &empty).3, Fit::TooLarge);
    assert_eq!(klein(8), ("UD-Q5_K_XL".into(), "Q8_0".into(), "largest_with_swap", Fit::FitsWithSwap));
    assert_eq!(klein(12), ("Q8_0".into(), "Q4_K_M".into(), "largest_that_fits", Fit::Fits));
    assert_eq!(klein(24), ("Q8_0".into(), "Q8_0".into(), "largest_that_fits", Fit::Fits));
    // Qwen-Image 2.1 Turbo, the main set: "12 GB and more, 8 GB with swapping" of the spec
    let qwen = |gigabytes| picked(&doc, "qwen-image-21-turbo", gigabytes, &empty);
    assert_eq!(qwen(6), ("Q4_K_S".into(), "IQ4_XS".into(), "smallest_nothing_fits", Fit::TooLarge));
    assert_eq!(qwen(8), ("Q4_K_M".into(), "Q5_K_M".into(), "largest_with_swap", Fit::FitsWithSwap));
    assert_eq!(qwen(12), ("Q4_K_S".into(), "IQ4_XS".into(), "largest_that_fits", Fit::Fits));
    assert_eq!(qwen(24), ("Q8_0".into(), "Q8_0".into(), "largest_that_fits", Fit::Fits));
    let minimax = |gigabytes| picked(&doc, "minimax-h3-image", gigabytes, &empty);
    assert_eq!(minimax(12).3, Fit::TooLarge);
    assert_eq!(minimax(24), ("Q6_K".into(), "Q4_K_M".into(), "largest_with_swap", Fit::FitsWithSwap));
    // what is on disk is the choice, whatever the card
    let small = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b"]);
    assert_eq!(picked(&doc, "flux3-klein", 24, &small), ("Q4_K_M".into(), "Q4_K_M".into(), "installed", Fit::Fits));
    assert_eq!(sets::pick(&doc, family, 24 * GIB, &small, Some("Q8_0")).unwrap().chosen.variant.quant, "Q8_0", "a person names another one");
    assert!(sets::pick(&doc, family, 24 * GIB, &small, Some("Q2_K")).is_none());
    assert_eq!(picked(&doc, "krea2-raw", 24, &empty).0, "Q8_0");
}

#[test]
fn a_model_counts_its_files_on_disk_and_names_the_missing_parts() {
    let doc = shipped();
    let runs = Engines(&["flux3-klein", "krea2-turbo"], &[]);
    let disk = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b"]);
    let klein = super::view::family(&doc, doc.family("flux3-klein").unwrap(), 8 * GIB, &disk, &runs, None);
    assert_eq!((klein.files_on_disk, klein.files_total, klein.complete), (2, 4, false));
    let missing: Vec<(&str, u64)> = klein.missing.iter().map(|file| (file.id.as_str(), file.bytes)).collect();
    assert_eq!(missing, [("image-vae-flux2", 336_211_292), ("image-tae-flux2", 10_723_524)]);
    assert_eq!(klein.missing_bytes, 336_211_292 + 10_723_524);
    assert!(klein.optional_files.iter().any(|file| file.id == KREA_PROJECTOR && file.bytes == 836_180_576));
    assert_eq!(klein.blocking.len(), 1, "one decoder of the two is needed");
    assert_eq!(klein.blocking[0].slot, "vae");
    assert!(klein.blocking[0].text.contains("FLUX.3 Image Klein"));
    assert_eq!(klein.pick.as_ref().unwrap().reason, "installed");
    assert!(klein.variants.iter().any(|variant| variant.quant == "Q4_K_M" && variant.installed && variant.picked));
    assert!(klein.variants.iter().any(|variant| variant.quant == "Q8_0" && !variant.installed && variant.format == "q8"));

    // the preview decoder alone fills the group: nothing blocks, two files are still to fetch
    let mut with_tae = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b", "image-tae-flux2"]);
    let klein = super::view::family(&doc, doc.family("flux3-klein").unwrap(), 8 * GIB, &with_tae, &runs, None);
    assert!(klein.blocking.is_empty());
    assert_eq!((klein.files_on_disk, klein.files_total), (3, 4));

    // a file of another length at a known place is a stranger; of an earlier revision, an outdated one
    with_tae.0.insert("models/image/flux2-vae.safetensors".into(), 12);
    let vae = |disk: &Lengths, doc: &Doc| sets::presence(doc.file("image-vae-flux2").unwrap(), disk);
    assert_eq!(vae(&with_tae, &doc), Presence::Unrecognised);
    let mut next = doc.clone();
    next.files.iter_mut().find(|file| file.id == "image-vae-flux2").unwrap().replaces.push(doc::Earlier { bytes: 12, sha256: "0".repeat(64) });
    assert_eq!(vae(&with_tae, &next), Presence::Outdated);

    let nothing = Lengths::default();
    let overview = overview(store().current(), Default::default(), 8 * GIB, &nothing, &runs, &|_| None);
    assert_eq!(overview.recommended_set.as_deref(), Some("flux3-klein"));
    let set = |id: &str| overview.sets.iter().find(|set| set.id == id).unwrap();
    assert!(set("flux3-klein").recommended && !set("qwen-image-21").recommended);
    assert_eq!((set("flux3-klein").files_on_disk, set("flux3-klein").files_total, set("flux3-klein").complete), (0, 4, false));
    let qwen = set("qwen-image-21");
    assert_eq!(qwen.files_total, 6);
    assert!(qwen.missing.iter().all(|file| !file.id.starts_with("image-projector-")));
    assert_eq!(set("krea2-turbo").missing.iter().map(|file| file.id.as_str()).collect::<Vec<_>>(), ["image-krea2-turbo", "image-encoder-qwen3-vl-4b", "image-vae-wan21"]);
    assert_eq!(overview.formats.len(), 5);
    let every = Engines(&["flux3-klein", "krea2-turbo", "qwen-image-21", "qwen-image-21-turbo", "qwen-image-21-uncensored"], &[]);
    for gigabytes in [0, 6, 8] {
        assert_eq!(sets::recommended(&doc, gigabytes * GIB, &every).unwrap().id, "flux3-klein", "{gigabytes} GB");
    }
    for gigabytes in [12, 16, 24] {
        assert_eq!(sets::recommended(&doc, gigabytes * GIB, &every).unwrap().id, "qwen-image-21", "{gigabytes} GB");
    }
}

#[test]
fn the_catalogue_marks_the_quantization_a_person_chose_once_it_is_on_disk() {
    let doc = shipped();
    let runs = Engines(&["flux3-klein"], &[]);
    let family = doc.family("flux3-klein").unwrap();
    let q8_files: Vec<&str> = family.variants.iter().find(|variant| variant.quant == "Q8_0").unwrap().files.values().map(String::as_str).collect();
    let small = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b"]);
    let picked = |disk: &Lengths, chosen: Option<&str>| {
        let view = super::view::family(&doc, family, 24 * GIB, disk, &runs, chosen);
        let marked: Vec<String> = view.variants.iter().filter(|variant| variant.picked).map(|variant| variant.quant.clone()).collect();
        let pick = view.pick.unwrap();
        (pick.quant, pick.reason, marked)
    };
    assert_eq!(picked(&small, None), ("Q4_K_M".into(), "installed", vec!["Q4_K_M".to_string()]));
    assert_eq!(picked(&small, Some("Q8_0")), ("Q4_K_M".into(), "installed", vec!["Q4_K_M".to_string()]), "a choice still on its way is not what runs");
    let mut both = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b"]);
    both.0.extend(q8_files.iter().map(|id| doc.file(id).unwrap()).map(|file| (file.dest.clone(), file.bytes)));
    let (quant, reason, marked) = picked(&both, Some("Q8_0"));
    assert_eq!((quant.as_str(), reason, marked), ("Q8_0", "chosen", vec!["Q8_0".to_string()]));
    assert!(super::words::pick("chosen") != super::words::pick("installed"), "the choice is named as a choice");
    let (_, reason, _) = picked(&both, Some("Q4_K_M"));
    assert_eq!(reason, "chosen", "a smaller one chosen against the larger one on disk");
}

#[test]
fn under_a_memory_limit_the_catalogue_picks_what_runs_and_judges_its_fit_on_the_limited_card() {
    let doc = shipped();
    let runs = Engines(&["flux3-klein"], &[]);
    let family = doc.family("flux3-klein").unwrap();
    let q8_files: Vec<&str> = family.variants.iter().find(|variant| variant.quant == "Q8_0").unwrap().files.values().map(String::as_str).collect();
    let mut both = Lengths::with(&doc, &["image-flux3-klein", "image-encoder-qwen3-vl-4b"]);
    both.0.extend(q8_files.iter().map(|id| doc.file(id).unwrap()).map(|file| (file.dest.clone(), file.bytes)));
    let limit = 4 * GIB;
    let judged_alone = super::view::family(&doc, family, limit, &both, &runs, None).pick.unwrap();
    assert_eq!(judged_alone.quant, "Q4_K_M", "the limited card alone would pick the smaller one on disk");
    let view = super::view::family(&doc, family, super::Cards { choice: 24 * GIB, fit: limit }, &both, &runs, None);
    let pick = view.pick.unwrap();
    assert_eq!(pick.quant, "Q8_0", "the quantization that runs is chosen without the limit");
    let marked: Vec<&str> = view.variants.iter().filter(|variant| variant.picked).map(|variant| variant.quant.as_str()).collect();
    assert_eq!(marked, ["Q8_0"]);
    let q8 = view.variants.iter().find(|variant| variant.quant == "Q8_0").unwrap();
    assert_eq!(pick.fit, q8.fit, "the pick's fit is judged on the limited card like its variant's");
    assert_ne!(pick.fit, Fit::Fits, "Q8_0 does not stay whole on a 4 GB card");
    let unlimited = super::view::family(&doc, family, 24 * GIB, &both, &runs, None).pick.unwrap();
    assert_eq!(unlimited.fit, Fit::Fits);
}

#[test]
fn optional_projectors_do_not_inflate_the_price_when_installed_or_disappear_from_inventory() {
    let loaded = store().current();
    let runs = Engines(&[], &[]);
    let show = |disk: &dyn Disk| overview(loaded, Default::default(), 24 * GIB, disk, &runs, &|_| None);
    let empty = show(&Lengths::default());
    let present = show(&Lengths::with(loaded.doc, &[KREA_PROJECTOR, "image-projector-qwen3-vl-8b"]));
    for before in &empty.families {
        let after = present.families.iter().find(|row| row.id == before.id).unwrap();
        assert_eq!(before.total_bytes, after.total_bytes, "{}", before.id);
        if matches!(after.id.as_str(), "qwen-image-21" | "qwen-image-21-turbo" | "qwen-image-21-uncensored" | "p-h3-image" | "fibo2-dev") {
            assert!(after.optional_files.iter().any(|part| part.role == PartRole::Projector && part.presence == Presence::Installed));
            assert!(after.files.iter().any(|part| part.role == PartRole::Projector && part.presence == Presence::Installed));
            assert_eq!(after.total_bytes, Some(after.files.iter().filter(|part| part.role != PartRole::Projector).map(|part| part.bytes).sum()));
        }
    }
    for before in &empty.sets {
        let after = present.sets.iter().find(|row| row.id == before.id).unwrap();
        assert_eq!(before.total_bytes, after.total_bytes, "{}", before.id);
        if before.id == "fibo2-dev" {
            assert_eq!(before.missing_bytes - after.missing_bytes, loaded.doc.file(KREA_PROJECTOR).unwrap().bytes);
        }
    }
}

#[test]
fn ph3_requires_a_connector_for_four_billion_but_not_native_minimax_features() {
    let doc = shipped();
    let mut ph3 = doc.family("p-h3-image").unwrap().clone();
    let minimax = doc.family("minimax-h3-image").unwrap();
    let runs = Engines(&[], &[]);
    let show = |family: &doc::Family, disk: &dyn Disk| super::view::family(&doc, family, 24 * GIB, disk, &runs, None);
    let missing = show(&ph3, &Lengths::default());
    assert!(missing.blocking.iter().any(|part| part.slot == "embeddings_connectors"));
    assert!(missing.files.iter().any(|part| part.role == PartRole::Connector && part.required));
    assert!(missing.slots.iter().any(|slot| slot.role == PartRole::Connector && slot.required));
    let installed = Lengths::with(&doc, &["image-connector-p-h3", "image-encoder-qwen3-vl-32b-minimax-h3"]);
    let standard = show(&ph3, &installed);
    assert!(standard.files.iter().any(|part| part.role == PartRole::Connector && part.presence == Presence::Installed));
    assert!(!standard.blocking.iter().any(|part| part.slot == "embeddings_connectors"));
    *ph3.slots.iter_mut().find(|slot| slot.slot == "llm").unwrap() = minimax.slots.iter().find(|slot| slot.slot == "llm").unwrap().clone();
    for family in [&ph3, minimax] {
        let native = show(family, &installed);
        assert!(!native.files.iter().any(|part| part.role == PartRole::Connector));
        assert!(!native.blocking.iter().any(|part| part.slot == "embeddings_connectors"));
    }
}

#[test]
fn a_sets_full_size_counts_each_chosen_file_once_and_keeps_the_remaining_download_separate() {
    let _language = crate::i18n::test_language("en");
    let loaded = store().current();
    let doc = loaded.doc;
    let runs = Engines(&[], &[]);
    let view = |disk: &dyn Disk| overview(store().current(), Default::default(), 24 * GIB, disk, &runs, &|_| None);
    let main_set = |overview: super::view::Overview| overview.sets.into_iter().find(|set| set.id == "qwen-image-21").unwrap();

    let empty = view(&Lengths::default());
    let members = &doc.set("qwen-image-21").unwrap().families;
    let member_files: Vec<_> = empty.families.iter().filter(|family| members.contains(&family.id))
        .flat_map(|family| family.files.iter().cloned()).collect();
    let unique: HashMap<_, _> = member_files.iter().map(|file| (file.id.as_str(), file.bytes)).collect();
    assert_eq!(unique.len(), 6, "three diffusion models, one shared encoder and two shared decoders");
    assert_eq!(member_files.len(), 3 * 4);
    assert!(member_files.iter().all(|part| part.role != PartRole::Projector));
    let total: u64 = unique.values().sum();
    let install = sets::plan(&member_files, None, false);
    assert_eq!(install.bytes, total);

    let empty = main_set(empty);
    assert_eq!((empty.total_bytes, empty.missing_bytes, empty.files_on_disk), (Some(total), total, 0));
    assert_eq!(serde_json::to_value(&empty).unwrap()["total_bytes"].as_u64(), Some(total));

    let shared = "image-vae-qwen-image-21";
    let partial = main_set(view(&Lengths::with(doc, &[shared])));
    assert_eq!((partial.total_bytes, partial.missing_bytes, partial.files_on_disk), (Some(total), total - unique[shared], 1));
    assert!(!partial.complete);

    let ids: Vec<_> = install.ids.iter().map(String::as_str).collect();
    let installed = main_set(view(&Lengths::with(doc, &ids)));
    assert_eq!((installed.total_bytes, installed.missing_bytes, installed.files_on_disk), (Some(total), 0, unique.len()));
    assert!(installed.complete);
    assert_eq!(serde_json::to_value(&installed).unwrap().get("unrecognised_text"), Some(&serde_json::Value::Null));

    let file = doc.file(shared).unwrap();
    let mut wrong_length = Lengths::with(doc, &ids);
    wrong_length.0.insert(file.dest.clone(), 1);
    let mut wrong_hash = Lengths::with(doc, &ids);
    wrong_hash.1.insert(file.dest.clone(), "0".repeat(64));
    for disk in [&wrong_length, &wrong_hash] {
        let blocked = main_set(view(disk));
        assert_eq!((blocked.total_bytes, blocked.missing_bytes, blocked.files_on_disk), (Some(total), 0, unique.len()));
        let message = t!("families-unrecognised-file", files = file.dest.clone());
        assert_eq!(serde_json::to_value(&blocked).unwrap()["unrecognised_text"].as_str(), Some(message.as_str()));
    }
}

#[test]
fn a_set_that_will_not_run_is_never_the_one_recommended_and_says_why() {
    let doc = shipped();
    let nothing = Lengths::default();
    // this build runs FLUX.3 Klein and Krea 2 Turbo: a 24 GB card is not sent to the main set, which would not run
    let some = Engines(&["flux3-klein", "krea2-turbo"], &[]);
    for gigabytes in [0, 8, 12, 24] {
        assert_eq!(sets::recommended(&doc, gigabytes * GIB, &some).unwrap().id, "flux3-klein", "{gigabytes} GB");
    }
    // one model of the two is not enough: the set installs both
    let half = Engines(&["qwen-image-21-turbo"], &[]);
    assert!(sets::recommended(&doc, 24 * GIB, &half).is_none(), "no set works: nothing is recommended");
    assert!(sets::recommended(&doc, 24 * GIB, &Engines(&[], &[])).is_none());

    let overview = overview(store().current(), Default::default(), 24 * GIB, &nothing, &some, &|_| None);
    assert_eq!(overview.recommended_set.as_deref(), Some("flux3-klein"));
    let set = |id: &str| overview.sets.iter().find(|set| set.id == id).unwrap();
    assert_eq!((set("flux3-klein").compat.state, set("flux3-klein").compat.reason, set("flux3-klein").wont_run.len()), (State::Works, "works", 0));
    let main = set("qwen-image-21");
    assert_eq!((main.compat.state, main.compat.reason, main.recommended), (State::InstallsWontRun, "needs_engine_update", false));
    assert_eq!(main.wont_run, ["qwen-image-21-turbo", "qwen-image-21", "qwen-image-21-uncensored"]);
    assert!(main.compat.text.contains("Qwen-Image 2.1"), "{}", main.compat.text);
    for set in &overview.sets {
        assert_eq!(set.recommended, overview.recommended_set.as_deref() == Some(set.id.as_str()));
        assert!(!set.recommended || set.compat.state == State::Works, "{}", set.id);
    }
    let half = super::view::overview(store().current(), Default::default(), 24 * GIB, &nothing, &half, &|_| None);
    assert_eq!(half.sets.iter().find(|set| set.id == "qwen-image-21").unwrap().wont_run, ["qwen-image-21", "qwen-image-21-uncensored"]);
    assert_eq!(half.recommended_set, None);
}

#[test]
fn the_least_card_of_a_model_is_the_card_its_smallest_files_fit() {
    let doc = shipped();
    let nothing = Lengths::default();
    let runs = Engines(&[], &[]);
    const MIB: u64 = 1 << 20;
    // cards as they answer: a "24 GB" one a little under 24 GiB, a "4 GB" one a little under 4 GiB
    let cards = [0, 3 * GIB, 4 * GIB - MIB, 4 * GIB, 6 * GIB, 8 * GIB, 12 * GIB, 24564 * MIB, 24 * GIB];
    let mut seen = 0;
    for family in doc.families.iter().filter(|family| !family.variants.is_empty()) {
        let least = sets::least_card_bytes(&doc, family).unwrap_or_else(|| panic!("{}", family.id));
        // on a card of exactly that size the smallest quantization is picked and is not too large; one byte less and it is
        let at = sets::pick(&doc, family, least, &nothing, None).unwrap();
        assert_ne!(at.fit, Fit::TooLarge, "{} on {least} bytes", family.id);
        assert_eq!(sets::pick(&doc, family, least - 1, &nothing, None).unwrap().fit, Fit::TooLarge, "{} on one byte less", family.id);
        // the figure is the model's, not the card's: the answer carries the same one for every card
        for card in cards {
            let view = super::view::family(&doc, family, card, &nothing, &runs, None);
            assert_eq!(view.memory_min_bytes, Some(least), "{} on {card} bytes", family.id);
            let fits = view.variants.iter().any(|variant| matches!(variant.fit, Fit::Fits | Fit::FitsWithSwap | Fit::FitsWithOffload));
            assert_eq!(fits, card >= least, "{} on {card} bytes: the least card and the marks agree", family.id);
            assert_eq!(view.pick.as_ref().unwrap().fit != Fit::TooLarge && card > 0, card >= least, "{} on {card} bytes: and so does the choice", family.id);
        }
        // the card a set is stated for is never told "does not fit", and the figure is never above it
        for set in doc.sets.iter().filter(|set| set.families.contains(&family.id)) {
            let stated = u64::from(set.for_gb.with_swap_from) * GIB;
            assert!(least <= stated, "{}: at least {least}, the set {} says {stated}", family.id, set.id);
            assert_ne!(sets::pick(&doc, family, stated, &nothing, None).unwrap().fit, Fit::TooLarge, "{} on the card of {}", family.id, set.id);
        }
        seen += 1;
    }
    assert!(seen >= 6, "{seen}");
    let least = |id: &str| sets::least_card_bytes(&doc, doc.family(id).unwrap());
    // FLUX.3 Klein: the light set is for cards from 4 GB, whatever such a card answers above 3.5 GiB
    assert_eq!(least("flux3-klein"), Some(4 * GIB - GIB / 2));
    // the top set on the card of this computer: 24564 MiB is a 24 GB card
    let minimax = super::view::family(&doc, doc.family("minimax-h3-image").unwrap(), 24564 * MIB, &nothing, &runs, None);
    assert!(minimax.memory_min_bytes.is_some_and(|least| least <= 24564 * MIB) && minimax.pick.as_ref().is_some_and(|pick| pick.fit != Fit::TooLarge));
    // a family of no set keeps the estimate: its files and the reserve
    assert!(least("flux3-klein-base").is_some_and(|least| least > 6 * GIB));
    assert!(least("krea2-raw").is_some_and(|n| n > 7 * GIB));
}


#[test]
fn a_quantization_runs_well_from_the_card_that_holds_it_whole() {
    let doc = shipped();
    let nothing = Lengths::default();
    let runs = Engines(&[], &[]);
    const MIB: u64 = 1 << 20;
    let mut seen = 0;
    for family in doc.families.iter().filter(|family| !family.variants.is_empty()) {
        let view = super::view::family(&doc, family, 24564 * MIB, &nothing, &runs, None);
        let mut last = 0;
        for variant in &view.variants {
            let Some(gigabytes) = variant.runs_well_on_gb else { continue };
            // on a card sold as that many gigabytes the quantization stays whole, on the next smaller one it does not
            let on = |gigabytes: u64| super::view::family(&doc, family, gigabytes * GIB - GIB / 2, &nothing, &runs, None).variants.into_iter().find(|other| other.quant == variant.quant).unwrap().fit;
            assert_eq!(on(u64::from(gigabytes)), Fit::Fits, "{} {} on {gigabytes} GB", family.id, variant.quant);
            if let Some(below) = sets::SOLD_GB.iter().rev().find(|sold| **sold < gigabytes) {
                assert_ne!(on(u64::from(*below)), Fit::Fits, "{} {} on the card sold below", family.id, variant.quant);
            }
            assert!(gigabytes >= last, "{} {}: a larger quantization never runs well on a smaller card", family.id, variant.quant);
            last = gigabytes;
            seen += 1;
        }
    }
    assert!(seen >= 12, "{seen}");
}

#[test]
fn of_several_quantizations_on_disk_the_one_the_card_takes_is_used() {
    let doc = shipped();
    let both = Lengths::with(&doc, &["image-flux3-klein", "image-flux3-klein-q8_0", "image-encoder-qwen3-vl-4b"]);
    let quant = |gigabytes| {
        let (quant, _, reason, fit) = picked(&doc, "flux3-klein", gigabytes, &both);
        (quant, reason, fit)
    };
    assert_eq!(quant(24), ("Q8_0".into(), "installed", Fit::Fits));
    assert_eq!(quant(8).0, "Q4_K_M", "the larger one on disk does not fit 8 GB, the smaller one does");
    assert_ne!(quant(8).2, Fit::TooLarge);
    assert_eq!(quant(0).0, "Q4_K_M");
    for (name, format) in [("Q8_0", "q8"), ("UD-Q5_K_XL", "q5"), ("Q6_K", "q5"), ("Q4_K_M", "q4"), ("Q3_K_S", "q4"), ("IQ2_XS", "q4"), ("FP8", "fp8"), ("BF16", "full"), ("F16", "full")] {
        assert_eq!(sets::format_of(Some(name)), format, "{name}");
    }
}

#[test]
fn an_install_fetches_what_is_missing_and_an_outdated_file_only_with_consent() {
    let doc = shipped();
    let family = doc.family("krea2-turbo").unwrap();
    let mut disk = Lengths::with(&doc, &["image-encoder-qwen3-vl-4b"]);
    let files = |doc: &Doc, disk: &Lengths| {
        let family = doc.family("krea2-turbo").unwrap();
        files_of(doc, family, &sets::pick(doc, family, 0, disk, None).unwrap().chosen, disk)
    };
    let all = plan(&files(&doc, &disk), None, false);
    assert_eq!(all.ids, ["image-krea2-turbo", "image-vae-wan21"]);
    assert_eq!(all.bytes, 7_216_993_376 + 253_815_318);
    let one = plan(&files(&doc, &disk), Some(&["image-vae-wan21".to_string()]), false);
    assert_eq!((one.ids.as_slice(), one.bytes), (["image-vae-wan21".to_string()].as_slice(), 253_815_318));

    let mut next = doc.clone();
    next.files.iter_mut().find(|file| file.id == "image-vae-wan21").unwrap().replaces.push(doc::Earlier { bytes: 99, sha256: "0".repeat(64) });
    disk.0.insert("models/image/wan_2.1_vae.safetensors".into(), 99);
    let kept = plan(&files(&next, &disk), None, false);
    assert!(!kept.ids.contains(&"image-vae-wan21".to_string()), "an outdated file is not replaced on its own");
    assert_eq!(kept.outdated, ["models/image/wan_2.1_vae.safetensors"]);
    let updated = plan(&files(&next, &disk), None, true);
    assert!(updated.ids.contains(&"image-vae-wan21".to_string()));
    assert!(family.extras.iter().all(|extra| !extra.default));
    assert!(family.extras.iter().any(|extra| extra.file == KREA_STYLE && !extra.default));
    let style = doc.file(KREA_STYLE).unwrap();
    assert_eq!((style.role, style.bytes), (PartRole::Lora, 457_111_760));
    assert_eq!(doc::parse(&text(&doc)).unwrap(), doc);
}

#[test]
fn compatibility_has_three_honest_states() {
    let doc = shipped();
    let runs = Engines(&["flux3-klein", "krea2-turbo"], &["krea2-turbo"]);
    let of = |name: &str, kind, family: Option<&str>| {
        let compat = of_file(&doc, name, kind, family, &runs);
        (compat.state, compat.reason)
    };
    assert_eq!(of("style.safetensors", Kind::Lora, Some("krea2-turbo")), (State::Works, "works"));
    assert_eq!(of("style.safetensors", Kind::Lora, Some("flux3-klein")), (State::InstallsWontRun, "lora_not_enabled"));
    let mut unenabled_doc = doc.clone();
    for id in ["qwen-image-21", "ideogram4"] {
        if let Some(f) = unenabled_doc.families.iter_mut().find(|f| f.id == id) {
            f.recipe = None;
        }
    }
    assert_eq!(of_file(&unenabled_doc, "style.safetensors", Kind::Lora, Some("qwen-image-21"), &runs).reason, "family_not_enabled");
    assert_eq!(of("sdxl_style.safetensors", Kind::Lora, None), (State::InstallsWontRun, "no_recipe"));
    assert_eq!(of("sdxl_style.safetensors", Kind::Lora, Some("sdxl")), (State::InstallsWontRun, "no_recipe"));
    assert_eq!(of("model-00001-of-00003.gguf", Kind::Checkpoint, Some("flux3-klein")), (State::NotSupported, "multipart_gguf"));
    assert_eq!(of("model.ckpt", Kind::Checkpoint, Some("flux3-klein")), (State::NotSupported, "format"));
    assert_eq!(of("model-Q4_K_M.gguf", Kind::Checkpoint, Some("flux3-klein")), (State::InstallsWontRun, "own_files_not_used"));
    assert_eq!(of("4x.pth", Kind::Upscaler, None), (State::InstallsWontRun, "own_files_not_used"));
    struct Upscaling;
    impl Runs for Upscaling {
        fn family(&self, _: &str) -> bool { false }
        fn lora(&self, _: &str) -> bool { false }
        fn upscale(&self) -> bool { true }
    }
    let supported = of_file(&doc, "4x.pth", Kind::Upscaler, None, &Upscaling);
    assert_eq!((supported.state, supported.reason), (State::Works, "works"));
    let unsupported = of_file(&doc, "4x.ONNX", Kind::Upscaler, None, &Upscaling);
    assert_eq!((unsupported.state, unsupported.reason), (State::NotSupported, "format"));
    let family = |id: &str| {
        let compat = of_family(doc.family(id).unwrap(), &runs);
        (compat.state, compat.reason)
    };
    assert_eq!(family("flux3-klein"), (State::Works, "works"));
    assert_eq!(of_family(unenabled_doc.family("ideogram4").unwrap(), &runs).reason, "family_not_enabled");
    let mut empty = doc.family("krea2-raw").unwrap().clone();
    assert_eq!(of_family(&empty, &Engines(&["krea2-raw"], &[])).state, State::Works);
    empty.variants.clear();
    assert_eq!(of_family(&empty, &runs).reason, "no_set");
    // a family the catalogue brings with its recipe: one this program cannot read says the program needs an update,
    // one the engine does not run yet says the engine does
    let mut brought = doc.family("ideogram4").unwrap().clone();
    brought.recipe = Some(doc::EngineRecipe { schema: 1, spec: serde_json::json!({}), verified: serde_json::json!({}), min_release: None, needs: Vec::new() });
    let said = |family: &Family| {
        let compat = of_family(family, &runs);
        (compat.state, compat.reason, compat.text)
    };
    let (state, reason, text) = said(&brought);
    assert_eq!((state, reason), (State::InstallsWontRun, "needs_engine_update"));
    assert!(!text.starts_with("families-") && text.contains(&brought.name), "{text}");
    brought.recipe.as_mut().unwrap().schema = 2;
    assert_eq!(said(&brought).1, "needs_program_update");
    brought.recipe.as_mut().unwrap().schema = 1;
    brought.recipe.as_mut().unwrap().needs = vec!["control_picture".into()];
    assert_eq!(said(&brought).1, "needs_program_update");
    let words = of_file(&doc, "a.safetensors", Kind::Lora, None, &runs).text;
    assert!(!words.is_empty() && !words.starts_with("families-"), "{words}");
}

fn newer(doc: &Doc, change: impl FnOnce(&mut Doc)) -> String {
    let mut next = doc.clone();
    next.revision += 1;
    change(&mut next);
    text(&next)
}

#[test]
fn a_fetched_catalogue_is_taken_when_it_is_newer_and_a_bad_one_changes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path());
    let first = store.current().doc.clone();
    assert_eq!(store.current().origin, Origin::Shipped);
    let at = |served: &crate::setup::testserver::Served| vec![served.url.clone()];

    let served = crate::setup::testserver::serve_signed(newer(&first, |doc| doc.files[0].bytes += 1).into_bytes());
    let agent = crate::setup::direct_agent();
    let fetch = |url: &str| store::get(&agent, url);
    assert_eq!(store.refresh(&at(&served), false, &fetch), Ok(Taken::Newer));
    let second = store.current();
    assert_eq!((second.doc.revision, second.origin), (first.revision + 1, Origin::Fetched));
    assert_eq!(second.doc.files[0].replaces, [doc::Earlier { bytes: first.files[0].bytes, sha256: first.files[0].sha256.clone() }], "the earlier pin is kept, though the file's hash is the same here");
    assert_eq!(store.refresh(&at(&served), false, &fetch), Ok(Taken::Same));
    assert!(store.refreshes().checked_at.is_some() && store.refreshes().refused.is_none());

    // a document that is not acceptable: the one in use stays, in memory and on disk
    let bad = crate::setup::testserver::serve_signed(newer(second.doc, |doc| doc.files[0].url = "https://huggingface.co/a/b/resolve/main/x.gguf".into()).into_bytes());
    assert_eq!(store.refresh(&at(&bad), false, &fetch).unwrap_err().code, "file_unpinned");
    assert_eq!(store.refreshes().refused.unwrap().code, "file_unpinned");
    let garbage = crate::setup::testserver::serve_signed(b"<html>not found</html>".to_vec());
    assert_eq!(store.refresh(&at(&garbage), false, &fetch).unwrap_err().code, "bad_json");
    assert_eq!(store.refresh(&["http://127.0.0.1:9/families.json".to_string()], false, &fetch).unwrap_err().code, "unreachable");
    let other = crate::setup::testserver::serve_signed(newer(second.doc, |doc| doc.product = "yue2-studio".into()).into_bytes());
    assert_eq!(store.refresh(&at(&other), false, &fetch).unwrap_err().code, "other_product");
    assert_eq!(store.current().doc.revision, first.revision + 1);
    let older = crate::setup::testserver::serve_signed(text(&first).into_bytes());
    assert_eq!(store.refresh(&at(&older), false, &fetch), Ok(Taken::Older));

    // the kept copy is the one in use after a restart, and a kept copy that is not newer than the shipped one is not
    let reopened = Store::open(root.path());
    assert_eq!((reopened.current().doc.revision, reopened.current().origin), (first.revision + 1, Origin::Fetched));
    assert_eq!(reopened.current().doc.files[0].replaces, second.doc.files[0].replaces, "the earlier pins come back from beside the kept copy");
    let kept = root.path().join("data/components/1/components.json");
    let kept_signature = root.path().join("data/components/1/components.json.sig");
    let mut changed = std::fs::read_to_string(&kept).unwrap();
    changed = changed.replacen("\"bytes\":", "\"bytes\": 1", 1);
    std::fs::write(&kept, &changed).unwrap();
    assert_eq!(Store::open(root.path()).current().origin, Origin::Shipped, "a kept copy changed after it was signed is not used");
    std::fs::write(&kept, text(&first)).unwrap();
    std::fs::write(&kept_signature, crate::families::test_signature(text(&first).as_bytes())).unwrap();
    assert_eq!(Store::open(root.path()).current().origin, Origin::Shipped);
    std::fs::write(&kept, "{").unwrap();
    assert_eq!(Store::open(root.path()).current().origin, Origin::Shipped);
}

#[test]
fn a_catalogue_without_the_program_s_signature_is_never_taken() {
    let store = Store::shipped();
    let first = store.current().doc.clone();
    let agent = crate::setup::direct_agent();
    let fetch = |url: &str| store::get(&agent, url);
    let next = newer(&first, |_| {});
    // no signature beside it: the server answers its own text at the .sig address
    let unsigned = crate::setup::testserver::serve(next.clone().into_bytes(), false);
    assert_eq!(store.refresh(std::slice::from_ref(&unsigned.url), false, &fetch).unwrap_err().code, "unsigned");
    // signed, then changed
    let signature = crate::families::test_signature(next.as_bytes());
    let changed = next.replacen("\"bytes\":", "\"bytes\": 1", 1);
    let tampered = |url: &str| if url.ends_with(".sig") { Ok(signature.clone()) } else { Ok(changed.clone()) };
    assert_eq!(store.refresh(&["https://host.example/components.json".to_string()], false, &tampered).unwrap_err().code, "signature_mismatch");
    // another key's signature
    let other = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).unwrap();
    let foreign = {
        use base64::Engine;
        let signed = minisign::sign(Some(&other.pk), &other.sk, std::io::Cursor::new(next.as_bytes()), None, None).unwrap();
        base64::engine::general_purpose::STANDARD.encode(signed.into_string())
    };
    let foreign_signed = |url: &str| if url.ends_with(".sig") { Ok(foreign.clone()) } else { Ok(next.clone()) };
    assert_eq!(store.refresh(&["https://host.example/components.json".to_string()], false, &foreign_signed).unwrap_err().code, "signature_mismatch");
    assert_eq!(store.current().origin, Origin::Shipped);
    // every site says it has no such document: nothing is published, which is not a fault of the network
    let missing = |url: &str| Err(format!("{url}: HTTP 404"));
    let refused = store.refresh(&["https://a.example/components.json".to_string(), "https://b.example/components.json".to_string()], false, &missing).unwrap_err();
    assert_eq!(refused.code, "not_published");
    assert!(refused.detail.contains("a.example") && refused.detail.contains("b.example"), "both addresses are named: {}", refused.detail);
    let partly = |url: &str| if url.contains("a.example") { Err(format!("{url}: HTTP 404")) } else { Err(format!("{url}: connection refused")) };
    assert_eq!(store.refresh(&["https://a.example/components.json".to_string(), "https://b.example/components.json".to_string()], false, &partly).unwrap_err().code, "unreachable");
    // the first address that answers decides; one that does not is passed over
    let served = crate::setup::testserver::serve_signed(next.into_bytes());
    assert_eq!(store.refresh(&["http://127.0.0.1:9/components.json".to_string(), served.url.clone()], false, &fetch), Ok(Taken::Newer));
}

#[test]
fn one_signed_catalogue_refresh_updates_engine_and_model_pins_on_this_program() {
    refresh_signed_components(false);
}

#[test]
fn signed_engine_only_then_model_only_survives_reopening_the_same_profile() {
    refresh_signed_components(true);
}

#[test]
fn signed_featured_changes_reach_the_window_and_invalid_dates_do_not_replace_the_cache() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path());
    let first = store.current().doc;
    let update = newer(first, |doc| {
        let krea = doc.families.iter_mut().find(|f| f.id == "krea2-turbo").unwrap();
        krea.edition.as_mut().unwrap().featured[0].name = "Fresh pick".into();
    });
    assert_eq!(store.take(&update, crate::families::test_signature(update.as_bytes()).as_bytes()), Ok(Taken::Newer));
    let invalid = newer(store.current().doc, |doc| {
        doc.families[0].edition.as_mut().unwrap().published = "2026-02-31".into();
    });
    assert!(store.take(&invalid, crate::families::test_signature(invalid.as_bytes()).as_bytes()).is_err());
    for doc in [store.current().doc, Store::open(root.path()).current().doc] {
        assert_eq!(doc.revision, first.revision + 1);
        let family = doc.family("krea2-turbo").unwrap();
        let view = super::view::family(doc, family, 24 * GIB, &Lengths::default(), &Engines(&[], &[]), None);
        assert_eq!(view.edition.unwrap().featured[0].name, "Fresh pick");
    }
}

fn refresh_signed_components(separate: bool) {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path());
    let first = store.current().doc;
    let engine = art_engine_sdcpp::ENGINE_ID;
    let model_id = "image-vae-wan21";
    let old_model = first.file(model_id).unwrap();
    let expected_bytes = old_model.bytes + 1;
    let expected_sha256 = "f".repeat(64);
    let old_engine = &first.engines[engine].releases[0];
    let here = super::platform();
    let compatible = "c0ffee1";
    let incompatible = "c0ffee2";
    let source_platform = if old_engine.builds.iter().any(|build| build.platform == here) {
        here.clone()
    } else {
        old_engine.builds[0].platform.clone()
    };
    let named_release = |version: &str| {
        let mut release = old_engine.clone();
        release.version = version.into();
        release.builds.retain(|build| build.platform == source_platform);
        for build in &mut release.builds {
            build.platform.clone_from(&here);
            build.program.url = build.program.url.replace(
                &format!("engine-{}", old_engine.version),
                &format!("engine-{version}"),
            );
        }
        release
    };
    let update_engine = |doc: &mut Doc| {
        let releases = &mut doc.engines.get_mut(engine).unwrap().releases;
        let mut release = named_release(compatible);
        release.protocol = "sdcpp-c-3".into();
        releases.insert(0, release);
        let mut unreadable = named_release(incompatible);
        unreadable.protocol = "unavailable-fixture-protocol".into();
        releases.insert(0, unreadable);
    };
    let base = if separate {
        let sent = newer(first, update_engine);
        let served = crate::setup::testserver::serve_signed(sent.into_bytes());
        let agent = crate::setup::direct_agent();
        assert_eq!(
            store.refresh(std::slice::from_ref(&served.url), false, &|url| store::get(&agent, url)),
            Ok(Taken::Newer)
        );
        let after_engine = Store::open(root.path()).current();
        assert_eq!(after_engine.doc.revision, first.revision + 1);
        assert!(after_engine.accepted.contains(&(engine, compatible)));
        assert!(!after_engine.accepted.contains(&(engine, incompatible)));
        assert!(after_engine.doc.family("future-art").is_none());
        assert!(after_engine.doc.file("future-lora").is_none());
        let unchanged = after_engine.doc.file(model_id).unwrap();
        assert_eq!(unchanged.sha256, old_model.sha256);
        assert_eq!(unchanged.bytes, old_model.bytes);
        after_engine.doc
    } else {
        first
    };
    let sent = newer(base, |doc| {
        if !separate {
            update_engine(doc);
        }
        let mut family = doc.families.iter().find(|family| family.recipe.is_some()).unwrap().clone();
        family.id = "future-art".into();
        family.name = "Future Art".into();
        family.base.hf = "test/future-art".into();
        family.base.civitai.clear();
        family.base.aliases = vec!["new-search-alias".into()];
        let recipe = family.recipe.as_mut().unwrap();
        recipe.spec["id"] = "future-art".into();
        recipe.min_release = Some(compatible.into());
        family.presets = serde_json::from_str(r#"[{"name":"Preview","steps":4,"guidance":1.0}]"#).unwrap();
        family.extras = serde_json::from_str(r#"[{"file":"future-lora","default":false}]"#).unwrap();
        let mut lora = doc.files[0].clone();
        lora.id = "future-lora".into();
        lora.role = super::PartRole::Lora;
        lora.dest = "models/lora/future.safetensors".into();
        lora.url = lora.url.replace(lora.url.rsplit('/').next().unwrap(), "future.safetensors");
        doc.files.push(lora);
        doc.families.push(family);
        let mut set = doc.sets[0].clone();
        set.id = "future-set".into();
        set.families = vec!["future-art".into()];
        set.role = "future-style".into();
        set.category_labels.insert("en".into(), "Future style".into());
        doc.sets.push(set);
        let file = doc.files.iter_mut().find(|file| file.id == model_id).unwrap();
        file.bytes = expected_bytes;
        file.sha256.clone_from(&expected_sha256);
    });
    let served = crate::setup::testserver::serve_signed(sent.into_bytes());
    let agent = crate::setup::direct_agent();
    assert_eq!(
        store.refresh(std::slice::from_ref(&served.url), false, &|url| store::get(&agent, url)),
        Ok(Taken::Newer)
    );

    let mut on_disk = Lengths::with(first, &[model_id]);
    on_disk.1.insert(old_model.dest.clone(), old_model.sha256.clone());
    let reopened = Store::open(root.path());
    for catalogue in [store.current(), reopened.current()] {
        assert_eq!(catalogue.doc.revision, base.revision + 1);
        if separate {
            assert_eq!(
                serde_json::to_value(&catalogue.doc.engines).unwrap(),
                serde_json::to_value(&base.engines).unwrap()
            );
        }
        let fresh = catalogue.doc.family("future-art").unwrap();
        assert_eq!(fresh.presets[0].steps, Some(4));
        assert_eq!(fresh.recipe.as_ref().unwrap().min_release.as_deref(), Some(compatible));
        assert_eq!(catalogue.doc.set("future-set").unwrap().category_labels["en"], "Future style");
        assert!(catalogue.downloads.iter().any(|item| item.id == "future-lora"));
        assert_eq!(catalogue.doc.family_of_base("new-search-alias").unwrap().id, fresh.id);
        let pin = catalogue.doc.file(model_id).unwrap();
        assert_eq!((pin.bytes, pin.sha256.as_str()), (expected_bytes, expected_sha256.as_str()));
        assert_eq!(sets::presence(pin, &on_disk), Presence::Outdated);
        let download = catalogue.downloads.iter().find(|download| download.id == model_id).unwrap();
        let [file] = download.files else {
            panic!("expected one file for {model_id}");
        };
        assert_eq!((file.size, file.sha256), (expected_bytes, expected_sha256.as_str()));

        let mut builds: Vec<_> = catalogue.builds.iter()
            .filter(|build| build.engine == engine)
            .map(|build| (build.component, build.version))
            .collect();
        builds.sort_unstable();
        let mut expected: Vec<_> = old_engine.builds.iter()
            .filter(|build| build.platform == source_platform)
            .map(|build| (build.program.id.as_str(), compatible))
            .collect();
        expected.sort_unstable();
        assert_eq!(builds, expected);
        assert!(catalogue.accepted.contains(&(engine, old_engine.version.as_str())));
        assert!(catalogue.accepted.contains(&(engine, compatible)));
        assert!(!catalogue.accepted.contains(&(engine, incompatible)));
    }
}

#[test]
fn the_shipped_catalogue_is_signed_with_the_program_s_key() {
    let text = include_str!("../../../../docs/components/1/components.json");
    let signed = include_str!("../../../../docs/components/1/components.json.sig");
    super::signature::check(text.as_bytes(), signed.as_bytes()).expect("the shipped catalogue is signed");
    assert_eq!(super::signature::check(format!("{text} ").as_bytes(), signed.as_bytes()).unwrap_err().code, "signature_mismatch");
    assert_eq!(store::signature_address("https://host.example/a/components.json?token=t#x"), "https://host.example/a/components.json.sig?token=t#x");
}


#[test]
fn each_kind_of_computing_comes_from_the_newest_release_that_has_it_and_a_document_without_a_build_here_is_refused() {
    let store = Store::shipped();
    let first = store.current().doc.clone();
    let here = super::platform();
    // a newer release built only for CUDA 12 on this platform: Vulkan stays on the earlier release
    let mut next = first.clone();
    next.revision += 1;
    let engine = next.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap();
    // the newest release of the shipped catalogue, whichever it is now
    let shipped = engine.releases[0].version.clone();
    // Only the two synthetic releases participate: an older native Metal release
    // would otherwise correctly supply an extra fallback on Apple Silicon.
    engine.releases.truncate(1);
    let source_platform = engine.releases[0].builds.iter().find(|b| b.accelerator == "cuda12").unwrap().platform.clone();
    engine.releases[0].builds.retain(|build| build.platform == source_platform);
    let mut newer = engine.releases[0].clone();
    newer.version = "c0ffee1".into();
    newer.builds.retain(|build| build.accelerator == "cuda12");
    for build in &mut newer.builds {
        build.platform = here.clone();
        build.program.url = build.program.url.replace(&format!("engine-{shipped}"), "engine-c0ffee1");
    }
    for build in &mut engine.releases[0].builds {
        build.platform = here.clone();
    }
    engine.releases.insert(0, newer);
    let text = serde_json::to_string(&next).unwrap();
    assert_eq!(store.take(&text, crate::families::test_signature(text.as_bytes()).as_bytes()), Ok(Taken::Newer));
    let mut builds: Vec<(&str, &str)> = store.current().builds.iter().map(|build| (build.component, build.version)).collect();
    builds.sort_unstable();
    assert_eq!(builds, [("sd-engine-cpu", shipped.as_str()), ("sd-engine-cuda12", "c0ffee1"), ("sd-engine-cuda13", shipped.as_str()), ("sd-engine-vulkan", shipped.as_str())]);
    assert!(store.current().accepted.contains(&(art_engine_sdcpp::ENGINE_ID, "c0ffee1")) && store.current().accepted.contains(&(art_engine_sdcpp::ENGINE_ID, shipped.as_str())));

    // a document that leaves this platform no build of the engine is refused, and the one in use stays (where the
    // shipped catalogue has a build here at all)
    if !store::shipped_builds_here() {
        return;
    }
    let mut bare = next.clone();
    bare.revision += 1;
    for release in &mut bare.engines.get_mut(art_engine_sdcpp::ENGINE_ID).unwrap().releases {
        for build in &mut release.builds {
            build.platform = "plan9-mips".into();
        }
    }
    let text = serde_json::to_string(&bare).unwrap();
    assert_eq!(store.take(&text, crate::families::test_signature(text.as_bytes()).as_bytes()).unwrap_err().code, "engine_missing");
    assert_eq!(store.current().doc.revision, next.revision);
}

#[test]
fn without_the_network_no_request_is_made() {
    let store = Store::shipped();
    let served = crate::setup::testserver::serve_signed(newer(store.current().doc, |_| {}).into_bytes());
    let asked = AtomicUsize::new(0);
    let agent = crate::setup::direct_agent();
    let fetch = |url: &str| {
        asked.fetch_add(1, Ordering::SeqCst);
        store::get(&agent, url)
    };
    assert_eq!(store.refresh(std::slice::from_ref(&served.url), true, &fetch).unwrap_err().code, "offline");
    assert_eq!(asked.load(Ordering::SeqCst), 0);
    assert!(served.heads().is_empty(), "the server saw {:?}", served.heads());
    assert_eq!(store.current().origin, Origin::Shipped);
    assert_eq!(store.refresh(std::slice::from_ref(&served.url), false, &fetch), Ok(Taken::Newer));
    assert_eq!(served.heads().len(), 2, "the document and its signature");
}


#[test]
fn an_address_with_a_key_is_never_repeated_in_a_refusal() {
    let keyed = |url: &str| format!("{}?token=t0kenvalue", url.replacen("http://", "http://alice:s3cretpass@", 1));
    let clean = |text: &str| !["alice", "s3cretpass", "t0kenvalue"].iter().any(|secret| text.contains(secret));
    assert_eq!(bare_address("https://alice:s3cretpass@host.example/a/families.json?token=t0kenvalue#part"), "https://host.example/a/families.json");
    assert_eq!(bare_address(DEFAULT_URL), DEFAULT_URL);
    assert!(clean(&bare_address("alice:s3cretpass@nothing readable?token=t0kenvalue")));
    assert_eq!(bare_address("file://server/share/families.json?token=t0kenvalue"), "(an address that cannot be read)");

    let store = Store::shipped();
    let agent = crate::setup::direct_agent();
    let fetch = |url: &str| store::get(&agent, url);
    // the server refuses the request: the address is in the refusal, bare
    let refusing = crate::setup::testserver::serve_expiring(b"{}".to_vec(), 0);
    let signed = refusing.url.replace("/file.safetensors", "/signed/families.json");
    let refused = store.refresh(&[keyed(&signed)], false, &fetch).unwrap_err();
    assert_eq!(refused.code, "unreachable");
    assert!(refused.detail.contains(&signed) && clean(&refused.detail), "{}", refused.detail);
    assert_eq!(refusing.heads().len(), 1, "the request itself went to the address as it was set");
    // nobody listens
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let refused = store.refresh(&[keyed(&format!("http://127.0.0.1:{port}/families.json"))], false, &fetch).unwrap_err();
    assert!(refused.code == "unreachable" && clean(&refused.detail), "{}", refused.detail);
    // an error text that repeats the address or a part of it
    let echoing = |url: &str| Err(format!("cannot ask {url}: the key t0kenvalue of alice was refused"));
    let refused = store.refresh(&[keyed("http://127.0.0.1:9/families.json")], false, &echoing).unwrap_err();
    assert!(clean(&refused.detail) && refused.detail.contains("http://127.0.0.1:9/families.json"), "{}", refused.detail);
    let refused = store.refresh(&[keyed("http://127.0.0.1:9/families.json")], true, &fetch).unwrap_err();
    assert_eq!((refused.code, refused.detail.as_str()), ("offline", "http://127.0.0.1:9/families.json"));
    assert!(clean(&serde_json::to_string(&store.refreshes()).unwrap()), "what GET /families answers as refused");
}

#[test]
fn a_download_by_ids_never_writes_over_a_file_at_a_catalogue_place() {
    let mut doc = shipped();
    let vae = doc.files.iter_mut().find(|file| file.id == "image-vae-wan21").unwrap();
    vae.replaces.push(doc::Earlier { bytes: 99, sha256: "0".repeat(64) });
    let (vae, model, encoder) = ("models/image/wan_2.1_vae.safetensors".to_string(), doc.file("image-krea2-turbo").unwrap().dest.clone(), doc.file("image-encoder-qwen3-vl-4b").unwrap());
    let mut disk = Lengths::with(&doc, &["image-encoder-qwen3-vl-4b"]);
    disk.0.insert(vae.clone(), 99);
    disk.0.insert(model.clone(), 7);
    let ids: Vec<String> = ["image-vae-wan21", "image-krea2-turbo", "image-encoder-qwen3-vl-4b", "image-projector-qwen3-vl-4b", "sd-engine-vulkan"].map(str::to_string).to_vec();
    assert_eq!(presence(encoder, &disk), Presence::Installed);

    let kept = admit(&doc, &ids, false, &disk);
    assert_eq!(kept.ids, ["image-encoder-qwen3-vl-4b", "image-projector-qwen3-vl-4b", "sd-engine-vulkan"], "the missing file, the one in place and what is not of the catalogue");
    assert_eq!((kept.outdated.as_slice(), kept.unrecognised.as_slice(), kept.replaced.len()), ([vae.clone()].as_slice(), [model.clone()].as_slice(), 0));

    let updated = admit(&doc, &ids, true, &disk);
    assert_eq!(updated.ids, ["image-vae-wan21", "image-encoder-qwen3-vl-4b", "image-projector-qwen3-vl-4b", "sd-engine-vulkan"]);
    assert_eq!(updated.replaced, std::slice::from_ref(&vae), "the earlier revision goes to the bin first");
    assert!(updated.outdated.is_empty());
    assert_eq!(updated.unrecognised, [model], "consent to an update is not consent to replace an unknown file");

    // a file of the pinned length is told by its hash once it was read whole: the same length is not the same file
    let pinned = doc.file("image-encoder-qwen3-vl-4b").unwrap();
    let place = pinned.dest.clone();
    let asked = ["image-encoder-qwen3-vl-4b".to_string()];
    disk.1.insert(place.clone(), "f".repeat(64));
    assert_eq!(presence(pinned, &disk), Presence::Unrecognised);
    for update in [false, true] {
        let left = admit(&doc, &asked, update, &disk);
        assert_eq!((left.ids.len(), left.unrecognised.as_slice()), (0, std::slice::from_ref(&place)), "update {update}: another file of the same length is never written over");
    }
    // a new revision of the same length: the file there is the earlier one by its hash, replaced only with consent
    let mut next = doc.clone();
    let renewed = next.files.iter_mut().find(|file| file.id == "image-encoder-qwen3-vl-4b").unwrap();
    renewed.replaces.push(doc::Earlier { bytes: renewed.bytes, sha256: renewed.sha256.clone() });
    renewed.sha256 = "a".repeat(64);
    let renewed = next.file("image-encoder-qwen3-vl-4b").unwrap();
    disk.1.remove(&place);
    assert_eq!(presence(renewed, &disk), Presence::Installed, "never read whole: told by its length");
    disk.1.insert(place.clone(), pinned.sha256.to_uppercase());
    assert_eq!(presence(renewed, &disk), Presence::Outdated);
    assert_eq!(admit(&next, &asked, false, &disk).outdated, std::slice::from_ref(&place));
    assert_eq!((admit(&next, &asked, true, &disk).ids.as_slice(), admit(&next, &asked, true, &disk).replaced.as_slice()), (asked.as_slice(), std::slice::from_ref(&place)));
    disk.1.insert(place.clone(), "a".repeat(64));
    assert_eq!(presence(renewed, &disk), Presence::Installed);
    disk.1.remove(&place);

    // once the earlier revision is in the bin its place is empty, so a paused update continues by its ids
    disk.0.remove(&vae);
    let resumed = admit(&doc, &["image-vae-wan21".to_string()], false, &disk);
    assert_eq!((resumed.ids.as_slice(), resumed.outdated.len()), (["image-vae-wan21".to_string()].as_slice(), 0));
}

#[test]
fn the_settings_name_the_address_and_the_offline_mode() {
    let root = tempfile::tempdir().unwrap();
    let net = network(root.path());
    assert_eq!((net.url.as_str(), net.offline), (DEFAULT_URL, false));
    crate::engines::selection::set_selection(root.path(), "offline", "on").unwrap();
    crate::engines::selection::set_selection(root.path(), "families_url", "https://example.org/families.json").unwrap();
    let net = network(root.path());
    assert_eq!((net.url.as_str(), net.offline), ("https://example.org/families.json", true));
    crate::engines::selection::set_selection(root.path(), "families_url", "default").unwrap();
    assert_eq!(network(root.path()).url, DEFAULT_URL);
}


#[test]
fn a_data_folder_is_read_by_the_lengths_of_its_files() {
    let root = tempfile::tempdir().unwrap();
    let mut doc = shipped();
    // the same catalogue with files small enough to write
    for (at, file) in doc.files.iter_mut().enumerate() {
        file.bytes = 10 + at as u64;
    }
    let put = |id: &str, bytes: Option<u64>| {
        let file = doc.file(id).unwrap();
        let path = root.path().join(&file.dest);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![0u8; bytes.unwrap_or(file.bytes) as usize]).unwrap();
    };
    put("image-krea2-turbo", None);
    put("image-encoder-qwen3-vl-4b", None);
    put("image-vae-wan21", Some(3));
    std::fs::create_dir_all(root.path().join("models/image/krea2-identity-edit-r128.safetensors")).unwrap();
    let disk = Folder::new(root.path());
    let krea = super::view::family(&doc, doc.family("krea2-turbo").unwrap(), 0, &disk, &Engines(&["krea2-turbo"], &[]), None);
    let seen: Vec<(&str, Presence)> = krea.files.iter().map(|file| (file.id.as_str(), file.presence)).collect();
    assert_eq!(
        seen,
        [
            ("image-krea2-turbo", Presence::Installed),
            ("image-encoder-qwen3-vl-4b", Presence::Installed),
            ("image-vae-wan21", Presence::Unrecognised),
        ],
        "only the base components count toward completeness"
    );
    assert!(krea.optional_files.iter().any(|file| file.id == "image-lora-krea2-identity-edit" && file.presence == Presence::Missing), "a folder at a file's place is not the file");
    assert_eq!((krea.files_on_disk, krea.files_total, krea.complete), (3, 3, true));
    assert!(krea.blocking.is_empty(), "every required slot has a file");
    assert_eq!(krea.memory_min_bytes, sets::least_card_bytes(&doc, doc.family("krea2-turbo").unwrap()), "what is on disk does not change the model's least card");
}


#[test]
fn a_file_of_the_pinned_length_is_told_by_its_hash_once_it_was_read_whole() {
    let root = tempfile::tempdir().unwrap();
    let mut doc = shipped();
    let sha_of = |bytes: &[u8]| {
        use sha2::Digest;
        sha2::Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect::<String>()
    };
    let (right, wrong) = (b"the pinned revision".to_vec(), b"another same length".to_vec());
    assert_eq!(right.len(), wrong.len());
    for id in ["image-vae-wan21", "image-tae-flux2"] {
        let file = doc.files.iter_mut().find(|file| file.id == id).unwrap();
        (file.bytes, file.sha256) = (right.len() as u64, sha_of(&right));
    }
    let (vae, tae) = (doc.file("image-vae-wan21").unwrap(), doc.file("image-tae-flux2").unwrap());
    let put = |dest: &str, bytes: &[u8]| {
        let path = root.path().join(dest);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        path
    };
    let stranger = put(&vae.dest, &wrong);
    put(&tae.dest, &right);
    let record = |path: &std::path::Path| std::path::PathBuf::from(format!("{}.json", path.display()));

    // a look reads no file: both are told by their length, and nothing is written beside them
    let look = Folder::new(root.path());
    assert_eq!((presence(vae, &look), presence(tae, &look)), (Presence::Installed, Presence::Installed));
    assert!(!record(&stranger).exists());

    // a download by ids reads them first: the file that only has the length is a stranger and is left out
    let ids = ["image-vae-wan21".to_string(), "image-tae-flux2".to_string()];
    for update in [false, true] {
        let admitted = admit(&doc, &ids, update, &Folder::reading(root.path()));
        assert_eq!((admitted.ids.as_slice(), admitted.unrecognised.as_slice()), (&ids[1..], std::slice::from_ref(&vae.dest)), "update {update}");
    }
    assert_eq!(std::fs::read(&stranger).unwrap(), wrong, "the file is the one that was there");
    assert_eq!(crate::setup::kept_sha256(root.path(), &vae.dest), Some(sha_of(&wrong)));

    // what was read is kept: the next look tells both by their hash without reading them
    let look = Folder::new(root.path());
    assert_eq!((presence(vae, &look), presence(tae, &look)), (Presence::Unrecognised, Presence::Installed));

    // a file changed after it was read is not told by the hash kept for the one before it
    std::fs::write(&stranger, &right).unwrap();
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(90);
    std::fs::File::options().write(true).open(&stranger).unwrap().set_modified(later).unwrap();
    assert_eq!(crate::setup::kept_sha256(root.path(), &vae.dest), None);
    assert_eq!(presence(vae, &Folder::new(root.path())), Presence::Installed, "by its length again, until it is read");
    assert_eq!(presence(vae, &Folder::reading(root.path())), Presence::Installed, "and by its hash once it is");
    assert_eq!(crate::setup::kept_sha256(root.path(), &vae.dest), Some(sha_of(&right)));
}


#[test]
fn a_local_encoder_must_match_the_slot_profile_and_width_before_it_can_replace_a_missing_file() {
    use serde_json::json;
    let _language = crate::i18n::test_language("en");
    let root = tempfile::tempdir().unwrap();
    let local = root.path().join("models/image");
    std::fs::create_dir_all(&local).unwrap();
    let write_header = |name: &str, header: serde_json::Value| {
        let body = serde_json::to_vec(&header).unwrap();
        let mut file = (body.len() as u64).to_le_bytes().to_vec();
        file.extend(body);
        std::fs::write(local.join(name), file).unwrap();
    };
    let qwen = |width| json!({
        "model.language_model.embed_tokens.weight": { "shape": [4, width] },
        "model.language_model.layers.0.input_layernorm.weight": { "shape": [width] },
        "model.language_model.layers.0.self_attn.q_proj.weight": { "shape": [width, width] },
        "model.visual.patch_embed.proj.weight": { "shape": [16, 3, 2, 16, 16] },
        "model.visual.deepstack_merger_list.0.linear_fc2.weight": { "shape": [width, 16] }
    });
    write_header("encoder-b.safetensors", qwen(2560));
    write_header("wrong-width.safetensors", qwen(4096));
    write_header("same-width-other-kind.safetensors", json!({
        "text_model.embeddings.token_embedding.weight": { "shape": [4, 2560] },
        "text_model.encoder.layers.0.layer_norm1.weight": { "shape": [2560] }
    }));
    let doc = shipped();
    let family = doc.family("flux3-klein").unwrap();
    let slot = family.slots.iter().find(|slot| slot.slot == "llm").unwrap();
    let expected = slot.files.len();
    let named = |folder: &sets::Folder<'_>| {
        let pick = sets::pick(&doc, family, 0, folder, None).unwrap();
        sets::files_of(&doc, family, &pick.chosen, folder)
    };
    let folder = sets::Folder::new(root.path());
    let choices = sets::slot_choices(&doc, family, slot, &folder);
    assert_eq!(choices.len(), expected + 1);
    let compatible = &choices[expected];
    assert_eq!((compatible.name.as_str(), compatible.presence), ("encoder-b.safetensors", Presence::Installed));
    assert_eq!(compatible.role, PartRole::TextEncoder);
    let offered = super::view::family(&doc, family, 0u64, &folder, &Engines(&["flux3-klein"], &[]), None);
    let available = offered.slots.iter().find(|slot| slot.slot == "llm").unwrap();
    assert_eq!(available.choices, choices);
    assert!(!sets::blocking(family, &named(&folder)).iter().any(|slot| slot == "llm"));

    write_header("fallback.safetensors", qwen(2560));
    std::fs::remove_file(local.join("encoder-b.safetensors")).unwrap();
    let replacement = named(&sets::Folder::new(root.path()));
    let encoder = replacement.iter().find(|part| part.slot.as_deref() == Some("llm")).unwrap();
    assert_eq!((encoder.name.as_str(), encoder.presence), ("fallback.safetensors", Presence::Installed));

    std::fs::remove_file(local.join("fallback.safetensors")).unwrap();
    let files = named(&sets::Folder::new(root.path()));
    assert!(sets::blocking(family, &files).iter().any(|slot| slot == "llm"));
    let encoder = files.iter().find(|part| part.slot.as_deref() == Some("llm")).unwrap();
    assert_eq!(encoder.presence, Presence::Missing);
    assert!(slot.files.contains(&encoder.id));
}
