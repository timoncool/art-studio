//! What of the catalogue is on this computer and what fits its card: the files of a model and of a set, the
//! parts that are missing, the quantization chosen for the card. Everything here is computed from the document,
//! the card's memory, the lengths of files and the hashes kept for them; nothing is downloaded or replaced.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::compat::{self, Runs, State};
use super::doc::{Doc, Family, FileEntry, PartRole, Set, Slot, Variant};

const GIB: u64 = 1 << 30;
/// Kept free on the card for the screen, other programs and the engine's peaks (`docs/DECISIONS.md`, 7).
pub(crate) const RESERVE: u64 = 2 * GIB;
/// What encoding a request takes beside the encoder's file.
const ENCODER_WORK: u64 = GIB / 2;

/// The files under the data folder as far as they are known without reading them.
pub(crate) trait Disk {
    /// The length of the file at `dest`; none when there is no file.
    fn len(&self, dest: &str) -> Option<u64>;
    /// The SHA-256 of the file at `dest`; none while the file was never read whole.
    fn sha256(&self, dest: &str) -> Option<String>;

    fn local_encoders(&self, _slot: &Slot) -> Vec<PartFile> {
        Vec::new()
    }

    fn chosen_part(&self, _family: &str, _slot: &str) -> Option<&str> {
        None
    }

    fn local_header_sha256(&self, _path: &str) -> Option<[u8; 32]> {
        None
    }
}

/// The data folder. The hash of a file is the one kept when it was last read whole (`setup::kept_sha256`);
/// `reading` also reads a file that has none, once, and keeps it.
pub(crate) struct Folder<'a> {
    root: &'a Path,
    read_unknown: bool,
    hashes: std::cell::RefCell<BTreeMap<String, Option<String>>>,
    encoders: std::cell::OnceCell<Vec<LocalEncoder>>,
    selection: Option<&'a Value>,
}

struct LocalEncoder {
    file: String,
    name: String,
    kind: &'static str,
    width: u64,
    bytes: u64,
    header_sha256: [u8; 32],
}

impl<'a> Folder<'a> {
    pub(crate) fn new(root: &'a Path) -> Self {
        Folder { root, read_unknown: false, hashes: Default::default(), encoders: Default::default(), selection: None }
    }

    /// For a step that may write over a file: a file of a pinned length that was never read is read now,
    /// which takes as long as the file is large.
    pub(crate) fn reading(root: &'a Path) -> Self {
        Folder { read_unknown: true, ..Folder::new(root) }
    }

    pub(crate) fn with_selection(mut self, selection: &'a Value) -> Self {
        self.selection = Some(selection);
        self
    }

    pub(crate) fn accepts_part(&self, doc: &Doc, family: &Family, slot: &str, selection: &str) -> bool {
        family.slots.iter().find(|part| part.slot == slot).is_some_and(|slot| {
            slot_choices(doc, family, slot, self).iter().any(|file| file.selection_id.as_deref() == Some(selection))
        })
    }

    fn scan_encoders(&self) -> Vec<LocalEncoder> {
        let Ok(root) = self.root.canonicalize() else { return Vec::new() };
        let dir = root.join("models").join("image");
        if dir.canonicalize().ok().as_ref() != Some(&dir) {
            return Vec::new();
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
        let mut files: Vec<_> = entries.filter_map(|entry| {
            let entry = entry.ok()?;
            if !entry.file_type().ok()?.is_file() {
                return None;
            }
            let name = entry.file_name().into_string().ok()?;
            let path = entry.path();
            if path.canonicalize().ok().as_ref() != Some(&path) {
                return None;
            }
            let opened = std::fs::File::open(&path).ok()?;
            let (kind, width, bytes, header_sha256) = crate::assets::Assets::encoder_stamp(&opened, &path)?;
            Some(LocalEncoder { file: format!("models/image/{name}"), name, kind, width, bytes, header_sha256 })
        }).collect();
        files.sort_by(|a, b| a.file.cmp(&b.file));
        files
    }

    fn hash_of(&self, dest: &str) -> Option<String> {
        if let Some(kept) = crate::setup::kept_sha256(self.root, dest) {
            return Some(kept);
        }
        if !self.read_unknown {
            return None;
        }
        // a file that cannot be read stays told by its length; the download that follows reads it again and fails with the cause
        crate::setup::read_and_keep_sha256(self.root, dest, "").map_err(|error| tracing::error!("[ERROR] {dest}: {}: {}", error.code, error.detail)).ok()
    }
}

impl Disk for Folder<'_> {
    fn len(&self, dest: &str) -> Option<u64> {
        std::fs::metadata(self.root.join(dest)).ok().filter(|meta| meta.is_file()).map(|meta| meta.len())
    }

