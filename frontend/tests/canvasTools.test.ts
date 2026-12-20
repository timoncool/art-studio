import { act, createElement, Fragment, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import CanvasSurface, { type PixelSample, type SurfaceApi } from "../src/components/canvas/CanvasSurface";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";
import RegionTools from "../src/components/canvas/region/RegionTools";
import { regionApi, vision, type Host as RegionHost } from "../src/components/canvas/region/regionApi";
import { DEFAULT_AREA, prepareRun, registeredMask, useRegion } from "../src/components/canvas/region/regionState";
import { cutoutBacking, cutoutPng } from "../src/components/canvas/cutout/cutoutPixels";
import ToolsRail from "../src/components/canvas/tools/ToolsRail";
import { brushSelection, brushValue, lassoSelection, rectSelection, selectionMask } from "../src/components/canvas/tools/toolsInput";
import Hotkeys from "../src/components/shell/Hotkeys";
import { art } from "../src/lib/art";
import { resetAllKeys, setKeys } from "../src/lib/keyStore";
import en from "../src/locales/en.json";

type Pixels = { width: number; height: number; data: Uint8ClampedArray };
let bitmaps: WeakMap<Blob, Pixels>;
let root: Root | undefined;
let restoreCanvas: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CSS", { supports: (property: string, value: string) =>
    property === "color" && (value === "transparent" || /^#[\da-f]{6}$/i.test(value)) });
  bitmaps = new WeakMap();
  const backing = new WeakMap<HTMLCanvasElement, Pixels>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const pixels = { width: this.width, height: this.height, data: new Uint8ClampedArray(this.width * this.height * 4) };
    backing.set(this, pixels);
    let offsetX = 0, offsetY = 0;
    let circle = { x: 0, y: 0, radius: 0 };
    const states: { offsetX: number; offsetY: number; operation: string }[] = [];
    const copyOut = (x: number, y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        const start = ((y + row) * pixels.width + x) * 4;
        data.set(pixels.data.subarray(start, start + width * 4), row * width * 4);
      }
      return { width, height, data };
    };
    return {
      canvas: this,
      fillStyle: "black",
      globalCompositeOperation: "source-over",
      save(this: { globalCompositeOperation: string }) {
        states.push({ offsetX, offsetY, operation: this.globalCompositeOperation });
      },
      restore(this: { globalCompositeOperation: string }) {
        const state = states.pop();
        if (!state) throw new Error("Unbalanced canvas state");
        ({ offsetX, offsetY } = state);
        this.globalCompositeOperation = state.operation;
      },
      setLineDash() {}, strokeRect() {}, beginPath() {}, rect() {}, clip() {},
      resetTransform() { offsetX = 0; offsetY = 0; },
      setTransform(_a: number, _b: number, _c: number, _d: number, x: number, y: number) {
        offsetX = x;
        offsetY = y;
      },
      clearRect(x: number, y: number, width: number, height: number) {
        for (let row = y; row < Math.min(pixels.height, y + height); row++) {
          const start = (row * pixels.width + x) * 4;
          pixels.data.fill(0, start, start + Math.min(width, pixels.width - x) * 4);
        }
      },
      fillRect(this: { fillStyle: string }, x: number, y: number, width: number, height: number) {
        const value = this.fillStyle === "white" ? 255 : 0;
        const alpha = this.fillStyle === "transparent" ? 0 : 255;
        for (let row = y; row < y + height; row++) {
          for (let col = x; col < x + width; col++) pixels.data.set([value, value, value, alpha], (row * pixels.width + col) * 4);
        }
      },
      arc(x: number, y: number, radius: number) { circle = { x, y, radius }; },
      fill(this: { fillStyle: string }) {
        const color = Number.parseInt(this.fillStyle.slice(1), 16);
        const rgba = [color >> 16, (color >> 8) & 255, color & 255, 255];
        for (let row = 0; row < pixels.height; row++) {
          for (let col = 0; col < pixels.width; col++) {
            if (Math.hypot(col + 0.5 - circle.x, row + 0.5 - circle.y) <= circle.radius) {
              pixels.data.set(rgba, (row * pixels.width + col) * 4);
            }
          }
        }
      },
      getImageData: copyOut,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData(image: Pixels, x = 0, y = 0) {
        for (let row = 0; row < image.height; row++) {
          const start = row * image.width * 4;
          pixels.data.set(image.data.subarray(start, start + image.width * 4), ((y + row) * pixels.width + x) * 4);
        }
      },
      drawImage(this: { globalCompositeOperation: string }, image: Pixels | HTMLCanvasElement, ...args: number[]) {
        const source = image instanceof HTMLCanvasElement ? backing.get(image) : image;
        if (!source) throw new Error("Missing source pixels");
        const [sx, sy, sw, sh, x, y] = args.length === 8
          ? args : [0, 0, source.width, source.height, args[0] ?? 0, args[1] ?? 0];
        for (let row = 0; row < sh; row++) {
          for (let col = 0; col < sw; col++) {
            const destX = Math.round(x + offsetX + col), destY = Math.round(y + offsetY + row);
            if (destX < 0 || destX >= pixels.width || destY < 0 || destY >= pixels.height) continue;
            const incoming = ((sy + row) * source.width + sx + col) * 4;
            const outgoing = (destY * pixels.width + destX) * 4;
            const rgba = source.data.slice(incoming, incoming + 4);
            if (this.globalCompositeOperation === "source-in") {
              rgba[3] *= pixels.data[outgoing + 3] / 255;
              pixels.data.set(rgba, outgoing);
            } else if (rgba[3]) pixels.data.set(rgba, outgoing);
          }
        }
      },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    const pixels = backing.get(this);
    if (!pixels) throw new Error("Missing drawing stub");
    callback(storePixels(pixels));
  });
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    const bitmap = bitmaps.get(blob);
    if (!bitmap) throw new Error("Missing image stub");
    return { ...bitmap, close: vi.fn() };
  });
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  restoreCanvas?.();
  restoreCanvas = undefined;
  document.body.replaceChildren();
  resetAllKeys();
  useRegion.setState({ documents: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function storePixels(pixels: Pixels): Blob {
  const blob = new Blob([], { type: "image/png" });
  bitmaps.set(blob, { ...pixels, data: pixels.data.slice() });
  return blob;
}

function coverage(blob: Blob): number[][] {
  const pixels = bitmaps.get(blob);
  if (!pixels) throw new Error("Missing mask stub");
  const { width, height, data } = pixels;
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => data[(y * width + x) * 4]));
}

