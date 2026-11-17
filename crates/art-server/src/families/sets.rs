//! What of the catalogue is on this computer and what fits its card: the files of a model and of a set, the
//! parts that are missing, the quantization chosen for the card. Everything here is computed from the document,
//! the card's memory and the lengths of files; nothing is downloaded or changed.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use super::compat::{self, Runs, State};
use super::doc::{Doc, Family, FileEntry, PartRole, Set, Slot, Variant};

const GIB: u64 = 1 << 30;
/// Kept free on the card for the screen, other programs and the engine's peaks (`docs/DECISIONS.md`, 7).
pub(crate) const RESERVE: u64 = 2 * GIB;
/// What encoding a request takes beside the encoder's file.
const ENCODER_WORK: u64 = GIB / 2;

/// The lengths of the files under the data folder.
pub(crate) trait Disk {
    /// The length of the file at `dest`; none when there is no file.
    fn len(&self, dest: &str) -> Option<u64>;
}

pub(crate) struct Folder<'a>(pub(crate) &'a Path);

impl Disk for Folder<'_> {
    fn len(&self, dest: &str) -> Option<u64> {
        std::fs::metadata(self.0.join(dest)).ok().filter(|meta| meta.is_file()).map(|meta| meta.len())
    }
}

/// A file of the catalogue against the file at its place, told by length: hashing every model on every look
/// would take minutes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Presence {
    Installed,
    /// The file there is an earlier revision of this one.
    Outdated,
    /// A file is there and the catalogue does not know it.
    Unrecognised,
    Missing,
}

pub(crate) fn presence(file: &FileEntry, disk: &dyn Disk) -> Presence {
    match disk.len(&file.dest) {
        None => Presence::Missing,
        Some(bytes) if bytes == file.bytes => Presence::Installed,
        Some(bytes) if file.replaces.iter().any(|earlier| earlier.bytes == bytes) => Presence::Outdated,
        Some(_) => Presence::Unrecognised,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Fit {
    /// The model, its encoder and its decoder stay on the card together.
    Fits,
    /// The encoder leaves the card before the model draws.
    FitsWithSwap,
    #[serde(rename = "does_not_fit")]
    TooLarge,
    /// No card to measure against: the model runs on the processor.
    NoCard,
}

/// The memory of the card a choice of files takes, as an estimate from the lengths of the files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) struct Need {
    pub(crate) resident_bytes: u64,
    pub(crate) swap_bytes: u64,
}

impl Need {
    /// `vram` is the whole memory of the card in bytes, 0 when there is no card.
    pub(crate) fn fit(&self, vram: u64) -> Fit {
        let budget = vram.saturating_sub(RESERVE);
        match () {
            _ if vram == 0 => Fit::NoCard,
            _ if self.resident_bytes <= budget => Fit::Fits,
            _ if self.swap_bytes <= budget => Fit::FitsWithSwap,
            _ => Fit::TooLarge,
        }
    }

    /// The smallest card `fit` does not call too large for these files.
    pub(crate) fn least_card_bytes(&self) -> u64 {
        self.swap_bytes + RESERVE
    }
}

struct Nothing;

impl Disk for Nothing {
    fn len(&self, _dest: &str) -> Option<u64> {
        None
    }
}

/// The smallest card a quantization of the model draws on ("at least N GB"): over every quantization and every
/// file a slot may take, whatever is on disk and whatever the card is. None for a family that lists no files.
pub(crate) fn least_card_bytes(doc: &Doc, family: &Family) -> Option<u64> {
    let parts = combinations(doc, family, &Nothing);
    family.variants.iter().flat_map(|variant| parts.iter().map(move |parts| Chosen { variant, parts: parts.clone() })).map(|chosen| chosen.need(doc, family).least_card_bytes()).min()
}

/// The files a model is made of: a variant and one file for each slot that offers a choice.
#[derive(Debug, Clone)]
pub(crate) struct Chosen<'a> {
    pub(crate) variant: &'a Variant,
    /// The slots that list their files, with the file taken for each; a slot that is neither required, nor
    /// fetched by default, nor on disk has no entry.
    pub(crate) parts: Vec<(&'a Slot, &'a FileEntry)>,
}

