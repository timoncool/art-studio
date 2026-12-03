import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasNode, EditorMetadata } from "../src/components/canvas/canvasTypes";
import { coverage, pixels, regionApi, type Host } from "../src/components/canvas/region/regionApi";
import { activeLayerMaskSource, DEFAULT_AREA, prepareRun, rememberRun, watchLayerMask } from "../src/components/canvas/region/regionState";

const size = { width: 3, height: 2 };
type Raster = typeof size & { rgba: number[] };
const raster = (image: Raster) => new Blob([JSON.stringify(image)], { type: "image/png" });
const layerRaster = (alpha: number[]) => raster({
  width: 2, height: 1, rgba: alpha.flatMap((value, index) => [index * 255, 27, 200, value]),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const initialCanvas = useCanvas.getState();

beforeEach(() => {
  const drawn = new WeakMap<HTMLCanvasElement, Raster>();
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    ...JSON.parse(await blob.text()) as Raster, close: vi.fn(),
  })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      drawImage: (image: Raster) => drawn.set(this, image),
      getImageData: () => {
        const { width, height, rgba } = drawn.get(this)!;
        return { width, height, data: new Uint8ClampedArray(rgba) };
      },
      putImageData: ({ width, height, data }: ImageData) => drawn.set(this, { width, height, rgba: Array.from(data) }),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    callback(raster(drawn.get(this)!));
  });
});

afterEach(() => {
  useCanvas.setState(initialCanvas, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openCanvas() {
  const target: CanvasNode = {
    kind: "layer", name: "Mask source", x: 1, y: 1, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "target" },
  };
  const tags: EditorMetadata = { version: 1, source_work: "source", layers: [{ id: "target", kind: "raster", locked: false }] };
  vi.spyOn(documentApi, "get").mockImplementation(async (pid, id) => ({
    pid, id, head: "root", active: "root", revision: 1, points: [],
    steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }],
    document: { ...size, stack: [target], merged: { hash: "merged" }, work_ids: ["source"], edit_metadata: { art_studio_canvas: tags } },
  }));
  const state = useCanvas.getState;
  useCanvas.setState({ tools: new Set(documentTools), flush: vi.fn(async () => true) });
  const open = () => state().openProject("project", "document");
  await open();
  const key = state().active;
  if (!key) throw new Error("Fixture document did not open");
  const tab = () => state().tabs[key];
  const layerPixels = vi.fn((id: string) => state().layerPixels(key, id));
  const composite = raster({ ...size, rgba: Array(24).fill(255) });
  vi.spyOn(regionApi, "work").mockResolvedValue({ id: "source", ...size } as Awaited<ReturnType<typeof regionApi.work>>);
  const host = (): Host => {
    const { doc, selection, activeLayerId, incarnation, generation } = tab();
    return {
      doc, selection, activeLayerId, layerPixels, viewport: document.createElement("div"), tool: "rect", temporaryPan: false,
      captureComposite: async () => ({ png: composite, stamp: { ...size, incarnation, generation } }),
      setTool: vi.fn(), setSelection: vi.fn(), setFrame: vi.fn(), setBusy: vi.fn(),
      toDocument: (x, y) => ({ x, y }), toViewport: point => point, addLayer: vi.fn(), undoLastEdit: vi.fn(),
    };
  };
  const source = activeLayerMaskSource(host());
  if (!source) throw new Error("Fixture layer is not eligible");
  return { open, key, tab, host, source, layerPixels };
}

