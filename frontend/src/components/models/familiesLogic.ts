import type { ParseKeys } from "i18next";
import type { SetupComponent } from "../../lib/api";
import type { ModelCard } from "../../lib/art";
import type { CompatState, FamilyView, Fit, InstallAsk, Overview, PartFile, SetView, Variant } from "../../lib/families";

const GIB = 1024 ** 3;

/** The tone of a mark: the colour token it takes. */
export type Tone = "good" | "warn" | "bad" | "quiet";
export type FitMark = { key: ParseKeys; tone: Tone };

/** How a model stands against this card's memory, as the card line says it. */
export function fitMark(fit: Fit): FitMark {
  switch (fit) {
    case "fits": return { key: "models.fit.fits", tone: "good" };
    case "fits_with_swap": return { key: "models.fit.swap", tone: "good" };
    case "fits_with_offload": return { key: "models.fit.offload", tone: "warn" };
    case "no_card": return { key: "models.fit.noCard", tone: "warn" };
    case "does_not_fit": return { key: "models.fit.no", tone: "bad" };
  }
}

/** The three honest states of a model on this build, as the label of its plate. */
export function compatMark(state: CompatState): FitMark {
  switch (state) {
    case "works": return { key: "models.compat.works", tone: "good" };
    case "installs_wont_run": return { key: "models.compat.wontRun", tone: "warn" };
    case "not_supported": return { key: "models.compat.notSupported", tone: "bad" };
  }
}

/** "At least N GB": the smallest card the model draws on, in the whole gigabytes cards are sold by; null when the model lists no files. */
export function leastGb(bytes: number | null): number | null {
  if (bytes === null || bytes <= 0) return null;
  return Math.max(1, Math.floor((bytes + GIB / 2) / GIB));
}

/** What the card of a family or set says about files: "N of M files", or that the whole set is on disk. */
export type Count = { done: number; total: number; complete: boolean };
export function countOf(one: Pick<FamilyView | SetView, "files_on_disk" | "files_total" | "complete">): Count {
  return { done: one.files_on_disk, total: one.files_total, complete: one.complete };
}

/** The files of a list that are not on disk. A file that is an earlier revision is on disk and is not missing. */
export function absent(files: PartFile[]): PartFile[] {
  return files.filter((file) => file.presence === "missing");
}

export function sumBytes(files: PartFile[]): number {
  return files.reduce((n, file) => n + file.bytes, 0);
}

/** The mark a quantization carries in the choice: the one the program takes for this card, the one on disk, or none. */
export type QuantMark = "picked" | "installed" | null;
export function quantMark(variant: Pick<Variant, "picked" | "installed">): QuantMark {
  if (variant.picked) return "picked";
  return variant.installed ? "installed" : null;
}

/** The quantization the install is asked for: the person's choice when it names a variant of the family, else the program's pick. */
export function chosenVariant(family: FamilyView, chosen: string | null): Variant | null {
  const named = chosen === null ? undefined : family.variants.find((variant) => variant.quant === chosen);
  return named ?? family.variants.find((variant) => variant.picked) ?? null;
}

/** Whether the set of files a person asks for is the program's own pick: then the install names no quantization. */
export function quantAsk(family: FamilyView, chosen: string | null): string | undefined {
  const variant = chosenVariant(family, chosen);
  const picked = family.variants.find((one) => one.picked);
  return variant && picked && variant.quant !== picked.quant ? variant.quant : undefined;
}

/** The engine builds an install without `only` fetches ahead of the model's files: the downloads not on disk, each with its size. */
export type EngineNeed = { id: string; name: string; size: number }[];

type CardParts = Pick<ModelCard, "family" | "components">;
type SetupParts = Pick<SetupComponent, "id" | "name" | "size" | "installed">;

/** The downloads of a family's cards that are not its files (the engine builds) and are not installed. */
export function engineNeed(family: FamilyView, cards: CardParts[], components: SetupParts[]): EngineNeed {
  const own = new Set([...family.files, ...family.variants.flatMap((variant) => variant.files), ...family.slots.flatMap((slot) => slot.choices)].map((file) => file.id));
  const ids = [...new Set(cards.filter((card) => card.family === family.id).flatMap((card) => card.components))].filter((id) => !own.has(id));
  return ids
    .map((id) => components.find((component) => component.id === id))
    .filter((component): component is SetupParts => !!component && !component.installed)
    .map((component) => ({ id: component.id, name: component.name, size: component.size }));
}

