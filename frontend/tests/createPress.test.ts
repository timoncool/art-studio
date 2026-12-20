import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard, type PromptStyle, type Recipe } from "../src/lib/art";
import type { GridPlan } from "../src/lib/grids";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { usePlanAsk } from "../src/components/create/usePlanAsk";
import { presetOf, useKept } from "../src/components/create/form/kept";
import { PENDING_STYLE_GUIDANCE } from "../src/components/create/form/settings";
import { repeatSettings } from "../src/components/create/launchActions";
import { problemsOf } from "../src/components/create/sections";
import { useGrid } from "../src/components/create/sections/grid/store";
import { useStyle } from "../src/components/create/sections/style/store";
import { applyPreset, applyRecipe, resetSettings, savePreset, setField, snapshot } from "../src/components/create/form/actions";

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

  it("queues a separate next recipe without replacing the active job or its prompt", async () => {
    const running: TaskView = { ...shown, units: [{ ...shown.units[0], status: "running", jobId: "job", work: null }] };
    useCreate.setState({ models: [card("m", false), card("other", false)], modelId: "other",
      tasks: [running], activeTask: running.id, activeUnit: 0, prompt: "next idea", count: 7 });
    expect(await useCreate.getState().press()).toBe(true);
    expect(sent).toMatchObject([{ prompt: "next idea", model: "other", count: 7 }]);
    expect(useCreate.getState().tasks.find(t => t.id === running.id)).toMatchObject({
      model: "m", prompt: "the first picture", units: [{ jobId: "job", status: "running" }],
    });
  });

  it("cuts comments from the prompt of a new picture and keeps Avoid only for a model that uses it", async () => {
    useCreate.setState({ models: [card("m", true)], modelId: "m", prompt: "a sea // note\n# whole line\nwaves", negative: "blur" });
    await useCreate.getState().press();
    expect(sent[0].prompt).toBe("a sea\nwaves");
    expect(sent[0].negative).toBe("blur");

    useCreate.setState({ models: [card("m", false)], modelId: "m", prompt: "a sea" });
    await useCreate.getState().press();
    expect(sent[1].negative).toBeUndefined();
  });

  it("passes a single top strip, edited prompt, context and controls for the shown picture", async () => {
    const model = card("m", true);
    model.caps.mask = "native";
    model.defaults.guidance = 5;
    model.defaults.sampler = "euler";
    const sides = { left: 0, top: 240, right: 0, bottom: 0 };
    useCreate.setState({ models: [model], modelId: model.id, tasks: [shown], activeTask: "t", activeUnit: 0,
      mode: "extend", modePrompt: "красивое голубое небо // draft", sides, extendContext: 192,
      seed: "42", seedMode: "locked", steps: "8", guidance: "1", sampler: "heun" });
    expect(await useCreate.getState().press()).toBe(true);
    expect(sent).toMatchObject([{ operation: "extend", source: { work: "w1" }, extend: sides, extend_context: 192,
      prompt: "красивое голубое небо", width: 1024, height: 1264, seed: 42, steps: 8, guidance: 1, sampler: "heun" }]);
  });

  it("cuts comments from the prompt of an extension", async () => {
    useCreate.setState({ models: [card("m", false)], modelId: "m", tasks: [shown], activeTask: "t", activeUnit: 0, mode: "extend", modePrompt: "a sea // note" });
    await useCreate.getState().press();
    expect(sent[0].operation).toBe("extend");
    expect(sent[0].prompt).toBe("a sea");
  });

  it.each([1, 3])("sends one server-owned refinement chain for %i passes", async (loopbackCount) => {
    const model = card("m", false);
    model.caps.refine = true;
    useCreate.setState({
      models: [model], modelId: model.id, tasks: [shown], activeTask: "t", activeUnit: 0,
      mode: "refine", modePrompt: "a sea // note", count: 2, loopbackCount,
    });
    expect(await useCreate.getState().press()).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ operation: "refine", prompt: "a sea", source: { work: "w1" } });
    if (loopbackCount === 1) {
      expect(sent[0]).toHaveProperty("count", 2);
      expect(sent[0]).not.toHaveProperty("loopback_count");
    } else {
      expect(sent[0]).toMatchObject({ count: 1, loopback_count: loopbackCount });
    }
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
    const { list, chosen, phase } = useStyle.getState();
    useCreate.setState({ models: [model], modelId: model.id, prompt: "a sea", negative: "blur" });
    try {
      useStyle.setState({ list: styles, chosen: ["paint", "ink"], phase: "ready" });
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
      useStyle.setState({ list, chosen, phase });
    }
  });

  describe("saved style guidance", () => {
    const model = card("preset-model", true);
    model.defaults.guidance = 4;
    const other = card("other", true);
    other.defaults.guidance = 5;
    const ink: PromptStyle = { id: "ink", name: "Ink", prompt: "{prompt}", negative: "noise", builtin: false, favorite: false, has_cover: false, params: { guidance: 1 } };
    const preset = presetOf("ink-preset", "In ink", { model: model.id, prompt: "a sea", negative: "blur", styles: [ink.id] }, true, "random");

    let finish: (list: PromptStyle[]) => void;
    let loaded: Promise<void>;
    let previous: ReturnType<typeof useStyle.getState>;

    beforeEach(() => {
      previous = useStyle.getState();
      useStyle.setState({ chosen: [], list: [], phase: "idle", error: null });
      useCreate.setState({ models: [model, other], modelId: model.id });
      useKept.getState().keepDefault(model, "guidance", 6);
      vi.spyOn(art, "styles").mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      loaded = useStyle.getState().load();
    });

    afterEach(async () => {
      finish([ink]);
      await loaded;
      useStyle.setState(previous, true);
      useKept.getState().followDefault(model, "guidance");
      useKept.getState().followDefault(other, "guidance");
      useKept.setState({ presets: [], undo: null, notice: null });
      vi.restoreAllMocks();
    });

    it("restores the style value when it arrives without replacing other form edits", async () => {
      expect(applyPreset(preset)).toBe(true);
      expect(useCreate.getState()).toMatchObject({ guidance: PENDING_STYLE_GUIDANCE, prompt: "a sea" });
      expect(useKept.getState().undo?.words).toMatchObject({ key: "create.form.presetApplied", values: { name: preset.name } });
      useCreate.getState().set({ prompt: "a harbour" });
      setField("steps", 24);
      finish([ink]);
      await loaded;
      expect(await useCreate.getState().press()).toBe(true);
      expect(sent[0]).toMatchObject({ guidance: 1, prompt: "a harbour", steps: 24, styles: [ink.id] });
      expect(sent[0].negative).toBeUndefined();
    });

    it("lets the service resolve guidance on a launch and keeps it implicit in a save while loading", async () => {
      expect(applyPreset(preset)).toBe(true);
      expect(await useCreate.getState().press()).toBe(true);
      expect(sent[0]).toMatchObject({ styles: [ink.id] });
      expect(sent[0].guidance).toBeUndefined();
      expect(savePreset("Saved while loading", true)).toBeNull();
      expect(useKept.getState().presets[0].recipe).toMatchObject({ styles: [ink.id] });
      expect(useKept.getState().presets[0].recipe.guidance).toBeUndefined();

      finish([{ ...ink, params: {} }]);
      await loaded;
      expect(await useCreate.getState().press()).toBe(true);
      expect(sent[1]).toMatchObject({ guidance: 4, styles: [ink.id] });
    });

    it("honors Reset while style guidance is pending", async () => {
      expect(applyPreset(preset)).toBe(true);
      resetSettings();
      finish([ink]);
      await loaded;
      expect(useCreate.getState().guidance).toBe("");
      expect(snapshot()?.recipe.guidance).toBe(6);
    });

    it.each([false, true])("restores pending guidance on Undo (catalogue already ready: %s)", async (ready) => {
      expect(applyPreset(preset)).toBe(true);
      resetSettings();
      expect(useCreate.getState().guidance).toBe("");
      if (ready) {
        finish([ink]);
        await loaded;
        expect(useCreate.getState().guidance).toBe("");
      }

      useKept.getState().takeBack();
      if (!ready) {
        expect(useCreate.getState().guidance).toBe(PENDING_STYLE_GUIDANCE);
        finish([ink]);
        await loaded;
      }
      expect(useCreate.getState().guidance).toBe("1");
    });

    it("keeps a styled Repeat Settings pending when it replaces another model's pending preset", async () => {
      expect(applyPreset(preset)).toBe(true);
      useKept.getState().keepDefault(other, "guidance", 7);
      const recipe: Recipe = { model: other.id, prompt: "a bay", styles: ["paint"] };
      vi.spyOn(art, "work").mockResolvedValue({
        id: "w1", created_at: 0, file: "w1.png", width: 1024, height: 1024, recipe, prompt: "a bay", operation: "create",
        origin: { engine: "mock", engine_version: "1", model: other.id, family: other.family, place: other.place, seed: 17, settings: {} },
        timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, favorite: false, disliked: false,
      });

      await repeatSettings("w1");
      expect(useCreate.getState()).toMatchObject({ modelId: other.id, guidance: PENDING_STYLE_GUIDANCE, prompt: "a bay" });
      expect(useStyle.getState().chosen).toEqual(["paint"]);
      finish([ink, { ...ink, id: "paint", name: "Paint", params: { guidance: 3 } }]);
      await loaded;
      expect(snapshot()?.recipe).toMatchObject({ model: other.id, guidance: 3, styles: ["paint"] });
    });

    it("honors the blank typed guidance applied after restoring a project's recipe", async () => {
      expect(applyRecipe(preset.recipe, preset.seedMode, null)).toBe(true);
      useCreate.getState().setForm({ guidance: "", steps: "25", sampler: "", scheduler: "", raw: {}, aspect: "1:1", budget: null, exactSize: null });
      finish([ink]);
      await loaded;
      expect(useCreate.getState()).toMatchObject({ guidance: "", steps: "25" });
      expect(snapshot()?.recipe.guidance).toBe(6);
    });

    it("does not replace guidance typed after a preset is applied", async () => {
      expect(applyPreset(preset)).toBe(true);
      useCreate.getState().setForm({ guidance: "9" });
      finish([ink]);
      await loaded;
      expect(useCreate.getState().guidance).toBe("9");
    });

    it("keeps a newer preset's explicit guidance even for the same style", async () => {
      expect(applyPreset(preset)).toBe(true);
      const newer = presetOf("newer", "Explicit", { ...preset.recipe, guidance: 4 }, true, "random");
      expect(applyPreset(newer)).toBe(true);
      expect(useCreate.getState().guidance).toBe("4");
      finish([ink]);
      await loaded;
      expect(useCreate.getState().guidance).toBe("4");
      expect(useKept.getState().undo?.words.values?.name).toBe(newer.name);
    });

    it("does not restore pending guidance after a model change", async () => {
      expect(applyPreset(preset)).toBe(true);
      useCreate.getState().moveTo({ modelId: "other" }, true);
      useCreate.getState().moveTo({ modelId: model.id }, true);
      finish([ink]);
      await loaded;
      expect(useCreate.getState().guidance).toBe("");
    });

    it("keeps the missing-style problem after a ready catalogue confirms the style is absent", async () => {
      expect(applyPreset(preset)).toBe(true);
      expect(useCreate.getState().guidance).toBe(PENDING_STYLE_GUIDANCE);
      expect(problemsOf(model).some((problem) => problem.id === "style.ink.missing")).toBe(false);
      finish([]);
      await loaded;
      expect(useCreate.getState().guidance).toBe("4");
      expect(useStyle.getState().chosen).toEqual([ink.id]);
      expect(problemsOf(model)).toContainEqual(expect.objectContaining({ id: "style.ink.missing", blocks: true }));
    });
  });

  it("falls back to the task's prompt when the extension prompt is only a comment", async () => {
    useCreate.setState({ models: [card("m", false)], modelId: "m", tasks: [shown], activeTask: "t", activeUnit: 0, mode: "extend", modePrompt: "// nothing but a note" });
    await useCreate.getState().press();
    expect(sent[0].prompt).toBe("the first picture");
  });
});

