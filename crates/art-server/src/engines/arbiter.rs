//! How much memory a model may take on this computer now.

use art_engine_api::{BackendId, EngineManifest, MemoryBudget};
use serde::Serialize;

use super::hw;
use super::rules::{Rules, SHARED_RAM_RESERVE};

/// A card as the driver reports it now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct CardNow {
    pub(crate) index: u32,
    pub(crate) name: String,
    pub(crate) total: u64,
    pub(crate) free: u64,
    /// The card has no memory of its own: what it takes is taken from the computer's memory.
    pub(crate) shared: bool,
}

/// The cards and the memory of the computer at one moment. The first card is the one the engines compute on.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Machine {
    pub(crate) cards: Vec<CardNow>,
    pub(crate) total_ram: u64,
    pub(crate) free_ram: u64,
}

/// Where the numbers of the machine come from: the drivers, or a test's list of cards.
pub(crate) trait Probe: Send + Sync {
    /// `on_card` is false for an engine that computes on the processor: it has no card to budget.
    fn now(&self, on_card: bool) -> Machine;

    /// Milliseconds on the clock the steps of a run are timed by, from any fixed moment.
    fn clock_ms(&self) -> f64 {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.0
    }
}

pub(crate) struct Drivers;

impl Probe for Drivers {
    fn now(&self, on_card: bool) -> Machine {
        let snapshot = hw::snapshot();
        let (total_ram, free_ram) = (snapshot.total_ram, snapshot.total_ram.saturating_sub(snapshot.used_ram));
        let mut cards = Vec::new();
        if on_card {
            cards = hw::cards_now();
            if cards.is_empty() {
                // a card the NVIDIA driver does not list computes in the computer's memory; Windows lends such a
                // card up to half of it
                let total = total_ram / 2;
                cards.push(CardNow { index: 0, name: hw::display_adapter().unwrap_or_default(), total, free: total.min(free_ram), shared: true });
            }
        }
        Machine { cards, total_ram, free_ram }
    }
}

/// The card the engines of this process compute on, as `CUDA_VISIBLE_DEVICES` names it once the settings chose
/// one (`apply_gpu_choice`); None for the driver's first card. NVML lists every card whatever CUDA sees.
pub(crate) fn drawing_card_of(visible: Option<&str>) -> Option<u32> {
    visible?.trim().parse::<u32>().ok()
}

/// The machine with the card the engines compute on put first; the other cards follow in the driver's order.
pub(crate) struct DrawingFirst {
    pub(crate) inner: std::sync::Arc<dyn Probe>,
    pub(crate) card: Option<u32>,
}

impl Probe for DrawingFirst {
    fn now(&self, on_card: bool) -> Machine {
        let mut machine = self.inner.now(on_card);
        if let Some(at) = self.card.and_then(|index| machine.cards.iter().position(|card| card.index == index)) {
            let drawing = machine.cards.remove(at);
            machine.cards.insert(0, drawing);
        }
        machine
    }

    fn clock_ms(&self) -> f64 {
        self.inner.clock_ms()
    }
}

/// The card with the limit of the settings applied: a limited card counts as a smaller one whose other
/// programs hold what they hold on the real one.
pub(crate) fn limited(card: &CardNow, rules: &Rules) -> CardNow {
    let Some(limit) = rules.limit_bytes.filter(|limit| *limit < card.total) else { return card.clone() };
    let held = card.total.saturating_sub(card.free);
    CardNow { total: limit, free: limit.saturating_sub(held), ..card.clone() }
}

/// `min(total - reserve, free + freeable - reserve)` for the card: what other programs hold is never counted
/// as ours, and what the program frees is never counted past the card's size. A card that shares the
/// computer's memory also leaves 4 GiB of it free, and so does the budget of the computer's memory then.
/// `vram_bytes` is `None` where there is no card to budget.
pub(crate) fn budget_of(card: Option<&CardNow>, free_ram: u64, freeable: u64, rules: &Rules) -> MemoryBudget {
    let Some(card) = card else { return MemoryBudget { vram_bytes: None, ram_bytes: free_ram } };
    let card = limited(card, rules);
    let whole = card.total.saturating_sub(rules.reserve_bytes);
    let now = card.free.saturating_add(freeable).saturating_sub(rules.reserve_bytes);
    let vram = whole.min(now);
    if card.shared {
        let ram = free_ram.saturating_add(freeable).saturating_sub(SHARED_RAM_RESERVE);
        return MemoryBudget { vram_bytes: Some(vram.min(ram)), ram_bytes: ram };
    }
    MemoryBudget { vram_bytes: Some(vram), ram_bytes: free_ram }
}

