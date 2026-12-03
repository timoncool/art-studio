//! Local similarity for near-duplicate prompt templates. The text used for grouping stays exact.

use std::collections::HashMap;

type Trigram = [u32; 3];

// Unicode scalar values end at U+10FFFF. These markers cannot occur in user text.
const START: u32 = 0x11_0000;
const END: u32 = 0x11_0001;
pub(crate) const MAX_PROMPT_SIMILARITY_SCORE: u16 = 10_000;

pub(crate) struct PromptSimilarity {
    anchor: HashMap<Trigram, usize>,
    anchor_len: usize,
}

impl PromptSimilarity {
    pub(crate) fn new(prompt: &str) -> Self {
        let mut anchor = HashMap::new();
        let mut anchor_len = 0;
        for trigram in trigrams(prompt) {
            *anchor.entry(trigram).or_default() += 1;
            anchor_len += 1;
        }
        Self { anchor, anchor_len }
    }

    /// Returns the floored Dice similarity in basis points. Blank prompts score zero.
    pub(crate) fn score(&self, candidate: &str) -> u16 {
        if self.anchor_len == 0 {
            return 0;
        }
        let mut matched = HashMap::<Trigram, usize>::new();
        let mut overlap = 0;
        let mut candidate_len = 0;
        for trigram in trigrams(candidate) {
            candidate_len += 1;
            if let Some(&available) = self.anchor.get(&trigram) {
                let count = matched.entry(trigram).or_default();
                if *count < available {
                    *count += 1;
                    overlap += 1;
                }
            }
        }
        dice_score(overlap, self.anchor_len, candidate_len)
    }
}

fn trigrams(text: &str) -> impl Iterator<Item = Trigram> + '_ {
    let chars = text
        .split_whitespace()
        .enumerate()
        .flat_map(|(index, word)| {
            (index != 0)
                .then_some(' ')
                .into_iter()
                .chain(word.chars().flat_map(char::to_lowercase))
        });
    let mut scalars = chars.map(u32::from).chain(std::iter::once(END));
    let mut left = START;
    let mut middle = scalars.next().expect("trigrams always have an end marker");
    scalars.map(move |right| {
        let trigram = [left, middle, right];
        left = middle;
        middle = right;
        trigram
    })
}

fn dice_score(overlap: usize, anchor_len: usize, candidate_len: usize) -> u16 {
    let total = anchor_len as u128 + candidate_len as u128;
    // Multiset intersection is bounded by both input lengths. Widen before summing or scaling.
    (2 * u128::from(MAX_PROMPT_SIMILARITY_SCORE) * overlap as u128 / total) as u16
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_the_template_change_above_unrelated_text() {
        let anchor = PromptSimilarity::new("soft golden light over red fox in snow");
        assert_eq!(
            anchor.score("soft golden light over blue fox in snow"),
            8_571
        );
        assert_eq!(anchor.score("industrial harbor at noon"), 0);
    }

    #[test]
    fn compares_unicode_scalars_and_reserves_markers_outside_the_scalar_domain() {
        assert_eq!(
            PromptSimilarity::new("猫咪站在雪地里").score("猫咪待在雪地里"),
            5_714
        );
        assert_eq!(PromptSimilarity::new("a😀b").score("a😺b"), 0);
        assert_eq!(
            PromptSimilarity::new("\u{10FFFF}").score("\u{10FFFF}"),
            10_000
        );
        assert_eq!(PromptSimilarity::new("\u{10FFFF}").score("\0"), 0);
    }

    #[test]
    fn folds_case_and_collapses_unicode_whitespace() {
        let anchor = PromptSimilarity::new("\u{0085}МЯГКИЙ\u{3000}\nСВЕТ\t");
        assert_eq!(anchor.score("мягкий свет"), 10_000);
        assert_eq!(PromptSimilarity::new("İ").score("i\u{0307}"), 10_000);
    }

    #[test]
    fn repeated_trigrams_contribute_their_shared_multiplicity() {
        let anchor = PromptSimilarity::new("aaaaa");
        assert_eq!(anchor.score("aaaa"), 8_888);
        assert_eq!(PromptSimilarity::new("aaaa").score("aaaaa"), 8_888);
        assert_eq!(anchor.score("aaaaa"), 10_000);
        assert_eq!(anchor.score("a"), 0);
    }

    #[test]
    fn blank_prompts_and_disjoint_prompts_score_zero() {
        assert_eq!(PromptSimilarity::new("").score(""), 0);
        assert_eq!(PromptSimilarity::new(" \u{3000}\t").score("cat"), 0);
        assert_eq!(PromptSimilarity::new("cat").score("\t \u{0085}"), 0);
        assert_eq!(PromptSimilarity::new("a").score("z"), 0);
    }

    #[test]
    fn integer_scaling_floors_and_cannot_overflow_usize() {
        assert_eq!(dice_score(1, 1, 2), 6_666);
        assert_eq!(dice_score(usize::MAX, usize::MAX, usize::MAX), 10_000);
        assert_eq!(dice_score(usize::MAX / 2, usize::MAX, usize::MAX), 4_999);
    }
}