    fn sha256(&self, dest: &str) -> Option<String> {
        if let Some(known) = self.hashes.borrow().get(dest) {
            return known.clone();
        }
        let hash = self.hash_of(dest);
        self.hashes.borrow_mut().insert(dest.to_string(), hash.clone());
        hash
    }

    fn chosen_part(&self, family: &str, slot: &str) -> Option<&str> {
        self.selection?.get(format!("part.{family}.{slot}"))?.as_str().filter(|choice| *choice != "auto")
    }

    fn local_header_sha256(&self, path: &str) -> Option<[u8; 32]> {
        self.encoders.get_or_init(|| self.scan_encoders()).iter().find(|file| file.file == path).map(|file| file.header_sha256)
    }

    fn local_encoders(&self, slot: &Slot) -> Vec<PartFile> {
        let Some(expected) = slot.encoder.as_ref().filter(|_| slot.role == PartRole::TextEncoder) else { return Vec::new() };
        self.encoders.get_or_init(|| self.scan_encoders()).iter()
            .filter(|file| file.kind == expected.kind && file.width == expected.width)
            .map(|file| PartFile {
                id: format!("local:{}", file.file),
                name: file.name.clone(),
                role: slot.role,
                slot: Some(slot.slot.clone()),
                quant: None,
                bytes: file.bytes,
                file: file.file.clone(),
                presence: Presence::Installed,
                required: slot.required,
                selection_id: None,
            })
            .collect()
    }
}