pub(crate) fn computes_on_a_card(manifest: &EngineManifest) -> bool {
    manifest
        .usable_backend()
        .is_some_and(|backend| matches!(backend.id, BackendId::Cuda13 | BackendId::Cuda12 | BackendId::Vulkan | BackendId::Metal))
}

/// The memory of the first card in use now, by every program; 0 where there is no card.
pub(crate) fn card_used(machine: &Machine) -> u64 {
    machine.cards.first().map_or(0, |card| card.total.saturating_sub(card.free))
}

/// The whole memory of the card a model is judged against before it is installed: the card with the limit of
/// the settings; a card that shares the computer's memory counts for what is left after the 4 GiB it must
/// leave. 0 where there is no card.
pub(crate) fn card_for_fit(machine: &Machine, rules: &Rules) -> u64 {
    let Some(card) = machine.cards.first() else { return 0 };
    let card = limited(card, rules);
    if card.shared {
        card.total.min(machine.free_ram.saturating_sub(SHARED_RAM_RESERVE))
    } else {
        card.total
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::rules::Mode;

    const GIB: u64 = 1 << 30;

    fn card(total: u64, free: u64) -> CardNow {
        CardNow { index: 0, name: "card".into(), total: total * GIB, free: free * GIB, shared: false }
    }

    fn vram(total: u64, free: u64, freeable: u64) -> Option<u64> {
        budget_of(Some(&card(total, free)), GIB, freeable * GIB, &Rules::default()).vram_bytes.map(|bytes| bytes / GIB)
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
        assert_eq!(budget_of(None, 3 * GIB, 0, &Rules::default()), MemoryBudget { vram_bytes: None, ram_bytes: 3 * GIB });
    }

    #[test]
    fn the_reserve_of_the_settings_replaces_the_two_gigabytes() {
        let rules = Rules { reserve_bytes: 4 * GIB, ..Rules::default() };
        assert_eq!(budget_of(Some(&card(24, 24)), GIB, 0, &rules).vram_bytes, Some(20 * GIB));
    }

    #[test]
    fn a_limit_makes_the_card_a_smaller_one() {
        let rules = Rules { limit_bytes: Some(8 * GIB), mode: Mode::Auto, ..Rules::default() };
        assert_eq!(budget_of(Some(&card(24, 24)), GIB, 0, &rules).vram_bytes, Some(6 * GIB), "8 GB less the reserve");
        assert_eq!(budget_of(Some(&card(24, 21)), GIB, 0, &rules).vram_bytes, Some(3 * GIB), "what others hold is held on the small card too");
        assert_eq!(card_for_fit(&Machine { cards: vec![card(24, 24)], total_ram: 64 * GIB, free_ram: 32 * GIB }, &rules), 8 * GIB);
        let above = Rules { limit_bytes: Some(48 * GIB), ..Rules::default() };
        assert_eq!(budget_of(Some(&card(24, 24)), GIB, 0, &above).vram_bytes, Some(22 * GIB), "a limit above the card changes nothing");
    }

    #[test]
    fn a_card_that_shares_the_computer_s_memory_leaves_four_gigabytes_of_it() {
        let shared = CardNow { shared: true, ..card(16, 16) };
        let budget = budget_of(Some(&shared), 10 * GIB, 0, &Rules::default());
        assert_eq!(budget, MemoryBudget { vram_bytes: Some(6 * GIB), ram_bytes: 6 * GIB }, "10 free less 4, below the card's 16 less 2");
        let roomy = budget_of(Some(&shared), 40 * GIB, 0, &Rules::default());
        assert_eq!(roomy, MemoryBudget { vram_bytes: Some(14 * GIB), ram_bytes: 36 * GIB });
        let short = budget_of(Some(&shared), 3 * GIB, 0, &Rules::default());
        assert_eq!(short.vram_bytes, Some(0), "less than the reserve free: nothing to give");
        let machine = Machine { cards: vec![shared], total_ram: 32 * GIB, free_ram: 10 * GIB };
        assert_eq!(card_for_fit(&machine, &Rules::default()), 6 * GIB);
    }
}
