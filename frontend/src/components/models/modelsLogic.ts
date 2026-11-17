import type { ModelCard, Size, SizeRule } from "../../lib/art";
import { CatalogFailure, type Example, type FileRef, type Kind, type Period, type Sort, type SourceInfo } from "../../lib/catalog";

export const TILE_MIN = 160;
export const TILE_MAX = 360;
export const TILE_DEFAULT = 220;
export const PAGE_SIZE = 40;
export const KINDS = [null, "checkpoint", "lora", "vae", "upscaler"] as const satisfies readonly (Kind | null)[];
export const PERIODS: Period[] = ["all_time", "year", "month", "week", "day"];

export type Filters = { text: string; kind: Kind | null; families: string[]; sort: Sort; period: Period };

// ---------------------------------------------------------------- the search field

export type Found = { kind: "text"; text: string } | { kind: "entry"; source: "civitai" | "hf"; id: string };

const CIVITAI_HOSTS = new Set(["civitai.com", "civitai.red"]);
const HF_HOSTS = new Set(["huggingface.co", "hf.co"]);
/** First path segments of Hugging Face that are sections of the site, not owners of repositories. */
const HF_SECTIONS = new Set(["datasets", "spaces", "models", "docs", "blog", "api", "join", "login", "settings", "pricing", "collections", "papers", "posts", "tasks", "learn", "chat", "organizations", "enterprise"]);
const REPO_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function address(text: string): URL | null {
  if (!/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\//i.test(text)) return null;
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
}

/** What the "find or add" field holds: a link to a model page of Civitai or Hugging Face, an `owner/name` id, or a word. */
export function recognise(input: string): Found {
  const text = input.trim();
  const url = address(text);
  if (url) {
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const parts = url.pathname.split("/").filter(Boolean);
    if (CIVITAI_HOSTS.has(host) && parts[0] === "models" && /^\d+$/.test(parts[1] ?? "")) return { kind: "entry", source: "civitai", id: parts[1] };
    if (HF_HOSTS.has(host) && parts.length >= 2 && !HF_SECTIONS.has(parts[0]) && REPO_PART.test(parts[0]) && REPO_PART.test(parts[1])) {
      return { kind: "entry", source: "hf", id: `${parts[0]}/${parts[1]}` };
    }
    return { kind: "text", text };
  }
  const [owner, name, ...rest] = text.split("/");
  if (rest.length === 0 && name !== undefined && REPO_PART.test(owner) && REPO_PART.test(name)) return { kind: "entry", source: "hf", id: text };
  return { kind: "text", text };
}

// ---------------------------------------------------------------- the query

/** The families a source can be asked for at once: all of the chosen ones, or one where a search names one base. */
export function familiesFor(source: Pick<SourceInfo, "many_families">, chosen: string[]): string[] {
  return source.many_families ? chosen : chosen.slice(0, 1);
}

export function filtersFor(source: Pick<SourceInfo, "many_families" | "sorts">, programFamilies: string[]): Filters {
  return { text: "", kind: null, families: familiesFor(source, programFamilies), sort: source.sorts[0], period: "all_time" };
}

/** A click on a family chip: several stay chosen where the source takes several, else the click replaces the choice. */
export function toggleFamily(source: Pick<SourceInfo, "many_families">, chosen: string[], id: string): string[] {
  if (chosen.includes(id)) return chosen.filter((one) => one !== id);
  return source.many_families ? [...chosen, id] : [id];
}

/** The query string of `/catalog/search`; a field the source does not have is not sent. */
export function searchQuery(source: Pick<SourceInfo, "id" | "periods" | "adult_toggle">, filters: Filters, adult: boolean, cursor: string | null): string {
  const query = new URLSearchParams({ source: source.id });
  const text = filters.text.trim();
  if (text) query.set("text", text);
  if (filters.kind) query.set("kind", filters.kind);
  if (filters.families.length) query.set("family", filters.families.join(","));
  query.set("sort", filters.sort);
  if (source.periods) query.set("period", filters.period);
  if (source.adult_toggle && adult) query.set("adult", "1");
  if (cursor) query.set("cursor", cursor);
  query.set("limit", String(PAGE_SIZE));
  return query.toString();
}

// ---------------------------------------------------------------- tiles

const BLUR_PER_LEVEL = [0, 0.05, 0.08, 0.11, 0.14];

/** The blur radius of a cover in pixels: none with "18+" on or for a safe picture, else wider for a higher level and a larger tile. */
export function blurRadius(level: number, tile: number, adult: boolean): number {
  if (adult || level <= 0) return 0;
  return Math.round(tile * BLUR_PER_LEVEL[Math.min(level, BLUR_PER_LEVEL.length - 1)]);
}

export function clampTile(value: number): number {
  return Number.isFinite(value) ? Math.min(TILE_MAX, Math.max(TILE_MIN, Math.round(value))) : TILE_DEFAULT;
}

export type Family = { id: string; name: string };

/** The families of the program's sets, each once, named by its first set. */
export function programFamilies(sets: Pick<ModelCard, "family" | "name">[]): Family[] {
  const seen = new Map<string, string>();
  for (const set of sets) if (set.family && !seen.has(set.family)) seen.set(set.family, set.name);
  return [...seen].map(([id, name]) => ({ id, name }));
}

/** The word a tile shows for its base: the program's name of the family when the base is one, else the site's word. */
export function baseWord(card: { base: string | null; family: string | null }, families: Family[]): string | null {
  return families.find((family) => family.id === card.family)?.name ?? card.base;
}

export function matchesWord(name: string, word: string): boolean {
  return name.toLocaleLowerCase().includes(word.trim().toLocaleLowerCase());
}

/** The newest finished work made with a set, from the tasks the Create screen keeps (newest first). */
export function coverWork(setId: string, tasks: { model: string; units: { work: string | null }[] }[]): string | null {
  for (const task of tasks) {
    if (task.model !== setId) continue;
    const done = task.units.find((unit) => unit.work);
    if (done?.work) return done.work;
  }
  return null;
}

/** The tile the focus moves to for an arrow key in a grid of `columns`; the same tile at an edge, null for another key. */
export function stepIndex(index: number, key: string, columns: number, count: number): number | null {
  const by = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : key === "ArrowDown" ? columns : null;
  if (by === null || count === 0) return null;
  const to = index + by;
  return to < 0 || to >= count ? index : to;
}

// ---------------------------------------------------------------- what is installed

export type InstalledFile = { sha256: string | null; name: string; bytes: number };

/** A catalogue file is on the disk when a file with its hash is; without a hash on either side, by name and size. */
export function fileInstalled(file: Pick<FileRef, "sha256" | "name" | "bytes">, installed: readonly InstalledFile[]): boolean {
  return installed.some((have) =>
    file.sha256 && have.sha256 ? file.sha256.toLowerCase() === have.sha256.toLowerCase() : have.name === file.name && have.bytes === file.bytes);
}

export type VersionMark = { inLibrary: boolean; newer: boolean };

/** Marks of a version list (newest first): which versions are in the library, and which are newer than the newest one that is. */
export function versionMarks(versions: { files: Pick<FileRef, "sha256" | "name" | "bytes">[] }[], installed: readonly InstalledFile[]): VersionMark[] {
  const have = versions.map((version) => version.files.some((file) => fileInstalled(file, installed)));
  const newest = have.indexOf(true);
  return have.map((inLibrary, at) => ({ inLibrary, newer: newest >= 0 && at < newest }));
}

// ---------------------------------------------------------------- an example into the generator

export function sizeAccepted(size: Size, rule: SizeRule): boolean {
  const step = Math.max(1, rule.multiple);
  const side = (value: number) => Number.isInteger(value) && value >= rule.min_side && value <= rule.max_side && value % step === 0;
  return side(size.width) && side(size.height) && size.width * size.height <= rule.max_pixels;
}

const whole = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
};

