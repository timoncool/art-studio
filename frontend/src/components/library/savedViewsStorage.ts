import { isSortedOrder, WORKS_PAGE_SIZE, validArtifact, validMetricTag, type SearchState } from "../create/search/worksQuery";

export const SAVED_VIEWS_KEY = "art-studio:librarySavedViews";
export const SAVED_VIEW_NAME_LIMIT = 80;
export const SAVED_VIEW_LIMIT = 24;

type SavedView = { id: string; name: string; state: SearchState };
type ReadResult = { views: SavedView[] } | { error: "readFailed" };
type ChangeResult =
  | { views: SavedView[]; changed: SavedView | undefined }
  | { error: "readFailed" | "writeFailed" | "limit" };

const failure = <T extends "readFailed" | "writeFailed" | "limit">(error: T): { error: T } => ({ error });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function savedViewName(value: string): string | null {
  const name = value.trim().replace(/\s+/gu, " ");
  return name.length > 0 && name.length <= SAVED_VIEW_NAME_LIMIT ? name : null;
}

function normalizedValues(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
  return [...new Set((value as string[]).map((item) => item.trim()).filter(Boolean))];
}

function savedSearch(value: unknown): SearchState | null {
  if (!record(value)) return null;
  const { words, rating, when, scope, promptExact, sort, randomSeed } = value;
  if (typeof words !== "string" || (rating !== "any" && rating !== "liked" && rating !== "disliked")) return null;
  if (when !== "all" && when !== "today" && when !== "week" && when !== "month") return null;
  if (scope !== "project" && scope !== "all") return null;
  const models = normalizedValues(value.models);
  const operations = normalizedValues(value.operations);
  if (!models || !operations) return null;
  if (promptExact !== undefined) {
    if (typeof promptExact !== "string" || !/[^\p{White_Space}]/u.test(promptExact)
      || promptExact.includes("\0") || /[\uD800-\uDFFF]/u.test(promptExact)) return null;
    const encoded = new URLSearchParams({ limit: String(WORKS_PAGE_SIZE), facets: "1", prompt_exact: promptExact });
    if ("/works?".length + encoded.toString().length > 65_534) return null;
  }
  const filters: Omit<SearchState, "sort" | "randomSeed"> = { words: words.trim(), rating, models, operations, when, scope,
    ...(promptExact !== undefined && { promptExact }) };
  if (value.color !== undefined) {
    if (!record(value.color)) return null;
    const { hex, distance } = value.color;
    if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)
      || typeof distance !== "number" || !Number.isInteger(distance) || distance < 0 || distance > 100) return null;
    const extra = value.color.extra;
    if (extra !== undefined && (!Array.isArray(extra) || extra.length > 15
      || extra.some((entry) => typeof entry !== "string" || !/^#[0-9a-f]{6}$/i.test(entry)))) return null;
    const unique = [...new Set<string>((extra ?? []).map((entry: string) => entry.toLowerCase()))]
      .filter((entry) => entry !== hex.toLowerCase());
    filters.color = { hex, distance, ...(unique.length && { extra: unique }) };
  }
  if (value.review !== undefined) {
    if (value.review !== "kept" && value.review !== "pending") return null;
    filters.review = value.review;
  }
  if (value.metricTag !== undefined) {
    const tag = value.metricTag;
    if (!validMetricTag(tag)) return null;
    filters.metricTag = tag;
  }
  if (value.promptTag !== undefined) {
    if (typeof value.promptTag !== "string" || !value.promptTag.trim() || value.promptTag.includes("\0")) return null;
    filters.promptTag = value.promptTag;
  }
  for (const key of ["maxQuality", "minQuality", "maxScore", "minScore", "maxVisualScore", "minVisualScore"] as const) {
    const bound = value[key];
    if (bound === undefined) continue;
    if (typeof bound !== "number" || !Number.isInteger(bound) || bound < 0 || bound > 100) return null;
    filters[key] = bound;
  }
  if ((filters.minQuality ?? 0) > (filters.maxQuality ?? 100)
    || (filters.minVisualScore ?? 0) > (filters.maxVisualScore ?? 100)
    || (filters.minScore ?? 0) > (filters.maxScore ?? 100)) return null;
  if (value.minDetectorLevel !== undefined) {
    const level = value.minDetectorLevel;
    if (level !== 0 && level !== 1 && level !== 2 && level !== 3) return null;
    filters.minDetectorLevel = level;
  }
  if (value.detectorLevel !== undefined) {
    const level = value.detectorLevel;
    if (level !== 0 && level !== 1 && level !== 2 && level !== 3) return null;
    filters.detectorLevel = level;
  }
  if (value.detectorCategory !== undefined) {
    if (typeof value.detectorCategory !== "string" || !/^[a-z0-9_]{1,64}$/u.test(value.detectorCategory)) return null;
    filters.detectorCategory = value.detectorCategory;
  }
  if (value.semantic !== undefined) {
    if (typeof value.semantic !== "boolean") return null;
    filters.semantic = value.semantic;
  }
  if (value.artifact !== undefined) {
    if (!validArtifact(value.artifact)) return null;
    filters.artifact = value.artifact;
  }
  if (typeof sort === "string" && isSortedOrder(sort) && randomSeed === undefined) return { ...filters, sort };
  if (sort === "random") {
    if (typeof randomSeed !== "number" || !Number.isInteger(randomSeed) || randomSeed < 0 || randomSeed > 0xffff_ffff) return null;
    return { ...filters, sort, randomSeed };
  }
  if ((sort !== undefined && sort !== "recent") || randomSeed !== undefined) return null;
  return { ...filters, sort: "recent" };
}

export function copySavedSearch(state: SearchState): SearchState {
  return { ...state, models: [...state.models], operations: [...state.operations] };
}

export function readLibrarySavedViews(): ReadResult {
  try {
    const raw = localStorage.getItem(SAVED_VIEWS_KEY);
    if (raw === null) return { views: [] };
    const value: unknown = JSON.parse(raw);
    if (!record(value) || value.version !== 1 || !Array.isArray(value.views)) return failure("readFailed");

    const views: SavedView[] = [];
    const seen = new Set<string>();
    for (const item of value.views) {
      if (!record(item) || typeof item.id !== "string" || !/^[\w-]{1,96}$/u.test(item.id) || seen.has(item.id)) continue;
      const name = typeof item.name === "string" ? savedViewName(item.name) : null;
      const state = savedSearch(item.state);
      if (!name || !state) continue;
      views.push({ id: item.id, name, state });
      seen.add(item.id);
      if (views.length === SAVED_VIEW_LIMIT) break;
    }
    return { views };
  } catch {
    return failure("readFailed");
  }
}

function commit(views: SavedView[], changed: SavedView): ChangeResult {
  try {
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify({ version: 1, views }));
    return { views, changed };
  } catch {
    return failure("writeFailed");
  }
}

export function saveLibraryView(name: string, state: SearchState): ChangeResult {
  const current = readLibrarySavedViews();
  if ("error" in current) return current;
  if (current.views.length >= SAVED_VIEW_LIMIT) return failure("limit");
  const title = savedViewName(name);
  const search = savedSearch(state);
  if (!title || !search) return failure("writeFailed");
  try {
    const id = crypto.randomUUID();
    if (current.views.some((view) => view.id === id)) return failure("writeFailed");
    const view = { id, name: title, state: search };
    return commit([...current.views, view], view);
  } catch {
    return failure("writeFailed");
  }
}

export function removeLibraryView(id: string): ChangeResult {
  const current = readLibrarySavedViews();
  if ("error" in current) return current;
  const changed = current.views.find((view) => view.id === id);
  if (!changed) return { views: current.views, changed: undefined };
  return commit(current.views.filter((view) => view.id !== id), changed);
}
