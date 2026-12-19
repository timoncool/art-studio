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
    /// The driver reports the card's free memory now (NVML); else `free` is only what the card is counted as,
    /// and nothing measures a peak or what other programs hold on it.
    pub(crate) live: bool,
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

    /// What the driver counts this process holding on the card it computes on; None where it does not say.
    fn process_held(&self) -> Option<u64> {
        None
    }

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
                cards.extend(card_without_nvml(hw::adapter().as_ref(), total_ram, free_ram));
            }
        }
        Machine { cards, total_ram, free_ram }
    }

    fn process_held(&self) -> Option<u64> {
        hw::process_vram()
    }
}

/// An adapter with less memory of its own than this is integrated graphics: its own memory is a small window
/// and it computes in the computer's memory (decision 86).
pub(crate) const INTEGRATED_BELOW: u64 = 2 << 30;

/// The card of an adapter the NVIDIA driver does not list. Integrated graphics computes in the computer's
/// memory, and Windows lends such a card up to half of it; a discrete card counts its own memory. An adapter
/// whose own memory the system does not tell gives no card to budget.
pub(crate) fn card_without_nvml(adapter: Option<&hw::Adapter>, total_ram: u64, free_ram: u64) -> Option<CardNow> {
    let adapter = adapter?;
    let dedicated = adapter.dedicated?;
    let name = adapter.name.clone();
    if dedicated < INTEGRATED_BELOW {
        let total = total_ram / 2;
        return Some(CardNow { index: 0, name, total, free: total.min(free_ram), shared: true, live: false });
    }
    Some(CardNow { index: 0, name, total: dedicated, free: dedicated, shared: false, live: false })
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

    fn process_held(&self) -> Option<u64> {
        self.inner.process_held()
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

/// A live discrete card already excludes desktop allocations. Do not reserve that
/// portion twice. Keep the engine peak margin, and honour any explicit user reserve.
pub(crate) fn effective_reserve(card: Option<&CardNow>, freeable: u64, rules: &Rules) -> u64 {
    let Some(card) = card.filter(|c| c.live && !c.shared && rules.automatic_reserve && rules.limit_bytes.is_none()) else {
        return rules.reserve_bytes;
    };
    let occupied = card.total.saturating_sub(card.free.saturating_add(freeable));
    rules.reserve_bytes.saturating_sub(occupied.min(1536 << 20))
}

/// `min(total - reserve, free + freeable - reserve)` for the card: what other programs hold is never counted
/// as ours, and what the program frees is never counted past the card's size. A card that shares the
/// computer's memory also leaves 4 GiB of it free, and so does the budget of the computer's memory then.
/// `vram_bytes` is `None` where there is no card to budget.
pub(crate) fn budget_of(card: Option<&CardNow>, free_ram: u64, freeable: u64, rules: &Rules) -> MemoryBudget {
    let Some(card) = card else { return MemoryBudget { vram_bytes: None, ram_bytes: free_ram } };
    // Reclaim our model on the physical card first. Capping before reclaiming
    // loses the portion of other programs' allocations above the virtual cap.
    let available = card.free.saturating_add(freeable).min(card.total);
    let card = limited(&CardNow { free: available, ..card.clone() }, rules);
    let whole = card.total.saturating_sub(rules.reserve_bytes);
    let now = card.free.saturating_sub(effective_reserve(Some(&card), 0, rules));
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

/// The memory of the first card in use now, by every program; None where there is no card or its driver does
/// not report it.
pub(crate) fn card_used(machine: &Machine) -> Option<u64> {
    machine.cards.first().filter(|card| card.live).map(|card| card.total.saturating_sub(card.free))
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

/// `card_for_fit` as every caller judges it: a card that shares the computer's memory counts only once an
/// engine build computes on a card (the Vulkan build on integrated graphics); for a build on the processor
/// it is no card.
pub(crate) fn card_judged(mut machine: Machine, rules: &Rules, any_on_a_card: bool) -> u64 {
    if !any_on_a_card {
        machine.cards.retain(|card| !card.shared);
    }
    card_for_fit(&machine, rules)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::rules::Mode;

    const GIB: u64 = 1 << 30;

    fn card(total: u64, free: u64) -> CardNow {
        CardNow { index: 0, name: "card".into(), total: total * GIB, free: free * GIB, shared: false, live: true }
    }

    #[test]
    fn an_adapter_without_nvml_is_integrated_only_when_its_own_memory_is_small() {
        let adapter = |dedicated: Option<u64>| hw::Adapter { name: "adapter".into(), dedicated };
        let integrated = card_without_nvml(Some(&adapter(Some(128 << 20))), 32 * GIB, 20 * GIB).unwrap();
        assert!(integrated.shared && !integrated.live);
        assert_eq!((integrated.total, integrated.free), (16 * GIB, 16 * GIB), "half of the computer's memory");
        let discrete = card_without_nvml(Some(&adapter(Some(24 * GIB))), 16 * GIB, 10 * GIB).unwrap();
        assert!(!discrete.shared && !discrete.live);
        assert_eq!(discrete.total, 24 * GIB, "a 24 GB card on a 16 GB computer counts its own memory");
        assert_eq!(budget_of(Some(&discrete), 10 * GIB, 0, &Rules::default()), MemoryBudget { vram_bytes: Some(22 * GIB), ram_bytes: 10 * GIB }, "no 4 GiB of the computer's memory kept for it");
        let small = card_without_nvml(Some(&adapter(Some(8 * GIB))), 64 * GIB, 60 * GIB).unwrap();
        assert_eq!(budget_of(Some(&small), 60 * GIB, 0, &Rules::default()).vram_bytes, Some(6 * GIB), "an 8 GB card is not budgeted the computer's 30 GB");
        assert_eq!(card_without_nvml(Some(&adapter(None)), 32 * GIB, 20 * GIB), None, "unknown memory: no card budget");
        assert_eq!(card_without_nvml(None, 32 * GIB, 20 * GIB), None);
        let machine = Machine { cards: vec![discrete], total_ram: 16 * GIB, free_ram: 10 * GIB };
        assert_eq!(card_used(&machine), None, "nothing measures what such a card holds");
        assert_eq!(card_used(&Machine { cards: vec![card(24, 20)], ..Machine::default() }), Some(4 * GIB));
    }

    fn vram(total: u64, free: u64, freeable: u64) -> Option<u64> {
        budget_of(Some(&card(total, free)), GIB, freeable * GIB, &Rules::default()).vram_bytes.map(|bytes| bytes / GIB)
    }

    #[test]
    fn the_card_keeps_its_reserve() {
        assert_eq!(vram(24, 10, 0), Some(9));
        let gpu = CardNow { free: 21603 << 20, ..card(24, 24) };
        let budget = |rules: Rules| budget_of(Some(&gpu), 32 * GIB, 0, &rules).vram_bytes.unwrap();
        assert_eq!(budget(Rules::default()), (21603 - 512) << 20);
        let chosen = super::super::rules::of(&serde_json::json!({"vram_reserve_mb": "2048"}));
        assert_eq!(budget(chosen), (21603 - 2048) << 20);
        assert_eq!(vram(24, 1, 0), Some(0));
    }

    #[test]
    fn what_the_program_frees_counts_but_not_past_the_card() {
        assert_eq!(vram(24, 1, 6), Some(6));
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
    fn reclaiming_our_model_does_not_erase_other_allocations_above_the_cap() {
        let rules = Rules { limit_bytes: Some(8 * GIB), ..Rules::default() };
        let budget = |ours: u64| budget_of(Some(&card(24, 8)), GIB, ours * GIB, &rules).vram_bytes;
        assert_eq!(budget(12), Some(2 * GIB)); // 8 cap - 4 external - 2 reserve
        assert_eq!(budget(10), Some(0));
        assert_eq!(budget(16), Some(6 * GIB));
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


    #[test]
    fn a_shared_card_is_judged_only_where_an_engine_computes_on_a_card() {
        let shared = CardNow { shared: true, live: false, ..card(16, 16) };
        let machine = Machine { cards: vec![shared], total_ram: 32 * GIB, free_ram: 12 * GIB };
        assert_eq!(card_judged(machine.clone(), &Rules::default(), true), 8 * GIB, "12 free less 4, below the card's 16");
        assert_eq!(card_judged(machine, &Rules::default(), false), 0, "a build on the processor has no card");
    }
}
