//! The catalogue as the window and an agent read it: every family with its quantizations, parts, what is on
//! disk and what is missing, the choice for this card, and the sets.

use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use super::compat::{self, Compat, Runs};
use super::doc::{Access, Build, Defaults, Doc, Encoder, Family, ForGb, Licence, PartRole, Refused, Release, Set};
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
struct SelectionRow {
    quant: Option<String>,
    bytes: Option<u64>,
    need: Option<Need>,
    configuration: Option<Configuration>,
    parts: Vec<PartFile>,
    licence: Licence,
    access: Access,
    original_access: Option<Access>,
    default_steps: Option<u32>,
    edit_claims: Vec<String>,
    control_claims: Vec<String>,
    lora_enabled_here: bool,
    lora_weight: f32,
    platforms: Vec<PlatformSelection>,
    recorded: Vec<SelectionEvidence>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Configuration {
    Selected,
    Plan,
}

#[derive(Debug, Clone, Serialize)]
struct PlatformSelection {
    platform: String,
    release: String,
    build: String,
    status: &'static str,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StepRange {
    min: u32,
    max: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SelectionIdentity {
    engine: String,
    protocol: String,
    archive_sha256: String,
    runtimes: BTreeMap<String, String>,
    component_ids: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SelectionEvidence {
    family: String,
    quant: String,
    files: BTreeMap<String, String>,
    platform: String,
    release: String,
    build: String,
    modes: Vec<String>,
    hardware: String,
    width: u32,
    height: u32,
    step_range: Option<StepRange>,
    source: String,
    #[serde(default)]
    components: Vec<String>,
    identity: Option<SelectionIdentity>,
}

impl SelectionEvidence {
    fn matches_published(&self, doc: &Doc, family: &Family, release: &Release, build: &Build) -> bool {
        let Some(identity) = &self.identity else { return false };
        self.platform == build.platform && self.release == release.version && self.build == build.program.id
            && identity.engine == family.engine && identity.protocol == release.protocol
            && identity.archive_sha256.eq_ignore_ascii_case(&build.program.sha256)
            && identity.runtimes.len() == build.needs.len()
            && build.needs.iter().all(|id| {
                doc.engines[&family.engine].runtimes.iter().find(|runtime| &runtime.id == id)
                    .zip(identity.runtimes.get(id))
                    .is_some_and(|(runtime, expected)| expected.eq_ignore_ascii_case(&runtime.sha256))
            })
    }

    fn matches_parts(&self, doc: &Doc, parts: &[PartFile], disk: &dyn Disk) -> bool {
        let Some(identity) = &self.identity else { return false };
        let mut slots = HashSet::new();
        parts.len() == self.files.len() && parts.iter().all(|part| {
            let Some(slot) = &part.slot else { return false };
            slots.insert(slot) && identity.component_ids.get(slot) == Some(&part.id)
                && part.presence == Presence::Installed
                && self.files.get(slot).is_some_and(|expected| {
                    disk.sha256(&part.file).is_some_and(|observed| expected.eq_ignore_ascii_case(&observed))
                        && doc.file(&part.id).is_some_and(|entry| expected.eq_ignore_ascii_case(&entry.sha256))
                })
        })
    }
}

pub(super) fn parse_selection_evidence(doc: &Doc, json: &str) -> Result<Vec<SelectionEvidence>, String> {
    let evidence: Vec<SelectionEvidence> = serde_json::from_str(json).map_err(|error| error.to_string())?;
    let mut keys = HashSet::new();
    let is_hash = |hash: &String| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit());
    for entry in &evidence {
        let key = (&entry.family, &entry.quant, &entry.platform, &entry.release, &entry.build);
        let family = doc.family(&entry.family).ok_or_else(|| format!("unknown selection family: {key:?}"))?;
        if !family.variants.iter().any(|variant| entry.quant == variant.quant) {
            return Err(format!("unknown selection variant: {key:?}"));
        }
        let pinned_source = entry.source.strip_prefix("https://github.com/timoncool/art-studio/blob/")
            .and_then(|source| source.split_once('/'))
            .is_some_and(|(commit, path)| {
                commit.len() == 40 && commit.bytes().all(|byte| byte.is_ascii_hexdigit())
                    && path.strip_prefix("docs/DECISIONS.md#L").and_then(|lines| lines.split_once("-L")).is_some_and(|(first, last)| {
                        first.parse::<u32>().ok().zip(last.parse::<u32>().ok())
                            .is_some_and(|(first, last)| first > 0 && first <= last)
                    })
            });
        if !keys.insert(key) || !pinned_source || entry.modes.is_empty() || entry.platform.is_empty()
            || entry.release.is_empty() || entry.build.is_empty()
            || entry.hardware.trim().is_empty() || entry.width == 0 || entry.height == 0
            || entry.files.is_empty() || !entry.files.values().all(is_hash)
            || entry.step_range.as_ref().is_some_and(|range| range.min == 0 || range.min > range.max)
            || entry.identity.as_ref().is_some_and(|identity| {
                identity.engine != family.engine || identity.protocol.is_empty() || !is_hash(&identity.archive_sha256)
                    || !identity.runtimes.values().all(is_hash)
                    || !identity.component_ids.keys().eq(entry.files.keys())
                    || identity.component_ids.values().any(String::is_empty)
            })
        {
            return Err(format!("invalid or duplicate selection evidence: {key:?}"));
        }
    }
    Ok(evidence)
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct FamilyView {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) edition: Option<super::doc::Edition>,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) engine: String,
    pub(crate) compat: Compat,
    pub(crate) licence: Licence,
    pub(crate) access: Access,
    pub(crate) original_access: Option<Access>,
    pub(crate) can: Vec<String>,
    pub(crate) defaults: Defaults,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) presets: Vec<super::doc::CataloguePreset>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) optional_files: Vec<PartFile>,
    pub(crate) search_names: Vec<String>,
    pub(crate) lora_weight: f32,
    /// The smallest card a quantization of the model draws on ("at least N GB"): a card of this size is never
    /// `does_not_fit`, a smaller one always is. Where the model's set is stated for a card of N gigabytes, it
    /// is the least memory a card sold as N GB answers. None for a family that lists no files.
    pub(crate) memory_min_bytes: Option<u64>,
    /// Smallest first.
    pub(crate) variants: Vec<VariantView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Vec<SelectionRow>>,
    pub(crate) slots: Vec<SlotView>,
    /// The quantization for this card; none for a family that lists no files.
    pub(crate) pick: Option<PickView>,
    /// The files an install of the model puts on disk, for the choice made.
    pub(crate) files: Vec<PartFile>,
    /// Cost of this install without already present, separately downloadable accessories.
    pub(crate) total_bytes: Option<u64>,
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
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) category_labels: std::collections::BTreeMap<String, String>,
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

