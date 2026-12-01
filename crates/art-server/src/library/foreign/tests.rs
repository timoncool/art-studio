use std::io::Write;

use super::*;

const INFOTEXT: &str = "moon <lora:night:0.75>\nabove the sea\nNegative prompt: rain\nblur\nSteps: 20, Sampler: Euler, Schedule type: Karras, CFG scale: 7, Seed: 12, Size: 64x32, Model hash: face1234, Model: base, Lora hashes: \"night: 1234, other: 5678\"";

fn png_with(width: u32, height: u32, color: png::ColorType, pixels: &[u8], chunks: &[(&str, &str)]) -> Vec<u8> {
    use png::text_metadata::{ITXtChunk, TEXtChunk, ZTXtChunk};

    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(color);
    let mut writer = encoder.write_header().unwrap();
    for (index, &(key, text)) in chunks.iter().enumerate() {
        if index == 3 {
            writer.write_image_data(pixels).unwrap();
        }
        match index % 3 {
            0 => writer.write_text_chunk(&ITXtChunk::new(key, text)).unwrap(),
            1 => writer.write_text_chunk(&TEXtChunk::new(key, text)).unwrap(),
            _ => writer.write_text_chunk(&ZTXtChunk::new(key, text)).unwrap(),
        }
    }
    if chunks.len() <= 3 {
        writer.write_image_data(pixels).unwrap();
    }
    writer.finish().unwrap();
    bytes
}

fn png(chunks: &[(&str, &str)]) -> Vec<u8> {
    png_with(1, 1, png::ColorType::Rgb, &[0, 0, 0], chunks)
}

fn imported(bytes: &[u8]) -> Foreign {
    read(bytes).unwrap().unwrap()
}

fn settings(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs.iter().map(|&(key, value)| (key.into(), value.into())).collect()
}

fn lora(name: &str, weight: Option<f32>, hash: Option<&str>) -> ForeignLora {
    ForeignLora { name: name.into(), weight, hash: hash.map(str::to_owned) }
}

fn exif(comment: &[u8]) -> Vec<u8> {
    let mut tiff = b"II\x2a\0\x08\0\0\0".to_vec();
    tiff.extend_from_slice(b"\x01\0\x69\x87\x04\0\x01\0\0\0\x1a\0\0\0\0\0\0\0");
    tiff.extend_from_slice(b"\x01\0\x86\x92\x07\0");
    tiff.extend_from_slice(&(comment.len() as u32).to_le_bytes());
    tiff.extend_from_slice(b"\x2c\0\0\0\0\0\0\0");
    tiff.extend_from_slice(comment);
    tiff
}

fn jpeg_with(segment: u8, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![0xff, 0xd8, 0xff, segment];
    bytes.extend_from_slice(&u16::try_from(payload.len() + 2).unwrap().to_be_bytes());
    bytes.extend_from_slice(payload);
    bytes.extend_from_slice(&[0xff, 0xd9]);
    bytes
}

fn jpeg_exif(comment: &[u8]) -> Vec<u8> {
    let mut payload = b"Exif\0\0".to_vec();
    payload.extend(exif(comment));
    jpeg_with(0xe1, &payload)
}

fn webp_exif(comment: &[u8]) -> Vec<u8> {
    let mut riff = b"WEBPVP8X\x0a\0\0\0\x08\0\0\0\0\0\0\0\0\0EXIF".to_vec();
    let exif = exif(comment);
    riff.extend_from_slice(&(exif.len() as u32).to_le_bytes());
    riff.extend_from_slice(&exif);
    if !exif.len().is_multiple_of(2) {
        riff.push(0);
    }
    let mut bytes = b"RIFF".to_vec();
    bytes.extend_from_slice(&(riff.len() as u32).to_le_bytes());
    bytes.extend(riff);
    bytes
}

#[test]
fn a1111_preserves_order_and_joins_prompt_loras_with_quoted_hashes() {
    let image = png(&[("parameters", INFOTEXT), ("prompt", "{}"), ("invokeai_metadata", "not selected")]);
    assert_eq!(imported(&image), Foreign {
        program: Program::A1111,
        prompt: "moon <lora:night:0.75>\nabove the sea".into(),
        negative: "rain\nblur".into(),
        settings: settings(&[("Steps", "20"), ("Sampler", "Euler"), ("Schedule type", "Karras"),
            ("CFG scale", "7"), ("Seed", "12"), ("Size", "64x32"), ("Model hash", "face1234"),
            ("Model", "base"), ("Lora hashes", "night: 1234, other: 5678")]),
        model: Some("base".into()),
        loras: vec![lora("night", Some(0.75), Some("1234")), lora("other", None, Some("5678"))],
        raw: INFOTEXT.into(),
    });
}

