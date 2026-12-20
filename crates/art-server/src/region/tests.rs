use art_engine_api::Pixels;

use super::{
    area, blend_weights, crop, extent, grow, match_colour, plan_cut, stitch, uncrop,
    untouched_outside, AreaSettings, CheckResult, Context, Cut, Mask, RegionError, Weights,
};

fn mask(width: u32, height: u32, selected: impl Fn(u32, u32) -> bool) -> Mask {
    let mut data = Vec::new();
    for y in 0..height {
        for x in 0..width {
            data.push(if selected(x, y) { 255 } else { 0 });
        }
    }
    Mask::new(width, height, data).unwrap()
}

fn assert_code(error: RegionError, code: &str) {
    assert_eq!(error.code, code);
    assert!(!error.detail.is_empty());
}

#[test]
fn extent_uses_the_wider_of_blend_and_the_soft_edge() {
    let mut settings = AreaSettings::default();
    assert_eq!(extent(&settings), 29);
    settings.softness = 8;
    assert_eq!(extent(&settings), 36);
    settings.softness = 0;
    settings.blend = 40;
    assert_eq!(extent(&settings), 44);
}

#[test]
fn grow_uses_exact_euclidean_distance() {
    let point = mask(25, 25, |x, y| (x, y) == (12, 12));
    let disc = grow(&point, 10);
    for ((dx, dy), expected) in [
        ((10, 0), 255), ((-6, 8), 255), ((8, -6), 255), ((7, 7), 255),
        ((8, 8), 0), ((10, 1), 0), ((0, -11), 0),
    ] {
        assert_eq!(disc.data()[((12 + dy) * 25 + 12 + dx) as usize], expected, "at ({dx}, {dy})");
    }

    let seeds = [(0_i32, 0_i32), (2, 10), (7, 4), (9, 4), (16, 13)];
    let selection = mask(17, 14, |x, y| seeds.contains(&(x as i32, y as i32)));
    for radius in [0, 1, 3, 6] {
        let grown = grow(&selection, radius);
        for y in 0..14 {
            for x in 0..17 {
                let reached = seeds.iter().any(|&(sx, sy)| (x - sx).pow(2) + (y - sy).pow(2) <= (radius as i32).pow(2));
                assert_eq!(grown.data()[(y * 17 + x) as usize], if reached { 255 } else { 0 });
            }
        }
    }
}

#[test]
fn blending_preserves_every_byte_outside_the_area_at_any_softness() {
    let selection = mask(512, 512, |x, y| {
        let (x, y) = (x as i32 - 256, y as i32 - 256);
        (x + 24).pow(2) + y.pow(2) <= 70 * 70 || (x - 46).pow(2) + (y + 12).pow(2) <= 43 * 43
    });
    let mut state = 0x9e37_79b9_u32;
    let mut noise = || {
        let bytes = (0..512 * 512 * 4).map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        }).collect();
        Pixels::new(512, 512, 4, bytes).unwrap()
    };
    let source = noise();
    let patch = noise();

    for softness in [0, 8, 32] {
        let settings = AreaSettings { softness, ..AreaSettings::default() };
        let redraw = area(&selection, &settings);
        let weights = blend_weights(&selection, &settings);
        let mut result = stitch(&source, &patch, &weights).unwrap();
        assert_eq!(result.pixel(256, 256), patch.pixel(256, 256));
        for (index, &covered) in redraw.data().iter().enumerate() {
            if covered == 0 {
                assert_eq!(weights.data[index], 0.0);
                assert_eq!(result.data[index * 4..index * 4 + 4], source.data[index * 4..index * 4 + 4]);
            }
        }
        let check = untouched_outside(&source, &result, &redraw).unwrap();
        assert_eq!(check, CheckResult { passed: true, value: 0.0, limit: 0.0, name: "untouched_outside" });

        assert_eq!(redraw.data()[0], 0);
        result.data[3] ^= 1;
        let check = untouched_outside(&source, &result, &redraw).unwrap();
        assert!(!check.passed);
        assert_eq!(check.value, 1.0);
    }
}

