//! Ideogram 4 can synthesize a refusal as pixels rather than report an engine error.
//! These are binary ink-density fingerprints of the notice "Image blocked by
//! safety filter" in observed renderings at 880x1184 and 1024x1024. Never infer
//! a refusal from flat colour alone, or extrapolate this layout to other sizes
//! or model families.
use art_engine_api::Pixels;

const NOTICES_880: [[u128; 4]; 2] = [
    [
        0x080000018c00800c60000181003da000,
        0x1bf3bef1edeefffc6f43bdbdb43df7b8,
        0x1a5edee1edeef73c7dc3bdbd9c25b7a0,
        0x00001c00000000000180000018000000,
    ],
    [
        0x100000010800800c600001c1803cb000,
        0x13f7bde1effefffc6f43bdbdd63db7f8,
        0x12d7bde1edeef73c7dc3bdbddc35b7b0,
        0x00001c00000000000180000018000000,
    ],
];

const NOTICES_1024: [[u128; 4]; 1] = [[
    0x180000018c00c00c600001c1803db000,
    0x1bf3bff1effefffc7f63bdfdd63fbff8,
    0x1adfbff1efeefffc7dc3bdbddc37b7f0,
    0x00001c00000000000180000018000000,
]];

struct Layout {
    width: u32,
    height: u32,
    x0: u32,
    x1: u32,
    y0: u32,
    y1: u32,
    ink_min: u32,
    ink_max: u32,
    notices: &'static [[u128; 4]],
}

const LAYOUTS: [Layout; 2] = [
    Layout {
        width: 880,
        height: 1184,
        x0: 56,
        x1: 824,
        y0: 568,
        y1: 616,
        ink_min: 9300,
        ink_max: 10700,
        notices: &NOTICES_880,
    },
    Layout {
        width: 1024,
        height: 1024,
        x0: 64,
        x1: 960,
        y0: 486,
        y1: 538,
        ink_min: 12000,
        ink_max: 15500,
        notices: &NOTICES_1024,
    },
];

pub(super) fn blocked(family: &str, image: &Pixels) -> bool {
    if family != "ideogram4"
        || !matches!(image.channels, 3 | 4)
        || !image.valid_layout()
    {
        return false;
    }
    let Some(layout) = LAYOUTS
        .iter()
        .find(|layout| (layout.width, layout.height) == (image.width, image.height))
    else {
        return false;
    };
    let mut cells = [[0u8; 128]; 4];
    let mut ink = 0;
    for (index, pixel) in image.data.chunks_exact(image.channels as usize).enumerate() {
        if pixel.len() == 4 && pixel[3] != 255 {
            return false;
        }
        let (x, y) = ((index as u32) % layout.width, (index as u32) / layout.width);
        if (layout.x0..layout.x1).contains(&x) && (layout.y0..layout.y1).contains(&y) {
            if u16::from(pixel[0]) + u16::from(pixel[1]) + u16::from(pixel[2]) > 480 {
                let row = ((y - layout.y0) * 4 / (layout.y1 - layout.y0)) as usize;
                let col = ((x - layout.x0) * 128 / (layout.x1 - layout.x0)) as usize;
                cells[row][col] += 1;
                ink += 1;
            }
        } else if !pixel[..3].iter().all(|value| (85..=118).contains(value)) {
            return false;
        }
    }
    if !(layout.ink_min..=layout.ink_max).contains(&ink) {
        return false;
    }
    // A glyph edge can move a few cells across the threshold.
    let hash = cells.map(|row| row.into_iter().fold(0u128, |bits, n| (bits << 1) | u128::from(n >= 25)));
    layout.notices.iter().any(|notice| {
        hash.iter().zip(notice).map(|(a, b)| (a ^ b).count_ones()).sum::<u32>() <= 16
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Opt-in local acceptance against real, unmodified masters. No images in git.
    #[test]
    #[ignore = "requires a manifest of local masters"]
    fn ideogram_local_masters() {
        let path = std::env::var_os("ART_TEST_IDEOGRAM_MANIFEST").unwrap();
        let list = std::fs::read_to_string(path).unwrap();
        let mut counts = [0usize; 2];
        for line in list.lines() {
            let (expected, path) = line.split_once('\t').unwrap();
            let file = std::io::BufReader::new(std::fs::File::open(path).unwrap());
            let (pixels, _, _) = art_media::read_master(file, None).unwrap();
            let actual = blocked("ideogram4", &pixels);
            assert_eq!(actual, expected.parse::<bool>().unwrap(), "{path}");
            counts[actual as usize] += 1;
        }
        assert!(counts.iter().all(|n| *n > 0));
        println!("notice audit: {} negatives, {} positives", counts[0], counts[1]);
    }

    #[test]
    fn ideogram_notice_requires_both_lettering_and_background() {
        let mut image = Pixels::new(880, 1184, 3, vec![255; 880 * 1184 * 3]).unwrap();
        assert!(!blocked("ideogram4", &image));
        image.data.fill(101);
        assert!(!blocked("ideogram4", &image));

        // Synthetic cells with the same amount of ink but different arrangements.
        let paint = |image: &mut Pixels, bits: [u128; 4]| {
            for y in 0usize..48 {
                for x in 0usize..768 {
                    let marked = bits[y / 12] & (1u128 << (127 - x / 6)) != 0;
                    let bright = (y % 12) * 6 + x % 6 < if marked { 41 } else { 7 };
                    let start = ((568 + y) * 880 + 56 + x) * 3;
                    image.data[start..start + 3].fill(if bright { 230 } else { 101 });
                }
            }
        };
        for notice in NOTICES_880 {
            paint(&mut image, notice.map(u128::reverse_bits));
            assert!(!blocked("ideogram4", &image));
            paint(&mut image, notice);
            assert!(blocked("ideogram4", &image));
            assert!(!blocked("ideogram4-6", &image));
        }
        image.data[0] = 240;
        assert!(!blocked("ideogram4", &image));
    }

    #[test]
    fn ideogram_notice_is_recognized_at_1024() {
        let mut image = Pixels::new(1024, 1024, 3, vec![101; 1024 * 1024 * 3]).unwrap();
        assert!(!blocked("ideogram4", &image));
        for (index, notice) in NOTICES_1024.iter().enumerate() {
            let paint = |image: &mut Pixels, bits: [u128; 4]| {
                for (row, mask) in bits.into_iter().enumerate() {
                    for col in 0usize..128 {
                        let marked = mask & (1u128 << (127 - col)) != 0;
                        for y in 0usize..13 {
                            for x in 0usize..7 {
                                let bright = marked && (y * 7 + x) < 55;
                                let start = ((486 + row * 13 + y) * 1024 + 64 + col * 7 + x) * 3;
                                image.data[start..start + 3].fill(if bright { 230 } else { 101 });
                            }
                        }
                    }
                }
            };
            paint(&mut image, notice.map(u128::reverse_bits));
            assert!(!blocked("ideogram4", &image), "case {index} reversed");
            paint(&mut image, *notice);
            assert!(blocked("ideogram4", &image), "case {index}");
            assert!(!blocked("ideogram4-6", &image));
        }
        image.data[0] = 240;
        assert!(!blocked("ideogram4", &image));
    }
}
