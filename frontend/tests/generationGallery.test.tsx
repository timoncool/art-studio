import { mockPageBoundaries } from "./mockPageBoundaries";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStyle } from "../src/components/create/sections/style/store";
import { useLora } from "../src/components/create/sections/lora/store";
import { useReferences } from "../src/components/create/sections/references/store";
import * as images from "../src/components/create/sections/references/image";
import { sizeNow } from "../src/components/create/form/size";
import { art, type IndexedWork, type ModelCard, type Work, type Recipe } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { fromWorks, shownOf } from "../src/components/create/taskViews";
import { storeGalleryPreferences } from "../src/components/library/galleryPreferences";
import GenerationGallery from "../src/components/create/GenerationGallery";
import { useGalleryPeek } from "../src/components/create/GalleryPeek";
import { openGalleryWork } from "../src/components/create/openGalleryWork";
import i18n from "../src/lib/i18n";
import { PictureContext } from "../src/components/create/PictureMenu";

const picture = (n: number): IndexedWork => ({
  id: "w" + n, task: "run", n, created_at: 1717171700 + n, width: 640, height: 480, prompt: "mountain lake",
  operation: "create", model: "mock", seed: n, parent: null, favorite: false, disliked: false,
});
const saved = useCreate.getState();
const oldStyle = useStyle.getState();
const oldLora = useLora.getState();
const oldRefs = useReferences.getState();
const feed = useFeed.getState();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(art, "queueTask").mockResolvedValue(null);
  useCreate.setState({ tasks: fromWorks([picture(2)]), activeTask: "run", activeUnit: 0, prompt: "new draft" });
});
afterEach(() => {
  useCreate.setState(saved, true);
  useStyle.setState(oldStyle, true);
  useLora.setState(oldLora, true);
  useReferences.setState(oldRefs, true);
  useFeed.setState(feed, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("conceals 18+ quick tiles and their hover cards but keeps ordinary previews", async () => {
  const key = "art-studio:galleryPreferences";
  const savedPreference = localStorage.getItem(key);
  const preferences = { blurMature: false, aspect: "square", size: 192 } as const;
  const works = [{ ...picture(2), detector_level: 2 }, { ...picture(1), detector_level: 0 }];
  vi.spyOn(art, "works").mockResolvedValue({ works, next: null,
    facets: { total: 2, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    storeGalleryPreferences(preferences);
    await act(async () => root.render(<GenerationGallery projectId={null} tasks={[]} />));
    const [adult, ordinary] = host.querySelectorAll<HTMLButtonElement>(".cr-tile-image");
    const hover = (tile: HTMLButtonElement) => act(() => {
      tile.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    hover(adult);
    expect(document.querySelector(".gallery-peek")).not.toBeNull();
    act(() => storeGalleryPreferences({ ...preferences, blurMature: true }));
    expect(adult.dataset.blurred).toBe("true");
    expect(adult.getAttribute("draggable")).toBe("false");
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    act(() => { adult.dispatchEvent(drag); });
    expect(drag.defaultPrevented).toBe(true);
    expect(adult.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(document.querySelector(".gallery-peek")).toBeNull();
    hover(adult);
    expect(document.querySelector(".gallery-peek")).toBeNull();
    expect(ordinary.dataset.blurred).toBeUndefined();
    hover(ordinary);
    expect(document.querySelector(".gallery-peek")).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    if (savedPreference === null) localStorage.removeItem(key);
    else localStorage.setItem(key, savedPreference);
  }
});

it("restores density and navigates between rows, the last tile and the search field", async () => {
  const key = "art-studio:quick-gallery-columns";
  localStorage.setItem(key, "2");
  vi.spyOn(art, "works").mockResolvedValue({ works: [4, 3, 2, 1].map(picture), next: null,
    facets: { total: 4, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GenerationGallery projectId={null} tasks={[]} />));
    const tiles = host.querySelectorAll<HTMLButtonElement>(".cr-tile-image");
    expect(tiles).toHaveLength(4);
    expect(host.querySelector<HTMLInputElement>(".cr-density input")?.value).toBe("2");
    act(() => tiles[0].focus());
    const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    act(() => { tiles[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", isComposing: true, bubbles: true })); });
    expect(document.activeElement).toBe(tiles[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(tiles[2]);
    press("End");
    expect(document.activeElement).toBe(tiles[3]);
    press("Home");
    press("ArrowUp");
    expect(document.activeElement).toBe(host.querySelector("input"));
    press("ArrowDown");
    expect(document.activeElement).toBe(tiles[0]);
    const tip = document.body.querySelector(".gallery-peek[role=group]");
    expect(tip).not.toBeNull();
    expect(tiles[0].getAttribute("aria-describedby")).toBe(tip?.id);
    press("ContextMenu");
    expect(useFeed.getState().context?.work).toBe("w4");
    expect(document.body.querySelector(".gallery-peek[role=group]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(key);
  }
});

const card: ModelCard = {
  id: "mock", name: "model", engine: "sdcpp", engine_name: "local", family: "test", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 2,
    lora: true, negative_prompt: true, preview: true, cancel: true, upscale: true, batch_size: 8 },
  size: { multiple: 8, min_side: 256, max_side: 2048, max_pixels: 4_194_304 },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 5, sampler: "euler", scheduler: "normal" },
  params: [{ key: "attn_type", kind: "choice", min: null, max: null, step: null, default: "auto", choices: ["auto", "flash"] }],
};
function recorded(n: number, options: Partial<Recipe> = {}): Work {
  const row = picture(n);
  return { id: row.id, task: "run", file: "image", created_at: row.created_at, width: row.width, height: row.height,
    prompt: row.prompt, favorite: false, disliked: false, operation: options.operation ?? "create",
    recipe: { model: card.id, prompt: "words " + n, ...options },
    origin: { engine: card.engine, engine_version: "1", model: card.id, family: card.family, place: "local", seed: n, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 } };
}

it.each(["edit", "replace"])("opens a region %s without a form error or overwriting the draft", async operation => {
  const work = recorded(3);
  Object.assign(work.recipe, { kind: "region_edit", operation });
  vi.spyOn(art, "work").mockResolvedValue(work);
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(3)], next: null });
  await openGalleryWork({ ...picture(3), operation });
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w3");
  expect(useCreate.getState().prompt).toBe("new draft");
  expect(useFeed.getState().notice).toBeNull();
  expect(art.queueTask).not.toHaveBeenCalled();
});

it("only the picture restores the entire draft beyond the first 120, starting at the selected seed", async () => {
  const work = recorded(199, { template: "typed", negative: "styled", negative_template: "avoid", width: 968, height: 1232,
    seed: 178, seed_mode: "up", count: 3, steps: 13, guidance: 3, sampler: "dpm++2m", scheduler: "simple",
    raw: { attn_type: "flash" }, styles: ["ink"], loras: [{ asset: "brush", weight: 0.7 }], references: [{ input: "ref" }] });
  work.origin.seed = 0;
  const read = vi.spyOn(art, "work").mockResolvedValue(work);
  const send = vi.spyOn(art, "create");
  vi.spyOn(art, "works").mockResolvedValue({ works: [200, 199, 2].map(picture), next: null,
    facets: { total: 3, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.spyOn(images, "bitmapOf").mockResolvedValue({ width: 512, height: 512, close: vi.fn() } as unknown as ImageBitmap);
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  useCreate.setState({ loaded: true, models: [{ ...card, id: "other" }, card], modelId: "other", mode: "refine", modePrompt: "editing", loop: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GenerationGallery projectId={null} tasks={[]} />));
    const tile = Array.from(host.querySelectorAll<HTMLButtonElement>(".cr-tile-image")).find(t => t.querySelector("img")?.src.includes("w199"))
      ?? host.querySelectorAll<HTMLButtonElement>(".cr-tile-image")[1];
    const preview = tile.parentElement!.querySelectorAll<HTMLButtonElement>(".cr-tile-tools button")[1];
    await act(async () => preview.click());
    expect(useCreate.getState()).toMatchObject({ prompt: "new draft", mode: "refine", modePrompt: "editing", viewing: "w199" });
    expect(read).not.toHaveBeenCalled();
    act(() => useCreate.setState({ viewing: null }));
    await act(async () => tile.click());
    const form = useCreate.getState();
    expect(read).toHaveBeenCalledTimes(1);
    expect(form).toMatchObject({ modelId: card.id, prompt: "typed", negative: "avoid", seed: "0", seedMode: "up", count: 3,
      steps: "13", guidance: "3", sampler: "dpm++2m", scheduler: "simple", raw: { attn_type: "flash" }, mode: null,
      canvasPinned: true, followBatch: null, loop: false });
    expect(sizeNow(card, form)).toEqual({ width: 968, height: 1232 });
    expect(shownOf(form).unit?.work).toBe("w199");
    expect(shownOf(form).task?.units.map(u => u.work)).toEqual(["w2", "w199", "w200"]);
    expect(useStyle.getState().chosen).toEqual(["ink"]);
    expect(useReferences.getState().slots[0].source).toEqual({ input: "ref" });
    expect(useLora.getState().entries[0]).toMatchObject({ asset: "brush", weight: 0.7 });
    expect(send).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("dismisses only the compact gallery on selection, not when peeking fullscreen", async () => {
  vi.spyOn(art, "work").mockResolvedValue(recorded(2));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  const desktopSidebars = { tasksOpen: true, panelOpen: false };
  useCreate.setState({ models: [card], loaded: true, desktopSidebars, tasksOpen: true });
  await openGalleryWork(picture(2), true);
  expect(useCreate.getState().tasksOpen).toBe(true);
  const selected = openGalleryWork(picture(2));
  expect(useCreate.getState()).toMatchObject({ tasksOpen: false, desktopSidebars });
  useCreate.setState({ tasksOpen: true });
  await selected;
  expect(useCreate.getState().tasksOpen).toBe(true);
  useCreate.setState({ desktopSidebars: null });
  await openGalleryWork(picture(2));
  expect(useCreate.getState().tasksOpen).toBe(true);
});

it("recovers grouping stripped from per-picture recipes without copying the task seed", async () => {
  vi.spyOn(art, "work").mockResolvedValue(recorded(2));
  vi.mocked(art.queueTask).mockResolvedValue({
    id: "run", status: "done", count: 3, batch_count: 3, batch_size: 4, units: [],
    recipe: { model: card.id, seed: 17, prompt: "other member", seed_mode: "up" },
  });
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  useCreate.setState({ models: [card], loaded: true });
  await openGalleryWork(picture(2));
  expect(useCreate.getState()).toMatchObject({ seed: "2", seedMode: "up", count: 3, batchSize: 4, prompt: "words 2" });
  const send = vi.spyOn(art, "create").mockRejectedValue(new Error("record only"));
  await useCreate.getState().press();
  expect(send.mock.calls[0][0]).toMatchObject({ seed: 2, seed_mode: "up", batch_count: 3, batch_size: 4 });
});

it("pins immediately and ignores old work details and late responses after typing", async () => {
  let release!: (work: Work) => void;
  const read = vi.spyOn(art, "work").mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(recorded(3, { batch_size: 4, batch_count: 2, seed_mode: "random" }));
  vi.spyOn(art, "works").mockResolvedValue({ works: [3, 2, 1].map(picture), next: null });
  useCreate.setState({ models: [card], loaded: true, followBatch: "run" });
  const first = openGalleryWork(picture(1));
  expect(useCreate.getState()).toMatchObject({ canvasPinned: true, followBatch: null });
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w1");
  await openGalleryWork(picture(3));
  release(recorded(1));
  await first;
  expect(useCreate.getState()).toMatchObject({ prompt: "words 3", count: 2, batchSize: 4, seedMode: "up", seed: "3" });
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w3");
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const late = openGalleryWork(picture(2));
  useCreate.getState().set({ prompt: "keep this" });
  release(recorded(2));
  await late;
  expect(useCreate.getState().prompt).toBe("keep this");
});

it.each([192, undefined])("restores the single-edge context %s and never borrows it from a later edit", async depth => {
  const extend = { left: 0, right: 0, top: 240, bottom: 0 };
  const source = { work: "w9" };
  const result = recorded(2, { operation: "extend", prompt: "blue sky", source, extend, extend_context: depth });
  vi.spyOn(art, "work").mockResolvedValueOnce(result).mockResolvedValueOnce(recorded(9));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  const send = vi.spyOn(art, "create").mockRejectedValue(new Error("record only"));
  useCreate.setState({ models: [card], loaded: true, extendContext: 96 });
  await openGalleryWork(picture(2));
  expect(useCreate.getState()).toMatchObject({ mode: "extend", sides: extend, extendContext: depth ?? 384 });
  await useCreate.getState().press();
  expect(send.mock.calls[0][0]).toMatchObject({
    operation: "extend", source, extend, extend_context: depth ?? 384, width: 640, height: 720, prompt: "blue sky", seed: 2,
  });
});

it.each(["extend", "refine"] as const)("shows the result but repeats %s against its original source", async operation => {
  const extend = { left: 32, right: 32, top: 0, bottom: 0 };
  const source = { work: "w9", ...(operation === "refine" ? { strength: 0.4 } : {}) };
  const result = recorded(2, { operation, source, ...(operation === "extend" ? { extend } : {}), steps: 14, raw: { attn_type: "flash" } });
  vi.spyOn(art, "work").mockResolvedValueOnce(result).mockResolvedValueOnce(recorded(9));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  const send = vi.spyOn(art, "create").mockRejectedValue(new Error("record only"));
  useCreate.setState({ models: [card], loaded: true });
  await openGalleryWork(picture(2));
  const form = useCreate.getState();
  expect(shownOf(form).unit?.work).toBe("w2");
  expect(form).toMatchObject({ mode: operation, modePrompt: "words 2", gallerySource: { result: "w2", source } });
  expect(send).not.toHaveBeenCalled();
  await form.press();
  expect(send.mock.calls[0][0]).toMatchObject({ operation, source, seed: 2, steps: 14, raw: { attn_type: "flash" },
    ...(operation === "extend" ? { extend, width: 704, height: 480 } : { width: 640, height: 480 }) });
});

it("keeps the uploaded original on a refinement and forgets it on the next ordinary selection", async () => {
  const close = vi.fn();
  vi.spyOn(images, "bitmapOf").mockResolvedValue({ width: 900, height: 700, close } as unknown as ImageBitmap);
  vi.spyOn(art, "work").mockResolvedValue(recorded(2, { operation: "refine", source: { input: "input-file", strength: 0.35 } }));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  const send = vi.spyOn(art, "create").mockRejectedValue(new Error("record only"));
  useCreate.setState({ models: [card], loaded: true });
  await openGalleryWork(picture(2));
  expect(close).toHaveBeenCalledOnce();
  expect(useCreate.getState().start).toEqual({ input: "input-file", size: { width: 900, height: 700 } });
  expect(send).not.toHaveBeenCalled();
  await useCreate.getState().press();
  expect(send.mock.calls[0][0].source).toEqual({ input: "input-file", strength: 0.35 });
  useCreate.getState().select("run", 0);
  expect(useCreate.getState()).toMatchObject({ gallerySource: null, mode: null, start: null });
});

it("opens the saved upscale against the original while showing the selected output", async () => {
  const recipe = { kind: "image_upscale", source_work: "w9", mode: "fast", scale: { kind: "factor", factor: 4 } };
  const work = { ...recorded(2), operation: "upscale", recipe: recipe as unknown as Recipe };
  vi.spyOn(art, "work").mockResolvedValueOnce(work).mockResolvedValueOnce(recorded(9));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  const send = vi.spyOn(art, "createUpscale");
  await openGalleryWork(picture(2));
  expect(useCreate.getState()).toMatchObject({ mode: "upscale", gallerySource: { result: "w2", source: { work: "w9" } },
    upscaleRestore: { workId: "w9", draft: { mode: "fast", scale: recipe.scale } } });
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w2");
  expect(send).not.toHaveBeenCalled();
});

it("does not substitute another model or repeat an edit on its own result when the original is missing", async () => {
  vi.spyOn(art, "work").mockResolvedValueOnce(recorded(2, { model: "unknown" }))
    .mockResolvedValueOnce(recorded(2, { operation: "refine", source: { work: "missing" } })).mockRejectedValueOnce(new Error("missing"));
  vi.spyOn(art, "works").mockResolvedValue({ works: [picture(2)], next: null });
  useCreate.setState({ models: [card], loaded: true });
  await openGalleryWork(picture(2));
  expect(useFeed.getState().notice?.words.key).toBe("queue.noModel");
  await openGalleryWork(picture(2));
  expect(useFeed.getState().notice?.words.key).toBe("queue.noSource");
  expect(useCreate.getState()).toMatchObject({ prompt: "new draft", mode: null, gallerySource: null });
});

it("fullscreen loads neighbors from every page and preserves the draft and the clicked picture", async () => {
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [picture(3), picture(2)], next: 2 })
    .mockResolvedValueOnce({ works: [picture(1)], next: null });
  await openGalleryWork(picture(2), true);
  const state = useCreate.getState();
  expect(state.prompt).toBe("new draft");
  expect(shownOf(state).unit?.work).toBe("w2");
  expect(shownOf(state).task?.units.map(u => u.work)).toEqual(["w1", "w2", "w3"]);
});

it("opens the chosen picture in its own series rather than the previously selected series", async () => {
  const other = { ...picture(4), task: "other" };
  useCreate.setState({ tasks: fromWorks([picture(2), other]), viewingCompare: true });
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [other], next: null });
  await openGalleryWork(other, true);
  expect(useCreate.getState()).toMatchObject({ activeTask: "other", viewing: "w4", viewingCompare: false, prompt: "new draft" });
});

it("rejects stale neighbours and failures when the same tile is opened again", async () => {
  let next!: (value: Awaited<ReturnType<typeof art.works>>) => void;
  let fail!: (error: Error) => void;
  const old = vi.spyOn(art, "works")
    .mockImplementationOnce(() => new Promise(resolve => { next = resolve; }))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ works: [picture(3), picture(2), picture(1)], next: null });
  const first = openGalleryWork(picture(2), true);
  await vi.waitFor(() => expect(old).toHaveBeenCalledTimes(1));
  const second = openGalleryWork(picture(2), true);
  await vi.waitFor(() => expect(old).toHaveBeenCalledTimes(2));
  next({ works: [picture(2), picture(1)], next: null });
  await first;
  expect(shownOf(useCreate.getState()).task?.units).toHaveLength(1);
  await openGalleryWork(picture(2), true);
  fail(new Error("stale"));
  await second;
  expect(useFeed.getState().notice?.detail).not.toBe("stale");
  expect(shownOf(useCreate.getState()).task?.units.map(u => u.work)).toEqual(["w1", "w2", "w3"]);
});

it("does not attach neighbours after a round trip to another project with the same work selected", async () => {
  const before = currentProjectId();
  const read = vi.spyOn(art, "works");
  let release!: (result: Awaited<ReturnType<typeof art.works>>) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  try {
    const opening = openGalleryWork(picture(2), true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    setCurrentProjectId("another-project");
    setCurrentProjectId(before);
    release({ works: [picture(2), picture(1)], next: null });
    await opening;
    expect(shownOf(useCreate.getState()).task?.units).toHaveLength(1);
    expect(useCreate.getState().prompt).toBe("new draft");
  } finally {
    setCurrentProjectId(before);
  }
});

it("reports a failed series lookup without clearing the selected picture", async () => {
  vi.spyOn(art, "works").mockRejectedValueOnce(new Error("offline"));
  await openGalleryWork(picture(2), true);
  expect(useFeed.getState().notice?.detail).toBe("offline");
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w2");
});

it("opens a larger preview with metadata on pointer entry and dismisses it with Escape", () => {
  function Tile() {
    const { events, preview } = useGalleryPeek();
    return <><button {...events(picture(2))} />{preview}</>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Tile />));
    act(() => { host.querySelector("button")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    const tip = document.body.querySelector("[role=tooltip]");
    expect(tip?.textContent).toContain("640 × 480");
    expect(tip?.textContent).toContain("mountain lake");
    expect(tip?.querySelector("time")?.dateTime).toBe(new Date(picture(2).created_at * 1000).toISOString());
    const outer = vi.fn();
    host.addEventListener("keydown", outer);
    const press = () => act(() => {
      host.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    press();
    expect(outer).not.toHaveBeenCalled();
    press();
    expect(outer).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[role=tooltip]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("uses the quick tile's metadata and reversible marks even when the old feed has no such picture", async () => {
  const far = { ...picture(199), task: "outside", prompt: "far beyond the first page", width: 968, height: 1232 };
  vi.spyOn(art, "works").mockResolvedValue({ works: [far], next: null,
    facets: { total: 1, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const mark = vi.spyOn(art, "markWork")
    .mockResolvedValueOnce({ favorite: false, kept: false, disliked: true })
    .mockResolvedValueOnce({ favorite: false, kept: false, disliked: false });
  const remove = vi.spyOn(art, "deleteWork");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<><GenerationGallery projectId={null} tasks={[]} /><PictureContext /></>));
    const tile = host.querySelector<HTMLButtonElement>(".cr-tile-image")!;
    const press = (key: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    const open = () => {
      act(() => tile.focus());
      press("ContextMenu");
      return host.querySelector<HTMLElement>(".cr-context")!;
    };
    const action = (label: string) => Array.from(open().querySelectorAll("button")).find(b => b.textContent === label)!;
    const dense = host.querySelector<HTMLButtonElement>(".cr-tile-more")!;
    act(() => dense.click());
    expect(host.querySelectorAll(".cr-context [role=menuitemcheckbox]")).toHaveLength(3);
    press("Escape");
    expect(document.activeElement).toBe(dense);
    const menu = open();
    const reviews = menu.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]');
    expect(reviews).toHaveLength(3);
    expect(document.activeElement).toBe(reviews[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(reviews[1]);
    press("Escape");
    expect(document.activeElement).toBe(tile);
    expect(menu.isConnected).toBe(false);
    expect(menu.textContent).not.toContain(i18n.t("studioTools.discussAssistant"));
    expect(useCreate.getState().prompt).toBe("new draft");
    for (const key of ["seed", "size", "promptOnly"] as const) {
      const item = action(i18n.t(`create.feed.menu.${key}`));
      act(() => item.click());
    }
    expect(useCreate.getState()).toMatchObject({ seed: "199", prompt: far.prompt, exactSize: { width: 968, height: 1232 } });
    const discard = action(i18n.t("libraryReview.disliked"));
    await act(async () => discard.click());
    const restore = action(i18n.t("libraryReview.restore"));
    expect(restore.getAttribute("aria-checked")).toBe("true");
    await act(async () => restore.click());
    expect(mark.mock.calls).toEqual([[far.id, { disliked: true }], [far.id, { disliked: false }]]);
    expect(remove).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("corrects an older neighbour appended out of order even when the series length has not changed", async () => {
  const [task] = fromWorks([picture(1), picture(3), picture(2)]);
  useCreate.setState({ tasks: [task], activeTask: task.id, activeUnit: 2 });
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [picture(3), picture(2)], next: 2 })
    .mockResolvedValueOnce({ works: [picture(2), picture(1)], next: null });
  await openGalleryWork(picture(1), true);
  expect(shownOf(useCreate.getState()).task?.units.map(unit => unit.work)).toEqual(["w1", "w2", "w3"]);
  expect(useCreate.getState()).toMatchObject({ viewing: "w1", activeUnit: 0, prompt: "new draft" });
});

it("does not intercept Escape for a preview with no space to appear", () => {
  function Tile() {
    const { events, preview } = useGalleryPeek();
    return <><button {...events(picture(2))} />{preview}</>;
  }
  vi.stubGlobal("innerWidth", 300);
  vi.stubGlobal("innerHeight", 220);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Tile />));
    const tile = host.querySelector("button")!;
    vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 30, 220, 160));
    act(() => { tile.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    expect(document.body.querySelector("[role=tooltip]")).toBeNull();
    const outer = vi.fn();
    host.addEventListener("keydown", outer);
    act(() => { tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(outer).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the preview above or below a tile on narrow screens and removes it when the tile disappears", () => {
  function List({ visible }: { visible: boolean }) {
    const { events, preview } = useGalleryPeek();
    return <>{visible && <button {...events(picture(1))} />}{preview}</>;
  }
  vi.stubGlobal("innerWidth", 340);
  vi.stubGlobal("innerHeight", 660);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<List visible />));
    const tile = host.querySelector("button")!;
    vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(new DOMRect(90, 50, 160, 140));
    act(() => { tile.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    const tip = document.body.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(Number.parseFloat(tip.style.top)).toBeGreaterThan(190);
    act(() => root.render(<List visible={false} />));
    expect(tip.isConnected).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("loads the next quick gallery page once and discards obsolete project callbacks", async () => {
  const latest = mockPageBoundaries();
  const facets = { total: 2, model: [], operation: [], project: [], favorite: [], disliked: [] };
  const read = vi.spyOn(art, "works")
    .mockResolvedValueOnce({ works: [picture(9)], next: 9, facets })
    .mockResolvedValueOnce({ works: [picture(8)], next: 8, facets })
    .mockResolvedValueOnce({ works: [picture(7)], next: null });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GenerationGallery projectId="first" tasks={[]} />));
    const first = latest();
    expect(first.root).toBe(host.querySelector(".cr-gallery-scroll"));
    await act(async () => root.render(<GenerationGallery projectId="second" tasks={[]} />));
    const second = latest();
    await act(async () => { first.notify(); second.notify(); second.notify(); });
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][0]).toMatchObject({ project: "second", before: 8 });
    expect(host.querySelectorAll(".cr-tile")).toHaveLength(2);
    expect(host.querySelector("[data-page-boundary]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps quick previews interactive across the gap and copies the exact full prompt; scrolling the gallery dismisses it", async () => {
  const longPrompt = "  mountain lake\n" + "blue sky   ".repeat(180) + "\n  ";
  const writeText = vi.fn().mockResolvedValue(undefined);
  const old = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const view = vi.fn();
  function Cards() {
    const { events, preview } = useGalleryPeek(false, view);
    return <><button {...events({ ...picture(1), prompt: longPrompt })} /><button {...events(picture(2))} />{preview}</>;
  }
  const pointer = (target: Element, event: string) => act(() => {
    target.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerType: "mouse" }));
  });
  vi.useFakeTimers();
  try {
    act(() => root.render(<Cards />));
    const [first, second] = host.querySelectorAll("button");
    pointer(first, "pointerover");
    const card = document.querySelector<HTMLElement>(".gallery-peek")!;
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 80, 80));
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(102, 10, 320, 405));
    pointer(first, "pointerout");
    act(() => {
      second.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", clientX: 98, clientY: 50 }));
    });
    act(() => { vi.advanceTimersByTime(210); });
    expect(card.querySelector("p")?.textContent).toBe(longPrompt);
    pointer(second, "pointerout");
    pointer(card, "pointerover");
    act(() => { vi.advanceTimersByTime(500); });
    expect(card.isConnected).toBe(true);
    const text = card.querySelector("p")!;
    expect(text.textContent).toBe(longPrompt);
    act(() => { text.dispatchEvent(new Event("scroll")); });
    expect(card.isConnected).toBe(true);
    await act(async () => card.querySelector<HTMLButtonElement>(".gallery-peek-prompt button")!.click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(longPrompt);
    expect(view).not.toHaveBeenCalled();
    pointer(card, "pointerout");
    pointer(second, "pointerover");
    act(() => { vi.advanceTimersByTime(500); });
    expect(document.querySelector(".gallery-peek p")?.textContent).toBe(picture(2).prompt);
    act(() => { host.dispatchEvent(new Event("scroll")); });
    expect(document.querySelector(".gallery-peek")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    if (old) Object.defineProperty(navigator, "clipboard", old);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("F2 enters the interactive card, Escape returns to its tile and preview never selects a different active canvas", async () => {
  const shown = { ...picture(28), task: "another" };
  vi.spyOn(art, "works").mockResolvedValue({ works: [shown], next: null,
    facets: { total: 1, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const key = (name: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(<GenerationGallery projectId={null} tasks={[]} />));
    const tile = host.querySelector<HTMLButtonElement>(".cr-tile-image")!;
    act(() => tile.focus());
    key("F2");
    expect(document.activeElement).toBe(document.querySelector(".gallery-peek p"));
    key("Escape");
    expect(document.activeElement).toBe(tile);
    expect(document.querySelector(".gallery-peek")).toBeNull();
    key("F2");
    await act(async () => document.querySelector<HTMLButtonElement>(".gallery-peek footer button")!.click());
    expect(useCreate.getState()).toMatchObject({ viewing: shown.id, prompt: "new draft", activeTask: "run", activeUnit: 0 });
    expect(shownOf(useCreate.getState()).unit?.work).toBe("w2");
    expect(document.querySelector(".gallery-peek")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
