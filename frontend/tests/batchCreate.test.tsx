import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type ArtJobEvent, type ModelCard, type Recipe } from "../src/lib/art";
import { batchLimit, singlePicture } from "../src/components/create/batch";
import WorkDownload from "../src/components/viewer/WorkDownload";
import BatchPreview from "../src/components/create/BatchPreview";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import { headerStatus, leftOf } from "../src/components/create/launch";
import { rowsOf, stopAllLosses, paceWorks } from "../src/components/queue/queueLogic";
import { SEED_MODES } from "../src/components/create/form/seed";
import "../src/lib/i18n";

const card: ModelCard = {
  id: "m", name: "Model", engine: "mock", engine_name: "Mock", family: "flux3-klein", place: "local", unavailable: null, components: [],
  caps: { batch_size: 8, create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: true, cancel: true, upscale: true },
  defaults: { width: 512, height: 512, steps: 20, guidance: null, sampler: "euler", scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 8, max_pixels: 4194304 }, params: [],
};
const saved = useCreate.getState();
const state = useCreate.getState;
beforeEach(() => {
  useCreate.setState({ ...useCreate.getInitialState(), models: [card], modelId: card.id, prompt: "lake" }, true);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  useCreate.setState(saved, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("distinguishes four serial jobs from one group of four, including seed modes, recall and single-picture replay", () => {
  const make = () => formRecipe(state(), card);
  expect(SEED_MODES).toEqual(["random", "up", "locked"]);
  useCreate.setState({ count: 4, batchSize: 1 });
  expect(make()).toMatchObject({ count: 4, seed_mode: "random" });
  expect(make()).not.toHaveProperty("batch_count");
  useCreate.setState({ count: 1, batchSize: 4 });
  expect(make()).toMatchObject({ batch_count: 1, batch_size: 4, seed_mode: "random" });
  expect(make()).not.toHaveProperty("count");
  useCreate.setState({ seedMode: "up", seed: "41", count: 2 });
  expect(make()).toMatchObject({ batch_count: 2, batch_size: 4, seed_mode: "up", seed: 41 });
  useCreate.setState({ seedMode: "locked" });
  const recipe = make();
  expect(recipe).toMatchObject({ seed_mode: "locked", seed: 41 });
  useCreate.setState({ count: 1, batchSize: 1, seed: "", seedMode: "random" });
  state().recallRecipe(recipe);
  expect(state()).toMatchObject({ count: 2, batchSize: 4, seed: "41", seedMode: "locked" });
  expect(singlePicture(recipe)).toMatchObject({ count: 1, seed: 41 });
  expect(Object.keys(singlePicture(recipe))).not.toContain("batch_count");
  expect(Object.keys(singlePicture(recipe))).not.toContain("batch_size");
  expect(Object.keys(singlePicture(recipe))).not.toContain("seed_mode");
});

it("asks Auto for a total, estimates by the chosen number of passes and never applies Auto on single replay", async () => {
  useCreate.setState({ count: 16, batchSize: "auto" });
  const recipe = formRecipe(state(), card);
  expect(recipe).toMatchObject({ auto_batch: true, count: 16, batch_size: 1, seed_mode: "random" });
  expect(recipe).not.toHaveProperty("batch_count");
  expect(singlePicture(recipe)).not.toHaveProperty("auto_batch");
  vi.spyOn(art, "plan").mockResolvedValue({
    plan: { fit: "fits", seconds: 2, strategy: "test", vram_bytes: 1, ram_bytes: 1 },
    recipe: { model: card.id, count: 4, batch_size: 4 }, problems: [], time_source: "measured", time_stale: false,
    auto_batch: { reason: "selected", batch_count: 4, batch_size: 4 },
  });
  await state().askPlan();
  expect(state().plan).toMatchObject({ state: "ok", seconds: 8, autoBatch: { batch_count: 4, batch_size: 4 } });
  expect(state()).toMatchObject({ count: 16, batchSize: "auto" });
  useCreate.setState({ count: 4, batchSize: 4 });
  expect(formRecipe(state(), card)).toMatchObject({ auto_batch: false, batch_count: 4, batch_size: 4 });
  state().recallRecipe(recipe);
  expect(state()).toMatchObject({ count: 16, batchSize: "auto" });
  expect(formRecipe(state(), { ...card, place: "cloud" })).not.toHaveProperty("auto_batch");
});

it("requires an advertised local capability, text-only input and a compatible sampler", () => {
  const recipe = { model: card.id };
  expect(batchLimit(card, { ...recipe, sampler: "dpm++2m" })).toBe(8);
  expect(batchLimit(card, { ...recipe, sampler: "euler_a" })).toBe(1);
  expect(batchLimit(card, { ...recipe, references: [{ input: "a" }] })).toBe(1);
  expect(batchLimit({ ...card, place: "cloud" }, recipe)).toBe(1);
  expect(batchLimit({ ...card, caps: { ...card.caps, batch_size: undefined } }, recipe)).toBe(1);
});

it.each([[16, 4, 16], [32, 2, 32], [128, 1, 64]])("uses the advertised size %i up to the series maximum", (cap, count, size) => {
  const model = { ...card, caps: { ...card.caps, batch_size: cap } };
  useCreate.setState({ models: [model], count, batchSize: size });
  expect(batchLimit(model, { model: model.id })).toBe(size);
  const recipe = formRecipe(state(), model);
  expect(recipe).toMatchObject({ batch_count: count, batch_size: size });
  expect(recipe).not.toHaveProperty("count");
  useCreate.setState({ batchSize: 1, count: 1 });
  state().recallRecipe(recipe);
  expect(state()).toMatchObject({ batchSize: size, count });
});

it("watches each GPU job once, retains all results and counts time per group, not per slot", async () => {
  const events: ((event: ArtJobEvent) => void)[] = [];
  vi.stubGlobal("EventSource", class {
    onmessage?: (message: { data: string }) => void;
    constructor() { events.push(event => this.onmessage?.({ data: JSON.stringify(event) })); }
    close() {}
  });
  const recipe: Recipe = { model: "m", prompt: "lake", batch_count: 2, batch_size: 4, seed_mode: "up", seed: 11 };
  const units = [0, 1].map(index => ({ index, job_id: "job" + index, seed: 11 + index * 4,
    seeds: [11, 12, 13, 14].map(s => s + index * 4) }));
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: "series", recipe, units }));
  vi.stubGlobal("fetch", fetch);
  expect(await state().queue({ ...recipe, count: 2 }, undefined, { planned: 10 })).toBe(true);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(recipe);
  expect(events).toHaveLength(2);
  const task = () => state().tasks[0];
  expect(task().units.map(u => u.seed)).toEqual([11,12,13,14,15,16,17,18]);
  events[0]({ type: "progress", pct: 50, preview: 4, eta_s: 5 });
  expect(headerStatus([task()], Date.now())?.pct).toBe(25);
  expect(leftOf(task(), Date.now())).toBe(15);
  const works = ["a", "b", "c", "d"];
  events[0]({ type: "done", result: { work: "a", works, seed: 11, seeds: units[0].seeds, width: 512, height: 512 } });
  expect(task().units.slice(0,4).map(u => u.work)).toEqual(works);
  expect(Object.keys(state().marks)).toEqual(works);
  events[1]({ type: "progress", pct: 25 });
  expect(state().activeUnit).toBe(4);
  const rows = rowsOf([{ id: "series", status: "queued", recipe, count: 2, units: [
    { ...units[0], status: "done", work: "a", works, error: null },
    { ...units[1], status: "queued", work: null, position: 1, error: null },
  ] }]);
  expect(paceWorks(rows[0], rows)).toEqual(works);
  expect(stopAllLosses({ paused: false, running: null, cancelling: false, waiting: 2, removed: 0 }, rows))
    .toMatchObject({ pictures: 4, jobs: 1 });
});