const GRAPH: &str = r#"{
  "31":{"class_type":"CLIPTextEncode","inputs":{"text":"kite","clip":["3",1]}},
  "17":{"class_type":"CLIPTextEncode","inputs":{"text":"rain","clip":["3",1]}},
  "8":{"class_type":"EmptyLatentImage","inputs":{"width":64,"height":32}},
  "3":{"class_type":"LoraLoader","inputs":{"model":["4",0],"clip":["4",1],"lora_name":"wind.safetensors","strength_model":0.8,"strength_clip":0.9}},
  "4":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":"art.safetensors"}},
  "13":{"class_type":"ForeignSampler","inputs":{"seed":123,"steps":24,"cfg":7,"sampler_name":"euler","scheduler":"normal","positive":["31",0],"negative":[17,0],"model":["3",0],"latent_image":["8",0]}}
}"#;

#[test]
fn comfyui_walks_the_sampler_by_signature() {
    let image = png(&[("other", "text"), ("workflow", "{}"), ("title", "text"), ("prompt", GRAPH)]);
    assert_eq!(imported(&image), Foreign {
        program: Program::ComfyUi,
        prompt: "kite".into(),
        negative: "rain".into(),
        settings: settings(&[("seed", "123"), ("steps", "24"), ("cfg", "7"), ("sampler_name", "euler"),
            ("scheduler", "normal"), ("lora_name", "wind.safetensors"), ("strength_model", "0.8"),
            ("strength_clip", "0.9"), ("ckpt_name", "art.safetensors"), ("width", "64"), ("height", "32")]),
        model: Some("art.safetensors".into()),
        loras: vec![lora("wind.safetensors", Some(0.8), None)],
        raw: GRAPH.into(),
    });
}

