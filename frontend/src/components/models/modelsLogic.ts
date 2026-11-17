import type { DownloadJob } from "../../lib/api";
import type { ModelCard, Size, SizeRule } from "../../lib/art";
import { CatalogFailure, type Asset, type Card, type Example, type FileAsk, type FileRef, type Kind, type Period, type Sort, type SourceInfo, type Version } from "../../lib/catalog";

export const TILE_MIN = 160;
export const TILE_MAX = 360;
export const TILE_DEFAULT = 220;
export const PAGE_SIZE = 40;
export const KINDS = [null, "checkpoint", "lora", "vae", "upscaler"] as const satisfies readonly (Kind | null)[];
export const PERIODS: Period[] = ["all_time", "year", "month", "week", "day"];

export type Filters = { text: string; kind: Kind | null; families: string[]; sort: Sort; period: Period };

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

/** Whether the text is the address of a page, not a word or an `owner/name` id that is still being typed. */
export function isLink(text: string): boolean {
  return address(text.trim()) !== null;
}

/** Whether a field's new text is an address that came at once (pasted, dropped, set by an agent), not one being typed letter by letter. */
export function linkArrived(before: string, after: string): boolean {
  return after.length - before.length > 1 && isLink(after);
}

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

/** The filters of a source's tab as they were kept, when every value still exists; the search word is not kept. */
export function keptFilters(kept: unknown, source: Pick<SourceInfo, "many_families" | "sorts">, familyIds: string[]): Filters | null {
  if (!kept || typeof kept !== "object") return null;
  const { kind, families, sort, period } = kept as Record<string, unknown>;
  const sorted = source.sorts.find((one) => one === sort);
  const span = PERIODS.find((one) => one === period);
  const kinded = KINDS.find((one) => one === kind);
  if (!sorted || !span || kinded === undefined || !Array.isArray(families)) return null;
  return { text: "", kind: kinded, families: familiesFor(source, familyIds.filter((id) => families.includes(id))), sort: sorted, period: span };
}

/** What a person does not want to see in a site's grid. */
export type Hide = { installed: boolean; early: boolean; paid: boolean };