it("requests memory rotation only for a settled model change, never for prompt edits", async () => {
  function Probe() { usePlanAsk(); return null; }
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = useCreate.getState();
  const root = createRoot(document.createElement("div"));
  const plan = vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
    recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: null, strategy: "" },
    problems: [], time_source: "unknown", time_stale: false,
  }));
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(320); });
  try {
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ loaded: true, models: [card("a", false), card("b", false)], modelId: "a", prompt: "sea" });
    act(() => root.render(createElement(Probe)));
    await settle();
    act(() => useCreate.setState({ modelId: "b" }));
    await settle();
    act(() => useCreate.setState({ prompt: "sky" }));
    await settle();
    expect(plan.mock.calls.map(([recipe, rotate]) => [recipe.model, !!rotate])).toEqual([
      ["a", false], ["b", true], ["b", false],
    ]);
  } finally {
    act(() => root.unmount());
    useCreate.setState(previous, true);
    plan.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("replans after editing and clearing retained Avoid", async () => {
  function PlanProbe() {
    usePlanAsk();
    return null;
  }

  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previousCreate = useCreate.getState();
  const previousGrid = useGrid.getState();
  const root = createRoot(document.createElement("div"));
  const pending: Array<(plan: GridPlan) => void> = [];
  const gridPlan = vi.spyOn(art, "gridPlan").mockImplementation(
    () => new Promise((resolve) => { pending.push(resolve); }),
  );
  const normalPlan = vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
    recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: null, strategy: "" },
    problems: [], time_source: "unknown", time_stale: false,
  }));
  const plan: GridPlan = {
    cells: 2, labels: [["8", "16"]], reset: [], seed: 1, seconds: 0, seconds_unknown: 2,
    vram_bytes: 0, ram_bytes: 0, model_loads: 1, blocked: [],
  };
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  try {
    useCreate.setState(useCreate.getInitialState(), true);
    useGrid.setState(useGrid.getInitialState(), true);
    useCreate.setState({ loaded: true, models: [card("m", false)], modelId: "m", prompt: "a sea", negative: "blur" });
    useGrid.getState().add("value", "seed", ["8", "16"]);
    act(() => root.render(createElement(PlanProbe)));
    await advance(320);
    expect(gridPlan).toHaveBeenCalledTimes(1);

    act(() => {
      useGrid.getState().focused();
      useCreate.getState().set({ panelOpen: true, negative: " blur " });
    });
    await advance(320);
    expect(gridPlan).toHaveBeenCalledTimes(1);

    act(() => useCreate.getState().set({ negative: "noise" }));
    await advance(319);
    expect(gridPlan).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(gridPlan).toHaveBeenCalledTimes(2);

    act(() => useCreate.getState().set({ negative: "" }));
    await advance(320);
    expect(gridPlan).toHaveBeenCalledTimes(3);
    expect(normalPlan).toHaveBeenCalledTimes(3);
    for (const [recipe] of normalPlan.mock.calls) expect(recipe.negative).toBeUndefined();

    await act(async () => {
      pending[2](plan);
      pending[1]({ ...plan, seed: 2 });
      pending[0]({ ...plan, seed: 3 });
    });
    expect(useGrid.getState().plan).toEqual({ state: "ok", plan });
  } finally {
    act(() => root.unmount());
    useGrid.setState(previousGrid, true);
    useCreate.setState(previousCreate, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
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