describe("document masks", () => {
  it("paints on the same grayscale mask as automatic selection, measures islands and erases the last pixel", async () => {
    const image = { width: 4, height: 1 };
    const mask = storePixels({ ...image, data: Uint8ClampedArray.of(128, 128, 128, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255) });
    const initial = { mask, bounds: { x: 0, y: 0, width: 1, height: 1 }, areas: 1 };
    const tap = (x: number, subtract: boolean) => ({ points: [{ x, y: 0.5 }], size: 1, subtract });
    const both = await brushSelection(initial, image, tap(3.5, false));
    expect(coverage(both!.mask)).toEqual([[128, 0, 0, 255]]);
    expect(both).toMatchObject({ areas: 2, bounds: { x: 0, y: 0, ...image } });
    const right = await brushSelection(both, image, tap(0.5, true));
    expect(right).toMatchObject({ areas: 1, bounds: { x: 3, y: 0, width: 1, height: 1 } });
    expect(await brushSelection(right, image, tap(3.5, true))).toBeNull();
    expect(await brushSelection(null, image, tap(0.5, false))).toMatchObject({ areas: 1, bounds: initial.bounds });
    expect(coverage(mask)).toEqual([[128, 0, 0, 0]]);
  });
  it("refines two registered detections, uses the same mask for cutouts and submits it with the edited composite", async () => {
    const size = { width: 7, height: 1 };
    const signal = new AbortController().signal;
    const rgba = (values: number[]) => Uint8ClampedArray.from(values.flatMap(v => [v, v, v, 255]));
    const composite = new Blob(["composite"], { type: "image/png" });
    bitmaps.set(composite, { ...size, data: rgba([10, 20, 30, 40, 50, 60, 70]) });
    const union = storePixels({ ...size, data: rgba([0, 255, 0, 0, 0, 128, 0]) });
    const uploads: Blob[] = [];
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/works/origin") return Response.json({ ...size, id: "origin" });
      if (path === "/inputs" && init.method === "POST") {
        uploads.push(init.body as Blob);
        return Response.json({ ...size, id: "input-" + uploads.length });
      }
      if (path === "/region/edit") {
        requests.push(JSON.parse(String(init.body)));
        return Response.json({ job_id: "edited" }, { status: 202 });
      }
      throw new Error(path);
    });
    const input = vi.spyOn(vision, "input").mockResolvedValue(union);
    const match = await registeredMask(vision, { ...size, union_input_id: "pair",
      masks: [1, 5].map(x => ({ input_id: "instance-" + x, bounds: { x, y: 0, width: 1, height: 1 } })),
    }, size, signal);
    expect(input).toHaveBeenCalledExactlyOnceWith("pair", signal);
    expect(match).toMatchObject({ instances: 2, selection: { areas: 2 } });
    const expanded = await brushSelection(match!.selection, size, { size: 1, subtract: false, points: [{ x: 2.5, y: 0.5 }] });
    const selection = await brushSelection(expanded, size, { size: 1, subtract: true, points: [{ x: 1.5, y: 0.5 }] });
    if (!selection) throw new Error("Missing refined mask");
    expect(selection).toMatchObject({ areas: 2, bounds: { x: 2, y: 0, width: 4, height: 1 } });
    const patch = await cutoutPng(composite, selection.mask, selection.bounds, size);
    const knockout = await cutoutBacking(selection.mask, selection.bounds, size, null);
    const fill = await cutoutBacking(selection.mask, selection.bounds, size, "#dd9933");
    for (const png of [patch, knockout, fill]) {
      expect(Array.from(bitmaps.get(png)!.data.filter((_, i) => i % 4 === 3))).toEqual([255, 0, 0, 128]);
    }
    expect(coverage(patch)).toEqual([[30, 40, 50, 60]]);
    expect(coverage(knockout)).toEqual([[0, 0, 0, 0]]);
    expect(coverage(fill)).toEqual([[221, 221, 221, 221]]);
    const layer = { name: "Base", kind: "raster" as const, x: 0, y: 0, opacity: 1, visible: true, locked: false, meta: {} };
    const stamp = { ...size, incarnation: "edited-tab", generation: 7 };
    const host: RegionHost = {
      doc: { ...size, pid: "project", id: "tab", name: "Canvas", sourceWork: "origin", frame: null,
        layers: [{ ...layer, id: "base" }, { ...layer, id: "cut", name: "Cutout" }] },
      tool: "maskBrush", selection, activeLayerId: "cut", temporaryPan: false, viewport: document.createElement("div"),
      layerPixels: vi.fn(), captureComposite: vi.fn(async () => ({ png: composite, stamp })),
      toDocument: vi.fn(), toViewport: vi.fn(), setTool: vi.fn(), setSelection: vi.fn(), addLayer: vi.fn(),
      undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame: vi.fn(),
    };
    const run = await prepareRun(host, "edit", { model: "test", prompt: "red leaves", strength: 0.7 },
      { ...DEFAULT_AREA, each_area: true }, null, false, signal);
    expect(host.layerPixels).not.toHaveBeenCalled();
    expect(run).toMatchObject({ compositeStamp: stamp, bounds: selection.bounds });
    expect(await regionApi.launch(run, signal)).toMatchObject({ jobs: ["edited"] });
    expect(uploads).toHaveLength(2);
    expect(coverage(uploads[0])).toEqual([[0, 0, 255, 0, 0, 128, 0]]);
    expect(uploads[1]).toBe(composite);
    expect(requests).toEqual([expect.objectContaining({ source_work: "origin", mask_input: "input-1", source_input: "input-2",
      area: expect.objectContaining({ each_area: true }), operation: "edit" })]);
    expect(coverage(union)).toEqual([[0, 255, 0, 0, 0, 128, 0]]);
  });

  it("rasterizes reversed and clipped rectangles using pixel centers", async () => {
    const selection = await rectSelection({ x: 2.5, y: 10 }, { x: -2, y: 0.5 }, 4, 2);
    expect(selection).toMatchObject({ bounds: { x: 0, y: 0, width: 2, height: 2 }, areas: 1 });
    expect(coverage(selection!.mask)).toEqual([[255, 255, 0, 0], [255, 255, 0, 0]]);
    expect(await rectSelection({ x: 0, y: 1 }, { x: 2, y: 1 }, 4, 2)).toBeNull();
  });

  it("keeps lasso offsets and concavity, and ignores degenerate and off-image paths", async () => {
    const path = [{ x: 2, y: 1 }, { x: 8, y: 1 }, { x: 8, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 3 }, { x: 2, y: 3 }];
    const selection = await lassoSelection(path, 5, 3);
    expect(selection).toMatchObject({ bounds: { x: 2, y: 1, width: 3, height: 2 }, areas: 1 });
    expect(coverage(selection!.mask)).toEqual([[0, 0, 0, 0, 0], [0, 0, 255, 255, 255], [0, 0, 255, 0, 0]]);
    expect(await lassoSelection(path.slice(0, 2), 5, 3)).toBeNull();
    expect(await lassoSelection([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 3, y: 3 }], 5, 3)).toBeNull();
    expect(await lassoSelection(path.map(({ x, y }) => ({ x: x + 8, y })), 5, 3)).toBeNull();
    expect(await lassoSelection([...path, ...path], 5, 3)).toBeNull();
  });

  it("keeps a short lasso clipped at the bottom of a tall document", async () => {
    const selection = await lassoSelection([{ x: 0, y: 8191 }, { x: 2, y: 8191 }, { x: 2, y: 8193 }, { x: 0, y: 8193 }], 3, 8192);
    expect(selection).toMatchObject({ bounds: { x: 0, y: 8191, width: 2, height: 1 }, areas: 1 });
    const rows = coverage(selection!.mask);
    expect(rows).toHaveLength(8192);
    expect(rows.slice(-2)).toEqual([[0, 0, 0], [255, 255, 0]]);
  });

  it("starts and expires lasso edges at pixel-center boundaries", async () => {
    const path = [
      { x: 0, y: -1 }, { x: 2, y: -1 }, { x: 2, y: 0.5 }, { x: 4, y: 0.5 },
      { x: 4, y: 2.5 }, { x: 1, y: 2.5 }, { x: 1, y: 5 }, { x: 0, y: 5 },
    ];
    const selection = await lassoSelection(path, 5, 4);
    expect(selection).toMatchObject({ bounds: { x: 0, y: 0, width: 4, height: 4 }, areas: 1 });
    expect(coverage(selection!.mask)).toEqual([
      [255, 255, 255, 255, 0], [255, 255, 255, 255, 0], [255, 0, 0, 0, 0], [255, 0, 0, 0, 0],
    ]);
  });

  it("inverts coverage without filling holes, measures connected areas and validates decoded dimensions", async () => {
    const source = [0, 255, 0, 255, 32, 255, 0, 255, 0];
    const data = Uint8ClampedArray.from(source.flatMap((pixel) => [pixel, pixel, pixel, 255]));
    const blob = storePixels({ width: 3, height: 3, data });
    const selection = await selectionMask(blob, 3, 3, true);
    expect(selection).toMatchObject({ bounds: { x: 0, y: 0, width: 3, height: 3 }, areas: 5 });
    expect(coverage(selection!.mask)).toEqual([[255, 0, 255], [0, 223, 0], [255, 0, 255]]);
    const full = await rectSelection({ x: 0, y: 0 }, { x: 3, y: 3 }, 3, 3);
    expect(await selectionMask(full!.mask, 3, 3, true)).toBeNull();
    await expect(selectionMask(blob, 4, 3)).rejects.toThrow("canvas_mask_size_mismatch");
  });
});

