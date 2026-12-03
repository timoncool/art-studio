import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Work } from "../src/lib/art";
import { modelCan, recalledOfWork } from "../src/components/create/createLogic";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { upscaleInCreate } from "../src/components/viewer/repeat";

const card = (id: string, upscale: boolean): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
});
const plain = card("m1", false);
const sharp = card("m2", true);

const work = (patch: Partial<Work> = {}): Work => ({
  id: "w1", created_at: 1, file: "a.png", width: 1360, height: 768, prompt: "a lake", operation: "create", favorite: false, disliked: false,
  recipe: { model: "m1", prompt: "a lake", negative: "blur", steps: 32, count: 3, width: 1360, height: 768 },
  origin: { engine: "sdcpp", engine_version: "1.2", model: "m1", family: "f", place: "local", seed: 7, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  ...patch,
});

const unit = (workId: string | null, status: UnitView["status"] = "done"): UnitView => ({
  jobId: null, index: 0, seed: 7, status, position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: workId, size: { width: 1024, height: 1024 }, error: null, refusal: {},
});
const task = (id: string, units: UnitView[]): TaskView => ({ id, prompt: `prompt of ${id}`, model: "m1", operation: "create", units });

describe("recalledOfWork", () => {
  const models = [plain];
  it("gives the whole form of a picture, as the recall of a task does, with the seed", () => {
    expect(recalledOfWork(work(), "all", models)).toEqual({
      prompt: "a lake", modelId: "m1", aspect: "16:9", count: 3, steps: "32", negative: "blur", seed: "7",
    });
  });
  it("leaves the steps blank when they are the model's own and clears the seed without it", () => {
    const own = work({ recipe: { model: "m1", prompt: "a lake", steps: 20 } });
    expect(recalledOfWork(own, "noSeed", models)).toMatchObject({ steps: "", seed: "", negative: "" });
  });
  it("keeps the exact size when no aspect of the model has it", () => {
    expect(recalledOfWork(work({ width: 1280, height: 720, recipe: { model: "m1", prompt: "x", width: 1280, height: 720 } }), "all", models)?.exactSize).toEqual({ width: 1280, height: 720 });
  });
  it("gives one part, or nothing", () => {
    expect(recalledOfWork(work(), "seed", models)).toEqual({ seed: "7" });
    expect(recalledOfWork(work(), "size", models)).toEqual({ exactSize: { width: 1360, height: 768 } });
    expect(recalledOfWork(work(), "prompt", models)).toEqual({ prompt: "a lake", negative: "blur" });
    expect(recalledOfWork(work({ operation: "upscale" }), "all", models)).toBeNull();
  });
  it("has no model when the model is not installed here", () => {
    expect(recalledOfWork(work(), "all", [])?.modelId).toBeUndefined();
  });
});

describe("modelCan", () => {
  it("follows the capabilities of the card", () => {
    expect(modelCan(plain, "upscale")).toBe(false);
    expect(modelCan(sharp, "upscale")).toBe(true);
    expect(modelCan(sharp, "extend")).toBe(false);
    expect(modelCan(undefined, "upscale")).toBe(false);
  });
});

describe("the Create form from the viewer", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({
      models: [plain, sharp], modelId: "m1", prompt: "typed", aspect: "4:3", count: 5, steps: "9", seed: "1234",
      tasks: [task("a", [unit("w-a")]), task("failed", [unit(null, "error")])], activeTask: "failed", viewing: "w-a", viewingCompare: true,
    });
  });

  it("repeats through the same mechanism as the task recall: count, aspect and no stale exact size", () => {
    useCreate.setState({ exactSize: { width: 640, height: 640 } });
    expect(useCreate.getState().recallWork(work(), "all")).toBe(true);
    const { prompt, aspect, count, steps, seed, exactSize, modelId } = useCreate.getState();
    expect({ prompt, aspect, count, steps, seed, exactSize, modelId }).toEqual({ prompt: "a lake", aspect: "16:9", count: 3, steps: "32", seed: "7", exactSize: null, modelId: "m1" });
  });
  it("refuses a part the picture does not have and leaves the form alone", () => {
    expect(useCreate.getState().recallWork(work({ operation: "upscale" }), "all")).toBe(false);
    expect(useCreate.getState().prompt).toBe("typed");
  });

  it("opens on the exact finished picture with a model that cannot upscale by itself", () => {
    expect(upscaleInCreate("w-a")).toBeNull();
    const state = useCreate.getState();
    expect({ viewing: state.viewing, active: state.activeTask, mode: state.mode }).toEqual({ viewing: null, active: "a", mode: "upscale" });
    expect(state.modelId).toBe("m1");
  });
  it("refuses a picture the screen does not know", () => {
    expect(upscaleInCreate("elsewhere")).toBe("viewer.steps.cannotUpscale");
    expect(useCreate.getState().viewing).toBe("w-a");
  });
  it("opens the upscale step and closes the viewer with no models", () => {
    useCreate.setState({ modelId: null, models: [] });
    expect(upscaleInCreate("w-a")).toBeNull();
    const state = useCreate.getState();
    expect({ viewing: state.viewing, active: state.activeTask, mode: state.mode }).toEqual({ viewing: null, active: "a", mode: "upscale" });
  });
  it("requires a finished work but keeps the model gate for extension", () => {
    useCreate.getState().setMode("upscale");
    expect(useCreate.getState().mode).toBeNull();
    useCreate.getState().select("a");
    useCreate.getState().setMode("extend");
    expect(useCreate.getState().mode).toBeNull();
    useCreate.getState().setMode("upscale");
    expect(useCreate.getState().mode).toBe("upscale");
  });
});

describe("a run that fails as a whole", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [plain], modelId: "m1", prompt: "a lake", tasks: [task("a", [unit("w-a")])], activeTask: "a" });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ error: "out_of_memory", detail: "not enough memory" }), { status: 400 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the earlier result on screen and says why", async () => {
    await useCreate.getState().submit();
    const state = useCreate.getState();
    expect(state.tasks.map((one) => one.id)).toEqual(["a"]);
    expect(state.tasks[0].units[0].work).toBe("w-a");
    expect(state.activeTask).toBe("a");
    expect(state.submitError).toBe("not enough memory");
  });

  it("keeps the earlier result when every unit of the new run fails, and each unit has its own error", async () => {
    class Source {
      onmessage: ((message: { data: string }) => void) | null = null;
      constructor(url: string) {
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "error", error: `failed ${url.includes("j0") ? "first" : "second"}` }) }), 0);
      }
      close() {}
    }
    vi.stubGlobal("EventSource", Source);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({
      id: "n", recipe: { model: "m1", prompt: "a lake", count: 2 }, units: [{ index: 0, job_id: "j0", seed: 1 }, { index: 1, job_id: "j1", seed: 2 }],
    }), { status: 200 })));
    await useCreate.getState().submit();
    await vi.waitFor(() => expect(useCreate.getState().tasks[0].units.every((one) => one.status === "error")).toBe(true));
    const { tasks, activeTask, held } = useCreate.getState();
    expect(tasks.map((one) => one.id)).toEqual(["n", "a"]);
    expect(tasks[0].units.map((one) => one.error)).toEqual(["failed first", "failed second"]);
    expect(tasks[1].units[0]).toMatchObject({ status: "done", work: "w-a" });
    expect(activeTask).toBe("a");
    expect(held).toMatchObject({ task: "n", work: "w-a" });
  });
});