#[test]
fn weights_ramp_outward_and_preserve_interior_coverage_after_blur() {
    let small = mask(100, 100, |x, y| (40..60).contains(&x) && (40..60).contains(&y));
    let settings = AreaSettings::default();
    let full: Weights = blend_weights(&small, &settings);
    let expanded = grow(&small, settings.expansion);
    assert!(expanded.data().iter().zip(&full.data).all(|(&covered, &weight)| covered == 0 || weight == 1.0));
    let row = &full.data[50 * 100..51 * 100];
    assert!(row[59..].windows(2).all(|pair| pair[0] >= pair[1]));
    assert!((row[68] - 0.8).abs() < 0.0001);
    assert_eq!(row[88], 0.0);
    assert_eq!(row[89], 0.0);
    let original = Pixels::filled(100, 100, 4, 0);
    let patch = Pixels::filled(100, 100, 4, 7);
    assert_eq!(stitch(&original, &patch, &full).unwrap().pixel(68, 50), [6; 4]);

    let large = mask(830, 120, |x, y| (10..820).contains(&x) && (5..115).contains(&y));
    let soft = AreaSettings { softness: 8, ..settings };
    let full = blend_weights(&large, &soft);
    assert!(large.data().iter().zip(&full.data).all(|(&coverage, &weight)| coverage == 0 || weight == 1.0));

    let point = mask(17, 17, |x, y| (x, y) == (8, 8));
    let gaussian = blend_weights(&point, &AreaSettings { expansion: 0, blend: 0, softness: 1 });
    assert_eq!(gaussian.data[8 * 17 + 8], 1.0);
    assert!((gaussian.data[8 * 17 + 9] - 0.0966).abs() < 0.0001);
    assert_eq!(gaussian.data[8 * 17 + 12], 0.0);
}

#[test]
fn pressure_scales_selected_pixels_and_their_feather_without_extending_redraw() {
    let binary = mask(100, 100, |x, y| (40..60).contains(&x) && (40..60).contains(&y));
    let settings = AreaSettings { softness: 2, ..Default::default() };
    let redraw = area(&binary, &settings);
    let baseline = blend_weights(&binary, &settings);
    assert_eq!(baseline.data[50 * 100 + 45], 1.0);
    for pressure in [64, 128, 192, 255] {
        let data = binary.data().iter().map(|&value| if value == 0 { 0 } else { pressure }).collect();
        let selection = Mask::new(100, 100, data).unwrap();
        assert_eq!(area(&selection, &settings), redraw);
        let weights = blend_weights(&selection, &settings);
        for (index, &weight) in weights.data.iter().enumerate() {
            let expected = if redraw.data()[index] == 0 { 0.0 } else { baseline.data[index] * (f32::from(pressure) / 255.0) };
            assert_eq!(weight, expected, "pixel {index} at pressure {pressure}");
        }
    }
}

