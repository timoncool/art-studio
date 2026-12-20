import { activationWords } from "../../../../lib/catalog";
import type { Asset, ModelCard, Refusal } from "../../../../lib/art";
import { exampleLoras } from "../../../models/modelsLogic";

export const DEFAULT_WEIGHT = 0.75;
export const WEIGHT_MIN = -4;
export const WEIGHT_MAX = 4;

/** A LoRA of the stack with what the form needs to know about it without the service. */
export type Entry = {
  asset: string;
  name: string;
  family: string | null;
  alsoFits?: string[];
  base: string | null;
  triggers: string[];
  weight: number;
  enabled: boolean;
  /** Switched off by a change of the model, not by the person: only such a LoRA comes back by itself. */
  autoOff: boolean;
};

/** How a LoRA stands to a model; the first two decide `lora_unsupported` and `lora_wrong_family` of the service. */
export type Fit = "ok" | "unknown" | "unsupported" | "wrong_family";

export function fitOf(model: ModelCard | undefined, family: string | null, alsoFits?: string[]): Fit {
  if (!model) return "ok";
  if (!model.caps.lora) return "unsupported";
  if (family === null) return "unknown";
  return family === model.family || alsoFits?.includes(model.family) ? "ok" : "wrong_family";
}

export const stops = (fit: Fit): boolean => fit === "unsupported" || fit === "wrong_family";

/** The service's refusals that name one LoRA of the recipe: its file would change nothing on the model. */
export const LORA_REFUSALS: readonly string[] = ["lora_not_matching", "lora_not_applied"];

/** A refusal the window heard (a plan, a press, a picture that ended in an error) with its words in the window's language. */
export type Heard = { refusal: Refusal; text: string | null };

/** The words of the first refusal that names this LoRA, or null when none does. */
export function refusalOf(asset: string, heard: Heard[]): string | null {
  const found = heard.find((one) => one.refusal.asset === asset && one.refusal.code !== undefined && LORA_REFUSALS.includes(one.refusal.code));
  return found ? found.text ?? found.refusal.code ?? null : null;
}

export function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_WEIGHT;
  return Math.round(Math.min(WEIGHT_MAX, Math.max(WEIGHT_MIN, value)) * 100) / 100;
}

export const weightText = (weight: number): string => String(weight);

// The edit adapter was trained for two evaluations without CFG. Do not match
// by filename: numerous unrelated adapters are named pytorch_lora_weights.
export function recommendedEdit(asset: Asset | undefined, model: ModelCard | undefined) {
  if (model?.family !== "fibo2-edit-turbo" || asset?.family !== model.family || asset.kind !== "lora" ||
      asset.sha256 !== "115e574e040a9cd61a5646c84678010ae4142f4929bfbc51314bb2b652d61a45" ||
      asset.bytes !== 538811072) return null;
  return { steps: "2", guidance: "1" };
}

export function recommendedWeight(asset: Asset | undefined, familyWeight?: number, target?: string): number {
  // Fine Manga Sketch was trained on Krea Base. On Turbo the family
  // default clips to white; use the tested starting point on first add only.
  if (target === "krea2-turbo" && asset?.family === target &&
      asset.sha256 === "142c40804923d419003de9eea0b7e2fd8a8ca69e0e85011f582cb454255e8301") return 0.4;
  // The H3 variant lists a separate P-H3 recipe. Don't borrow the examples'
  // settings or trigger from the author's Krea / Qwen variants.
  if (target === "p-h3-image" && asset?.also_fits?.includes(target) &&
      asset.sha256 === "1ff65dc8e810abfc282c7dcbfb60906645e7ce5756c7af62ed2998ba21f87186") return 0.9;
  if (asset) {
    const name = asset.name.trim().toLocaleLowerCase();
    for (const example of asset.examples) {
      const own = exampleLoras(example).find((lora) => lora.name.toLocaleLowerCase() === name && lora.weight !== null);
      if (own?.weight != null) return clampWeight(own.weight);
    }
  }
  return familyWeight !== undefined && Number.isFinite(familyWeight) ? clampWeight(familyWeight) : DEFAULT_WEIGHT;
}

export function entryOf(asset: Asset, weight = DEFAULT_WEIGHT): Entry {
  return { asset: asset.id, name: asset.name, family: asset.family, alsoFits: asset.also_fits, base: asset.base, triggers: activationWords(asset.triggers), weight, enabled: true, autoOff: false };
}

/** The entry with what the installed file says now; the weight and the switches stay the person's. */
export function refreshed(entry: Entry, asset: Asset): Entry {
  return { ...entry, name: asset.name, family: asset.family, alsoFits: asset.also_fits, base: asset.base, triggers: activationWords(asset.triggers) };
}

const WORD = String.raw`[\p{L}\p{N}_]`;
const pattern = (word: string) => new RegExp(`(^|[^\\p{L}\\p{N}_])${word.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${WORD})`, "iu");

/** Whether the prompt already holds the whole phrase, whatever its case. */
export const hasWord = (prompt: string, word: string): boolean => word.trim() !== "" && pattern(word).test(prompt);

const unique = (words: string[]): string[] => {
  const seen = new Set<string>();
  return words.map((word) => word.trim()).filter((word) => word !== "" && !seen.has(word.toLowerCase()) && !!seen.add(word.toLowerCase()));
};

/** The prompt with the words it lacks put at its end; `added` names them. */
export function withTriggers(prompt: string, words: string[]): { prompt: string; added: string[] } {
  const added = unique(words).filter((word) => !hasWord(prompt, word));
  if (added.length === 0) return { prompt, added };
  const base = prompt.replace(/[\s,]+$/u, "");
  return { prompt: base ? `${base}, ${added.join(", ")}` : added.join(", "), added };
}

