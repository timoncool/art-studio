import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Work } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { repeatSettings } from "../src/components/viewer/repeat";
import { modalOpen } from "../src/lib/modal";

const card = (id: string): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
});

const work = (model: string): Work => ({
  id: "w1", created_at: 1, file: "a.png", width: 1024, height: 1024, prompt: "a lake", operation: "create", favorite: false, disliked: false,
  recipe: { model, prompt: "a lake", steps: 32, count: 2, width: 1024, height: 1024 },
  origin: { engine: "mock", engine_version: "1", model, family: "f", place: "local", seed: 7, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
});

const service = (models: ModelCard[] | "down") => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(String(url));
    if (models === "down") return Promise.resolve(new Response(JSON.stringify({ error: "service_down", detail: "no" }), { status: 503 }));
    const body = String(url).includes("/models") ? { models } : { works: [], next: null };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return asked;
};

describe("repeating settings from a screen where Create was never loaded", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the models first, so the picture's model lands in the form", async () => {
    const asked = service([card("m0"), card("m1")]);
    expect(useCreate.getState().loaded).toBe(false);
    expect(await repeatSettings(work("m1"), "all")).toBeNull();
    expect(asked.some((url) => url.includes("/models"))).toBe(true);
    expect(useCreate.getState()).toMatchObject({ modelId: "m1", prompt: "a lake", seed: "7", count: 2 });
  });

  it("brings back guidance, sampler, scheduler and engine settings with the rest", async () => {
    const tuned = { ...card("m1"), defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: "euler", scheduler: null }, params: [{ key: "detail", kind: "int" as const, min: 1, max: 6, step: 1, default: 4, choices: [] }] };
    service([tuned]);
    const made = work("m1");
    made.recipe = { ...made.recipe, guidance: 4.5, sampler: "heun", scheduler: "karras", raw: { detail: 6 } };
    expect(await repeatSettings(made, "all")).toBeNull();
    expect(useCreate.getState()).toMatchObject({ steps: "32", guidance: "4.5", sampler: "heun", scheduler: "karras", raw: { detail: 6 } });
  });

  it("distinguishes a different generation route from a missing model without changing the route", async () => {
    useCreate.setState({ loaded: true, models: [], cloudCreate: true });
    const saved = work("m1");
    expect(await repeatSettings(saved, "all")).toBe("viewer.steps.useLocal");
    expect(useCreate.getState()).toMatchObject({ cloudCreate: true, prompt: "" });
    useCreate.setState({ cloudCreate: false });
    expect(await repeatSettings({ ...saved, origin: { ...saved.origin, place: "cloud" } }, "noSeed")).toBe("viewer.steps.useCloud");
    expect(useCreate.getState()).toMatchObject({ cloudCreate: false, prompt: "" });
  });

  it("says so, and changes nothing, when the model of the picture is not installed", async () => {
    service([card("m0")]);
    expect(await repeatSettings(work("gone"), "all")).toBe("viewer.steps.modelMissing");
    expect(useCreate.getState()).toMatchObject({ prompt: "", seed: "" });
  });

  it("says so when the model list cannot be read", async () => {
    service("down");
    expect(await repeatSettings(work("m1"), "noSeed")).toBe("viewer.steps.modelsFailed");
    expect(useCreate.getState().prompt).toBe("");
  });

  it("repeats a part that needs no model without reading the list", async () => {
    const asked = service([card("m1")]);
    expect(await repeatSettings(work("gone"), "seed")).toBeNull();
    expect(asked).toEqual([]);
    expect(useCreate.getState().seed).toBe("7");
  });
});

describe("the palette over the viewer", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });
  const open = (html: string) => {
    document.body.innerHTML = html;
  };

  it("opens over the viewer but not over another modal window", () => {
    open('<div class="lx-overlay" role="dialog" aria-modal="true"></div>');
    expect(modalOpen(true)).toBe(false);
    expect(modalOpen()).toBe(true);
    open('<div class="lx-overlay" aria-modal="true"></div><div role="dialog" aria-modal="true"></div>');
    expect(modalOpen(true)).toBe(true);
  });

  it("opens over the viewer that lies over a marked model sheet, not over an unmarked window", () => {
    open('<aside role="dialog" aria-modal="true" data-under-viewer=""></aside><div class="lx-overlay" aria-modal="true"></div>');
    expect(modalOpen(true)).toBe(false);
    open('<aside role="dialog" aria-modal="true" data-under-viewer=""></aside><div role="dialog" aria-modal="true"></div><div class="lx-overlay" aria-modal="true"></div>');
    expect(modalOpen(true)).toBe(true);
  });
});
