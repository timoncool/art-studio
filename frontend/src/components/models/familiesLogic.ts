import type { ParseKeys } from "i18next";
import type { SetupComponent } from "../../lib/api";
import type { ModelCard } from "../../lib/art";
import type { CompatState, FamilyView, Fit, InstallAsk, Overview, PartFile, SetView, Variant } from "../../lib/families";

const GIB = 1024 ** 3;

export type Tone = "good" | "warn" | "bad" | "quiet";
export type FitMark = { key: ParseKeys; tone: Tone };

export function fitMark(fit: Fit): FitMark {
  switch (fit) {
    case "fits": return { key: "models.fit.fits", tone: "good" };
    case "fits_with_swap": return { key: "models.fit.swap", tone: "good" };
    case "fits_with_offload": return { key: "models.fit.offload", tone: "warn" };
    case "no_card": return { key: "models.fit.noCard", tone: "warn" };
    case "does_not_fit": return { key: "models.fit.no", tone: "bad" };
  }
}

export function compatMark(state: CompatState): FitMark {
  switch (state) {
    case "works": return { key: "models.compat.works", tone: "good" };
    case "installs_wont_run": return { key: "models.compat.wontRun", tone: "warn" };
    case "not_supported": return { key: "models.compat.notSupported", tone: "bad" };
  }
}

export function leastGb(bytes: number | null): number | null {
  if (bytes === null || bytes <= 0) return null;
  return Math.max(1, Math.floor((bytes + GIB / 2) / GIB));
}

export type Count = { done: number; total: number; complete: boolean };
export function countOf(one: Pick<FamilyView | SetView, "files_on_disk" | "files_total" | "complete">): Count {
  return { done: one.files_on_disk, total: one.files_total, complete: one.complete };
}

/** An earlier revision is on disk, so it is not missing. */
export function absent(files: PartFile[]): PartFile[] {
  return files.filter((file) => file.presence === "missing");
}

export function sumBytes(files: PartFile[]): number {
  return files.reduce((n, file) => n + file.bytes, 0);
}

export type QuantMark = "picked" | "installed" | null;
export function quantMark(variant: Pick<Variant, "picked" | "installed">): QuantMark {
  if (variant.picked) return "picked";
  return variant.installed ? "installed" : null;
}

export function chosenVariant(family: FamilyView, chosen: string | null): Variant | null {
  const named = chosen === null ? undefined : family.variants.find((variant) => variant.quant === chosen);
  return named ?? family.variants.find((variant) => variant.picked) ?? null;
}

export function quantAsk(family: FamilyView, chosen: string | null): string | undefined {
  const variant = chosenVariant(family, chosen);
  const picked = family.variants.find((one) => one.picked);
  return variant && picked && variant.quant !== picked.quant ? variant.quant : undefined;
}

export type EngineNeed = { id: string; name: string; size: number }[];

type CardParts = Pick<ModelCard, "family" | "components">;
type SetupParts = Pick<SetupComponent, "id" | "name" | "size" | "installed">;

export function engineNeed(family: FamilyView, cards: CardParts[], components: SetupParts[]): EngineNeed {
  const own = new Set([...family.files, ...family.variants.flatMap((variant) => variant.files), ...family.slots.flatMap((slot) => slot.choices)].map((file) => file.id));
  const ids = [...new Set(cards.filter((card) => card.family === family.id).flatMap((card) => card.components))].filter((id) => !own.has(id));
  return ids
    .map((id) => components.find((component) => component.id === id))
    .filter((component): component is SetupParts => !!component && !component.installed)
    .map((component) => ({ id: component.id, name: component.name, size: component.size }));
}

export const engineBytes = (need: EngineNeed): number => need.reduce((n, part) => n + part.size, 0);

export function mergeEngines(needs: EngineNeed[]): EngineNeed {
  const merged: EngineNeed = [];
  for (const part of needs.flat()) if (!merged.some((one) => one.id === part.id)) merged.push(part);
  return merged;
}

/** `exact` is false when the service still chooses some files (a quantization other than the program's pick): `bytes` and `files` are then a lower bound. */
export type Consent = { ask: InstallAsk; name: string; bytes: number; free: number | null; fits: boolean | null; files: string[]; exact: boolean };

export const isEmpty = (consent: Pick<Consent, "files">): boolean => consent.files.length === 0;

export function consentFor(overview: Pick<Overview, "free_bytes">, ask: InstallAsk, name: string, files: PartFile[], engine: EngineNeed = [], update = false, exact = true): Consent {
  const wanted = ask.only ? files.filter((file) => ask.only?.includes(file.id)) : files;
  const fetched = wanted.filter((file, at) => (file.presence === "missing" || (update && file.presence === "outdated")) && wanted.findIndex((other) => other.id === file.id) === at);
  const builds = ask.only ? [] : engine;
  const bytes = sumBytes(fetched) + engineBytes(builds);
  const free = overview.free_bytes;
  return { ask, name, bytes, free, fits: free === null ? null : bytes <= free, files: [...builds.map((part) => part.name), ...fetched.map((file) => file.name)], exact };
}

/**
 * `files` is the install's exact list only at the program's pick (`exact`). At another quantization the service
 * chooses the shared parts (the encoder) again, so only the variant's own files are known and every figure
 * built on them is a lower bound.
 */
