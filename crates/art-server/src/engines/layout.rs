//! Where the weights of a model lie when the card does not hold them all: the card first, then the computer's
//! memory, then a second card, then the disk. For full weights the small tensors stay on the card and as many
//! of the large ones as it holds; the rest are fed to it while the picture is computed.

use serde::Serialize;

use super::rules::Mode;

/// The room each place has for weights.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Places {
    /// The card's budget less the working memory of the run.
    pub(crate) card: u64,
    pub(crate) ram: u64,
    pub(crate) second_card: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Layout {
    pub(crate) card_bytes: u64,
    pub(crate) ram_bytes: u64,
    pub(crate) second_card_bytes: u64,
    pub(crate) disk_bytes: u64,
}

/// The mode the layout needs and is not allowed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Needs(pub(crate) Mode);

/// Spreads `weights` bytes in the order card, memory, second card, disk, as far as `mode` allows.
pub(crate) fn spread(weights: u64, places: Places, mode: Mode) -> Result<Layout, Needs> {
    let card_bytes = weights.min(places.card);
    let mut left = weights - card_bytes;
    if left == 0 {
        return Ok(Layout { card_bytes, ..Layout::default() });
    }
    if mode < Mode::Ram {
        return Err(Needs(Mode::Ram));
    }
    let ram_bytes = left.min(places.ram);
    left -= ram_bytes;
    let second_card_bytes = left.min(places.second_card);
    left -= second_card_bytes;
    if left > 0 && mode < Mode::Disk {
        return Err(Needs(Mode::Disk));
    }
    Ok(Layout { card_bytes, ram_bytes, second_card_bytes, disk_bytes: left })
}

/// A tensor at or below this size is a small one: norms, biases, embeddings of time and position.
pub(crate) const SMALL_TENSOR: u64 = 16 << 20;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct FullWeights {
    /// Every small tensor and the large ones that stay on the card.
    pub(crate) resident_bytes: u64,
    pub(crate) resident_tensors: usize,
    /// The large tensors that are brought to the card each time the computation reaches them.
    pub(crate) fed_bytes: u64,
    pub(crate) fed_tensors: usize,
    /// The largest tensor that is fed: the card keeps this much free for it.
    pub(crate) largest_fed: u64,
}

/// Lays full weights on a card of `card` bytes for weights: the small tensors first, then the large ones in
/// the order of the file while each still leaves room for the largest of those that follow. None when the
/// small tensors and one large one do not fit: then no layout computes the model on this card.
pub(crate) fn full_weights(tensors: &[u64], card: u64) -> Option<FullWeights> {
    let small: u64 = tensors.iter().filter(|bytes| **bytes <= SMALL_TENSOR).sum();
    let large: Vec<u64> = tensors.iter().copied().filter(|bytes| *bytes > SMALL_TENSOR).collect();
    let mut laid = FullWeights { resident_bytes: small, resident_tensors: tensors.len() - large.len(), ..FullWeights::default() };
    if small > card {
        return None;
    }
    for (at, bytes) in large.iter().enumerate() {
        let largest_after = large[at + 1..].iter().copied().max().unwrap_or(0);
        let fed_so_far = laid.largest_fed.max(largest_after);
        if laid.fed_tensors == 0 && laid.resident_bytes + bytes + fed_so_far <= card {
            laid.resident_bytes += bytes;
            laid.resident_tensors += 1;
        } else {
            laid.fed_bytes += bytes;
            laid.fed_tensors += 1;
            laid.largest_fed = laid.largest_fed.max(*bytes);
        }
    }
    (laid.resident_bytes + laid.largest_fed <= card).then_some(laid)
}

