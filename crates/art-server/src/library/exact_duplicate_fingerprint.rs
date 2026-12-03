//! Fingerprints decoded library rasters for exact duplicate grouping.

const DIGEST_DOMAIN: &[u8] = b"art-studio/exact-duplicate/rgba8/v1\0";
const MAX_DIMENSION: u32 = 16_384;

/// Hashes tightly packed, top-down RGBA8 without reading encoded bytes or metadata.
/// Every channel participates, including RGB in fully transparent pixels.
pub(crate) fn exact_duplicate_fingerprint(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
    if !(1..=MAX_DIMENSION).contains(&width) || !(1..=MAX_DIMENSION).contains(&height) {
        return None;
    }
    let expected = usize::try_from(width)
        .ok()?
        .checked_mul(usize::try_from(height).ok()?)?
        .checked_mul(4)?;
    if rgba.len() != expected {
        return None;
    }

    let mut hasher = blake3::Hasher::new();
    hasher.update(DIGEST_DOMAIN);
    hasher.update(&width.to_le_bytes());
    hasher.update(&height.to_le_bytes());
    hasher.update(rgba);
    Some(hasher.finalize().to_hex().to_string())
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
}
