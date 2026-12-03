import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/api";
import { art, type ModelCard, type Size } from "../src/lib/art";
import CanvasWorkspace from "../src/components/canvas/CanvasWorkspace";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { useCanvas } from "../src/components/canvas/canvasStore";
import {
  outcome, regionApi, vision, type Host, type RegionRun, type Run, type VisionPort, type VisionResult,
} from "../src/components/canvas/region/regionApi";
import RegionTools from "../src/components/canvas/region/RegionTools";
import {
  band, boxBetween, DEFAULT_AREA, defaultOperation, deferDiscard, DISCARD_MS, exactInsertion, frameBounds,
  captureRegionSource, initialState, insertResult, moveFrameEdge, prepareRun, registeredMask, rememberRun, smartPrompt, stageJob, useRegion, visionRequests,
  type Staged,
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
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      createImageData: empty,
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
}

function serve(files: Record<string, Blob> = { source: full }, works?: {
  source?: Size & { id: string }; result?: Size & { id: string; parent: { work: string }; recipe?: { source_input?: string; source?: { input: string; of: string; preserve_alpha: boolean } } };
}) {
  let upload = 0;
  const calls = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path.endsWith("/file")) {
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
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/file"))).toBe(false);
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
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(words, "boat");
        words.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(text).toHaveBeenCalledWith({ source_work: "source", text: "boat" }, expect.any(AbortSignal));
      expect(base.setSelection).not.toHaveBeenCalled();
      expect(slots.viewport.querySelector<HTMLButtonElement>(".region-primary")?.disabled).toBe(true);
      const run = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
      await act(async () => { slots.viewport.querySelector(".region-words")!.dispatchEvent(run); });
      expect(fetch.mock.calls.some(([url]) => url.endsWith("/inputs") || url.endsWith("/region/edit"))).toBe(false);
      const whole = slots.viewport.querySelector<HTMLButtonElement>(".region-reason + button")!;
      await act(async () => { whole.click(); });
      expect(slots.viewport.querySelector<HTMLButtonElement>(".region-primary")?.disabled).toBe(false);

      const withSelection = { ...base, tool: "rect", selection: { mask, bounds, areas: 1 } };
      await act(async () => { root.render(createElement(RegionTools, { host: withSelection, slots })); });
      const tab = () => new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      const results = slots.results.querySelector("button")!;
      results.focus();
      expect(results.dispatchEvent(tab())).toBe(true);
      expect(document.activeElement).toBe(results);
      base.viewport.focus();
      expect(base.viewport.dispatchEvent(tab())).toBe(false);
      expect(document.activeElement).toBe(slots.viewport.querySelector(".region-words"));
    } finally {
      await act(async () => { root.unmount(); });
      mount.remove();
    }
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
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: false, background: false, depth: false });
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
      await act(async () => root.render(createElement(CanvasWorkspace)));
      const viewport = mount.querySelector<HTMLDivElement>(".cv-viewport")!;
      const primary = () => mount.querySelector<HTMLButtonElement>(".region-primary")!;
      const selection = () => useCanvas.getState().tabs[tab].selection;
      const attemptRun = () => {
        primary().click();
        const prompt = mount.querySelector(".region-words")!;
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
      expect(areaQueue).not.toHaveBeenCalled();
      expect(selection()).toBeNull();

      await act(async () => clickCanvas(0));
      expect(selection()).toMatchObject({ mask: union, areas: 2 });
      expect(areaQueue).toHaveBeenCalledOnce();
      expect(viewport.querySelectorAll(".region-instance")).toHaveLength(2);
      expect(primary().disabled).toBe(false);

      let finish!: (answer: VisionResult) => void;
      select.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      await act(async () => { clickCanvas(2, true); attemptRun(); });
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
      expect(select).toHaveBeenCalledTimes(3);
      expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toEqual([]);

      await act(async () => clickCanvas(0));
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
    expect(fetch.mock.calls.map(([url]) => new URL(url, "http://localhost").pathname)).toEqual(["/works/result", "/works/result/file"]);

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
      if (url.endsWith("/works/result/file")) await downloading;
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
    await vi.waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toMatch(/\/works\/result\/file$/));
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
