import type { WorkFacet, WorksFacets, WorksQuery } from "../../../lib/art";

export const metricPresets = ["dark", "bright", "monochrome", "colorful"] as const;
export function validMetricTag(tag: unknown): tag is string {
  return typeof tag === "string" && tag === tag.trim() && /^[\p{L}\p{N} _.-]+$/u.test(tag)
    && new TextEncoder().encode(tag).length <= 80;
}

export const artifactPresets = ["overexposed", "underexposed", "oversaturated", "blurry", "noisy", "artifacts", "low_contrast", "weird"] as const;
export type ArtifactFlag = (typeof artifactPresets)[number];
export function validArtifact(value: unknown): value is ArtifactFlag {
  return typeof value === "string" && (artifactPresets as readonly string[]).includes(value);
}

export type SearchState = {
  words: string;
  semantic?: boolean;
  review?: "kept" | "pending";
  metricTag?: string;
  promptTag?: string;
  artifact?: ArtifactFlag;
  detectorLevel?: 0 | 1 | 2 | 3;
  detectorCategory?: string;
  minDetectorLevel?: 0 | 1 | 2 | 3;
  maxQuality?: number;
  minQuality?: number;
  minScore?: number;
  maxScore?: number;
  minVisualScore?: number;
  maxVisualScore?: number;
  color?: { hex: string; extra?: string[]; distance: number };
  promptExact?: string;
  rating: "any" | "liked" | "disliked";
  models: string[];
  operations: string[];
  when: "all" | "today" | "week" | "month";
  scope: "project" | "all";
} & (
  { sort: "recent"; randomSeed?: undefined }
  | { sort: "score"; randomSeed?: undefined }
  | { sort: "visual_score"; randomSeed?: undefined }
  | { sort: "detector_level"; randomSeed?: undefined }
  | { sort: "quality"; randomSeed?: undefined }
  | { sort: "detail"; randomSeed?: undefined }
  | { sort: "random"; randomSeed: number }
);

export const DEFAULTS: Extract<SearchState, { sort: "recent" }> = {
  words: "", rating: "any", models: [], operations: [], when: "all", scope: "project", sort: "recent",
};
export const WORKS_PAGE_SIZE = 60;

export type SearchFilters = Omit<SearchState, "words" | "sort" | "randomSeed">;
export type SearchChip = {
  id: string;
  kind: "rating" | "review" | "metricTag" | "promptTag" | "artifact" | "detectorLevel" | "detectorCategory" | "minDetectorLevel" | "maxQuality" | "minQuality" | "maxScore" | "minScore" | "maxVisualScore" | "minVisualScore" | "model" | "operation" | "when" | "project";
  value: string;
  remove: Partial<SearchFilters>;
};

export function chipsOf({ rating, review, metricTag, promptTag, artifact, detectorLevel, detectorCategory, minDetectorLevel, maxQuality, minQuality, maxScore, minScore, maxVisualScore, minVisualScore, models, operations, when, scope }: SearchState): SearchChip[] {
  const chips: SearchChip[] = [];
  if (rating !== DEFAULTS.rating) chips.push({ id: `rating:${rating}`, kind: "rating", value: rating, remove: { rating: DEFAULTS.rating } });
  if (rating === "any" && review) chips.push({ id: "review:" + review, kind: "review", value: review, remove: { review: undefined } });
  if (metricTag) chips.push({ id: "metricTag:" + metricTag, kind: "metricTag", value: metricTag, remove: { metricTag: undefined } });
  if (promptTag) chips.push({ id: "promptTag:" + promptTag, kind: "promptTag", value: promptTag, remove: { promptTag: undefined } });
  if (artifact) chips.push({ id: "artifact:" + artifact, kind: "artifact", value: artifact, remove: { artifact: undefined } });
  if (detectorLevel !== undefined) chips.push({ id: `detectorLevel:${detectorLevel}`, kind: "detectorLevel", value: String(detectorLevel), remove: { detectorLevel: undefined } });
  if (detectorCategory) chips.push({ id: "detectorCategory:" + detectorCategory, kind: "detectorCategory", value: detectorCategory, remove: { detectorCategory: undefined } });
  if (minDetectorLevel !== undefined) chips.push({ id: `minDetectorLevel:${minDetectorLevel}`, kind: "minDetectorLevel", value: String(minDetectorLevel), remove: { minDetectorLevel: undefined } });
  if (maxQuality !== undefined) chips.push({ id: `maxQuality:${maxQuality}`, kind: "maxQuality", value: String(maxQuality), remove: { maxQuality: undefined } });
  if (minQuality !== undefined) chips.push({ id: `minQuality:${minQuality}`, kind: "minQuality", value: String(minQuality), remove: { minQuality: undefined } });
  if (minScore !== undefined) chips.push({ id: `minScore:${minScore}`, kind: "minScore", value: String(minScore), remove: { minScore: undefined } });
  if (minVisualScore !== undefined) chips.push({ id: `minVisualScore:${minVisualScore}`, kind: "minVisualScore", value: String(minVisualScore), remove: { minVisualScore: undefined } });
  if (maxScore !== undefined) chips.push({ id: `maxScore:${maxScore}`, kind: "maxScore", value: String(maxScore), remove: { maxScore: undefined } });
  if (maxVisualScore !== undefined) chips.push({ id: `maxVisualScore:${maxVisualScore}`, kind: "maxVisualScore", value: String(maxVisualScore), remove: { maxVisualScore: undefined } });
  for (const value of models) {
    chips.push({ id: `model:${value}`, kind: "model", value, remove: { models: models.filter((model) => model !== value) } });
  }
  for (const value of operations) {
    chips.push({ id: `operation:${value}`, kind: "operation", value, remove: { operations: operations.filter((operation) => operation !== value) } });
  }
  if (when !== DEFAULTS.when) chips.push({ id: `when:${when}`, kind: "when", value: when, remove: { when: DEFAULTS.when } });
  if (scope !== DEFAULTS.scope) chips.push({ id: `project:${scope}`, kind: "project", value: scope, remove: { scope: DEFAULTS.scope } });
  return chips;
}

