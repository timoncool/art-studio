//! The least a first run needs on disk to make a picture here: the smallest model of the set recommended for the
//! card, with the files an install of it fetches. Pure over the document, the card's memory, what the engines run
//! and what is on disk; nothing reads the hardware.

use super::compat::{self, Runs, State};
use super::doc::{Doc, Family};
use super::sets::{self, Disk, Fit, PartFile};

/// The model a first run installs.
#[derive(Debug, Clone)]
pub(crate) struct Minimum {
    pub(crate) set: String,
    pub(crate) family: String,
    pub(crate) engine: String,
    pub(crate) quant: String,
    /// How the files fit the card: `TooLarge` is a computer that cannot run it locally.
    pub(crate) fit: Fit,
    pub(crate) files: Vec<PartFile>,
}

impl Minimum {
    pub(crate) fn runs_locally(&self) -> bool {
        self.fit != Fit::TooLarge
    }
}

fn works(family: &Family, runs: &dyn Runs) -> bool {
    !family.variants.is_empty() && compat::of_family(family, runs).state == State::Works
}

/// The set the card is offered first (`sets::recommended`) and in it the family that asks for the least card
/// memory; `low_memory` takes its smallest quantization, else the one the card holds. None when no set the card
/// has memory for works in this build.
pub(crate) fn minimum(doc: &Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, low_memory: bool) -> Option<Minimum> {
    let set = sets::recommended(doc, vram, runs)?;
    let family = set
        .families
        .iter()
        .enumerate()
        .filter_map(|(at, id)| Some((at, doc.family(id)?)))
        .filter(|(_, family)| works(family, runs))
        // models that ask for the same card keep the order the set names them in
        .min_by_key(|(at, family)| (sets::least_card_bytes(doc, family).unwrap_or(u64::MAX), *at))
        .map(|(_, family)| family)?;
    // vram 0 is "no card", for which `pick` takes the smallest quantization
    let picked = sets::pick(doc, family, if low_memory { 0 } else { vram }, disk, None)?;
    let fit = if low_memory { sets::pick(doc, family, vram, disk, Some(&picked.chosen.variant.quant))?.fit } else { picked.fit };
    let files = sets::files_of(doc, family, &picked.chosen, disk);
    Some(Minimum { set: set.id.clone(), family: family.id.clone(), engine: family.engine.clone(), quant: picked.chosen.variant.quant.clone(), fit, files })
}

/// A model that works here and is on disk whole, whichever it is: a person who brought a model needs no download
/// to start. The family named by `prefer` is taken when it is one of them, else the first in the catalogue.
pub(crate) fn complete_model<'a>(doc: &'a Doc, vram: u64, runs: &dyn Runs, disk: &dyn Disk, prefer: Option<&str>) -> Option<Complete<'a>> {
    let whole = |family: &'a Family| {
        if !works(family, runs) {
            return None;
        }
        let picked = sets::pick(doc, family, vram, disk, None).filter(|picked| picked.reason == "installed" && picked.fit != Fit::TooLarge)?;
        let files = sets::files_of(doc, family, &picked.chosen, disk);
        sets::blocking(family, &files).is_empty().then_some(Complete { family, files })
    };
    doc.families.iter().filter_map(whole).min_by_key(|whole| prefer != Some(whole.family.id.as_str()))
}

/// A model that works here and has what it cannot run without on disk. `files` is everything an install of it
/// lists, so a default part the person did not bring (a projector, say) is still there to be fetched.
#[derive(Debug)]
pub(crate) struct Complete<'a> {
    pub(crate) family: &'a Family,
    pub(crate) files: Vec<PartFile>,
}

#[cfg(test)]
mod tests;
