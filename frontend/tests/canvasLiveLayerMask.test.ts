import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, isPictureLayer, useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import type { CanvasLayer, CanvasNode, EditorMetadata } from "../src/components/canvas/canvasTypes";
import RegionTools from "../src/components/canvas/region/RegionTools";
import { regionApi, vision, type AddonProps, type Host } from "../src/components/canvas/region/regionApi";
import { initialState, useRegion } from "../src/components/canvas/region/regionState";
import { art, type ModelCard, type Size } from "../src/lib/art";
import i18n from "../src/lib/i18n";

const size = { width: 4, height: 3 };
const raster = (size: Size, rgba: number[]) => new Blob([JSON.stringify({ ...size, rgba })], { type: "image/png" });
const matchingSource = raster(size, Array.from({ length: 12 }, () => [44, 77, 99, 255]).flat());
const targetRaster = (alpha: number[]) => raster({ width: 2, height: 2 },
  alpha.flatMap((opacity, index) => [index % 2 ? 0 : 255, 15, 250, opacity]));
const model: ModelCard = {
  id: "model", name: "Model", engine: "fixture", engine_name: "Fixture", family: "fixture", place: "local",
  unavailable: null, components: [], params: [],
  caps: {
    create: true, refine: true, mask: "native", edit_by_words: false, references: 0,
    lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false,
  },
  defaults: { ...size, steps: 4, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 1, max_side: 16, multiple: 1, max_pixels: 256 },
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

function mockBitmaps() {
  type Raster = Size & { rgba: number[] };
  const drawn = new WeakMap<HTMLCanvasElement, Raster>();
  const empty = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    ...JSON.parse(await blob.text()) as Raster, close: vi.fn(),
  })));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), clearRect: vi.fn(),
      createImageData: empty,
      drawImage: (image: Raster) => drawn.set(this, image),
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        const image = empty(width, height);
        image.data.set(drawn.get(this)!.rgba);
        return image;
      },
      putImageData: ({ width, height, data }: ImageData) => { drawn.set(this, { width, height, rgba: Array.from(data) }); },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    const image = drawn.get(this)!;
    callback(raster(image, image.rgba));
  });
}

async function fixture(targetOpacity = 0, targetKind: "text" | "stroke" = "text") {
  const base: CanvasNode = { kind: "layer", name: "Base", x: 0, y: 0, visible: true,
    opacity: 1, op: "svg:src-over", png: { hash: "base" } };
  const target: CanvasNode = { ...base, name: "Layer for mask", x: 1, y: 1, opacity: targetOpacity, png: { hash: "target" } };
  const tags: EditorMetadata = { version: 1, source_work: "source", layers: [
    { id: "target", kind: targetKind, locked: false }, { id: "base", kind: "raster", locked: false },
  ] };
  const store = createCanvasStore({
    ...documentApi, discover: async () => new Set(documentTools),
    get: async (pid, id) => ({ pid, id, head: "root", active: "root", revision: 1, points: [],
      steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }],
      document: { ...size, stack: [target, base], merged: { hash: "merged" },
        work_ids: ["source"], edit_metadata: { art_studio_canvas: tags } },
    }),
  });
  await store.getState().openProject("project", "document");
  const key = store.getState().active!;
  useCanvas.setState(store.getState(), true);
  const tab = () => useCanvas.getState().tabs[key];
  const patch = (change: Partial<CanvasTab>) => useCanvas.setState({ tabs: { [key]: { ...tab(), ...change } } });
  const regionKey = JSON.stringify(["project", "document", "source"]);
  useRegion.getState().patch(regionKey, { draft: { ...initialState.draft, model: model.id, words: "blue" } });
  let targetPng = targetRaster([227, 193, 133, 1]);
  const host: Omit<Host, "doc" | "selection" | "activeLayerId"> = {
    viewport: document.createElement("div"), tool: "rect", temporaryPan: false,
    layerPixels: vi.fn(async id => id === "target" ? targetPng : matchingSource),
    setTool: vi.fn(), setSelection: selection => patch({ selection }), setFrame: vi.fn(), setBusy: vi.fn(),
    toDocument: (x, y) => ({ x, y }), toViewport: point => point, addLayer: vi.fn(), undoLastEdit: vi.fn(),
  };
  const move = (transform: (layer: CanvasLayer) => CanvasLayer | null, png?: Blob) => {
    if (png) targetPng = png;
    const before = tab();
    const layers = before.layers.flatMap(layer => (layer.id === "target" ? transform(layer) : layer) ?? []);
    patch({ layers, doc: { ...before.doc, layers: layers.filter(isPictureLayer) }, generation: before.generation + 1 });
  };
  const selected = () => useRegion.getState().documents[regionKey];
  const captured: number[][] = [];
  const handleInput = vi.fn(async (body: Blob) => {
    const image = JSON.parse(await body.text()) as Size & { rgba: number[] };
    captured.push(image.rgba.filter((_, index) => index % 4 === 0));
    return Response.json({ ...size, id: "input" });
  });
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/inputs" && init.method === "POST") return handleInput(init.body as Blob);
    if (path === "/region/edit" && init.method === "POST") return Response.json({ job_id: "job" }, { status: 202 });
    throw new Error(path);
  });
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(art, "models").mockResolvedValue([model]);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "unavailable", points: false, text: false, background: false, depth: false });
  vi.spyOn(regionApi, "file").mockResolvedValue(matchingSource);
  vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result", work_id: "result", status: "accepted", attempts: [] });
  return { tab, patch, move, host, selected, captured, fetch, handleInput };
}

