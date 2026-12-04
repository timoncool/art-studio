import { createInstance } from "i18next";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import CanvasSurface, { type SurfaceApi } from "../src/components/canvas/CanvasSurface";
import CanvasWorkspace from "../src/components/canvas/CanvasWorkspace";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { brushPressure, centeredView, drawBrush, drawing, encodePng, maskCoverage, renderDocument, toViewport } from "../src/components/canvas/canvasPixels";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasBounds, EditorDescriptor, EditorMetadata, HashRef, LayerTag, Point, StoredDocument } from "../src/components/canvas/canvasTypes";
import { currentOverrides, restoreKeyOverrides, setKeys } from "../src/lib/keyStore";
import en from "../src/locales/en.json";

vi.mock("../src/components/canvas/region/RegionTools", () => ({ default: () => null }));

const brush = { size: 4, hardness: 1, opacity: 0.8, foreground: "#ffffff", background: "#000000" };
const bounds = { x: 0, y: 0, width: 12, height: 12 };
const point = { x: 4, y: 4 };

function canvas(initialCoverage = 0) {
  const dabs: { alpha: number; operation: GlobalCompositeOperation }[] = [];
  let coverage = initialCoverage;
  const context = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over" as GlobalCompositeOperation,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    fill() {
      const alpha = this.globalAlpha;
      const operation = this.globalCompositeOperation;
      dabs.push({ alpha, operation });
      coverage *= 1 - alpha;
      if (operation === "source-over") coverage += alpha;
    },
  };
  return { context: context as unknown as CanvasRenderingContext2D, dabs, arc: context.arc, coverage: () => coverage };
}

describe("canvas brush pressure", () => {
  it("interpolates pen pressure into ordered dab alphas without changing radius", () => {
    const raster = canvas();
    const light = brushPressure("pen", 0.25);
    const firm = brushPressure("pen", 0.75);
    drawBrush(raster.context, point, point, brush, false, bounds, light);
    drawBrush(raster.context, point, { x: 6, y: 4 }, brush, false, bounds, light, firm);
    const [first, middle, last] = raster.dabs.map(dab => dab.alpha);
    expect(raster.dabs).toHaveLength(3);
    expect(first).toBeCloseTo(0.2);
    expect(middle).toBeCloseTo(0.4);
    expect(last).toBeCloseTo(0.6);
    expect(raster.arc.mock.calls.map(call => call[2])).toEqual([2, 2, 2]);
  });

  it.each([false, true])("leaves coverage unchanged at zero pen pressure (eraser: %s)", eraser => {
    const raster = canvas(0.5);
    const zero = brushPressure("pen", 0);
    drawBrush(raster.context, point, point, brush, eraser, bounds, zero);
    drawBrush(raster.context, point, { x: 6, y: 4 }, brush, eraser, bounds, zero, zero);
    expect(raster.dabs).toHaveLength(0);
    expect(raster.coverage()).toBe(0.5);
  });

  it.each([["mouse", 0.5], ["touch", 0], ["pen", NaN], ["pen", Infinity], ["pen", 1]] as const)(
    "keeps full-strength painting and destination-out erasure for %s pressure %s",
    (pointerType, pressure) => {
      const raster = canvas();
      const strength = brushPressure(pointerType, pressure);
      drawBrush(raster.context, point, point, brush, false, bounds, strength);
      expect(raster.coverage()).toBeCloseTo(0.8);
      drawBrush(raster.context, point, point, brush, true, bounds, strength);
      expect(raster.dabs).toEqual([
        { alpha: brush.opacity, operation: "source-over" },
        { alpha: brush.opacity, operation: "destination-out" },
      ]);
      expect(raster.coverage()).toBeCloseTo(0.16);
    },
  );
});

const documentSize = { width: 8, height: 1 };
const selectionBounds = { x: 3, y: 0, width: 2, height: 1 };
const bitmap = (width: number, height: number, alpha = 255) => ({ width, height, alpha, close: vi.fn() });
const fixturePng = () => new Blob(["fixture"], { type: "image/png" });
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function mockCanvases() {
  const rasters: Array<[number, number]> = [];
  const previewTiles: Array<[number, number]> = [];
  const previewClears: CanvasBounds[] = [];
  const read = vi.fn((_x: number, _y: number, width: number, height: number, alpha: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    if (alpha) {
      for (let i = 0; i < data.length; i += 4) data.set([255, 255, 255, alpha], i);
    }
    return { data };
  });
  const alphas = new WeakMap<HTMLCanvasElement, number>();
  const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  const alpha = (canvas: HTMLCanvasElement) => alphas.get(canvas) ?? 0;
  const dabAlpha = vi.fn((opacity: number) => opacity * 255);
  let fail: "allocate" | "draw" | undefined;
  let remainingDrawFailures = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const cached = contexts.get(this);
    if (cached) return cached;
    if (!this.isConnected) {
      if (fail === "allocate") { fail = undefined; return null; }
      rasters.push([this.width, this.height]);
    }
    const stack: { opacity: number; operation: GlobalCompositeOperation }[] = [];
    const context = {
      canvas: this, globalAlpha: 1, globalCompositeOperation: "source-over" as GlobalCompositeOperation,
      getImageData: (x: number, y: number, width: number, height: number) => read(x, y, width, height, alpha(this)),
      putImageData: (image: ImageData) => alphas.set(this, image.data[3]),
      clearRect(x: number, y: number, width: number, height: number) {
        if (this.canvas.classList.contains("cv-picture")) previewClears.push({ x, y, width, height });
        alphas.set(this.canvas, 0);
      },
      drawImage(source: HTMLCanvasElement | ReturnType<typeof bitmap>) {
        if (this.canvas.isConnected && fail === "draw") {
          if (--remainingDrawFailures === 0) fail = undefined;
          throw new Error("Preview draw failed");
        }
        if (this.canvas.isConnected && source instanceof HTMLCanvasElement) previewTiles.push([source.width, source.height]);
        const current = alpha(this.canvas);
        const incoming = source instanceof HTMLCanvasElement ? alpha(source) : source.alpha;
        switch (this.globalCompositeOperation) {
          case "source-in": alphas.set(this.canvas, incoming * current / 255); break;
          case "destination-out": alphas.set(this.canvas, current * (1 - incoming / 255)); break;
          default: alphas.set(this.canvas, incoming + current * (1 - incoming / 255));
        }
      },
      save() { stack.push({ opacity: this.globalAlpha, operation: this.globalCompositeOperation }); },
      restore() {
        const state = stack.pop();
        if (!state) throw new Error("Unexpected canvas restore");
        this.globalAlpha = state.opacity;
        this.globalCompositeOperation = state.operation;
      },
      beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), arc: vi.fn(),
      fill() { alphas.set(this.canvas, dabAlpha(this.globalAlpha)); },
      resetTransform: vi.fn(), setTransform: vi.fn(), setLineDash: vi.fn(), strokeRect: vi.fn(),
    };
    const mock = context as unknown as CanvasRenderingContext2D;
    contexts.set(this, mock);
    return mock;
  });
  return { read, rasters, previewTiles, previewClears, dabAlpha, failNextPreview: (phase: "allocate" | "draw", count = 1) => {
    fail = phase;
    remainingDrawFailures = count;
  } };
}

