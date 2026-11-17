import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Recipe } from "../src/lib/art";
import { MAX_COUNT, aspectFor, recalled } from "../src/components/create/createLogic";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { fromTask } from "../src/components/create/taskViews";
import { useSwitchNotice } from "../src/components/create/modelSwitch";
import { useLora } from "../src/components/create/sections/lora/store";
import { useReferences } from "../src/components/create/sections/references/store";

const card = (id: string, multiple = 16): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple, max_pixels: 1024 * 1024 }, params: [],
});
const m1 = card("m1");
const coarse = card("coarse", 64);

const unit = (work: string | null, size = { width: 1024, height: 1024 }): UnitView => ({
  jobId: null, index: 0, seed: 7, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work, size, error: null, refusal: {},
});
const task = (id: string, change: Partial<TaskView> = {}): TaskView => ({ id, prompt: `prompt of ${id}`, model: "m1", operation: "create", units: [unit(`w-${id}`)], ...change });

describe("aspectFor", () => {
  it("finds the aspect whose size for the model is the given one", () => {
    expect(aspectFor(m1, { width: 1024, height: 1024 })).toBe("1:1");
    expect(aspectFor(m1, { width: 1360, height: 768 })).toBe("16:9");
    expect(aspectFor(m1, { width: 768, height: 1360 })).toBe("9:16");
  });
  it("gives nothing for a size no aspect has, however close its ratio", () => {
    expect(aspectFor(m1, { width: 1280, height: 720 })).toBeNull();
    expect(aspectFor(m1, { width: 1360, height: 1024 })).toBeNull();
    expect(aspectFor(m1, { width: 512, height: 512 })).toBeNull();
  });
  it("matches the sides as the model's size step rounds them", () => {
    expect(aspectFor(coarse, { width: 1344, height: 768 })).toBe("16:9");
    expect(aspectFor(coarse, { width: 1360, height: 768 })).toBeNull();
  });
});

describe("recalled", () => {
  const recipe: Recipe = { model: "m1", prompt: "x", width: 1360, height: 768, steps: 20, seed: 99 };
  it("gives nothing for a picture made from another picture", () => {
    expect(recalled(task("a", { operation: "upscale" }), recipe, [m1])).toBeNull();
    expect(recalled(task("a", { operation: "extend" }), null, [m1])).toBeNull();
  });
  it("gives the prompt, the model and the aspect of the first unit without a recipe", () => {
    expect(recalled(task("a", { units: [unit("w", { width: 768, height: 1360 })] }), null, [m1])).toEqual({ prompt: "prompt of a", modelId: "m1", aspect: "9:16" });
  });
  it("gives the model even when it is not installed", () => {
    const missing = { ...m1, unavailable: { code: "not_installed", detail: "" } };
    expect(recalled(task("a"), null, [missing])?.modelId).toBe("m1");
  });
  it("leaves the model and the aspect out when no card has the task's model", () => {
    expect(recalled(task("a", { model: "gone" }), null, [m1])).toEqual({ prompt: "prompt of a" });
  });
  it("gives the negative of the recipe, and empty when the recipe had none", () => {
    expect(recalled(task("a"), { ...recipe, negative: "blurry" }, [m1])?.negative).toBe("blurry");
    expect(recalled(task("a"), recipe, [m1])?.negative).toBe("");
    expect(recalled(task("a"), null, [m1])).not.toHaveProperty("negative");
  });
  it("takes the size of the recipe before the size of the first unit", () => {
    expect(recalled(task("a"), recipe, [m1])?.aspect).toBe("16:9");
    expect(recalled(task("a"), { model: "m1", width: 1360 }, [m1])?.aspect).toBe("1:1");
  });
  it("leaves the aspect out when no aspect has the size", () => {
    const given = recalled(task("a"), { ...recipe, width: 1280, height: 720 }, [m1]);
    expect(given).not.toBeNull();
    expect(given && "aspect" in given).toBe(false);
  });
  it("counts one when the recipe names no count and holds the count inside its limits", () => {
    expect(recalled(task("a"), recipe, [m1])?.count).toBe(1);
    expect(recalled(task("a"), { ...recipe, count: 3 }, [m1])?.count).toBe(3);
    expect(recalled(task("a"), { ...recipe, count: 40 }, [m1])?.count).toBe(MAX_COUNT);
    expect(recalled(task("a"), { ...recipe, count: 0 }, [m1])?.count).toBe(1);
  });
  it("leaves the steps empty for the model's own number and for none, else gives the number", () => {
    expect(recalled(task("a"), recipe, [m1])?.steps).toBe("");
    expect(recalled(task("a"), { model: "m1" }, [m1])?.steps).toBe("");
    expect(recalled(task("a"), { ...recipe, steps: 32 }, [m1])?.steps).toBe("32");
  });
  it("gives the steps as they are when there is no card", () => {
    expect(recalled(task("a", { model: "gone" }), recipe, [m1])).toEqual({ prompt: "prompt of a", count: 1, steps: "20", negative: "" });
    expect(recalled(task("a", { model: "gone" }), { model: "gone" }, [m1])?.steps).toBe("");
  });
  it("knows neither the count nor the steps without a recipe, and never the seed", () => {
    const bare = recalled(task("a"), null, [m1]);
    expect(bare && "count" in bare).toBe(false);
    expect(bare && "steps" in bare).toBe(false);
    const full = recalled(task("a"), recipe, [m1]);
    expect(full && "seed" in full).toBe(false);
  });
});