#[test]
fn cut_plans_context_and_keeps_model_aspect_within_a_step() {
    let canvas = (4096, 2048);
    let selection = mask(canvas.0, canvas.1, |x, y| (1000..1100).contains(&x) && (800..900).contains(&y));
    let redraw = area(&selection, &AreaSettings::default());
    let auto = plan_cut(canvas, &redraw, Context::Auto, 1024, 16).unwrap();
    assert_eq!(auto, Cut { rect: (715, 515, 670, 670), target: (1024, 1024) });
    let bounds = plan_cut(canvas, &redraw, Context::SelectionBounds(0), 1024, 16).unwrap();
    assert_eq!(bounds.rect, (971, 771, 158, 158));
    let whole = plan_cut(canvas, &redraw, Context::Whole, 1024, 16).unwrap();
    assert_eq!(whole, Cut { rect: (0, 0, 4096, 2048), target: (1024, 512) });

    let selection = mask(canvas.0, canvas.1, |x, y| x < 100 && y >= 1948);
    let redraw = area(&selection, &AreaSettings::default());
    let edge = plan_cut(canvas, &redraw, Context::Auto, 1024, 16).unwrap();
    assert_eq!(edge.rect, (0, 1536, 512, 512));

    let selection = mask(1000, 400, |x, y| (100..650).contains(&x) && (60..120).contains(&y));
    let auto = plan_cut(selection.size(), &selection, Context::Auto, 1001, 16).unwrap();
    assert_eq!(auto.rect, (0, 0, 802, 400));
    assert_eq!(auto.target.0, 1008);
    assert_eq!(auto.target.1 % 16, 0);
    assert!((f64::from(auto.target.1) - 400.0 / 802.0 * f64::from(auto.target.0)).abs() < 16.0);

    let sliver = mask(1, 1000, |_, _| true);
    let portrait = plan_cut(sliver.size(), &sliver, Context::SelectionBounds(0), 512, 16).unwrap();
    assert_eq!(portrait.target, (16, 512));
}

#[test]
fn cropping_and_uncropping_are_relative_to_the_cut_rectangle() {
    let mut source = Pixels::filled(6, 4, 4, 10);
    for y in 1..3 {
        for x in 2..5 {
            let offset = (y * 6 + x) * 4;
            source.data[offset..offset + 4].copy_from_slice(&[50, 100, 150, 200]);
        }
    }
    let cut = Cut { rect: (2, 1, 3, 2), target: (12, 8) };
    let native = crop(&source, &cut).unwrap();
    let restored = uncrop(&native, &cut).unwrap();
    assert_eq!((native.width, native.height), cut.target);
    assert_eq!((restored.width, restored.height), (3, 2));
    let (pixels, _) = restored.data.as_chunks::<4>();
    assert!(pixels.iter().all(|&pixel| pixel == [50, 100, 150, 200]));
}

#[test]
fn colour_match_transfers_ring_lightness_and_contrast_only_inside_the_area() {
    let selection = mask(30, 30, |x, y| (5..25).contains(&x) && (5..25).contains(&y));
    let redraw = grow(&selection, 3);
    let mut source = Pixels::filled(30, 30, 4, 255);
    let mut patch = source.clone();
    for index in 0..900 {
        let source_shade = if selection.data()[index] != 0 { 40 } else if index % 2 == 0 { 90 } else { 140 };
        let patch_shade = if selection.data()[index] != 0 { 220 } else { source_shade + 30 };
        source.data[index * 4..index * 4 + 3].fill(source_shade);
        patch.data[index * 4..index * 4 + 3].fill(patch_shade);
        patch.data[index * 4 + 3] = 127;
    }

    let matched = match_colour(&source, &patch, &redraw, &selection).unwrap();
    for index in 0..900 {
        let at = index * 4;
        assert_eq!(matched.data[at + 3], patch.data[at + 3]);
        if redraw.data()[index] == 0 {
            assert_eq!(matched.data[at..at + 4], patch.data[at..at + 4]);
        } else if selection.data()[index] == 0 {
            for channel in 0..3 {
                assert!(matched.data[at + channel].abs_diff(source.data[at + channel]) <= 2);
            }
        }
    }

    let flat = Pixels::filled(30, 30, 4, 110);
    let mut shifted = Pixels::filled(30, 30, 4, 140);
    let centre = (15 * 30 + 15) * 4;
    shifted.data[centre..centre + 3].fill(195);
    let matched = match_colour(&flat, &shifted, &redraw, &selection).unwrap();
    assert_eq!(matched.pixel(5, 5), [110, 110, 110, 140]);
    assert!(matched.pixel(15, 15)[0] > 140);
}