#[test]
fn comfyui_selects_the_longest_flow_and_keeps_first_encountered_on_a_tie() {
    let additional = r#""1":{"class_type":"KSampler","inputs":{"seed":999,"steps":4,"cfg":1,"sampler_name":"euler","scheduler":"normal","positive":["17",0],"negative":["31",0],"model":["3",0],"latent_image":["8",0]}}"#;
    let tied = format!("{}, {additional}}}", GRAPH.strip_suffix('}').unwrap());
    assert_eq!(imported(&png(&[("prompt", &tied)])).prompt, "kite");
    let selected = format!(r#"{}, "7":{{"class_type":"VAEDecode","inputs":{{"samples":["1",0]}}}}, "6":{{"class_type":"SaveImage","inputs":{{"images":["7",0]}}}}}}"#, tied.strip_suffix('}').unwrap());
    let result = imported(&png(&[("prompt", &selected)]));
    assert_eq!(result.prompt, "rain");
    assert_eq!(result.settings.first(), Some(&("seed".into(), "999".into())));
}

#[test]
fn comfyui_rejects_a_broken_required_link() {
    let broken = GRAPH.replace("[17,0]", "[12345,0]");
    assert!(matches!(read(&png(&[("prompt", &broken)])), Err(ForeignError::Broken { program: Program::ComfyUi, .. })));
}

#[test]
fn swarmui_json_works_in_png_and_webp_exif() {
    let inner = r#"{"prompt":"a pool", "negativeprompt":"clouds", "steps":25, "model":"magic", "comfyuisampler":"dpmpp", "loras":"color, light", "loraweights":[0.4, 0.9]}"#;
    let wrapped = format!(r#"{{"sui_image_params":{inner}}}"#);
    let mut comment = b"ASCII\0\0\0".to_vec();
    comment.extend_from_slice(wrapped.as_bytes());
    let mut expected = Foreign {
        program: Program::SwarmUi,
        prompt: "a pool".into(),
        negative: "clouds".into(),
        settings: settings(&[("steps", "25"), ("model", "magic"), ("comfyuisampler", "dpmpp"), ("loras", "color, light"), ("loraweights", "[0.4,0.9]")]),
        model: Some("magic".into()),
        loras: vec![lora("color", Some(0.4), None), lora("light", Some(0.9), None)],
        raw: inner.into(),
    };
    assert_eq!(imported(&png(&[("sui_image_params", inner)])), expected);
    expected.raw = wrapped;
    assert_eq!(imported(&png(&[("parameters", &expected.raw)])), expected);
    assert_eq!(imported(&webp_exif(&comment)), expected);
}

#[test]
fn invokeai_reads_current_and_legacy_records() {
    let raw = r#"{"positive_prompt":"waves", "negative_prompt":"snow", "seed":7, "model":{"name":"ocean"}, "scheduler":"euler", "loras":[{"model":{"name":"foam"},"weight":0.5,"hash":"abc"}]}"#;
    assert_eq!(imported(&png(&[("Dream", "loses to modern metadata"), ("invokeai_metadata", raw)])), Foreign {
        program: Program::InvokeAi,
        prompt: "waves".into(),
        negative: "snow".into(),
        settings: settings(&[("seed", "7"), ("model", r#"{"name":"ocean"}"#), ("scheduler", "euler"),
            ("loras", r#"[{"model":{"name":"foam"},"weight":0.5,"hash":"abc"}]"#)]),
        model: Some("ocean".into()),
        loras: vec![lora("foam", Some(0.5), Some("abc"))],
        raw: raw.into(),
    });
    let old = r#"{"model_weights":"ocean", "image":{"prompt":[{"prompt":"waves[snow]"}], "steps":27}}"#;
    let legacy = imported(&png(&[("sd-metadata", old)]));
    assert_eq!((legacy.prompt.as_str(), legacy.negative.as_str(), legacy.model.as_deref()), ("waves", "snow", Some("ocean")));
    assert_eq!(legacy.settings, settings(&[("model_weights", "ocean"), ("steps", "27")]));
    let dream = r#""waves[snow]" -s 27 -S 17 -W 512 -H 256 -A k_euler"#;
    let legacy = imported(&png(&[("Dream", dream)]));
    assert_eq!((legacy.prompt.as_str(), legacy.negative.as_str(), legacy.raw.as_str()), ("waves", "snow", dream));
    assert_eq!(legacy.settings, settings(&[("s", "27"), ("S", "17"), ("W", "512"), ("H", "256"), ("A", "k_euler")]));
}

#[test]
fn novelai_text_uses_description_and_comment() {
    let raw = r#"{"uc":"noise", "steps":26, "sampler":"k_euler", "seed":7}"#;
    let image = png(&[("Software", "NovelAI"), ("Description", "fields"), ("Comment", raw), ("Source", "NAI Diffusion")]);
    assert_eq!(imported(&image), Foreign {
        program: Program::NovelAi,
        prompt: "fields".into(),
        negative: "noise".into(),
        settings: settings(&[("steps", "26"), ("sampler", "k_euler"), ("seed", "7")]),
        model: Some("NAI Diffusion".into()),
        loras: vec![],
        raw: raw.into(),
    });
}

#[test]
fn novelai_stealth_reads_plain_and_gzipped_alpha() {
    let raw = r#"{"Description":"first", "Software":"NovelAI", "Source":"NAI Diffusion", "Comment":"{\"seed\":7,\"prompt\":\"fields\",\"uc\":\"noise\",\"steps\":26}"}"#;
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(raw.as_bytes()).unwrap();
    let compressed = gzip.finish().unwrap();
    for (magic, payload) in [(b"stealth_pngcomp", compressed.as_slice()), (b"stealth_pnginfo", raw.as_bytes())] {
        let mut hidden = magic.to_vec();
        hidden.extend_from_slice(&((payload.len() as u32) * 8).to_be_bytes());
        hidden.extend_from_slice(payload);
        let (width, height) = (128, 16);
        let mut pixels = vec![254; width * height * 4];
        for (index, bit) in hidden.iter().flat_map(|byte| (0..8).rev().map(move |bit| (byte >> bit) & 1)).enumerate() {
            let (x, y) = (index / height, index % height);
            pixels[(y * width + x) * 4 + 3] |= bit;
        }
        let image = png_with(width as u32, height as u32, png::ColorType::Rgba, &pixels, &[]);
        assert_eq!(imported(&image), Foreign {
            program: Program::NovelAi,
            prompt: "fields".into(),
            negative: "noise".into(),
            settings: settings(&[("Software", "NovelAI"), ("Source", "NAI Diffusion"), ("seed", "7"), ("steps", "26")]),
            model: Some("NAI Diffusion".into()),
            loras: vec![],
            raw: raw.into(),
        });
    }
}

#[test]
fn easy_diffusion_uses_png_text_in_chunk_order() {
    let image = png(&[("prompt", "dawn"), ("negative_prompt", "fog"), ("num_inference_steps", "31"),
        ("use_stable_diffusion_model", r"C:\models\day.ckpt"), ("guidance_scale", "7.5")]);
    let result = imported(&image);
    assert_eq!((result.program, result.prompt.as_str(), result.negative.as_str(), result.model.as_deref()),
        (Program::EasyDiffusion, "dawn", "fog", Some("day.ckpt")));
    assert_eq!(result.settings, settings(&[("num_inference_steps", "31"),
        ("use_stable_diffusion_model", r"C:\models\day.ckpt"), ("guidance_scale", "7.5")]));
    assert_eq!(result.raw, r#"{"prompt":"dawn","negative_prompt":"fog","num_inference_steps":"31","use_stable_diffusion_model":"C:\\models\\day.ckpt","guidance_scale":"7.5"}"#);
}

#[test]
fn fooocus_uses_its_native_scheme_and_jpeg_comment() {
    let raw = r#"{"prompt":"city", "negative_prompt":"cold", "sampler":"euler", "base_model":"paper", "LoRA 1":"ink.safetensors : 0.6"}"#;
    let expected = Foreign {
        program: Program::Fooocus,
        prompt: "city".into(),
        negative: "cold".into(),
        settings: settings(&[("sampler", "euler"), ("base_model", "paper"), ("LoRA 1", "ink.safetensors : 0.6")]),
        model: Some("paper".into()),
        loras: vec![lora("ink.safetensors", Some(0.6), None)],
        raw: raw.into(),
    };
    assert_eq!(imported(&png(&[("fooocus_scheme", "fooocus"), ("parameters", raw)])), expected);
    assert_eq!(imported(&jpeg_with(0xfe, raw.as_bytes())), expected);
    assert_eq!(imported(&png(&[("fooocus_scheme", "a1111"), ("parameters", INFOTEXT)])).program, Program::A1111);
    assert!(matches!(read(&png(&[("fooocus_scheme", "fooocus"), ("parameters", "garbage")])),
        Err(ForeignError::Broken { program: Program::Fooocus, .. })));
}

#[test]
fn draw_things_extracts_json_and_decodes_xml_entities() {
    let xmp = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:exif="http://ns.adobe.com/exif/1.0/"><rdf:Description><exif:UserComment><rdf:Alt><rdf:li xml:lang="x-default">{&quot;c&quot;:&quot;salt &amp; pepper &#x2600;&quot;,&quot;uc&quot;:&quot;bitter&quot;,&quot;size&quot;:&quot;512x512&quot;,&quot;model&quot;:&quot;chef&quot;,&quot;loras&quot;:[{&quot;file&quot;:&quot;spices&quot;,&quot;weight&quot;:0.4}]}</rdf:li></rdf:Alt></exif:UserComment></rdf:Description></rdf:RDF>"#;
    assert_eq!(imported(&png(&[("XML:com.adobe.xmp", xmp)])), Foreign {
        program: Program::DrawThings,
        prompt: "salt & pepper ☀".into(),
        negative: "bitter".into(),
        settings: settings(&[("size", "512x512"), ("model", "chef"), ("loras", r#"[{"file":"spices","weight":0.4}]"#)]),
        model: Some("chef".into()),
        loras: vec![lora("spices", Some(0.4), None)],
        raw: r#"{"c":"salt & pepper ☀","uc":"bitter","size":"512x512","model":"chef","loras":[{"file":"spices","weight":0.4}]}"#.into(),
    });
}

#[test]
fn jpeg_unicode_comments_accept_both_byte_orders_without_a_bom() {
    let raw = "抹茶 <lora:tea:1>\nNegative prompt: 煙\nSteps: 23, Seed: 8, Model: 緑";
    for encode in [u16::to_le_bytes, u16::to_be_bytes] {
        let mut comment = b"UNICODE\0".to_vec();
        comment.extend(raw.encode_utf16().flat_map(encode));
        let result = imported(&jpeg_exif(&comment));
        assert_eq!(result.program, Program::A1111);
        assert_eq!(result.prompt, "抹茶 <lora:tea:1>");
        assert_eq!(result.negative, "煙");
        assert_eq!(result.model.as_deref(), Some("緑"));
        assert_eq!(result.raw, raw);
    }
}

#[test]
fn distinguishes_plain_pictures_and_broken_parameters_from_non_pictures() {
    assert_eq!(read(&png(&[])), Ok(None));
    assert_eq!(read(&png(&[("Comment", "a photograph")])), Ok(None));
    let error = read(&png(&[("parameters", "garbage")])).unwrap_err();
    assert!(matches!(error, ForeignError::Broken { program: Program::A1111, .. }));
    assert_eq!(error.code(), "foreign_broken");
    assert_eq!(error.detail(), "missing Steps settings line");
    let error = read(b"not a picture").unwrap_err();
    assert!(matches!(error, ForeignError::NotPicture(_)));
    assert_eq!(error.code(), "foreign_not_picture");
}

#[test]
fn a_corrupt_recognised_png_chunk_reports_the_program() {
    let mut bytes = Vec::new();
    let mut writer = png::Encoder::new(&mut bytes, 1, 1).write_header().unwrap();
    writer.write_image_data(&[0]).unwrap();
    writer.write_chunk(png::chunk::zTXt, b"parameters\0\x01bad compression method").unwrap();
    writer.finish().unwrap();
    assert!(matches!(read(&bytes), Err(ForeignError::Broken { program: Program::A1111, .. })));
}

#[test]
fn type_is_decided_by_bytes_even_for_a_mislabeled_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("actually-png.jpg");
    std::fs::write(&path, png(&[("parameters", INFOTEXT)])).unwrap();
    let result = imported(&std::fs::read(path).unwrap());
    assert_eq!(result.program, Program::A1111);
    assert_eq!(result.raw, INFOTEXT);
}
