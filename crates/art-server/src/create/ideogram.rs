//! Ideogram 4 can synthesize a refusal as pixels rather than report an engine error.
//! These are binary ink-density fingerprints of the notice "Image blocked by
//! safety filter" in two observed renderings. Never infer a refusal from flat
//! colour alone, or extrapolate this layout to other sizes or model families.
use art_engine_api::Pixels;

const NOTICES: [[u128; 4]; 2] = [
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

pub(super) fn blocked(family: &str, image: &Pixels) -> bool {
    if family != "ideogram4" || (image.width, image.height) != (880, 1184)
        || !matches!(image.channels, 3 | 4) || !image.valid_layout()
    {
        return false;
    }
    let mut cells = [[0u8; 128]; 4];
    let mut ink = 0;
    for (index, pixel) in image.data.chunks_exact(image.channels as usize).enumerate() {
        if pixel.len() == 4 && pixel[3] != 255 {
            return false;
        }
        let (x, y) = (index % 880, index / 880);
        if (56..824).contains(&x) && (568..616).contains(&y) {
            if u16::from(pixel[0]) + u16::from(pixel[1]) + u16::from(pixel[2]) > 480 {
                cells[(y - 568) / 12][(x - 56) / 6] += 1;
                ink += 1;
            }
        } else if !pixel[..3].iter().all(|value| (85..=118).contains(value)) {
            return false;
        }
    }
    if !(9300..=10700).contains(&ink) {
        return false;
    }
    // A glyph edge can move a few cells across the 25-of-72 threshold.
    let hash = cells.map(|row| row.into_iter().fold(0u128, |bits, n| (bits << 1) | u128::from(n >= 25)));
    NOTICES.iter().any(|notice| {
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
        for notice in NOTICES {
            paint(&mut image, notice.map(u128::reverse_bits));
            assert!(!blocked("ideogram4", &image));
            paint(&mut image, notice);
            assert!(blocked("ideogram4", &image));
            assert!(!blocked("ideogram4-6", &image));
        }
        image.data[0] = 240;
        assert!(!blocked("ideogram4", &image));
    }
}
