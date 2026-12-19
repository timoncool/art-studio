import { describe, expect, it } from "vitest";
import { DEFAULTS, type SearchState } from "../src/components/create/search/worksQuery";
import { applyQuickCleanup, QUALITY_LIMIT, quickCleanupOf, SCORE_LIMIT } from "../src/components/library/quickActions";

describe("library quick cleanup presets", () => {
  it("applies a cleanup preset alone, keeping the project scope", () => {
    const dirty = { ...DEFAULTS, scope: "all" as const, words: "cat", models: ["x"], metricTag: "forest", sort: "random" as const, randomSeed: 4 };
    expect(applyQuickCleanup(dirty, "lowQuality")).toEqual({
      ...DEFAULTS, words: "", rating: "any", models: [], operations: [], when: "all", scope: "all", sort: "quality", maxQuality: QUALITY_LIMIT,
    });
    expect(applyQuickCleanup(dirty, "lowAiScore")).toMatchObject({ maxVisualScore: SCORE_LIMIT, sort: "visual_score", words: "" });
    expect(applyQuickCleanup(dirty, "lowTechScore")).toMatchObject({ maxScore: SCORE_LIMIT, sort: "score" });
    expect(applyQuickCleanup(dirty, "mature")).toMatchObject({ minDetectorLevel: 2, sort: "detector_level" });
    expect(applyQuickCleanup(dirty, "pending")).toMatchObject({ rating: "any", review: "pending", sort: "recent" });
  });

  it("recognizes only an exact preset state and forgets it after a manual filter", () => {
    const state = applyQuickCleanup(DEFAULTS, "lowQuality");
    expect(quickCleanupOf(state)).toBe("lowQuality");
    expect(quickCleanupOf(applyQuickCleanup(state, "mature"))).toBe("mature");
    expect(quickCleanupOf({ ...state, sort: "recent" } as SearchState)).toBeNull();
    expect(quickCleanupOf({ ...state, metricTag: "forest" })).toBeNull();
    expect(quickCleanupOf({ ...DEFAULTS, maxQuality: 10, sort: "quality" } as SearchState)).toBeNull();
    expect(quickCleanupOf(DEFAULTS)).toBeNull();
  });
});
