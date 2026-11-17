use std::collections::HashMap;
use std::sync::OnceLock;

use serde::Deserialize;

use super::expand::{Chooser, Seeded};

#[derive(Deserialize)]
struct Examples {
    subject: String,
    prompts: HashMap<String, Vec<String>>,
    syntax: HashMap<String, Vec<String>>,
}

fn data() -> &'static Examples {
    static DATA: OnceLock<Examples> = OnceLock::new();
    DATA.get_or_init(|| serde_json::from_str(include_str!("examples.json")).expect("examples.json holds the examples"))
}

/// The subject a style is rendered on, so that tiles of different styles can be compared.
pub(crate) fn subject() -> &'static str {
    &data().subject
}

fn of<'a>(table: &'a HashMap<String, Vec<String>>, language: &str) -> &'a [String] {
    table.get(language).or_else(|| table.get("en")).expect("the examples have English").as_slice()
}

/// `count` different ready prompts in `language` (English when there are none in it), the same ones for the same
/// seed.
pub(crate) fn random(language: &str, count: usize, seed: u64) -> Vec<String> {
    pick(of(&data().prompts, language), count, seed)
}

/// Prompts that use the syntax (choices, variables, picks) and need nothing else, for a person to try.
pub(crate) fn syntax(language: &str) -> Vec<String> {
    of(&data().syntax, language).to_vec()
}

fn pick(all: &[String], count: usize, seed: u64) -> Vec<String> {
    let mut left: Vec<&String> = all.iter().collect();
    let mut chooser = Seeded::new(seed);
    let mut picked = Vec::new();
    while picked.len() < count && !left.is_empty() {
        let at = if left.len() == 1 { 0 } else { chooser.pick(left.len(), None) };
        picked.push(left.remove(at).clone());
    }
    picked
}

#[cfg(test)]
mod tests {
    use super::super::expand::tests::Fixed;
    use super::super::expand::{random as expand_random, Env};
    use super::super::syntax::parse;
    use super::*;

    #[test]
    fn every_language_has_its_ready_prompts_and_syntax_examples_that_work() {
        for language in crate::i18n::LANGUAGES {
            assert!(data().prompts[language].len() >= 8 && data().prompts[language].iter().all(|prompt| prompt.chars().count() > 12), "{language}");
            let none = Fixed::of(&[]);
            for example in syntax(language) {
                let template = parse(&example, false).unwrap_or_else(|error| panic!("{language}: {example}: {error:?}"));
                let made = expand_random(&[&template], &Env::new(&none), 5).unwrap_or_else(|error| panic!("{language}: {example}: {error:?}"));
                assert!(!made[0].is_empty() && !made[0].contains('{') && !made[0].contains("${"), "{language}: {example} -> {}", made[0]);
            }
        }
        assert!(!subject().is_empty());
    }

    #[test]
    fn a_random_choice_is_different_prompts_and_follows_the_seed() {
        let three = random("ru", 3, 1);
        assert_eq!(three.len(), 3);
        assert_eq!(three.iter().collect::<std::collections::HashSet<_>>().len(), 3);
        assert_eq!(three, random("ru", 3, 1));
        assert_ne!(random("ru", 8, 1), random("ru", 8, 2));
        assert_eq!(random("xx", 100, 1).len(), data().prompts["en"].len(), "an unknown language reads the English ones");
        assert_eq!(random("fr", 1, 3).len(), 1);
    }
}
