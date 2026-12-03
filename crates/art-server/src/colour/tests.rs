use std::collections::HashSet;
use std::fmt::Write;

use art_engine_api::Pixels;

use super::{apply, parse_cube, Look, Sliders};

fn picture(width: u32, height: u32, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Pixels {
    let mut data = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height {
        for x in 0..width {
            data.extend(pixel(x, y));
        }
    }
    Pixels::new(width, height, 4, data).unwrap()
}

fn varied() -> Pixels {
    picture(96, 72, |x, y| {
        let block = (x / 12 * 53 + y / 9 * 71) % 160;
        let texture = (x * 13 + y * 19) % 47;
        [(block + texture) as u8, (block + 20 + x % 32) as u8, (block + 40 + y % 52) as u8, (x + y) as u8]
    })
}

fn edge() -> Pixels {
    picture(6, 3, |x, _| {
        let level = [64, 64, 96, 160, 192, 192][x as usize];
        [level, level, level, 213]
    })
}

fn adjust(source: &Pixels, sliders: Sliders) -> Pixels {
    apply(source, &Look { sliders, lut: None }, None).unwrap()
}

fn cube(size: usize, domain: &str, map: impl Fn([f32; 3]) -> [f32; 3]) -> String {
    let mut text = format!("# Test LUT\nTITLE \"Test #1\" # inline comment\nLUT_3D_SIZE {size}\n{domain}");
    for blue in 0..size {
        for green in 0..size {
            for red in 0..size {
                let [r, g, b] = map([red, green, blue].map(|index| index as f32 / (size - 1) as f32));
                writeln!(text, "{r} {g} {b}").unwrap();
            }
        }
    }
    text
}

#[test]
fn neutral_and_zero_lut_are_byte_exact() {
    let source = varied();
    assert!(Sliders::default().is_neutral());
    assert_eq!(apply(&source, &Look::default(), None).unwrap(), source);
    let old_sliders = serde_json::from_str(
        r#"{"lightness":0,"contrast":0,"highlights":0,"shadows":0,"saturation":0,"vibrance":0,"hue":0,"temperature":0,"tint":0,"clarity":0,"sharpness":0}"#,
    ).unwrap();
    assert_eq!(adjust(&source, old_sliders), source);
    let lut = parse_cube(&cube(2, "", |_| [1.0, 0.0, 0.0])).unwrap();
    assert_eq!(apply(&source, &Look { lut: Some((lut, 0.0)), ..Look::default() }, None).unwrap(), source);
}

#[test]
fn sliders_change_the_picture_independently() {
    let source = varied();
    let mut results = HashSet::new();
    for amount in [0.5, -0.5] {
        let signed = [
            ("lightness", Sliders { lightness: amount, ..Sliders::default() }),
            ("contrast", Sliders { contrast: amount, ..Sliders::default() }),
            ("highlights", Sliders { highlights: amount, ..Sliders::default() }),
            ("shadows", Sliders { shadows: amount, ..Sliders::default() }),
            ("saturation", Sliders { saturation: amount, ..Sliders::default() }),
            ("vibrance", Sliders { vibrance: amount, ..Sliders::default() }),
            ("hue", Sliders { hue: amount, ..Sliders::default() }),
            ("temperature", Sliders { temperature: amount, ..Sliders::default() }),
            ("tint", Sliders { tint: amount, ..Sliders::default() }),
            ("clarity", Sliders { clarity: amount, ..Sliders::default() }),
            ("texture", Sliders { texture: amount, ..Sliders::default() }),
            ("dehaze", Sliders { dehaze: amount, ..Sliders::default() }),
        ];
        for (name, sliders) in signed {
            let output = adjust(&source, sliders);
            assert_ne!(output.data, source.data, "{name} at {amount} did nothing");
            assert!(results.insert(output.data), "{name} at {amount} duplicates another setting");
        }
    }
    let output = adjust(&source, Sliders { sharpness: 0.5, ..Sliders::default() });
    assert_ne!(output.data, source.data);
    assert!(results.insert(output.data));
    let invalid = Look { sliders: Sliders { sharpness: -0.5, ..Sliders::default() }, lut: None };
    assert_eq!(apply(&source, &invalid, None).unwrap_err().code, "colour_bad_slider");
}

#[test]
fn grade_preserves_neutrals_and_wraps_hue() {
    let source = varied();
    let grey = adjust(&source, Sliders { saturation: -1.0, ..Sliders::default() });
    let (pixels, _) = grey.data.as_chunks::<4>();
    for pixel in pixels {
        let rgb = &pixel[..3];
        assert!(rgb.iter().max().unwrap() - rgb.iter().min().unwrap() <= 1);
    }
    let left = adjust(&source, Sliders { hue: -1.0, ..Sliders::default() });
    let right = adjust(&source, Sliders { hue: 1.0, ..Sliders::default() });
    assert!(left.data.iter().zip(right.data).all(|(&left, right)| left.abs_diff(right) <= 1));

    let source = picture(2, 1, |x, _| if x == 0 { [128, 128, 128, 87] } else { [0, 0, 0, 128] });
    let warm = adjust(&source, Sliders { temperature: 0.5, ..Sliders::default() });
    let grey = warm.pixel(0, 0);
    assert!(grey[0] > grey[2] && grey[1] > grey[2]);
    assert_eq!(warm.pixel(1, 0), source.pixel(1, 0));
}

#[test]
fn clarity_scales_its_band_and_can_soften_it() {
    let waves = |size| {
        picture(size, size, |x, y| {
            let u = (x as f32 + 0.5) / size as f32 * std::f32::consts::TAU;
            let v = (y as f32 + 0.5) / size as f32 * std::f32::consts::TAU;
            let level = (128.0 + 40.0 * (4.0 * u).cos() + 22.0 * (2.0 * v).cos()).round() as u8;
            [level, level, level, 191]
        })
    };
    let source = waves(512);
    let positive = Sliders { clarity: 0.5, ..Sliders::default() };
    let low = adjust(&source, positive);
    let high = adjust(&waves(2048), positive);
    let mut max_difference = 0;
    for y in 0..512 {
        for x in 0..512 {
            let mut sum = 0u16;
            for dy in 0..4 {
                for dx in 0..4 {
                    sum += u16::from(high.pixel(x * 4 + dx, y * 4 + dy)[0]);
                }
            }
            max_difference = max_difference.max(low.pixel(x, y)[0].abs_diff(((sum + 8) / 16) as u8));
        }
    }
    assert!(max_difference <= 4, "box-downsampled clarity differs by {max_difference} levels");
    let soft = adjust(&source, Sliders { clarity: -0.5, ..Sliders::default() });
    let contrast = |image: &Pixels| image.pixel(128, 128)[0].abs_diff(image.pixel(192, 128)[0]);
    assert!(contrast(&soft) < contrast(&source));
    assert!(contrast(&low) > contrast(&source));
}

#[test]
fn guided_bands_leave_flat_colours_and_preserve_edge_polarity() {
    let flat = picture(8, 8, |x, y| [64, 128, 192, (x + 8 * y) as u8]);
    let checker = picture(8, 8, |x, y| {
        let level = if (x + y) % 2 == 0 { 96 } else { 160 };
        [level, level, level, (x + 8 * y) as u8]
    });
    let step = edge();
    for amount in [-1.0, 1.0] {
        for sliders in [
            Sliders { clarity: amount, ..Sliders::default() },
            Sliders { texture: amount, ..Sliders::default() },
            Sliders { dehaze: amount, ..Sliders::default() },
        ] {
            assert_eq!(adjust(&flat, sliders), flat);
            let filtered_checker = adjust(&checker, sliders);
            assert_ne!(filtered_checker, checker);
            for y in 0..checker.height {
                for x in (0..checker.width).step_by(2) {
                    let left = filtered_checker.pixel(x, y)[0];
                    let right = filtered_checker.pixel(x + 1, y)[0];
                    assert_eq!(left < right, y % 2 == 0);
                    assert_ne!(left, right);
                }
            }
            let filtered_step = adjust(&step, sliders);
            assert_ne!(filtered_step, step);
            for x in 1..step.width {
                if step.pixel(x - 1, 1)[0] < step.pixel(x, 1)[0] {
                    assert!(filtered_step.pixel(x - 1, 1)[0] <= filtered_step.pixel(x, 1)[0]);
                }
            }
            for (source, filtered) in [(&checker, filtered_checker), (&step, filtered_step)] {
                let (input, _) = source.data.as_chunks::<4>();
                let (output, _) = filtered.data.as_chunks::<4>();
                for (original, actual) in input.iter().zip(output) {
                    assert_eq!(original[3], actual[3]);
                    assert!(original[0].abs_diff(actual[0]) <= 40);
                }
            }
        }
    }
}

#[test]
fn invalid_guided_amounts_are_refused() {
    let source = edge();
    for amount in [f32::NAN, f32::INFINITY, -1.01, 1.01] {
        for sliders in [
            Sliders { clarity: amount, ..Sliders::default() },
            Sliders { texture: amount, ..Sliders::default() },
            Sliders { dehaze: amount, ..Sliders::default() },
        ] {
            let look = Look { sliders, lut: None };
            assert_eq!(apply(&source, &look, None).unwrap_err().code, "colour_bad_slider");
        }
    }
}

#[test]
fn full_sharpness_does_not_invert_the_edge() {
    let source = edge();
    assert_eq!(adjust(&source, Sliders { sharpness: 0.0, ..Sliders::default() }), source);
    let full = adjust(&source, Sliders { sharpness: 1.0, ..Sliders::default() });
    for x in 0..source.width {
        let original = i16::from(source.pixel(x, 1)[0]);
        let left = i16::from(source.pixel(x.saturating_sub(1), 1)[0]);
        let right = i16::from(source.pixel((x + 1).min(source.width - 1), 1)[0]);
        let change = i16::from(full.pixel(x, 1)[0]) - original;
        assert!(change * (2 * original - left - right) >= 0, "inverted at column {x}");
    }
    assert!(full.pixel(2, 1)[0] < source.pixel(2, 1)[0]);
    assert!(full.pixel(3, 1)[0] > source.pixel(3, 1)[0]);
}

#[test]
fn applies_stages_in_order() {
    let source = edge();
    let grade = Sliders { lightness: 0.5, contrast: 0.5, ..Sliders::default() };
    let sharpen = Sliders { sharpness: 1.0, ..Sliders::default() };
    let expected = adjust(&adjust(&source, grade), sharpen);
    let reversed = adjust(&adjust(&source, sharpen), grade);
    assert_ne!(expected, reversed);
    assert_eq!(adjust(&source, Sliders { sharpness: 1.0, ..grade }), expected);

    let source = varied();
    let lut = parse_cube(&cube(2, "", |[r, g, b]| [b, 1.0 - r, g])).unwrap();
    let lut_only = Look { lut: Some((lut, 0.75)), ..Look::default() };
    let graded = adjust(&source, grade);
    let mapped = apply(&graded, &lut_only, None).unwrap();
    let clarified = adjust(&mapped, Sliders { clarity: 0.5, ..Sliders::default() });
    let texture = Sliders { texture: -0.6, ..Sliders::default() };
    let dehaze = Sliders { dehaze: 0.7, ..Sliders::default() };
    let textured = adjust(&clarified, texture);
    let dehazed = adjust(&textured, dehaze);
    assert_ne!(dehazed, adjust(&adjust(&clarified, dehaze), texture));
    let expected = adjust(&dehazed, sharpen);
    let look = Look { sliders: Sliders { clarity: 0.5, texture: -0.6, dehaze: 0.7, sharpness: 1.0, ..grade }, ..lut_only };
    assert_eq!(apply(&source, &look, None).unwrap(), expected);
}

#[test]
fn cube_identity_domains_and_intensity() {
    let source = varied();
    for size in [2, 17, 33] {
        let lut = parse_cube(&cube(size, "", |identity| identity)).unwrap();
        let output = apply(&source, &Look { lut: Some((lut, 1.0)), ..Look::default() }, None).unwrap();
        assert!(source.data.iter().zip(output.data).all(|(&source, output)| source.abs_diff(output) <= 1), "size {size}");
    }

    let source = picture(1, 1, |_, _| [100, 64, 200, 137]);
    let lut = parse_cube(&cube(2, "DOMAIN_MIN 0.25 0 0.5\nDOMAIN_MAX 0.75 0.5 1\n", |identity| identity)).unwrap();
    let output = apply(&source, &Look { lut: Some((lut, 1.0)), ..Look::default() }, None).unwrap();
    for (&actual, expected) in output.data.iter().zip([73, 128, 145, 137]) {
        assert!(actual.abs_diff(expected) <= 1);
    }
    let lut = parse_cube(&cube(2, "LUT_3D_INPUT_RANGE 0.25 0.75\n", |identity| identity)).unwrap();
    let output = apply(&source, &Look { lut: Some((lut, 0.5)), ..Look::default() }, None).unwrap();
    assert_eq!(output.data, [86, 32, 228, 137]);
}

#[test]
fn cube_errors_name_the_line() {
    let error = parse_cube("# header\nLUT_1D_SIZE 2\n").unwrap_err();
    assert_eq!(error.code, "lut_1d_unsupported");
    assert!(error.detail.starts_with("line 2:"));
    for (cube, line) in [
        ("LUT_3D_SIZE 2\n0 0 0\n", 2),
        ("LUT_3D_SIZE 2\n0 NaN 0\n", 2),
        ("LUT_3D_SIZE 257\n", 1),
        ("LUT_3D_SIZE 2\nDOMAIN_MIN 0 1 0\n", 2),
    ] {
        let error = parse_cube(cube).unwrap_err();
        assert_eq!(error.code, "lut_broken");
        assert!(error.detail.starts_with(&format!("line {line}:")), "{error}");
    }
}

#[test]
fn mask_blends_the_final_effect_without_touching_alpha() {
    let source = varied();
    let look = Look {
        sliders: Sliders { hue: 0.5, clarity: 0.5, texture: -0.5, dehaze: 0.5, sharpness: 0.5, ..Sliders::default() },
        lut: None,
    };
    let full = apply(&source, &look, None).unwrap();
    let mask: Vec<_> = [0, 128, 255].into_iter().cycle().take(source.data.len() / 4).collect();
    let masked = apply(&source, &look, Some(&mask)).unwrap();
    for (index, &coverage) in mask.iter().enumerate() {
        let offset = index * 4;
        let source = &source.data[offset..offset + 4];
        let full = &full.data[offset..offset + 4];
        let masked = &masked.data[offset..offset + 4];
        assert_eq!(full[3], source[3]);
        match coverage {
            0 => assert_eq!(masked, source),
            255 => assert_eq!(masked, full),
            _ => {
                for ((&original, &filtered), &actual) in source.iter().zip(full).zip(masked) {
                    let mix = f32::from(coverage) / 255.0;
                    assert_eq!(actual, (f32::from(original) * (1.0 - mix) + f32::from(filtered) * mix).round() as u8);
                }
            }
        }
    }
    assert_eq!(apply(&source, &look, Some(&[])).unwrap_err().code, "colour_bad_mask");
    let rgb = Pixels::filled(1, 1, 3, 0);
    assert_eq!(apply(&rgb, &look, None).unwrap_err().code, "colour_bad_channels");
}