/// A file of the catalogue against the file at its place. A file of a pinned length whose SHA-256 is known
/// is told by it; one that was never read whole is told by its length, since hashing every model on every
/// look would take minutes.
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
    let Some(bytes) = disk.len(&file.dest) else { return Presence::Missing };
    let pinned = std::iter::once((file.bytes, file.sha256.as_str(), Presence::Installed)).chain(file.replaces.iter().map(|earlier| (earlier.bytes, earlier.sha256.as_str(), Presence::Outdated)));
    let of_this_length: Vec<(u64, &str, Presence)> = pinned.filter(|(length, _, _)| *length == bytes).collect();
    let Some(first) = of_this_length.first() else { return Presence::Unrecognised };
    match disk.sha256(&file.dest) {
        None => first.2,
        Some(sha256) => of_this_length.iter().find(|(_, pinned, _)| pinned.eq_ignore_ascii_case(&sha256)).map_or(Presence::Unrecognised, |(_, _, presence)| *presence),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Fit {
    /// The model, its encoder and its decoder stay on the card together.
    Fits,
    /// The encoder leaves the card before the model draws.
    FitsWithSwap,
    /// More than the card holds, on a card the model's set is stated for: the part that does not go on the
    /// card is kept in the computer's memory.
    FitsWithOffload,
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

/// Where a model that draws with a part of it in the computer's memory lies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) struct Offload {
    pub(crate) card_bytes: u64,
    pub(crate) ram_bytes: u64,
}

/// A card's memory in the whole gigabytes it is sold by: a "24 GB" card answers a little less than 24 GiB.
fn gigabytes(vram: u64) -> u32 {
    ((vram + GIB / 2) / GIB) as u32
}

/// The smallest card `gigabytes` calls one of `from` gigabytes.
fn least_bytes_of(from: u32) -> u64 {
    (u64::from(from) * GIB).saturating_sub(GIB / 2).max(1)
}

/// The card, in gigabytes, from which the family draws with a part of it in the computer's memory: the least
/// `with_swap_from` of the sets it is in. None for a family of no set.
pub(crate) fn offload_from(doc: &Doc, family: &Family) -> Option<u32> {
    doc.sets.iter().filter(|set| set.families.contains(&family.id)).map(|set| set.for_gb.with_swap_from).filter(|from| *from > 0).min()
}

impl Need {
    /// `vram` is the whole memory of the card in bytes, 0 when there is no card; `offload_from` is the
    /// family's (`offload_from`).
    pub(crate) fn fit(&self, vram: u64, offload_from: Option<u32>) -> Fit {
        let budget = vram.saturating_sub(RESERVE);
        match () {
            _ if vram == 0 => Fit::NoCard,
            _ if self.resident_bytes <= budget => Fit::Fits,
            _ if self.swap_bytes <= budget => Fit::FitsWithSwap,
            _ if offload_from.is_some_and(|from| gigabytes(vram) >= from) => Fit::FitsWithOffload,
            _ => Fit::TooLarge,
        }
    }

    /// What of these files a card of `vram` bytes holds and what is left to the computer's memory.
    pub(crate) fn offload(&self, vram: u64) -> Offload {
        let card_bytes = self.swap_bytes.min(vram.saturating_sub(RESERVE));
        Offload { card_bytes, ram_bytes: self.swap_bytes - card_bytes }
    }

    /// The smallest card `fit` does not call too large for these files.
    pub(crate) fn least_card_bytes(&self, offload_from: Option<u32>) -> u64 {
        let whole = self.swap_bytes + RESERVE;
        offload_from.map_or(whole, |from| whole.min(least_bytes_of(from)))
    }
}

struct Nothing;

impl Disk for Nothing {
    fn len(&self, _dest: &str) -> Option<u64> {
        None
    }

    fn sha256(&self, _dest: &str) -> Option<String> {
        None
    }
}

/// The smallest card a quantization of the model draws on ("at least N GB"), with a part of it in the
/// computer's memory where its set is stated for such a card: over every quantization and every file a slot
/// may take, whatever is on disk and whatever the card is. None for a family that lists no files.
pub(crate) fn least_card_bytes(doc: &Doc, family: &Family) -> Option<u64> {
    let parts = combinations(doc, family, &Nothing);
    let from = offload_from(doc, family);
    family.variants.iter().flat_map(|variant| parts.iter().map(move |parts| Chosen { variant, parts: parts.clone() })).map(|chosen| chosen.need(doc, family).least_card_bytes(from)).min()
}

/// The memory a quantization of the model takes on the card with all of it there at once (the weights, the
/// encoder, the decoder and the working memory), with the smallest files its slots take; None for a
/// quantization the family does not list.
pub(crate) fn resident_bytes(doc: &Doc, family: &Family, quant: &str) -> Option<u64> {
    let variant = family.variants.iter().find(|variant| variant.quant == quant)?;
    combinations(doc, family, &Nothing).into_iter().map(|parts| Chosen { variant, parts }.need(doc, family).resident_bytes).min()
}

/// The files a model is made of: a variant and one file for each slot that offers a choice.
#[derive(Debug, Clone)]
pub(crate) struct Chosen<'a> {
    pub(crate) variant: &'a Variant,
    /// The slots that list their files, with the file taken for each; a slot that is neither required, nor
    /// fetched by default, nor on disk has no entry.
    pub(crate) parts: Vec<(&'a Slot, PartFile)>,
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
    /// `installed`, `largest_that_fits`, `largest_with_swap`, `smallest_with_offload`, `smallest_nothing_fits`,
    /// `smallest_no_card`, and `chosen` from `in_use`.
    pub(crate) reason: &'static str,
    pub(crate) need: Need,
    pub(crate) fit: Fit,
    /// For `Fit::FitsWithOffload` only.
    pub(crate) offload: Option<Offload>,
}

fn on_disk(file: &FileEntry, disk: &dyn Disk) -> bool {
    presence(file, disk) != Presence::Missing
}

fn variant_on_disk(doc: &Doc, variant: &Variant, disk: &dyn Disk) -> bool {
    !variant.files.is_empty() && variant.files.values().all(|id| doc.file(id).is_some_and(|file| on_disk(file, disk)))
}

/// The files a slot may be filled with for a choice: the one on disk when there is one (the largest of
/// several), else every file of the slot when an install fetches it, else none.
fn candidates(doc: &Doc, family: &Family, slot: &Slot, disk: &dyn Disk) -> Vec<PartFile> {
    // The 4B projection cannot be passed alongside a native MiniMax-H3 32B encoder.
    if ph3_connector_width(family, slot) == Some(5120) && !slot.required {
        return Vec::new();
    }
    let files = slot_choices(doc, family, slot, disk);
    if let Some(wanted) = disk.chosen_part(&family.id, &slot.slot) {
        return files.into_iter().filter(|file| file.selection_id.as_deref() == Some(wanted)).collect();
    }
    let best = |local: bool| files.iter()
        .filter(|file| file.id.starts_with("local:") == local && runnable(slot, file))
        .max_by_key(|file| file.bytes);
    if let Some(installed) = best(false).or_else(|| best(true)) {
        return vec![installed.clone()];
    }
    if !slot_required(family, slot) && !slot.default {
        return Vec::new();
    }
    if files.iter().any(|file| file.presence == Presence::Missing) {
        return files.into_iter().filter(|file| file.presence == Presence::Missing).collect();
    }
    files
}

fn combinations<'a>(doc: &'a Doc, family: &'a Family, disk: &dyn Disk) -> Vec<Vec<(&'a Slot, PartFile)>> {
    let mut all: Vec<Vec<(&Slot, PartFile)>> = vec![Vec::new()];
    for slot in family.slots.iter().filter(|slot| !slot.files.is_empty()) {
        let files = candidates(doc, family, slot, disk);
        if files.is_empty() {
            continue;
        }
        all = all.iter().flat_map(|parts| files.iter().map(move |file| parts.iter().cloned().chain([(slot, file.clone())]).collect())).collect();
    }
    all
}

