import { webcrypto } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/api";
import { art, type ModelCard, type Size } from "../src/lib/art";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { launchCanvasContext } from "../src/components/canvas/contextLaunch";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasNode, LayerTag, MediaRef, StoredDocument } from "../src/components/canvas/canvasTypes";
import { useCreate } from "../src/components/create/createStore";
import { useKept } from "../src/components/create/form/kept";
import i18n from "../src/lib/i18n";
import {
  outcome, regionApi, vision, type Host, type RegionRun, type Run, type VisionPort, type VisionResult,
} from "../src/components/canvas/region/regionApi";
import RegionTools from "../src/components/canvas/region/RegionTools";
import OperationSelector from "../src/components/canvas/region/OperationSelector";
import {
  band, boxBetween, DEFAULT_AREA, defaultOperation, deferDiscard, DISCARD_MS, exactInsertion, frameBounds,
  captureRegionSource, initialState, insertResult, moveFrameEdge, operationReason, prepareRun, regionMethod, registeredMask, regionBarPosition, rememberRun, smartPrompt, stageJob, useRegion, visionRequests, hoverRequests, maskAlpha, maskCoverage, summarizeMask,
  areaForModel, effectiveOperation, inpaintChoice, patchSizes, regionPreset, usesLocalPrompt, type Staged,
} from "../src/components/canvas/region/regionState";

const size = { width: 3, height: 2 };
const raster = (data: number[], geometry = size) => new Blob([JSON.stringify({
  ...geometry, pixels: data.flatMap((gray) => [gray, gray, gray, 255]),
})], { type: "image/png" });
const full = raster([9, 9, 9, 9, 9, 9]);
const mask = raster([0, 255, 0, 0, 255, 0]);
const bounds = { x: 1, y: 0, width: 1, height: 2 };
const options = { model: "m", prompt: "blue", strength: 0.7 };
const model: ModelCard = {
  id: "m", name: "Model", engine: "mock", engine_name: "Mock", family: "m", place: "local",
  unavailable: null, components: [], params: [],
  caps: {
    create: true, refine: true, mask: "native", edit_by_words: false, references: 0,
    lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false,
  },
  defaults: { ...size, steps: 4, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 1, max_side: 8, multiple: 1, max_pixels: 64 },
};
const sourceLayer: Host["doc"]["layers"][number] = {
  id: "base", name: "base", kind: "raster", x: 0, y: 0, opacity: 1, visible: true, locked: false, meta: {},
};

function host(overrides: Partial<Host> = {}): Host {
  const element = document.createElement("div");
  return {
    doc: { ...size, pid: "project", id: "tab", name: "picture", sourceWork: "source", frame: null, layers: [sourceLayer] },
    viewport: element, selection: { mask, bounds, areas: 1 }, tool: "rect", activeLayerId: "base", temporaryPan: false,
    layerPixels: vi.fn(async () => full), toDocument: vi.fn(), toViewport: vi.fn(), setTool: vi.fn(),
    setSelection: vi.fn(), addLayer: vi.fn(async () => "added"), undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame: vi.fn(),
    ...overrides,
  };
}

function drawing() {
  type Raster = Size & { pixels: number[] };
  const drawn = new WeakMap<HTMLCanvasElement, Raster>();
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    ...JSON.parse(await blob.text()) as Raster, close: vi.fn(),
  })));
  const empty = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  const strokeRect = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      createImageData: empty,
      clearRect: vi.fn(),
      setTransform: vi.fn(),
      resetTransform: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      strokeRect,
      fillRect: () => { drawn.set(this, { width: this.width, height: this.height, pixels: new Array(this.width * this.height * 4).fill(255) }); },
      drawImage: (image: Raster) => { drawn.set(this, image); },
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        const img = empty(width, height);
        const image = drawn.get(this);
        if (!image) throw new Error("A raster must be drawn before reading pixels");
        img.data.set(image.pixels);
        return img;
      },
      putImageData: ({ width, height, data }: ImageData) => { drawn.set(this, { width, height, pixels: Array.from(data) }); },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    const image = drawn.get(this);
    if (!image) throw new Error("A raster must be drawn before encoding");
    callback(new Blob([JSON.stringify(image)], { type: "image/png" }));
  });
  return { strokeRect };
}

function serve(files: Record<string, Blob> = { source: full }, works?: {
  source?: Size & { id: string };
  result?: Size & { id: string; parent: { work: string }; project?: string; task?: string; operation?: string; origin?: { seed: number };
    recipe?: { model?: string; source_input?: string; mask_input?: string; source?: { input: string; of: string; preserve_alpha: boolean } } };
}) {
  let upload = 0;
  const calls = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path.endsWith("/display")) {
      const image = files[path.split("/")[2]];
      if (!image) throw new Error(path);
      return new Response(image);
    }
    if (path === "/inputs" && init.method === "POST") {
      const image = JSON.parse(await (init.body as Blob).text()) as Size;
      return Response.json({ id: upload++ === 0 ? "mask-id" : "composite-id", width: image.width, height: image.height });
    }
    if (path === "/region/edit") return Response.json({ job_id: "job" }, { status: 202 });
    if (path === "/tasks") return Response.json({ id: "task", units: [{ index: 0, job_id: "extend-job", seed: 9 }] });
    if (path === "/works/source") return Response.json(works?.source ?? { ...size, id: "source" });
    if (path === "/works/result") {
      if (works?.result) return Response.json(works.result);
      const image = JSON.parse(await files.result.text()) as Size;
      return Response.json({ ...image, id: "result", parent: { work: "source" } });
    }
    throw new Error(path);
  });
  vi.stubGlobal("fetch", calls);
  return calls;
}

const pendingRun = {
  kind: "region", pid: "project", source_work: "source", mask, operation: "edit", size, bounds, options, area: DEFAULT_AREA,
} satisfies RegionRun;
const compositeStamp = { ...size, incarnation: "tab-incarnation", generation: 7 };
const staged: Staged = { id: "result", source: "source", status: "accepted", run: pendingRun, size, bounds, review: null };
const ticket = { jobs: ["job"], task: null };
const signal = () => new AbortController().signal;