impl Family {
    /// An installed explicit quant outranks the global full-weights preference.
    pub(crate) fn running<'a>(&'a self, doc: &'a Doc, vram: u64, disk: &dyn Disk, chosen: Option<&str>, full: bool) -> Option<Pick<'a>> {
        let in_use = sets::in_use(doc, self, vram, disk, chosen);
        if !full || in_use.as_ref().is_some_and(|picked| picked.reason == "chosen") {
            return in_use;
        }
        self.variants.iter()
            .filter(|variant| sets::format_of(Some(&variant.quant)) == "full")
            .find_map(|variant| sets::pick(doc, self, vram, disk, Some(&variant.quant)))
            .filter(|picked| picked.chosen.variant.files.values().all(|id| {
                doc.file(id).is_some_and(|file| sets::presence(file, disk) != Presence::Missing)
            }))
            .or(in_use)
    }

    pub(crate) fn missing_selected_parts(&self, files: &[PartFile], disk: &dyn Disk) -> Vec<&str> {
        self.slots.iter().filter_map(|slot| {
            let selected = disk.chosen_part(&self.id, &slot.slot)?;
            let present = files.iter().any(|file| {
                file.slot.as_deref() == Some(slot.slot.as_str()) && file.selection_id.as_deref() == Some(selected)
                    && matches!(file.presence, Presence::Installed | Presence::Outdated)
            });
            (!present).then_some(slot.slot.as_str())
        }).collect()
    }
}