fn rank(fit: Fit) -> u8 {
    match fit {
        Fit::Fits => 2,
        Fit::FitsWithSwap => 1,
        Fit::FitsWithOffload | Fit::TooLarge | Fit::NoCard => 0,
    }
}

/// New pins without an accepted Studio benchmark may be installed and selected explicitly,
/// but must not silently replace the existing recommendation merely because they are larger.
/// This is a client policy, not a change to the signed catalogue schema.
fn awaiting_benchmark(variant: &Variant) -> bool {
    matches!(variant.files.get("diffusion_model").map(String::as_str),
        Some("image-ideogram46-dev-q5_k_m" | "image-ideogram46-dev-q6_k" | "image-ideogram46-dev-q8_0"
            | "image-qwen-image-21-q6_k_xl" | "image-qwen-image-21-turbo-q6_k_xl"
            | "image-minimax-h3-image-q5_k_s" | "image-minimax-h3-image-ud-q5_k_xl"))
}

/// The files of `family` for a card of `vram` bytes (0: no card). A quantization that is on disk is the
/// choice, whatever the card: nothing is fetched to swap it; of several on disk, the one below. Else the
/// largest that stays on the card whole, else the largest that fits when the encoder leaves first, else the
/// smallest: the less of it lies in the computer's memory, the faster it draws. `quant` names the variant
/// instead of choosing it. None when the family lists no files, or no such `quant`.
pub(crate) fn pick<'a>(doc: &'a Doc, family: &'a Family, vram: u64, disk: &dyn Disk, quant: Option<&str>) -> Option<Pick<'a>> {
    let installed: Vec<&Variant> = family.variants.iter().filter(|variant| variant_on_disk(doc, variant, disk)).collect();
    let mut variants: Vec<&Variant> = match quant {
        Some(quant) => family.variants.iter().filter(|variant| variant.quant == quant).collect(),
        None if !installed.is_empty() => installed.clone(),
        None => family.variants.iter().collect(),
    };
    if quant.is_none() && variants.iter().any(|variant| !awaiting_benchmark(variant)) {
        variants.retain(|variant| !awaiting_benchmark(variant));
    }
    let parts = combinations(doc, family, disk);
    let from = offload_from(doc, family);
    let judged = variants.iter().copied().flat_map(|variant| parts.iter().map(move |parts| Chosen { variant, parts: parts.clone() })).map(|chosen| {
        let need = chosen.need(doc, family);
        (need.fit(vram, from), need, chosen)
    });
    let best = judged.max_by_key(|(fit, _, chosen)| {
        let size = (chosen.variant_bytes(doc), chosen.parts_bytes());
        // among what the card holds the largest wins; where it does not hold one, the smallest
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
        Fit::FitsWithOffload => "smallest_with_offload",
        Fit::TooLarge => "smallest_nothing_fits",
        Fit::NoCard => "smallest_no_card",
    };
    Some(Pick { chosen, reason, need, fit, offload: (fit == Fit::FitsWithOffload).then(|| need.offload(vram)) })
}

/// The quantization a model runs with: the one a person chose (`quant.<family>`) once all its files are on
/// disk, marked `chosen`; else the one the card chooses (`pick`).
pub(crate) fn in_use<'a>(doc: &'a Doc, family: &'a Family, vram: u64, disk: &dyn Disk, chosen: Option<&str>) -> Option<Pick<'a>> {
    let taken = chosen.and_then(|quant| pick(doc, family, vram, disk, Some(quant))).filter(|picked| variant_on_disk(doc, picked.chosen.variant, disk));
    match taken {
        Some(picked) => Some(Pick { reason: "chosen", ..picked }),
        None => pick(doc, family, vram, disk, None),
    }
}

/// The same files judged on another card: what the quantization in use needs there and how it fits.
pub(crate) fn judged_on<'a>(doc: &'a Doc, family: &'a Family, picked: Pick<'a>, vram: u64) -> Pick<'a> {
    let fit = picked.need.fit(vram, offload_from(doc, family));
    Pick { fit, offload: (fit == Fit::FitsWithOffload).then(|| picked.need.offload(vram)), ..picked }
}

