import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repeatSettings } from "../src/components/create/launchActions";
import { art, type Asset, type ModelCard, type Recipe } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { applyPreset } from "../src/components/create/form/actions";
import { presetOf, useKept } from "../src/components/create/form/kept";
import { settingsLines, useSwitchNotice } from "../src/components/create/modelSwitch";
import { entryOf } from "../src/components/create/sections/lora/logic";
import { useLora } from "../src/components/create/sections/lora/store";
import { toggle, useReferences } from "../src/components/create/sections/references/store";
import type { Slot } from "../src/components/create/sections/references/logic";

vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));

const card = (id: string, change: Partial<ModelCard> & { multiple?: number } = {}): ModelCard => ({
  id, name: id.toUpperCase(), engine: "mock", engine_name: "Mock", family: id, place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: "euler", scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: change.multiple ?? 16, max_pixels: 1024 * 1024 },
  params: [{ key: "detail", kind: "int", min: 1, max: 6, step: 1, default: 4, choices: [] }],
  ...change,
});
const fine = card("fine");
const coarse = card("coarse", { multiple: 64 });
const turbo = card("turbo", { defaults: { width: 1024, height: 1024, steps: 8, guidance: 1, sampler: "euler", scheduler: null }, caps: { ...card("x").caps, lora: false, references: 1 } });
const roomy = card("roomy", { caps: { ...card("x").caps, references: 3 } });

const slot = (id: string, change: Partial<Slot> = {}): Slot => ({
  id, source: { work: `w-${id}` }, width: 1000, height: 1000, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
  sent: { state: "ready", ref: { work: `w-${id}` } }, ...change,
});
const lora = (id: string, family: string): Asset => ({
  id, name: id, kind: "lora", sub_kind: null, family, base: family, bytes: 1, verified: true, file: `models/lora/${family}/${id}.safetensors`,
  triggers: [], description: null, cover: false, examples: [], problems: [],
});

const form = () => {
  const { modelId, steps, guidance, sampler, scheduler, raw, budget } = useCreate.getState();
  return { modelId, steps, guidance, sampler, scheduler, raw, budget };
};
const lines = () => useSwitchNotice.getState().notice?.lines.map((line) => line.key) ?? [];

beforeEach(() => {
  useSwitchNotice.setState({ notice: null });
  useKept.setState({ defaults: {}, typed: {}, undo: null, notice: null });
  useLora.setState({ entries: [], assets: [], phase: "ready", error: null, notice: null, recent: [], picker: null, modelKey: null });
  useReferences.setState({ slots: [], detail: "normal", notice: null, undo: null });
  useCreate.setState({
    models: [fine, coarse, turbo, roomy], modelId: "fine", prompt: "a cat", negative: "blurry", steps: "", seed: "7", count: 3, aspect: "16:9",
    exactSize: { width: 640, height: 480 }, budget: null, guidance: "", sampler: "", scheduler: "", raw: {},
  });
});