export function isSortedOrder(sort: string): sort is "detail" | "score" | "visual_score" | "detector_level" | "quality" {
  return sort === "detail" || sort === "score" || sort === "visual_score" || sort === "detector_level" || sort === "quality";
}

export const filterCount = (state: SearchState): number => chipsOf(state).length;
export const isFiltered = (state: SearchState): boolean =>
  !!state.review || !!state.metricTag || !!state.promptTag || !!state.artifact || state.color !== undefined || state.promptExact !== undefined || state.words.trim() !== "" || filterCount(state) > 0;

const DAYS_AGO = { today: 0, week: 6, month: 29 };

export function worksQuery(
  state: SearchState,
  projectId: string | null,
  { now = new Date(), limit = WORKS_PAGE_SIZE, before, facets }: { now?: Date; limit?: number; before?: number; facets?: true } = {},
): WorksQuery {
  const query: WorksQuery = { limit };
  const words = state.words.trim();
  if (words) query.q = words;
  if (state.semantic && words) query.semantic = 1;
  if (state.scope === "project" && projectId !== null) query.project = projectId;
  if (state.models.length) query.model = state.models;
  if (state.operations.length) query.operation = state.operations;
  if (state.metricTag) query.metric_tag = state.metricTag;
  if (state.promptTag) query.prompt_tag = state.promptTag;
  if (state.artifact) query.artifact = state.artifact;
  if (state.detectorLevel !== undefined) query.detector_level = state.detectorLevel;
  if (state.detectorCategory) query.detector_category = state.detectorCategory;
  if (state.minDetectorLevel !== undefined) query.min_detector_level = state.minDetectorLevel;
  if (state.maxQuality !== undefined) query.max_quality = state.maxQuality;
  if (state.minQuality !== undefined) query.min_quality = state.minQuality;
  if (state.minScore !== undefined) query.min_technical_score = state.minScore;
  if (state.minVisualScore !== undefined) query.min_visual_score = state.minVisualScore;
  if (state.maxScore !== undefined) query.max_technical_score = state.maxScore;
  if (state.maxVisualScore !== undefined) query.max_visual_score = state.maxVisualScore;
  if (state.rating === "any" && state.review === "kept") query.kept = true;
  if (state.rating === "any" && state.review === "pending") {
    query.favorite = false;
    query.disliked = false;
    query.kept = false;
  }
  if (state.rating === "liked") query.favorite = true;
  if (state.rating === "disliked") query.disliked = true;
  if (state.when !== "all") {
    const midnight = new Date(now);
    midnight.setDate(midnight.getDate() - DAYS_AGO[state.when]);
    midnight.setHours(0, 0, 0, 0);
    query.since = midnight.getTime() / 1000;
  }
  if (before !== undefined) query.before = before;
  if (facets) query.facets = facets;
  return query;
}

export function queueOperationKey(operation: string) {
  switch (operation) {
    case "create": case "refine": case "fill": case "edit": case "upscale": case "extend":
      return `queue.operation.${operation}` as const;
    case "add": return "lora.picker.add";
    case "remove": return "queue.action.remove";
    case "replace": return "grid.replaceWith";
    case "grid": return "grid.view.badge";
    default: return "create.feed.group.other";
  }
}

export function facetValues(list: WorkFacet<string>[], selected: string[]): WorkFacet<string>[] {
  const values = new Map(list.map((facet) => [facet.value, facet]));
  for (const value of selected) if (!values.has(value)) values.set(value, { value, count: 0 });
  return [...values.values()].sort((a, b) => b.count - a.count);
}

export function ratingCounts(rating: SearchState["rating"], facets: WorksFacets | null): { any: number | null; liked: number | null; disliked: number | null } {
  if (!facets) return { any: null, liked: null, disliked: null };
  return {
    any: rating === "any" ? facets.total : null,
    liked: rating !== "disliked" ? (facets.favorite.find(({ value }) => value)?.count ?? 0) : null,
    disliked: rating !== "liked" ? (facets.disliked.find(({ value }) => value)?.count ?? 0) : null,
  };
}