describe("derived layer-alpha execution (not pressure, RGB sketch requests or area prompts)", () => {
  it("encodes fresh alpha on Repeat while leaving the first job mask unchanged", async () => {
    const canvas = await openCanvas();
    const media = deferred<Blob>();
    vi.spyOn(documentApi, "media").mockReturnValueOnce(media.promise);
    const firstController = new AbortController();
    const first = watchLayerMask(canvas.host(), canvas.source, firstController);
    const options = { model: "fixture", prompt: "edit", strength: 0.5 };
    const firstRead = deferred<void>();
    let initialRun;
    try {
      const pending = prepareRun(first.host, "edit", options, DEFAULT_AREA, null, false, firstController.signal, () => {
        firstRead.resolve();
        return first.read();
      });
      await Promise.race([firstRead.promise, pending]);
      expect(canvas.layerPixels).toHaveBeenCalledExactlyOnceWith("target");
      media.resolve(layerRaster([127, 0]));
      initialRun = await pending;
    } finally {
      first.dispose();
    }
    if (initialRun.kind !== "region") throw new Error("Expected a region run");
    const initialBytes = await initialRun.mask.arrayBuffer();
    const remembered = rememberRun(initialRun, first.source);
    expect(remembered).not.toHaveProperty("mask");
    if (!("layerMask" in remembered)) throw new Error("Repeat did not retain the layer source");

    useCanvas.getState().patchLayer(canvas.key, "target", { png: layerRaster([0, 203]) });
    expect(activeLayerMaskSource(canvas.host())).toEqual(remembered.layerMask);
    const repeatController = new AbortController();
    const repeat = watchLayerMask(canvas.host(), remembered.layerMask, repeatController);
    try {
      const run = await prepareRun(repeat.host, remembered.operation, remembered.options, remembered.area, null, false,
        repeatController.signal, repeat.read);
      if (run.kind !== "region") throw new Error("Expected a repeated region run");
      expect(canvas.layerPixels.mock.calls).toEqual([["target"], ["target"]]);
      expect(run.bounds).toEqual({ x: 2, y: 1, width: 1, height: 1 });
      expect(coverage(await pixels(run.mask, size))).toEqual(Uint8Array.of(0, 0, 0, 0, 0, 203));
      expect(coverage(await pixels(initialRun.mask, size))).toEqual(Uint8Array.of(0, 0, 0, 0, 127, 0));
      expect(await initialRun.mask.arrayBuffer()).toEqual(initialBytes);
    } finally {
      repeat.dispose();
    }
  });

  it.each(["alpha change", "cancellation", "same-ID replacement", "reopen"] as const)(
    "rejects a deferred read after %s", async (change) => {
      const canvas = await openCanvas();
      const layerRead = deferred<Blob>();
      canvas.layerPixels.mockReturnValueOnce(layerRead.promise);
      const controller = new AbortController();
      const watcher = watchLayerMask(canvas.host(), canvas.source, controller);
      try {
        const pending = watcher.read();
        expect(canvas.layerPixels).toHaveBeenCalledExactlyOnceWith("target");
        if (change === "alpha change") {
          useCanvas.getState().patchLayer(canvas.key, "target", { png: layerRaster([0, 203]) });
        } else if (change === "cancellation") {
          controller.abort();
        } else if (change === "same-ID replacement") {
          const before = canvas.tab();
          const replacement = raster({ width: 2, height: 1, rgba: [255, 200, 27, 127, 0, 200, 27, 0] });
          useCanvas.getState().patchLayer(canvas.key, canvas.source.layerId, { png: replacement });
          expect(activeLayerMaskSource(canvas.host())).toEqual(canvas.source);
          expect(canvas.tab().generation).toBe(before.generation + 1);
        } else {
          await useCanvas.getState().close(canvas.key);
          await canvas.open();
          expect(activeLayerMaskSource(canvas.host())).toEqual({ layerId: canvas.source.layerId, incarnation: canvas.tab().incarnation });
          expect(canvas.tab().incarnation).not.toBe(canvas.source.incarnation);
          expect(() => watchLayerMask(canvas.host(), canvas.source, new AbortController()))
            .toThrow(expect.objectContaining({ code: "source_changed" }));
        }
        layerRead.resolve(layerRaster([127, 0]));
        await expect(pending).rejects.toMatchObject(change === "cancellation" ? { name: "AbortError" } : { code: "source_changed" });
        expect(createImageBitmap).not.toHaveBeenCalled();
      } finally {
        watcher.dispose();
      }
    },
  );

  it.each([{ width: 0, height: 1 }, { width: 32769, height: 1 }])(
    "refuses malformed decoded layer dimensions $width by $height", async (dimensions) => {
      const canvas = await openCanvas();
      canvas.layerPixels.mockResolvedValueOnce(raster({ ...dimensions, rgba: [] }));
      const watcher = watchLayerMask(canvas.host(), canvas.source, new AbortController());
      try {
        await expect(watcher.read()).rejects.toMatchObject({ code: "area_limits" });
        expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
      } finally {
        watcher.dispose();
      }
    },
  );
});
