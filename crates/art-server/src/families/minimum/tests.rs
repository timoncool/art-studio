use super::*;
use crate::families::sets::{Disk, Presence};

const GIB: u64 = 1 << 30;

struct Every;

impl Runs for Every {
    fn family(&self, _family: &str) -> bool {
        true
    }
    fn lora(&self, _family: &str) -> bool {
        true
    }
}

struct Only(&'static str);

impl Runs for Only {
    fn family(&self, family: &str) -> bool {
        family == self.0
    }
    fn lora(&self, _family: &str) -> bool {
        false
    }
}

struct Empty;

impl Disk for Empty {
    fn len(&self, _dest: &str) -> Option<u64> {
        None
    }
    fn sha256(&self, _dest: &str) -> Option<String> {
        None
    }
}

/// Every file of the catalogue is on disk with its stated length.
struct Full<'a>(&'a Doc);

impl Disk for Full<'_> {
    fn len(&self, dest: &str) -> Option<u64> {
        self.0.files.iter().find(|file| file.dest == dest).map(|file| file.bytes)
    }
    fn sha256(&self, _dest: &str) -> Option<String> {
        None
    }
}

fn doc() -> &'static Doc {
    crate::families::doc()
}

#[test]
fn the_least_model_is_the_smallest_of_the_set_offered_for_the_card() {
    let big = minimum(doc(), 24 * GIB, &Every, &Empty, false).expect("a 24 GB card has a set");
    assert_eq!((big.set.as_str(), big.family.as_str()), ("qwen-image-21", "qwen-image-21-turbo"));
    let eight = minimum(doc(), 8 * GIB, &Every, &Empty, false).expect("an 8 GB card has a set");
    assert_eq!((eight.set.as_str(), eight.family.as_str()), ("flux3-klein", "flux3-klein"));
    let none = minimum(doc(), 0, &Every, &Empty, false).expect("no card still has the light set");
    assert_eq!((none.family.as_str(), none.fit), ("flux3-klein", Fit::NoCard));
}

#[test]
fn only_what_the_engines_run_is_offered() {
    let only = minimum(doc(), 24 * GIB, &Only("flux3-klein"), &Empty, false).expect("klein runs");
    assert_eq!(only.family, "flux3-klein");
    assert!(minimum(doc(), 24 * GIB, &Only("nothing-here"), &Empty, false).is_none());
}

#[test]
fn a_card_below_the_swap_floor_cannot_run_it_locally() {
    let small = minimum(doc(), 2 * GIB, &Every, &Empty, false).expect("a set is named");
    assert_eq!(small.fit, Fit::TooLarge);
    assert!(!small.runs_locally());
}

#[test]
fn low_memory_takes_the_smallest_quantization() {
    let usual = minimum(doc(), 24 * GIB, &Only("flux3-klein"), &Empty, false).unwrap();
    let low = minimum(doc(), 24 * GIB, &Only("flux3-klein"), &Empty, true).unwrap();
    let bytes = |least: &Minimum| least.files.iter().map(|file| file.bytes).sum::<u64>();
    assert!(bytes(&low) <= bytes(&usual), "{} against {}", bytes(&low), bytes(&usual));
    let family = doc().family("flux3-klein").unwrap();
    let smallest = family.variants.iter().map(|variant| variant.files.values().filter_map(|id| doc().file(id)).map(|file| file.bytes).sum::<u64>()).min().unwrap();
    let main: u64 = low.files.iter().filter(|file| family.variants.iter().any(|variant| variant.quant == low.quant && variant.files.values().any(|id| id == &file.id))).map(|file| file.bytes).sum();
    assert_eq!(main, smallest);
}

#[test]
fn a_model_on_disk_whole_is_enough_whichever_it_is() {
    assert!(complete_model(doc(), 24 * GIB, &Every, &Empty, None).is_none());
    assert!(complete_model(doc(), 24 * GIB, &Every, &Full(doc()), None).is_some());
    assert!(complete_model(doc(), 24 * GIB, &Only("nothing-here"), &Full(doc()), None).is_none(), "a model no engine runs is not a model that works here");
}

#[test]
fn a_whole_model_that_does_not_fit_the_card_is_not_the_first_model() {
    assert!(complete_model(doc(), 2 * GIB, &Every, &Full(doc()), None).is_none(), "nothing whole runs on a 2 GB card");
    assert!(complete_model(doc(), 24 * GIB, &Every, &Full(doc()), None).is_some());
}

#[test]
fn a_default_part_an_import_did_not_bring_is_owed_and_not_hidden() {
    let doc = doc();
    let mut with_owed = 0;
    for family in doc.families.iter().filter(|family| !family.variants.is_empty()) {
        let disk = Imported(family.id.clone());
        let Some(whole) = complete_model(doc, 24 * GIB, &Every, &disk, Some(&family.id)).filter(|whole| whole.family.id == family.id) else { continue };
        let owed: u64 = whole.files.iter().filter(|file| file.presence == Presence::Missing).map(|file| file.bytes).sum();
        with_owed += usize::from(owed > 0);
    }
    assert!(with_owed > 0, "the catalogue has a model whose default part an import may leave out");
}

/// What a person who brought a model has: the files of its smallest quantization and of the slots it cannot run without.
struct Imported(String);

impl Disk for Imported {
    fn len(&self, dest: &str) -> Option<u64> {
        let doc = crate::families::doc();
        let family = doc.family(&self.0)?;
        let variant = family.variants.first()?;
        let required = family.slots.iter().filter(|slot| slot.required).flat_map(|slot| slot.files.first());
        variant.files.values().chain(required).filter_map(|id| doc.file(id)).find(|file| file.dest == dest).map(|file| file.bytes)
    }
    fn sha256(&self, _dest: &str) -> Option<String> {
        None
    }
}

#[test]
fn the_model_asked_for_is_taken_when_it_is_whole() {
    let named = complete_model(doc(), 24 * GIB, &Every, &Full(doc()), Some("flux3-klein")).unwrap();
    assert_eq!(named.family.id, "flux3-klein");
    let only = complete_model(doc(), 24 * GIB, &Only("qwen-image-21-turbo"), &Full(doc()), Some("flux3-klein")).unwrap();
    assert_eq!(only.family.id, "qwen-image-21-turbo", "a preferred model that does not work here is not taken");
}