impl Overview {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn add_selection(
        &mut self, doc: &Doc, cards: Cards, disk: &dyn Disk, runs: &dyn Runs,
        chosen: &dyn Fn(&str) -> Option<String>, full_weights: bool, fixture: Option<&str>,
    ) -> Result<(), String> {
        static EVIDENCE: OnceLock<Result<Vec<SelectionEvidence>, String>> = OnceLock::new();
        let shipped = || {
            let catalogue = super::store::Store::shipped().current().doc;
            parse_selection_evidence(catalogue, include_str!("../../../../docs/components/1/selection-evidence.json"))
        };
        let fixture = fixture.map(|json| parse_selection_evidence(doc, json)).transpose()?;
        let evidence = match &fixture {
            Some(evidence) => evidence,
            None => EVIDENCE.get_or_init(shipped).as_ref().map_err(String::clone)?,
        };
        for card in &mut self.families {
            let family = doc.family(&card.id).ok_or_else(|| format!("missing selection family: {}", card.id))?;
            let picked = family.running(doc, cards.choice, disk, chosen(&family.id).as_deref(), full_weights);
            card.selection = Some(selection(doc, family, cards.fit, disk, runs, evidence, picked.as_ref()));
        }
        Ok(())
    }
}

fn selection(
    doc: &Doc, family: &Family, vram: u64, disk: &dyn Disk, runs: &dyn Runs,
    evidence: &[SelectionEvidence], picked: Option<&Pick<'_>>,
) -> Vec<SelectionRow> {
    let claims = |matches: fn(&str) -> bool| family.can.iter().filter(|claim| matches(claim)).cloned().collect();
    let variants = family.variants.iter().map(Some).chain(family.variants.is_empty().then_some(None));
    variants.map(|variant| {
        let quant = variant.map(|variant| variant.quant.as_str());
        let selected = picked.filter(|picked| Some(picked.chosen.variant.quant.as_str()) == quant);
        let plan = variant.filter(|_| selected.is_none()).and_then(|variant| sets::pick(doc, family, vram, disk, Some(&variant.quant)));
        let configuration = selected.or(plan.as_ref());
        let parts: Vec<_> = configuration.into_iter()
            .flat_map(|pick| sets::files_of(doc, family, &pick.chosen, disk))
            .filter(|part| part.slot.is_some()).collect();
        let recorded: Vec<_> = evidence.iter()
            .filter(|entry| entry.family == family.id && Some(entry.quant.as_str()) == quant)
            .cloned().collect();
        let complete = selected.is_some() && sets::blocking(family, &parts).is_empty()
            && family.missing_selected_parts(&parts, disk).is_empty();
        let matching: Vec<_> = recorded.iter().filter(|entry| complete && entry.matches_parts(doc, &parts, disk)).collect();
        let platforms = doc.engines.get(&family.engine).into_iter()
            .flat_map(|engine| &engine.releases)
            .filter(|release| !release.withdrawn)
            .flat_map(|release| release.builds.iter().map(move |build| (release, build)))
            .map(|(release, build)| PlatformSelection {
                platform: build.platform.clone(),
                release: release.version.clone(),
                build: build.program.id.clone(),
                // The loader does not attest to the archives behind the library and protocol actually used.
                status: if matching.iter().any(|entry| entry.matches_published(doc, family, release, build)) {
                    "published_match"
                } else {
                    "unverified"
                },
            }).collect();
        SelectionRow {
            quant: quant.map(str::to_owned),
            bytes: variant.map(|variant| variant.files.values().filter_map(|id| doc.file(id)).map(|file| file.bytes).sum()),
            need: configuration.map(|pick| pick.need),
            configuration: configuration.map(|_| if selected.is_some() { Configuration::Selected } else { Configuration::Plan }),
            parts,
            licence: family.licence.clone(),
            access: family.access,
            original_access: family.original_access,
            default_steps: runs.profile(&family.engine, &family.id).map(|profile| profile.steps).or(family.defaults.steps),
            edit_claims: claims(|claim| claim == "edit" || claim.starts_with("edit_")),
            control_claims: claims(|claim| matches!(claim, "mask" | "references" | "composition" | "control" | "controlnet")),
            lora_enabled_here: runs.lora(&family.id),
            lora_weight: family.defaults.lora_weight.unwrap_or(1.0),
            platforms,
            recorded,
        }
    }).collect()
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
            required: sets::slot_required(family, slot),
            one_of: slot.one_of.clone(),
            default: slot.default,
            encoder: slot.encoder.clone(),
            choices: sets::slot_choices(doc, family, slot, disk),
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
    let optional_files = sets::optional_files(doc, family, disk);
    let total_bytes = (!files.is_empty()).then(|| bundle_bytes([(&files[..], &optional_files[..])]));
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
        defaults: match runs.profile(&family.engine, &family.id) {
            Some(profile) => Defaults {
                steps: Some(profile.steps),
                guidance: profile.guidance,
                sampler: profile.sampler.clone(),
                width: Some(profile.width),
                height: Some(profile.height),
                ..family.defaults.clone()
            },
            None => family.defaults.clone(),
        },
        presets: family.presets.clone(),
        edition: family.edition.clone(),
        search_names: family.base.aliases.iter().chain(&family.base.civitai).chain(std::iter::once(&family.base.hf)).cloned().collect(),
        optional_files,
        lora_weight: family.defaults.lora_weight.unwrap_or(1.0),
        variants,
        selection: None,
        slots: slots(doc, family, disk),
        pick: picked.as_ref().map(|picked| PickView { quant: picked.chosen.variant.quant.clone(), reason: picked.reason, text: words::pick(picked.reason), fit: picked.fit, need: picked.need, offload: picked.offload }),
        total_bytes,
        files_total: files.len(),
        files_on_disk: on_disk(&files),
        complete: !files.is_empty() && lacking.is_empty(),
        missing_bytes: lacking.iter().map(|file| file.bytes).sum(),
        missing: lacking,
        blocking: blocking.into_iter().map(named).collect(),
        files,
    }
}