async function withRegion(
  canvas: Awaited<ReturnType<typeof fixture>>, exercise: (ui: {
    slots: AddonProps["slots"];
    refresh(): Promise<void>;
    click(key: string, slot?: "properties" | "results"): Promise<void>;
    run(): Promise<void>;
  }) => Promise<void>,
) {
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount.appendChild(document.createElement("div")));
  mount.append(canvas.host.viewport);
  const slots = {
    viewport: canvas.host.viewport.appendChild(document.createElement("div")),
    rail: mount.appendChild(document.createElement("div")),
    options: mount.appendChild(document.createElement("div")),
    properties: mount.appendChild(document.createElement("div")),
    results: mount.appendChild(document.createElement("div")),
  };
  const refresh = async () => {
    const { doc, selection, activeLayerId } = canvas.tab();
    await act(async () => root.render(createElement(RegionTools, {
      host: { ...canvas.host, doc, selection, activeLayerId }, slots,
    })));
  };
  const click = async (label: string, slot: "properties" | "results" = "properties") => act(async () => {
    const button = [...slots[slot].querySelectorAll("button")].find(button => button.textContent === label);
    expect(button).toBeDefined();
    button!.click();
  });
  const run = async () => act(async () => {
    const button = slots.viewport.querySelector<HTMLButtonElement>(".region-primary")!;
    expect(button.disabled).toBe(false);
    button.click();
  });
  try {
    await refresh();
    await exercise({ slots, refresh, click, run });
  } finally {
    await act(async () => root.unmount());
    mount.remove();
  }
}

const previousCanvas = useCanvas.getState();
const layerLabel = () => i18n.t("canvasRegion.area.useLayerAlpha");
const retryLabel = () => i18n.t("canvasRegion.retry");
const editPosts = (fetch: Awaited<ReturnType<typeof fixture>>["fetch"]) =>
  fetch.mock.calls.filter(([url]) => url.endsWith("/region/edit"));
