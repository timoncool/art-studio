//! The catalogue as the window and an agent read it: every family with its quantizations, parts, what is on
//! disk and what is missing, the choice for this card, and the sets.

use serde::Serialize;

use super::compat::{self, Compat, Runs};
use super::doc::{Access, Defaults, Doc, Encoder, Family, ForGb, Licence, PartRole, Refused, Set};
use super::sets::{self, Disk, Fit, Need, Offload, PartFile, Pick, Presence};
use super::store::Origin;
use super::words;

#[derive(Debug, Clone, Serialize)]
pub(crate) struct VariantView {
    pub(crate) quant: String,
    /// `full`, `fp8`, `q8`, `q5` or `q4`: the entry of `formats` that describes it.
    pub(crate) format: &'static str,
    pub(crate) bytes: u64,
    pub(crate) files: Vec<PartFile>,
    pub(crate) need: Need,
    pub(crate) fit: Fit,
    /// The smallest card, in gigabytes, that keeps it on the card whole; none when no card sold does.
    pub(crate) runs_well_on_gb: Option<u32>,
    /// With `fits_with_offload` only: what the card holds and what lies in the computer's memory.
    pub(crate) offload: Option<Offload>,
    pub(crate) installed: bool,
    /// Whether it is the one `pick` names.
    pub(crate) picked: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct SlotView {
    pub(crate) slot: String,
    pub(crate) role: PartRole,
    pub(crate) label: String,
    pub(crate) required: bool,
    pub(crate) one_of: Option<String>,
    pub(crate) default: bool,
    pub(crate) encoder: Option<Encoder>,
    /// The files that fit the slot; empty when its file comes with the quantization.
    pub(crate) choices: Vec<PartFile>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct PickView {
    pub(crate) quant: String,
    pub(crate) reason: &'static str,
    pub(crate) text: String,
    pub(crate) fit: Fit,
    pub(crate) need: Need,
    pub(crate) offload: Option<Offload>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Blocking {
    pub(crate) slot: String,
    pub(crate) text: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct FamilyView {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) compat: Compat,
    pub(crate) licence: Licence,
    pub(crate) access: Access,
    pub(crate) original_access: Option<Access>,
    pub(crate) can: Vec<String>,
    pub(crate) defaults: Defaults,
    pub(crate) lora_weight: f32,
    /// The smallest card a quantization of the model draws on ("at least N GB"): a card of this size is never
    /// `does_not_fit`, a smaller one always is. Where the model's set is stated for a card of N gigabytes, it
    /// is the least memory a card sold as N GB answers. None for a family that lists no files.
    pub(crate) memory_min_bytes: Option<u64>,
    /// Smallest first.
    pub(crate) variants: Vec<VariantView>,
    pub(crate) slots: Vec<SlotView>,
    /// The quantization for this card; none for a family that lists no files.
    pub(crate) pick: Option<PickView>,
    /// The files an install of the model puts on disk, for the choice made.
    pub(crate) files: Vec<PartFile>,
    pub(crate) files_total: usize,
    pub(crate) files_on_disk: usize,
    pub(crate) complete: bool,
    pub(crate) missing: Vec<PartFile>,
    pub(crate) missing_bytes: u64,
    /// The slots without which the model does not run, each named for a person.
    pub(crate) blocking: Vec<Blocking>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct SetView {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) role: String,
    pub(crate) role_text: String,
    pub(crate) families: Vec<String>,
    pub(crate) for_gb: ForGb,
    /// Whether every model of the set works here; else the state and the reason of the first that does not.
    pub(crate) compat: Compat,
    /// The ids of the set's models that do not work here.
    pub(crate) wont_run: Vec<String>,
    /// Only a set whose models all work is ever recommended.
    pub(crate) recommended: bool,
    /// The best fit among the set's models; none when none of them lists files.
    pub(crate) fit: Option<Fit>,
    /// Size of the chosen model files, each once. None if a member has no installable file list.
    pub(crate) total_bytes: Option<u64>,
    pub(crate) files_total: usize,
    pub(crate) files_on_disk: usize,
    pub(crate) complete: bool,
    pub(crate) missing: Vec<PartFile>,
    pub(crate) missing_bytes: u64,
    pub(crate) unrecognised_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct FormatView {
    pub(crate) id: &'static str,
    pub(crate) text: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Overview {
    pub(crate) schema_version: u32,
    pub(crate) revision: u64,
    pub(crate) updated: Option<String>,
    pub(crate) origin: Origin,
    /// Unix seconds of the last answer of the network that was read.
    pub(crate) checked_at: Option<u64>,
    /// Why the last fetched document was not taken.
    pub(crate) refused: Option<Refused>,
    /// The whole memory of the card; 0 when there is none.
    pub(crate) vram_bytes: u64,
    /// None when no set the card has memory for works in this build.
    pub(crate) recommended_set: Option<String>,
    pub(crate) formats: Vec<FormatView>,
    pub(crate) lora_any_format: String,
    pub(crate) families: Vec<FamilyView>,
    pub(crate) sets: Vec<SetView>,
}

fn missing(files: &[PartFile]) -> Vec<PartFile> {
    files.iter().filter(|file| file.presence == Presence::Missing).cloned().collect()
}

fn on_disk(files: &[PartFile]) -> usize {
    files.iter().filter(|file| file.presence != Presence::Missing).count()
}

fn variants(doc: &Doc, family: &Family, vram: u64, disk: &dyn Disk, picked: Option<&Pick<'_>>) -> Vec<VariantView> {
    family
        .variants
        .iter()
        .filter_map(|variant| {
            let with = sets::pick(doc, family, vram, disk, Some(&variant.quant))?;
            let files: Vec<PartFile> = sets::files_of(doc, family, &with.chosen, disk).into_iter().filter(|file| variant.files.values().any(|id| id == &file.id)).collect();
            Some(VariantView {
                quant: variant.quant.clone(),
                format: sets::format_of(Some(&variant.quant)),
                bytes: files.iter().map(|file| file.bytes).sum(),
                installed: !files.is_empty() && files.iter().all(|file| file.presence != Presence::Missing),
                picked: picked.is_some_and(|picked| picked.chosen.variant.quant == variant.quant),
                runs_well_on_gb: sets::runs_well_on_gb(doc, family, disk, &variant.quant),
                need: with.need,
                fit: with.fit,
                offload: with.offload,
                files,
            })
        })
        .collect()
}

fn slots(doc: &Doc, family: &Family, disk: &dyn Disk) -> Vec<SlotView> {
    family
        .slots
        .iter()
        .map(|slot| SlotView {
            slot: slot.slot.clone(),
            role: slot.role,
            label: words::role(slot.role),
            required: slot.required,
            one_of: slot.one_of.clone(),
            default: slot.default,
            encoder: slot.encoder.clone(),
            choices: slot.files.iter().filter_map(|id| doc.file(id)).map(|file| sets::part_file(file, Some(&slot.slot), slot.required, disk)).collect(),
        })
        .collect()
}

/// The card twice: `choice` (without the memory limit of the settings) chooses the quantization that runs,
/// `fit` (with it) judges how each quantization fits, so the limit stops a model with its ways out and never
/// swaps the quantization in use.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Cards {
    pub(crate) choice: u64,
    pub(crate) fit: u64,
}

impl From<u64> for Cards {
    fn from(vram: u64) -> Self {
        Cards { choice: vram, fit: vram }
    }
}

/// `chosen`: the quantization a person chose for the family (`quant.<family>`), picked once it is on disk.
pub(crate) fn family(doc: &Doc, family: &Family, cards: impl Into<Cards>, disk: &dyn Disk, runs: &dyn Runs, chosen: Option<&str>) -> FamilyView {
    let Cards { choice, fit: vram } = cards.into();
    let picked = sets::in_use(doc, family, choice, disk, chosen).map(|picked| sets::judged_on(doc, family, picked, vram));
    let files = picked.as_ref().map(|picked| sets::files_of(doc, family, &picked.chosen, disk)).unwrap_or_default();
    let blocking = match &picked {
        Some(_) => sets::blocking(family, &files),
        None => Vec::new(),
    };
    let named = |slot: String| {
        let role = family.slots.iter().find(|declared| declared.slot == slot).map_or(PartRole::Diffusion, |declared| declared.role);
        Blocking { text: words::needs(&family.name, role), slot }
    };
    let lacking = missing(&files);
    let variants = variants(doc, family, vram, disk, picked.as_ref());
    FamilyView {
        memory_min_bytes: sets::least_card_bytes(doc, family),
        id: family.id.clone(),
        name: family.name.clone(),
        engine: family.engine.clone(),
        compat: compat::of_family(family, runs),
        licence: family.licence.clone(),
        access: family.access,
        original_access: family.original_access,
        can: family.can.clone(),
        defaults: family.defaults.clone(),
        lora_weight: family.defaults.lora_weight.unwrap_or(1.0),
        variants,
        slots: slots(doc, family, disk),
        pick: picked.as_ref().map(|picked| PickView { quant: picked.chosen.variant.quant.clone(), reason: picked.reason, text: words::pick(picked.reason), fit: picked.fit, need: picked.need, offload: picked.offload }),
        files_total: files.len(),
        files_on_disk: on_disk(&files),
        complete: !files.is_empty() && lacking.is_empty(),
        missing_bytes: lacking.iter().map(|file| file.bytes).sum(),
        missing: lacking,
        blocking: blocking.into_iter().map(named).collect(),
        files,
    }
}

fn set(doc: &Doc, set: &Set, families: &[FamilyView], recommended: Option<&str>, runs: &dyn Runs) -> SetView {
    let members: Vec<&FamilyView> = set.families.iter().filter_map(|id| families.iter().find(|family| &family.id == id)).collect();
    let files = sets::union(members.iter().map(|family| family.files.clone()));
    let lacking = missing(&files);
    let unrecognised: Vec<&str> = files.iter()
        .filter(|file| file.presence == Presence::Unrecognised)
        .map(|file| file.file.as_str())
        .collect();
    let order = |fit: &Fit| match fit {
        Fit::Fits => 4,
        Fit::FitsWithSwap => 3,
        Fit::FitsWithOffload => 2,
        Fit::TooLarge => 1,
        Fit::NoCard => 0,
    };
    SetView {
        id: set.id.clone(),
        name: set.name.clone(),
        role: set.role.clone(),
        role_text: words::set_role(&set.role),
        families: set.families.clone(),
        for_gb: set.for_gb.clone(),
        compat: compat::of_set(doc, set, runs),
        wont_run: members.iter().filter(|family| family.compat.state != compat::State::Works).map(|family| family.id.clone()).collect(),
        recommended: recommended == Some(set.id.as_str()),
        fit: members.iter().filter_map(|family| family.pick.as_ref().map(|pick| pick.fit)).max_by_key(order),
        total_bytes: (!files.is_empty() && members.len() == set.families.len() && members.iter().all(|family| !family.files.is_empty()))
            .then(|| files.iter().map(|file| file.bytes).sum()),
        files_total: files.len(),
        files_on_disk: on_disk(&files),
        complete: !files.is_empty() && lacking.is_empty(),
        missing_bytes: lacking.iter().map(|file| file.bytes).sum(),
        unrecognised_text: (!unrecognised.is_empty()).then(|| t!("families-unrecognised-file", files = unrecognised.join(", "))),
        missing: lacking,
    }
}

/// `chosen` names the quantization a person chose for a family, by the family's id.
pub(crate) fn overview(loaded: &super::store::Loaded, refreshes: super::store::Refreshes, cards: impl Into<Cards>, disk: &dyn Disk, runs: &dyn Runs, chosen: &dyn Fn(&str) -> Option<String>) -> Overview {
    let doc = loaded.doc;
    let cards = cards.into();
    let vram = cards.fit;
    let families: Vec<FamilyView> = doc.families.iter().map(|one| family(doc, one, cards, disk, runs, chosen(&one.id).as_deref())).collect();
    let recommended = sets::recommended(doc, vram, runs).map(|set| set.id.clone());
    Overview {
        schema_version: doc.schema_version,
        revision: doc.revision,
        updated: doc.updated.clone(),
        origin: loaded.origin,
        checked_at: refreshes.checked_at,
        refused: refreshes.refused,
        vram_bytes: vram,
        formats: words::FORMATS.iter().map(|id| FormatView { id, text: words::format(id) }).collect(),
        lora_any_format: words::lora_any_format(),
        sets: doc.sets.iter().map(|one| set(doc, one, &families, recommended.as_deref(), runs)).collect(),
        recommended_set: recommended,
        families,
    }
}
