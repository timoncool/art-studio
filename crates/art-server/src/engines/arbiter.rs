//! How much memory a model may take on this computer now.

use art_engine_api::{BackendId, EngineManifest, MemoryBudget};

use super::hw;

const GIB: u64 = 1 << 30;

/// Left free on the card: 1.5 GiB for the screen and other programs, 0.5 GiB for the engine's peaks.
pub(crate) const CARD_RESERVE: u64 = 2 * GIB;

/// The card as the driver reports it now; `freeable` is what the program itself holds on it and gives back
/// before a load.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Card {
    pub(crate) total: u64,
    pub(crate) free: u64,
    pub(crate) freeable: u64,
}

/// `min(total - reserve, free + freeable - reserve)`: what other programs hold is never counted as ours, and
/// what the program frees is never counted past the card's size. `None` where there is no card to budget.
pub(crate) fn budget_of(card: Option<Card>, free_ram: u64) -> MemoryBudget {
    let vram_bytes = card.map(|card| {
        let whole = card.total.saturating_sub(CARD_RESERVE);
        let now = card.free.saturating_add(card.freeable).saturating_sub(CARD_RESERVE);
        whole.min(now)
    });
    MemoryBudget { vram_bytes, ram_bytes: free_ram }
}

fn computes_on_a_card(manifest: &EngineManifest) -> bool {
    manifest
        .usable_backend()
        .is_some_and(|backend| matches!(backend.id, BackendId::Cuda13 | BackendId::Cuda12 | BackendId::Vulkan | BackendId::Metal))
}

/// The budget of an engine on this computer now.
pub(crate) fn budget(manifest: &EngineManifest, freeable: u64) -> MemoryBudget {
    let now = hw::snapshot();
    let card = (computes_on_a_card(manifest) && now.total_vram > 0).then_some(Card { total: now.total_vram, free: now.free_vram, freeable });
    budget_of(card, now.total_ram.saturating_sub(now.used_ram))
}

/// The card's memory in use now, by every program; 0 where there is no card.
pub(crate) fn card_used() -> u64 {
    let now = hw::snapshot();
    now.total_vram.saturating_sub(now.free_vram)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vram(total: u64, free: u64, freeable: u64) -> Option<u64> {
        budget_of(Some(Card { total: total * GIB, free: free * GIB, freeable: freeable * GIB }), GIB).vram_bytes.map(|bytes| bytes / GIB)
    }

    #[test]
    fn the_card_keeps_its_reserve() {
        assert_eq!(vram(24, 10, 0), Some(8));
        assert_eq!(vram(24, 1, 0), Some(0));
    }

    #[test]
    fn what_the_program_frees_counts_but_not_past_the_card() {
        assert_eq!(vram(24, 1, 6), Some(5));
        assert_eq!(vram(8, 7, 6), Some(6));
    }

    #[test]
    fn no_card_is_no_card_budget() {
        assert_eq!(budget_of(None, 3 * GIB), MemoryBudget { vram_bytes: None, ram_bytes: 3 * GIB });
    }
}