beforeEach(() => {
  useRegion.setState({ documents: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockBitmaps();
});
afterEach(() => {
  useCanvas.setState(previousCanvas, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("live mask from a Canvas layer", () => {
  it("reads new pixels and coordinates for Run and the staged Retry without storing a mask Blob", async () => {
    const canvas = await fixture();
    await withRegion(canvas, async ({ click, refresh, run, slots }) => {
      await click(layerLabel());
      expect(canvas.tab().selection).toBeNull();
      expect(canvas.host.layerPixels).not.toHaveBeenCalled();
      expect(slots.properties.textContent).toContain("Layer for mask");
      canvas.move(layer => ({ ...layer, x: -1, y: 0 }), targetRaster([4, 63, 12, 193]));
      await refresh();
      await run();
      expect(canvas.captured[0]).toEqual([
        63, 0, 0, 0,
        193, 0, 0, 0,
        0, 0, 0, 0,
      ]);
      expect(canvas.selected()?.last).toMatchObject({
        layerMask: { layerId: "target", incarnation: canvas.tab().incarnation },
      });
      expect(canvas.selected()?.last).not.toHaveProperty("mask");
      expect(canvas.selected()?.staged[0]?.run).not.toHaveProperty("mask");
      canvas.move(layer => ({ ...layer, x: 3, y: 2 }), targetRaster([211, 6, 11, 99]));
      await refresh();
      await click(retryLabel(), "results");
      expect(canvas.captured[1]).toEqual([
        0, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 211,
      ]);
      expect(editPosts(canvas.fetch)).toHaveLength(2);
    });
  });

  it("uploads exact stroke alpha and rereads edited pixels and position on staged Retry", async () => {
    const canvas = await fixture(0, "stroke");
    await withRegion(canvas, async ({ click, refresh, run }) => {
      await click(layerLabel());
      canvas.move(layer => ({ ...layer, x: 0, y: 0 }), targetRaster([0, 64, 192, 255]));
      await refresh();
      await run();
      expect(canvas.selected()?.staged[0]?.run).toMatchObject({
        layerMask: { layerId: "target", incarnation: canvas.tab().incarnation },
      });
      canvas.move(layer => ({ ...layer, x: 2, y: 1 }), targetRaster([255, 128, 32, 0]));
      await refresh();
      await click(retryLabel(), "results");
      expect(canvas.captured).toEqual([
        [
          0, 64, 0, 0,
          192, 255, 0, 0,
          0, 0, 0, 0,
        ],
        [
          0, 0, 0, 0,
          0, 0, 255, 128,
          0, 0, 32, 0,
        ],
      ]);
      expect(editPosts(canvas.fetch)).toHaveLength(2);
    });
  });

  it.each(["deleted", "locked", "transparent", "incarnation"] as const)("refuses a %s stroke before uploading or submitting a mask", async change => {
    const canvas = await fixture(0, "stroke");
    await withRegion(canvas, async ({ click, refresh, run }) => {
      await click(layerLabel());
      if (change === "deleted") canvas.move(() => null);
      if (change === "locked") canvas.move(layer => ({ ...layer, locked: true, editable: false }));
      if (change === "transparent") canvas.move(layer => layer, targetRaster([0, 0, 0, 0]));
      if (change === "incarnation") canvas.patch({ incarnation: "new-incarnation" });
      await refresh();
      await run();
      expect(canvas.selected()?.error).toMatchObject({ code: change === "transparent" ? "region_empty_selection" : "source_changed" });
      expect(canvas.fetch).not.toHaveBeenCalled();
    });
  });

  it("preserves immutable-source refusal for a document with another visible painted layer", async () => {
    const canvas = await fixture(1);
    await withRegion(canvas, async ({ click, run }) => {
      await click(layerLabel());
      await run();
      expect(canvas.selected()?.error).toMatchObject({ code: "source_changed" });
      expect(canvas.host.layerPixels).not.toHaveBeenCalled();
      expect(canvas.fetch).not.toHaveBeenCalled();
    });
  });

  it.each(["deleted", "edited"] as const)("does not submit the region when the stroke is %s during the mask upload", async change => {
    const canvas = await fixture(0, "stroke");
    const pending = deferred<Response>();
    canvas.handleInput.mockReturnValueOnce(pending.promise);
    await withRegion(canvas, async ({ click, refresh, run }) => {
      await click(layerLabel());
      await run();
      expect(canvas.handleInput).toHaveBeenCalledTimes(1);
      if (change === "deleted") canvas.move(() => null);
      else canvas.move(layer => ({ ...layer, x: 0 }), targetRaster([0, 64, 192, 255]));
      await refresh();
      await act(async () => pending.resolve(Response.json({ ...size, id: "input" })));
      expect(canvas.selected()?.error).toMatchObject({ code: "source_changed" });
      expect(editPosts(canvas.fetch)).toHaveLength(0);
    });
  });

  it("lets a newly drawn mask replace the live source and retains the usual mask route", async () => {
    const canvas = await fixture();
    await withRegion(canvas, async ({ click, refresh, run }) => {
      await click(layerLabel());
      const drawn = [0, 0, 16, 0, 0, 0, 220, 0, 0, 0, 0, 0];
      await act(async () => canvas.patch({ selection: {
        mask: raster(size, drawn.flatMap(gray => [gray, gray, gray, 255])),
        bounds: { x: 2, y: 0, width: 1, height: 2 }, areas: 1,
      } }));
      await refresh();
      await run();
      expect(canvas.captured).toEqual([drawn]);
      expect(canvas.selected()?.last).toHaveProperty("mask");
      expect(canvas.selected()?.last).not.toHaveProperty("layerMask");
      expect(editPosts(canvas.fetch)).toHaveLength(1);
    });
  });
});
