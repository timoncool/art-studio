use std::{fs, io::Cursor};

use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use tempfile::TempDir;

use crate::{
    assets::Assets,
    engines::selection,
    library::{Input, Library},
    setup::sha256_file,
    upscale::{Calibration, CalibrationCrop, CalibrationRequest, calibrate},
};

struct Fixture {
    root: TempDir,
    library: Library,
    assets: Assets,
    model_id: String,
    model_sha256: String,
    model_path: std::path::PathBuf,
    selection: Vec<u8>,
    source: Input,
    same: Input,
    degraded: Input,
}

fn input(library: &Library, image: impl Into<image::DynamicImage>) -> Input {
    let mut png = Cursor::new(Vec::new());
    image.into().write_to(&mut png, ImageFormat::Png).unwrap();
    library.add_input(png.get_ref()).unwrap()
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let models = root.path().join("models");
        let model_path = models.join("upscaler").join("fixture.pth");
        fs::create_dir_all(model_path.parent().unwrap()).unwrap();
        fs::write(&model_path, b"installed fixture").unwrap();
        let model_sha256 = sha256_file(&model_path, &|| false).unwrap().unwrap();
        let model_id = model_sha256[..32].to_owned();
        let assets = Assets::new(root.path());
        assert!(assets.scan().unwrap().assets.is_empty());
        assert_eq!(assets.scan().unwrap().assets[0].id, model_id);
        selection::set_selection(&models, "upscaler", &model_id).unwrap();
        let selection = fs::read(models.join("active.json")).unwrap();

        let library = Library::new(root.path().join("data"));
        let colour = Rgb([19, 72, 166]);
        let source = input(&library, RgbImage::from_pixel(4, 3, colour));
        let result = |inside| {
            input(&library, RgbImage::from_fn(12, 10, |x, y| {
                if (2..10).contains(&x) && (3..9).contains(&y) {
                    inside
                } else {
                    Rgb([255; 3])
                }
            }))
        };
        let same = result(colour);
        let degraded = result(Rgb([200, 28, 80]));
        Self { root, library, assets, model_id, model_sha256, model_path, selection, source, same, degraded }
    }

    fn request(&self, result_input: Input) -> CalibrationRequest {
        CalibrationRequest {
            model_id: self.model_id.clone(),
            source_input: self.source.clone(),
            result_input,
            result_crop: CalibrationCrop { x: 2, y: 3, width: 8, height: 6 },
            engine_version: "fixture-engine/1".into(),
        }
    }

    fn run(&self, request: CalibrationRequest) -> Result<Calibration, crate::upscale::Failure> {
        calibrate(&self.assets, &self.library, &self.root.path().join("data"), request)
    }

    fn records(&self) -> std::path::PathBuf {
        self.root.path().join("data").join("upscale-calibrations")
    }

    fn assert_selection_unchanged(&self) {
        assert_eq!(fs::read(self.root.path().join("models").join("active.json")).unwrap(), self.selection);
    }
}

#[test]
fn persists_ordered_finite_agreement_for_the_matching_crop() {
    let fixture = Fixture::new();
    let same = fixture.run(fixture.request(fixture.same.clone())).unwrap();
    let degraded = fixture.run(fixture.request(fixture.degraded.clone())).unwrap();
    assert!(same.agreement_db.is_finite() && degraded.agreement_db.is_finite());
    assert!((same.agreement_db - 20.0 * 255.0_f64.log10()).abs() < 1e-10);
    assert!(same.agreement_db > degraded.agreement_db);
    assert_ne!(same.id, degraded.id);
    assert_eq!(fs::read_dir(fixture.records()).unwrap().count(), 2);
    for (record, result) in [(same, &fixture.same), (degraded, &fixture.degraded)] {
        let bytes = fs::read(fixture.records().join(format!("{}.json", record.id))).unwrap();
        let saved: Calibration = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(saved, record);
        assert_eq!(saved.model_id, fixture.model_id);
        assert_eq!(saved.model_sha256, fixture.model_sha256);
        assert_eq!(saved.source_input, fixture.source.id);
        assert_eq!(saved.result_input, result.id);
        assert_eq!(saved.result_crop, fixture.request(result.clone()).result_crop);
        assert_eq!(saved.engine_version, "fixture-engine/1");
    }
    fixture.assert_selection_unchanged();
}

#[test]
fn refuses_mismatched_metadata_and_missing_inputs_without_a_record() {
    let fixture = Fixture::new();
    let mut bad_crop = fixture.request(fixture.same.clone());
    bad_crop.result_crop.width = 7;
    let mut outside = fixture.request(fixture.same.clone());
    outside.result_crop.x = u32::MAX;
    let wrong_colour = input(&fixture.library, RgbaImage::from_pixel(12, 10, Rgba([19, 72, 166, 255])));
    let mut wrong_size = fixture.request(fixture.same.clone());
    wrong_size.result_input.width += 1;
    for request in [bad_crop, outside, fixture.request(wrong_colour), wrong_size] {
        assert_eq!(fixture.run(request).unwrap_err().code, "upscale_request_invalid");
    }
    let mut missing = fixture.request(fixture.same.clone());
    missing.result_input.id = "0".repeat(32);
    assert_eq!(fixture.run(missing).unwrap_err().code, "work_not_found");
    fs::copy(
        fixture.library.input(&fixture.degraded.id).unwrap(),
        fixture.library.input(&fixture.same.id).unwrap(),
    ).unwrap();
    assert_eq!(fixture.run(fixture.request(fixture.same.clone())).unwrap_err().code, "upscale_request_invalid");
    assert!(!fixture.records().exists());
    fixture.assert_selection_unchanged();
}

#[test]
fn refuses_unknown_and_replaced_model_assets_without_a_record() {
    let fixture = Fixture::new();
    let mut unknown = fixture.request(fixture.same.clone());
    unknown.model_id = "0".repeat(32);
    assert_eq!(fixture.run(unknown).unwrap_err().code, "upscale_request_invalid");
    fs::write(&fixture.model_path, b"replaced fixture!").unwrap();
    assert_eq!(fixture.run(fixture.request(fixture.same.clone())).unwrap_err().code, "upscale_request_invalid");
    assert!(!fixture.records().exists());
    fixture.assert_selection_unchanged();
}

#[test]
fn persistence_failure_returns_an_error_and_preserves_selection() {
    let fixture = Fixture::new();
    let obstruction = b"not a directory";
    fs::write(fixture.records(), obstruction).unwrap();
    let error = fixture.run(fixture.request(fixture.same.clone())).unwrap_err();
    assert_eq!(error.code, "upscale_request_failed");
    assert_eq!(fs::read(fixture.records()).unwrap(), obstruction);
    fixture.assert_selection_unchanged();
}