describe("switching the model in the Create form", () => {
  it("keeps the prompt, the negative prompt, the seed, the count and an exact size the new model accepts", () => {
    useCreate.getState().set({ modelId: "roomy" });
    expect(useCreate.getState()).toMatchObject({ modelId: "roomy", prompt: "a cat", negative: "blurry", seed: "7", count: 3, aspect: "16:9", exactSize: { width: 640, height: 480 } });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("drops an exact size the new model refuses and keeps the rest", () => {
    useCreate.getState().set({ modelId: "coarse" });
    expect(useCreate.getState()).toMatchObject({ modelId: "coarse", negative: "blurry", prompt: "a cat", exactSize: null });
  });

  it("tells the dropped exact size in the notice, and Undo gives back the size and the model", () => {
    useCreate.getState().set({ modelId: "coarse" });
    expect(useSwitchNotice.getState().notice?.lines).toEqual([{ key: "create.switch.exactSize", values: { model: "COARSE", width: 640, height: 480 } }]);
    useSwitchNotice.getState().undo();
    expect(useCreate.getState()).toMatchObject({ modelId: "fine", exactSize: { width: 640, height: 480 } });
  });

  it("says nothing about the size when the patch itself names the size or the proportion", () => {
    useCreate.getState().set({ modelId: "coarse", aspect: "1:1" });
    expect(useCreate.getState().exactSize).toBeNull();
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("drops the exact size when the aspect changes", () => {
    useCreate.getState().set({ aspect: "1:1" });
    expect(useCreate.getState().exactSize).toBeNull();
  });

  it("keeps a size budget the new model can hold and drops one it cannot, and says so", () => {
    useCreate.setState({ budget: 0.5 });
    useCreate.getState().set({ modelId: "roomy" });
    expect(useCreate.getState().budget).toBe(0.5);
    useCreate.setState({ budget: 2, modelId: "roomy" });
    useCreate.getState().set({ modelId: "fine" });
    expect(useCreate.getState().budget).toBeNull();
    expect(useSwitchNotice.getState().notice?.lines).toEqual([{ key: "create.switch.size", values: { model: "FINE" } }]);
  });
});

describe("what was tuned for a model", () => {
  const tune = () => useCreate.setState({ steps: "30", guidance: "9", sampler: "heun", scheduler: "karras", raw: { detail: 6 } });

  it("gives the new model its own numbers, keeps the old ones for the old model and brings them back on return", () => {
    tune();
    useCreate.getState().set({ modelId: "turbo" });
    expect(form()).toMatchObject({ modelId: "turbo", steps: "", guidance: "", sampler: "", scheduler: "", raw: {} });
    useCreate.setState({ steps: "5" });
    useCreate.getState().set({ modelId: "fine" });
    expect(form()).toMatchObject({ modelId: "fine", steps: "30", guidance: "9", sampler: "heun", scheduler: "karras", raw: { detail: 6 } });
    useCreate.getState().set({ modelId: "turbo" });
    expect(form().steps).toBe("5");
  });

  it("lists every changed value in one notice and nothing that did not change", () => {
    useCreate.setState({ steps: "30", raw: { detail: 6 } });
    useCreate.getState().set({ modelId: "turbo" });
    const notice = useSwitchNotice.getState().notice;
    expect(notice?.lines).toEqual([
      { key: "create.switch.defaults", values: { model: "TURBO", previous: "FINE" }, fields: [{ key: "create.steps" }, { text: "detail" }] },
    ]);
    useCreate.getState().set({ modelId: "fine" });
    expect(useSwitchNotice.getState().notice?.lines).toEqual([
      { key: "create.switch.restored", values: { model: "FINE" }, fields: [{ key: "create.steps" }, { text: "detail" }] },
    ]);
  });

  it("says nothing when nothing was tuned", () => {
    useCreate.getState().set({ modelId: "turbo" });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("takes everything back with one Undo, the tuned values and the model", () => {
    tune();
    useCreate.setState({ budget: 0.5 });
    useCreate.getState().set({ modelId: "turbo" });
    expect(form().steps).toBe("");
    useSwitchNotice.getState().undo();
    expect(form()).toMatchObject({ modelId: "fine", steps: "30", guidance: "9", sampler: "heun", scheduler: "karras", raw: { detail: 6 }, budget: 0.5 });
    expect(useSwitchNotice.getState().notice).toBeNull();
    expect(useKept.getState().typed).toEqual({});
  });

  it("brings the tuned values back with a recall of a picture made by the first model, whose own settings win", () => {
    tune();
    useCreate.getState().moveTo({ modelId: "turbo" }, true);
    useCreate.getState().moveTo({ modelId: "fine" }, true);
    expect(form()).toMatchObject({ steps: "30", sampler: "heun" });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("lists nothing for a settings line of values that stayed", () => {
    const same = { steps: "3", guidance: "", sampler: "", scheduler: "", raw: { a: 1 } };
    expect(settingsLines(same, { ...same, raw: { a: 1 } }, { before: null, after: null }, { from: "A", to: "B" })).toEqual([]);
  });
});

describe("what the sections do with a model switch, in the same notice", () => {
  it("switches off a LoRA the new model cannot take and references beyond its limit, and one Undo brings both back", () => {
    useLora.getState().add(lora("detail", "fine"));
    useReferences.setState({ slots: [slot("a"), slot("b")] });
    useCreate.setState({ steps: "30", modelId: "roomy" });
    useCreate.getState().set({ modelId: "turbo" });
    expect(lines()).toEqual(["create.switch.defaults", "create.refs.switchOff", "lora.notice.off"]);
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
    expect(useReferences.getState().slots.map((one) => [one.id, one.enabled])).toEqual([["a", true], ["b", false]]);
    useSwitchNotice.getState().undo();
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: true, autoOff: false });
    expect(useReferences.getState().slots.map((one) => [one.id, one.enabled, one.autoOff])).toEqual([["a", true, undefined], ["b", true, undefined]]);
    expect(useCreate.getState()).toMatchObject({ modelId: "roomy", steps: "30" });
    expect(useSwitchNotice.getState().notice).toBeNull();
    expect(useLora.getState().notice).toBeNull();
  });

  it("brings back what the switch turned off when a model that takes it is chosen again", () => {
    useCreate.setState({ modelId: "roomy" });
    expect(useLora.getState().add(lora("detail", "roomy"))).toBeNull();
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c", { enabled: false })] });
    useCreate.getState().set({ modelId: "turbo" });
    useCreate.getState().set({ modelId: "roomy" });
    expect(lines()).toEqual(["create.refs.switchBack", "lora.notice.back"]);
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: true });
    expect(useReferences.getState().slots.map((one) => [one.id, one.enabled])).toEqual([["a", true], ["b", true], ["c", false]]);
  });

  it("Undo of a switch that brought a LoRA back leaves it switched off by the model, and it comes back with the next return", () => {
    useCreate.setState({ modelId: "roomy" });
    expect(useLora.getState().add(lora("detail", "roomy"))).toBeNull();
    useLora.getState().applyModel(roomy);
    useCreate.getState().set({ modelId: "turbo" });
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
    useCreate.getState().set({ modelId: "roomy" });
    expect(lines()).toEqual(["lora.notice.back"]);
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: true, autoOff: false });
    useSwitchNotice.getState().undo();
    expect(useCreate.getState().modelId).toBe("turbo");
    const entry = useLora.getState().entries[0];
    expect(entry).toMatchObject({ enabled: false, autoOff: true });
    expect(entry.autoOff && !entry.enabled).toBe(true);
    useCreate.getState().set({ modelId: "roomy" });
    expect(lines()).toEqual(["lora.notice.back"]);
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: true, autoOff: false });
  });

  it("does not raise the LoRA notice of its own for a switch, and Undo leaves the LoRA key in line with the model", () => {
    useLora.getState().add(lora("detail", "fine"));
    useLora.getState().applyModel(fine);
    useCreate.getState().set({ modelId: "turbo" });
    expect(useLora.getState().notice).toBeNull();
    useSwitchNotice.getState().undo();
    expect(useLora.getState().modelKey).toBe("fine|fine|true");
    useCreate.getState().set({ modelId: "turbo" });
    expect(lines()).toEqual(["lora.notice.off"]);
  });

  it("starts from the entries as the person left them: a LoRA switched off by hand stays off", () => {
    useLora.getState().add(lora("detail", "fine"));
    useLora.setState({ entries: [{ ...entryOf(lora("detail", "fine")), enabled: false }] });
    useCreate.getState().set({ modelId: "turbo" });
    useCreate.getState().set({ modelId: "fine" });
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: false });
  });
});