function sizeOf(value: unknown): Size | null {
  const match = typeof value === "string" ? /^(\d+)\s*[x×]\s*(\d+)$/i.exec(value.trim()) : null;
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

export type ExampleRecipe = {
  prompt: string;
  /** Empty when the example has none or the model takes no negative prompt. */
  negative: string;
  /** The example's size when the model accepts it. */
  size: Size | null;
  steps: number | null;
  seed: number | null;
  /** The LoRAs the example names: the generator does not load them yet, the page lists them as needed. */
  loras: string[];
};

const MAX_STEPS = 999;
const MAX_SEED = 1e15;

/** What an example gives the Create screen for `model`; null when the example carries no prompt. */
export function exampleRecipe(example: Pick<Example, "prompt" | "negative" | "params">, model: Pick<ModelCard, "caps" | "size"> | null): ExampleRecipe | null {
  const prompt = example.prompt?.trim();
  if (!prompt) return null;
  const size = sizeOf(example.params.size);
  const steps = whole(example.params.steps);
  const seed = whole(example.params.seed);
  const named = Array.isArray(example.params.loras) ? example.params.loras : [];
  return {
    prompt,
    negative: model?.caps.negative_prompt && example.negative ? example.negative.trim() : "",
    size: size && model && sizeAccepted(size, model.size) ? size : null,
    steps: steps !== null && steps > 0 && steps <= MAX_STEPS ? steps : null,
    seed: seed !== null && seed < MAX_SEED ? seed : null,
    loras: named.flatMap((one) => {
      const name = (one as { name?: unknown } | null)?.name;
      return typeof name === "string" && name.trim() ? [name.trim()] : [];
    }),
  };
}

/** The set the generator switches to for an example: a usable set of the version's family, else the one already chosen. */
export function setFor<T extends Pick<ModelCard, "id" | "family" | "unavailable">>(family: string | null, sets: T[], current: string | null): T | null {
  const now = sets.find((set) => set.id === current);
  if (family && now?.family !== family) {
    const own = sets.find((set) => set.family === family && !set.unavailable);
    if (own) return own;
  }
  return now ?? null;
}

/** The prompt with trigger words added at its end, each once: a word the prompt already has is not repeated. */
export function withTriggers(prompt: string, words: string[]): string {
  const have = prompt.toLocaleLowerCase();
  const fresh = words.map((word) => word.trim()).filter((word, at, all) => word && !have.includes(word.toLocaleLowerCase()) && all.indexOf(word) === at);
  const start = prompt.trim();
  return [...(start ? [start] : []), ...fresh].join(", ");
}

/** A site's date in the window's language; null for a text that is not a date. */
export function dateWord(iso: string | null, language: string): string | null {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? null : new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(time);
}

// ---------------------------------------------------------------- failures

export type FailureView = {
  /** The service's code; null when the service did not answer at all. */
  code: string | null;
  /** The service's words in the window's language; null when there are none and the window says its own. */
  text: string | null;
  /** Seconds the site asked to wait. */
  seconds: number | null;
  /** The source whose key the failure is about. */
  keyOf: string | null;
  /** The page on the site where the terms are accepted. */
  url: string | null;
};

export function failureView(problem: unknown): FailureView {
  if (!(problem instanceof CatalogFailure)) return { code: null, text: null, seconds: null, keyOf: null, url: null };
  const { code, details } = problem;
  const seconds = code === "rate_limited" && typeof details.retry_after_seconds === "number" ? Math.max(0, Math.ceil(details.retry_after_seconds)) : null;
  const keyed = code === "key_required" || code === "key_refused";
  return {
    code,
    text: problem.message.trim() || null,
    seconds,
    keyOf: keyed && typeof details.source === "string" ? details.source : code === "gated" ? "hf" : null,
    url: code === "gated" && typeof details.url === "string" ? details.url : null,
  };
}

/** Whether a source's tab carries the key mark: the site keeps something behind a key. */
export function wantsKey(source: Pick<SourceInfo, "needs_key_for">): boolean {
  return source.needs_key_for.length > 0;
}
