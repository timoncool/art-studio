use art_engine_api::Pixels;

use super::{Detection, Layout, Letterbox, Scale, Tile, assemble, decode, layout, letterbox, plan, seam_weights, target_size};

#[test]
fn rounds_target_size_and_preserves_aspect() {
    let source = (1000, 667);
    assert_eq!(target_size(source, &Scale::Factor(2.0), 8).unwrap(), (2000, 1336));
    assert_eq!(target_size(source, &Scale::Factor(1.5), 8).unwrap(), (1504, 1000));
    assert_eq!(target_size(source, &Scale::ToWidth(3000), 8).unwrap(), (3000, 2000));
    assert_eq!(target_size((1200, 800), &Scale::ToSize(2400, 1600), 8).unwrap(), (2400, 1600));
    assert_eq!(target_size((1200, 800), &Scale::ToSize(2400, 2000), 8).unwrap(), (2400, 1600));
    assert_eq!(target_size((1, 1), &Scale::Factor(2.0), 8).unwrap(), (8, 8));
    assert_eq!(target_size((8192, 8192), &Scale::Factor(2.0), 8).unwrap(), (16_384, 16_384));
    assert_eq!(target_size((9000, 9000), &Scale::Factor(2.0), 8).unwrap_err().code, "upscale_too_large");
    assert_eq!(target_size(source, &Scale::Factor(1.0), 8).unwrap_err().code, "upscale_not_larger");
    assert_eq!(target_size(source, &Scale::ToWidth(3000), 0).unwrap_err().code, "upscale_invalid_size");
}

#[test]
fn plan_covers_the_picture_with_overlapping_full_tiles_in_row_major_order() {
    let size = (4096, 2048);
    let tiles = plan(size, 1024, 64);
    let mut covered = vec![false; size.0 as usize * size.1 as usize];
    for tile in &tiles {
        assert_eq!((tile.w, tile.h), (1024, 1024));
        assert!(tile.x + tile.w <= size.0 && tile.y + tile.h <= size.1);
        for y in tile.y..tile.y + tile.h {
            let start = (y * size.0 + tile.x) as usize;
            covered[start..start + tile.w as usize].fill(true);
        }
    }
    assert!(covered.iter().all(|&pixel| pixel));
    for pair in tiles.windows(2) {
        let (previous, next) = (pair[0], pair[1]);
        assert!((previous.y, previous.x) < (next.y, next.x));
        if previous.y == next.y {
            assert!(previous.x + previous.w >= next.x + 64);
        } else {
            assert!(previous.y + previous.h >= next.y + 64);
        }
    }
    let last = tiles.last().unwrap();
    assert_eq!((last.x + last.w, last.y + last.h), size);
    assert_eq!(plan((640, 480), 1024, 64), [Tile { x: 0, y: 0, w: 640, h: 480 }]);
    assert_eq!(
        plan((1025, 1025), 1024, 64),
        [
            Tile { x: 0, y: 0, w: 1024, h: 1024 },
            Tile { x: 1, y: 0, w: 1024, h: 1024 },
            Tile { x: 0, y: 1, w: 1024, h: 1024 },
            Tile { x: 1, y: 1, w: 1024, h: 1024 },
        ]
    );
}

#[test]
fn assembly_reconstructs_unchanged_tiles_and_has_no_mask_holes() {
    let size = (33, 25);
    let mut seed = 42u32;
    for channels in [1, 3, 4] {
        let data = (0..size.0 * size.1 * u32::from(channels))
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 24) as u8
            })
            .collect();
        let original = Pixels::new(size.0, size.1, channels, data).unwrap();
        for (edge, overlap) in [(16, 4), (64, 4), (16, 0)] {
            let mut weight_sum = vec![0.0; (size.0 * size.1) as usize];
            let tiles: Vec<_> = plan(size, edge, overlap)
                .into_iter()
                .rev()
                .map(|tile| {
                    let mut bytes = Vec::new();
                    let mask = seam_weights(&tile, size, overlap);
                    for y in 0..tile.h {
                        for x in 0..tile.w {
                            weight_sum[((tile.y + y) * size.0 + tile.x + x) as usize] += mask[(y * tile.w + x) as usize];
                            bytes.extend_from_slice(original.pixel(tile.x + x, tile.y + y));
                        }
                    }
                    (tile, Pixels::new(tile.w, tile.h, channels, bytes).unwrap())
                })
                .collect();
            assert_eq!(assemble(size, &tiles, overlap).unwrap(), original);
            assert!(weight_sum.iter().all(|&weight| weight > 0.0));
        }
    }
}

#[test]
fn seam_blends_different_tiles_with_a_raised_cosine_and_leaves_borders_alone() {
    let size = (6, 1);
    let tiles = plan(size, 4, 2);
    let left = seam_weights(&tiles[0], size, 2);
    let right = seam_weights(&tiles[1], size, 2);
    assert_eq!(&left[..2], &[1.0, 1.0]);
    assert_eq!(&right[2..], &[1.0, 1.0]);
    assert!((left[2] - 0.853_553_4).abs() < 1e-6);
    assert!((left[3] - 0.146_446_6).abs() < 1e-6);
    assert_eq!(&left[2..], &[right[1], right[0]]);
    let tiles = [(tiles[0], Pixels::filled(4, 1, 1, 0)), (tiles[1], Pixels::filled(4, 1, 1, 200))];
    assert_eq!(assemble(size, &tiles, 2).unwrap().data, [0, 0, 29, 171, 200, 200]);
    assert_eq!(assemble(size, &tiles[..1], 2).unwrap_err().code, "upscale_invalid_tiles");
}

