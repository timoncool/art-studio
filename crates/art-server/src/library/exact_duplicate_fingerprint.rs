//! Fingerprints decoded library rasters for exact duplicate grouping.

const DIGEST_DOMAIN: &[u8] = b"art-studio/exact-duplicate/rgba8/v1\0";
const MAX_DIMENSION: u32 = 16_384;

/// Hashes tightly packed, top-down RGBA8 without reading encoded bytes or metadata.
/// Every channel participates, including RGB in fully transparent pixels.
pub(crate) fn exact_duplicate_fingerprint(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
    fingerprint_samples(width, height, 4, rgba)
}

/// Normalizes grayscale and RGB to opaque RGBA while hashing small batches.
pub(super) fn fingerprint_samples(
    width: u32,
    height: u32,
    channels: u8,
    samples: &[u8],
) -> Option<String> {
    if !matches!(channels, 1 | 3 | 4) {
        return None;
    }
    if !(1..=MAX_DIMENSION).contains(&width) || !(1..=MAX_DIMENSION).contains(&height) {
        return None;
    }
    let expected = usize::try_from(width)
        .ok()?
        .checked_mul(usize::try_from(height).ok()?)?
        .checked_mul(usize::from(channels))?;
    if samples.len() != expected {
        return None;
    }

    let mut hasher = blake3::Hasher::new();
    hasher.update(DIGEST_DOMAIN);
    hasher.update(&width.to_le_bytes());
    hasher.update(&height.to_le_bytes());
    if channels == 4 {
        hasher.update(samples);
    } else {
        hash_opaque_rgba(&mut hasher, channels, samples);
    }
    Some(hasher.finalize().to_hex().to_string())
}

fn hash_opaque_rgba(hasher: &mut blake3::Hasher, channels: u8, samples: &[u8]) {
    let channels = usize::from(channels);
    let mut rgba = [255; 4096];
    for batch in samples.chunks(rgba.len() / 4 * channels) {
        for (source, target) in batch.chunks_exact(channels).zip(rgba.as_chunks_mut::<4>().0) {
            match source {
                [gray] => target[..3].fill(*gray),
                rgb => target[..3].copy_from_slice(rgb),
            }
        }
        hasher.update(&rgba[..batch.len() / channels * 4]);
    }
}

/// Accept only canonical lowercase BLAKE3 digests from app-written sidecars.
pub(super) fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_decoded_rgba_produces_the_same_digest() {
        let rgba = [0, 1, 2, 255, 5, 6, 7, 255];
        let copied = rgba.to_vec();
        let fingerprint = exact_duplicate_fingerprint(2, 1, &rgba).unwrap();
        assert_eq!(fingerprint.len(), 64);
        assert_eq!(
            exact_duplicate_fingerprint(2, 1, &copied),
            Some(fingerprint)
        );
    }

    #[test]
    fn dimensions_and_every_channel_contribute_to_the_digest() {
        let rgba = [0, 1, 2, 0, 5, 6, 7, 255];
        let fingerprint = exact_duplicate_fingerprint(2, 1, &rgba).unwrap();
        assert_ne!(
            exact_duplicate_fingerprint(1, 2, &rgba).unwrap(),
            fingerprint
        );
        for channel in 0..4 {
            let mut changed = rgba;
            changed[channel] += 1;
            assert_ne!(
                exact_duplicate_fingerprint(2, 1, &changed).unwrap(),
                fingerprint
            );
        }
    }

    #[test]
    fn rejects_invalid_dimensions_and_nonexact_buffer_lengths() {
        assert_eq!(exact_duplicate_fingerprint(0, 1, &[]), None);
        assert_eq!(exact_duplicate_fingerprint(1, 0, &[]), None);
        assert_eq!(exact_duplicate_fingerprint(MAX_DIMENSION + 1, 1, &[]), None);
        assert_eq!(exact_duplicate_fingerprint(1, u32::MAX, &[]), None);
        assert_eq!(exact_duplicate_fingerprint(1, 1, &[0; 3]), None);
        assert_eq!(exact_duplicate_fingerprint(1, 1, &[0; 5]), None);
    }

    #[test]
    fn grayscale_and_rgb_normalize_to_opaque_rgba_across_batches() {
        let gray = vec![123; 1025];
        let rgb = [123, 123, 123].repeat(1025);
        let rgba = [123, 123, 123, 255].repeat(1025);
        let expected = exact_duplicate_fingerprint(1025, 1, &rgba);
        assert!(expected.is_some());
        assert_eq!(fingerprint_samples(1025, 1, 1, &gray), expected);
        assert_eq!(fingerprint_samples(1025, 1, 3, &rgb), expected);
    }
}