impl<'a> Chosen<'a> {
    fn variant_files(&self, doc: &'a Doc) -> impl Iterator<Item = (&'a str, &'a FileEntry)> + '_ {
        self.variant.files.iter().filter_map(|(slot, id)| Some((slot.as_str(), doc.file(id)?)))
    }

    fn variant_bytes(&self, doc: &'a Doc) -> u64 {
        self.variant_files(doc).map(|(_, file)| file.bytes).sum()
    }

    fn parts_bytes(&self) -> u64 {
        self.parts.iter().map(|(_, file)| file.bytes).sum()
    }

    pub(crate) fn need(&self, doc: &'a Doc, family: &Family) -> Need {
        let of = |roles: &[PartRole]| -> Vec<u64> { self.parts.iter().filter(|(_, file)| roles.contains(&file.role)).map(|(_, file)| file.bytes).collect() };
        let model = self.variant_bytes(doc);
        // a projector is read only for a request that carries pictures, and is small beside its encoder
        let encoder: u64 = of(&[PartRole::TextEncoder, PartRole::Connector]).into_iter().sum();
        // one decoder draws the picture: the full one where it is among the files, else the preview one
        let decoder = of(&[PartRole::Vae]).into_iter().max().or_else(|| of(&[PartRole::PreviewDecoder]).into_iter().max()).unwrap_or(0);
        let drawing = model + decoder + family.memory.work_bytes;
        Need { resident_bytes: drawing + encoder, swap_bytes: drawing.max(encoder + ENCODER_WORK) }
    }
}

/// The choice for a card with why it is this one.
#[derive(Debug, Clone)]
pub(crate) struct Pick<'a> {
    pub(crate) chosen: Chosen<'a>,
    /// `installed`, `largest_that_fits`, `largest_with_swap`, `smallest_nothing_fits`, `smallest_no_card`.
    pub(crate) reason: &'static str,
    pub(crate) need: Need,
    pub(crate) fit: Fit,
}

fn on_disk(file: &FileEntry, disk: &dyn Disk) -> bool {
    presence(file, disk) != Presence::Missing
}

fn variant_on_disk(doc: &Doc, variant: &Variant, disk: &dyn Disk) -> bool {
    !variant.files.is_empty() && variant.files.values().all(|id| doc.file(id).is_some_and(|file| on_disk(file, disk)))
}

/// The files a slot may be filled with for a choice: the one on disk when there is one (the largest of
/// several), else every file of the slot when an install fetches it, else none.
fn candidates<'a>(doc: &'a Doc, slot: &'a Slot, disk: &dyn Disk) -> Vec<&'a FileEntry> {
    let files: Vec<&FileEntry> = slot.files.iter().filter_map(|id| doc.file(id)).collect();
    match files.iter().filter(|file| on_disk(file, disk)).max_by_key(|file| file.bytes) {
        Some(installed) => vec![installed],
        None if slot.required || slot.default => files,
        None => Vec::new(),
    }
}

fn combinations<'a>(doc: &'a Doc, family: &'a Family, disk: &dyn Disk) -> Vec<Vec<(&'a Slot, &'a FileEntry)>> {
    let mut all: Vec<Vec<(&Slot, &FileEntry)>> = vec![Vec::new()];
    for slot in family.slots.iter().filter(|slot| !slot.files.is_empty()) {
        let files = candidates(doc, slot, disk);
        if files.is_empty() {
            continue;
        }
        all = all.iter().flat_map(|parts| files.iter().map(move |file| parts.iter().copied().chain([(slot, *file)]).collect())).collect();
    }
    all
}

fn rank(fit: Fit) -> u8 {
    match fit {
        Fit::Fits => 2,
        Fit::FitsWithSwap => 1,
        Fit::TooLarge | Fit::NoCard => 0,
    }
}