#[test]
fn recognises_yolo_layouts_and_uses_class_count_for_ambiguous_shapes() {
    assert_eq!(layout(&[1, 84, 8400], Some(80)).unwrap(), Layout::V8);
    assert_eq!(layout(&[1, 84, 8400], None).unwrap(), Layout::V8);
    assert_eq!(layout(&[1, 25_200, 85], Some(80)).unwrap(), Layout::V5);
    assert_eq!(layout(&[1, 25_200, 85], None).unwrap(), Layout::V5);
    assert_eq!(layout(&[1, 300, 6], Some(80)).unwrap(), Layout::EndToEnd);
    assert_eq!(layout(&[1, 300, 6], None).unwrap(), Layout::EndToEnd);
    assert_eq!(layout(&[1, 5, 8400], None).unwrap(), Layout::V8);
    assert_eq!(layout(&[1, 84, 6], Some(80)).unwrap(), Layout::V8);
    assert_eq!(layout(&[1, 8400, 6], Some(1)).unwrap(), Layout::V5);
    assert_eq!(layout(&[1, 7, 7], Some(2)).unwrap(), Layout::V5);
    assert_eq!(layout(&[1, 7, 7], Some(3)).unwrap(), Layout::V8);

    let error = layout(&[1, 7, 7, 3], None).unwrap_err();
    assert_eq!(error.code, "yolo_unknown_layout");
    for accepted in ["[1, N, 5 + C]", "[1, 4 + C, N]", "[1, N, 6]"] {
        assert!(error.detail.contains(accepted));
    }
    assert_eq!(layout(&[1, 7, 7], None).unwrap_err().code, "yolo_unknown_layout");
}

#[test]
fn letterbox_uses_the_actual_top_left_padding() {
    assert_eq!(letterbox((1280, 720), (640, 640)), Letterbox { scale: 0.5, pad_x: 0.0, pad_y: 140.0 });
    assert_eq!(letterbox((719, 1280), (640, 640)), Letterbox { scale: 0.5, pad_x: 140.0, pad_y: 0.0 });
    assert_eq!(letterbox((717, 1280), (640, 640)), Letterbox { scale: 0.5, pad_x: 141.0, pad_y: 0.0 });
    assert_eq!(letterbox((718, 1280), (640, 640)), Letterbox { scale: 0.5, pad_x: 140.0, pad_y: 0.0 });
}

#[test]
fn decodes_v5_and_v8_with_classwise_nms_and_score_filtering() {
    let source = (1280, 720);
    let transform = letterbox(source, (640, 640));
    let v5 = [
        [111.0, 201.0, 100.0, 80.0, 0.5, 0.8, 0.1],
        [110.0, 200.0, 100.0, 80.0, 0.9, 0.1, 0.9],
        [110.0, 200.0, 100.0, 80.0, 0.8, 0.9, 0.1],
        [300.0, 400.0, 50.0, 50.0, 0.1, 0.9, 0.1],
    ];
    let v8 = [
        [111.0, 110.0, 110.0, 300.0],
        [201.0, 200.0, 200.0, 400.0],
        [100.0, 100.0, 100.0, 50.0],
        [80.0, 80.0, 80.0, 50.0],
        [0.4, 0.1, 0.8 * 0.9, 0.09],
        [0.1, 0.9 * 0.9, 0.1, 0.1],
    ];
    let expected = [
        Detection { class: 1, score: 0.9 * 0.9, x1: 120.0, y1: 40.0, x2: 320.0, y2: 200.0 },
        Detection { class: 0, score: 0.8 * 0.9, x1: 120.0, y1: 40.0, x2: 320.0, y2: 200.0 },
    ];
    assert_eq!(decode(v5.as_flattened(), &[1, 4, 7], Layout::V5, &transform, source, 0.2, 0.5), expected);
    assert_eq!(decode(v8.as_flattened(), &[1, 6, 4], Layout::V8, &transform, source, 0.2, 0.5), expected);
}

#[test]
fn decodes_end_to_end_without_repeating_nms_and_clamps_to_the_picture() {
    let source = (1280, 720);
    let transform = letterbox(source, (640, 640));
    let output = [
        [-10.0, 130.0, 650.0, 510.0, 0.4, 2.0],
        [10.0, 150.0, 630.0, 490.0, 0.9, 2.0],
        [20.0, 200.0, 40.0, 210.0, 0.1, 0.0],
        [10.0, 5.0, 20.0, 20.0, 0.8, 0.0],
    ];
    assert_eq!(
        decode(output.as_flattened(), &[1, 4, 6], Layout::EndToEnd, &transform, source, 0.2, 0.5),
        [
            Detection { class: 2, score: 0.9, x1: 20.0, y1: 20.0, x2: 1260.0, y2: 700.0 },
            Detection { class: 2, score: 0.4, x1: 0.0, y1: 0.0, x2: 1280.0, y2: 720.0 },
        ]
    );
}
