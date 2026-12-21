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

export function modelSiteUrl(card: Pick<Card, "source" | "url">, adult: boolean): string {
  if (card.source !== "civitai") return card.url;
  const host = adult ? "civitai.red" : "civitai.com";
  return card.url.replace(/^https?:\/\/(?:www\.)?civitai\.(?:com|red)(?=[/?#]|$)/i, `https://${host}`);
}

function address(text: string): URL | null {
  if (!/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\//i.test(text)) return null;
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
}

/** What the "find or add" field holds: a link to a model page of Civitai or Hugging Face, an `owner/name` id, or a word. */
/** Opening a Red link requests its catalogue without changing global blur preferences. */
export function civitaiLinkOptions(input: string) {
  const url = address(input.trim());
  const host = url?.hostname.toLowerCase().replace(/^www\./, "");
  if (!url || !host || !CIVITAI_HOSTS.has(host) || !/^\/models\/\d+(?:\/|$)/.test(url.pathname)) return {};
  const version = url.searchParams.get("modelVersionId");
  return {
    ...(host === "civitai.red" ? { red: true } : {}),
    ...(version && /^\d+$/.test(version) ? { preferredVersion: version } : {}),
  };
}

export function recognise(input: string, activeSource?: string): Found {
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
  if (activeSource === "modelscope") return { kind: "text", text };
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
export function familiesFor(source: Pick<SourceInfo, "many_families" | "family_filter" | "name_only_families">, chosen: string[]): string[] {
  if (source.family_filter === false) return [];
  if (!source.many_families) return chosen.slice(0, 1);
  if (!source.name_only_families || chosen.length < 2) return chosen;
  // A single name search cannot be combined with unrelated exact base filters.
  const exact = chosen.filter(id => !source.name_only_families?.includes(id));
  return exact.length ? exact : chosen.slice(0, 1);
}

export function filtersFor(source: Pick<SourceInfo, "many_families" | "family_filter" | "name_only_families" | "sorts">, programFamilies: string[]): Filters {
  return { text: "", kind: null, families: familiesFor(source, programFamilies), sort: source.sorts[0], period: "all_time" };
}

/** A click on a family chip: several stay chosen where the source takes several, else the click replaces the choice. */
export function toggleFamily(source: Pick<SourceInfo, "many_families" | "name_only_families">, chosen: string[], id: string): string[] {
  if (chosen.includes(id)) return chosen.filter((one) => one !== id);
  if (source.name_only_families?.some(name => name === id || chosen.includes(name))) return [id];
  return source.many_families ? [...chosen, id] : [id];
}

/** The filters of a source's tab as they were kept, when every value still exists; the search word is not kept. */
export function keptFilters(kept: unknown, source: Pick<SourceInfo, "many_families" | "family_filter" | "kind_filter" | "name_only_families" | "sorts">, familyIds: string[]): Filters | null {
  if (!kept || typeof kept !== "object") return null;
  const { kind, families, sort, period } = kept as Record<string, unknown>;
  const sorted = source.sorts.find((one) => one === sort);
  const span = PERIODS.find((one) => one === period);
  const kinded = KINDS.find((one) => one === kind);
  if (!sorted || !span || kinded === undefined || !Array.isArray(families)) return null;
  const allowedKind = kinded && source.kind_filter && !source.kind_filter.includes(kinded) ? null : kinded;
  return { text: "", kind: allowedKind, families: familiesFor(source, familyIds.filter((id) => families.includes(id))), sort: sorted, period: span };
}

/** What a person does not want to see in a site's grid; `banned` hides the models of the authors on the kept list. */
export type Hide = { installed: boolean; early: boolean; paid: boolean; banned: boolean };

/** An author as the kept list names them: a site's author, whatever the case of the letters. */
export function authorKey(source: string, author: string): string {
  return `${source}:${author.trim().toLocaleLowerCase()}`;
}

export function shownCards<T extends Pick<Card, "source" | "id" | "installed" | "access"> & { author?: string | null }>(cards: T[], hide: Hide, owned: Owned, banned: readonly string[] = []): T[] {
  const hidden = hide.banned && banned.length > 0 ? new Set(banned) : null;
  return cards.filter((card) => !(hide.installed && cardAsset(card, owned)) && !(hide.early && card.access?.kind === "early_access") && !(hide.paid && card.access?.kind === "paid")
    && !(hidden && card.author && hidden.has(authorKey(card.source, card.author))));
}

/** The authors as they were kept; what is not an author's key is left out. */
export function keptWords(kept: unknown): string[] {
  return Array.isArray(kept) ? kept.filter((one, at, all): one is string => typeof one === "string" && one !== "" && all.indexOf(one) === at) : [];
}

const wordOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function keptMedia(kept: unknown): Card["cover"] {
  if (!kept || typeof kept !== "object") return null;
  const { url, width, height, kind, preview_url, adult_level } = kept as Record<string, unknown>;
  const address = wordOf(url);
  if (!address || (kind !== "image" && kind !== "video")) return null;
  return { url: address, width: numberOf(width), height: numberOf(height), kind, preview_url: wordOf(preview_url), adult_level: numberOf(adult_level) ?? 0 };
}

const CARD_KINDS: readonly Kind[] = ["checkpoint", "lora", "vae", "upscaler", "embedding", "other"];

/**
 * The favourite models as they were kept: each one's card as it was when a person marked it, so the grid of favourites needs no search.
 * What is not a card is left out. `installed` is not kept: the library as it is now says it.
 */
export function keptFavourites(kept: unknown): Card[] {
  if (!Array.isArray(kept)) return [];
  const seen = new Set<string>();
  return kept.flatMap((one: unknown): Card[] => {
    if (!one || typeof one !== "object") return [];
    const had = one as Record<string, unknown>;
    const [source, id, name, url] = [wordOf(had.source), wordOf(had.id), wordOf(had.name), wordOf(had.url)];
    const kind = CARD_KINDS.find((known) => known === had.kind);
    if (!source || !id || !name || !url || !kind || seen.has(`${source}:${id}`)) return [];
    seen.add(`${source}:${id}`);
    return [{
      source, id, name, url, kind, author: wordOf(had.author), sub_kind: wordOf(had.sub_kind), base: wordOf(had.base), family: wordOf(had.family),
      adult_level: numberOf(had.adult_level) ?? 0, cover: keptMedia(had.cover), downloads: numberOf(had.downloads), likes: numberOf(had.likes), updated: wordOf(had.updated),
      access: null, installed: null,
    }];
  });
}

/** A card as the favourites keep it: what a tile shows, without the marks that change (installed, access). */
export function favouriteOf(card: Card): Card {
  return {
    source: card.source, id: card.id, name: card.name, url: card.url, kind: card.kind, author: card.author, sub_kind: card.sub_kind, base: card.base, family: card.family,
    adult_level: card.adult_level, cover: card.cover, downloads: card.downloads, likes: card.likes, updated: card.updated, access: null, installed: null,
  };
}

/** The favourites a site's tab shows under "favourites only": of that site, of the chosen kind, with the word in the name or the author. */
export function favouriteCards(favourites: Card[], source: string, filters: Pick<Filters, "text" | "kind">): Card[] {
  const word = filters.text.trim();
  return favourites.filter((card) => card.source === source && (!filters.kind || card.kind === filters.kind)
    && (!word || matchesWord(card.name, word) || (!!card.author && matchesWord(card.author, word))));
}

/** The query string of `/catalog/search`; a field the source does not have is not sent. */
export function searchQuery(source: Pick<SourceInfo, "id" | "periods" | "adult_toggle" | "family_filter" | "kind_filter">, filters: Filters, adult: boolean, cursor: string | null): string {
  const query = new URLSearchParams({ source: source.id });
  const text = filters.text.trim();
  if (text) query.set("text", text);
  if (filters.kind && (!source.kind_filter || source.kind_filter.includes(filters.kind))) query.set("kind", filters.kind);
  if (source.family_filter !== false && filters.families.length) query.set("family", filters.families.join(","));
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


/** The tile the focus moves to for an arrow key in a grid of `columns`; the same tile at an edge, null for another key. */
export function stepIndex(index: number, key: string, columns: number, count: number): number | null {
  const by = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : key === "ArrowDown" ? columns : null;
  if (by === null || count === 0) return null;
  const to = index + by;
  return to < 0 || to >= count ? index : to;
}

/** The actions the grid of My models reads, and those Shift extends (`pickKey`). */
export const MINE_KEYS: readonly string[] = ["models-select-all", "models-delete", "models-open", "models-mark", "models-several", "models-up", "models-down", "models-left", "models-right"];
export const MINE_LOOSE: readonly string[] = ["models-delete", "models-mark", "models-up", "models-down", "models-left", "models-right"];

/**
 * Whether a key pressed outside the grid goes to the grid's first tile. With the focus on nothing, the arrows and Enter do.
 * From a button of the screen, only the arrows do, since Enter presses that button, and a tab keeps its own left and right.
 * A field, a list, a slider, a dialog and everything outside the screen keep every key.
 */
export function gridTakes(key: string, active: Element | null, screen: Element | null, body: Element | null): boolean {
  const arrow = key.startsWith("Arrow");
  if (!active || active.tagName === "BODY" || active === body) return arrow || key === "Enter";
  if (!arrow || !screen?.contains(active)) return false;
  if (active.closest('[data-tile], input, select, textarea, details, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"]')) return false;
  return key === "ArrowDown" || !active.closest('[role="tab"]');
}

/** What a version or a file is for: the program's family of its base, and the site's word for the base. */
type Based = { family: string | null; base: string | null };

/**
 * Whether two bases are one: by the families when both are known, else by the site's words when both are known.
 * Where nothing can be compared they are taken for the same: nothing says an update would leave the base.
 */
const sameBase = (a: Based, b: Based): boolean => (a.family && b.family ? a.family === b.family : a.base && b.base ? a.base === b.base : true);

/** What a person asked not to be told about on a model's page: every update of the model, or some of its versions. */
export type Ignored = { model: boolean; versions: ReadonlySet<string> };

export const NOT_IGNORED: Ignored = { model: false, versions: new Set() };

export const ignoredModel = (page: { source: string; id: string }) => `${page.source}:${page.id}`;
export const ignoredVersion = (page: { source: string; id: string }, version: string) => `${page.source}:${page.id}:${version}`;

/** What of a model is ignored, from the kept list of ignored models and versions. */
export function ignoredOf(list: readonly string[], page: { source: string; id: string }): Ignored {
  const start = `${ignoredModel(page)}:`;
  return { model: list.includes(ignoredModel(page)), versions: new Set(list.filter((one) => one.startsWith(start)).map((one) => one.slice(start.length))) };
}

export type VersionMark = {
  inLibrary: boolean;
  /** Newer than an installed version of the same base: an update of what is installed. */
  newer: boolean;
  /** Newer than everything installed, but for another base: not an update of the installed file. */
  otherBase: boolean;
  /** A person asked not to be offered this version. */
  ignored: boolean;
  /** Not in the library now, but this window downloaded it once. */
  earlier: boolean;
};

/**
 * Marks of a version list (newest first): which versions the service found in the library, and which are newer than an installed one,
 * in its base or in another. An ignored version, and every version of an ignored model, is not offered as newer. `earlier` are the ids of
 * the versions this window downloaded before.
 */
export function versionMarks(versions: Pick<Version, "id" | "installed" | "family" | "base">[], ignored: Ignored = NOT_IGNORED, earlier: ReadonlySet<string> = NOT_IGNORED.versions): VersionMark[] {
  return versions.map((version, at) => {
    const skipped = !version.installed && ignored.versions.has(version.id);
    const older = version.installed || skipped || ignored.model ? [] : versions.slice(at + 1).filter((one) => one.installed);
    const newer = older.some((one) => sameBase(one, version));
    return { inLibrary: !!version.installed, newer, otherBase: older.length > 0 && !newer, ignored: skipped, earlier: !version.installed && earlier.has(version.id) };
  });
}

/** The installed files a version replaces when it is downloaded: the assets of the older versions of its base. */
export function replacedBy(versions: Pick<Version, "id" | "installed" | "family" | "base">[], version: string): string[] {
  const at = versions.findIndex((one) => one.id === version);
  if (at < 0) return [];
  const old = versions.slice(at + 1).flatMap((one) => (one.installed && sameBase(one, versions[at]) ? [one.installed] : []));
  return old.filter((id, index) => old.indexOf(id) === index);
}

export type TileMark = "installed" | "outdated" | "otherBase";

/** The installed files as the window knows them now, without the ones being deleted; null until the library is read. */
export type Owned = Pick<Asset, "id" | "sha256" | "origin" | "family" | "base">[] | null;

const ofCard = (card: Pick<Card, "source" | "id" | "installed">) => (asset: NonNullable<Owned>[number]) =>
  asset.id === card.installed || (asset.origin?.source === card.source && asset.origin.entry === card.id);

/**
 * The asset a card of a site is on this computer. The library as it is now decides: a card's own mark is from the moment
 * of its search, so it is trusted only until the library is read.
 */
export function cardAsset(card: Pick<Card, "source" | "id" | "installed">, owned: Owned): string | null {
  if (owned === null) return card.installed;
  return owned.find(ofCard(card))?.id ?? null;
}

/** The versions of a model as its page named them, newest first: each one's id, its base and the hashes and quants of its files. */
export type Lineage = (Based & { version: string; hashes: string[]; quants: string[] })[];

export function lineageOf(versions: Pick<Version, "id" | "family" | "base" | "files">[]): Lineage {
  return versions.map((version) => ({
    version: version.id, family: version.family, base: version.base,
    hashes: version.files.flatMap((file) => (file.sha256 ? [file.sha256.toLowerCase()] : [])),
    quants: version.files.flatMap((file, at, all) => (file.quant && all.findIndex((one) => one.quant === file.quant) === at ? [file.quant] : [])),
  }));
}

/**
 * The frame of a tile: the model is in the library; with its page read (`lineage`), whether a newer version exists for the base of
 * the installed file ("outdated") or only for another base ("otherBase"). The installed file is the anchor: its version is found
 * by its hash, else by the version its origin names, and its base is that version's, else the file's own: its family, and the base's
 * word only of a file that came from this page, since the word of another file may be its trainer's, not the site's. A file that
 * came without its page, on a page that states no hashes, cannot be placed: the frame stays "installed". The versions a person ignores are not counted as newer, and an ignored model is only "installed".
 */
export function tileMark(card: Pick<Card, "source" | "id" | "installed">, owned: Owned, lineage: Lineage | undefined, ignored: Ignored = NOT_IGNORED): TileMark | null {
  if (!cardAsset(card, owned)) return null;
  if (!owned || !lineage || lineage.length === 0 || ignored.model) return "installed";
  const stated = lineage.some((one) => one.hashes.length > 0);
  const placed = owned.filter(ofCard(card)).flatMap((asset) => {
    const fromPage = asset.origin?.source === card.source && asset.origin.entry === card.id;
    const byHash = lineage.findIndex((one) => one.hashes.includes(asset.sha256.toLowerCase()));
    const at = byHash >= 0 ? byHash : fromPage ? lineage.findIndex((one) => one.version === asset.origin?.version) : -1;
    if (at < 0 && !fromPage && !stated) return [];
    // A file of a version the page no longer lists is older than every listed one.
    const newer = lineage.slice(0, at < 0 ? lineage.length : at).filter((one) => !ignored.versions.has(one.version));
    const base: Based = at >= 0 ? lineage[at] : { family: asset.family, base: fromPage ? asset.base : null };
    return [{ base, newer: newer.length, stale: newer.some((one) => sameBase(one, base)) }];
  });
  if (placed.length === 0) return "installed";
  if (placed.some((one) => one.stale && !placed.some((other) => !other.stale && sameBase(other.base, one.base)))) return "outdated";
  return Math.min(...placed.map((one) => one.newer)) > 0 ? "otherBase" : "installed";
}

/** The quants a tile names once the model's page was read: those of the newest version's files. */
export function tileQuants(lineage: Lineage | undefined): string[] {
  return lineage?.[0]?.quants ?? [];
}

/** Whether a download is of a site's file and failed while it ran: the queue keeps such a file as a row of its own, with the reason. */
export function failedFile(job: Pick<DownloadJob, "ids" | "status">): boolean {
  return job.status === "failed" && askOfJob(job.ids[0] ?? "") !== null;
}

/**
 * The download a person sees as the downloader's own row: the one that runs, or a stopped one that was not set aside (`aside` is its id).
 * A download that runs is always seen, whoever started it again. A failed download of a site's file is not: it is a row of the queue.
 */
export function shownJob<T extends Pick<DownloadJob, "id" | "ids" | "status">>(active: T | null | undefined, aside: string | null): T | null {
  if (!active || active.status === "completed" || failedFile(active)) return null;
  return active.id === aside && active.status !== "downloading" ? null : active;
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

export function duplicateCopyCounts(assets: readonly Pick<Asset, "id" | "sha256" | "file" | "copies">[], hidden: ReadonlySet<string>): ReadonlyMap<string, number> {
  const pathsByDigest = new Map<string, Set<string>>();
  for (const asset of assets) {
    if (!asset.sha256 || hidden.has(asset.id)) continue;
    let paths = pathsByDigest.get(asset.sha256);
    if (!paths) {
      paths = new Set();
      pathsByDigest.set(asset.sha256, paths);
    }
    for (const path of [asset.file, ...asset.copies]) {
      if (path) paths.add(path);
    }
  }
  const counts = new Map<string, number>();
  for (const [digest, paths] of pathsByDigest) {
    if (paths.size > 1) counts.set(digest, paths.size);
  }
  return counts;
}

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

/** The file a download fetches, read from the id `fileJobId` gave it; null for a download of the program's own parts. */
export function askOfJob(id: string): Pick<FileAsk, "source" | "entry" | "version" | "file"> | null {
  const found = /^catalog:([^:]+):([^:]+):([^:]+):(.+)$/.exec(id);
  return found ? { source: found[1], entry: found[2], version: found[3], file: found[4] } : null;
}

/** What becomes of the installed files a download replaces, once the new file is installed: a person is asked then, they stay, or they go to the bin. */
export type OldFile = "ask" | "keep" | "bin";
const OLD_FILE: readonly OldFile[] = ["ask", "keep", "bin"];

/**
 * A file of the queue. The downloader fetches one download at a time, so the others wait. With `problem` the file needs a person:
 * the service refused to start it, or (`ran`) its download started and failed, and `problem.code` is the downloader's code.
 * `url` is the model's page on its site, when the window knew it; `part` is how many bytes of the file a failed download left on the disk.
 * `old` are the installed files of the older versions this file replaces, and `then` what is done with them when it is installed.
 */
export type Waiting = { ask: FileAsk; name: string; bytes: number; url: string | null; problem: FailureView | null; ran: boolean; part: number; old: string[]; then: OldFile };

/** A file of the queue that was downloaded: its row stays in the bar until a person clears it. `old` empties once its question is answered. */
export type Finished = { ask: Pick<FileAsk, "source" | "entry" | "version" | "file">; name: string; bytes: number; path: string | null; old: string[]; then: OldFile };

/** The row of a file that was downloaded; `had` is the row the window started it from, when it did, else the download's id says what it was. */
export function finishedRow(id: string, had: Waiting | null, job: Pick<DownloadJob, "label" | "total"> | null, path: string | null): Finished | null {
  const found = had ? had.ask : askOfJob(id);
  if (!found) return null;
  return {
    ask: { source: found.source, entry: found.entry, version: found.version, file: found.file },
    name: had?.name ?? job?.label ?? found.file, bytes: had ? had.bytes : job ? job.total : 0, path, old: had ? had.old : [], then: had ? had.then : "ask",
  };
}

export const FINISHED_KEPT = 100;

/** The finished rows with one more, newest last; a row of the same file is replaced. Only the last `FINISHED_KEPT` are kept. */
export function withFinished(finished: Finished[], row: Finished): Finished[] {
  const id = fileJobId(row.ask);
  return [...finished.filter((one) => fileJobId(one.ask) !== id), row].slice(-FINISHED_KEPT);
}

/** The finished rows as they were kept across a restart of the window; what is not such a row is left out. */
export function keptFinished(kept: unknown): Finished[] {
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((one: unknown): Finished[] => {
    if (!one || typeof one !== "object") return [];
    const { ask, name, bytes, path, old, then } = one as Record<string, unknown>;
    if (!ask || typeof ask !== "object") return [];
    const { source, entry, version, file } = ask as Record<string, unknown>;
    const [site, page, release, named, label] = [wordOf(source), wordOf(entry), wordOf(version), wordOf(file), wordOf(name)];
    if (!site || !page || !release || !named || !label) return [];
    return [{
      ask: { source: site, entry: page, version: release, file: named }, name: label, bytes: Math.max(0, numberOf(bytes) ?? 0), path: wordOf(path),
      old: keptWords(old), then: OLD_FILE.find((known) => known === then) ?? "ask",
    }];
  }).slice(-FINISHED_KEPT);
}

/** The version a finished download was of, as the list of versions downloaded before names it. */
export const earlierKey = (ask: Pick<FileAsk, "source" | "entry" | "version">) => `${ask.source}:${ask.entry}:${ask.version}`;

/** The ids of a model's versions this window downloaded before, from the kept list. */
export function earlierOf(list: readonly string[], page: { source: string; id: string }): ReadonlySet<string> {
  const start = `${page.source}:${page.id}:`;
  return new Set(list.filter((one) => one.startsWith(start)).map((one) => one.slice(start.length)));
}

/** The installed files a finished row still asks about: the old ones that are in the library now. */
export function oldFiles<T extends Pick<Asset, "id">>(row: Pick<Finished, "old">, assets: T[]): T[] {
  return assets.filter((asset) => row.old.includes(asset.id));
}

/** The asset a finished download became: the installed file that came from that file of that page. */
export function assetOf<T extends Pick<Asset, "origin">>(ask: Finished["ask"], assets: T[]): T | null {
  return assets.find((asset) => asset.origin?.source === ask.source && asset.origin.entry === ask.entry && asset.origin.version === ask.version && asset.origin.file === ask.file) ?? null;
}

/** The queue's row for a download of a site's file that failed while it ran; `had` is the row the window started it from, when it did. */
export function failedRow(job: Pick<DownloadJob, "ids" | "label" | "total" | "downloaded" | "errorCode" | "error">, had: Waiting | undefined): Waiting | null {
  const found = askOfJob(job.ids[0] ?? "");
  if (!found) return null;
  const url = had ? had.url : null;
  return {
    ask: had ? had.ask : { ...found, adult: false, accept_unverified: false },
    name: had?.name ?? job.label ?? found.file, bytes: had ? had.bytes : job.total, url, ran: true, part: job.downloaded, old: had ? had.old : [], then: had ? had.then : "ask",
    problem: { code: job.errorCode ?? null, text: job.error?.trim() || null, seconds: null, keyOf: null, url },
  };
}

/** The queue with a row added or put in place of the row of the same file. */
export function withRow(waiting: Waiting[], row: Waiting): Waiting[] {
  const id = fileJobId(row.ask);
  return waiting.some((one) => fileJobId(one.ask) === id) ? waiting.map((one) => (fileJobId(one.ask) === id ? row : one)) : [...waiting, row];
}

/** The queue as it was kept across a restart of the window; what is not a row of the queue is left out. */
export function keptQueue(kept: unknown): Waiting[] {
  if (!Array.isArray(kept)) return [];
  const word = (value: unknown): value is string => typeof value === "string" && value !== "";
  return kept.flatMap((one: unknown): Waiting[] => {
    if (!one || typeof one !== "object") return [];
    const { ask, name, bytes, url, problem, ran, part, old, then } = one as Record<string, unknown>;
    if (!ask || typeof ask !== "object" || !word(name) || typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return [];
    const { source, entry, version, file, adult, accept_unverified } = ask as Record<string, unknown>;
    if (!word(source) || !word(entry) || !word(version) || !word(file)) return [];
    const why = problem && typeof problem === "object" ? (problem as Record<string, unknown>) : null;
    return [{
      ask: { source, entry, version, file, adult: adult === true, accept_unverified: accept_unverified === true },
      name, bytes, url: word(url) ? url : null, ran: ran === true, part: typeof part === "number" && Number.isFinite(part) && part > 0 ? part : 0,
      old: keptWords(old), then: OLD_FILE.find((known) => known === then) ?? "ask",
      problem: why && {
        code: word(why.code) ? why.code : null, text: word(why.text) ? why.text : null, seconds: null,
        keyOf: word(why.keyOf) ? why.keyOf : null, url: word(why.url) ? why.url : null,
      },
    }];
  });
}

type JobFacts = Pick<DownloadJob, "status" | "total" | "downloaded" | "speedBps">;

/**
 * Whether the downloader takes the next file. A stopped download is kept until a person continues it or sets it aside (`aside` is its id),
 * since a new one replaces it. A failed download of a site's file does not hold the others: the queue keeps it as a row with the reason.
 */
export function downloaderFree(job: Pick<DownloadJob, "id" | "ids" | "status"> | null, aside: string | null): boolean {
  return !job || job.status === "completed" || failedFile(job) || (job.id === aside && job.status !== "downloading");
}

export type DownloadsSum = {
  count: number; total: number; done: number; left: number; speed: number; free: number | null;
  /** Bytes the disk lacks for what is left; 0 when it fits or the free space is unknown. */
  short: number;
};

/**
 * The downloads bar's sum: the download that runs or is stopped and the files that wait for it, against the free space.
 * A file that was refused or failed is not being downloaded: it is neither counted nor weighed against the disk.
 */
export function downloadsSum(job: JobFacts | null, waiting: (Pick<Waiting, "bytes"> & { problem?: FailureView | null })[], free: number | null): DownloadsSum {
  const live = job && job.status !== "completed" ? job : null;
  const queued = waiting.filter((one) => !one.problem);
  const total = (live ? live.total : 0) + queued.reduce((sum, one) => sum + one.bytes, 0);
  const done = live ? Math.min(live.downloaded, live.total) : 0;
  const left = total - done;
  return {
    count: (live ? 1 : 0) + queued.length, total, done, left, speed: live?.status === "downloading" ? live.speedBps : 0, free,
    short: free === null ? 0 : Math.max(0, left - free),
  };
}

/** What the downloads mark of the window's frame says, on every screen. */
export type DownloadsMark = {
  /** A download runs now; `pct` is its progress when its size is known. */
  running: boolean; pct: number | null;
  /** Files that wait for the downloader. */
  queued: number;
  /** What needs a person: files refused or failed, a download that failed or was interrupted, a downloader that does not answer. */
  attention: number;
  /** A download a person stopped, or one stopped behind the window, holds the queue. */
  stopped: boolean;
  done: number;
};

/** The mark of the downloads in the frame; null when there is nothing to say. `job` is the downloader's job as the queue last read it. */
export function downloadsMark(
  job: Pick<DownloadJob, "id" | "ids" | "status" | "total" | "downloaded"> | null, aside: string | null,
  waiting: Pick<Waiting, "problem">[], finished: number, unread: boolean,
): DownloadsMark | null {
  const shown = shownJob(job, aside);
  const running = shown?.status === "downloading";
  const broken = shown?.status === "failed" || shown?.status === "interrupted";
  const failed = waiting.filter((one) => one.problem).length;
  const queued = waiting.length - failed;
  const attention = failedDownloads(job, aside, waiting) + (unread ? 1 : 0);
  if (!shown && queued === 0 && attention === 0 && finished === 0) return null;
  return {
    running, pct: running && shown.total > 0 ? Math.round(Math.min(100, (shown.downloaded / shown.total) * 100)) : null,
    queued, attention, stopped: !!shown && !running && !broken, done: finished,
  };
}

/** The installs that need a person: queued files refused or failed, and the downloader's job when it failed or was interrupted. */
export function failedDownloads(job: Pick<DownloadJob, "id" | "ids" | "status"> | null, aside: string | null, waiting: Pick<Waiting, "problem">[]): number {
  const shown = shownJob(job, aside);
  const broken = shown?.status === "failed" || shown?.status === "interrupted";
  return waiting.filter((one) => one.problem).length + (broken ? 1 : 0);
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


/** Whether a batch may take a file without a question: a file behind a key that is not set, or one the site states no size or hash for, needs a person's look. */
export type FileVerdict = "ready" | "have" | "key" | "unverified";

export function fileVerdict(file: Pick<FileRef, "bytes" | "sha256" | "needs_key" | "installed">, source: Pick<SourceInfo, "key_set"> | undefined): FileVerdict {
  if (file.installed) return "have";
  const check = installCheck(file, source, null);
  return check.needsKey ? "key" : check.missing.length > 0 ? "unverified" : "ready";
}

/** What a batch knows of a chosen model or file. */
export type Picked =
  | { state: "reading" }
  | { state: "ready"; version: string; file: string; bytes: number; old: string[] }
  | { state: "have" }
  | { state: "look"; why: "key" | "unverified" | "nothing" }
  | { state: "failed"; problem: FailureView };

/**
 * What a batch downloads of a model chosen by its tile or its link: the main file of the newest version, or, of a model that is installed,
 * of the newest version for the installed file's base. A version a person ignores is passed over, and an installed model whose updates are
 * ignored is left as it is. `old` are the installed files the download would replace.
 */
export function pickOf(versions: Pick<Version, "id" | "files" | "installed" | "family" | "base">[], source: Pick<SourceInfo, "key_set"> | undefined, ignored: Ignored = NOT_IGNORED): Picked {
  const owned = versions.some((one) => one.installed);
  const marks = versionMarks(versions, ignored);
  // A model that is installed is updated inside the base of the installed file; a newer version for another base is a person's choice on the page.
  const version = owned ? versions.find((_, at) => marks[at].newer) : versions.find((one) => !ignored.versions.has(one.id));
  if (owned && !version) return { state: "have" };
  const file = version ? primaryFile(version.files) : null;
  if (!version || !file) return { state: "look", why: "nothing" };
  const verdict = fileVerdict(file, source);
  if (verdict === "have") return { state: "have" };
  return verdict === "ready" ? { state: "ready", version: version.id, file: file.name, bytes: file.bytes, old: replacedBy(versions, version.id) } : { state: "look", why: verdict };
}

export type PicksSum = {
  count: number;
  /** How many of the chosen can be downloaded now, and their size. */
  ready: number; bytes: number;
  reading: number;
  /** How many need a person: a key, a check, a failed read. */
  held: number;
  short: number;
};

/** The selection bar's sum: what is chosen, what of it can go to the queue and whether the disk has room for it. */
export function picksSum(picks: { picked: Picked }[], free: number | null): PicksSum {
  const ready = picks.flatMap((one) => (one.picked.state === "ready" ? [one.picked] : []));
  const bytes = ready.reduce((sum, one) => sum + one.bytes, 0);
  return {
    count: picks.length, ready: ready.length, bytes,
    reading: picks.filter((one) => one.picked.state === "reading").length,
    held: picks.filter((one) => one.picked.state === "look" || one.picked.state === "failed").length,
    short: free === null ? 0 : Math.max(0, bytes - free),
  };
}

/** Links pasted one per line: the model pages among them, each once, and the lines that are not a model's page. */
export function readLinks(text: string): { found: { source: "civitai" | "hf"; id: string }[]; bad: string[] } {
  const found: { source: "civitai" | "hf"; id: string }[] = [];
  const bad: string[] = [];
  for (const line of text.split(/\r?\n/).map((one) => one.trim()).filter(Boolean)) {
    const one = recognise(line);
    if (one.kind !== "entry") bad.push(line);
    else if (!found.some((had) => had.source === one.source && had.id === one.id)) found.push({ source: one.source, id: one.id });
  }
  return { found, bad };
}

export const HOVER_PICTURES = 6;
export const HOVER_STEP_MS = 1200;

/** The pictures a tile walks through under the pointer: the examples of the newest version, each address once. */
export function hoverPictures(versions: Pick<Version, "examples">[]): Example["media"][] {
  const seen = new Set<string>();
  const [newest] = versions;
  if (!newest) return [];
  const pictures = newest.examples.flatMap((example) => {
    if (example.media.kind !== "image" || seen.has(example.media.url)) return [];
    seen.add(example.media.url);
    return [example.media];
  });
  return pictures.slice(0, HOVER_PICTURES);
}

/** Filters of a site's tab kept under a name. */
export type Preset = { name: string; kind: Kind | null; families: string[]; sort: Sort; period: Period; hide: Hide };

export function presetOf(name: string, filters: Filters, hide: Hide): Preset {
  return { name: name.trim(), kind: filters.kind, families: [...filters.families], sort: filters.sort, period: filters.period, hide: { ...hide } };
}

/** The presets with one more: a preset of the same name is replaced. */
export function withPreset(list: Preset[], preset: Preset): Preset[] {
  const same = (one: Preset) => one.name.toLocaleLowerCase() === preset.name.toLocaleLowerCase();
  return list.some(same) ? list.map((one) => (same(one) ? preset : one)) : [...list, preset];
}

/** What is hidden, as it was kept. The banned authors stay hidden unless a person said otherwise: a list kept before that switch existed hides them. */
export function keptHide(kept: unknown): Hide {
  const had = kept && typeof kept === "object" ? (kept as Record<string, unknown>) : {};
  return { installed: had.installed === true, early: had.early === true, paid: had.paid === true, banned: had.banned !== false };
}

/** The presets as they were kept, by source; what is not a preset is left out. */
export function keptPresets(kept: unknown): Record<string, Preset[]> {
  if (!kept || typeof kept !== "object") return {};
  return Object.fromEntries(Object.entries(kept as Record<string, unknown>).map(([source, list]) => [source, (Array.isArray(list) ? list : []).flatMap((one: unknown) => {
    if (!one || typeof one !== "object") return [];
    const { name, kind, families, sort, period, hide } = one as Record<string, unknown>;
    const kinded = KINDS.find((known) => known === kind);
    const span = PERIODS.find((known) => known === period);
    if (typeof name !== "string" || !name.trim() || kinded === undefined || !span || typeof sort !== "string" || !Array.isArray(families)) return [];
    return [{
      name: name.trim(), kind: kinded, families: families.filter((id): id is string => typeof id === "string"), sort: sort as Sort, period: span,
      hide: keptHide(hide),
    }];
  })]));
}

/** The base chips a site's tab offers: the families without the ones a person hid. */
export function offeredFamilies(families: Family[], hidden: string[]): Family[] {
  return families.filter((family) => !hidden.includes(family.id));
}

export type Frame = { left: number; top: number; right: number; bottom: number };

/** The tiles of a grid a frame drawn with the mouse touches; the frame is in the grid's own coordinates. */
export function tilesInFrame(count: number, columns: number, width: number, rowHeight: number, gap: number, frame: Frame): number[] {
  const tileWidth = (width - gap * (columns - 1)) / columns;
  const [left, right] = [Math.min(frame.left, frame.right), Math.max(frame.left, frame.right)];
  const [top, bottom] = [Math.min(frame.top, frame.bottom), Math.max(frame.top, frame.bottom)];
  const touched: number[] = [];
  for (let at = 0; at < count; at++) {
    const x = (at % columns) * (tileWidth + gap);
    const y = Math.floor(at / columns) * (rowHeight + gap);
    if (x <= right && x + tileWidth >= left && y <= bottom && y + rowHeight >= top) touched.push(at);
  }
  return touched;
}

/** The words that call an installed LoRA in a prompt of the programs that load one by its file's name. */
export function loraSyntax(asset: Pick<Asset, "file">): string {
  const name = asset.file.split("/").pop() ?? asset.file;
  return `<lora:${name.replace(/\.[^.]+$/, "")}:1>`;
}

/** The selection after a click on a tile's box: with Shift, every tile from the last clicked one to this one is taken too. */
export function toggled(chosen: string[], order: string[], id: string, anchor: string | null, range: boolean): string[] {
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (range && from >= 0 && to >= 0) {
    const span = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    return [...chosen, ...span.filter((one) => !chosen.includes(one))];
  }
  return chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id];
}


export type MenuAt = { x: number; y: number; back: HTMLElement | null };

/** Where a tile's menu opens for a right click or the menu key: at the pointer, or on the tile when the event carries no place. */
export function menuAt(event: { clientX: number; clientY: number; currentTarget: HTMLElement }): MenuAt {
  const box = event.currentTarget.getBoundingClientRect();
  const byKey = event.clientX === 0 && event.clientY === 0;
  return { x: byKey ? box.left + box.width / 2 : event.clientX, y: byKey ? box.top + box.height / 3 : event.clientY, back: event.currentTarget };
}