export function shownCards<T extends Pick<Card, "installed" | "access">>(cards: T[], hide: Hide): T[] {
  return cards.filter((card) => !(hide.installed && card.installed) && !(hide.early && card.access?.kind === "early_access") && !(hide.paid && card.access?.kind === "paid"));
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

/** The engine of the test set of debug builds: no site has a base of its family. */
const TEST_ENGINE = "mock";

/** The families a site can be asked for: those of the sets that run on this computer, without the test engine's. */
export function siteFamilies(sets: Pick<ModelCard, "family" | "name" | "engine" | "place">[]): Family[] {
  return programFamilies(sets.filter((set) => set.place === "local" && set.engine !== TEST_ENGINE));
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

/**
 * Whether a key pressed outside the grid goes to the grid's first tile. With the focus on nothing, the arrows and Enter do.
 * From a button of the screen, only the arrows do, since Enter presses that button, and a tab keeps its own left and right.
 * A field, a list, a slider, a dialog and everything outside the screen keep every key.
 */
export function gridTakes(key: string, active: Element | null, screen: Element | null, body: Element | null): boolean {
  const arrow = key.startsWith("Arrow");
  if (!active || active.tagName === "BODY" || active === body) return arrow || key === "Enter";
  if (!arrow || !screen?.contains(active)) return false;
  if (active.closest('[data-tile], input, select, textarea, [contenteditable], [role="dialog"], [role="alertdialog"]')) return false;
  return key === "ArrowDown" || !active.closest('[role="tab"]');
}

export type VersionMark = { inLibrary: boolean; newer: boolean };

/** Marks of a version list (newest first): which versions the service found in the library, and which are newer than the newest one that is. */
export function versionMarks(versions: Pick<Version, "installed">[]): VersionMark[] {
  const newest = versions.findIndex((version) => version.installed);
  return versions.map((version, at) => ({ inLibrary: !!version.installed, newer: newest >= 0 && at < newest }));
}

export type TileMark = "installed" | "outdated";

/** The frame of a tile: the model is in the library; with its page read, whether a newer version than the installed one is out. */
export function tileMark(card: Pick<Card, "installed">, versions: Pick<Version, "installed">[] | null): TileMark | null {
  if (!card.installed) return null;
  return versions && versionMarks(versions).some((mark) => mark.newer) ? "outdated" : "installed";
}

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

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const MAX_CODE_POINT = 0x10ffff;

/** A description of a site as plain text: front matter, tags, pictures and the marks of Markdown go, the words and the line breaks stay. */
export function plainText(markup: string): string {
  return markup
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/<br\s*\/?>\n?/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol|blockquote)>/gi, "\n")
    .replace(/<[a-z!/][^>]*>/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[\s(])([*_])(?=\S)([^*_\n]*?\S)\2(?=[\s).,;:!?]|$)/gm, "$1$3")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ENTITIES[name])
    .replace(/&#(\d+);/g, (whole: string, code: string) => (Number(code) <= MAX_CODE_POINT ? String.fromCodePoint(Number(code)) : whole))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const ASSET_SORTS = ["date", "name", "size"] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];

/**
 * The installed files a grid shows: of one kind, with the word in the name, without the ones being deleted, in the chosen order.
 * With `family`, only the files for that family and the ones whose family is not known, which suit any.
 */
export function shownAssets(assets: Asset[], kind: Kind | null, word: string, sort: AssetSort, hidden: ReadonlySet<string>, family: string | null = null): Asset[] {
  const found = assets.filter((asset) => !hidden.has(asset.id) && (!family || asset.family === family || asset.family === null) && (!kind || asset.kind === kind) && (!word.trim() || matchesWord(asset.name, word)));
  const byName = (a: Asset, b: Asset) => a.name.localeCompare(b.name);
  if (sort === "name") return found.sort(byName);
  if (sort === "size") return found.sort((a, b) => b.bytes - a.bytes || byName(a, b));
  return found.sort((a, b) => (b.installed_at ?? 0) - (a.installed_at ?? 0) || byName(a, b));
}

export function columnsFor(width: number, tile: number, gap: number): number {
  return Math.max(1, Math.floor((width + gap) / (tile + gap)));
}

export type Rows = { first: number; last: number; before: number; after: number };

/** The rows of a grid to draw for a scroll position, with `spare` rows on both sides, and the heights of what is not drawn. */
export function rowsShown(count: number, columns: number, rowHeight: number, gap: number, scrollTop: number, viewHeight: number, spare = 2): Rows {
  const rows = Math.ceil(count / columns);
  if (rows === 0) return { first: 0, last: -1, before: 0, after: 0 };
  const pitch = rowHeight + gap;
  const first = Math.max(0, Math.min(rows - 1, Math.floor(scrollTop / pitch) - spare));
  const last = Math.max(first, Math.min(rows - 1, Math.floor((scrollTop + viewHeight) / pitch) + spare));
  return { first, last, before: first * pitch, after: (rows - 1 - last) * pitch };
}

/** The id the downloader gives a file of a site; the file's row on a page finds its download by it. */
export function fileJobId(ask: Pick<FileAsk, "source" | "entry" | "version" | "file">): string {
  return `catalog:${ask.source}:${ask.entry}:${ask.version}:${ask.file}`;
}

/** A file that waits for the downloader, which fetches one download at a time; `problem` when the service refused to start it. */
export type Waiting = { ask: FileAsk; name: string; bytes: number; problem: FailureView | null };

type JobFacts = Pick<DownloadJob, "status" | "total" | "downloaded" | "speedBps">;

/** Whether the downloader takes the next file. A stopped download is kept until a person continues it or sets it aside (`aside` is its id), since a new one replaces it. */
export function downloaderFree(job: Pick<DownloadJob, "id" | "status"> | null, aside: string | null): boolean {
  return !job || job.status === "completed" || (job.id === aside && job.status !== "downloading");
}

export type DownloadsSum = {
  count: number; total: number; done: number; left: number; speed: number; free: number | null;
  /** Bytes the disk lacks for what is left; 0 when it fits or the free space is unknown. */
  short: number;
};

/** The downloads bar's sum: the download that runs or is stopped and the files that wait, against the free space. */
export function downloadsSum(job: JobFacts | null, waiting: Pick<Waiting, "bytes">[], free: number | null): DownloadsSum {
  const live = job && job.status !== "completed" ? job : null;
  const total = (live ? live.total : 0) + waiting.reduce((sum, one) => sum + one.bytes, 0);
  const done = live ? Math.min(live.downloaded, live.total) : 0;
  const left = total - done;
  return {
    count: (live ? 1 : 0) + waiting.length, total, done, left, speed: live?.status === "downloading" ? live.speedBps : 0, free,
    short: free === null ? 0 : Math.max(0, left - free),
  };
}

export type InstallCheck = {
  /** What the site did not state, so the download cannot be checked against it. */
  missing: ("size" | "sha256")[];
  /** The site gives the file only with a key and none is set. */
  needsKey: boolean;
  /** Bytes the disk lacks for the file. */
  short: number;
};

/** What is known about a file before its download starts. */
export function installCheck(file: Pick<FileRef, "bytes" | "sha256" | "needs_key">, source: Pick<SourceInfo, "key_set"> | undefined, free: number | null): InstallCheck {
  const missing: InstallCheck["missing"] = [];
  if (file.bytes === 0) missing.push("size");
  if (!file.sha256) missing.push("sha256");
  return { missing, needsKey: file.needs_key === true && !source?.key_set, short: free === null ? 0 : Math.max(0, file.bytes - free) };
}

export const DELETE_ARM_MS = 1500;
export const UNDO_MS = 6000;

/** Milliseconds until the Delete button of the confirmation can be pressed; 0 when it can. */
export function deleteArmsIn(shownAt: number, now: number): number {
  return Math.max(0, DELETE_ARM_MS - (now - shownAt));
}

/** A deleted file while "Undo" is offered: it is hidden, and goes to the bin when the time is out. */
export type Staged = { asset: Asset; at: number };

export function dueDeletes(staged: Staged[], now: number): Staged[] {
  return staged.filter((one) => now - one.at >= UNDO_MS);
}

export type NamedLora = { name: string; weight: number | null };

/** The LoRAs an example of a site names, each name once. */
export function exampleLoras(example: Pick<Example, "params">): NamedLora[] {
  const listed = Array.isArray(example.params.loras) ? example.params.loras : [];
  const seen = new Set<string>();
  return listed.flatMap((one) => {
    const { name, weight } = (one ?? {}) as { name?: unknown; weight?: unknown };
    if (typeof name !== "string" || !name.trim() || seen.has(name.trim().toLocaleLowerCase())) return [];
    seen.add(name.trim().toLocaleLowerCase());
    return [{ name: name.trim(), weight: typeof weight === "number" && Number.isFinite(weight) ? weight : null }];
  });
}

/** The card of a LoRA an example names: the only LoRA of the search with exactly that name. A near name is another model. */
export function loraCard<T extends Pick<Card, "name" | "kind">>(name: string, cards: T[]): T | null {
  const same = cards.filter((card) => card.kind === "lora" && card.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase());
  return same.length === 1 ? same[0] : null;
}

/** The file of a version a download takes when none is chosen: the one the site marks as primary, else the first. */
export function primaryFile<T extends Pick<FileRef, "primary">>(files: T[]): T | null {
  return files.find((file) => file.primary) ?? files[0] ?? null;
}