export const engineBytes = (need: EngineNeed): number => need.reduce((n, part) => n + part.size, 0);

/** What a consent asks for: the builds of the families once each, as the service counts them. */
export function mergeEngines(needs: EngineNeed[]): EngineNeed {
  const merged: EngineNeed = [];
  for (const part of needs.flat()) if (!merged.some((one) => one.id === part.id)) merged.push(part);
  return merged;
}

/** What one click installs, as the question before it shows it. */
export type Consent = { ask: InstallAsk; name: string; bytes: number; free: number | null; fits: boolean; files: string[] };

/** A consent with nothing to fetch asks for nothing: the dialog does not offer it. */
export const isEmpty = (consent: Pick<Consent, "files">): boolean => consent.files.length === 0;

export function consentFor(overview: Pick<Overview, "free_bytes">, ask: InstallAsk, name: string, files: PartFile[], engine: EngineNeed = [], update = false): Consent {
  const wanted = ask.only ? files.filter((file) => ask.only?.includes(file.id)) : files;
  const fetched = wanted.filter((file, at) => (file.presence === "missing" || (update && file.presence === "outdated")) && wanted.findIndex((other) => other.id === file.id) === at);
  const builds = ask.only ? [] : engine;
  const bytes = sumBytes(fetched) + engineBytes(builds);
  const free = overview.free_bytes;
  return { ask, name, bytes, free, fits: free === null || bytes <= free, files: [...builds.map((part) => part.name), ...fetched.map((file) => file.name)] };
}

/** What a family asks for at a quantization: the files its install puts on disk, what of them is missing, and the count of its card. */
export type Wanted = { variant: Variant | null; files: PartFile[]; missing: PartFile[]; missingBytes: number; done: number; total: number; complete: boolean };
export function wantedOf(family: FamilyView, chosen: string | null): Wanted {
  const variant = chosenVariant(family, chosen);
  const files = variant ? filesWith(family, variant) : family.files;
  const missing = absent(files);
  return { variant, files, missing, missingBytes: sumBytes(missing), done: files.length - missing.length, total: files.length, complete: missing.length === 0 };
}

/** The consent for a family with the quantization chosen. */
export function consentOfFamily(overview: Overview, family: FamilyView, chosen: string | null, only?: string[], engine: EngineNeed = []): Consent {
  const quant = quantAsk(family, chosen);
  return consentFor(overview, { family: family.id, ...(quant ? { quant } : {}), ...(only ? { only } : {}) }, family.name, wantedOf(family, chosen).files, engine);
}

export function consentOfSet(overview: Overview, set: SetView, families: FamilyView[], engine: EngineNeed = []): Consent {
  return consentFor(overview, { set: set.id }, set.name, set.missing.length > 0 ? set.missing : families.flatMap((family) => family.missing), engine);
}

/** The engine builds the install of `ask` fetches: the family's, or those of every family of the set. */
export function engineOf(overview: Overview, ask: InstallAsk, cards: CardParts[], components: SetupParts[]): EngineNeed {
  if (ask.only) return [];
  const set = overview.sets.find((one) => one.id === ask.set);
  const members = ask.family ? [familyOf(overview, ask.family)] : set ? membersOf(overview, set) : [];
  return mergeEngines(members.filter((one): one is FamilyView => !!one).map((one) => engineNeed(one, cards, components)));
}

/** The question "update the files that are an earlier revision" for an install that was answered: the same target with `update` on. */
export function consentOfUpdate(overview: Overview, last: Consent, engine: EngineNeed): Consent | null {
  const ask = { ...last.ask, update: true };
  const set = overview.sets.find((one) => one.id === ask.set);
  const family = familyOf(overview, ask.family);
  if (ask.family ? !family : !set) return null;
  const listed = family ? wantedOf(family, ask.quant ?? null).files : set ? membersOf(overview, set).flatMap((member) => member.files) : [];
  const files = listed.filter((one, at) => listed.findIndex((other) => other.id === one.id) === at);
  return consentFor(overview, ask, last.name, files, engine, true);
}

/** The card of an installed model of the family that can run, which "Apply settings" puts in the Create form. */
export function usableCard<Card extends Pick<ModelCard, "family" | "unavailable">>(family: Pick<FamilyView, "id">, cards: Card[]): Card | null {
  return cards.find((card) => card.family === family.id && !card.unavailable) ?? null;
}

