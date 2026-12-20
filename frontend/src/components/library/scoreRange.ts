import type { SearchFilters } from "../create/search/worksQuery";

export const SCORES = {
  quality_score: { lower: "minQuality", upper: "maxQuality", label: "detector.quality", hint: "scoreRange.qualityHint" },
  visual_score: { lower: "minVisualScore", upper: "maxVisualScore", label: "semanticReview.score", hint: "scoreRange.visualHint" },
  score: { lower: "minScore", upper: "maxScore", label: "libraryReview.score", hint: "scoreRange.technicalHint" },
} as const;
export type ScoreField = keyof typeof SCORES;
export type Bounds = readonly [number, number];
export const scoreFields = Object.keys(SCORES) as ScoreField[];

export function activeScore(filters: SearchFilters) {
  return scoreFields.find((key) => {
    const { lower, upper } = SCORES[key];
    return filters[lower] !== undefined || filters[upper] !== undefined;
  });
}

export function scorePatch(field: ScoreField, bounds?: Bounds): Partial<SearchFilters> {
  return {
    minQuality: undefined, maxQuality: undefined, minScore: undefined, maxScore: undefined,
    minVisualScore: undefined, maxVisualScore: undefined,
    ...(bounds && { [SCORES[field].lower]: bounds[0], [SCORES[field].upper]: bounds[1] }),
  };
}

export function moveBound([low, high]: Bounds, index: 0 | 1, value: number): Bounds {
  const n = Math.round(value);
  return index === 0 ? [Math.max(0, Math.min(n, high)), high] : [low, Math.min(100, Math.max(low, n))];
}