/// The runtime can use an installed vision tower even when it isn't included in a
/// normal install. Filter per member *before* deduplication: another member of the
/// same set (Fibo Edit) can include this same tower by default.
fn bundle_bytes<'a>(members: impl IntoIterator<Item = (&'a [PartFile], &'a [PartFile])>) -> u64 {
    let mut seen = HashSet::new();
    let mut bytes = 0;
    for (parts, optional) in members {
        for part in parts {
            if !part.required && optional.iter().any(|item| item.id == part.id) {
                continue;
            }
            if seen.insert(&part.id) {
                bytes += part.bytes;
            }
        }
    }
    bytes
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
        category_labels: set.category_labels.clone(),
        families: set.families.clone(),
        for_gb: set.for_gb.clone(),
        compat: compat::of_set(doc, set, runs),
        wont_run: members.iter().filter(|family| family.compat.state != compat::State::Works).map(|family| family.id.clone()).collect(),
        recommended: recommended == Some(set.id.as_str()),
        fit: members.iter().filter_map(|family| family.pick.as_ref().map(|pick| pick.fit)).max_by_key(order),
        total_bytes: (!files.is_empty() && members.len() == set.families.len() && members.iter().all(|family| !family.files.is_empty()))
            .then(|| bundle_bytes(members.iter().map(|member| (&member.files[..], &member.optional_files[..])))),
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
