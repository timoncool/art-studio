import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Recipe } from "../src/lib/art";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useKept } from "../src/components/create/form/kept";
import { useStyle } from "../src/components/create/sections/style/store";
import { applyRecipe, snapshot } from "../src/components/create/form/actions";

const card = (id: string, negative: boolean): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: negative, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
});

const shown: TaskView = {
  id: "t", prompt: "the first picture", model: "m", operation: "create",
  units: [{ jobId: null, index: 0, seed: 7, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w1", size: { width: 1024, height: 1024 }, error: null, refusal: {} }],
};

describe("press sends the prompt without its comments", () => {
  let sent: Recipe[];
  beforeEach(() => {
    sent = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const recipe = JSON.parse(String(init.body)) as Recipe;
      sent.push(recipe);
      return new Response(JSON.stringify({ id: "n", recipe, units: [] }), { status: 200 });
    });
    useCreate.setState(useCreate.getInitialState(), true);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("cuts comments from the prompt of a new picture and keeps Avoid only for a model that uses it", async () => {
    useCreate.setState({ models: [card("m", true)], modelId: "m", prompt: "a sea // note\n# whole line\nwaves", negative: "blur" });
    await useCreate.getState().press();
    expect(sent[0].prompt).toBe("a sea\nwaves");
    expect(sent[0].negative).toBe("blur");

    useCreate.setState({ models: [card("m", false)], modelId: "m", prompt: "a sea" });
    await useCreate.getState().press();
    expect(sent[1].negative).toBeUndefined();
  });

  it("cuts comments from the prompt of an extension", async () => {
    useCreate.setState({ models: [card("m", false)], modelId: "m", tasks: [shown], activeTask: "t", activeUnit: 0, mode: "extend", modePrompt: "a sea // note" });
    await useCreate.getState().press();
    expect(sent[0].operation).toBe("extend");
    expect(sent[0].prompt).toBe("a sea");
  });

  it("keeps the typed negative while effective guidance is one and sends it again when guidance changes", async () => {
    const model = card("guided", true);
    model.defaults.guidance = 1;
    useCreate.setState({ models: [model], modelId: model.id, prompt: "a sea", negative: "blur" });
    try {
      await useCreate.getState().press();
      expect(sent[0]).not.toHaveProperty("negative");
      expect(useCreate.getState().negative).toBe("blur");
      useKept.getState().keepDefault(model, "guidance", 4);
      await useCreate.getState().press();
      expect(sent[1]).toMatchObject({ guidance: 4, negative: "blur" });
      useCreate.getState().setForm({ guidance: "1,0" });
      await useCreate.getState().press();
      expect(sent[2]).not.toHaveProperty("negative");
      expect(useCreate.getState().negative).toBe("blur");
    } finally {
      useKept.getState().followDefault(model, "guidance");
    }
  });

  it("uses the last style guidance unless a typed value explicitly selects even the model default", async () => {
    const model = card("guided", true);
    model.defaults.guidance = 4;
    const base = { prompt: "{prompt}", negative: "noise", builtin: false, favorite: false, has_cover: false };
    const styles = [
      { ...base, id: "paint", name: "Paint", params: { guidance: 5 } },
      { ...base, id: "ink", name: "Ink", params: { guidance: 1 } },
    ];
    const { list, chosen } = useStyle.getState();
    useCreate.setState({ models: [model], modelId: model.id, prompt: "a sea", negative: "blur" });
    try {
      useStyle.setState({ list: styles, chosen: ["paint", "ink"] });
      await useCreate.getState().press();
      expect(sent[0].negative).toBeUndefined();
      expect(sent[0].guidance).toBeUndefined();
      expect(sent[0].styles).toEqual(["paint", "ink"]);
      const implicit = snapshot()!;
      useCreate.getState().setForm({ guidance: "4" });
      await useCreate.getState().press();
      expect(sent[1]).toMatchObject({ guidance: 4, negative: "blur" });
      const explicit = snapshot()!;
      useCreate.getState().setForm({ guidance: "" });
      useStyle.setState({ chosen: ["ink", "paint"] });
      await useCreate.getState().press();
      expect(sent[2].negative).toBe("blur");
      expect(applyRecipe(explicit.recipe, explicit.seedMode, explicit)).toBe(true);
      await useCreate.getState().press();
      expect(sent[3]).toMatchObject({ guidance: 4, negative: "blur" });
      expect(applyRecipe(implicit.recipe, implicit.seedMode, implicit)).toBe(true);
      await useCreate.getState().press();
      expect(sent[4].guidance).toBeUndefined();
      expect(sent[4].negative).toBeUndefined();
      useKept.getState().keepDefault(model, "guidance", 6);
      expect(applyRecipe(implicit.recipe, implicit.seedMode, implicit)).toBe(true);
      await useCreate.getState().press();
      expect(sent[5].guidance).toBe(1);
      expect(sent[5].negative).toBeUndefined();
    } finally {
      useKept.getState().followDefault(model, "guidance");
      useStyle.setState({ list, chosen });
    }
  });

  it("falls back to the task's prompt when the extension prompt is only a comment", async () => {
    useCreate.setState({ models: [card("m", false)], modelId: "m", tasks: [shown], activeTask: "t", activeUnit: 0, mode: "extend", modePrompt: "// nothing but a note" });
    await useCreate.getState().press();
    expect(sent[0].prompt).toBe("the first picture");
  });
});

describe("four lights on one seed (queueSameSeed)", () => {
  let sent: Recipe[];
  let failAt: number;
  beforeEach(() => {
    sent = [];
    failAt = -1;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (sent.length === failAt) {
        sent.push(JSON.parse(String(init.body)) as Recipe);
        return new Response(JSON.stringify({ code: "refused", detail: "no room" }), { status: 500 });
      }
      const recipe = JSON.parse(String(init.body)) as Recipe;
      sent.push(recipe);
      return new Response(JSON.stringify({ id: `n${sent.length}`, recipe, units: [] }), { status: 200 });
    });
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [card("m", false)], modelId: "m", count: 4 });
  });
  afterEach(() => vi.unstubAllGlobals());

  const prompts = ["a // note\nfox", "b", "c", "d"];

  it("sends one recipe per prompt, count 1, the person's seed, comments cut", async () => {
    useCreate.setState({ seed: "42" });
    expect(await useCreate.getState().queueSameSeed(prompts)).toBe(true);
    expect(sent.map((recipe) => recipe.prompt)).toEqual(["a\nfox", "b", "c", "d"]);
    expect(sent.every((recipe) => recipe.seed === 42 && recipe.count === 1)).toBe(true);
  });

  it("draws one seed for all pictures when the seed field is empty", async () => {
    expect(await useCreate.getState().queueSameSeed(prompts)).toBe(true);
    expect(sent).toHaveLength(4);
    expect(typeof sent[0].seed).toBe("number");
    expect(new Set(sent.map((recipe) => recipe.seed)).size).toBe(1);
  });

  it("stops at the first failure and keeps its error", async () => {
    failAt = 1;
    expect(await useCreate.getState().queueSameSeed(prompts)).toBe(false);
    expect(sent).toHaveLength(2);
    expect(useCreate.getState().submitError).not.toBeNull();
  });

  it("returns false without sending when the model card is missing", async () => {
    useCreate.setState({ modelId: "gone" });
    expect(await useCreate.getState().queueSameSeed(prompts)).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