it("exposes the PNG sheet only on demand for a series, never downloads automatically or carries it over", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const read = vi.spyOn(art, "works").mockResolvedValue({ works: [
    { id: "a" }, { id: "b" },
  ] as Awaited<ReturnType<typeof art.works>>["works"], next: null });
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  try {
    await act(async () => root.render(<WorkDownload id="a" task="series" />));
    expect(read).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(read).toHaveBeenCalledWith({ task: "series", limit: 2 });
    expect(host.querySelector("a[download='batch.png']")?.getAttribute("href")).toBe(art.gridDownloadUrl("a"));
    expect(fetch.mock.calls.every(([, init]) => init.method === "HEAD")).toBe(true);
    await act(async () => root.render(<WorkDownload id="solo" />));
    expect(host.querySelector("a[download='batch.png']")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each([[4, 2], [16, 4]])("updates %i live frames in %i columns even while zoomed and returns with Escape", async (size, columns) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const select = vi.fn();
  const mock = vi.spyOn(art, "previewFrames");
  const render = (frame: number) => act(async () => {
    mock.mockResolvedValueOnce({ frames: Array.from({ length: frame }, (_, n) => ({
      number: n + 1, batch_index: n % size, width: 1, height: 1,
    })).reverse() });
    root.render(<BatchPreview jobId="j" size={size} frame={frame} onSelect={select} />);
  });
  const fetch = vi.fn(async () => new Response(new Uint8Array([1,2,3]), {
    headers: { "Content-Type": "application/octet-stream; width=1; height=1; channels=3" },
  }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("ImageData", class { data = new Uint8ClampedArray(4); width = 1; height = 1; });
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ putImageData: draw }) as unknown as CanvasRenderingContext2D);
  try {
    await render(size);
    const buttons = host.querySelectorAll("button");
    expect(buttons.length).toBe(size);
    const grid = host.querySelector<HTMLElement>(".cr-batch-live")!;
    expect(grid.style.gridTemplateColumns).toContain(`repeat(${columns},`);
    expect(grid.style.gridTemplateRows).toContain(`repeat(${columns},`);
    expect(host.querySelectorAll("[data-painted]")).toHaveLength(size);
    expect(draw).toHaveBeenCalledTimes(size);
    const last = buttons[size - 1];
    act(() => last.click());
    expect(select).toHaveBeenCalledWith(size - 1);
    expect(host.querySelectorAll("button:not([hidden])")).toHaveLength(1);
    await render(size * 2);
    expect(draw).toHaveBeenCalledTimes(size * 2);
    expect(Array.from(host.querySelectorAll(".cr-frame"), node => node.getAttribute("data-frame")))
      .toEqual(Array.from({ length: size }, (_, i) => String(size + 1 + i)));
    act(() => { last.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(host.querySelectorAll("button:not([hidden])")).toHaveLength(size);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