async function mountSurface({
  kind = "stroke", size = documentSize, base = fixturePng(), decode, native = false, workspace = false, attached,
  viewportWidth = size.width + 92, viewportHeight = size.height + 96,
}: {
  kind?: "raster" | "stroke"; size?: typeof documentSize; base?: Blob; native?: boolean; workspace?: boolean;
  attached?: { mask: Blob; backdrop: Blob }; viewportWidth?: number; viewportHeight?: number;
  decode: (blob: Blob, options?: ImageBitmapOptions) => Promise<ImageBitmap | ReturnType<typeof bitmap>>;
}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("devicePixelRatio", 1);
  const masks = new Map<Blob, Promise<ImageBitmap | ReturnType<typeof bitmap>>>();
  const decodeBitmap = vi.fn((blob: Blob, options?: ImageBitmapOptions) => {
    const mask = masks.get(blob);
    return mask === undefined ? decode(blob, options) : mask;
  });
  vi.stubGlobal("createImageBitmap", decodeBitmap);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");
  if (!native) encode.mockImplementation(callback => callback(fixturePng()));
  const uploads = new Map<string, Blob>();
  vi.spyOn(documentApi, "media").mockImplementation(async (_pid, _id, hash) => {
    if (hash === "base") return base;
    if (attached && hash === "attached-mask") return attached.mask;
    if (attached && hash === "backdrop") return attached.backdrop;
    const uploaded = uploads.get(hash);
    if (uploaded) return uploaded;
    throw new Error(`Unexpected fixture media: ${hash}`);
  });
  const baseNode = {
    kind: "layer" as const, x: -1, y: -1, png: { hash: "base" }, name: "Base", visible: true,
    opacity: attached ? 0.6 : 1, op: attached ? "svg:multiply" : "svg:src-over",
  };
  const baseTag = { id: "base", kind, locked: false };
  let stored: StoredDocument = {
    pid: "pressure-project", id: "selection-strokes", head: "root", active: "root", revision: 1,
    steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }], points: [],
    document: {
      ...size, merged: { hash: "merged" }, work_ids: [],
      stack: attached ? [
        { ...baseNode, png: { hash: "attached-mask" }, name: "Mask", opacity: 0.75, op: "svg:src-over" },
        baseNode,
        { ...baseNode, png: { hash: "backdrop" }, name: "Backdrop", opacity: 1, op: "svg:src-over" },
      ] : [baseNode],
      edit_metadata: { art_studio_canvas: { version: 1, layers: attached ? [
        { id: "attached-mask", kind: "mask", locked: false, meta: { parentId: "base" } },
        baseTag,
        { id: "backdrop", kind: "raster", locked: false },
      ] : [baseTag] } },
    },
  };
  const documents = new Map([[stored.head, stored.document]]);
  const checkout = vi.fn<typeof documentApi.checkout>().mockImplementation(async (pid, id, step, revision) => {
    expect(revision).toBe(stored.revision);
    const document = documents.get(step);
    if (!document) throw new Error(`Unexpected fixture checkout: ${step}`);
    stored = { ...stored, document, head: step, active: step, revision: revision + 1 };
    return { pid, id, head: step, revision: stored.revision };
  });
  const upload = vi.fn<typeof documentApi.upload>().mockImplementation(async (png) => {
    const input_id = crypto.randomUUID();
    uploads.set(input_id, png);
    return { input_id };
  });
  const save = vi.fn<typeof documentApi.save>().mockImplementation(async (pid, id, body, revision) => {
    expect(body.baseStep).toBe(stored.head);
    expect(revision).toBe(stored.revision);
    const toHash = (ref: (typeof body.document)["merged"]) => "hash" in ref ? ref : { hash: ref.input_id };
    const stack = body.document.stack.map((node) => {
      if (node.kind !== "layer") throw new Error("Unexpected stack in the stroke fixture");
      return { ...node, png: toHash(node.png) };
    });
    const head = "stroke";
    stored = { pid, id, revision: stored.revision + 1, head, active: head, points: [],
      steps: [...stored.steps, { id: head, parent: stored.head, timestamp: 1, reason: body.reason }],
      document: { ...body.document, stack, merged: toHash(body.document.merged) } };
    documents.set(head, stored.document);
    return { pid, id, head, revision: stored.revision };
  });
  const store = createCanvasStore({
    ...documentApi, discover: async () => new Set(documentTools), get: async () => stored, upload, save, checkout,
  }, async () => base);
  await store.getState().openProject(stored.pid, stored.id);
  const active = store.getState().active;
  if (!active) throw new Error("Expected an open fixture document");
  const key = active;
  store.getState().changeView(key, {
    activeLayerId: "base", settings: { ...brush, foreground: "#e0a438", size: native ? 3 : 1, opacity: 1 },
  });
  const previous = useCanvas.getState();
  useCanvas.setState(store.getState(), true);
  const stop = store.subscribe((next) => useCanvas.setState(next, true));
  const host = document.createElement("div");
  host.tabIndex = 0;
  document.body.append(host);
  const root = createRoot(host);
  const ref = createRef<SurfaceApi>();
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  function Surface() {
    const tab = useCanvas((current) => current.tabs[key]);
    return createElement(CanvasSurface, { tab, viewport: host, ref });
  }
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(workspace ? CanvasWorkspace : Surface))));
  const viewport = workspace ? host.querySelector<HTMLElement>(".cv-viewport") : host;
  if (!viewport) throw new Error("Expected a canvas viewport");
  Object.defineProperties(viewport, { clientWidth: { value: viewportWidth }, clientHeight: { value: viewportHeight } });
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, viewportWidth, viewportHeight));
  const surface = ref.current;
  if (!workspace && !surface) throw new Error("Expected a mounted surface");
  const at = (point: Point) => surface ? surface.toViewport(point)
    : toViewport(centeredView(size.width, size.height, viewportWidth, viewportHeight), point);
  if (native && surface) await vi.waitFor(() => surface.sample({ x: 0, y: 0 }));
  await act(async () => {
    if (surface) surface.actual();
    else window.dispatchEvent(new Event("resize"));
    await frame();
  });
  const picture = viewport.querySelector<HTMLCanvasElement>("canvas.cv-picture");
  if (!picture) throw new Error("Expected a picture canvas");
  let captured: number | null = null;
  const capture = vi.fn((pointer: number) => { captured = pointer; });
  const release = vi.fn(() => { captured = null; });
  Object.assign(picture, { setPointerCapture: capture, hasPointerCapture: (pointer: number) => captured === pointer, releasePointerCapture: release });
  return {
    capture, release, upload, save, checkout, encode, decodeBitmap, host, viewport,
    tab: () => store.getState().tabs[key],
    replaceDocument() {
      const { tabs } = store.getState();
      const current = tabs[key];
      const replacement = { ...current, incarnation: crypto.randomUUID(), doc: { ...current.doc, name: "Replacement" },
        selection: null, painting: false };
      store.setState({ tabs: { ...tabs, [key]: replacement } });
      return replacement;
    },
    setTool: (tool: string) => store.getState().changeView(key, { tool }),
    select: (decoded: Promise<ImageBitmap | ReturnType<typeof bitmap>>, bounds: CanvasBounds = selectionBounds) => {
      const mask = fixturePng();
      masks.set(mask, decoded);
      return act(async () => store.getState().changeView(key, { selection: { mask, areas: 1, bounds } }));
    },
    pointer(type: string, pixel: number, row = 0, options?: {
      pressure: number; coalesced?: { pixel: number; row: number; pressure: number }[];
    }) {
      const client = at({ x: pixel + 0.5, y: row + 0.5 });
      const event = new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: options ? "pen" : "mouse",
        clientX: client.x, clientY: client.y, pressure: options?.pressure,
      });
      if (options?.coalesced) {
        const samples = options.coalesced.map(({ pixel, row, pressure }) => {
          const point = at({ x: pixel + 0.5, y: row + 0.5 });
          return { clientX: point.x, clientY: point.y, pressure };
        });
        Object.defineProperty(event, "getCoalescedEvents", { value: () => samples });
      }
      picture.dispatchEvent(event);
    },
    zoom(scale: number) {
      picture.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true,
        clientX: viewportWidth / 2 - size.width / 2 - 2, clientY: viewportHeight / 2 - size.height / 2 - 1,
        deltaY: -Math.log(scale) / 0.002 }));
    },
    transform() {
      const origin = at({ x: 0, y: 0 });
      const edge = at({ x: size.width, y: 0 });
      return { ...origin, scale: (edge.x - origin.x) / size.width };
    },
    preview(width = viewportWidth, height = viewportHeight) {
      const context = picture.getContext("2d");
      if (!context) throw new Error("Expected a preview context");
      return context.getImageData(0, 0, width, height).data;
    },
    flush: () => store.getState().flush(key),
    async close() {
      await act(async () => root.unmount());
      stop();
      useCanvas.setState(previous, true);
      host.remove();
    },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("canvas selection strokes", () => {
  it.each(["raster", "stroke"] as const)("keeps fully clipped gestures off the history of a large %s layer", async (kind) => {
    const { read } = mockCanvases();
    const size = { width: 8192, height: 8192 };
    const surface = await mountSurface({ kind, size, decode: async () => bitmap(8194, 8194) });
    try {
      await surface.select(Promise.resolve(bitmap(size.width, size.height, 0)), { x: 4096, y: 4096, width: 12, height: 1 });
      const before = surface.tab();
      await act(async () => {
        surface.pointer("pointerdown", 4093, 4096);
        surface.pointer("pointermove", 4094, 4096);
      });
      expect(surface.tab().painting).toBe(true);
      await act(async () => surface.pointer("pointerup", 4094, 4096));
      expect(read).not.toHaveBeenCalled();

      await act(async () => {
        surface.pointer("pointerdown", 4097, 4096);
        surface.pointer("pointerup", 4098, 4096);
      });
      expect(read).toHaveBeenCalledTimes(6);
      expect(read.mock.calls.every(([, , width, height]) => width === 1 && height === 1)).toBe(true);
      expect(surface.tab()).toMatchObject({ painting: false, generation: before.generation, pendingStroke: null });
      expect(surface.tab().layers).toBe(before.layers);
      expect(surface.tab().history).toBe(before.history);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it("keeps an edited layer tile-local before release on an 8192 × 8192 viewport", async () => {
    const { read, rasters, previewTiles, previewClears } = mockCanvases();
    const size = { width: 8192, height: 8192 };
    const surface = await mountSurface({
      size, viewportWidth: size.width, viewportHeight: size.height, decode: async () => bitmap(8194, 8194, 0),
    });
    try {
      await surface.select(Promise.resolve(bitmap(size.width, size.height)), { x: 4096, y: 4096, width: 12, height: 2 });
      previewTiles.length = 0;
      previewClears.length = 0;
      await act(async () => surface.pointer("pointerdown", 4096, 4096));
      await act(frame);
      expect(surface.tab().painting).toBe(true);
      expect(read.mock.calls.map(([, , width, height, alpha]) => [width, height, alpha])).toEqual([
        [1, 1, 255], [1, 1, 0], [1, 1, 255],
      ]);
      expect(previewClears).toEqual([{ x: 4094, y: 4094, width: 5, height: 5 }]);
      expect(previewTiles).toContainEqual([132, 132]);
      expect(previewTiles.length).toBeLessThanOrEqual(9);
      expect([...rasters, ...previewTiles].every(([width, height]) => width <= 132 && height <= 132)).toBe(true);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
      await act(async () => {
        surface.pointer("pointerup", 4096, 4096);
        expect(await surface.flush()).toBe(true);
      });
      expect(rasters.filter(([width, height]) => width === 8194 && height === 8194)).toHaveLength(1);
      expect(surface.encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
      expect(surface.save).toHaveBeenCalledOnce();
    } finally {
      await surface.close();
    }
  });

  it("keeps coalesced damage sparse and does not recompose a long stroke's earlier tiles", async () => {
    const { previewTiles, previewClears } = mockCanvases();
    const size = { width: 8192, height: 8192 };
    const surface = await mountSurface({
      size, viewportWidth: size.width, viewportHeight: size.height, decode: async () => bitmap(8194, 8194, 0),
    });
    try {
      await surface.select(Promise.resolve(bitmap(size.width, size.height)), { x: 0, y: 0, ...size });
      const before = surface.tab();
      previewClears.length = 0;
      previewTiles.length = 0;
      await act(async () => {
        surface.pointer("pointerdown", 512, 4096, { pressure: 1 });
        surface.pointer("pointermove", 4097, 4096, { pressure: 1, coalesced: [
          { pixel: 513, row: 4096, pressure: 0 }, { pixel: 4096, row: 4096, pressure: 0 },
          { pixel: 4097, row: 4096, pressure: 1 },
        ] });
      });
      await act(frame);
      expect(previewClears).toEqual([
        { x: 510, y: 4094, width: 5, height: 5 }, { x: 4095, y: 4094, width: 5, height: 5 },
      ]);
      expect(previewTiles.length).toBeGreaterThan(0);
      expect(previewTiles.length).toBeLessThanOrEqual(9);

      previewTiles.length = 0;
      await act(async () => surface.pointer("pointermove", 7038, 4096, { pressure: 1 }));
      await act(frame);
      expect(previewTiles.length).toBeGreaterThan(9);
      previewTiles.length = 0;
      previewClears.length = 0;
      await act(async () => surface.pointer("pointermove", 7039, 4096, { pressure: 1 }));
      await act(frame);
      expect(previewClears).toEqual([{ x: 7037, y: 4094, width: 5, height: 5 }]);
      expect(previewTiles.length).toBeGreaterThan(0);
      expect(previewTiles.length).toBeLessThanOrEqual(9);
      expect(surface.tab().painting).toBe(true);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();

      previewClears.length = 0;
      await act(async () => surface.pointer("pointercancel", 7039, 4096));
      await act(frame);
      expect(previewClears).toEqual([{ x: 0, y: 0, ...size }]);
      expect(surface.tab().history).toBe(before.history);
      expect(surface.tab().painting).toBe(false);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it("repaints the original when a tile drops out of the changed set before release", async () => {
    const { dabAlpha, previewClears } = mockCanvases();
    const surface = await mountSurface({ decode: async () => bitmap(10, 3, 0) });
    try {
      await surface.select(Promise.resolve(bitmap(8, 1)), { x: 4, y: 0, width: 1, height: 1 });
      const before = surface.tab();
      const original = surface.preview(1, 1);
      previewClears.length = 0;
      await act(async () => surface.pointer("pointerdown", 4));
      await act(frame);
      expect(surface.preview(1, 1)[3]).toBe(255);
      expect(previewClears).toEqual([{ x: 48, y: 46, width: 5, height: 5 }]);

      previewClears.length = 0;
      dabAlpha.mockReturnValueOnce(0);
      await act(async () => surface.pointer("pointermove", 4.25));
      await act(frame);
      expect(previewClears).toEqual([{ x: 48, y: 46, width: 5, height: 5 }]);
      expect(surface.preview(1, 1)).toEqual(original);
      expect(surface.tab().painting).toBe(true);
      await act(async () => surface.pointer("pointerup", 4.25));
      expect(surface.release).toHaveBeenCalledExactlyOnceWith(1);
      expect(surface.tab()).toMatchObject({ painting: false, pendingStroke: null, generation: before.generation });
      expect(surface.tab().history).toBe(before.history);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it("discards a painted gesture when the document is replaced before pointerup", async () => {
    const { previewClears } = mockCanvases();
    const surface = await mountSurface({ decode: async () => bitmap(10, 3, 0) });
    try {
      await surface.select(Promise.resolve(bitmap(8, 1)));
      const before = surface.tab();
      const original = surface.preview(1, 1);
      await act(async () => {
        surface.pointer("pointerdown", 3);
        surface.pointer("pointermove", 4);
      });
      await act(frame);
      expect(surface.preview(1, 1)[3]).toBe(255);
      expect(surface.tab().painting).toBe(true);
      previewClears.length = 0;
      await act(async () => {
        const replacement = surface.replaceDocument();
        surface.pointer("pointerup", 4);
        expect(surface.release).toHaveBeenCalledExactlyOnceWith(1);
        expect(surface.tab()).toBe(replacement);
        expect(replacement.incarnation).not.toBe(before.incarnation);
      });
      await act(frame);
      expect(previewClears).toEqual([{ x: 0, y: 0, width: 100, height: 97 }]);
      expect(surface.preview(1, 1)).toEqual(original);
      expect(surface.tab()).toMatchObject({ painting: false, pendingStroke: null, generation: before.generation, revision: before.revision });
      expect(surface.tab().history).toBe(before.history);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it("replaces the full backing frame when the device scale changes during a masked gesture", async () => {
    const { previewClears } = mockCanvases();
    const size = { width: 260, height: 8 };
    const surface = await mountSurface({
      size, viewportWidth: size.width, viewportHeight: size.height, decode: async () => bitmap(262, 10, 0),
    });
    try {
      await surface.select(Promise.resolve(bitmap(size.width, size.height)), { x: 120, y: 3, width: 12, height: 2 });
      await act(async () => surface.pointer("pointerdown", 125, 4));
      await act(frame);
      previewClears.length = 0;
      vi.stubGlobal("devicePixelRatio", 1.25);
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        surface.pointer("pointermove", 126, 4);
      });
      await act(frame);
      expect(previewClears).toEqual([{ x: 0, y: 0, width: 325, height: 10 }]);
      expect(surface.encode).not.toHaveBeenCalled();
      await act(async () => surface.pointer("pointercancel", 126, 4));
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it("does not release an eraser stroke over transparent pixels inside opaque selection coverage", async () => {
    const { read, rasters } = mockCanvases();
    const surface = await mountSurface({ decode: async () => bitmap(260, 3, 0) });
    try {
      await act(async () => surface.setTool("eraser"));
      await surface.select(Promise.resolve(bitmap(8, 1)));
      const before = surface.tab();
      await act(async () => surface.pointer("pointerdown", 4));
      expect(surface.capture).toHaveBeenCalledOnce();
      await act(async () => surface.pointer("pointerup", 4));
      expect(read.mock.calls.map(([, , , , alpha]) => alpha)).toEqual([255, 0, 0]);
      expect(rasters).not.toContainEqual([260, 3]);
      expect(surface.tab()).toMatchObject({ painting: false, generation: before.generation, revision: before.revision, pendingStroke: null });
      expect(surface.tab().layers).toBe(before.layers);
      expect(surface.tab().history).toBe(before.history);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
    } finally {
      await surface.close();
    }
  });

  it.each([["allocate", false], ["draw", false], ["draw", true]] as const)(
    "cancels on preview %s failure (pointerup before frame: %s) and accepts the next stroke",
    async (phase, earlyRelease) => {
      const { failNextPreview } = mockCanvases();
      const surface = await mountSurface({ decode: async () => bitmap(10, 3) });
      try {
        await act(async () => surface.setTool("eraser"));
        await surface.select(Promise.resolve(bitmap(8, 1)));
        const before = surface.tab();
        const original = surface.preview(1, 1);
        expect(original[3]).toBe(255);
        await act(async () => {
          surface.pointer("pointerdown", 4);
          expect(surface.tab().painting).toBe(true);
          failNextPreview(phase);
          if (earlyRelease) surface.pointer("pointerup", 4);
        });
        await act(frame);
        expect(surface.release).toHaveBeenCalledExactlyOnceWith(1);
        expect(surface.tab()).toMatchObject({ painting: false, pendingStroke: null, generation: before.generation });
        expect(surface.tab().notice?.code).toBe(phase === "allocate" ? "canvas_no_context" : "canvas_operation_failed");
        expect(surface.preview(1, 1)).toEqual(original);
        if (!earlyRelease) await act(async () => surface.pointer("pointerup", 4));
        expect(surface.tab().history).toBe(before.history);
        expect(surface.save).not.toHaveBeenCalled();
        expect(surface.upload).not.toHaveBeenCalled();
        expect(surface.encode).not.toHaveBeenCalled();

        await act(async () => {
          surface.pointer("pointerdown", 4);
          surface.pointer("pointerup", 4);
          expect(await surface.flush()).toBe(true);
        });
        expect(surface.capture).toHaveBeenCalledTimes(2);
        expect(surface.release).toHaveBeenCalledTimes(2);
        expect(surface.save).toHaveBeenCalledOnce();
      } finally {
        await surface.close();
      }
    },
  );

  it("recovers after both the stroke preview and the immediate restoration fail", async () => {
    const { failNextPreview } = mockCanvases();
    const surface = await mountSurface({ decode: async () => bitmap(10, 3) });
    try {
      await act(async () => surface.setTool("eraser"));
      await surface.select(Promise.resolve(bitmap(8, 1)));
      const before = surface.tab();
      const original = surface.preview(1, 1);
      await act(async () => {
        surface.pointer("pointerdown", 4);
        expect(surface.tab().painting).toBe(true);
        failNextPreview("draw", 2);
      });
      await act(frame);
      expect(surface.release).toHaveBeenCalledExactlyOnceWith(1);
      expect(surface.tab()).toMatchObject({ painting: false, pendingStroke: null, generation: before.generation });
      expect(surface.tab().history).toBe(before.history);
      expect(surface.save).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.encode).not.toHaveBeenCalled();

      await act(async () => surface.pointer("pointerup", 4));
      failNextPreview("draw");
      await act(async () => {
        surface.pointer("pointerdown", 4);
        surface.pointer("pointerup", 4);
      });
      expect(surface.capture).toHaveBeenCalledExactlyOnceWith(1);
      expect(surface.release).toHaveBeenCalledExactlyOnceWith(1);
      expect(surface.tab()).toMatchObject({ painting: false, pendingStroke: null, generation: before.generation, revision: before.revision });
      expect(surface.tab().history).toBe(before.history);
      expect(surface.encode).not.toHaveBeenCalled();
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();

      await act(async () => {
        surface.pointer("pointerdown", 4);
        expect(surface.preview(1, 1)).toEqual(original);
        surface.pointer("pointerup", 4);
        expect(await surface.flush()).toBe(true);
      });
      expect(surface.capture).toHaveBeenCalledTimes(2);
      expect(surface.release).toHaveBeenCalledTimes(2);
      expect(surface.save).toHaveBeenCalledOnce();
    } finally {
      await surface.close();
    }
  });

  it("announces mask preparation and failures without disrupting focus or history shortcuts", async () => {
    mockCanvases();
    const surface = await mountSurface({ kind: "raster", workspace: true, decode: async () => bitmap(10, 3) });
    const overrides = currentOverrides();
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    try {
      await act(async () => {
        setKeys("undo", ["Ctrl+U"]);
        setKeys("redo", ["Ctrl+Shift+U"]);
      });
      const attempt = () => act(async () => { surface.pointer("pointerdown", 4); surface.pointer("pointerup", 4); });
      let rejectMask!: (error: Error) => void;
      await surface.select(new Promise((_resolve, reject) => { rejectMask = reject; }));
      await attempt();
      const status = surface.host.querySelector(".cv-status[role='status']");
      expect(status?.textContent).toBe(en.canvas.working);
      expect(surface.host.querySelector(".cv-status[role='alert']")).toBeNull();
      expect(surface.tab().notice).toEqual({ code: "canvas_mask_loading", detail: en.canvas.working });

      await act(async () => rejectMask(new Error("Invalid PNG")));
      expect(surface.host.querySelector(".cv-status[role='status']")).toBeNull();
      const alert = surface.host.querySelector(".cv-status[role='alert']");
      expect(alert?.textContent).toBe(en.canvas.tool.selectionFailed);
      expect(surface.tab().notice).toEqual({ code: "canvas_mask_decode", detail: en.canvas.tool.selectionFailed });
      await attempt();
      expect(surface.capture).not.toHaveBeenCalled();
      expect(surface.encode).not.toHaveBeenCalled();

      let resolveStale!: (mask: ReturnType<typeof bitmap>) => void;
      await surface.select(new Promise<ReturnType<typeof bitmap>>((resolve) => { resolveStale = resolve; }));
      let resolveReplacement!: (mask: ReturnType<typeof bitmap>) => void;
      await surface.select(new Promise<ReturnType<typeof bitmap>>((resolve) => { resolveReplacement = resolve; }));
      const stale = bitmap(8, 1);
      await act(async () => resolveStale(stale));
      expect(stale.close).toHaveBeenCalledOnce();
      await attempt();
      expect(surface.tab().notice?.code).toBe("canvas_mask_loading");
      expect(surface.capture).not.toHaveBeenCalled();
      expect(surface.tab()).toMatchObject({ painting: false, generation: 0, pendingStroke: null });
      expect(surface.upload).not.toHaveBeenCalled();
      expect(surface.save).not.toHaveBeenCalled();
      const dismiss = surface.host.querySelector<HTMLButtonElement>(".cv-status[role='status'] button");
      if (!dismiss) throw new Error("Expected the mask notice dismiss button");
      dismiss.focus();
      expect(document.activeElement).toBe(dismiss);

      await act(async () => resolveReplacement(bitmap(8, 1)));
      expect(surface.tab().notice).toBeNull();
      expect(surface.host.querySelector(".cv-status")).toBeNull();
      expect(document.activeElement).toBe(surface.viewport);
      await act(async () => {
        surface.pointer("pointerdown", 2);
        surface.pointer("pointerup", 4);
        expect(await surface.flush()).toBe(true);
      });
      expect(surface.capture).toHaveBeenCalledOnce();
      expect(surface.tab()).toMatchObject({ notice: null, generation: 1, saved: 1 });
      expect(surface.save).toHaveBeenCalledOnce();

      const wrongSize = bitmap(2, 1);
      await surface.select(Promise.resolve(wrongSize));
      await attempt();
      expect(wrongSize.close).toHaveBeenCalledOnce();
      expect(surface.tab().notice).toEqual({
        code: "canvas_mask_size_mismatch",
        detail: "The selection mask is 2 × 1, but the canvas is 8 × 1. Clear the selection and select the area again.",
      });
      surface.decodeBitmap.mockClear();
      for (const bounds of [
        { ...selectionBounds, x: 10 }, { ...selectionBounds, x: 7 },
        { ...selectionBounds, width: 0 }, { ...selectionBounds, y: 0.5 }, { ...selectionBounds, width: NaN },
      ]) {
        await surface.select(Promise.resolve(bitmap(8, 1)), bounds);
        await attempt();
        expect(surface.tab().notice).toEqual({
          code: "canvas_mask_bounds", detail: `${en.canvasRegion.context.selection_bounds}: ${en.canvas.tool.selectionFailed}`,
        });
      }
      expect(surface.decodeBitmap).not.toHaveBeenCalled();

      const failedDismiss = surface.host.querySelector<HTMLButtonElement>(".cv-status[role='alert'] button");
      if (!failedDismiss) throw new Error("Expected the failed mask notice dismiss button");
      failedDismiss.focus();
      expect(document.activeElement).toBe(failedDismiss);
      await surface.select(Promise.resolve(bitmap(8, 1)));
      expect(surface.tab().notice).toBeNull();
      expect(surface.host.querySelector(".cv-status")).toBeNull();
      expect(document.activeElement).toBe(surface.viewport);

      const workspace = surface.host.querySelector<HTMLElement>(".cv-workspace");
      const undo = workspace?.querySelector<HTMLButtonElement>('.cv-options button[aria-label="Undo"]');
      if (!workspace || !undo) throw new Error("Expected an Undo control inside the workspace");
      const historyKey = (target: HTMLElement, redo = false) => {
        const event = new KeyboardEvent("keydown", { key: redo ? "U" : "u", code: "KeyU",
          ctrlKey: true, shiftKey: redo, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      document.body.append(modal);
      await act(async () => { expect(historyKey(surface.viewport)).toBe(false); });
      expect(surface.checkout).not.toHaveBeenCalled();
      modal.remove();
      await act(async () => {
        undo.focus();
        expect(document.activeElement).toBe(undo);
        expect(historyKey(undo)).toBe(true);
        expect(document.activeElement).toBe(workspace);
      });
      expect(surface.tab().head).toBe("root");
      const restoredViewport = workspace.querySelector<HTMLElement>(".cv-viewport");
      if (!restoredViewport) throw new Error("Expected a viewport after checkout");
      await act(async () => {
        restoredViewport.focus();
        expect(historyKey(restoredViewport, true)).toBe(true);
      });
      expect(surface.tab().head).toBe("stroke");
      expect(surface.checkout.mock.calls.map(([, , step]) => step)).toEqual(["root", "stroke"]);
    } finally {
      modal.remove();
      await surface.close();
      restoreKeyOverrides(overrides);
    }
  });
});

const happyDom = "happyDOM" in window || /HappyDOM/i.test(navigator.userAgent);
describe.skipIf(happyDom)("canvas selection PNG in a browser", () => {
  it.each([
    { op: "svg:dst-in", isolated: false },
    { op: "svg:dst-atop", isolated: false },
    { op: "svg:dst-in", isolated: true },
  ])("matches full composition for partial source damage with $op (isolated: $isolated)", ({ op, isolated }) => {
    const size = { width: 280, height: 16 };
    const view = { scale: 1.25, x: 3.5, y: 2.25 };
    const damage = { x: 168, y: 9, width: 12, height: 10 };
    const source = drawing(260, 6);
    source.fillStyle = "#183c60";
    source.fillRect(0, 0, 128, 6);
    source.fillStyle = "#ac6424";
    source.fillRect(128, 0, 132, 6);
    const tile = drawing(128, 6);
    tile.drawImage(source.canvas, 0, 0, 128, 6, 0, 0, 128, 6);
    tile.globalCompositeOperation = "destination-out";
    tile.globalAlpha = 128 / 255;
    tile.fillRect(127, 3, 1, 1);
    const backdrop = drawing(size.width, size.height);
    backdrop.fillStyle = "#dea6c4";
    backdrop.fillRect(0, 0, size.width, size.height);
    const groupFill = drawing(size.width, size.height);
    groupFill.fillStyle = "#238e59";
    groupFill.fillRect(0, 0, size.width, size.height);
    const base = { kind: "layer" as const, x: 8, y: 4, png: { hash: "base" }, name: "Base", visible: true, opacity: 1, op };
    const background = { ...base, x: 0, y: 0, png: { hash: "backdrop" }, name: "Backdrop", op: "svg:src-over" };
    const group = { kind: "stack" as const, isolated: true, name: "Group", visible: true, opacity: 0.6, op: "svg:src-over",
      children: [base, { ...background, png: { hash: "group-fill" }, name: "Group fill" }] };
    const doc: EditorDescriptor = { ...size, merged: { hash: "merged" }, work_ids: [], stack: [isolated ? group : base, background] };
    const baseTag: LayerTag = { id: "base", kind: "stroke", locked: false };
    const backdropTag: LayerTag = { id: "backdrop", kind: "raster", locked: false };
    const tags: EditorMetadata = { version: 1, layers: [
      isolated ? { id: "group", kind: "group", locked: false, children: [baseTag, { ...backdropTag, id: "group-fill" }] } : baseTag,
      backdropTag,
    ] };
    const images = new Map([["base", source.canvas], ["backdrop", backdrop.canvas], ["group-fill", groupFill.canvas]]);
    const lookup = (_media: HashRef | Blob, id: string) => {
      const image = images.get(id);
      if (!image) throw new Error(`Unexpected fixture layer: ${id}`);
      return image;
    };
    const ink = { id: "base", x: base.x, y: base.y, tiled: {
      width: source.canvas.width, height: source.canvas.height, source: source.canvas, changed: new Map([[0, tile.canvas]]),
    } };
    const local = drawing(360, 24);
    const full = drawing(local.canvas.width, local.canvas.height);
    const pixels = (context: CanvasRenderingContext2D) => context.getImageData(0, 0, local.canvas.width, local.canvas.height).data;
    renderDocument(local, doc, tags, lookup, view);
    const before = pixels(local);
    renderDocument(local, doc, tags, lookup, view, 1, ink, [damage]);
    renderDocument(full, doc, tags, lookup, view, 1, ink);
    const after = pixels(local);
    expect(after).not.toEqual(before);
    expect(after).toEqual(pixels(full));
    const outsideSource = (18 * local.canvas.width + 173) * 4;
    expect([...after.slice(outsideSource, outsideSource + 4)]).toEqual(isolated ? [222, 166, 196, 255] : [0, 0, 0, 0]);
  });

  const cases = ["brush", "eraser"].flatMap(tool => [1, 1.25].flatMap(scale => [false, true].map(attached => (
    { tool, scale, attached }
  ))));
  it.each(cases)(
    "matches the saved $tool PNG at $scale zoom across edited and unchanged seams (attached mask: $attached)",
    async ({ tool, scale, attached }) => {
      const decode = window.createImageBitmap.bind(window);
      const size = { width: 512, height: 6 };
      const viewportWidth = size.width + 192;
      const viewportHeight = size.height + 96;
      const selection = { x: 126, y: 1, width: 1, height: 4 };
      const softRow = 3;
      const source = drawing(size.width + 2, size.height + 2);
      for (let x = 0; x < source.canvas.width; x += 128) {
        source.fillStyle = x % 256 === 0 ? "#183c60" : "#ac6424";
        source.fillRect(x, 0, 128, source.canvas.height);
      }
      const original = source.getImageData(0, 0, source.canvas.width, source.canvas.height).data;
      const base = await encodePng(source.canvas);
      const mask = drawing(size.width, size.height);
      mask.fillStyle = "#ffffff";
      mask.fillRect(selection.x, selection.y, selection.width, selection.height);
      mask.fillStyle = "#808080";
      mask.fillRect(selection.x, softRow, selection.width, 1);
      const first = await decode(await encodePng(mask.canvas));
      mask.fillStyle = "#ffffff";
      mask.fillRect(0, 0, size.width, size.height);
      const replacement = await decode(await encodePng(mask.canvas));
      const layerMask = drawing(source.canvas.width, source.canvas.height);
      layerMask.fillStyle = "#aaaaaa";
      layerMask.fillRect(0, 0, layerMask.canvas.width, layerMask.canvas.height);
      layerMask.fillStyle = "#ffffff";
      layerMask.fillRect(128, 0, 128, layerMask.canvas.height);
      const backdrop = drawing(source.canvas.width, source.canvas.height);
      backdrop.fillStyle = "#dea6c4";
      backdrop.fillRect(0, 0, backdrop.canvas.width, backdrop.canvas.height);
      const additional = attached ? { mask: await encodePng(layerMask.canvas), backdrop: await encodePng(backdrop.canvas) } : undefined;
      const surface = await mountSurface({ size, base, decode, native: true, viewportWidth, viewportHeight, attached: additional });
      try {
        await act(async () => { surface.setTool(tool); if (scale !== 1) surface.zoom(scale); await frame(); });
        const transform = surface.transform();
        expect(transform.scale).toBeCloseTo(scale, 8);
        expect(transform.x % 1).toBeCloseTo(2 * (scale - 1), 8);
        expect(transform.y % 1).toBeCloseTo(scale - 1, 8);
        await surface.select(Promise.resolve(first), selection);
        const unchanged = surface.preview();
        await act(async () => {
          surface.pointer("pointerdown", selection.x, 2);
          await frame();
        });
        await surface.select(Promise.resolve(replacement), { x: 0, y: 0, ...size });
        await act(async () => surface.pointer("pointermove", selection.x, softRow));
        await act(frame);
        expect(surface.encode).not.toHaveBeenCalled();
        const preview = surface.preview();
        expect(preview).not.toEqual(unchanged);
        await act(async () => {
          surface.pointer("pointerup", selection.x, softRow);
          expect(await surface.flush()).toBe(true);
        });
        expect(surface.encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
        expect(surface.save).toHaveBeenCalledOnce();
        const savedTab = surface.tab();
        expect(savedTab.history.steps.map((step) => step.id)).toEqual(["root", "stroke"]);
        expect(savedTab.layers.map(layer => layer.id)).toEqual(attached ? ["attached-mask", "base", "backdrop"] : ["base"]);
        const [upload] = surface.upload.mock.calls;
        if (!upload) throw new Error("Expected a layer upload");
        const [saved] = upload;
        expect(saved.type).toBe("image/png");
        const decoded = await decode(saved);
        const attachment = additional && await decode(additional.mask);
        const background = additional && await decode(additional.backdrop);
        try {
          expect([decoded.width, decoded.height]).toEqual([source.canvas.width, source.canvas.height]);
          const raster = drawing(decoded.width, decoded.height);
          raster.drawImage(decoded, 0, 0);
          const rgba = raster.getImageData(0, 0, decoded.width, decoded.height).data;
          const inStroke = ((2 + 1) * decoded.width + selection.x + 1) * 4;
          const softEdge = ((softRow + 1) * decoded.width + selection.x + 1) * 4;
          expect([...rgba.slice(inStroke, inStroke + 4)]).toEqual(tool === "brush" ? [224, 164, 56, 255] : [0, 0, 0, 0]);
          expect([...rgba.slice(softEdge, softEdge + 4)]).toEqual(tool === "brush" ? [124, 112, 76, 255] : [24, 60, 96, 127]);
          const outside = rgba.slice();
          for (let y = selection.y; y < selection.y + selection.height; y++) {
            const x = ((y + 1) * decoded.width + selection.x + 1) * 4;
            outside.set(original.subarray(x, x + 4), x);
          }
          expect(outside).toEqual(original);
          const coverage = attachment && maskCoverage(attachment);
          const committed = drawing(viewportWidth, viewportHeight);
          renderDocument(committed, savedTab.descriptor, savedTab.tags, (_media, id, coverageOnly) => {
            if (id === "attached-mask" && coverageOnly) return coverage;
            if (id === "backdrop") return background;
            if (id === "base") return decoded;
            throw new Error(`Unexpected fixture layer: ${id}`);
          }, transform);
          const savedPreview = committed.getImageData(0, 0, viewportWidth, viewportHeight).data;
          const y = Math.floor(transform.y + 2.5 * scale);
          const atSeam = (pixels: Uint8ClampedArray, seam: number) => {
            const x = Math.floor(transform.x + seam * scale);
            const start = (y * viewportWidth + x - 2) * 4;
            return pixels.slice(start, start + 5 * 4);
          };
          expect(atSeam(preview, 127)).not.toEqual(atSeam(unchanged, 127));
          expect(atSeam(preview, 127)).toEqual(atSeam(savedPreview, 127));
          expect(atSeam(preview, 255)).toEqual(atSeam(unchanged, 255));
          expect(atSeam(preview, 255)).toEqual(atSeam(savedPreview, 255));
          expect(preview).toEqual(savedPreview);
        } finally {
          decoded.close();
          attachment?.close();
          background?.close();
        }
      } finally {
        await surface.close();
      }
    },
  );
});
