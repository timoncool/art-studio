import { DEFAULTS, type SearchFilters, type SearchState } from "../create/search/worksQuery";

export const QUALITY_LIMIT = 35;
export const SCORE_LIMIT = 40;

export type QuickCleanupId = "lowQuality" | "lowAiScore" | "lowTechScore" | "mature" | "pending";

export type QuickCleanup = {
  id: QuickCleanupId;
  filters: Partial<SearchFilters>;
  sort: SearchState["sort"];
  autoSelect: boolean;
  limit?: number;
};

export const QUICK_CLEANUPS: readonly QuickCleanup[] = [
  { id: "lowQuality", filters: { maxQuality: QUALITY_LIMIT }, sort: "quality", autoSelect: true, limit: QUALITY_LIMIT },
  { id: "lowAiScore", filters: { maxVisualScore: SCORE_LIMIT }, sort: "visual_score", autoSelect: true, limit: SCORE_LIMIT },
  { id: "lowTechScore", filters: { maxScore: SCORE_LIMIT }, sort: "score", autoSelect: true, limit: SCORE_LIMIT },
  { id: "mature", filters: { minDetectorLevel: 2 }, sort: "detector_level", autoSelect: false },
  { id: "pending", filters: { rating: "any", review: "pending" }, sort: "recent", autoSelect: false },
];

const BOUNDS = ["maxQuality", "minQuality", "maxScore", "minScore", "maxVisualScore", "minVisualScore", "minDetectorLevel"] as const;

export function clearedState(scope: SearchState["scope"]): SearchState {
  return { ...DEFAULTS, scope, sort: "recent" };
}

export function applyQuickCleanup(state: SearchState, id: QuickCleanupId): SearchState {
  const preset = QUICK_CLEANUPS.find((entry) => entry.id === id);
  return { ...clearedState(state.scope), ...preset?.filters, sort: preset?.sort ?? "recent" } as SearchState;
}

export function quickCleanupOf(state: SearchState): QuickCleanupId | null {
  if (!isPlain(state)) return null;
  return QUICK_CLEANUPS.find((preset) => state.sort === preset.sort
    && BOUNDS.every((key) => state[key] === preset.filters[key])
    && state.rating === (preset.filters.rating ?? DEFAULTS.rating)
    && state.review === preset.filters.review)?.id ?? null;
}

function isPlain(state: SearchState): boolean {
  return !state.words.trim() && !state.semantic && state.promptExact === undefined && state.color === undefined
    && state.models.length === 0 && state.operations.length === 0 && state.when === "all"
    && !state.metricTag && !state.promptTag && !state.artifact && state.detectorLevel === undefined && !state.detectorCategory;
}