type Props = ComponentProps<typeof ToolsRail>;
type Host = Props["host"];

function sampleWithColor(color: string, rgb: PixelSample["rgb"] = [255, 0, 0]): PixelSample {
  const size = 7;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const inside = new Uint8Array(size * size).fill(1);
  rgba.set([...rgb, color === "transparent" ? 0 : 255], 24 * 4);
  return { size, rgba, inside, rgb, color };
}

async function surfaceTab(size: { width: number; height: number }, raster: Blob) {
  vi.spyOn(documentApi, "media").mockResolvedValue(raster);
  const store = createCanvasStore({
    ...documentApi,
    discover: async () => new Set(documentTools),
    get: async (pid, id): Promise<StoredDocument> => ({
      pid, id, head: "root", active: "root", revision: 1,
      steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }], points: [],
      document: { ...size, merged: { hash: "base" }, work_ids: [], stack: [{
        kind: "layer", name: "Base", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "base" },
      }] },
    }),
  });
  await store.getState().openProject("project", "canvas");
  const state = store.getState();
  expect(state.openProblem).toBeNull();
  if (!state.active) throw new Error("Expected the fixture document to open");
  const previous = useCanvas.getState();
  useCanvas.setState(state, true);
  const unsubscribe = store.subscribe((next) => useCanvas.setState(next, true));
  restoreCanvas = () => {
    unsubscribe();
    useCanvas.setState(previous, true);
  };
  return state.tabs[state.active];
}

async function mount(tool: string, fixture?: { tab: CanvasTab } | { region: Pick<RegionHost, "doc" | "layerPixels"> }) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const area = document.createElement("div");
  area.dataset.keyArea = "canvas";
  const container = document.createElement("div");
  const outside = document.createElement("button");
  const rail = document.createElement("div");
  const options = document.createElement("div");
  const viewport = document.createElement("div");
  viewport.tabIndex = 0;
  const inspector = document.createElement("aside");
  const properties = inspector.appendChild(document.createElement("div"));
  const results = document.createElement("div");
  area.append(rail, options, viewport, inspector, results);
  document.body.append(container, outside, area);
  const slots = { rail, options, viewport, properties, results, inspector };
  if (fixture && "tab" in fixture) {
    Object.defineProperties(viewport, { clientWidth: { value: 100 }, clientHeight: { value: 100 } });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  }
  const capture = new Set<number>();
  Object.assign(viewport, {
    setPointerCapture: (id: number) => { capture.add(id); },
    hasPointerCapture: (id: number) => capture.has(id),
    releasePointerCapture: (id: number) => { capture.delete(id); },
  });
  const reactRoot = createRoot(container);
  root = reactRoot;
  let surface: SurfaceApi | null = null;
  let renderHost!: (next: Host) => void;
  function Harness() {
    const [renderedHost, setRenderedHost] = useState(host);
    const surfaceRef = useRef<SurfaceApi>(null);
    useLayoutEffect(() => { surface = surfaceRef.current; });
    useLayoutEffect(() => { renderHost = setRenderedHost; }, [setRenderedHost]);
    return createElement(Fragment, null,
      fixture && "tab" in fixture && createPortal(createElement(CanvasSurface, { tab: fixture.tab, viewport, ref: surfaceRef }), viewport),
      createElement(ToolsRail, { host: renderedHost, slots }),
      fixture && "region" in fixture && createElement(RegionTools, {
        host: {
          ...renderedHost, ...fixture.region,
          addLayer: vi.fn(), setFrame: vi.fn(), setBusy: vi.fn(), undoLastEdit: vi.fn(),
        }, slots,
      }));
  }
  const change = (patch: Partial<Host>) => {
    host = { ...host, ...patch };
    renderHost(host);
  };
  const setters = {
    tool: vi.fn((tool: string) => change({ tool })),
    brush: vi.fn((patch: Partial<Host["settings"]>) => change({ settings: { ...host.settings, ...patch } })),
    pan: vi.fn((temporaryPan: boolean) => change({ temporaryPan })),
    selection: vi.fn((selection: Host["selection"]) => change({ selection })),
  };
  const sample = vi.fn<Host["sampleNeighborhood"]>(async (point) => {
    if (fixture && "tab" in fixture) {
      if (!surface) throw new Error("Canvas surface is not mounted");
      return surface.sample(point);
    }
    return sampleWithColor("#ff0000");
  });
  let host: Host = {
    doc: fixture ? ("tab" in fixture ? fixture.tab.doc : fixture.region.doc)
      : { pid: "project", id: "canvas", width: 6, height: 4, layers: [] },
    viewport, selection: null, tool, settings: { size: 512, hardness: 0.8, opacity: 1, foreground: "#112233", background: "#aabbcc" },
    activeLayerId: null, temporaryPan: false,
    setTool: setters.tool, setBrush: setters.brush, setTemporaryPan: setters.pan, setSelection: setters.selection,
    fit: vi.fn(), actual: vi.fn(),
    toDocument: (x, y) => surface ? surface.toDocument(x, y) : { x: (x - 20) / 2, y: (y - 40) / 2 },
    toViewport: (point) => surface ? surface.toViewport(point) : { x: point.x * 2 + 20, y: point.y * 2 + 40 },
    sampleNeighborhood: sample,
  };
  await act(async () => reactRoot.render(createElement(I18nextProvider, { i18n },
    createElement(Fragment, null, createElement(Hotkeys), createElement(Harness)))));
  return { rail, options, viewport, outside, sample, setters, change, host: () => host, inspector, surface: () => surface };
}