/// The sizes of the tensors of a safetensors header, in the order of the file.
pub(crate) fn tensor_sizes(header: &serde_json::Map<String, serde_json::Value>) -> Vec<u64> {
    let mut spans: Vec<(u64, u64)> = header
        .iter()
        .filter(|(name, _)| name.as_str() != "__metadata__")
        .filter_map(|(_, tensor)| {
            let offsets = tensor.get("data_offsets")?.as_array()?;
            Some((offsets.first()?.as_u64()?, offsets.get(1)?.as_u64()?))
        })
        .collect();
    spans.sort_unstable();
    spans.into_iter().map(|(from, to)| to.saturating_sub(from)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;
    const MIB: u64 = 1 << 20;

    #[test]
    fn weights_go_to_the_card_then_the_memory_then_the_second_card_then_the_disk() {
        let places = Places { card: 6 * GIB, ram: 4 * GIB, second_card: 3 * GIB };
        assert_eq!(spread(5 * GIB, places, Mode::Auto), Ok(Layout { card_bytes: 5 * GIB, ..Layout::default() }));
        assert_eq!(spread(9 * GIB, places, Mode::Ram), Ok(Layout { card_bytes: 6 * GIB, ram_bytes: 3 * GIB, ..Layout::default() }));
        assert_eq!(spread(12 * GIB, places, Mode::Ram), Ok(Layout { card_bytes: 6 * GIB, ram_bytes: 4 * GIB, second_card_bytes: 2 * GIB, disk_bytes: 0 }));
        let all = spread(16 * GIB, places, Mode::Disk).unwrap();
        assert_eq!(all, Layout { card_bytes: 6 * GIB, ram_bytes: 4 * GIB, second_card_bytes: 3 * GIB, disk_bytes: 3 * GIB });
    }

    #[test]
    fn a_layout_past_the_mode_names_the_mode_it_needs() {
        let places = Places { card: 6 * GIB, ram: 4 * GIB, second_card: 0 };
        assert_eq!(spread(9 * GIB, places, Mode::Auto), Err(Needs(Mode::Ram)), "nothing leaves the card by itself");
        assert_eq!(spread(12 * GIB, places, Mode::Ram), Err(Needs(Mode::Disk)));
    }

    #[test]
    fn full_weights_keep_the_small_tensors_and_as_many_large_ones_as_the_card_holds() {
        // 24 blocks of 900 MiB with their norms: 21.1 GiB of full weights
        let tensors: Vec<u64> = (0..24).flat_map(|_| [900 * MIB, 2 * MIB]).collect();
        let laid = full_weights(&tensors, 6 * GIB).unwrap();
        assert_eq!(laid.resident_tensors, 24 + 5, "every norm and five blocks: 4.5 GiB and room for the block being fed");
        assert_eq!(laid.resident_bytes, 24 * 2 * MIB + 5 * 900 * MIB);
        assert_eq!((laid.fed_tensors, laid.fed_bytes, laid.largest_fed), (19, 19 * 900 * MIB, 900 * MIB));
        assert!(laid.resident_bytes + laid.largest_fed <= 6 * GIB);
        let whole = full_weights(&tensors, 24 * GIB).unwrap();
        assert_eq!((whole.fed_tensors, whole.resident_tensors), (0, 48));
    }

    #[test]
    fn a_card_that_does_not_hold_one_large_tensor_has_no_layout() {
        assert_eq!(full_weights(&[900 * MIB, 2 * MIB], 512 * MIB), None);
        assert_eq!(full_weights(&[8 * MIB; 100], 512 * MIB), None, "the small tensors alone are 800 MiB");
    }

    #[test]
    fn the_tensors_of_a_header_are_sized_in_the_order_of_the_file() {
        let header = serde_json::json!({
            "__metadata__": { "format": "pt" },
            "blocks.1.weight": { "dtype": "F16", "shape": [4, 4], "data_offsets": [40, 1040] },
            "blocks.0.norm": { "dtype": "F16", "shape": [4], "data_offsets": [0, 40] },
        });
        assert_eq!(tensor_sizes(header.as_object().unwrap()), [40, 1000]);
    }
}