export type Wanted = { variant: Variant | null; exact: boolean; files: PartFile[]; missing: PartFile[]; missingBytes: number; done: number; total: number; complete: boolean };
export function wantedOf(family: FamilyView, chosen: string | null): Wanted {
  const variant = chosenVariant(family, chosen);
  const exact = !variant || variant.picked;
  const files = exact || !variant ? family.files : variant.files;
  const missing = absent(files);
  return { variant, exact, files, missing, missingBytes: sumBytes(missing), done: files.length - missing.length, total: files.length, complete: missing.length === 0 };
}

export function lacksNames(family: FamilyView | null): string[] {
  return family ? wantedOf(family, null).missing.map((file) => file.name) : [];
}

export function cardLacks(overview: Pick<Overview, "families"> | null, card: Pick<ModelCard, "place" | "family">): string[] {
  return card.place === "local" ? lacksNames(familyOf(overview, card.family)) : [];
}

export function consentOfFamily(overview: Overview, family: FamilyView, chosen: string | null, only?: string[], engine: EngineNeed = []): Consent {
  const quant = quantAsk(family, chosen);
  const wanted = wantedOf(family, chosen);
  const named = wanted.exact ? only : undefined;
  return consentFor(overview, { family: family.id, ...(quant ? { quant } : {}), ...(named ? { only: named } : {}) }, family.name, wanted.files, engine, false, wanted.exact);
}

export function consentOfSet(overview: Overview, set: SetView, engine: EngineNeed = []): Consent {
  return consentFor(overview, { set: set.id }, set.name, set.missing, engine);
}

export function engineOf(overview: Overview, ask: InstallAsk, cards: CardParts[], components: SetupParts[]): EngineNeed {
  if (ask.only) return [];
  const set = overview.sets.find((one) => one.id === ask.set);
  const members = ask.family ? [familyOf(overview, ask.family)] : set ? membersOf(overview, set) : [];
  return mergeEngines(members.filter((one): one is FamilyView => !!one).map((one) => engineNeed(one, cards, components)));
}

export function consentOfUpdate(overview: Overview, last: Consent, engine: EngineNeed): Consent | null {
  const ask = { ...last.ask, update: true };
  const set = overview.sets.find((one) => one.id === ask.set);
  const family = familyOf(overview, ask.family);
  if (ask.family ? !family : !set) return null;
  const wanted = family ? wantedOf(family, ask.quant ?? null) : null;
  const listed = wanted ? wanted.files : set ? membersOf(overview, set).flatMap((member) => member.files) : [];
  const files = listed.filter((one, at) => listed.findIndex((other) => other.id === one.id) === at);
  return consentFor(overview, ask, last.name, files, engine, true, wanted?.exact ?? true);
}

export function usableCard<Card extends Pick<ModelCard, "family" | "unavailable">>(family: Pick<FamilyView, "id">, cards: Card[]): Card | null {
  return cards.find((card) => card.family === family.id && !card.unavailable) ?? null;
}

/** Empty values ask for the chosen model's own steps, guidance and sampler (decision 43). */
export const OWN_SETTINGS = { steps: "", guidance: "", sampler: "" } as const;

export function familyOf(overview: Pick<Overview, "families"> | null, id: string | undefined): FamilyView | null {
  if (!overview || !id) return null;
  return overview.families.find((family) => family.id === id) ?? null;
}

export function membersOf(overview: Pick<Overview, "families">, set: SetView): FamilyView[] {
  return set.families.map((id) => overview.families.find((family) => family.id === id)).filter((family): family is FamilyView => !!family);
}

export function listed(family: FamilyView): boolean {
  return family.files_total > 0;
}

export type Stop = { slot: string; text: string; ids: string[] };
export function stopsOf(family: FamilyView | null): Stop[] {
  if (!family) return [];
  return family.blocking.map((block) => {
    const part = family.missing.find((file) => file.required && file.slot === block.slot);
    return { slot: block.slot, text: block.text, ids: part ? [part.id] : [] };
  });
}

export type SlotChoice = { slot: string; label: string; required: boolean; taken: PartFile | null; others: PartFile[] };
export function slotChoices(family: FamilyView): SlotChoice[] {
  return family.slots
    .filter((slot) => slot.choices.length > 1)
    .map((slot) => {
      const taken = family.files.find((file) => file.slot === slot.slot) ?? null;
      return { slot: slot.slot, label: slot.label, required: slot.required, taken, others: slot.choices.filter((file) => file.id !== taken?.id) };
    });
}

export type PartLine = { id: string; name: string; bytes: number; present: boolean; required: boolean; slot: string | null };
export function partLines(files: PartFile[]): PartLine[] {
  return files.map((file) => ({ id: file.id, name: file.name, bytes: file.bytes, present: file.presence !== "missing", required: file.required, slot: file.slot }));
}

export function formatText(overview: Pick<Overview, "formats">, id: string): string {
  return overview.formats.find((format) => format.id === id)?.text ?? "";
}

export type Criteria = { bytes: number | null; quant: string | null; licence: string | null; onRequest: boolean; steps: number | null };
export function criteriaOf(family: FamilyView, chosen: string | null): Criteria {
  const variant = chosenVariant(family, chosen);
  return { bytes: variant?.bytes ?? null, quant: variant?.quant ?? null, licence: family.licence.name, onRequest: family.access === "on_request", steps: family.defaults.steps };
}

export function recommendedSet(overview: Overview): SetView | null {
  return overview.sets.find((set) => set.id === overview.recommended_set) ?? null;
}

export function recommendedIn(overview: Overview, family: FamilyView): boolean {
  const set = recommendedSet(overview);
  return !!set && set.families.includes(family.id);
}
