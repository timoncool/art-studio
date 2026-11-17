import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Recipe } from "../src/lib/art";
import { useCreate, type TaskView } from "../src/components/create/createStore";

const card = (id: string, negative: boolean): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: negative, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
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

  it("falls back to the task's prompt when the extension prompt is only a comment", async () => {
    useCreate.setState({ models: [card("m", false)], modelId: "m", tasks: [shown], activeTask: "t", activeUnit: 0, mode: "extend", modePrompt: "// nothing but a note" });
    await useCreate.getState().press();
    expect(sent[0].prompt).toBe("the first picture");
  });
});
