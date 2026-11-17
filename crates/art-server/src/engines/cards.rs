//! Which card a task goes to on a computer with several: the one that already holds its model, and the text
//! encoder and the helper models to a card that is free.

use serde::Serialize;

use super::arbiter::{self, CardNow};
use super::rules::Rules;

/// A model the program holds on a card now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Holding {
    pub(crate) card: u32,
    pub(crate) set: String,
    pub(crate) bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Placement {
    /// The card the model draws on.
    pub(crate) model_card: u32,
    /// The card the text encoder and the helper models go to: another one when it has room, else the same.
    pub(crate) helpers_card: u32,
    /// `holds_model`, `most_room` or `only_card`.
    pub(crate) reason: &'static str,
}

fn room(card: &CardNow, held: u64, rules: &Rules) -> u64 {
    arbiter::budget_of(Some(card), u64::MAX, held, rules).vram_bytes.unwrap_or(0)
}

/// Where the model `set` and its helpers of `helpers_bytes` go. A card with memory of its own goes before one
/// that shares the computer's; among equals the one with the most room. None without a card.
pub(crate) fn place<'a>(cards: &'a [CardNow], held: &[Holding], set: &str, helpers_bytes: u64, rules: &Rules) -> Option<Placement> {
    let ours = |card: &CardNow| held.iter().filter(|holding| holding.card == card.index).map(|holding| holding.bytes).sum::<u64>();
    let by_room = |candidates: &[&'a CardNow]| -> Option<&'a CardNow> {
        candidates.iter().copied().max_by_key(|card| (!card.shared, room(card, ours(card), rules), std::cmp::Reverse(card.index)))
    };
    let all: Vec<&CardNow> = cards.iter().collect();
    let holder = held.iter().find(|holding| holding.set == set).and_then(|holding| cards.iter().find(|card| card.index == holding.card));
    let (model, reason) = match holder {
        Some(card) => (card, "holds_model"),
        None if cards.len() == 1 => (&cards[0], "only_card"),
        None => (by_room(&all)?, "most_room"),
    };
    let others: Vec<&CardNow> = cards.iter().filter(|card| card.index != model.index).filter(|card| room(card, ours(card), rules) >= helpers_bytes).collect();
    let helpers = by_room(&others).unwrap_or(model);
    Some(Placement { model_card: model.index, helpers_card: helpers.index, reason })
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    fn card(index: u32, total: u64, free: u64) -> CardNow {
        CardNow { index, name: format!("card {index}"), total: total * GIB, free: free * GIB, shared: false, live: true }
    }

    fn placed(cards: &[CardNow], held: &[Holding], set: &str) -> (u32, u32, &'static str) {
        let placement = place(cards, held, set, 4 * GIB, &Rules::default()).unwrap();
        (placement.model_card, placement.helpers_card, placement.reason)
    }

    #[test]
    fn a_task_goes_to_the_card_that_holds_its_model_and_the_helpers_to_the_free_one() {
        let cards = [card(0, 24, 20), card(1, 12, 2)];
        let held = [Holding { card: 1, set: "klein".into(), bytes: 9 * GIB }];
        assert_eq!(placed(&cards, &held, "klein"), (1, 0, "holds_model"), "the smaller card holds it: no reload on the larger");
    }

    #[test]
    fn a_model_nobody_holds_goes_to_the_card_with_the_most_room() {
        let cards = [card(0, 12, 11), card(1, 24, 23)];
        assert_eq!(placed(&cards, &[], "krea"), (1, 0, "most_room"));
        let busy = [card(0, 12, 11), card(1, 24, 6)];
        assert_eq!(placed(&busy, &[], "krea"), (0, 1, "most_room"), "another program fills the large card");
    }

    #[test]
    fn what_the_program_itself_holds_on_a_card_counts_as_room() {
        let cards = [card(0, 24, 4), card(1, 12, 11)];
        let held = [Holding { card: 0, set: "other".into(), bytes: 18 * GIB }];
        assert_eq!(placed(&cards, &held, "krea").0, 0, "the other model leaves the large card before the load");
    }

    #[test]
    fn helpers_stay_with_the_model_when_no_other_card_has_room() {
        let cards = [card(0, 24, 23), card(1, 6, 3)];
        assert_eq!(placed(&cards, &[], "krea"), (0, 0, "most_room"), "3 GB free less the reserve is not 4 GB");
        assert_eq!(placed(&[card(0, 24, 23)], &[], "krea"), (0, 0, "only_card"));
    }

    #[test]
    fn a_card_with_its_own_memory_goes_before_one_that_shares_the_computer_s() {
        let shared = CardNow { shared: true, ..card(0, 32, 32) };
        assert_eq!(placed(&[shared, card(1, 8, 7)], &[], "krea").0, 1);
    }

    #[test]
    fn no_card_is_no_placement() {
        assert_eq!(place(&[], &[], "krea", 0, &Rules::default()), None);
    }
}