/** What "Apply settings" gives the Create form: empty values, which ask for the chosen model's own steps, guidance and sampler (decision 43). */
export const OWN_SETTINGS = { steps: "", guidance: "", sampler: "" } as const;

/** The files an install of `variant` puts on disk: its own files and the parts the program's pick shares with it. */
export function filesWith(family: FamilyView, variant: Variant): PartFile[] {
  const picked = family.variants.find((one) => one.picked);
  const own = new Set((picked?.files ?? []).map((file) => file.id));
  return [...family.files.filter((file) => !own.has(file.id)), ...variant.files];
}

/** The family a model of the Create form belongs to. */
export function familyOf(overview: Pick<Overview, "families"> | null, id: string | undefined): FamilyView | null {
  if (!overview || !id) return null;
  return overview.families.find((family) => family.id === id) ?? null;
}

/** The sets a family stands in, for the chips of the Models screen. */
export function setsOf(overview: Pick<Overview, "sets">, family: string): SetView[] {
  return overview.sets.filter((set) => set.families.includes(family));
}

/** Families of a set in the catalogue's own order. */
export function membersOf(overview: Pick<Overview, "families">, set: SetView): FamilyView[] {
  return set.families.map((id) => overview.families.find((family) => family.id === id)).filter((family): family is FamilyView => !!family);
}

/** A family that lists files, and so has a card to show. */
export function listed(family: FamilyView): boolean {
  return family.files_total > 0;
}

/** The slot texts a launch is stopped by: a required part that is not on disk, named, with the one click that fetches it. */
export type Stop = { slot: string; text: string; ids: string[] };
export function stopsOf(family: FamilyView | null): Stop[] {
  if (!family) return [];
  return family.blocking.map((block) => {
    const part = family.missing.find((file) => file.required && file.slot === block.slot);
    return { slot: block.slot, text: block.text, ids: part ? [part.id] : [] };
  });
}

/** A slot where the family has more than one file to choose among, with the file the program takes. */
export type SlotChoice = { slot: string; label: string; required: boolean; taken: PartFile | null; others: PartFile[] };
export function slotChoices(family: FamilyView): SlotChoice[] {
  return family.slots
    .filter((slot) => slot.choices.length > 1)
    .map((slot) => {
      const taken = family.files.find((file) => file.slot === slot.slot) ?? slot.choices.find((file) => file.presence !== "missing") ?? slot.choices[0] ?? null;
      return { slot: slot.slot, label: slot.label, required: slot.required, taken, others: slot.choices.filter((file) => file.id !== taken?.id) };
    });
}

/** A slot's file as a line of the parts list: what it is for, its size and whether it is on disk. */
export type PartLine = { id: string; name: string; bytes: number; present: boolean; required: boolean; slot: string | null };
export function partLines(files: PartFile[]): PartLine[] {
  return files.map((file) => ({ id: file.id, name: file.name, bytes: file.bytes, present: file.presence !== "missing", required: file.required, slot: file.slot }));
}

/** The weight format's text in the catalogue, by id; empty when the catalogue lacks it. */
export function formatText(overview: Pick<Overview, "formats">, id: string): string {
  return overview.formats.find((format) => format.id === id)?.text ?? "";
}

/** The access line of a family: its licence name and whether the files need an accepted licence on the site. */
export type AccessLine = { licence: string | null; url: string | null; onRequest: boolean };
export function accessOf(family: Pick<FamilyView, "licence" | "access" | "original_access">): AccessLine {
  return { licence: family.licence.name, url: family.licence.url, onRequest: family.access === "on_request" };
}

/** The criteria a card shows for choosing a model: size and quant, licence and access, steps. */
export type Criteria = { bytes: number | null; quant: string | null; licence: string | null; onRequest: boolean; steps: number | null };
export function criteriaOf(family: FamilyView, chosen: string | null): Criteria {
  const variant = chosenVariant(family, chosen);
  return { bytes: variant?.bytes ?? null, quant: variant?.quant ?? null, licence: family.licence.name, onRequest: family.access === "on_request", steps: family.defaults.steps };
}

/** The set the catalogue recommends for this card, when one works here. */
export function recommendedSet(overview: Overview): SetView | null {
  return overview.sets.find((set) => set.id === overview.recommended_set) ?? null;
}

export function recommendedIn(overview: Overview, family: FamilyView): boolean {
  const set = recommendedSet(overview);
  return !!set && set.families.includes(family.id);
}