class Stream {
  static active: Stream;
  static CLOSED = 2;
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  readonly url: string;
  constructor(url: string) { this.url = url; Stream.active = this; }
  close() { this.readyState = Stream.CLOSED; }
  send(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

beforeEach(() => { useRegion.setState({ documents: {} }); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("canvas region request", () => {
  it("accepts a bottom-composer result over brush strokes, keeps it for the next mask and undo", async () => {
    drawing();
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const original = raster([1, 1, 1, 1, 1, 1]);
    const edited = raster([9, 200, 9, 9, 200, 9]);
    const nextMask = raster([255, 0, 0, 0, 0, 0]);
    const fixture = {
      ...size, id: "result", project: "project", parent: { work: "source" }, operation: "edit",
      origin: { seed: 1 }, recipe: { model: model.id, mask_input: "mask-id", source_input: "composite-id" },
    };
    serve({ source: original, result: edited }, { result: fixture });
    vi.spyOn(art, "models").mockResolvedValue([model]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: false, text: false, background: false, depth: false });
    vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result", work_id: "result", status: "accepted", attempts: [] })
      .mockResolvedValueOnce({ work: "result", work_id: "result", status: "accepted", attempts: [] })
      .mockResolvedValueOnce({ work: "second", work_id: "second", status: "accepted", attempts: [] });
    const launch = vi.spyOn(regionApi, "launch");
    const media = new Map([["original", original]]);
    let current: StoredDocument = {
      pid: "project", id: "tab", head: "original", active: "original", revision: 1, steps: [], points: [],
      document: { ...size, merged: { hash: "original" }, work_ids: ["source"],
        stack: [{ kind: "layer", name: "photo", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "original" } }] },
    };
    const history = new Map([[current.head, current]]);
    let releaseSave!: () => void;
    const delayed = new Promise<void>(resolve => { releaseSave = resolve; });
    vi.spyOn(documentApi, "get").mockImplementation(async () => current);
    vi.spyOn(documentApi, "media").mockImplementation(async (_, _id, hash) => media.get(hash)!);
    vi.spyOn(documentApi, "upload").mockImplementation(async png => {
      const input_id = "upload-" + media.size;
      media.set(input_id, png);
      return { input_id };
    });
    vi.spyOn(documentApi, "save").mockImplementation(async (_, _id, { document }, revision) => {
      if (document.stack[0].kind === "stack") await delayed;
      const head = "head-" + (revision + 1);
      const hash = (ref: MediaRef) => "hash" in ref ? ref : { hash: ref.input_id };
      const node = (item: CanvasNode<MediaRef>): CanvasNode => item.kind === "stack"
        ? { ...item, children: item.children.map(node) } : { ...item, png: hash(item.png) };
      current = { ...current, head, active: head, revision: revision + 1,
        document: { ...document, stack: document.stack.map(node), merged: hash(document.merged) } };
      history.set(head, current);
      return current;
    });
    vi.spyOn(documentApi, "checkout").mockImplementation(async (_, _id, step, revision) => {
      current = { ...history.get(step)!, revision: revision + 1 };
      return current;
    });
    const previous = useCanvas.getState();
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    const key = JSON.stringify(["project", "tab", "source"]);
    const button = (label: string) => [...mount.querySelectorAll<HTMLButtonElement>(".region-results button")]
      .find(button => button.textContent === label);
    try {
      useCanvas.setState({ tools: new Set(documentTools), tabs: {}, order: [], active: null });
      await previous.openProject("project", "tab");
      const tabKey = useCanvas.getState().active!;
      const tab = () => useCanvas.getState().tabs[tabKey];
      await act(async () => root.render(createElement(CanvasSession)));
      await act(async () => {
        previous.addLayer(tabKey, { name: "Brush", kind: "raster", png: full });
        previous.changeView(tabKey, { selection: { mask, bounds, areas: 1 } });
        await launchCanvasContext(tab(), model, options, new AbortController());
      });
      const first = useRegion.getState().documents[key].staged[0];
      expect(first.receipt?.launch.head.head).toBe(tab().head);
      expect(first.receipt?.launch.head.layerIds).toHaveLength(2);
      expect(await launch.mock.calls[0][0].composite?.text()).toBe(await full.text());
      const before = tab().head;
      const accept = () => button(i18n.t("canvasRegion.accept"))!.click();
      const restore = () => button(i18n.t("canvasRegion.restoreMask"))!.click();
      const clearSelection = () => previous.changeView(tabKey, { tool: "brush", selection: null });
      await act(async () => clearSelection());
      await act(async () => restore());
      expect(tab().tool).toBe("maskBrush");
      expect(tab().selection?.mask).toBe(launch.mock.calls[0][0].kind === "region" && launch.mock.calls[0][0].mask);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(mount.querySelector(".region-candidate")).toBeNull();
      const showPreview = mount.querySelector<HTMLButtonElement>(".region-results button[aria-pressed]")!;
      await act(async () => showPreview.click());
      expect(mount.querySelector(".region-candidate")).not.toBeNull();
      fixture.parent.work = "different";
      await act(async () => accept());
      expect(useRegion.getState().documents[key].error).toMatchObject({ code: "result_invalid" });
      expect(tab().layers).toHaveLength(2);
      expect(mount.querySelector(".region-candidate")).toBeNull();
      expect(button(i18n.t("canvasRegion.accept"))).toBeDefined();
      fixture.parent.work = "source";
      await act(async () => accept());
      expect(tab().layers[0].meta.regionWork).toBe("result");
      releaseSave();
      await act(async () => { expect(await previous.flush(tabKey)).toBe(true); });
      expect(useRegion.getState().documents[key].error).toBeNull();
      const acceptedHead = tab().head;
      await act(async () => clearSelection());
      await act(async () => restore());
      expect(tab().head).toBe(acceptedHead);
      expect(tab().selection?.bounds).toEqual(bounds);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(tab().layers[0].meta).toMatchObject({ regionWork: "result", generatedSource: {
        sourceHeads: [{ head: before }], mediaIds: { source: { id: "composite-id" }, mask: { id: "mask-id" } },
      } });
      expect(mount.querySelector(".region-candidate")).toBeNull();
      await act(async () => {
        previous.changeView(tabKey, { selection: { mask: nextMask, bounds: { x: 0, y: 0, width: 1, height: 1 }, areas: 1 } });
        await launchCanvasContext(tab(), model, options, new AbortController());
      });
      expect(tab().layers[0].meta.regionWork).toBe("result");
      expect(await launch.mock.calls[1][0].composite?.text()).toBe(await edited.text());
      expect(launch.mock.calls[1][0].sourceHead?.head).toBe(tab().head);
      const undo = button(i18n.t("canvasRegion.undoAccept"));
      expect(undo).toBeDefined();
      await act(async () => undo!.click());
      expect(tab().head).toBe(before);
      expect(mount.querySelector(".region-candidate")).toBeNull();
      expect(tab().layers).toHaveLength(2);
      expect(await (await previous.compositePixels(tabKey)).text()).toBe(await full.text());
      await act(async () => accept());
      expect(useRegion.getState().documents[key].error).toMatchObject({ code: "source_changed" });
      expect(tab().layers).toHaveLength(2);
    } finally {
      releaseSave();
      await act(async () => root.unmount());
      useCanvas.setState(previous, true);
      mount.remove();
    }
  });

  it("persists saved coverage and prompt without merging the input as pixels", async () => {
    vi.stubGlobal("crypto", webcrypto);
    let stored: StoredDocument = {
      pid: "project", id: "tab", head: "open", active: "open", revision: 1, steps: [], points: [],
      document: { ...size, merged: { hash: "base" }, work_ids: ["source"], stack: [{
        kind: "layer", name: "base", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "base" },
      }] },
    };
    const upload = vi.fn(async () => ({ input_id: "new-mask" }));
    const port: typeof documentApi = {
      ...documentApi,
      discover: async () => new Set(documentTools),
      get: async () => stored,
      upload,
      save: async (_pid, _id, { document }, revision) => {
        const head = `step-${revision + 1}`;
        const stack = document.stack.map((layer) => {
          if (layer.kind !== "layer") throw new Error(layer.kind);
          return { ...layer, png: "hash" in layer.png ? layer.png : { hash: layer.png.input_id } };
        });
        const { merged } = document;
        if (!("hash" in merged)) throw new Error("Input masks must not change the merged image");
        stored = { ...stored, head, active: head, revision: revision + 1, document: { ...document, stack, merged } };
        return stored;
      },
    };
    const merge = vi.fn(async () => full);
    const store = createCanvasStore(port, merge);
    const actions = store.getState();
    await actions.openProject("project", "tab");
    const key = store.getState().active!;
    const { id } = actions.addLayer(key, { name: "Area", kind: "regionInput", png: mask, meta: { ...size, prompt: "first" } });
    actions.patchLayer(key, id, { meta: { prompt: "edited" }, visible: false });
    expect(await actions.flush(key)).toBe(true);
    expect(upload).toHaveBeenCalledWith(mask);
    expect(merge).not.toHaveBeenCalled();
    expect(stored.document.stack[0]).toMatchObject({ visible: false, png: { hash: "new-mask" } });

    const reopened = createCanvasStore(port, merge);
    await reopened.getState().openProject("project", "tab");
    expect(reopened.getState().tabs[key].doc.layers.map((layer) => layer.id)).not.toContain(id);
    expect(reopened.getState().tabs[key].doc.inputs).toEqual([expect.objectContaining({
      id, kind: "regionInput", visible: false, rendered: false, inputVisible: false,
      meta: { ...size, prompt: "edited", enabled: false },
    })]);
  });

  it("uses the displayed region input, repeats its snapshot, and accepts an independent frame through CanvasSession", { timeout: 15_000 }, async () => {
    const { strokeRect } = drawing();
    const { prompt, extendContext } = useCreate.getState();
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const expanded = { width: size.width + 1, height: size.height };
    const frameResult = raster(new Array(expanded.width * expanded.height).fill(9), expanded);
    const fetch = serve({ source: full, result: frameResult }, { result: {
      ...expanded, id: "result", parent: { work: "source" }, project: "project", task: "task", operation: "extend", origin: { seed: 9 },
      recipe: { model: model.id, source: { input: "composite-id", of: "source", preserve_alpha: true } },
    } });
    const firstMask = raster([255, 0, 255, 0, 0, 0]);
    const secondMask = raster([0, 0, 255, 255, 0, 0]);
    const media = new Map([
      ["A", full], ["C", full], ["first", firstMask], ["second", secondMask], ["mask", mask], ["control", mask],
      ["empty", raster([0, 0, 0, 0, 0, 0])], ["stale", mask],
    ]);
    const area = (id: string, locked = false): LayerTag => ({
      id, kind: "regionInput", locked, meta: { ...size, width: id === "stale" ? size.width + 1 : size.width,
        prompt: `${id} prompt`, enabled: true },
    });
    const tags: LayerTag[] = [
      { id: "A", kind: "raster", locked: false }, area("first"), { id: "C", kind: "raster", locked: false },
      area("second", true), area("empty"), area("stale"),
      { id: "mask", kind: "mask", locked: false }, { id: "control", kind: "control", locked: false, meta: { enabled: true } },
    ];
    let persisted: StoredDocument = {
      pid: "project", id: "tab", head: "saved", active: "saved", revision: 1, steps: [], points: [],
      document: {
        ...size, merged: { hash: "A" }, work_ids: ["source"], edit_metadata: { art_studio_canvas: { version: 1, layers: tags } },
        stack: tags.map(({ id, kind }) => ({
          kind: "layer", name: id, x: 0, y: 0, visible: kind === "raster", opacity: 1, op: "svg:src-over", png: { hash: id },
        })),
      },
    };
    vi.spyOn(documentApi, "get").mockImplementation(async () => persisted);
    let uploads = 0;
    vi.spyOn(documentApi, "upload").mockImplementation(async (png) => {
      const input_id = `saved-media-${++uploads}`;
      media.set(input_id, png);
      return { input_id };
    });
    let releaseSave!: () => void;
    const delayedSave = new Promise<void>((resolve) => { releaseSave = resolve; });
    const saveDocument = vi.spyOn(documentApi, "save").mockImplementation(async (_pid, _id, { document }, revision) => {
      await delayedSave;
      const head = `saved-${revision + 1}`;
      const hash = (ref: MediaRef) => "hash" in ref ? ref : { hash: ref.input_id };
      const node = (item: CanvasNode<MediaRef>): CanvasNode => item.kind === "stack"
        ? { ...item, children: item.children.map(node) } : { ...item, png: hash(item.png) };
      persisted = { ...persisted, head, active: head, revision: revision + 1,
        document: { ...document, stack: document.stack.map(node), merged: hash(document.merged) } };
      return persisted;
    });
    const readMedia = async (_pid: string, _doc: string, hash: string) => {
      const png = media.get(hash);
      if (!png) throw new Error(hash);
      return png;
    };
    const read = vi.spyOn(documentApi, "media").mockImplementation(readMedia);
    vi.spyOn(art, "models").mockResolvedValue([model]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: false, text: true, background: false, depth: false });
    const text = vi.spyOn(vision, "text").mockResolvedValue({ ...size, union_input_id: "object", masks: [
      { input_id: "object", bounds },
    ] });
    vi.spyOn(vision, "input").mockResolvedValue(mask);
    let editCount = 0;
    vi.spyOn(regionApi, "watch").mockImplementation(async (job) => {
      const work = job === "extend-job" ? "result" : `edit-result-${++editCount}`;
      return { work, work_id: work, status: "accepted", attempts: [] };
    });
    const launch = vi.spyOn(regionApi, "launch");
    const previous = useCanvas.getState();
    const { aspects } = useKept.getState();
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    const key = JSON.stringify(["project", "tab", "source"]);
    const state = () => useRegion.getState().documents[key];
    const posts = () => fetch.mock.calls.filter(([, request]) => request?.method === "POST");
    const primary = () => document.querySelector<HTMLButtonElement>(".region-bar .region-primary")!;
    const words = () => document.querySelector<HTMLInputElement>(".region-words")!;
    const row = (id: string) => [...mount.querySelectorAll<HTMLButtonElement>(".cv-layer-name")].find((button) => button.textContent === id)!;
    const stack = (kind: string) => [...mount.querySelectorAll(`[data-layer-stack="${kind}"] .cv-layer-name`)].map((node) => node.textContent);
    const checkbox = () => mount.querySelector<HTMLInputElement>('.region-panel input[type="checkbox"]');
    const button = (selector: string, label: string) => [...mount.querySelectorAll<HTMLButtonElement>(selector)]
      .find((one) => one.textContent === label || one.getAttribute("aria-label") === label)!;
    const keyboard = (target: HTMLElement, key: string, ctrlKey = false) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
    const select = (id: string) => act(async () => row(id).click());
    const settleRun = async (trigger = primary()) => {
      await act(async () => trigger.click());
      await vi.waitFor(() => expect(state()).toMatchObject({ preparing: false, waiting: null, error: null }));
    };
    const expectEdit = async (prompt: string, png: Blob, each_area: boolean, layerIds = ["A", "C"]) => {
      const [input, composite, edit] = posts();
      expect(posts()).toHaveLength(3);
      expect(input[0]).toMatch(/\/inputs$/);
      expect(await (input[1]!.body as Blob).text()).toBe(await png.text());
      expect(composite[0]).toMatch(/\/inputs$/);
      expect(await (composite[1]!.body as Blob).text()).toBe(await full.text());
      expect(edit[0]).toMatch(/\/region\/edit$/);
      const body = JSON.parse(edit[1]!.body as string);
      expect(body).toMatchObject({ source_work: "source", pid: "project", operation: "edit",
        options: { model: model.id, prompt }, area: { ...DEFAULT_AREA, each_area } });
      expect(launch.mock.lastCall?.[0].sourceHead?.layerIds).toEqual(layerIds);
      fetch.mockClear();
      return body;
    };
    try {
      useKept.setState({ aspects: [{ name: "Wide preset", ratio: "2:1" }] });
      useCanvas.setState({ tools: new Set(documentTools), tabs: {}, order: [], active: null });
      await previous.openProject("project", "tab");
      const tabKey = useCanvas.getState().active!;
      const tab = () => useCanvas.getState().tabs[tabKey];
      useRegion.getState().patch(key, {
        draft: { ...initialState.draft, model: model.id, words: "general prompt", operation: "edit", area: { ...DEFAULT_AREA, each_area: true } },
      });
      await act(async () => root.render(createElement(CanvasSession)));
      expect(stack("raster")).toEqual(["A", "C"]);
      expect(stack("mask")).toEqual(["mask"]);
      expect(stack("regionInput")).toEqual(["first", "second", "empty", "stale"]);
      expect(stack("control")).toEqual(["control"]);
      expect(tab().descriptor.stack.map((node) => node.name)).toEqual(tags.map(({ id }) => id));

      await select("first");
      expect(words()).toMatchObject({ value: "first prompt", readOnly: true });
      await vi.waitFor(() => expect(checkbox()?.checked).toBe(true));
      const coverageReads = read.mock.calls.filter(([, , hash]) => hash === "first").length;
      await act(async () => { previous.patchLayer(tabKey, "first", { meta: { prompt: "updated first prompt" } }); });
      await vi.waitFor(() => expect(primary().disabled).toBe(false));
      expect(words().value).toBe("updated first prompt");
      const resolution = () => document.querySelector<HTMLSelectElement>(".region-resolution select")!;
      const chooseResolution = (side: string) => act(async () => {
        resolution().value = side;
        resolution().dispatchEvent(new Event("change", { bubbles: true }));
      });
      const settings = document.querySelector<HTMLButtonElement>(".region-settings-toggle")!;
      expect(settings.getAttribute("aria-expanded")).toBe("false");
      await act(async () => settings.click());
      expect(settings.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector(".region-settings [name=guidance]")).toBeNull();
      const typeSetting = (name: string, value: string) => act(async () => {
        const field = document.querySelector<HTMLInputElement>(`.region-settings input[name=${name}]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const context = document.querySelector<HTMLSelectElement>(".region-settings select[name=context]")!;
      const chooseContext = (mode: string) => act(async () => {
        context.value = mode;
        context.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await chooseContext("selection_bounds");
      expect(state().draft.area.context_padding).toBe(64);
      await typeSetting("context_padding", "256");
      expect(state().draft.area.context_padding).toBe(256);
      await typeSetting("context_padding_px", "173");
      expect(state().draft.area.context_padding).toBe(173);
      await typeSetting("context_padding_px", "2049");
      expect(state().draft.area.context_padding).toBe(173);
      await chooseContext("whole");
      expect(state().draft.area).not.toHaveProperty("context_padding");
      await chooseContext("auto");
      await typeSetting("steps", "2");
      await typeSetting("seed", "0");
      expect(resolution().value).toBe("");
      expect(resolution().options[0].textContent).toContain("3");
      expect(primary().getAttribute("aria-label")).toBe(i18n.t("canvasRegion.generate"));
      expect(primary().querySelector(".lucide-arrow-up")).not.toBeNull();
      expect(document.querySelector(".region-operation")?.textContent).toContain(i18n.t("canvasRegion.verb.redraw"));
      await chooseResolution("8");
      expect(state().draft.area.target_long_side).toBe(8);
      expect(read.mock.calls.filter(([, , hash]) => hash === "first").length).toBeGreaterThan(coverageReads);
      expect(saveDocument).toHaveBeenCalledOnce();
      expect(tab().saving).toBe(true);
      const editedGeneration = tab().generation;
      mount.querySelector<HTMLDetailsElement>(".region-panel")!.open = true;
      await act(async () => primary().click());
      expect(state().preparing).toBe(true);
      expect(primary().getAttribute("aria-busy")).toBe("true");
      expect(primary().querySelector(".lucide-arrow-up")).not.toBeNull();
      expect(primary().disabled).toBe(true);
      await act(async () => { primary().click(); keyboard(words(), "Enter", true); });
      expect(posts()).toEqual([]);
      await act(async () => releaseSave());
      await vi.waitFor(() => expect(state()).toMatchObject({ preparing: false, waiting: null, error: null }));
      expect(tab()).toMatchObject({ saved: editedGeneration, generation: editedGeneration });
      expect(primary().getAttribute("aria-busy")).toBe("false");
      const firstRequest = await expectEdit("updated first prompt", firstMask, true);
      expect(firstRequest.area.target_long_side).toBe(8);
      expect(firstRequest.options).toMatchObject({ steps: 2, seed: 0 });
      expect(firstRequest.options).not.toHaveProperty("guidance");
      await typeSetting("steps", "5");
      await typeSetting("seed", "");
      await chooseResolution("");
      expect(state().draft.area).not.toHaveProperty("target_long_side");
      expect(state().staged).toContainEqual(expect.objectContaining({ id: "edit-result-1", status: "accepted" }));
      const candidate = () => mount.querySelector(".region-candidate img")?.getAttribute("src");
      expect(candidate()).toContain("/works/edit-result-1/display");
      const beforePreview = tab().doc;
      const toggle = button(".region-results button", i18n.t("canvasRegion.resultPreview"));
      await act(async () => toggle.click());
      expect(candidate()).toBeUndefined();
      await act(async () => toggle.click());
      expect(candidate()).toContain("/works/edit-result-1/display");
      expect(tab().doc).toBe(beforePreview);
      await act(async () => useRegion.getState().stage(key, { ...staged, id: "record", status: "to_check" }));
      expect(candidate()).toContain("/works/edit-result-1/display");
      expect(mount.querySelector(".region-results")?.textContent).not.toContain(i18n.t("canvasRegion.review"));
      expect(mount.querySelector('[src*="/works/record/"]')).toBeNull();
      expect(fetch.mock.calls.some(([url]) => url.includes("/region/review"))).toBe(false);

      let fail!: (error: Error) => void;
      const delayedMask = new Promise<Blob>((_resolve, reject) => { fail = reject; });
      read.mockImplementation((pid, doc, hash) => hash === "second" ? delayedMask : readMedia(pid, doc, hash));
      await select("second");
      expect(words()).toMatchObject({ value: "second prompt", readOnly: true });
      const layerPrompt = [...mount.querySelectorAll<HTMLLabelElement>(".cv-layer-properties label")]
        .find(label => label.textContent?.trim() === i18n.t("canvasRegion.prompt"));
      expect(layerPrompt?.htmlFor).toBeTruthy();
      const layerInput = [...mount.querySelectorAll<HTMLInputElement>(".cv-layer-properties input")]
        .find(input => input.id === layerPrompt?.htmlFor);
      expect(layerInput).toMatchObject({ value: "second prompt", disabled: true });
      expect(checkbox()).toBeNull();
      expect(primary().disabled).toBe(true);
      await act(async () => { primary().click(); keyboard(words(), "Enter", true); });
      expect(posts()).toEqual([]);
      await act(async () => fail(new Error("Second coverage could not be read")));
      const properties = mount.querySelector<HTMLElement>('[data-canvas-slot="properties"]')!;
      expect(properties.querySelector('[role="alert"]')?.textContent).toContain("Second coverage could not be read");
      expect(state().error).toBeNull();
      expect(button(".region-results button", i18n.t("canvasRegion.retry")).disabled).toBe(false);
      expect(primary().disabled).toBe(true);
      await act(async () => { primary().click(); keyboard(words(), "Enter", true); });
      expect(posts()).toEqual([]);
      let finish!: (blob: Blob) => void;
      const retriedMask = new Promise<Blob>((resolve) => { finish = resolve; });
      read.mockImplementation((pid, doc, hash) => hash === "second" ? retriedMask : readMedia(pid, doc, hash));
      const readCount = read.mock.calls.filter(([, , hash]) => hash === "second").length;
      await act(async () => button('[data-canvas-slot="properties"] button', i18n.t("canvasRegion.retry")).click());
      expect(read.mock.calls.filter(([, , hash]) => hash === "second")).toHaveLength(readCount + 1);
      expect(properties.querySelector('[role="alert"]')).toBeNull();
      expect(primary().disabled).toBe(true);
      expect(posts()).toEqual([]);
      await act(async () => finish(secondMask));
      read.mockImplementation(readMedia);
      mount.querySelector<HTMLDetailsElement>(".region-panel")!.open = true;
      expect(checkbox()?.checked).toBe(true);
      await act(async () => checkbox()!.click());
      expect(checkbox()?.checked).toBe(false);
      await settleRun();
      await expectEdit("second prompt", secondMask, false);
      expect(candidate()).toContain("/works/edit-result-2/display");
      await act(async () => button(".region-results button", i18n.t("canvasRegion.previous")).click());
      expect(candidate()).toContain("/works/edit-result-1/display");

      await act(async () => { previous.patchLayer(tabKey, "first", { meta: { prompt: "changed prompt" } }); });
      await settleRun(button(".region-results button", i18n.t("canvasRegion.retry")));
      const repeated = await expectEdit("updated first prompt", firstMask, true);
      expect(candidate()).toContain("/works/edit-result-3/display");
      expect(repeated.area).toEqual(firstRequest.area);
      expect(repeated.options).toEqual(firstRequest.options);
      expect(tab().activeLayerId).toBe("second");

      let releaseFirst!: (blob: Blob) => void;
      const staleMask = new Promise<Blob>((resolve) => { releaseFirst = resolve; });
      read.mockImplementation((pid, doc, hash) => hash === "first" ? staleMask : readMedia(pid, doc, hash));
      await select("first");
      expect(primary().disabled).toBe(true);
      await act(async () => primary().click());
      await select("second");
      await act(async () => releaseFirst(firstMask));
      read.mockImplementation(readMedia);
      expect(posts()).toEqual([]);
      expect(words().value).toBe("second prompt");
      expect(primary().disabled).toBe(false);

      const work = regionApi.work;
      let finishSource!: () => void;
      const delayedSource = new Promise<void>((resolve) => { finishSource = resolve; });
      const workRead = vi.spyOn(regionApi, "work").mockImplementation(async (id) => {
        await delayedSource;
        return work(id);
      });
      await act(async () => primary().click());
      expect(workRead).toHaveBeenCalledWith("source");
      await select("first");
      await act(async () => finishSource());
      workRead.mockRestore();
      expect(posts()).toEqual([]);
      expect(state().error).toMatchObject({ code: "source_changed" });

      await vi.waitFor(() => expect(primary().disabled).toBe(false));
      let releaseCoverageRun!: () => void;
      const stalledCoverageRun = new Promise<void>((resolve) => { releaseCoverageRun = resolve; });
      const coverageRunRead = vi.spyOn(regionApi, "work").mockImplementation(async (id) => {
        await stalledCoverageRun;
        return work(id);
      });
      await act(async () => primary().click());
      expect(coverageRunRead).toHaveBeenCalledWith("source");
      await act(async () => { previous.patchLayer(tabKey, "first", { meta: { width: size.width + 1 } }); });
      expect(tab().activeLayerId).toBe("first");
      await act(async () => releaseCoverageRun());
      coverageRunRead.mockRestore();
      await vi.waitFor(() => expect(state().error).toMatchObject({ code: "source_changed" }));
      expect(posts()).toEqual([]);
      await act(async () => { previous.patchLayer(tabKey, "first", { meta: { width: size.width } }); });

      let releaseRetry!: () => void;
      const stalledRetry = new Promise<void>((resolve) => { releaseRetry = resolve; });
      const retryRead = vi.spyOn(regionApi, "work").mockImplementation(async (id) => {
        await stalledRetry;
        return work(id);
      });
      await act(async () => button(".region-results-line:first-child button", i18n.t("canvasRegion.retry")).click());
      expect(retryRead).toHaveBeenCalledWith("source");
      await act(async () => { previous.patchLayer(tabKey, "C", { opacity: 0.5 }); });
      await act(async () => releaseRetry());
      retryRead.mockRestore();
      await vi.waitFor(() => expect(state().error).toMatchObject({ code: "source_changed" }));
      expect(posts()).toEqual([]);

      for (const id of ["empty", "stale"]) {
        await select(id);
        const code = id === "empty" ? "region_empty_selection" : "source_changed";
        await vi.waitFor(() => expect(mount.textContent).toContain(i18n.t(`canvasRegion.error.${code}`)));
        expect(primary().disabled).toBe(true);
        await act(async () => primary().click());
        expect(posts()).toEqual([]);
      }

      await select("first");
      await vi.waitFor(() => expect(primary().disabled).toBe(false));
      const eye = row("first").closest("li")!.querySelector<HTMLButtonElement>(".cv-icon")!;
      await act(async () => eye.click());
      expect(primary().disabled).toBe(true);
      await act(async () => primary().click());
      expect(posts()).toEqual([]);
      await act(async () => eye.click());

      const otherRasterEye = row("C").closest("li")!.querySelector<HTMLButtonElement>(".cv-icon")!;
      await act(async () => {
        otherRasterEye.click();
        expect(await previous.flush(tabKey)).toBe(true);
      });
      expect(tab().doc.layers.filter((layer) => layer.visible).map((layer) => layer.id)).toEqual(["A"]);
      expect(row("first").getAttribute("aria-pressed")).toBe("true");

      const viewport = mount.querySelector<HTMLElement>(".cv-viewport")!;
      Object.defineProperties(viewport, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      await act(async () => button(".region-rail button", i18n.t("canvasRegion.smart")).click());
      const form = mount.querySelector<HTMLFormElement>(".region-options form")!;
      const objectWords = form.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(objectWords, "boat");
        objectWords.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      expect(text).toHaveBeenCalledWith({ source_work: "source", text: "boat" }, expect.any(AbortSignal));
      expect(tab().activeLayerId).toBeNull();
      expect(tab().selection?.bounds).toEqual(bounds);
      expect(words()).toMatchObject({ value: "general prompt", readOnly: false });
      await vi.waitFor(() => expect(mount.querySelector(".region-selection .region-ants")).not.toBeNull());
      await settleRun();
      await expectEdit("general prompt", mask, false, ["A"]);

      await select("first");
      expect(tab().selection).not.toBeNull();
      expect(tab().doc.inputs?.find((input) => input.id === "first")?.inputVisible).toBe(true);
      expect(words().value).toBe("changed prompt");
      const save = button('section:has(> [data-layer-stack="regionInput"]) button', i18n.t("prompts.style.save"));
      const areaCount = stack("regionInput").length;
      expect(save.disabled).toBe(true);
      await act(async () => save.click());
      expect(stack("regionInput")).toHaveLength(areaCount);
      await select("A");
      await vi.waitFor(() => expect(mount.querySelector(".region-selection .region-ants")).not.toBeNull());
      expect(save.disabled).toBe(false);
      await act(async () => save.click());
      const savedId = tab().activeLayerId!;
      expect(stack("regionInput")).toHaveLength(areaCount + 1);
      expect(await (await previous.layerPixels(tabKey, savedId)).text()).toBe(await mask.text());
      await select("first");
      await act(async () => { expect(keyboard(viewport, "c")).toBe(false); });
      expect(tab().tool).toBe("frame");
      expect(tab().selection).not.toBeNull();
      expect(save.disabled).toBe(true);
      expect(words()).toBeNull();
      expect(primary().textContent).toBe(i18n.t("canvasRegion.verb.extend"));
      expect(mount.querySelector(".region-selection")).toBeNull();
      expect(primary().disabled).toBe(true);
      await act(async () => primary().click());
      expect(posts()).toEqual([]);
      const preset = [...mount.querySelectorAll<HTMLSelectElement>(".region-options select")]
        .find((select) => select.getAttribute("aria-label") === i18n.t("create.form.aspects"))!;
      expect(preset.disabled).toBe(false);
      await act(async () => {
        preset.value = "2:1";
        preset.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => button(".region-options button", i18n.t("canvas.adjustment.apply")).click());
      expect(tab().doc.frame).toMatchObject(expanded);
      await act(async () => button(".region-options button", i18n.t("canvasRegion.reset")).click());
      expect(tab().doc.frame).toBeNull();
      const right = mount.querySelector<HTMLButtonElement>(".region-frame-handle.right")!;
      strokeRect.mockClear();
      await act(async () => { keyboard(right, "ArrowRight"); });
      expect(primary().disabled).toBe(false);
      await vi.waitFor(() => expect(strokeRect.mock.calls.length).toBeGreaterThanOrEqual(2));
      expect(tab().notice).toBeNull();
      await act(async () => useCreate.setState({ prompt: "  live prompt // note  ", extendContext: 1 }));
      await settleRun();
      const [composite, task] = posts();
      expect(posts()).toHaveLength(2);
      expect(composite[0]).toMatch(/\/inputs$/);
      expect(await (composite[1]!.body as Blob).text()).toBe(await full.text());
      expect(task[0]).toMatch(/\/tasks$/);
      expect(JSON.parse(task[1]!.body as string)).toMatchObject({ ...expanded, operation: "extend", prompt: "live prompt", extend: { right: 1 }, extend_context: 1, source: { preserve_alpha: true } });
      expect(state().staged).toContainEqual(expect.objectContaining({ id: "result", status: "accepted" }));
      // The newest result is selected on completion, not a previous attempt.
      expect(mount.querySelector(".region-candidate img")?.getAttribute("src")).toContain("/works/result/display");
      expect(tab().doc.layers.some(layer => layer.meta.regionWork === "result")).toBe(false);
      expect(mount.querySelector(".region-thumb")?.getAttribute("src")).toContain("/works/result/");
      await act(async () => button(".region-results button", i18n.t("canvasRegion.accept")).click());
      await vi.waitFor(() => expect(tab().doc).toMatchObject(expanded));
      expect(mount.querySelector(".region-candidate")).toBeNull();
      expect(tab().doc.layers).toContainEqual(expect.objectContaining({ meta: expect.objectContaining({ regionWork: "result" }) }));
      expect(state().error).toBeNull();
      expect(tab().notice).toBeNull();

      await select("A");
      const dataTransfer = {
        types: ["application/x-art-canvas-layer"], setData: vi.fn(), getData: () => "A", effectAllowed: "", dropEffect: "",
      };
      const drag = (id: string, type: string) => {
        const event = new MouseEvent(type, { clientY: 1, bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        return row(id).closest("li")!.dispatchEvent(event);
      };
      const before = tab().descriptor.stack.map((node) => node.name);
      await act(async () => { drag("A", "dragstart"); });
      await act(async () => { expect(drag("first", "dragover")).toBe(true); });
      expect(mount.querySelector(".cv-layer-insertion")).toBeNull();
      await act(async () => { expect(drag("first", "drop")).toBe(true); });
      expect(tab().descriptor.stack.map((node) => node.name)).toEqual(before);
      const down = button(".cv-pane-heading button", i18n.t("canvas.down"));
      down.focus();
      expect(document.activeElement).toBe(down);
      expect(down.disabled).toBe(false);
      await act(async () => { down.dispatchEvent(new MouseEvent("click", { detail: 0, bubbles: true })); });
      expect(stack("raster").filter((id) => id === "A" || id === "C")).toEqual(["C", "A"]);
      expect(tab().descriptor.stack.filter((node) => ["first", "A", "C"].includes(node.name)).map((node) => node.name))
        .toEqual(["first", "C", "A"]);
      expect(down.disabled).toBe(true);
      await act(async () => { expect(await previous.flush(tabKey)).toBe(true); });
    } finally {
      releaseSave();
      await act(async () => root.unmount());
      useCreate.setState({ prompt, extendContext });
      useCanvas.setState(previous, true);
      useKept.setState({ aspects });
      mount.remove();
    }
  });

  it("uses the service band formula, with independent per-document settings and defaults", () => {
    expect(DEFAULT_AREA).toEqual({ expansion: 4, blend: 25, softness: 0, context: "auto", each_area: false });
    expect(band(DEFAULT_AREA)).toBe(29);
    const changed = { ...DEFAULT_AREA, expansion: 7, blend: 15, softness: 10, context: "whole" as const };
    expect(band(changed)).toBe(45);
    const { patch } = useRegion.getState();
    patch("one", { draft: { ...initialState.draft, area: changed } });
    patch("two", { draft: initialState.draft });
    patch("one", { draft: { ...initialState.draft, area: { ...DEFAULT_AREA } } });
    expect(useRegion.getState().documents.one.draft.area).toEqual(useRegion.getState().documents.two.draft.area);
  });

  it.each([false, true])("sends composer priority first=%s for edits and extensions", async (first) => {
    drawing();
    const fetch = serve();
    const edit = await prepareRun(host(), "edit", options, DEFAULT_AREA, null, false, signal());
    await regionApi.launch({ ...edit, first }, signal());
    const frame = frameBounds(size, { left: 2, right: 1, top: 0, bottom: 2 });
    const extend = await prepareRun(host(), "extend", options, DEFAULT_AREA, frame, false, signal());
    await regionApi.launch({ ...extend, first }, signal());
    const body = (path: string) => JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith(path))![1]!.body as string);
    expect(body("/region/edit").first).toBe(first);
    expect(body("/tasks").first).toBe(first ? true : undefined);
  });

  it("rejects malformed edit tickets before confirming an untracked submission", async () => {
    drawing();
    const fetch = serve();
    const edit = await prepareRun(host(), "edit", options, DEFAULT_AREA, null, false, signal());
    for (const answer of [{}, { job_id: " " }, { job_id: 123 }]) {
      fetch.mockResolvedValueOnce(Response.json({ id: "mask-id", ...size }))
        .mockResolvedValueOnce(Response.json(answer, { status: 202 }));
      await expect(regionApi.launch(edit, signal())).rejects.toMatchObject({ code: "result_invalid" });
    }
  });

  it("rejects malformed extension tasks even without a source head", async () => {
    drawing();
    const fetch = serve();
    const frame = frameBounds(size, { left: 2, right: 1, top: 0, bottom: 2 });
    const extend = await prepareRun(host(), "extend", options, DEFAULT_AREA, frame, false, signal());
    for (const answer of [
      { id: "", units: [{ job_id: "job" }] }, { id: "task" }, { id: "task", units: [] },
      { id: "task", units: [null] }, { id: "task", units: [{ job_id: " " }] },
      { id: "task", units: [{ job_id: "job" }, { job_id: "job" }] },
    ]) {
      fetch.mockResolvedValueOnce(Response.json(answer));
      await expect(regionApi.launch(extend, signal())).rejects.toMatchObject({ code: "result_invalid" });
    }
  });

  it("uploads an opaque grayscale selection and sends the exact edit body", async () => {
    drawing();
    const fetch = serve();
    const run = await prepareRun(host(), "edit", options, { ...DEFAULT_AREA, context: "selection_bounds", each_area: true }, null, false, signal());
    expect(run).toMatchObject({ kind: "region", bounds, area: { each_area: false } });
    expect(await regionApi.launch(run, signal())).toEqual(ticket);
    const [, input] = fetch.mock.calls.find(([url]) => url.endsWith("/inputs"))!;
    expect(new Headers(input!.headers).get("Content-Type")).toBe("image/png");
    expect(await (input!.body as Blob).text()).toBe(await mask.text());
    const [, edit] = fetch.mock.calls.find(([url]) => url.endsWith("/region/edit"))!;
    expect(JSON.parse(edit!.body as string)).toEqual({
      source_work: "source", mask_input: "mask-id", pid: "project", operation: "edit", options,
      area: { ...DEFAULT_AREA, context: "selection_bounds" },
    });
  });

  it("submits a captured layered composite with the exact selected mask and remembers the stamp without its pixels", async () => {
    drawing();
    const fetch = serve();
    const composite = raster([10, 20, 30, 40, 50, 60]);
    const stamp = { ...compositeStamp };
    const base = host({ captureComposite: vi.fn(async () => ({ png: composite, stamp })) });
    base.doc = { ...base.doc, layers: [sourceLayer, { ...sourceLayer, id: "above", opacity: 0.5 }] };
    const run = await prepareRun(base, "edit", options, DEFAULT_AREA, null, false, signal());
    expect(run).toMatchObject({ source_work: "source", composite, compositeStamp, bounds });
    expect(base.layerPixels).not.toHaveBeenCalled();
    expect(await regionApi.launch(run, signal())).toEqual(ticket);
    const uploads = fetch.mock.calls.filter(([url]) => url.endsWith("/inputs"));
    expect(await (uploads[0][1]?.body as Blob).text()).toBe(await mask.text());
    expect(uploads[1][1]?.body).toBe(composite);
    const edit = fetch.mock.calls.find(([url]) => url.endsWith("/region/edit"));
    expect(JSON.parse(edit?.[1]?.body as string)).toMatchObject({ source_work: "source", mask_input: "mask-id", source_input: "composite-id" });
    const remembered = rememberRun(run);
    stamp.generation++;
    expect(remembered).toMatchObject({ compositeStamp, bounds });
    expect(remembered).not.toHaveProperty("composite");
    const liveMask = rememberRun(run, { layerId: "above", incarnation: stamp.incarnation });
    expect(liveMask).toMatchObject({ compositeStamp, layerMask: { layerId: "above" } });
    expect(liveMask).not.toHaveProperty("mask");
    expect(liveMask).not.toHaveProperty("composite");
    if (!("mask" in remembered)) throw new Error("A drawn mask should survive history");
    fetch.mockClear();
    await expect(regionApi.launch(remembered, signal())).rejects.toMatchObject({ code: "source_changed" });
    expect(fetch).not.toHaveBeenCalled();
    const replay = await captureRegionSource(base, signal());
    expect(replay.compositeStamp.generation).toBe(8);
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/display"))).toBe(false);
  });

  it("checks lineage and decoded geometry and rejects cancellation during mask preparation", async () => {
    drawing();
    const capture = vi.fn(async () => ({ png: full, stamp: compositeStamp }));
    const base = host({ captureComposite: capture });
    serve({}, { source: { ...size, id: "unrelated" } });
    await expect(captureRegionSource(base, signal())).rejects.toMatchObject({ code: "source_changed" });
    serve({}, { source: { ...size, height: 9, id: "source" } });
    await expect(captureRegionSource(base, signal())).rejects.toMatchObject({ code: "region_size_mismatch" });
    expect(capture).not.toHaveBeenCalled();
    const fetch = serve();
    capture.mockResolvedValueOnce({ png: raster([9], { width: 1, height: 1 }), stamp: compositeStamp });
    await expect(captureRegionSource(base, signal())).rejects.toMatchObject({ code: "region_size_mismatch" });
    const controller = new AbortController();
    const readMask = async () => {
      controller.abort();
      return new Uint8Array(size.width * size.height).fill(255);
    };
    await expect(prepareRun(base, "edit", options, DEFAULT_AREA, null, false, controller.signal, readMask))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetch.mock.calls.every(([url]) => url.endsWith("/works/source"))).toBe(true);
  });

  it("distinguishes a deliberate whole-image edit, an empty mask and a changed source", async () => {
    drawing();
    serve();
    expect(defaultOperation("object", "", false)).toBe("remove");
    expect(defaultOperation("empty", "blue", false)).toBe("fill");
    expect(defaultOperation("area", "blue", false)).toBe("edit");
    expect(defaultOperation("whole", "blue", false)).toBe("edit");
    const noSelection = host({ selection: null });
    await expect(prepareRun(noSelection, "edit", options, DEFAULT_AREA, null, false, signal())).rejects.toMatchObject({ code: "region_empty_selection" });
    const run = await prepareRun(noSelection, "edit", options, { ...DEFAULT_AREA, context: "whole" }, null, true, signal());
    expect(run.bounds).toEqual({ x: 0, y: 0, ...size });
    expect(run.kind === "region" && await run.mask.text()).toBe(await raster([255, 255, 255, 255, 255, 255]).text());
    const empty = host({ selection: { mask: raster([0, 0, 0, 0, 0, 0]), bounds, areas: 0 } });
    await expect(prepareRun(empty, "edit", options, DEFAULT_AREA, null, true, signal())).rejects.toMatchObject({ code: "region_empty_selection" });
    const changed = host({ layerPixels: vi.fn(async () => mask) });
    await expect(prepareRun(changed, "edit", options, DEFAULT_AREA, null, false, signal())).rejects.toMatchObject({ code: "source_changed" });
  });

  it("snaps the full outpaint dimension, not the dragged margin", () => {
    const source = { width: 1000, height: 640 };
    const grid = { min_side: 256, max_side: 2048, multiple: 64, max_pixels: 840_000 };
    const margins = { left: 0, right: 8, top: 0, bottom: 0 };
    const nudged = moveFrameEdge(source, margins, "left", grid, { nudge: 1 });
    expect(nudged).toEqual({ ...margins, left: 16 });
    expect(moveFrameEdge(source, margins, "left", grid, { drag: 25 })).toEqual(nudged);
    expect(frameBounds(source, nudged).width).toBe(1024);
    expect(moveFrameEdge(source, nudged, "left", grid, { nudge: -1 })).toEqual(margins);
    expect(moveFrameEdge(source, nudged, "left", grid, { drag: -40 })).toEqual(margins);
    const larger = moveFrameEdge(source, nudged, "left", grid, { nudge: 1 });
    expect(frameBounds(source, larger).width).toBe(1088);
    expect(moveFrameEdge(source, larger, "left", grid, { nudge: -1 })).toEqual(nudged);
    const capped = moveFrameEdge(source, nudged, "left", grid, { drag: 2000 });
    expect(frameBounds(source, capped).width).toBe(1280);
  });

  it("uses the true extend recipe, the source as parent, and a single resize insertion", async () => {
    drawing();
    const fetch = serve({ source: full, result: raster(Array<number>(24).fill(255), { width: 6, height: 4 }) });
    const base = host();
    const extend = { left: 2, right: 1, top: 0, bottom: 2 };
    const frame = frameBounds(size, extend);
    const run = await prepareRun(base, "extend", options, DEFAULT_AREA, frame, false, signal());
    expect(await regionApi.launch(run, signal())).toEqual({ jobs: ["extend-job"], task: "task" });
    const [, request] = fetch.mock.calls.find(([url]) => url.endsWith("/tasks"))!;
    expect(JSON.parse(request!.body as string)).toEqual({
      model: "m", operation: "extend", prompt: "blue", extend, source: { work: "source" }, project: "project",
    });
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/inputs"))).toBe(false);
    await expect(insertResult(base, { ...staged, run: rememberRun(run) }, "Outpaint", true, signal(), () => base)).resolves.toBe("added");
    expect(base.addLayer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ visible: false, workId: "result", x: 0, y: 0, meta: expect.objectContaining({ sourceWork: "source" }) }),
      { above: "base", resize: { width: 6, height: 4, offsetX: 2, offsetY: 0 } },
    );
    expect(base.setFrame).not.toHaveBeenCalled();
  });

  it("extends a layered RGBA canvas and hands the unchanged capture stamp and new anchor to acceptance", async () => {
    drawing();
    const sourceSize = { width: 640, height: 480 };
    const targetSize = { width: 832, height: 512 };
    const stamp = { ...sourceSize, incarnation: "layered-canvas", generation: 5 };
    const composite = raster([], sourceSize);
    const result = raster([], targetSize);
    const recipe = { source: { input: "mask-id", of: "source", preserve_alpha: true } };
    const fetch = serve({ result }, {
      source: { ...size, id: "source" },
      result: { ...targetSize, id: "result", parent: { work: "source" }, recipe },
    });
    const acceptComposite = vi.fn<NonNullable<Host["acceptComposite"]>>()
      .mockRejectedValueOnce(new ApiError("canvas_stale_action", "")).mockResolvedValue("result-group");
    const base = host({ captureComposite: vi.fn(async () => ({ png: composite, stamp })), acceptComposite, selection: null });
    base.doc = { ...base.doc, ...sourceSize, layers: [sourceLayer, { ...sourceLayer, id: "edited" }] };
    const extend = { left: 64, top: 32, right: 128, bottom: 0 };
    const frame = frameBounds(sourceSize, extend);
    const run = await prepareRun(base, "extend", options, DEFAULT_AREA, frame, false, signal());

    expect(await regionApi.launch(run, signal())).toEqual({ jobs: ["extend-job"], task: "task" });
    const posts = fetch.mock.calls.filter(([, request]) => request?.method === "POST");
    expect(posts.map(([url]) => new URL(url, "http://localhost").pathname)).toEqual(["/inputs", "/tasks"]);
    expect(posts[0][1]?.body).toBe(composite);
    expect(JSON.parse(posts[1][1]?.body as string)).toEqual({
      ...targetSize, model: "m", operation: "extend", prompt: "blue", extend, ...recipe, project: "project",
    });

    const remembered = rememberRun(run);
    expect(remembered).not.toHaveProperty("composite");
    expect(remembered.compositeStamp).toEqual(stamp);
    const item = { ...staged, size: sourceSize, bounds: frame, run: remembered };
    const active = signal();
    await expect(insertResult(base, item, "Outpaint", false, active, () => base)).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(base.addLayer).not.toHaveBeenCalled();
    await expect(insertResult(base, item, "Outpaint", false, active, () => base)).resolves.toBe("result-group");
    expect(acceptComposite).toHaveBeenLastCalledWith(stamp, expect.objectContaining({ workId: "result" }), active,
      { resize: { ...targetSize, offsetX: 64, offsetY: 32 } });
  });
});

describe("Smart Select", () => {
  it("defers Smart Select on builds that serve the SPA without a Vision route", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("<!doctype html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    })).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const status = { backend: "fixture", points: true, text: true, background: false, depth: false };
    fetch.mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(Response.json({ points: true }));
    vi.stubGlobal("fetch", fetch);
    await expect(vision.status(signal())).rejects.toMatchObject({ code: "vision_not_registered" });
    await expect(vision.status(signal())).rejects.toMatchObject({ code: "vision_not_registered" });
    await expect(vision.status(signal())).resolves.toEqual(status);
    await expect(vision.status(signal())).rejects.toMatchObject({ code: "result_invalid" });
  });

  it("requires a deliberate whole-image choice after a miss and leaves result buttons in the Tab order", async () => {
    drawing();
    const fetch = serve();
    vi.spyOn(art, "models").mockResolvedValue([model]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: true, background: false, depth: false });
    const text = vi.spyOn(vision, "text").mockResolvedValue({ ...size, masks: [], union_input_id: null });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const base = host({ selection: null, tool: "smart", toViewport: (point) => point });
    const key = JSON.stringify([base.doc.pid, base.doc.id, base.doc.sourceWork]);
    useRegion.getState().patch(key, { draft: { ...initialState.draft, model: model.id, words: "blue" } });
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount.appendChild(document.createElement("div")));
    base.viewport.setAttribute("data-key-area", "canvas");
    base.viewport.tabIndex = 0;
    mount.appendChild(base.viewport);
    const slots = {
      viewport: base.viewport.appendChild(document.createElement("div")),
      rail: mount.appendChild(document.createElement("div")),
      options: mount.appendChild(document.createElement("div")),
      properties: mount.appendChild(document.createElement("div")),
      results: mount.appendChild(document.createElement("div")),
    };
    try {
      await act(async () => { root.render(createElement(RegionTools, { host: base, slots })); });
      const words = slots.options.querySelector("input")!;
      const hint = document.getElementById(words.getAttribute("aria-describedby")!);
      expect(hint?.textContent).toContain(i18n.t("canvasRegion.findHint"));
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(words, "я".repeat(257));
        words.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(words.getAttribute("aria-invalid")).toBe("true");
      expect(hint?.textContent).toContain(i18n.t("canvasRegion.findTooLong"));
      await act(async () => {
        slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(text).not.toHaveBeenCalled();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(words, "boat");
        words.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(text).toHaveBeenCalledWith({ source_work: "source", text: "boat" }, expect.any(AbortSignal));
      expect(base.setSelection).not.toHaveBeenCalled();
      expect(document.querySelector<HTMLButtonElement>(".region-primary")?.disabled).toBe(true);
      const run = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
      await act(async () => { document.querySelector(".region-words")!.dispatchEvent(run); });
      expect(fetch.mock.calls.some(([url]) => url.endsWith("/inputs") || url.endsWith("/region/edit"))).toBe(false);
      const whole = document.querySelector<HTMLButtonElement>(".region-reason + button")!;
      await act(async () => { whole.click(); });
      expect(document.querySelector<HTMLButtonElement>(".region-primary")?.disabled).toBe(false);

      const withSelection = { ...base, tool: "rect", selection: { mask, bounds, areas: 1 } };
      await act(async () => { root.render(createElement(RegionTools, { host: withSelection, slots })); });
      const tab = () => new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      // A bare selection must not cover the prompt with an empty result toolbar.
      expect(slots.results.childElementCount).toBe(0);
      expect(slots.properties.querySelector(".region-open-review")).toBeNull();
      expect(fetch.mock.calls.some(([url]) => url.includes("/region/review"))).toBe(false);
      const panel = slots.properties.querySelector<HTMLElement>(".region-panel summary")!;
      panel.focus();
      expect(panel.dispatchEvent(tab())).toBe(true);
      expect(document.activeElement).toBe(panel);
      base.viewport.focus();
      expect(base.viewport.dispatchEvent(tab())).toBe(false);
      expect(document.activeElement).toBe(document.querySelector(".region-words"));

      slots.results.classList.add("cv-results-docked");
      await act(async () => { root.render(createElement(RegionTools, { host: { ...withSelection }, slots })); });
      const dockButton = (node: HTMLElement) => node.querySelector<HTMLButtonElement>("[data-region-dock]")!;
      expect(slots.results.querySelector(".region-words")).not.toBeNull();
      expect(slots.viewport.querySelector(".region-words")).toBeNull();
      await act(async () => { dockButton(slots.results).click(); });
      const bar = document.body.querySelector<HTMLElement>(':scope > .region-bar[data-docked="false"]')!;
      expect(bar.parentElement).toBe(document.body);
      expect(document.activeElement).toBe(dockButton(bar));
      expect(slots.viewport.querySelector(".region-bar")).toBeNull();
      expect(slots.results.childElementCount).toBe(0);
      const handle = bar.querySelector<HTMLButtonElement>(".region-grip")!;
      handle.setPointerCapture = vi.fn();
      Object.defineProperties(bar, { offsetWidth: { value: 400 }, offsetHeight: { value: 80 } });
      const previousZoom = document.documentElement.style.zoom;
      const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
      const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
      try {
        document.documentElement.style.zoom = "1.25";
        window.dispatchEvent(new Event("resize"));
        expect(bar.style.transform).toBe("translate(312px, 622px)");
        const pointer = (type: string, x: number, y: number) => handle.dispatchEvent(
          new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: y }));
        await act(async () => { pointer("pointerdown", 420, 800); pointer("pointermove", 545, 675); });
        expect(bar.style.transform).toBe("translate(412px, 522px)");
        await act(async () => { pointer("pointermove", 1300, 0); pointer("pointerup", 1300, 0); });
        expect(bar.style.transform).toBe("translate(618px, 6px)");
        width.mockReturnValue(640);
        height.mockReturnValue(450);
        window.dispatchEvent(new Event("resize"));
        expect(bar.style.transform).toBe("translate(106px, 6px)");
        await act(async () => { handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
        expect(bar.style.transform).toBe("translate(94px, 6px)");
      } finally {
        width.mockRestore();
        height.mockRestore();
        document.documentElement.style.zoom = previousZoom;
      }
      await act(async () => { dockButton(bar).click(); });
      expect(bar.isConnected).toBe(false);
      expect(document.activeElement).toBe(dockButton(slots.results));
      expect(slots.results.querySelector(".region-words")).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      mount.remove();
    }
  });

  it("counts four-connected components and bounds for every 3 × 3 mask", () => {
    for (let bits = 0; bits < 512; bits++) {
      const mask = Uint8Array.from({ length: 9 }, (_, i) => (bits >> i) & 1);
      const indices = [...mask.keys()].filter(i => mask[i]);
      const pending = new Set(indices);
      let areas = 0;
      const visit = (i: number) => {
        if (!pending.delete(i)) return;
        if (i % 3 > 0) visit(i - 1);
        if (i % 3 < 2) visit(i + 1);
        visit(i - 3); visit(i + 3);
      };
      for (const i of pending) { areas++; visit(i); }
      const xs = indices.map(i => i % 3);
      const ys = indices.map(i => Math.floor(i / 3));
      const x = Math.min(...xs), y = Math.min(...ys);
      expect(summarizeMask(mask, { width: 3, height: 3 })).toEqual(bits ? {
        areas, bounds: { x, y, width: Math.max(...xs) - x + 1, height: Math.max(...ys) - y + 1 },
      } : null);
    }
  });

  it("clamps the stored region bar offset so one arrow step moves it off the edge", () => {
    const view = { width: 375, height: 600 };
    const bar = { width: 300, height: 120 };
    const start = { x: 400, y: 100, width: 520, height: 380 };
    const place = (x: number, y: number) => regionBarPosition({ width: 1268, height: 708 }, { width: 500, height: 100 }, { x, y }, start);
    expect(place(0, 0)).toMatchObject({ left: 410, top: 368 });
    expect(place(-999, -999)).toMatchObject({ left: 0, top: 0 });
    expect(place(999, 999)).toMatchObject({ left: 768, top: 608 });
    const edge = regionBarPosition(view, bar, { x: 9999, y: -9999 });
    expect(edge).toMatchObject({ left: 75, top: 0 });
    expect(regionBarPosition(view, bar, { x: edge.offset.x - 12, y: edge.offset.y + 12 }))
      .toMatchObject({ left: 63, top: 12 });
    expect(regionBarPosition(bar, view, edge.offset)).toEqual({ left: 0, top: 0, offset: { x: 0, y: 0 } });
  });

  it("keeps at most one hover in flight, one pending, and suppresses superseded results", async () => {
    const queue = hoverRequests();
    const show = vi.fn();
    const fail = vi.fn();
    let finish!: (mask: Blob | null) => void;
    const initial = queue.run(() => new Promise(resolve => { finish = resolve; }), show, fail);
    const pick = vi.fn(async () => mask);
    void queue.run(pick, show, fail);
    void queue.run(pick, show, fail);
    expect(pick).not.toHaveBeenCalled();
    finish(null);
    await initial;
    expect(pick).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledExactlyOnceWith(mask);
    const pending = queue.run(pick, show, fail);
    queue.cancel();
    await pending;
    expect(show).toHaveBeenCalledTimes(1);
    expect(fail).not.toHaveBeenCalled();
  });

  it("drops stale hover responses immediately, coalesces one pixel and aborts on exit", async () => {
    vi.useFakeTimers();
    try {
      const queue = hoverRequests();
      const show = vi.fn();
      const fail = vi.fn();
      const first = { x: 1, y: 0 };
      const second = { x: 2, y: 0 };
      let resolve!: (value: Blob | null) => void;
      const pending = vi.fn((signal: AbortSignal) => new Promise<Blob | null>(done => {
        signal.throwIfAborted();
        resolve = done;
      }));
      const next = vi.fn(async () => mask);
      queue.schedule(first, pending, show, fail);
      await vi.advanceTimersByTimeAsync(70);
      queue.schedule({ ...first }, pending, show, fail);
      await vi.advanceTimersByTimeAsync(30);
      expect(pending).toHaveBeenCalledTimes(1);
      queue.schedule(second, next, show, fail);
      expect(show).toHaveBeenLastCalledWith(null);
      resolve(mask);
      await vi.advanceTimersByTimeAsync(99);
      expect(show).not.toHaveBeenCalledWith(mask);
      await vi.advanceTimersByTimeAsync(1);
      expect(show).toHaveBeenLastCalledWith(mask);
      queue.schedule(second, next, show, fail);
      await vi.advanceTimersByTimeAsync(100);
      expect(next).toHaveBeenCalledTimes(1);
      queue.schedule(first, pending, show, fail);
      expect(show).toHaveBeenLastCalledWith(null);
      await vi.advanceTimersByTimeAsync(100);
      queue.cancel();
      expect(pending.mock.calls[1][0].aborted).toBe(true);
      resolve(mask);
      await vi.advanceTimersByTimeAsync(1);
      expect(show).toHaveBeenLastCalledWith(null);
      expect(fail).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares a single decode and paints a translucent interior with a solid edge", async () => {
    drawing();
    const sample = raster([255, 0, 255, 0, 0, 0]);
    const decoded = maskCoverage(sample, size);
    expect(maskCoverage(sample, size)).toBe(decoded);
    expect(Array.from(await decoded)).toEqual([255, 0, 255, 0, 0, 0]);
    const cover = new Uint8Array(49).fill(255);
    const rgba = new Uint8ClampedArray(49 * 4);
    cover[0] = 0;
    maskAlpha(cover, 7, rgba);
    expect(rgba[3]).toBe(0);
    expect(rgba[7]).toBe(255);
    expect(rgba[24 * 4 + 3]).toBe(100);
  });

  it("blocks Run during a committed ask, clears only the current miss, and previews without counting areas", async () => {
    drawing();
    const fetch = serve();
    const result = { ...size, union_input_id: "union", masks: [0, 2].map((x) => ({
      input_id: `instance-${x}`, bounds: { x, y: 0, width: 1, height: 1 },
    })) };
    const miss = { ...size, union_input_id: null, masks: [] };
    const union = raster([255, 0, 255, 0, 0, 0]);
    vi.spyOn(art, "models").mockResolvedValue([model]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, preview: true, text: false, background: false, depth: false });
    const preview = vi.spyOn(vision, "preview").mockResolvedValue(union);
    vi.spyOn(vision, "input").mockResolvedValue(union);
    const select = vi.spyOn(vision, "select").mockResolvedValue(result);
    vi.spyOn(documentApi, "media").mockResolvedValue(full);
    vi.spyOn(documentApi, "get").mockImplementation(async (pid, id) => ({
      pid, id, head: "root", active: "root", revision: 1, steps: [], points: [],
      document: { ...size, merged: { hash: "base" }, work_ids: ["source"], stack: [{
        kind: "layer", name: id, x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "base" },
      }] },
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const previous = useCanvas.getState();
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    try {
      useCanvas.setState({ tools: new Set(documentTools) });
      await previous.openProject("project", "other");
      const other = useCanvas.getState().active!;
      const otherSelection = { mask, bounds, areas: 1 };
      previous.changeView(other, { selection: otherSelection });
      await previous.openProject("project", "tab");
      const tab = useCanvas.getState().active!;
      previous.changeView(tab, { tool: "smart" });
      useRegion.getState().patch(JSON.stringify(["project", "tab", "source"]), {
        draft: { ...initialState.draft, model: model.id, words: "blue" },
      });
      await act(async () => root.render(createElement(CanvasSession)));
      const viewport = mount.querySelector<HTMLDivElement>(".cv-viewport")!;
      const primary = () => document.querySelector<HTMLButtonElement>(".region-primary")!;
      const selection = () => useCanvas.getState().tabs[tab].selection;
      const attemptRun = () => {
        primary().click();
        const prompt = document.querySelector(".region-words")!;
        for (const ctrlKey of [true, false]) {
          prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true, cancelable: true }));
        }
      };
      let measuring = false;
      Object.defineProperties(viewport, {
        clientWidth: { get: () => measuring ? size.width : 0 },
        clientHeight: { get: () => measuring ? size.height : 0 },
      });
      vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, size.width, size.height));
      Object.assign(viewport, { setPointerCapture: vi.fn() });
      const pointer = (type: string, x: number, altKey = false) => {
        measuring = true;
        try {
          viewport.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, altKey, bubbles: true }));
        } finally {
          measuring = false;
        }
      };
      const clickCanvas = (x: number, altKey = false) => { pointer("pointerdown", x, altKey); pointer("pointerup", x, altKey); };

      const areaQueue = vi.fn();
      vi.stubGlobal("Uint32Array", new Proxy(Uint32Array, {
        construct(target, args) {
          if (args[0] === size.width * size.height) areaQueue();
          return Reflect.construct(target, args);
        },
      }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        pointer("pointermove", 1);
        await vi.advanceTimersByTimeAsync(140);
      });
      vi.useRealTimers();
      expect(viewport.querySelector(".region-ghost .region-ants")).not.toBeNull();
      await act(async () => { pointer("pointermove", 0); });
      expect(viewport.querySelector(".region-ghost")).toBeNull();
      await act(async () => { pointer("pointerleave", 0); });
      expect(preview).toHaveBeenCalledTimes(1);
      expect(select).not.toHaveBeenCalled();
      expect(vision.input).not.toHaveBeenCalled();
      expect(areaQueue).not.toHaveBeenCalled();
      expect(selection()).toBeNull();

      await act(async () => clickCanvas(0));
      expect(selection()).toMatchObject({ mask: union, areas: 2 });
      expect(areaQueue).not.toHaveBeenCalled();
      expect(viewport.querySelectorAll(".region-instance")).toHaveLength(2);
      expect(primary().disabled).toBe(false);

      const modeButtons = () => mount.querySelectorAll<HTMLButtonElement>(".region-smart-modes button");
      await act(async () => modeButtons()[2].click());
      expect(modeButtons()[2].getAttribute("aria-pressed")).toBe("true");
      let finish!: (answer: VisionResult) => void;
      select.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      await act(async () => { clickCanvas(2); attemptRun(); });
      expect(select.mock.lastCall?.[0].points).toEqual([
        { x: 0, y: 0, label: "positive" }, { x: 2, y: 0, label: "negative" },
      ]);
      expect(primary().disabled).toBe(true);
      expect(selection()?.mask).toBe(union);
      expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toEqual([]);
      await act(async () => finish(miss));
      expect(selection()).toBeNull();
      expect(viewport.querySelector(".region-selection, .region-instance")).toBeNull();
      expect(primary().disabled).toBe(true);
      await act(async () => { attemptRun(); clickCanvas(2, true); });
      expect(select).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toEqual([]);

      await act(async () => clickCanvas(0));
      expect(modeButtons()[0].getAttribute("aria-pressed")).toBe("true");
      expect(modeButtons()[2].getAttribute("aria-pressed")).toBe("false");
      select.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      await act(async () => clickCanvas(2));
      const oldRequest = select.mock.lastCall![1];
      await act(async () => { previous.focus(other); finish(miss); });
      expect(oldRequest.aborted).toBe(true);
      expect(selection()?.mask).toBe(union);
      expect(useCanvas.getState().tabs[other].selection).toBe(otherSelection);
    } finally {
      await act(async () => root.unmount());
      useCanvas.setState(previous, true);
      mount.remove();
    }
  });

  it("selects on an edited canvas by sending the composite as source_input for clicks and words", async () => {
    drawing();
    const fetch = serve();
    vi.spyOn(art, "models").mockResolvedValue([model]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: true, background: false, depth: false });
    const text = vi.spyOn(vision, "text").mockResolvedValue({ ...size, masks: [], union_input_id: null });
    const select = vi.spyOn(vision, "select").mockResolvedValue({ ...size, masks: [], union_input_id: null });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const composite = raster([1, 2, 3, 4, 5, 6]);
    const stamp = { ...size, incarnation: "tab-incarnation", generation: 4 };
    const edited = host({
      selection: null, tool: "smart", toViewport: (point) => point, toDocument: (x, y) => ({ x, y }),
      captureComposite: vi.fn(async () => ({ png: composite, stamp })),
      doc: {
        ...size, pid: "project", id: "tab", name: "picture", sourceWork: "source", frame: null,
        layers: [sourceLayer, { ...sourceLayer, id: "ink", name: "ink" }],
      },
    });
    Object.assign(edited.viewport, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => false });
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount.appendChild(document.createElement("div")));
    edited.viewport.setAttribute("data-key-area", "canvas");
    mount.appendChild(edited.viewport);
    const slots = {
      viewport: edited.viewport.appendChild(document.createElement("div")),
      rail: mount.appendChild(document.createElement("div")),
      options: mount.appendChild(document.createElement("div")),
      properties: mount.appendChild(document.createElement("div")),
      results: mount.appendChild(document.createElement("div")),
    };
    try {
      await act(async () => { root.render(createElement(RegionTools, { host: edited, slots })); });
      await vi.waitFor(() => expect(slots.options.textContent).not.toContain(i18n.t("canvasRegion.checkingSource")));
      expect(fetch.mock.calls.some(([url, init]) => String(url).endsWith("/inputs") && init?.method === "POST")).toBe(true);
      expect(await (fetch.mock.calls.find(([url]) => String(url).endsWith("/inputs"))![1]!.body as Blob).text()).toBe(await composite.text());
      await act(async () => {
        edited.viewport.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, clientX: 1, clientY: 0, bubbles: true }));
        edited.viewport.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, button: 0, clientX: 1, clientY: 0, bubbles: true }));
      });
      expect(select).toHaveBeenCalledWith(
        { source_work: "source", source_input: "mask-id", points: [{ x: 1, y: 0, label: "positive" }] },
        expect.any(AbortSignal),
      );
      const words = slots.options.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(words, "boat");
        words.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      expect(text).toHaveBeenCalledWith({ source_work: "source", source_input: "mask-id", text: "boat" }, expect.any(AbortSignal));
    } finally {
      await act(async () => { root.unmount(); });
      mount.remove();
    }
  });

  it("replaces clicks, accumulates positive and negative points, and sends a dragged box as its own ask", () => {
    const first = smartPrompt("source", null, { x: 0, y: 1 }, false, false);
    const added = smartPrompt("source", first, { x: 1, y: 1 }, true, false);
    const excluded = smartPrompt("source", added, { x: 0, y: 1 }, false, true);
    expect(excluded.points).toEqual([{ x: 1, y: 1, label: "positive" }, { x: 0, y: 1, label: "negative" }]);
    expect(smartPrompt("source", excluded, { x: 2, y: 0 }, false, false).points).toEqual([{ x: 2, y: 0, label: "positive" }]);
    const box = boxBetween({ x: 2, y: 1 }, { x: 1, y: 0 });
    expect(smartPrompt("source", excluded, box, false, false, box)).toEqual({ source_work: "source", box: { x: 1, y: 0, width: 2, height: 2 } });
    expect(() => smartPrompt("other", first, { x: 0, y: 0 }, false, true)).toThrow(ApiError);
  });

  it("ignores stale point results and failures and does not fetch a mask for a null union", async () => {
    drawing();
    const result = { ...size, masks: [{ input_id: "instance", bounds }], union_input_id: "union" };
    const port: VisionPort = {
      status: vi.fn(), text: vi.fn(), depth: vi.fn(), input: vi.fn(async () => mask), select: vi.fn(),
    };
    let finish!: (value: typeof result) => void;
    vi.mocked(port.select).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ ...size, masks: [], union_input_id: null });
    const requests = visionRequests();
    const show = vi.fn(), error = vi.fn();
    const select = async (signal: AbortSignal) => registeredMask(port, await port.select({ source_work: "source" }, signal), size, signal);
    const stale = requests.run(select, show, error);
    await requests.run(select, show, error);
    finish(result);
    await stale;
    expect(show).toHaveBeenCalledExactlyOnceWith(null);
    expect(error).not.toHaveBeenCalled();
    expect(port.input).not.toHaveBeenCalled();
    expect(await registeredMask(port, result, size, signal())).toEqual({ selection: { mask, bounds, areas: 1 }, instances: 1, boxes: [bounds] });
    await expect(registeredMask(port, { ...result, width: 4 }, size, signal())).rejects.toMatchObject({ code: "region_size_mismatch" });
  });
});

describe("staged region work", () => {
  const attempts = [{ step: "native_mask", checks: [{ name: "seamless", passed: false, value: 0.6, limit: 0.4 }] }];
  const answer = (status: "accepted" | "to_check") => ({ work: "result", work_id: "result", status, attempts });
  const watch = (run: Run, nextSignal = signal(), key = "one") => {
    const pending = { run: rememberRun(run), ticket, remaining: ticket.jobs };
    useRegion.getState().patch(key, { waiting: pending });
    return stageJob(key, pending, nextSignal);
  };

  it("keeps real SSE progress and stages rejected results separately without duplicates", async () => {
    vi.stubGlobal("EventSource", Stream);
    const watching = watch(pendingRun);
    expect(Stream.active.url).toMatch(/\/jobs\/job\/events$/);
    const progress = { type: "progress", stage: "sampling", step: 4, steps: 8, eta_s: 3, region_step: "native_mask" };
    Stream.active.send(progress);
    expect(useRegion.getState().documents.one.progress).toEqual(progress);
    Stream.active.send({ type: "done", result: answer("to_check") });
    await watching;
    const duplicate = watch(pendingRun);
    Stream.active.send({ type: "done", result: answer("to_check") });
    await duplicate;
    expect(useRegion.getState().documents.one.staged).toEqual([
      { ...staged, status: "to_check", review: { step: "native_mask", check: "seamless", value: 0.6, limit: 0.4 } },
    ]);
    expect(outcome(answer("accepted"), pendingRun)).toMatchObject({ work: "result", status: "accepted" });
    expect(() => outcome({ ...answer("accepted"), work: "source", work_id: "source" }, pendingRun)).toThrow(ApiError);
  });

  it("never inserts a review record that holds the original instead of an edited candidate", async () => {
    const base = host();
    const fetch = serve();
    await expect(insertResult(base, { ...staged, status: "to_check" }, "Rejected", false, signal(), () => base))
      .rejects.toMatchObject({ code: "review_no_candidate" });
    expect(fetch).not.toHaveBeenCalled();
    expect(base.addLayer).not.toHaveBeenCalled();
  });

  it("accepts a decoded composite only through the current port with its original capture stamp", async () => {
    drawing();
    const work = { ...size, id: "result", parent: { work: "source" }, recipe: { source_input: "composite-id" } };
    const fetch = serve({ result: full }, { result: work });
    const acceptComposite = vi.fn(async () => "group");
    const base = host({ acceptComposite: vi.fn() });
    const activeSignal = signal();
    const current = () => ({ ...base, acceptComposite });
    const item = { ...staged, run: { ...pendingRun, compositeStamp } };
    await expect(insertResult(base, item, "Composite", true, activeSignal, current)).resolves.toBe("group");
    expect(acceptComposite).toHaveBeenCalledExactlyOnceWith(compositeStamp, {
      name: "Composite", png: expect.any(Blob), workId: "result", visible: false,
      meta: { sourceWork: "source", regionWork: "result", bounds, status: "accepted" },
    }, activeSignal);
    expect(base.acceptComposite).not.toHaveBeenCalled();
    expect(base.addLayer).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(([url]) => new URL(url, "http://localhost").pathname)).toEqual(["/works/result", "/works/result/display"]);

    acceptComposite.mockClear();
    await expect(insertResult(base, { ...item, run: null }, "Composite", false, signal(), current))
      .rejects.toMatchObject({ code: "source_changed" });
    await expect(insertResult(base, item, "Composite", false, signal(), () => ({ ...base, acceptComposite: undefined })))
      .rejects.toMatchObject({ code: "source_changed" });
    serve({ result: raster([9], { width: 1, height: 1 }) }, { result: work });
    await expect(insertResult(base, item, "Composite", false, signal(), current)).rejects.toMatchObject({ code: "region_size_mismatch" });
    serve({ result: full }, { result: { ...work, parent: { work: "different" } } });
    await expect(insertResult(base, item, "Composite", false, signal(), current)).rejects.toMatchObject({ code: "result_invalid" });
    expect(acceptComposite).not.toHaveBeenCalled();
    expect(base.addLayer).not.toHaveBeenCalled();
  });

  it.each(["another tab", "a newer revision"])("keeps a late staged composite out of %s", async change => {
    drawing();
    vi.stubGlobal("EventSource", Stream);
    const work = { ...size, id: "result", parent: { work: "source" }, recipe: { source_input: "composite-id" } };
    const fetch = serve({ result: full }, { result: work });
    const serveRequest = fetch.getMockImplementation()!;
    let finishDownload!: () => void;
    const downloading = new Promise<void>(resolve => { finishDownload = resolve; });
    fetch.mockImplementation(async (url, init) => {
      if (url.endsWith("/works/result/display")) await downloading;
      return serveRequest(url, init);
    });
    const base = host({ acceptComposite: vi.fn(async () => "group") });
    const candidate = watch({ ...pendingRun, composite: full, compositeStamp });
    Stream.active.send({ type: "done", result: answer("accepted") });
    await candidate;
    const [item] = useRegion.getState().documents.one.staged;
    expect(item.run).toMatchObject({ compositeStamp });
    expect(item.run).not.toHaveProperty("composite");

    let live = base;
    const accepted = expect(insertResult(base, item, "Composite", false, signal(), () => live))
      .rejects.toMatchObject({ code: "source_changed" });
    await vi.waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toMatch(/\/works\/result\/display$/));
    const changed = change === "another tab"
      ? { ...base.doc, id: "tab-two" }
      : { ...base.doc, layers: [{ ...sourceLayer, x: 1 }] };
    live = host({ doc: changed, acceptComposite: vi.fn(async () => "wrong group") });
    finishDownload();
    await accepted;
    for (const target of [base, live]) {
      expect(target.acceptComposite).not.toHaveBeenCalled();
      expect(target.addLayer).not.toHaveBeenCalled();
    }
    expect(useRegion.getState().documents.one.staged).toEqual([item]);

    if (change === "another tab") {
      live = base;
      await expect(insertResult(base, item, "Composite", false, signal(), () => live)).resolves.toBe("group");
      expect(base.acceptComposite).toHaveBeenCalledTimes(1);
    }
  });

  it("closes a tab's subscription and distinguishes cancellation from failure", async () => {
    vi.stubGlobal("EventSource", Stream);
    const controller = new AbortController();
    const oldTab = watch(pendingRun, controller.signal);
    const oldStream = Stream.active;
    controller.abort();
    expect(oldStream.readyState).toBe(Stream.CLOSED);
    oldStream.send({ type: "done", result: answer("accepted") });
    await oldTab;
    expect(useRegion.getState().documents.one.staged).toEqual([]);
    const activeTab = watch(pendingRun, signal(), "two");
    Stream.active.send({ type: "cancelled" });
    await activeTab;
    expect(useRegion.getState().documents.two).toMatchObject({ staged: [], cancelled: true, error: null, waiting: null });
  });

  it("recognizes only the exact insertion, including an insertion hidden from the canvas", () => {
    const { doc } = host();
    const added = { ...sourceLayer, id: "added", kind: "region" as const, visible: false, meta: { regionWork: "result" } };
    const after = { ...doc, layers: [sourceLayer, added] };
    expect(exactInsertion(doc, after, added.id, staged)).toBe(true);
    expect(exactInsertion(doc, { ...after, layers: [{ ...sourceLayer, x: 1 }, added] }, added.id, staged)).toBe(false);
    expect(exactInsertion(doc, { ...after, layers: [...after.layers, { ...added, id: "extra" }] }, added.id, staged)).toBe(false);
    expect(exactInsertion(doc, { ...after, name: "other tab change" }, added.id, staged)).toBe(false);
  });

  it("recognizes the hidden composite group with both children and the unchanged underlying layers", () => {
    const { doc } = host();
    const item = { ...staged, run: { ...pendingRun, compositeStamp } };
    const group = { ...sourceLayer, id: "group", kind: "group" as const, visible: false,
      meta: { compositeResult: true, regionWork: "result", sourceWork: "source" } };
    const result = { ...sourceLayer, id: "replacement", kind: "region" as const };
    const knockout = { ...sourceLayer, id: "knockout", kind: "mask" as const, locked: true };
    const after = { ...doc, layers: [group, result, knockout, sourceLayer] };
    expect(exactInsertion(doc, after, group.id, item)).toBe(true);
    expect(exactInsertion(doc, { ...after, layers: [group, knockout, result, sourceLayer] }, group.id, item)).toBe(false);
    expect(exactInsertion(doc, { ...after, layers: [group, result, knockout, { ...sourceLayer, visible: false }] }, group.id, item)).toBe(false);
    expect(exactInsertion(doc, { ...after, layers: [sourceLayer, group, result, knockout] }, group.id, item)).toBe(false);
  });

  it("defers trashing, supports undo, and reports trash failures without committing the discard", async () => {
    vi.useFakeTimers();
    const deletion = vi.spyOn(art, "deleteWork").mockRejectedValue(new Error("trash offline"));
    const done = vi.fn(), failed = vi.fn();
    const undo = deferDiscard("result", "source", done, failed);
    await vi.advanceTimersByTimeAsync(DISCARD_MS - 1);
    expect(deletion).not.toHaveBeenCalled();
    expect(undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(DISCARD_MS);
    expect(deletion).not.toHaveBeenCalled();
    const expired = deferDiscard("result", "source", done, failed);
    await vi.advanceTimersByTimeAsync(DISCARD_MS);
    expect(expired()).toBe(false);
    expect(deletion).toHaveBeenCalledExactlyOnceWith("result");
    expect(done).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledExactlyOnceWith(new Error("trash offline"));
    expect(() => deferDiscard("source", "source", done, failed)).toThrow(ApiError);
  });
});

describe("local inpaint model routing", () => {
  const soft: ModelCard = { ...model, inpaint: "software", caps: { ...model.caps, mask: "none", max_refine_strength: 0.4 } };
  const latent: ModelCard = { ...model, id: "latent", inpaint: "latent" };
  const dev: ModelCard = { ...model, id: "dev", family: "fibo2-dev", inpaint: "dedicated" };
  const turbo: ModelCard = { ...dev, id: "turbo", family: "fibo2-edit-turbo", name: "Fibo 2.0 Edit Turbo" };
  const cloud: ModelCard = { ...dev, id: "cloud", place: "cloud" };
  const absent = { ...turbo, unavailable: { code: "not_installed", detail: "" } };
  it("prefers a selected dedicated model, then installed Edit Turbo and Dev; never routes a manual choice elsewhere", () => {
    const cards = [soft, cloud, latent, dev, turbo];
    expect(inpaintChoice(cards, dev.id)).toBe(dev);
    expect(inpaintChoice(cards, soft.id)).toBe(turbo);
    expect(inpaintChoice(cards, latent.id)).toBe(turbo);
    expect(inpaintChoice([soft, cloud, absent, dev], soft.id)).toBe(dev);
    expect(inpaintChoice(cards, dev.id, soft.id)).toBe(soft);
    expect(inpaintChoice(cards, dev.id, "missing")).toBeUndefined();
    expect(inpaintChoice(cards, soft.id, cloud.id)).toBeUndefined();
    expect(inpaintChoice([cloud, absent], cloud.id)).toBeUndefined();
  });
  it("keeps the selected compatible model without a dedicated model, including pre-inpaint servers", () => {
    expect(inpaintChoice([latent, soft], soft.id)).toBe(soft);
    expect(inpaintChoice([soft, latent], "missing")).toBe(latent);
    expect(inpaintChoice([soft, absent], null)).toBe(soft);
    expect(inpaintChoice([model, { ...turbo, inpaint: undefined }], model.id)).toBe(model);
    const missing = { slot: "vae", label: "VAE", requirement: "required", reason: "missing_file", download: null, role: "vae" } as const;
    expect(inpaintChoice([soft, { ...dev, model_parts: { quant: "Q8", missing: [missing] } }], soft.id)).toBe(soft);
    expect(inpaintChoice([soft, { ...dev, model_parts: { quant: "Q8", missing: [{ ...missing, requirement: "optional" }] } }], soft.id)?.id).toBe(dev.id);
  });
  it("names the automatic model before a click, permits manual soft selection and resets incompatible patch sizes", async () => {
    drawing();
    serve();
    vi.spyOn(art, "models").mockResolvedValue([soft, cloud, dev, { ...turbo, size: { ...turbo.size, multiple: 2 } }]);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: true, background: false, depth: false });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const previous = useCreate.getState();
    useCreate.setState({ modelId: soft.id });
    const base = host({ toViewport: point => point });
    const key = JSON.stringify([base.doc.pid, base.doc.id, base.doc.sourceWork]);
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount.appendChild(document.createElement("div")));
    mount.appendChild(base.viewport);
    const slot = () => mount.appendChild(document.createElement("div"));
    const slots = { viewport: base.viewport, options: slot(), properties: slot(), rail: slot(), results: slot() };
    try {
      await act(async () => root.render(createElement(RegionTools, { host: base, slots })));
      const select = document.querySelector<HTMLSelectElement>(".region-model")!;
      const choose = (id: string) => act(async () => {
        select.value = id;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(select.title).toContain(turbo.name);
      expect(select.options[0].textContent).toContain(turbo.name);
      expect(Array.from(select.options, item => item.value)).not.toContain(cloud.id);
      await choose(soft.id);
      expect(select.title).toContain(i18n.t("canvasRegion.inpaint.software"));
      expect(select.value).toBe(soft.id);
      await act(async () => useRegion.getState().stage(key, staged));
      expect(mount.querySelector(".region-candidate img")).not.toBeNull();
      expect(document.querySelector<HTMLInputElement>(".region-strength input[type=range]")?.max).toBe("0.4");
      await act(async () => {
        const draft = useRegion.getState().documents[key].draft;
        useRegion.getState().patch(key, { draft: { ...draft, area: { ...draft.area, target_long_side: 7 } } });
      });
      expect(useRegion.getState().documents[key].draft.area.target_long_side).toBe(7);
      await choose("");
      expect(select.title).toContain(turbo.name);
      expect(mount.querySelector(".region-candidate img")).toBeNull();
      expect(useRegion.getState().documents[key].staged).toHaveLength(1);
      expect(useRegion.getState().documents[key].draft.area.target_long_side).toBeUndefined();
      expect(useCreate.getState().modelId).toBe(soft.id);
    } finally {
      act(() => root.unmount());
      mount.remove();
      useCreate.setState(previous, true);
    }
  });
});

describe("region operations on plain refine models", () => {
  it("uses the server pixel grid for presets and resets incompatible overrides without changing the mask", () => {
    const card = { ...model, defaults: { ...model.defaults, width: 960, height: 1152 },
      size: { min_side: 257, max_side: 4096, multiple: 64, max_pixels: 320 * 1540 } };
    const { native, sides } = patchSizes(card);
    expect(native).toBe(1152);
    expect(sides).toContain(320);
    expect(sides.at(-1)).toBe(1536);
    expect(sides.every(n => n % 64 === 0)).toBe(true);
    const area = { ...DEFAULT_AREA, target_long_side: 1536 };
    expect(areaForModel(area, card)).toBe(area);
    expect(areaForModel(area, model)).toEqual(DEFAULT_AREA);
    expect(areaForModel({ ...area, target_long_side: 1200 }, card)).toEqual(DEFAULT_AREA);
    expect(patchSizes({ ...card, size: { ...card.size, max_side: 16384, max_pixels: 0 } }).sides.at(-1)).toBe(8192);
  });

  it("keeps resolution and area split while switching editing presets without a second job", () => {
    const area = { ...DEFAULT_AREA, each_area: true, target_long_side: 1024 };
    const refine = regionPreset("refine", area);
    expect(refine).toMatchObject({ operation: "refine", strength: 0.5,
      area: { ...area, expansion: 0, blend: 8, context: "selection_bounds", context_padding: 64 } });
    const replace = regionPreset("replace", refine.area!);
    expect(replace).toMatchObject({ operation: "replace", strength: 0.95,
      area: { ...area, expansion: 6, blend: 16, context: "selection_bounds", context_padding: 128 } });
    const remove = regionPreset("remove", replace.area!);
    expect(remove.area).not.toHaveProperty("context_padding");
    expect(remove.area?.context).toBe("auto");
    expect(regionPreset("fill", remove.area!).area).toEqual(area);
    expect(operationReason(effectiveOperation("replace", model, ""), model, "", false, null)).toBe("needPrompt");
  });

  it("preserves explicit local presets but groups ordinary edit and add into redraw", () => {
    const plain = { ...model, caps: { ...model.caps, mask: "none" as const } };
    const guided = { ...plain, caps: { ...plain.caps, refine: false, edit_by_words: true, references: 1 } };
    for (const op of ["fill", "edit", "add", "replace", "refine"] as const) {
      expect(effectiveOperation(op, guided, "bird")).toBe(op);
      for (const local of [model, plain]) {
        expect(usesLocalPrompt(local)).toBe(true);
        const preset = op === "replace" || op === "refine";
        expect(effectiveOperation(op, local, "")).toBe(preset ? op : "fill");
        expect(effectiveOperation(op, local, "bird")).toBe(preset ? op : "edit");
      }
    }
    expect(usesLocalPrompt(guided)).toBe(false);
    expect(effectiveOperation("remove", model, "")).toBe("remove");
    expect(effectiveOperation("extend", model, "")).toBe("extend");
  });

  it("selects a point inside a manual removal mask, never in a hole erased from its centre", async () => {
    drawing();
    serve();
    const painted = [255, 0, 255, 255, 0, 255];
    const manual = host({ selection: { mask: raster(painted), bounds: { x: 0, y: 0, ...size }, areas: 2 } });
    const run = await prepareRun(manual, "remove", { ...options, prompt: "" }, DEFAULT_AREA, null, false, signal());
    if (run.kind !== "region" || !run.point) throw Error("missing verification point");
    expect(painted[run.point[1] * size.width + run.point[0]]).toBe(255);
    expect(run.options.prompt).toBe("");
    expect(operationReason("remove", model, "", false, bounds)).toBeNull();
  });

  it("portals the list, explains disabled rows and handles keyboard, pointer and model switches", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const mount = document.createElement("div");
    mount.style.overflow = "hidden";
    document.body.append(mount);
    const root = createRoot(mount);
    const select = vi.fn();
    const render = (grouped: boolean) => act(async () => root.render(createElement(OperationSelector, {
      key: String(grouped), operation: "edit", grouped, select,
      reasonFor: value => value === "remove" ? "needSelection" : null,
    })));
    const trigger = () => mount.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    const rows = () => [...document.querySelectorAll<HTMLElement>(".region-operation-list [role=option]")];
    const key = (value: string) => act(async () => {
      trigger().dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
    });
    try {
      await render(true);
      trigger().focus();
      await key("ArrowDown");
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(rows()).toHaveLength(4);
      expect(rows()[0].textContent).toContain(i18n.t("canvasRegion.outcome.redraw"));
      expect(rows()[1].textContent).toContain(i18n.t("canvasRegion.verb.refine"));
      expect(rows()[2].textContent).toContain(i18n.t("canvasRegion.verb.replace"));
      expect(rows()[3].textContent).toContain(i18n.t("canvasRegion.reason.needSelection"));
      await key("End");
      await key("Enter");
      expect(select).not.toHaveBeenCalled();
      await key("Escape");
      expect(rows()).toHaveLength(0);
      expect(document.activeElement).toBe(trigger());
      await render(false);
      await act(async () => trigger().click());
      expect(rows()).toHaveLength(6);
      expect(rows().some(row => row.textContent?.includes(i18n.t("canvasRegion.verb.extend")))).toBe(false);
      await key("ArrowDown");
      await key("Enter");
      expect(select).toHaveBeenCalledExactlyOnceWith("add");
      await act(async () => trigger().click());
      await act(async () => { mount.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
      expect(rows()).toHaveLength(0);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
    }
  });

  it("requires a real reference channel and prefers native editing to a guided crop", () => {
    const caps = { ...model.caps, mask: "none" as const, refine: false, edit_by_words: false, create: true, references: 1 };
    expect(regionMethod(caps)).toBe("reference_only");
    expect(operationReason("replace", { ...model, caps }, "green leaf", false, null)).toBeNull();
    expect(operationReason("extend", { ...model, caps }, "", true, bounds)).toBe("unsupported");
    expect(regionMethod({ ...caps, create: false })).toBeNull();
    expect(regionMethod({ ...caps, references: 0 })).toBeNull();
    expect(regionMethod({ ...caps, refine: true })).toBe("img2img");
    expect(regionMethod({ ...caps, edit_by_words: true, refine: false })).toBe("marked_reference");
    expect(regionMethod({ ...caps, edit_by_words: true, refine: true })).toBe("img2img");
    expect(regionMethod({ ...caps, edit_by_words: true, refine: true, mask: "native" })).toBe("native_mask");
    expect(regionMethod({ ...caps, mask: "native" })).toBe("native_mask");
  });

  it("allows inpainting with any model that can refine and keeps extend native-only", () => {
    const plain = { ...model, caps: { ...model.caps, mask: "none" as const, refine: true } };
    const bare = { ...model, caps: { ...model.caps, mask: "none" as const, refine: false } };
    expect(operationReason("fill", plain, "", false, null)).toBeNull();
    expect(operationReason("remove", plain, "", false, null)).toBeNull();
    expect(operationReason("remove", bare, "", false, null)).toBe("unsupported");
    expect(operationReason("add", plain, "a cat", false, null)).toBeNull();
    expect(operationReason("add", plain, "", false, null)).toBe("needPrompt");
    expect(operationReason("extend", plain, "", true, bounds)).toBe("unsupported");
    expect(operationReason("refine", plain, "", false, null)).toBeNull();
    expect(operationReason("fill", bare, "", false, null)).toBe("unsupported");
  });
});
