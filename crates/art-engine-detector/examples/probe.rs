use std::path::Path;

fn main() {
    let dir = std::env::args().nth(1).expect("models dir");
    let image_path = std::env::args().nth(2).expect("image path");
    let preset = match std::env::args().nth(3) {
        Some(path) => art_engine_detector::Preset::parse(&std::fs::read_to_string(&path).expect("preset")).expect("preset json"),
        None => art_engine_detector::Preset::builtin_library(),
    };
    let detector = art_engine_detector::Detector::open(Path::new(&dir)).expect("open detector");
    let img = image::open(&image_path).expect("image").to_rgb8();
    let started = std::time::Instant::now();
    let result = detector.detect_with_preset(img.as_raw(), img.width(), img.height(), &preset).expect("detect");
    eprintln!("preset={} scale={} ms={} model={} labels={} dim={}", preset.id, preset.tag_threshold_scale, started.elapsed().as_millis(), result.model_version, result.labels_version, result.dim);
    eprintln!("nsfw={:?}", result.nsfw);
    eprintln!("signals={:?}", result.signals);
    for c in &result.categories {
        eprintln!("category {} score={:.4} detected={}", c.category, c.score, c.detected);
    }
    for t in result.tags.iter().take(24) {
        eprintln!("tag {}/{} score={:.4}", t.facet, t.tag, t.score);
    }
    if let Some(quality) = &result.quality {
        eprintln!("quality mos={:.2} defects={:?} attrs={:?}", quality.mos, quality.defects, quality.attrs);
    }
    for b in &result.boxes {
        eprintln!("box {} score={:.4} x={:.1} y={:.1} w={:.1} h={:.1}", b.label, b.score, b.x, b.y, b.w, b.h);
    }
    eprintln!("tags_total={} boxes={} first_embedding={:?}", result.tags.len(), result.boxes.len(), &result.embedding[..4.min(result.embedding.len())]);
}