/// The files of `family` for a card of `vram` bytes (0: no card). A quantization that is on disk is the
/// choice, whatever the card: nothing is fetched to swap it; of several on disk, the one below. Else the
/// largest that stays on the card whole, else the largest that fits when the encoder leaves first, else the
/// smallest. `quant` names the variant instead of choosing it. None when the family lists no files, or no such
/// `quant`.
pub(crate) fn pick<'a>(doc: &'a Doc, family: &'a Family, vram: u64, disk: &dyn Disk, quant: Option<&str>) -> Option<Pick<'a>> {
    let installed: Vec<&Variant> = family.variants.iter().filter(|variant| variant_on_disk(doc, variant, disk)).collect();
    let variants: Vec<&Variant> = match quant {
        Some(quant) => family.variants.iter().filter(|variant| variant.quant == quant).collect(),
        None if !installed.is_empty() => installed.clone(),
        None => family.variants.iter().collect(),
    };
    let parts = combinations(doc, family, disk);
    let judged = variants.iter().copied().flat_map(|variant| parts.iter().map(move |parts| Chosen { variant, parts: parts.clone() })).map(|chosen| {
        let need = chosen.need(doc, family);
        (need.fit(vram), need, chosen)
    });
    let best = judged.max_by_key(|(fit, _, chosen)| {
        let size = (chosen.variant_bytes(doc), chosen.parts_bytes());
        // among what fits the largest wins; where nothing fits, the smallest
        match rank(*fit) {
            0 => (0, u64::MAX - size.0, u64::MAX - size.1),
            fits => (fits, size.0, size.1),
        }
    })?;
    let (fit, need, chosen) = best;
    let fixed = quant.is_none() && !installed.is_empty();
    let reason = match fit {
        _ if fixed => "installed",
        Fit::Fits => "largest_that_fits",
        Fit::FitsWithSwap => "largest_with_swap",
        Fit::TooLarge => "smallest_nothing_fits",
        Fit::NoCard => "smallest_no_card",
    };
    Some(Pick { chosen, reason, need, fit })
}

/// A file of a model as an answer lists it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct PartFile {
    /// The id of the download (`/setup/download`, `/families/install`).
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) role: PartRole,
    /// The engine's slot; none for a file of the set that takes no slot.
    pub(crate) slot: Option<String>,
    pub(crate) quant: Option<String>,
    pub(crate) bytes: u64,
    /// Under the data folder.
    pub(crate) file: String,
    pub(crate) presence: Presence,
    /// Whether the model does not run without it.
    pub(crate) required: bool,
}

pub(crate) fn part_file(file: &FileEntry, slot: Option<&str>, required: bool, disk: &dyn Disk) -> PartFile {
    PartFile {
        id: file.id.clone(),
        name: super::words::title(file.role, &file.name),
        role: file.role,
        slot: slot.map(str::to_string),
        quant: file.quant.clone(),
        bytes: file.bytes,
        file: file.dest.clone(),
        presence: presence(file, disk),
        required,
    }
}

/// The files an install of the model puts on disk, for the choice made: the variant, a file for every slot
/// that is required or fetched by default, and the set's own extras.
pub(crate) fn files_of(doc: &Doc, family: &Family, chosen: &Chosen<'_>, disk: &dyn Disk) -> Vec<PartFile> {
    let by_variant = chosen.variant.files.iter().filter_map(|(slot, id)| {
        let required = family.slots.iter().find(|declared| &declared.slot == slot).is_some_and(|declared| declared.required);
        Some(part_file(doc.file(id)?, Some(slot), required, disk))
    });
    let by_slot = chosen.parts.iter().map(|(slot, file)| part_file(file, Some(&slot.slot), slot.required, disk));
    let extras = family.extras.iter().filter(|extra| extra.default || doc.file(&extra.file).is_some_and(|file| on_disk(file, disk))).filter_map(|extra| Some(part_file(doc.file(&extra.file)?, None, false, disk)));
    by_variant.chain(by_slot).chain(extras).collect()
}

/// The slots the model cannot run without and has no file for: a required one, and the first of a group of
/// which one is needed and none is there.
pub(crate) fn blocking(family: &Family, files: &[PartFile]) -> Vec<String> {
    let there = |slot: &Slot| files.iter().any(|file| file.slot.as_deref() == Some(&slot.slot) && file.presence != Presence::Missing);
    let mut blocking: Vec<String> = family.slots.iter().filter(|slot| slot.required && !there(slot)).map(|slot| slot.slot.clone()).collect();
    let mut groups: Vec<&str> = Vec::new();
    for slot in &family.slots {
        let Some(group) = slot.one_of.as_deref() else { continue };
        if groups.contains(&group) {
            continue;
        }
        groups.push(group);
        if !family.slots.iter().filter(|other| other.one_of.as_deref() == Some(group)).any(there) {
            blocking.push(slot.slot.clone());
        }
    }
    blocking
}

/// Whether every model of the set works in this build.
pub(crate) fn set_works(doc: &Doc, set: &Set, runs: &dyn Runs) -> bool {
    compat::of_set(doc, set, runs).state == State::Works
}

