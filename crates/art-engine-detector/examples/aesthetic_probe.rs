use std::time::Instant;

use ort::session::Session;
use ort::value::Tensor;

fn main() {
    let model = std::env::args().nth(1).expect("model onnx");
    let image_path = std::env::args().nth(2).expect("image path");
    let threads: usize = std::env::args().nth(3).and_then(|value| value.parse().ok()).unwrap_or(2);
    dub_core::runtime::ensure_ort_dylib();
    let environment = dub_core::runtime::ort_env().expect("ort env");
    let mut session: Session = Session::builder(&environment)
        .expect("builder")
        .with_intra_threads(threads)
        .expect("threads")
        .with_inter_threads(1)
        .expect("threads")
        .with_no_environment_execution_providers()
        .expect("cpu options")
        .with_execution_providers([ort::ep::CPU::default().build().error_on_failure()])
        .expect("cpu provider")
        .commit_from_file(&model)
        .expect("load model");
    println!("inputs={:?}", session.inputs());
    println!("outputs={:?}", session.outputs());
    let img = image::open(&image_path).expect("image").to_rgb8();
    let (w, h) = (384usize, 384usize);
    let resized = image::imageops::resize(&img, w as u32, h as u32, image::imageops::FilterType::Triangle);
    let mut input = vec![0f32; 3 * w * h];
    for (x, y, pixel) in resized.enumerate_pixels() {
        for c in 0..3 {
            input[c * w * h + y as usize * w + x as usize] = (pixel[c] as f32 / 255.0 - 0.5) / 0.5;
        }
    }
    for run in 0..3 {
        let tensor = Tensor::from_array(([1usize, 3, w, h], input.clone())).expect("tensor");
        let start = Instant::now();
        let outputs = session.run(ort::inputs![tensor]).expect("run");
        let ms = start.elapsed().as_millis();
        let (_, values) = outputs[0].try_extract_tensor::<f32>().expect("output");
        println!("run {run}: score={values:?} ms={ms}");
    }
}
