import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type IndexedWork, type ModelCard, type Recipe, type Work } from "../src/lib/art";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { useKept } from "../src/components/create/form/kept";
import { followLaunches } from "../src/components/create/form/actions";
import { NO_SETTINGS, valueOf } from "../src/components/create/form/settings";
import { QualityRow } from "../src/components/create/form/Rows";
import { sizeNow } from "../src/components/create/form/size";
import { openGalleryWork } from "../src/components/create/openGalleryWork";
import { exactRecipe } from "../src/components/create/launch";
import { fromWorks, shownOf } from "../src/components/create/taskViews";
import "../src/lib/i18n";

function profile(id: string, steps: number, guidance: number, sampler = "euler", scheduler: string | null = null): ModelCard {
  return {
    id, family: id, name: id, engine: "sdcpp", engine_name: "SDCPP", place: "local", prediction: "flow",
    unavailable: null, components: [], defaults: { width: 1024, height: 1024, steps, guidance, sampler, scheduler },
    size: { multiple: id === "ideogram4" ? 16 : 32, min_side: 256, max_side: 2048, max_pixels: 4194304 },
    caps: { create: true, refine: true, mask: "native", edit_by_words: true, references: 2,
      lora: true, negative_prompt: true, preview: true, cancel: true, upscale: true },
    params: [{ key: "attn_type", kind: "choice", min: null, max: null, step: null,
      default: "auto", choices: ["auto", "flash", "sage", "int8", "disabled"] }],
  };
}
const omni = profile("qwen-image-21-uncensored", 35, 5, "er_sde", "simple");
const ideogram = profile("ideogram4", 20, 7);
const turbo = profile("qwen-image-21-turbo", 8, 1);
const models = [omni, ideogram, turbo];
const saved = useCreate.getState();
const kept = useKept.getState();
const feed = useFeed.getState();
const tile: IndexedWork = { n: 199, id: "result", task: "old", seed: 87, model: omni.id, created_at: 1, parent: null,
  width: 992, height: 736, prompt: "fox", operation: "create", favorite: false, disliked: false };

