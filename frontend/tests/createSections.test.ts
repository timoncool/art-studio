import { describe, expect, it } from "vitest";
import type { ModelCard, Recipe } from "../src/lib/art";
import { contributed, problemsOf, recallSections, SECTIONS, touchSections, useSections, type Section, type SectionId } from "../src/components/create/sections";

const model = { id: "m" } as ModelCard;

function section(id: SectionId, order: number, part: Partial<Recipe>, seen: string[] = []): Section {
  return {
    id, order,
    contribute: (recipe) => ({ ...recipe, ...part }),
    summary: () => null,
    changed: () => false,
    problems: () => [{ id: `${id}.problem`, words: { key: "create.off" }, blocks: true }],
    recall: (recipe) => { seen.push(`${id}:${recipe.model}`); },
    Body: () => null,
  };
}

describe("sections of the request form", () => {
  it("has a unique id per section found in the sections folder", () => {
    const ids = SECTIONS.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds the recipe through every section in turn", () => {
    const lora = section("lora", 2, { loras: [{ asset: "a", weight: 0.8 }] });
    const refs = section("references", 1, { references: [{ work: "w" }] });
    const made = contributed({ model: "m", prompt: "a cat" }, model, [refs, lora]);
    expect(made).toEqual({ model: "m", prompt: "a cat", references: [{ work: "w" }], loras: [{ asset: "a", weight: 0.8 }] });
  });

  it("leaves a recipe as it came when there is no section", () => {
    const recipe: Recipe = { model: "m", prompt: "a cat" };
    expect(contributed(recipe, model, [])).toBe(recipe);
  });

  it("gathers the problems of every section and recalls each from a past recipe", () => {
    const seen: string[] = [];
    const both = [section("style", 1, {}, seen), section("post", 2, {}, seen)];
    expect(problemsOf(model, both).map((one) => one.id)).toEqual(["style.problem", "post.problem"]);
    recallSections({ model: "m" }, both);
    expect(seen).toEqual(["style:m", "post:m"]);
  });

  it("counts every change a section reports", () => {
    const before = useSections.getState().revision;
    touchSections();
    expect(useSections.getState().revision).toBe(before + 1);
  });
});