describe("recalled count", () => {
  it("counts the pictures of the task when the recipe is the one a single work keeps", () => {
    const kept: Recipe = { model: "m1", prompt: "x", width: 1024, height: 1024, steps: 20, seed: 7 };
    const two = task("a", { units: [unit("w1"), unit("w2")] });
    expect(recalled(two, kept, [m1])?.count).toBe(2);
    expect(recalled(two, { ...kept, count: 1 }, [m1])?.count).toBe(2);
  });
});

describe("fromTask", () => {
  it("keeps the recipe the service answered with", () => {
    const recipe: Recipe = { model: "m1", prompt: "x", width: 1024, height: 1024, count: 2, steps: 12 };
    expect(fromTask({ id: "t", recipe, units: [{ index: 0, job_id: "j", seed: 1 }] }).recipe).toEqual(recipe);
  });
});

type Pending = { url: string; answer: (body: unknown, status?: number) => void };

describe("recall", () => {
  let asked: Pending[];
  const work = (recipe: Recipe) => ({ id: "w", recipe, favorite: false, disliked: false });

  beforeEach(() => {
    asked = [];
    vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve) => {
      asked.push({ url, answer: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })) });
    }));
    useCreate.setState(useCreate.getInitialState(), true);
    useSwitchNotice.setState({ notice: null });
    useCreate.setState({
      models: [m1, coarse], modelId: "coarse", prompt: "typed", aspect: "4:3", count: 5, steps: "9", seed: "1234",
      tasks: [task("a", { units: [unit(null), unit("w-a", { width: 1360, height: 768 })] }), task("b"), task("up", { operation: "upscale" })],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const form = () => {
    const { modelId, prompt, aspect, count, steps, seed } = useCreate.getState();
    return { modelId, prompt, aspect, count, steps, seed };
  };

  it("applies what the list knows at once and the rest after the answer, the seed untouched", async () => {
    useCreate.getState().select("a");
    const done = useCreate.getState().recall("a");
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of a", aspect: "1:1", count: 5, steps: "", seed: "1234" });
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toMatch(/\/works\/w-a$/);
    asked[0].answer(work({ model: "m1", prompt: "prompt of a", width: 1360, height: 768, steps: 32, seed: 7, count: 3 }));
    await done;
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of a", aspect: "16:9", count: 3, steps: "32", seed: "1234" });
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("does not ask again on a second click and applies the kept recipe at once", async () => {
    useCreate.getState().select("b");
    const first = useCreate.getState().recall("b");
    asked[0].answer(work({ model: "m1", prompt: "prompt of b", width: 1024, height: 1024, steps: 20, seed: 7 }));
    await first;
    useCreate.getState().set({ prompt: "changed", count: 6, steps: "50" });
    await useCreate.getState().recall("b");
    expect(asked).toHaveLength(1);
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of b", aspect: "1:1", count: 1, steps: "", seed: "1234" });
  });

  it("does not apply the late answer of an earlier click, yet keeps its recipe", async () => {
    useCreate.getState().select("a");
    const first = useCreate.getState().recall("a");
    useCreate.getState().select("b");
    const second = useCreate.getState().recall("b");
    asked[1].answer(work({ model: "m1", prompt: "prompt of b", width: 1024, height: 1024, steps: 20, seed: 7, count: 2 }));
    await second;
    const after = form();
    expect(after).toEqual({ modelId: "m1", prompt: "prompt of b", aspect: "1:1", count: 2, steps: "", seed: "1234" });
    asked[0].answer(work({ model: "m1", prompt: "prompt of a", width: 1360, height: 768, steps: 32, seed: 7, count: 3 }));
    await first;
    expect(form()).toEqual(after);
    expect(useCreate.getState().tasks.find((one) => one.id === "a")?.recipe?.steps).toBe(32);
    await useCreate.getState().recall("a");
    expect(asked).toHaveLength(2);
  });

  it("does not apply an answer for a task that is no longer the active one", async () => {
    useCreate.getState().select("a");
    const done = useCreate.getState().recall("a");
    useCreate.getState().select("up");
    asked[0].answer(work({ model: "m1", prompt: "prompt of a", width: 1360, height: 768, steps: 32, seed: 7, count: 3 }));
    await done;
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of a", aspect: "1:1", count: 5, steps: "", seed: "1234" });
    expect(useCreate.getState().tasks.find((one) => one.id === "a")?.recipe?.count).toBe(3);
  });

  it("reports a failed request and keeps what was applied at once", async () => {
    useCreate.getState().select("a");
    const done = useCreate.getState().recall("a");
    asked[0].answer({ error: "work_not_found", detail: "the work is gone" }, 404);
    await done;
    expect(useCreate.getState().submitError).toBe("the work is gone");
    expect(useSwitchNotice.getState().notice?.lines.map((line) => line.key)).toEqual(["create.switch.defaults"]);
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of a", aspect: "1:1", count: 5, steps: "", seed: "1234" });
    expect(useCreate.getState().tasks.find((one) => one.id === "a")?.recipe).toBeUndefined();
    useSwitchNotice.getState().undo();
    expect(useCreate.getState()).toMatchObject({ modelId: "coarse", steps: "9" });
  });

  it("takes a task's recipe that is not on the screen: the form, the LoRAs and the references, the seed untouched", () => {
    const given = useCreate.getState().recallRecipe({
      model: "m1", prompt: "a pier at dusk", negative: "blurry", width: 1360, height: 768, count: 3, steps: 32, seed: 99,
      loras: [{ asset: "style", weight: 1.25 }], references: [{ work: "w-ref" }],
    });
    expect(given).toBeNull();
    expect(form()).toEqual({ modelId: "m1", prompt: "a pier at dusk", aspect: "16:9", count: 3, steps: "32", seed: "1234" });
    expect(useCreate.getState().negative).toBe("blurry");
    expect(useLora.getState().entries.map((entry) => [entry.asset, entry.weight])).toEqual([["style", 1.25]]);
    expect(useReferences.getState().slots.map((slot) => slot.source)).toEqual([{ work: "w-ref" }]);
  });

  it("keeps the size of a recipe no aspect has as an exact size", () => {
    useCreate.getState().recallRecipe({ model: "m1", prompt: "x", width: 1280, height: 720 });
    expect(useCreate.getState().exactSize).toEqual({ width: 1280, height: 720 });
  });

  it("takes nothing from a recipe of an operation the form has no mode for", () => {
    const before = form();
    expect(useCreate.getState().recallRecipe({ model: "m1", prompt: "x", operation: "fill" })).toEqual({ why: "operation", operation: "fill" });
    expect(form()).toEqual(before);
  });

  it("takes nothing from a recipe whose model is not in the list, and says which", () => {
    const before = form();
    expect(useCreate.getState().recallRecipe({ model: "gone", prompt: "x", count: 4 })).toEqual({ why: "model", model: "gone" });
    expect(form()).toEqual(before);
  });

  it("changes nothing and asks nothing for a picture made from another picture", async () => {
    const before = form();
    useCreate.getState().select("up");
    await useCreate.getState().recall("up");
    expect(form()).toEqual(before);
    expect(asked).toHaveLength(0);
  });

  it("does nothing for a task that is not in the list", async () => {
    const before = form();
    await useCreate.getState().recall("nowhere");
    expect(form()).toEqual(before);
    expect(asked).toHaveLength(0);
    expect(useCreate.getState().submitError).toBeNull();
  });

  it("asks nothing for a task that carries its recipe or has no finished picture", async () => {
    useCreate.setState({
      tasks: [task("new", { recipe: { model: "m1", prompt: "prompt of new", width: 1360, height: 768, count: 4, steps: 12 }, units: [unit(null)] }), task("waiting", { units: [unit(null)] })],
    });
    await useCreate.getState().recall("new");
    expect(form()).toEqual({ modelId: "m1", prompt: "prompt of new", aspect: "16:9", count: 4, steps: "12", seed: "1234" });
    await useCreate.getState().recall("waiting");
    expect(asked).toHaveLength(0);
    expect(form().prompt).toBe("prompt of waiting");
  });
});
