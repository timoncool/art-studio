import type { Asset, ModelCard } from "../../../../lib/art";

export const DEFAULT_WEIGHT = 0.75;
export const WEIGHT_MIN = -4;
export const WEIGHT_MAX = 4;

/** A LoRA of the stack with what the form needs to know about it without the service. */
export type Entry = {
  asset: string;
  name: string;
  family: string | null;
  base: string | null;
  triggers: string[];
  weight: number;
  enabled: boolean;
  /** Switched off by a change of the model, not by the person: only such a LoRA comes back by itself. */
  autoOff: boolean;
};

/** How a LoRA stands to a model; the first two decide `lora_unsupported` and `lora_wrong_family` of the service. */
export type Fit = "ok" | "unknown" | "unsupported" | "wrong_family";

export function fitOf(model: ModelCard | undefined, family: string | null): Fit {
  if (!model) return "ok";
  if (!model.caps.lora) return "unsupported";
  if (family === null) return "unknown";
  return family === model.family ? "ok" : "wrong_family";
}

export const stops = (fit: Fit): boolean => fit === "unsupported" || fit === "wrong_family";

export function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_WEIGHT;
  return Math.round(Math.min(WEIGHT_MAX, Math.max(WEIGHT_MIN, value)) * 100) / 100;
}

export const weightText = (weight: number): string => String(Math.round(weight * 100) / 100);

export function entryOf(asset: Asset, weight = DEFAULT_WEIGHT): Entry {
  return { asset: asset.id, name: asset.name, family: asset.family, base: asset.base, triggers: asset.triggers.map((one) => one.word), weight, enabled: true, autoOff: false };
}

/** The entry with what the installed file says now; the weight and the switches stay the person's. */
export function refreshed(entry: Entry, asset: Asset): Entry {
  return { ...entry, name: asset.name, family: asset.family, base: asset.base, triggers: asset.triggers.map((one) => one.word) };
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

/** The prompt without the phrase and without the comma it leaves behind. */
export function withoutWord(prompt: string, word: string): string {
  if (!hasWord(prompt, word)) return prompt;
  return prompt.replace(pattern(word), "$1").replace(/,(\s*,)+/g, ",").replace(/\s+,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s{2,}/g, " ");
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
    const stopped = stops(fitOf(model, entry.family));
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
  return needle === "" || [asset.name, asset.base ?? "", ...asset.triggers.map((one) => one.word)].some((part) => part.toLowerCase().includes(needle));
};

/** The picker's order: what the model takes first, the recent ones ahead, what it cannot take last and grey. */
export function pickerItems(assets: Asset[], model: ModelCard | undefined, text: string, recent: string[]): Pick[] {
  const rank = (pick: Pick) => {
    const at = recent.indexOf(pick.asset.id);
    return [stops(pick.fit) ? 1 : 0, at < 0 ? recent.length : at] as const;
  };
  return assets
    .filter((asset) => matches(asset, text))
    .map((asset) => ({ asset, fit: fitOf(model, asset.family) }))
    .sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1] || a.asset.name.localeCompare(b.asset.name));
}