function key(target: EventTarget, code: string, key: string, options?: KeyboardEventInit, type = "keydown") {
  return target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, code, key, ...options }));
}

function pointer(target: HTMLElement, type: string, clientX: number, clientY: number, options?: PointerEventInit) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, button: 0, clientX, clientY, ...options }));
}

describe("manual tools with a focused mock canvas host", () => {
  it("selects portaled tools, clamps brush ranges and swaps or resets colors", async () => {
    const { rail, options, setters, host, change } = await mount("move");
    const brush = rail.querySelector<HTMLButtonElement>('button[aria-label="Brush"]')!;
    expect(rail.querySelectorAll("button")).toHaveLength(7);
    await act(async () => { brush.focus(); brush.click(); });
    expect(brush.getAttribute("aria-pressed")).toBe("true");
    expect(options.querySelectorAll('input[type="number"]')).toHaveLength(3);
    await act(async () => { key(brush, "BracketRight", "]"); });
    expect(setters.brush).toHaveBeenLastCalledWith({ size: 512 });
    expect(brushValue("size", 0)).toBe(1);
    expect(brushValue("hardness", 2)).toBe(1);
    expect(brushValue("opacity", -1)).toBe(0);
    expect(brushValue("size", Number.NaN)).toBeNull();
    expect(brushValue("opacity", Number.POSITIVE_INFINITY)).toBeNull();
    await act(async () => { key(brush, "KeyX", "x"); });
    expect(host().settings).toMatchObject({ foreground: "#aabbcc", background: "#112233" });
    await act(async () => { options.querySelector<HTMLButtonElement>('button[aria-label="Reset colors"]')!.click(); });
    expect(host().settings).toMatchObject({ foreground: "#000000", background: "#ffffff" });

    const layer = { id: "layer", name: "Backdrop", kind: "raster", locked: true, visible: true };
    await act(async () => change({ activeLayerId: layer.id, doc: { ...host().doc, layers: [layer] } }));
    expect(options.querySelector('[role="status"]')?.textContent).toContain("locked");
  });

  it("uses document coordinates after zoom and publishes only after a captured gesture completes", async () => {
    const { viewport, setters, host } = await mount("rect");
    await act(async () => {
      pointer(viewport, "pointerdown", 22, 42);
      pointer(viewport, "pointermove", 26, 46);
    });
    expect(viewport.querySelector("rect")?.getAttribute("width")).toBe("4");
    expect(setters.selection).not.toHaveBeenCalled();
    await act(async () => { pointer(viewport, "pointerup", 26, 46); });
    expect(viewport.querySelector("svg")).toBeNull();
    expect(host().selection).toMatchObject({ bounds: { x: 1, y: 1, width: 2, height: 2 } });
    expect(coverage(host().selection!.mask)[1]).toEqual([0, 255, 255, 0, 0, 0]);

    await act(async () => { key(viewport, "KeyL", "l"); });
    for (const cancel of ["pointercancel", "lostpointercapture"]) {
      await act(async () => {
        pointer(viewport, "pointerdown", 22, 42);
        pointer(viewport, "pointermove", 26, 42);
        pointer(viewport, "pointermove", 26, 46);
      });
      expect(viewport.querySelector("polygon")?.getAttribute("fill-rule")).toBe("evenodd");
      await act(async () => {
        pointer(viewport, cancel, 26, 46);
        pointer(viewport, "pointerup", 22, 46);
      });
      expect(viewport.querySelector("svg")).toBeNull();
    }
    expect(setters.selection).toHaveBeenCalledTimes(1);

    await act(async () => { key(viewport, "KeyA", "a", { ctrlKey: true }); });
    expect(host().selection?.bounds).toEqual({ x: 0, y: 0, width: 6, height: 4 });
    await act(async () => { key(viewport, "KeyI", "I", { ctrlKey: true, shiftKey: true }); });
    expect(host().selection).toBeNull();
    await act(async () => { key(viewport, "KeyD", "d", { ctrlKey: true }); });
    expect(setters.selection).toHaveBeenLastCalledWith(null);
  });

  it("reports the mismatched mask dimensions and keeps encoding failures distinct", async () => {
    const { viewport, options, setters, change } = await mount("rect");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const wrongSize = await rectSelection({ x: 0, y: 0 }, { x: 2, y: 3 }, 2, 3);
    await act(async () => {
      change({ selection: wrongSize });
      viewport.focus();
    });
    await act(async () => { key(viewport, "KeyI", "I", { ctrlKey: true, shiftKey: true }); });
    const status = options.querySelector('[role="status"]');
    expect(status?.textContent).toContain("The selection mask is 2 × 3, but the canvas is 6 × 4. Clear the selection and select the area again.");
    expect(error).toHaveBeenLastCalledWith(expect.objectContaining({
      code: "canvas_mask_size_mismatch", actual: { width: 2, height: 3 }, expected: { width: 6, height: 4 },
    }));

    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((callback) => callback(null));
    await act(async () => { key(viewport, "KeyA", "a", { ctrlKey: true }); });
    expect(status?.textContent).toBe("The selection could not be created. Try selecting again.");
    expect(error).toHaveBeenLastCalledWith(expect.objectContaining({ message: "canvas_mask_encode_failed" }));
    expect(setters.selection).not.toHaveBeenCalled();
  });

  it.each(["unchanged", "deselect", "replace", "tab", "incarnation"])("orders queued Inverts with the selection scope %s", async (scope) => {
    const { viewport, setters, host, change } = await mount("rect");
    const initial = (await rectSelection({ x: 1, y: 1 }, { x: 3, y: 3 }, 6, 4))!;
    const replacement = await rectSelection({ x: 3, y: 2 }, { x: 5, y: 4 }, 6, 4);
    await act(async () => {
      change({ selection: initial });
      viewport.focus();
    });

    const toBlob = vi.mocked(HTMLCanvasElement.prototype.toBlob);
    const encode = toBlob.getMockImplementation()!;
    const encodesBefore = toBlob.mock.calls.length;
    let finishEncoding!: () => void;
    toBlob.mockImplementationOnce(function (this: HTMLCanvasElement, callback, type, quality) {
      finishEncoding = () => encode.call(this, callback, type, quality);
    });
    await act(async () => {
      key(viewport, "KeyI", "I", { ctrlKey: true, shiftKey: true });
      key(viewport, "KeyI", "I", { ctrlKey: true, shiftKey: true });
    });
    expect(toBlob.mock.calls).toHaveLength(encodesBefore + 1);
    expect(setters.selection).not.toHaveBeenCalled();

    await act(async () => {
      if (scope === "deselect") key(viewport, "KeyD", "d", { ctrlKey: true });
      if (scope === "replace") change({ selection: replacement });
      if (scope === "tab") change({ doc: { ...host().doc, id: "another tab" }, selection: null });
      if (scope === "incarnation") change({ setSelection: vi.fn(), selection: null });
    });
    await act(async () => finishEncoding());

    if (scope === "unchanged") {
      expect(setters.selection).toHaveBeenCalledTimes(2);
      const [inverted, restored] = setters.selection.mock.calls.map(([selection]) => coverage(selection!.mask));
      expect(inverted).toEqual(coverage(initial.mask).map((row) => row.map((pixel) => 255 - pixel)));
      expect(restored).toEqual(coverage(initial.mask));
      expect(toBlob.mock.calls).toHaveLength(encodesBefore + 2);
    } else {
      expect(toBlob.mock.calls).toHaveLength(encodesBefore + 1);
      expect(setters.selection.mock.calls).toEqual(scope === "deselect" ? [[null]] : []);
      expect(host().selection).toBe(scope === "replace" ? replacement : null);
      if (scope === "incarnation") expect(host().setSelection).not.toHaveBeenCalled();
    }
  });

  it.each(["brush", "pan", "tab"])("handles a switch to %s during selection encoding", async (destination) => {
    const { viewport, setters, host, change } = await mount("rect");
    const encode = vi.mocked(HTMLCanvasElement.prototype.toBlob).getMockImplementation()!;
    let finishEncoding!: () => void;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(function (this: HTMLCanvasElement, callback, type, quality) {
      finishEncoding = () => encode.call(this, callback, type, quality);
    });
    await act(async () => {
      pointer(viewport, "pointerdown", 22, 42);
      pointer(viewport, "pointerup", 26, 46);
    });
    expect(setters.selection).not.toHaveBeenCalled();
    await act(async () => {
      if (destination === "brush") key(viewport, "KeyB", "b");
      else if (destination === "pan") key(viewport, "Space", " ");
      else change({ doc: { ...host().doc, id: "another tab" } });
    });
    await act(async () => finishEncoding());
    if (destination === "tab") expect(setters.selection).not.toHaveBeenCalled();
    else expect(host().selection?.bounds).toEqual({ x: 1, y: 1, width: 2, height: 2 });
    if (destination === "pan") {
      expect(host().temporaryPan).toBe(true);
      await act(async () => root?.unmount());
      root = undefined;
      expect(setters.pan.mock.calls).toEqual([[true], [false]]);
    }
  });

  it("discards superseded and cross-tab eyedropper results and reports transparent or failed samples", async () => {
    const supports = vi.fn((property: string, value: string) =>
      property === "color" && (value === "transparent" || /^#[\da-f]{6}$/i.test(value)));
    vi.stubGlobal("CSS", { supports });
    const { viewport, options, sample, setters, host, change } = await mount("eyedropper");
    let resolveFirst!: (pixels: PixelSample) => void;
    const first = new Promise<PixelSample>((resolve) => { resolveFirst = resolve; });
    sample.mockReturnValueOnce(first).mockResolvedValueOnce(sampleWithColor("#ff0000"));
    const click = (x: number) => {
      pointer(viewport, "pointerdown", x, 44);
      pointer(viewport, "pointerup", x, 44);
    };
    await act(async () => { click(22); click(24); });
    expect(sample.mock.calls).toEqual([[{ x: 1, y: 2 }], [{ x: 2, y: 2 }]]);
    expect(setters.brush).toHaveBeenCalledExactlyOnceWith({ foreground: "#ff0000" });
    await act(async () => resolveFirst(sampleWithColor("#00ff00", [0, 255, 0])));
    expect(host().settings.foreground).toBe("#ff0000");

    let resolveStale!: (pixels: PixelSample) => void;
    const stale = new Promise<PixelSample>((resolve) => { resolveStale = resolve; });
    sample.mockReturnValueOnce(stale);
    await act(async () => click(22));
    await act(async () => change({ doc: { ...host().doc, id: "another tab" } }));
    await act(async () => resolveStale(sampleWithColor("#00ff00", [0, 255, 0])));
    expect(setters.brush).toHaveBeenCalledTimes(1);

    sample.mockResolvedValueOnce(sampleWithColor("transparent", [0, 0, 0])).mockRejectedValueOnce(new Error("sample unavailable"))
      .mockResolvedValueOnce(sampleWithColor("not-a-css-color"));
    const status = options.querySelector('[role="status"]');
    await act(async () => click(22));
    expect(status?.textContent).toBe(en.canvas.tool.sampleTransparent);
    await act(async () => click(18));
    expect(status?.textContent).toBe(en.canvas.tool.sampleUnavailable);
    expect(sample).toHaveBeenCalledTimes(4);
    await act(async () => click(22));
    expect(status?.textContent).toBe("The canvas operation failed: sample unavailable (canvas_operation_failed).");
    await act(async () => click(22));
    expect(supports).toHaveBeenCalledWith("color", "not-a-css-color");
    expect(status?.textContent).toBe("The canvas operation failed: canvas_sample_color_invalid (canvas_operation_failed).");
    expect(setters.brush).toHaveBeenCalledTimes(1);
    expect(host().settings).toMatchObject({ foreground: "#ff0000", background: "#aabbcc" });
  });

  it.each(["i", "Alt"])("shows a real composited neighborhood with %s while a stroke is pending", async (shortcut) => {
    const size = { width: 3, height: 1 };
    const rgba = new Uint8ClampedArray([0, 255, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255]);
    const base = rgba.slice();
    base.set([255, 255, 255, 255], 4);
    const raster = storePixels({ ...size, data: base });
    const stroke = document.createElement("canvas");
    stroke.width = 1;
    stroke.height = 1;
    const context = stroke.getContext("2d")!;
    const painted = context.createImageData(1, 1);
    painted.data.set(rgba.subarray(4, 8));
    context.putImageData(painted, 0, 0);
    const tab = await surfaceTab(size, raster);
    const pendingStroke = { id: null, x: 1, y: 0, raster: stroke, generation: tab.generation, name: "Stroke" };
    const { viewport, outside, sample, host } = await mount("brush", { tab: { ...tab, pendingStroke } });
    const press = (target: HTMLElement) => shortcut === "Alt"
      ? key(target, "AltLeft", shortcut, { altKey: true }) : key(target, "KeyI", shortcut);
    await act(async () => {
      outside.focus();
      press(outside);
      pointer(viewport, "pointermove", 50, 50);
    });
    expect(sample).not.toHaveBeenCalled();

    await act(async () => {
      viewport.focus();
      press(viewport);
    });
    for (const [x, red, green, blue] of [[49, 0, 255, 0], [51, 0, 0, 255], [50, 255, 0, 0]]) {
      await act(async () => { pointer(viewport, "pointermove", x, 50); });
      expect(viewport.querySelector(".canvas-pixel-loupe")?.textContent).toBe(`RGB(${red}, ${green}, ${blue})`);
    }
    const result: PixelSample = await sample.mock.results.at(-1)!.value;
    expect(Array.from(result.rgba.slice(23 * 4, 26 * 4))).toEqual(Array.from(rgba));
    expect(Array.from(result.inside.slice(21, 28))).toEqual([0, 0, 1, 1, 1, 0, 0]);
    expect(Array.from(result.inside).reduce((sum, value) => sum + value, 0)).toBe(3);
    const grid = viewport.querySelector(".canvas-pixel-grid")!;
    expect(grid.children).toHaveLength(49);
    expect(grid.children[22].getAttribute("data-outside")).toBe("true");
    expect((grid.children[23] as HTMLElement).style.backgroundColor).toMatch(/^rgba?\(0, 255, 0(?:, 1)?\)$/);
    expect(grid.children[24].getAttribute("data-center")).toBe("true");
    expect((grid.children[25] as HTMLElement).style.backgroundColor).toMatch(/^rgba?\(0, 0, 255(?:, 1)?\)$/);
    expect(host().tool).toBe(shortcut === "Alt" ? "brush" : "eyedropper");
    expect(host().settings.foreground).toBe("#112233");
  });

  it.each([false, true])("samples an active stroke at the boundary (masked: %s)", async (masked) => {
    const size = { width: 3, height: 1 };
    const green = [0, 255, 0, 255];
    const white = [255, 255, 255, 255];
    const blue = [0, 0, 255, 255];
    const red = [255, 0, 0, 255];
    const raster = storePixels({ ...size, data: new Uint8ClampedArray([...green, ...white, ...blue]) });
    const initial = await surfaceTab(size, raster);
    const bounds = { x: 0, y: 0, ...size };
    const black = [0, 0, 0, 255];
    const mask = storePixels({ ...size, data: new Uint8ClampedArray([...black, ...white, ...black]) });
    useCanvas.getState().changeView(initial.key, {
      tool: "brush",
      settings: { ...initial.settings, foreground: "#ff0000", size: 4, hardness: 1, opacity: 1 },
      selection: masked ? { mask, bounds, areas: 1 } : null,
    });
    const tab = useCanvas.getState().tabs[initial.key];
    const { viewport, surface } = await mount("brush", { tab });
    const api = surface();
    if (!api) throw new Error("Expected a mounted canvas surface");
    const at = { x: 0, y: 0 };
    expect((await api.sample(at)).rgb).toEqual(green.slice(0, 3));
    const picture = viewport.querySelector<HTMLCanvasElement>(".cv-picture")!;
    picture.setPointerCapture = viewport.setPointerCapture;
    picture.hasPointerCapture = viewport.hasPointerCapture;
    picture.releasePointerCapture = viewport.releasePointerCapture;
    const dab = api.toViewport({ x: 1.5, y: 0.5 });
    await act(async () => { pointer(picture, "pointerdown", dab.x, dab.y, { buttons: 1 }); });

    const live = useCanvas.getState().tabs[tab.key];
    expect(live.painting).toBe(true);
    expect(live.pendingStroke).toBeNull();
    const result = await api.sample(at);
    expect(result.rgb).toEqual((masked ? green : red).slice(0, 3));
    expect(Array.from(result.rgba.slice(24 * 4, 27 * 4))).toEqual(masked
      ? [...green, ...red, ...blue] : [...red, ...red, ...red]);
    expect(Array.from(result.inside.slice(21, 28))).toEqual([0, 0, 0, 1, 1, 1, 0]);
    expect(result.inside.filter(Boolean)).toHaveLength(3);
    await act(async () => { pointer(picture, "pointercancel", dab.x, dab.y); });
  });

  it("keeps a Smart Select selection when Escape cancels a pending I pick", async () => {
    const size = { width: 6, height: 4 };
    const raster = storePixels({ ...size, data: new Uint8ClampedArray(size.width * size.height * 4).fill(255) });
    const bounds = { x: 0, y: 0, width: size.width, height: size.height };
    vi.spyOn(art, "models").mockResolvedValue([]);
    vi.spyOn(regionApi, "file").mockResolvedValue(raster);
    vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: false, depth: false, background: false });
    vi.spyOn(vision, "input").mockResolvedValue(raster);
    const select = vi.spyOn(vision, "select").mockResolvedValue({
      ...size, union_input_id: "union", masks: [{ input_id: "mask", bounds }],
    });
    const { viewport, sample, host, setters } = await mount("smart", { region: {
      doc: {
        ...size, pid: "project", id: "canvas", sourceWork: "source", name: "Canvas", frame: null,
        layers: [{ id: "base", name: "Base", kind: "raster", visible: true, locked: false, x: 0, y: 0, opacity: 1, meta: {} }],
      },
      layerPixels: vi.fn(async () => raster),
    } });
    const click = (x: number, altKey = false) => {
      pointer(viewport, "pointerdown", x, 42, { altKey });
      pointer(viewport, "pointerup", x, 42, { altKey });
    };
    await act(async () => { viewport.focus(); click(22); });
    expect(host().selection?.mask).toBe(raster);
    await act(async () => {
      key(viewport, "AltLeft", "Alt", { altKey: true });
      click(24, true);
      key(viewport, "AltLeft", "Alt", {}, "keyup");
    });
    expect(select).toHaveBeenCalledTimes(2);
    expect(select).toHaveBeenLastCalledWith({
      source_work: "source", points: [{ x: 1, y: 1, label: "positive" }, { x: 2, y: 1, label: "negative" }],
    }, expect.any(AbortSignal));
    expect(sample).not.toHaveBeenCalled();
    expect(setters.brush).not.toHaveBeenCalled();
    expect(host().settings.foreground).toBe("#112233");

    const selection = host().selection;
    await act(async () => { key(viewport, "KeyI", "i"); });
    expect(host().tool).toBe("eyedropper");
    await act(async () => { pointer(viewport, "pointermove", 24, 42); });
    expect(viewport.querySelector(".canvas-pixel-loupe")).not.toBeNull();
    let resolvePick!: (pixels: PixelSample) => void;
    sample.mockReturnValueOnce(new Promise((resolve) => { resolvePick = resolve; }));
    await act(async () => { click(24); });
    expect(sample).toHaveBeenLastCalledWith({ x: 2, y: 1 });
    await act(async () => { key(viewport, "Escape", "Escape"); });
    await act(async () => { resolvePick(sampleWithColor("#00ff00", [0, 255, 0])); });
    expect(setters.brush).not.toHaveBeenCalled();
    expect(host().settings.foreground).toBe("#112233");
    expect(host().selection).toBe(selection);
    expect(viewport.querySelector(".canvas-pixel-loupe")).toBeNull();
    expect(select).toHaveBeenCalledTimes(2);

    await act(async () => { pointer(viewport, "pointermove", 24, 42); });
    await act(async () => { key(viewport, "Escape", "Escape"); });
    expect(host().selection).toBeNull();
    expect(viewport.querySelector(".canvas-pixel-loupe")).toBeNull();
    await act(async () => { click(24); });
    expect(setters.brush).toHaveBeenCalledExactlyOnceWith({ foreground: "#ff0000" });
  });

  it("replaces an eyedropper message with the locked brush-layer reason on tool change", async () => {
    const { viewport, options, sample, change, host } = await mount("eyedropper");
    const layer = { id: "layer", name: "Backdrop", kind: "raster", locked: true, visible: true };
    sample.mockResolvedValueOnce(sampleWithColor("transparent", [0, 0, 0]));
    await act(async () => change({ activeLayerId: layer.id, doc: { ...host().doc, layers: [layer] } }));
    await act(async () => {
      pointer(viewport, "pointerdown", 22, 44);
      pointer(viewport, "pointerup", 22, 44);
    });
    const status = options.querySelector('[role="status"]');
    expect(status?.textContent).toBe(en.canvas.tool.sampleTransparent);
    await act(async () => { key(viewport, "KeyB", "b"); });
    expect(host().tool).toBe("brush");
    expect(status?.textContent).toContain("locked");
    await act(async () => { key(viewport, "KeyI", "i"); });
    expect(status?.textContent).toBe("");
  });

  it("positions the whole loupe above the pointer near the bottom of a compact viewport", async () => {
    const { viewport } = await mount("eyedropper");
    Object.defineProperties(viewport, { clientWidth: { value: 130 }, clientHeight: { value: 60 } });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    await act(async () => { pointer(viewport, "pointermove", 24, 47); });
    const loupe = viewport.querySelector<HTMLElement>(".canvas-pixel-loupe")!;
    expect(loupe.style.top).toBe("1px");
    expect(loupe.style.left).toBe("40px");
    expect(loupe.textContent).toBe("RGB(255, 0, 0)");
  });

  it.each(["i", "Alt"])("keeps the loupe and RGB inside the compact viewport with %s", async (shortcut) => {
    const { viewport, inspector, sample, change } = await mount("brush");
    Object.defineProperties(viewport, { clientWidth: { value: 320 }, clientHeight: { value: 100 } });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 320, 100));
    const panel = vi.spyOn(inspector, "getBoundingClientRect").mockReturnValue(new DOMRect());
    const openPanel = new DOMRect(180, 40, 160, 100);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(60);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    let notifyInspectorResize: (() => void) | undefined;
    vi.stubGlobal("ResizeObserver", class {
      private readonly notify: () => void;
      constructor(notify: () => void) { this.notify = notify; }
      observe(target: Element) {
        if (target === inspector) notifyInspectorResize = this.notify;
      }
      disconnect() { notifyInspectorResize = undefined; }
    });
    await act(async () => change({
      toDocument: (x, y) => ({ x: (x - 20) / 100, y: (y - 40) / 30 }),
      toViewport: ({ x, y }) => ({ x: x * 100, y: y * 30 }),
    }));
    await act(async () => {
      viewport.focus();
      if (shortcut === "Alt") key(viewport, "AltLeft", shortcut, { altKey: true });
      else key(viewport, "KeyI", shortcut);
    });

    const expectLoupe = (open: boolean) => {
      const loupe = viewport.querySelector<HTMLElement>(".canvas-pixel-loupe")!;
      expect(loupe.style.top).toBe("19px");
      expect(loupe.style.left).toBe(open ? "100px" : "260px");
      expect(loupe.querySelector(".canvas-pixel-grid")?.children).toHaveLength(49);
      expect(loupe.textContent).toBe("RGB(255, 0, 0)");
      return loupe;
    };
    await act(async () => { pointer(viewport, "pointermove", 334, 125); });
    const loupe = expectLoupe(false);
    const notify = notifyInspectorResize;
    if (!notify) throw new Error("Expected the open loupe to observe the inspector");
    const samplesBeforeResize = sample.mock.calls.length;

    for (const open of [true, false]) {
      panel.mockReturnValue(open ? openPanel : new DOMRect());
      await act(async () => { notify(); });
      expect(expectLoupe(open)).toBe(loupe);
      expect(sample).toHaveBeenCalledTimes(samplesBeforeResize);
    }

    for (const open of [false, true, false]) {
      panel.mockReturnValue(open ? openPanel : new DOMRect());
      await act(async () => { pointer(viewport, "pointermove", open ? 174 : 334, 125); });
      expectLoupe(open);
    }
  });

  it.each(["eyedropper", "brush"])("discards a pending pointerup after Escape from %s", async (tool) => {
    const { viewport, options, sample, host, setters } = await mount(tool);
    let resolveSample!: (pixels: PixelSample) => void;
    sample.mockReturnValueOnce(new Promise((resolve) => { resolveSample = resolve; }));
    await act(async () => {
      viewport.focus();
      if (tool === "brush") key(viewport, "AltLeft", "Alt", { altKey: true });
      pointer(viewport, "pointerdown", 22, 44);
      pointer(viewport, "pointerup", 22, 44);
    });
    expect(sample).toHaveBeenCalledExactlyOnceWith({ x: 1, y: 2 });
    await act(async () => {
      key(viewport, "Escape", "Escape", { altKey: tool === "brush" });
      resolveSample(sampleWithColor("#00ff00", [0, 255, 0]));
    });
    expect(viewport.querySelector(".canvas-pixel-loupe")).toBeNull();
    if (tool === "brush") await act(async () => { key(viewport, "AltLeft", "Alt", {}, "keyup"); });
    expect(setters.brush).not.toHaveBeenCalled();
    expect(setters.selection).not.toHaveBeenCalled();
    expect(host().settings.foreground).toBe("#112233");
    expect(options.querySelector('[role="status"]')?.textContent).toBe("");
  });

  it("reserves the brush pointer for the Alt pick until the modifier is released", async () => {
    const { viewport, host, setters } = await mount("brush");
    const picture = viewport.appendChild(document.createElement("canvas"));
    const startStroke = vi.fn();
    picture.addEventListener("pointerdown", (event) => { if (!event.defaultPrevented) startStroke(); });
    await act(async () => {
      viewport.focus();
      key(viewport, "AltLeft", "Alt", { altKey: true });
      pointer(picture, "pointerdown", 22, 44, { altKey: true });
      pointer(viewport, "pointerup", 22, 44, { altKey: true });
    });
    expect(startStroke).not.toHaveBeenCalled();
    expect(host().settings.foreground).toBe("#112233");
    await act(async () => { key(viewport, "AltLeft", "Alt", {}, "keyup"); });
    expect(setters.brush).toHaveBeenCalledExactlyOnceWith({ foreground: "#ff0000" });
    expect(host().tool).toBe("brush");
    await act(async () => { pointer(picture, "pointerdown", 22, 44); });
    expect(startStroke).toHaveBeenCalledOnce();
  });

  it.each(["transparent", "outside", "unavailable"])("keeps the finished Alt %s error until another pick succeeds", async (failure) => {
    const { viewport, options, sample, host, setters } = await mount("brush");
    const pick = (x: number) => {
      key(viewport, "AltLeft", "Alt", { altKey: true });
      pointer(viewport, "pointerdown", x, 44);
      pointer(viewport, "pointerup", x, 44);
    };
    const release = () => { key(viewport, "AltLeft", "Alt", {}, "keyup"); };
    if (failure === "transparent") sample.mockResolvedValueOnce(sampleWithColor("transparent", [0, 0, 0]));
    if (failure === "unavailable") sample.mockRejectedValueOnce(new Error("sample unavailable"));
    await act(async () => { viewport.focus(); pick(failure === "outside" ? 18 : 22); release(); });
    const status = options.querySelector('[role="status"]');
    if (failure === "transparent") expect(status?.textContent).toBe(en.canvas.tool.sampleTransparent);
    else if (failure === "outside") expect(status?.textContent).toBe(en.canvas.tool.sampleUnavailable);
    else expect(status?.textContent).toContain("sample unavailable");
    expect(setters.brush).not.toHaveBeenCalled();
    expect(host().settings.foreground).toBe("#112233");

    await act(async () => { pick(22); });
    expect(status?.textContent).toBe("");
    expect(host().settings.foreground).toBe("#112233");
    await act(async () => { release(); });
    expect(setters.brush).toHaveBeenCalledExactlyOnceWith({ foreground: "#ff0000" });
  });

  it("keeps typing and other areas independent, and returns from held Space on release, blur and tab switch", async () => {
    const { rail, options, viewport, outside, setters, host, change } = await mount("brush");
    const number = options.querySelector<HTMLInputElement>('input[type="number"]')!;
    await act(async () => {
      number.focus();
      key(number, "KeyE", "e");
      key(number, "Space", " ");
      key(number, "KeyA", "a", { ctrlKey: true });
      outside.focus();
      key(outside, "KeyE", "e");
      key(outside, "Space", " ");
    });
    expect(setters.tool).not.toHaveBeenCalled();
    expect(setters.pan).not.toHaveBeenCalled();
    expect(setters.selection).not.toHaveBeenCalled();
    await act(async () => {
      viewport.focus();
      key(viewport, "KeyH", "h");
    });
    expect(rail.querySelector('[aria-label="Hand"]')?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      key(viewport, "Space", " ", { shiftKey: true, ctrlKey: true });
      key(viewport, "Space", " ");
      key(viewport, "Space", " ", { repeat: true });
      key(viewport, "Space", " ", { shiftKey: true }, "keyup");
    });
    expect(setters.pan.mock.calls).toEqual([[true], [false]]);
    expect(host().tool).toBe("hand");

    await act(async () => { setKeys("canvas-pan", ["Ctrl+Shift+Space"]); });
    await act(async () => {
      key(viewport, "Space", " ");
      key(viewport, "Space", " ", { ctrlKey: true, shiftKey: true });
      window.dispatchEvent(new Event("blur"));
      key(viewport, "Space", " ", { ctrlKey: true, shiftKey: true });
    });
    expect(setters.pan.mock.calls).toEqual([[true], [false], [true], [false], [true]]);
    await act(async () => change({ doc: { ...host().doc, id: "another tab" } }));
    expect(setters.pan).toHaveBeenLastCalledWith(false);
  });

  it("leaves Space activation to focused buttons and releases remapped pan by physical key", async () => {
    const { rail, options, viewport, host, setters } = await mount("brush");
    for (const [dock, label] of [[rail, "Brush"], [options, "Swap colors"], [options, "Reset colors"]] as const) {
      const button = dock.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
      await act(async () => { button.focus(); });
      expect(key(button, "Space", " ")).toBe(true);
      expect(key(button, "Space", " ", {}, "keyup")).toBe(true);
    }
    expect(setters.pan).not.toHaveBeenCalled();

    await act(async () => {
      setKeys("canvas-pan", ["Ctrl+Shift+F8"]);
      viewport.focus();
    });
    expect(key(viewport, "Space", " ")).toBe(true);
    await act(async () => { key(viewport, "F8", "F8", { ctrlKey: true, shiftKey: true }); });
    expect(host().temporaryPan).toBe(true);
    await act(async () => {
      key(viewport, "F8", "F8", { repeat: true });
      key(viewport, "Space", " ", {}, "keyup");
    });
    expect(host().temporaryPan).toBe(true);
    await act(async () => { key(viewport, "F8", "F8", {}, "keyup"); });
    expect(setters.pan.mock.calls).toEqual([[true], [false]]);
  });
});