/// The memory of the cards that are sold, in gigabytes.
pub(crate) const SOLD_GB: [u32; 10] = [4, 6, 8, 10, 12, 16, 20, 24, 32, 48];

/// The smallest card, in the gigabytes cards are sold by, that keeps the quantization on it whole with the
/// files picked for such a card: the model runs well from this card up. None when no card sold holds it.
pub(crate) fn runs_well_on_gb(doc: &Doc, family: &Family, disk: &dyn Disk, quant: &str) -> Option<u32> {
    SOLD_GB.into_iter().find(|gigabytes| pick(doc, family, least_bytes_of(*gigabytes), disk, Some(quant)).is_some_and(|picked| picked.fit == Fit::Fits))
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
    /// An installed candidate's identity in this family and slot, never a filesystem path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) selection_id: Option<String>,
}

impl PartFile {
    pub(crate) fn token(&self, family: &str, slot: &str, identity: &[u8]) -> String {
        let mut hash = Sha256::new();
        for item in [family.as_bytes(), slot.as_bytes(), self.id.as_bytes(), identity] {
            hash.update((item.len() as u64).to_le_bytes());
            hash.update(item);
        }
        hash.update(self.bytes.to_le_bytes());
        let digest: String = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        format!("part:{digest}")
    }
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
        selection_id: None,
    }
}

/// The engine schema allows either native 5120-wide MiniMax text features or projected
/// Qwen3-VL features. A catalogue profile defines one encoder width (also used to match
/// local alternatives). Its 4B encoder cannot generate without a projection.
fn ph3_connector_width(family: &Family, slot: &Slot) -> Option<u64> {
    if family.id != "p-h3-image" || slot.role != PartRole::Connector || slot.slot != "embeddings_connectors" || slot.one_of.is_some() {
        return None;
    }
    let encoder = family.slots.iter().find(|s| s.slot == "llm")?.encoder.as_ref()?;
    (encoder.kind == "qwen3vl").then_some(encoder.width)
}

pub(super) fn slot_required(family: &Family, slot: &Slot) -> bool {
    slot.required || ph3_connector_width(family, slot) == Some(2560)
}

/// Catalogue alternatives remain visible even when their destination is occupied by an unknown file.
pub(crate) fn slot_choices(doc: &Doc, family: &Family, slot: &Slot, disk: &dyn Disk) -> Vec<PartFile> {
    let mut files: Vec<_> = slot.files.iter().filter_map(|id| doc.file(id)).filter(|file| file.role == slot.role)
        .map(|file| part_file(file, Some(&slot.slot), slot_required(family, slot), disk)).collect();
    let local: Vec<_> = disk.local_encoders(slot).into_iter()
        .filter(|file| !files.iter().any(|known| known.file == file.file && runnable(slot, known))).collect();
    files.extend(local);
    for file in &mut files {
        if !matches!(file.presence, Presence::Installed | Presence::Outdated) {
            continue;
        }
        let identity = if file.id.starts_with("local:") {
            disk.local_header_sha256(&file.file).map(|hash| hash.to_vec())
        } else {
            disk.sha256(&file.file).map(String::into_bytes)
        };
        if let Some(identity) = identity {
            file.selection_id = Some(file.token(&family.id, &slot.slot, &identity));
        }
    }
    files
}