/** The prompt without the phrase and the one separator next to it (a comma, or the spaces of a plain run); the rest of the text stays as written. */
export function withoutWord(prompt: string, word: string): string {
  if (word.trim() === "") return prompt;
  const found = pattern(word).exec(prompt);
  if (!found) return prompt;
  const start = found.index + found[1].length;
  const end = found.index + found[0].length;
  const before = prompt.slice(0, start);
  const after = prompt.slice(end);
  const comma = after.match(/^[ \t]*,[ \t]*/);
  if (comma) return before + after.slice(comma[0].length);
  const lead = before.match(/[ \t]*,[ \t]*$/);
  if (lead) return before.slice(0, before.length - lead[0].length) + after;
  const space = after.match(/^[ \t]+/);
  if (space) return before + after.slice(space[0].length);
  return before.replace(/[ \t]+$/, "") + after;
}

export const enabledOf = (entries: Entry[]): Entry[] => entries.filter((entry) => entry.enabled);

/** The words of every switched-on LoRA, each once. */
export const triggersOf = (entries: Entry[]): string[] => unique(enabledOf(entries).flatMap((entry) => entry.triggers));

/** The recipe's LoRAs: the ones switched on, in the stack's order; a switched-off one stays in the stack only. */
export const lorasOf = (entries: Entry[]): { asset: string; weight: number }[] => enabledOf(entries).map((entry) => ({ asset: entry.asset, weight: entry.weight }));

/** The closed row's line: how many, and who with which weight. */
export function summaryOf(entries: Entry[]): { number: number; list: string } | null {
  const on = enabledOf(entries);
  if (on.length === 0) return null;
  return { number: on.length, list: on.map((entry) => `${entry.name} ${weightText(entry.weight)}`).join(", ") };
}

/** Puts the stack in line with a model: what it cannot take goes off by itself, what went off that way comes back. */
export function reconcile(entries: Entry[], model: ModelCard | undefined): { entries: Entry[]; off: Entry[]; back: Entry[] } {
  const off: Entry[] = [];
  const back: Entry[] = [];
  const next = entries.map((entry) => {
    const stopped = stops(fitOf(model, entry.family, entry.alsoFits));
    if (stopped && entry.enabled) {
      off.push(entry);
      return { ...entry, enabled: false, autoOff: true };
    }
    if (!stopped && !entry.enabled && entry.autoOff) {
      back.push(entry);
      return { ...entry, enabled: true, autoOff: false };
    }
    return entry;
  });
  return { entries: next, off, back };
}

export type Pick = { asset: Asset; fit: Fit };

const matches = (asset: Asset, text: string): boolean => {
  const needle = text.trim().toLowerCase();
  return needle === "" || [asset.name, folderOf(asset), asset.base ?? "", ...asset.triggers.map((one) => one.word)].some((part) => part.toLowerCase().includes(needle));
};

/** The picker's order: compatible LoRAs (recent first), then the remaining matches. */
export function pickerItems(assets: Asset[], model: ModelCard | undefined, text: string, recent: string[]): Pick[] {
  return pickerGroups(assets, model, text, recent).flatMap((group) => group.picks);
}

/** The folder of a LoRA under `models/lora`, with `/`; empty for one that lies loose in it. */
export function folderOf(asset: Asset): string {
  const parts = asset.file.split("/");
  const at = parts.indexOf("lora");
  return parts.slice(at >= 0 ? at + 1 : 0, -1).join("/");
}

/** A run of the picker: the recent LoRAs, or the LoRAs of one folder. */
export type Group = { id: string; recent: boolean; folder: string; picks: Pick[] };

/** Each folder can have two groups so its other picks never precede compatible picks from another folder. */
export function pickerGroups(assets: Asset[], model: ModelCard | undefined, text: string, recent: string[]): Group[] {
  const picks = assets.filter((asset) => matches(asset, text)).map((asset) => ({ asset, fit: fitOf(model, asset.family, asset.also_fits) }));
  const groups: Group[] = [];
  const recentPicks = recent.flatMap((id) => picks.filter((pick) => pick.fit === "ok" && pick.asset.id === id));
  if (recentPicks.length > 0) groups.push({ id: "recent", recent: true, folder: "", picks: recentPicks });
  const compatible = picks.filter((pick) => pick.fit === "ok" && !recent.includes(pick.asset.id));
  const remaining = picks.filter((pick) => pick.fit !== "ok");
  for (const [prefix, folderPicks] of [["folder", compatible], ["other", remaining]] as const) {
    const folders = [...new Set(folderPicks.map((pick) => folderOf(pick.asset)))].sort((a, b) => a.localeCompare(b));
    for (const folder of folders) {
      groups.push({
        id: `${prefix}:${folder}`, recent: false, folder,
        picks: folderPicks.filter((pick) => folderOf(pick.asset) === folder).sort((a, b) => a.asset.name.localeCompare(b.asset.name)),
      });
    }
  }
  return groups;
}

/** The place in the walked order where the group before or after the one holding `at` begins; `at` itself when there is no such group. */
export function groupJump(groups: Group[], at: number, direction: 1 | -1): number {
  let start = 0;
  const starts = groups.map((group) => { const first = start; start += group.picks.length; return first; });
  const here = starts.reduce((found, first, index) => (first <= at ? index : found), 0);
  const next = here + direction;
  return next < 0 || next >= groups.length ? at : starts[next];
}
