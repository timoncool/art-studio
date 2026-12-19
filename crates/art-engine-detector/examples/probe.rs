use std::path::Path;

fn main() {
    let dir = std::env::args().nth(1).expect("models dir");
    let image_path = std::env::args().nth(2).expect("image path");
    let detector = art_engine_detector::Detector::open(Path::new(&dir)).expect("open detector");
    let img = image::open(&image_path).expect("image").to_rgb8();
    let started = std::time::Instant::now();
    let result = detector.detect(img.as_raw(), img.width(), img.height()).expect("detect");
    eprintln!("ms={} model={} labels={} dim={}", started.elapsed().as_millis(), result.model_version, result.labels_version, result.dim);
    eprintln!("nsfw={:?}", result.nsfw);
    eprintln!("signals={:?}", result.signals);
    for c in &result.categories {
        eprintln!("category {} score={:.4} detected={}", c.category, c.score, c.detected);
    }
    for t in result.tags.iter().take(20) {
        eprintln!("tag {}/{} score={:.4}", t.facet, t.tag, t.score);
    }
    eprintln!("tags_total={} first_embedding={:?}", result.tags.len(), &result.embedding[..4]);
}