fn runnable(slot: &Slot, file: &PartFile) -> bool {
    match file.presence {
        Presence::Installed | Presence::Outdated => true,
        Presence::Unrecognised => slot.encoder.is_none(),
        Presence::Missing => false,
    }
}

/// The files an install of the model puts on disk, for the choice made: the variant, a file for every slot
/// that is required or fetched by default, and the set's own extras.
pub(crate) fn files_of(doc: &Doc, family: &Family, chosen: &Chosen<'_>, disk: &dyn Disk) -> Vec<PartFile> {
    let by_variant = chosen.variant.files.iter().filter_map(|(slot, id)| {
        let required = family.slots.iter().find(|declared| &declared.slot == slot).is_some_and(|declared| declared.required);
        Some(part_file(doc.file(id)?, Some(slot), required, disk))
    });
    let by_slot = chosen.parts.iter().map(|(_, file)| file.clone());
    let extras = family.extras.iter().filter(|extra| extra.default).filter_map(|extra| Some(part_file(doc.file(&extra.file)?, None, false, disk)));
    by_variant.chain(by_slot).chain(extras).collect()
}

/// Same family-scoped allow-list for the optional download buttons and the install endpoint.
/// Installed projectors still participate in slot selection, but missing ones aren't base files.
pub(crate) fn optional_files(doc: &Doc, family: &Family, disk: &dyn Disk) -> Vec<PartFile> {
    let extras = family.extras.iter().filter(|extra| !extra.default)
        .filter_map(|extra| Some(part_file(doc.file(&extra.file)?, None, false, disk)));
    let projectors = family.slots.iter()
        .filter(|slot| !slot.required && !slot.default && slot.role == PartRole::Projector)
        .flat_map(|slot| slot.files.iter().filter_map(move |id| Some(part_file(doc.file(id)?, Some(&slot.slot), false, disk))));
    extras.chain(projectors).collect()
}

/// The slots the model cannot run without and has no file for: a required one, and the first of a group of
/// which one is needed and none is there.
pub(crate) fn blocking(family: &Family, files: &[PartFile]) -> Vec<String> {
    let there = |slot: &Slot| files.iter().any(|file| file.slot.as_deref() == Some(&slot.slot) && runnable(slot, file));
    let mut blocking: Vec<String> = family.slots.iter().filter(|slot| slot_required(family, slot) && !there(slot)).map(|slot| slot.slot.clone()).collect();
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
    let card = gigabytes(vram);
    doc.sets.iter().filter(|set| set.recommend_from_gb.is_some_and(|from| from <= card) && set_works(doc, set, runs)).max_by_key(|set| set.recommend_from_gb)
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
    /// Files on disk the catalogue does not know, under the data folder: never fetched over.
    pub(crate) unrecognised: Vec<String>,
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
            Presence::Unrecognised => {
                plan.unrecognised.push(file.file.clone());
                false
            }
            Presence::Installed => false,
        };
        if fetch && !plan.ids.contains(&file.id) {
            plan.ids.push(file.id.clone());
            plan.bytes += file.bytes;
        }
    }
    plan
}

/// Reads the files an update would replace, through a `disk` that reads (`Folder::reading`): an earlier
/// revision is one by its hash, so a file of the person's that only has its length is told apart before the
/// plan sends anything to the recycle bin.
#[allow(dead_code)]
pub(crate) fn read_outdated(doc: &Doc, files: &mut [PartFile], only: Option<&[String]>, disk: &dyn Disk) {
    for file in files.iter_mut().filter(|file| file.presence == Presence::Outdated && only.is_none_or(|only| only.contains(&file.id))) {
        if let Some(entry) = doc.file(&file.id) {
            file.presence = presence(entry, disk);
        }
    }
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
