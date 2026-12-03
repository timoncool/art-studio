use art_engine_api::Pixels;
use image::DynamicImage;

use super::{project, Camera, EncodedProjection, ProjectionError};
use crate::control::DepthMap;

const CAMERA: Camera = Camera {
    yaw_deg: 0.0,
    pitch_deg: 0.0,
    fov_y_deg: 90.0,
    pivot_m: 1.0,
    distance_m: 0.0,
};

fn source(width: u32, height: u32) -> Pixels {
    Pixels { width, height, channels: 3, data: (1..=(width * height) as u8).flat_map(|id| [id, 0, 0]).collect() }
}

fn project_grid(source: &Pixels, meters: Vec<f32>, camera: Camera) -> EncodedProjection {
    project(source, DepthMap::new(source.width, source.height, meters).unwrap(), camera).unwrap()
}

fn decode(projection: &EncodedProjection) -> (Vec<u8>, Vec<u8>, Vec<u16>) {
    let DynamicImage::ImageRgb8(rough) = image::load_from_memory(&projection.rough_png).unwrap() else {
        panic!("expected RGB8 output");
    };
    let DynamicImage::ImageLuma8(holes) = image::load_from_memory(&projection.holes_png).unwrap() else {
        panic!("expected L8 mask");
    };
    let DynamicImage::ImageLuma16(depth) = image::load_from_memory(&projection.depth_png).unwrap() else {
        panic!("expected L16 depth");
    };
    assert_eq!(rough.dimensions(), holes.dimensions());
    assert_eq!(rough.dimensions(), depth.dimensions());
    (rough.into_raw(), holes.into_raw(), depth.into_raw())
}

#[test]
fn identity_encodes_flat_and_stepped_metric_depth() {
    let source = source(2, 2);
    for (meters, codes, extrema) in [
        (vec![2.0; 4], vec![1; 4], (2.0, 2.0)),
        (vec![1.0, 2.0, 3.0, 2.0], vec![1, 32_768, 65_535, 32_768], (1.0, 3.0)),
    ] {
        let projection = project_grid(&source, meters, CAMERA);
        assert_eq!(decode(&projection), (source.data.clone(), vec![0; 4], codes));
        assert_eq!((projection.depth_min_m, projection.depth_max_m), extrema);
        assert_eq!(projection.hole_pixels, 0);
    }
}

#[test]
fn signed_yaw_and_pitch_move_the_center_sample() {
    let source = source(5, 3);
    let mut meters = vec![1e-8; 15];
    meters[7] = 2.0;
    for (yaw_deg, pitch_deg, target) in [(60.0, 0.0, 8), (-60.0, 0.0, 6), (0.0, 45.0, 2), (0.0, -45.0, 12)] {
        let projection = project_grid(&source, meters.clone(), Camera { yaw_deg, pitch_deg, distance_m: -0.6, ..CAMERA });
        let mut expected_rgb = vec![0; 45];
        let mut expected_mask = vec![255; 15];
        let mut expected_depth = vec![0; 15];
        expected_rgb[target * 3] = 8;
        expected_mask[target] = 0;
        expected_depth[target] = 1;
        assert_eq!(decode(&projection), (expected_rgb, expected_mask, expected_depth));
        assert_eq!(projection.hole_pixels, 14);
    }
}

#[test]
fn translation_scales_the_grid_and_resolves_collisions() {
    let scaled = project_grid(&source(5, 1), vec![2.0; 5], Camera { distance_m: 3.0, ..CAMERA });
    assert_eq!(decode(&scaled), (
        vec![0, 0, 0, 1, 0, 0, 2, 0, 0, 5, 0, 0, 0, 0, 0],
        vec![255, 0, 0, 0, 255],
        vec![0, 1, 1, 1, 0],
    ));
    assert_eq!((scaled.depth_min_m, scaled.depth_max_m, scaled.hole_pixels), (5.0, 5.0, 2));

    let stepped = project_grid(&source(3, 1), vec![2.0, 1.0, 3.0], Camera { distance_m: 4.0, ..CAMERA });
    assert_eq!(decode(&stepped), (vec![0, 0, 0, 2, 0, 0, 0, 0, 0], vec![255, 0, 255], vec![0, 1, 0]));
    assert_eq!((stepped.depth_min_m, stepped.depth_max_m), (5.0, 5.0));
}

#[test]
fn rejects_invalid_source_depth_and_camera_or_empty_projection() {
    let source = source(2, 2);
    let valid_depth = || DepthMap::new(2, 2, vec![1.0; 4]).unwrap();
    let invalid_source = Pixels { channels: 1, ..source.clone() };
    assert!(matches!(project(&invalid_source, valid_depth(), CAMERA), Err(ProjectionError::Invalid("source (RGB8)"))));
    let mismatch = DepthMap::new(1, 4, vec![1.0; 4]).unwrap();
    assert!(matches!(project(&source, mismatch, CAMERA), Err(ProjectionError::Invalid("depth.width, depth.height"))));
    let invalid_depth = DepthMap { meters: vec![f32::NAN; 4], ..valid_depth() };
    assert!(matches!(project(&source, invalid_depth, CAMERA), Err(ProjectionError::Invalid("depth.meters"))));
    let invalid_camera = Camera { pivot_m: 0.0, ..CAMERA };
    assert!(matches!(project(&source, valid_depth(), invalid_camera), Err(ProjectionError::Invalid("camera.pivot_m"))));
    let clipped_camera = Camera { distance_m: -1.0, ..CAMERA };
    assert!(matches!(project(&source, valid_depth(), clipped_camera), Err(ProjectionError::Empty)));
}

#[test]
fn rejects_unchecked_source_dimensions_and_buffer_length() {
    let valid_depth = || DepthMap::new(2, 2, vec![1.0; 4]).unwrap();
    for (width, height, data) in [
        (0, 2, Vec::new()),
        (65_536, 65_536, Vec::new()),
        (2049, 2048, vec![0; 2049 * 2048 * 3]),
        (2, 2, vec![0; 11]),
    ] {
        let source = Pixels { width, height, channels: 3, data };
        assert!(matches!(
            project(&source, valid_depth(), CAMERA),
            Err(ProjectionError::Invalid("source (RGB8)"))
        ), "unexpected result for {width} x {height}");
    }
}

#[test]
fn rejects_unchecked_depth_length_and_nonpositive_finite_samples() {
    let source = source(2, 2);
    let depth = DepthMap { width: 2, height: 2, meters: vec![1.0; 3] };
    assert!(matches!(
        project(&source, depth, CAMERA),
        Err(ProjectionError::Invalid("depth.width, depth.height, depth.meters"))
    ));

    for invalid_sample in [0.0, -1.0] {
        let depth = DepthMap { width: 2, height: 2, meters: vec![1.0, invalid_sample, 1.0, 1.0] };
        assert!(matches!(
            project(&source, depth, CAMERA),
            Err(ProjectionError::Invalid("depth.meters"))
        ), "unexpected result for depth {invalid_sample}");
    }
}
