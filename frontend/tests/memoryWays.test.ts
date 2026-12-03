import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { MemoryWays } from "../src/components/create/Stage";
import { againOf } from "../src/components/create/useMemoryExit";
import { api } from "../src/lib/api";
import { MEMORY_CONSENT } from "../src/lib/consents";
import type { MemoryExit, MemoryProblem, ModelCard, Recipe, Refusal, Size } from "../src/lib/art";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useCreate.setState(useCreate.getInitialState(), true);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const GIB = 1024 ** 3;

const form: ModelCard = {
  id: "form-model", name: "Form model", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: true, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};

const smaller: MemoryExit = { kind: "smaller_size", size: { width: 768, height: 768 }, text: "" };
const toRam: MemoryExit = { kind: "weights_to_ram", setting: { key: "memory_mode", value: "ram" }, text: "" };
const tiles: MemoryExit = { kind: "tiled_decode", raw: { key: "tiled_decode", value: true }, text: "" };
const ranOut: MemoryProblem = {
  code: "out_of_memory", blocks: true, memory: "card", when: "decoding", needed_bytes: 0, budget_bytes: 6 * GIB, text: "", exits: [smaller, toRam, tiles],
};

/** An older task of the feed: a refinement of another picture, with another model and prompt than the form now holds. */
const failedRecipe: Recipe = {
  model: "older-model", operation: "refine", prompt: "a lighthouse at dusk", width: 1024, height: 1024, count: 4, seed: 10,
  source: { work: "w-source", strength: 0.4 }, raw: { scheduler_shift: 3 },
};

function failed(refusal: Refusal): { task: TaskView; unit: UnitView } {
  const unit: UnitView = {
    jobId: "j-2", index: 1, seed: 11, status: "error", position: null, stage: "decoding", step: 0, steps: 0, pct: 0, frame: 0,
    work: null, size: { width: 1024, height: 1024 }, error: "out of memory", refusal,
  };
  return { task: { id: "t-old", prompt: "a lighthouse at dusk", model: "older-model", operation: "refine", source: "w-source", units: [unit], recipe: failedRecipe }, unit };
}

function setUp() {
  const enqueue = vi.fn<(recipe: Recipe, expected?: Size) => Promise<boolean>>(async () => true);
  const askPlan = vi.fn(async () => {});
  const setSelection = vi.spyOn(api, "setSelection").mockResolvedValue({} as Awaited<ReturnType<typeof api.setSelection>>);
  useCreate.setState({ models: [form], modelId: form.id, prompt: "a red kite", loaded: true, enqueue, askPlan });
  const refusal: Refusal = { problems: [ranOut] };
  const { task, unit } = failed(refusal);
  act(() => root.render(createElement(MemoryWays, { refusal, again: againOf(task, unit) })));
  const buttons = [...host.querySelectorAll<HTMLButtonElement>(".cr-ways button")];
  return { enqueue, askPlan, setSelection, buttons };
}

const click = async (button: HTMLButtonElement) => {
  await act(async () => { button.click(); });
};

describe("a way out under a failed picture", () => {
  it("sends that picture again at the smaller size, not the form", async () => {
    const { enqueue, buttons } = setUp();
    expect(buttons).toHaveLength(3);
    await click(buttons[0]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith({ ...failedRecipe, width: 768, height: 768, seed: 11, count: 1 }, { width: 768, height: 768 });
    const state = useCreate.getState();
    expect([state.modelId, state.prompt, state.exactSize]).toEqual([form.id, "a red kite", useCreate.getInitialState().exactSize]);
  });

  it("asks before changing the memory mode and sends the same picture once confirmed", async () => {
    vi.spyOn(api, "privacy").mockResolvedValue({ rows: [], consents: [], hub: null });
    const { enqueue, setSelection, buttons } = setUp();
    await click(buttons[1]);
    expect(setSelection).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    await click(dialog!.querySelectorAll("button")[1]);
    expect(setSelection).toHaveBeenCalledExactlyOnceWith("memory_mode", "ram");
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({ ...failedRecipe, seed: 11, count: 1 }, { width: 1024, height: 1024 });
  });

  it("uses remembered consent without opening the confirmation again", async () => {
    vi.spyOn(api, "privacy").mockResolvedValue({
      rows: [], hub: null, consents: [{ id: MEMORY_CONSENT, given: true, text: "" }],
    });
    const { enqueue, setSelection, buttons } = setUp();
    await click(buttons[1]);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(setSelection).toHaveBeenCalledExactlyOnceWith("memory_mode", "ram");
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("decodes that picture in tiles and leaves the form's own values", async () => {
    const { enqueue, buttons } = setUp();
    await click(buttons[2]);
    expect(enqueue).toHaveBeenCalledWith({ ...failedRecipe, raw: { scheduler_shift: 3, tiled_decode: true }, seed: 11, count: 1 }, { width: 1024, height: 1024 });
    expect(useCreate.getState().raw).toEqual(useCreate.getInitialState().raw);
  });

  it("without a recipe of the task applies the way out to the form and only asks the plan again", async () => {
    const enqueue = vi.fn(async () => true);
    const askPlan = vi.fn(async () => {});
    useCreate.setState({ enqueue, askPlan });
    const refusal: Refusal = { problems: [ranOut] };
    act(() => root.render(createElement(MemoryWays, { refusal, again: null })));
    await click(host.querySelectorAll<HTMLButtonElement>(".cr-ways button")[0]);
    expect(enqueue).not.toHaveBeenCalled();
    expect(askPlan).toHaveBeenCalledTimes(1);
    expect(useCreate.getState().exactSize).toEqual({ width: 768, height: 768 });
  });
});