#[test]
fn only_pixels_outside_the_permitted_area_must_be_preserved() {
    let mask = mask(32, 20, |x, _| x >= 16);
    let source = Pixels::filled(32, 20, 4, 0);
    let mut edit = source.clone();
    for row in edit.data.as_chunks_mut::<{ 32 * 4 }>().0 {
        row[16 * 4..].fill(255);
    }
    assert!(untouched_outside(&source, &edit, &mask).unwrap().passed);
    edit.data[0] = 255;
    assert!(!untouched_outside(&source, &edit, &mask).unwrap().passed);
}

#[test]
fn invalid_geometry_and_non_rgba_input_return_stable_codes() {
    let selection = mask(8, 8, |x, y| x == y);
    let empty = mask(8, 8, |_, _| false);
    let rgba = Pixels::filled(8, 8, 4, 0);
    let rgb = Pixels::filled(8, 8, 3, 0);
    let wrong_size = Pixels::filled(7, 8, 4, 0);
    let cut = plan_cut((8, 8), &selection, Context::Whole, 8, 1).unwrap();

    assert_code(plan_cut((8, 8), &empty, Context::Auto, 8, 1).unwrap_err(), "region_empty_selection");
    assert_code(plan_cut((7, 8), &selection, Context::Auto, 8, 1).unwrap_err(), "region_size_mismatch");
    assert_code(plan_cut((8, 8), &selection, Context::Auto, 8, 0).unwrap_err(), "region_too_small");
    assert_code(plan_cut((8, 8), &selection, Context::Auto, 8, 16).unwrap_err(), "region_too_small");
    assert_code(Mask::new(8, 8, vec![255]).unwrap_err(), "region_size_mismatch");
    assert_code(crop(&rgb, &cut).unwrap_err(), "region_bad_channels");
    assert_code(crop(&wrong_size, &cut).unwrap_err(), "region_size_mismatch");
    assert_code(uncrop(&wrong_size, &cut).unwrap_err(), "region_size_mismatch");
    assert_code(match_colour(&rgba, &rgba, &selection, &selection).unwrap_err(), "region_too_small");
    assert_code(match_colour(&rgba, &rgb, &selection, &selection).unwrap_err(), "region_bad_channels");
    assert_code(untouched_outside(&rgba, &wrong_size, &selection).unwrap_err(), "region_size_mismatch");

    let weights = blend_weights(&selection, &AreaSettings::default());
    assert_code(stitch(&rgba, &rgb, &weights).unwrap_err(), "region_bad_channels");
    assert_code(stitch(&rgba, &wrong_size, &weights).unwrap_err(), "region_size_mismatch");
}

#[test]
fn context_padding_is_a_clipped_margin_in_source_pixels_only_for_selection_bounds() {
    use super::{RegionContext, RegionSettings};
    let canvas = (800, 600);
    let centre = mask(800, 600, |x, y| (240..320).contains(&x) && (230..270).contains(&y));
    let plan = |selection: &Mask, context, context_padding| {
        let settings = RegionSettings { context, context_padding, ..Default::default() };
        plan_cut(canvas, selection, (&settings).into(), 240, 8).unwrap()
    };
    let bounds = RegionContext::SelectionBounds;
    assert_eq!(plan(&centre, bounds, None), plan(&centre, bounds, Some(0)));
    assert_eq!(plan(&centre, bounds, Some(0)).rect, (240, 230, 80, 40));
    assert_eq!(plan(&centre, bounds, Some(20)), Cut { rect: (220, 210, 120, 80), target: (240, 160) });
    let corner = mask(800, 600, |x, y| x < 64 && y >= 560);
    assert_eq!(plan(&corner, bounds, Some(16)).rect, (0, 544, 80, 56));
    let opposite = mask(800, 600, |x, y| x >= 770 && y < 14);
    assert_eq!(plan(&opposite, bounds, Some(16)).rect, (754, 0, 46, 30));
    assert_eq!(plan(&corner, bounds, Some(2048)).rect, (0, 0, 800, 600));
    for context in [RegionContext::Auto, RegionContext::Whole] {
        assert_eq!(plan(&centre, context, Some(2048)), plan(&centre, context, None));
    }
}