/// The set first offered for a card of `vram` bytes: the one that asks for the most memory among those the
/// card has enough for and whose models all work in this build. None when no such set works: a set that
/// installs and will not run is never the recommendation.
pub(crate) fn recommended<'a>(doc: &'a Doc, vram: u64, runs: &dyn Runs) -> Option<&'a Set> {
    let gigabytes = ((vram + GIB / 2) / GIB) as u32;
    doc.sets.iter().filter(|set| set.recommend_from_gb.is_some_and(|from| from <= gigabytes) && set_works(doc, set, runs)).max_by_key(|set| set.recommend_from_gb)
}

/// The weight format a quantization is, for the plain words about formats: `full`, `fp8`, `q8`, `q5`, `q4`.
pub(crate) fn format_of(quant: Option<&str>) -> &'static str {
    let quant = quant.unwrap_or_default().to_ascii_uppercase();
    let bits = quant.split(|c: char| !c.is_ascii_alphanumeric()).find_map(|word| word.strip_prefix("IQ").or_else(|| word.strip_prefix('Q'))?.chars().next()?.to_digit(10));
    match bits {
        Some(8) => "q8",
        Some(5..=7) => "q5",
        Some(1..=4) => "q4",
        _ if quant.contains("FP8") || quant.contains("INT8") => if quant.contains("INT8") { "q8" } else { "fp8" },
        _ => "full",
    }
}

/// What an install fetches: the downloads that are not on disk, and the outdated ones a person agreed to
/// replace.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Plan {
    /// Ids of the download manifest, each once.
    pub(crate) ids: Vec<String>,
    pub(crate) bytes: u64,
    /// Files on disk that are an earlier revision, under the data folder: replaced only with consent.
    pub(crate) outdated: Vec<String>,
}

/// `only` narrows the install to the named downloads; `update` takes the outdated files too.
pub(crate) fn plan(files: &[PartFile], only: Option<&[String]>, update: bool) -> Plan {
    let mut plan = Plan::default();
    for file in files.iter().filter(|file| only.is_none_or(|only| only.contains(&file.id))) {
        let fetch = match file.presence {
            Presence::Missing => true,
            Presence::Outdated => {
                plan.outdated.push(file.file.clone());
                update
            }
            Presence::Installed | Presence::Unrecognised => false,
        };
        if fetch && !plan.ids.contains(&file.id) {
            plan.ids.push(file.id.clone());
            plan.bytes += file.bytes;
        }
    }
    plan
}


/// What a download asked for by ids does with the files already at the places of the catalogue's files.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Admitted {
    /// The ids the download fetches.
    pub(crate) ids: Vec<String>,
    /// The earlier revisions the download replaces, by destination: they leave through the recycle bin first.
    pub(crate) replaced: Vec<String>,
    /// The earlier revisions left where they are, by destination: no consent to replace them.
    pub(crate) outdated: Vec<String>,
    /// The files the catalogue does not know, left where they are, by destination.
    pub(crate) unrecognised: Vec<String>,
}

/// Sorts the ids of a download. An id of the catalogue whose place holds an earlier revision is fetched only
/// with `update`; one whose place holds a file the catalogue does not know is never fetched, so nothing of the
/// person's is written over. Ids that are not files of the catalogue pass as they are.
pub(crate) fn admit(doc: &Doc, ids: &[String], update: bool, disk: &dyn Disk) -> Admitted {
    let mut admitted = Admitted::default();
    let mut seen: Vec<&String> = Vec::new();
    for id in ids {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        match doc.file(id).map(|file| (file, presence(file, disk))) {
            Some((file, Presence::Outdated)) if update => {
                admitted.replaced.push(file.dest.clone());
                admitted.ids.push(id.clone());
            }
            Some((file, Presence::Outdated)) => admitted.outdated.push(file.dest.clone()),
            Some((file, Presence::Unrecognised)) => admitted.unrecognised.push(file.dest.clone()),
            Some((_, Presence::Installed | Presence::Missing)) | None => admitted.ids.push(id.clone()),
        }
    }
    admitted
}

/// Files of several models, each once.
pub(crate) fn union(lists: impl IntoIterator<Item = Vec<PartFile>>) -> Vec<PartFile> {
    let mut all: BTreeMap<String, PartFile> = BTreeMap::new();
    let mut order = Vec::new();
    for file in lists.into_iter().flatten() {
        match all.get_mut(&file.id) {
            Some(kept) => kept.required |= file.required,
            None => {
                order.push(file.id.clone());
                all.insert(file.id.clone(), file);
            }
        }
    }
    order.into_iter().filter_map(|id| all.remove(&id)).collect()
}