function picture(model: ModelCard, values: Partial<Recipe>, settings: Record<string, unknown> = {}): Work {
  return { id: tile.id, created_at: 1, width: tile.width, height: tile.height, prompt: tile.prompt, favorite: false, disliked: false,
    operation: "create", task: "old", file: "image", recipe: { model: model.id, count: 3, seed: 85, seed_mode: "up", ...values },
    origin: { engine: "sdcpp", engine_version: "1", model: model.id, family: model.family, place: "local", seed: tile.seed, settings },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 } };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useKept.setState({ typed: {}, defaults: {} });
  useCreate.setState({ models, loaded: true, modelId: turbo.id, prompt: "draft", ...NO_SETTINGS });
  vi.spyOn(art, "works").mockResolvedValue({ works: [tile], next: null });
});
afterEach(() => {
  useCreate.setState(saved, true);
  useKept.setState(kept, true);
  useFeed.setState(feed, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(models)("restores $id against per-model overrides and retains exact pixels and member seed", async model => {
  const defaults = { steps: 50, guidance: 12, sampler: "heun", scheduler: "karras", "raw.attn_type": "int8" };
  useKept.setState({ defaults: { [model.id]: defaults }, typed: { [model.id]: { ...NO_SETTINGS, steps: "59", raw: { attn_type: "sage" } } } });
  const work = picture(model, { steps: model.defaults.steps, guidance: model.defaults.guidance!, sampler: model.defaults.sampler! });
  vi.spyOn(art, "work").mockResolvedValue(work);
  const send = vi.spyOn(art, "create");
  await openGalleryWork({ ...tile, model: model.id });
  const form = useCreate.getState();
  expect(form).toMatchObject({ modelId: model.id, seed: "87", seedMode: "up", count: 3, prompt: "fox" });
  expect(shownOf(form).unit?.work).toBe(tile.id);
  expect(sizeNow(model, form)).toEqual({ width: 992, height: 736 });
  for (const field of ["steps", "guidance", "sampler", "scheduler"] as const) {
    expect(valueOf(form, model, defaults, field)).toBe(model.defaults[field]);
  }
  expect(valueOf(form, model, defaults, "raw.attn_type")).toBe("auto");
  expect(useKept.getState().defaults[model.id]).toEqual(defaults);
  const request = formRecipe(form, model);
  expect(request).toMatchObject({ model: model.id, seed: 87, seed_mode: "up", count: 3, width: 992, height: 736 });
  expect(request.scheduler ?? model.defaults.scheduler).toBe(model.defaults.scheduler);
  expect(request.sampler ?? model.defaults.sampler).toBe(model.defaults.sampler);
  expect(request.guidance ?? model.defaults.guidance).toBe(model.defaults.guidance);
  expect(request.steps ?? model.defaults.steps).toBe(model.defaults.steps);
  expect(request.raw?.attn_type).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});

it("restores an individual Omni true-CFG run without leaking a previous negative or changing its seed", async () => {
  useCreate.setState({ negative: "stale", seed: "", seedMode: "random" });
  const row = { ...tile, seed: 42100, width: 1024, height: 1024 };
  const work = picture(omni, { count: 1, seed_mode: undefined, seed: row.seed, width: row.width, height: row.height,
    steps: 35, guidance: 5, sampler: "er_sde", scheduler: "simple" });
  work.origin.seed = row.seed;
  vi.mocked(art.works).mockResolvedValue({ works: [row], next: null });
  vi.spyOn(art, "work").mockResolvedValue(work);
  await openGalleryWork(row);
  const form = useCreate.getState();
  expect(form).toMatchObject({ negative: "", seed: "42100", seedMode: "locked", count: 1 });
  const request = formRecipe(form, omni);
  expect(request).toMatchObject({ model: omni.id, width: 1024, height: 1024, seed: 42100, guidance: 5 });
  expect(request.negative).toBeUndefined();
  expect([request.steps ?? omni.defaults.steps, request.sampler ?? omni.defaults.sampler, request.scheduler ?? omni.defaults.scheduler])
    .toEqual([35, "er_sde", "simple"]);
  expect(formRecipe({ ...form, negative: "  grain  " }, omni).negative).toBe("grain");
});

it("restores legacy Omni Euler with implicit flux after switching models, without contaminating the next profile", async () => {
  const legacy = picture(omni, { steps: 20, guidance: 1, sampler: "euler", raw: { attn_type: "flash" } });
  vi.spyOn(art, "work").mockResolvedValue(legacy);
  await openGalleryWork(tile);
  const expected = { steps: 20, guidance: 1, sampler: "euler", scheduler: "flux", raw: { attn_type: "flash" } };
  expect(exactRecipe(legacy)).toMatchObject(expected);
  expect(formRecipe(useCreate.getState(), omni)).toMatchObject(expected);
  for (const model of [ideogram, turbo]) {
    useCreate.getState().set({ modelId: model.id });
    const form = useCreate.getState();
    expect(form).toMatchObject(NO_SETTINGS);
    expect(valueOf(form, model, undefined, "steps")).toBe(model.defaults.steps);
    expect(valueOf(form, model, undefined, "guidance")).toBe(model.defaults.guidance);
    expect(formRecipe(form, model).scheduler).toBeUndefined();
  }
  useCreate.getState().set({ modelId: omni.id });
  const fresh = useCreate.getState();
  expect(valueOf(fresh, omni, undefined, "steps")).toBe(35);
  expect(valueOf(fresh, omni, undefined, "guidance")).toBe(5);
  expect(valueOf(fresh, omni, undefined, "sampler")).toBe("er_sde");
  expect(valueOf(fresh, omni, undefined, "scheduler")).toBe("simple");
  await openGalleryWork(tile);
  expect(formRecipe(useCreate.getState(), omni)).toMatchObject(expected);
  expect(legacy.recipe.scheduler).toBeUndefined();
});

it("uses resolved backend settings for missing fields, but preserves explicit instructions and never infers kernel policy from telemetry", async () => {
  const applied = { resolved: { sample_params: { sample_method: "euler", scheduler: "beta", sample_steps: 32, guidance: { txt_cfg: 4 } } },
    attn_type: "disabled", diffusion_attention_reported: "flash" };
  const work = picture(omni, { steps: 27 }, applied);
  vi.spyOn(art, "work").mockResolvedValue(work);
  await openGalleryWork(tile);
  expect(formRecipe(useCreate.getState(), omni)).toMatchObject({
    steps: 27, guidance: 4, sampler: "euler", scheduler: "beta", raw: { attn_type: "disabled" },
  });
  expect(exactRecipe(picture(omni, { scheduler: "simple", sampler: "euler" }, { diffusion_attention_reported: "flash" })))
    .toMatchObject({ scheduler: "simple" });
  expect(exactRecipe(picture(turbo, {}, { diffusion_attention_reported: "sage" }))?.raw).toBeUndefined();
});

it("shows the new profile in the open quality editor even when an invalid number is still focused", async () => {
  function Editor() {
    const model = useCreate(s => s.models.find(m => m.id === s.modelId));
    return <QualityRow model={model} />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const numbers = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="number"]'));
  try {
    await act(async () => root.render(<Editor />));
    act(() => host.querySelector<HTMLButtonElement>(".cr-layer")!.click());
    expect(numbers().map(el => el.value)).toEqual(["8", "1"]);
    act(() => {
      const input = numbers()[0];
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "999");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(numbers()[0].getAttribute("aria-invalid")).toBe("true");
    for (const model of [omni, ideogram, turbo]) {
      act(() => useCreate.getState().set({ modelId: model.id }));
      expect(numbers().map(el => el.value)).toEqual([String(model.defaults.steps), String(model.defaults.guidance)]);
      expect(Array.from(host.querySelectorAll("select")).map(el => el.value)).toEqual([model.defaults.sampler, model.defaults.scheduler ?? ""]);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("does not advance the member's seed on a late acceptance in the same series", async () => {
  const stop = followLaunches();
  try {
    useCreate.setState({ tasks: fromWorks([tile, { ...tile, id: "first" }]), activeTask: "old", activeUnit: 0,
      modelId: omni.id, seed: "87", seedMode: "up", count: 3 });
    useCreate.setState({ submitting: true });
    vi.spyOn(art, "work").mockResolvedValue(picture(omni, {}));
    await openGalleryWork(tile);
    const next = fromWorks([{ ...tile, id: "later", task: "later" }]);
    useCreate.setState(s => ({ submitting: false, tasks: [...next, ...s.tasks] }));
    expect(useCreate.getState().seed).toBe("87");
  } finally {
    stop();
  }
});