describe("references and a model that takes none", () => {
  it("switches them all off with words for a model without references and brings them back with one that takes them", () => {
    useReferences.setState({ slots: [slot("a"), slot("b")] });
    useCreate.setState({ modelId: "roomy" });
    useCreate.getState().set({ modelId: "fine" });
    expect(lines()).toEqual(["create.refs.switchOffNone"]);
    expect(useReferences.getState().slots.every((one) => !one.enabled && one.autoOff)).toBe(true);
    useCreate.getState().set({ modelId: "roomy" });
    expect(lines()).toEqual(["create.refs.switchBack"]);
    expect(useReferences.getState().slots.map((one) => [one.enabled, one.autoOff])).toEqual([[true, undefined], [true, undefined]]);
  });
});

describe("callers that bring their own settings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("an example from the Models screen is a loud switch: its own steps are not told as changed, and Undo gives back the words too", () => {
    useCreate.setState({ prompt: "typed", negative: "typed negative", seed: "5", guidance: "9" });
    useCreate.getState().fill({ modelId: "turbo", prompt: "an owl", negative: "", size: null, steps: 12, seed: 99 });
    expect(useCreate.getState()).toMatchObject({ modelId: "turbo", prompt: "an owl", steps: "12", seed: "99", guidance: "" });
    expect(useSwitchNotice.getState().notice?.lines).toEqual([
      { key: "create.switch.defaults", values: { model: "TURBO", previous: "FINE" }, fields: [{ key: "create.form.guidance" }] },
    ]);
    useSwitchNotice.getState().undo();
    expect(useCreate.getState()).toMatchObject({ modelId: "fine", prompt: "typed", negative: "typed negative", seed: "5", steps: "", guidance: "9", exactSize: { width: 640, height: 480 } });
  });

  it.each([
    ["positive", { prompt: "an owl above the city" }, { prompt: "an owl above the city", negative: "typed negative" }],
    ["negative", { negative: "fog" }, { prompt: "typed", negative: "fog" }],
  ])("keeps %s prompt edits made after an example switched the model when Undo restores its settings", (_field, edits, expected) => {
    useCreate.setState({ prompt: "typed", negative: "typed negative", guidance: "9" });
    useCreate.getState().fill({ modelId: "turbo", prompt: "an owl", negative: "", size: null, steps: 12, seed: 99 });
    useCreate.getState().set(edits);
    expect(useSwitchNotice.getState().notice).not.toBeNull();
    useSwitchNotice.getState().undo();
    expect(useCreate.getState()).toMatchObject({ modelId: "fine", guidance: "9", ...expected });
  });

  it("a recall with the recipe in hand is quiet and clears the notice of an earlier switch", () => {
    useCreate.setState({ steps: "30" });
    useCreate.getState().set({ modelId: "turbo" });
    expect(useSwitchNotice.getState().notice).not.toBeNull();
    useCreate.getState().moveTo({ modelId: "roomy" }, true);
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it.each(["edit", "model", "selection", "error"])("a pending recall cannot overwrite a newer %s, even after a round trip", async action => {
    const unit = { index: 0, work: "w-1", status: "done", size: { width: 1024, height: 1024 } };
    useCreate.setState({ submitError: null, activeTask: "t1", tasks: [{ id: "t1", prompt: "owl", model: "fine", operation: "create", units: [unit] }] as never });
    const read = vi.spyOn(art, "work");
    if (action === "error") read.mockRejectedValue(new Error("stale"));
    else read.mockResolvedValue({ recipe: { model: "fine", count: 1, seed: 90, seed_mode: "locked" } } as Awaited<ReturnType<typeof art.work>>);
    const pending = useCreate.getState().recall("t1");
    if (action === "model") {
      useCreate.getState().set({ modelId: "roomy" });
      useCreate.getState().set({ modelId: "fine" });
    } else if (action === "selection") {
      useCreate.setState({ activeTask: null });
      useCreate.setState({ activeTask: "t1" });
    } else {
      useCreate.getState().set({ prompt: "fox", count: 4 });
    }
    const { prompt, count, seed } = useCreate.getState();
    await pending;
    expect(useCreate.getState()).toMatchObject({ prompt, count, seed, submitError: null });
  });

  it("Undo of a recall switch is not undone by the recipe that arrives later", async () => {
    let arrive: (answer: { recipe: Recipe }) => void = () => {};
    vi.spyOn(art, "work").mockReturnValue(new Promise((resolve) => { arrive = resolve as typeof arrive; }));
    const unit = { index: 0, work: "w-1", status: "done", size: { width: 1024, height: 1024 } };
    useCreate.setState({ steps: "30", activeTask: "t1", tasks: [{ id: "t1", prompt: "an owl", model: "turbo", operation: "create", units: [unit] }] as never });
    const pending = useCreate.getState().recall("t1");
    expect(useCreate.getState().modelId).toBe("turbo");
    expect(useSwitchNotice.getState().notice).not.toBeNull();
    useSwitchNotice.getState().undo();
    expect(useCreate.getState()).toMatchObject({
      modelId: "fine", prompt: "a cat", negative: "blurry", seed: "7", count: 3,
      aspect: "16:9", exactSize: { width: 640, height: 480 }, steps: "30",
    });
    arrive({ recipe: { model: "turbo", prompt: "an owl", steps: 8, guidance: 1 } });
    await pending;
    expect(useCreate.getState()).toMatchObject({ modelId: "fine", steps: "30", prompt: "a cat" });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("keeps supported inputs and drops the incompatible size while a recipe is pending, then respects a later model choice", async () => {
    const recipe: Recipe = { model: "coarse", negative: "fog", count: 1, steps: 24, width: 1024, height: 1024 };
    let resolveWork!: (work: Awaited<ReturnType<typeof art.work>>) => void;
    const work = new Promise<Awaited<ReturnType<typeof art.work>>>((resolve) => {
      resolveWork = resolve;
    });
    vi.spyOn(art, "work").mockReturnValue(work);
    const unit = { index: 0, work: "w-1", status: "done", size: { width: 640, height: 512 } };
    useCreate.setState({ activeTask: "t1", tasks: [{ id: "t1", prompt: "an owl", model: "coarse", operation: "create", units: [unit] }] as never });

    const pending = useCreate.getState().recall("t1");
    expect(art.work).toHaveBeenCalledWith("w-1");
    expect(useCreate.getState()).toMatchObject({
      modelId: "coarse", prompt: "an owl", negative: "blurry", seed: "7", count: 3, aspect: "16:9", exactSize: null,
    });
    expect(useSwitchNotice.getState().notice?.lines).toEqual([
      { key: "create.switch.exactSize", values: { model: "COARSE", width: 640, height: 480 } },
    ]);

    useCreate.getState().set({ modelId: "roomy", prompt: "a lake", steps: "32" });
    resolveWork({ recipe } as Awaited<ReturnType<typeof art.work>>);
    await pending;
    expect(useCreate.getState().tasks[0].recipe).toEqual(recipe);
    expect(useCreate.getState()).toMatchObject({
      modelId: "roomy", prompt: "a lake", negative: "blurry", seed: "7", count: 3, aspect: "16:9", exactSize: null, steps: "32",
    });
  });

  it("a recall that is not followed by a recipe tells what it changed", () => {
    useCreate.setState({ steps: "30" });
    useCreate.getState().moveTo({ modelId: "turbo" }, false);
    expect(lines()).toEqual(["create.switch.defaults"]);
  });
});

describe("what the person decided stands against a switch", () => {
  it("a reference the person switched off by hand does not come back with a model that takes it", () => {
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c")] });
    useCreate.setState({ modelId: "roomy" });
    useCreate.getState().set({ modelId: "turbo" });
    expect(useReferences.getState().slots.map((one) => [one.enabled, one.autoOff])).toEqual([[true, undefined], [false, true], [false, true]]);
    toggle("b");
    toggle("b");
    useCreate.getState().set({ modelId: "roomy" });
    expect(useReferences.getState().slots.map((one) => [one.id, one.enabled])).toEqual([["a", true], ["b", false], ["c", true]]);
  });

  it("Undo of a switch leaves the LoRA key in line with the model, so the same switch again works", () => {
    useCreate.setState({ steps: "30" });
    useCreate.getState().set({ modelId: "turbo" });
    useSwitchNotice.getState().undo();
    useLora.getState().add(lora("detail", "fine"));
    useCreate.getState().set({ modelId: "turbo" });
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
  });

  it("applying a preset moves the model quietly", () => {
    useCreate.setState({ steps: "30" });
    useCreate.getState().set({ modelId: "turbo" });
    expect(useSwitchNotice.getState().notice).not.toBeNull();
    useKept.getState().savePreset(presetOf("p", "Fine", { model: "roomy", count: 2 }, false, "random"));
    expect(applyPreset(useKept.getState().presets[0])).toBe(true);
    expect(useCreate.getState().modelId).toBe("roomy");
    expect(useSwitchNotice.getState().notice).toBeNull();
  });
});

describe("repeating the settings of a picture", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("takes its model and numbers but leaves the canvas as it is, even where the model refuses the size", async () => {
    const recipe = { model: "coarse", prompt: "a lake", steps: 24, guidance: 4.5, sampler: "heun", width: 1024, height: 1024 };
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({
      id: "w1", recipe, prompt: "a lake", favorite: false, disliked: false, origin: { engine: "mock", engine_version: "1", model: "COARSE", family: "coarse", place: "local", seed: 5, settings: {} },
    }), { status: 200 })));
    useCreate.setState({ budget: 0.5 });
    await repeatSettings("w1");
    expect(useCreate.getState()).toMatchObject({
      modelId: "coarse", steps: "24", guidance: "4.5", sampler: "heun", seed: "5", exactSize: { width: 640, height: 480 }, budget: 0.5,
    });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });
});
