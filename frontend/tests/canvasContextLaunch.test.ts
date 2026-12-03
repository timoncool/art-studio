import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard } from "../src/lib/art";
import { canvasContext, contextOperation, launchCanvasContext } from "../src/components/canvas/contextLaunch";
import { useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import type { CanvasBounds, CanvasSelection } from "../src/components/canvas/canvasTypes";
import { regionApi } from "../src/components/canvas/region/regionApi";
import { useRegion } from "../src/components/canvas/region/regionState";

const size = { width: 4, height: 4 };
const interior = { x: 1, y: 1, width: 2, height: 2 };
const outside = { x: -2, y: 0, width: 6, height: 4 };
const model: ModelCard = {
  id: "model", name: "Model", engine: "test", engine_name: "Test", family: "test", place: "local",
  unavailable: null, components: [], params: [],
  defaults: { ...size, steps: 1, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 2, max_side: 16, multiple: 2, max_pixels: 256 },
  caps: {
    create: true, refine: true, mask: "native", edit_by_words: false, references: 0,
    lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false,
  },
};
const incompatible: ModelCard = { ...model, caps: { ...model.caps, mask: "none" } };
const options = { model: model.id, prompt: "Blue", strength: 0.5 };
const png = (data: number[]) => new Blob([new Uint8Array(data)], { type: "image/png" });
const selection = { mask: png([0, 255, ...new Array<number>(14).fill(0)]), bounds: { x: 1, y: 0, width: 1, height: 1 }, areas: 1 };
const blankPixels = png(new Array<number>(16).fill(0));
const composite = png(new Array<number>(16).fill(255));
const regionKey = JSON.stringify(["project", "document", "source"]);

function open(frame: CanvasBounds | null, mask: CanvasSelection | null, empty = false) {
  const tab = {
    key: "tab", incarnation: "first", generation: 1, previews: new Map(),
    doc: {
      ...size, pid: "project", id: "document", name: "Canvas", sourceWork: "source", frame,
      layers: [{ id: "image", kind: "raster", name: "Image", x: 0, y: 0, visible: !empty, opacity: 1, locked: false, meta: {} }],
    },
    selection: mask, painting: false, transitioning: false, pendingStroke: null,
  } satisfies Pick<CanvasTab, "key" | "incarnation" | "generation" | "previews" | "doc" | "selection" | "painting" | "transitioning" | "pendingStroke">;
  useCanvas.setState({ active: tab.key, tabs: { [tab.key]: tab as CanvasTab } });
  return useCanvas.getState().tabs[tab.key];
}

function raster() {
  type Bitmap = typeof size & { data: Uint8ClampedArray };
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    ...size, data: new Uint8ClampedArray(Array.from(new Uint8Array(await blob.arrayBuffer())).flatMap((pixel) => [pixel, pixel, pixel, 255])),
    close() {},
  })));
  const drawn = new WeakMap<HTMLCanvasElement, ImageData | Bitmap>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      drawImage: (bitmap: Bitmap) => { drawn.set(this, bitmap); },
      getImageData: () => drawn.get(this),
      putImageData: (image: ImageData) => { drawn.set(this, image); },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    const image = drawn.get(this);
    if (!image) throw new Error("No mask was drawn");
    callback(png(Array.from(image.data).filter((_, index) => index % 4 === 0)));
  });
}

describe("Create canvas context", () => {
  const canvas = useCanvas.getState();
  beforeEach(() => {
    raster();
    useCanvas.setState({ compositePixels: vi.fn(async () => composite) });
    vi.spyOn(regionApi, "work").mockResolvedValue({ id: "source", ...size } as Awaited<ReturnType<typeof regionApi.work>>);
    vi.spyOn(regionApi, "launch").mockResolvedValue({ task: null, jobs: ["job"] });
    vi.spyOn(regionApi, "watch").mockResolvedValue({ work_id: "result", work: "result", status: "accepted", attempts: [] });
    vi.spyOn(art, "cancelJob").mockImplementation(async () => {});
  });
  afterEach(() => {
    useCanvas.setState(canvas, true);
    useRegion.setState({ documents: {} });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("leaves source-less and unframed creation to the existing Create path", () => {
    expect(contextOperation({ source: null, frame: interior, mask: null, model }).kind).toBe("create");
    expect(canvasContext(open(null, null), model, options.prompt).kind).toBe("create");
    expect(regionApi.launch).not.toHaveBeenCalled();
  });

  it.each([
    { kind: "refine", frame: interior, mask: null, empty: false, bounds: interior },
    { kind: "extend", frame: outside, mask: null, empty: false, bounds: outside },
    { kind: "fill", frame: interior, mask: null, empty: true, bounds: interior },
    { kind: "edit", frame: outside, mask: selection, empty: true, bounds: selection.bounds },
  ])("prepares and sends the $kind request once, then stages it for the source canvas", async ({ kind, frame, mask, empty, bounds }) => {
    const tab = open(frame, mask, empty);
    expect(canvasContext(tab, model, options.prompt)).toEqual({ kind, reason: null });
    await launchCanvasContext(tab, model, options, new AbortController());
    expect(regionApi.launch).toHaveBeenCalledTimes(1);
    const run = vi.mocked(regionApi.launch).mock.calls[0][0];
    expect(run).toMatchObject({ bounds, pid: "project", source_work: "source" });
    if (run.kind === "extend") {
      expect(kind).toBe("extend");
      expect(run.recipe).toMatchObject({ operation: kind, extend: { left: 2, top: 0, right: 0, bottom: 0 } });
    } else {
      expect(run.operation).toBe(kind);
      const expected = kind === "edit" ? [1] : [5, 6, 9, 10];
      const bytes = Array.from(new Uint8Array(await run.mask.arrayBuffer()));
      expect(bytes.flatMap((value, index) => value ? [index] : [])).toEqual(expected);
    }
    expect(useRegion.getState().documents[regionKey].staged).toHaveLength(1);
    expect(useCanvas.getState().tabs[tab.key].doc.frame).toBe(frame);
  });

  it("refuses incompatible models and invalid or empty masks before any request", async () => {
    const invalid = open(interior, { ...selection, areas: 0 }, true);
    expect(canvasContext(invalid, model, options.prompt)).toEqual({ kind: "edit", reason: "canvasRegion.error.region_empty_selection" });
    await expect(launchCanvasContext(invalid, model, options, new AbortController())).rejects.toMatchObject({ code: "result_invalid" });
    const empty = open(interior, { ...selection, mask: blankPixels }, true);
    await expect(launchCanvasContext(empty, model, options, new AbortController())).rejects.toMatchObject({ code: "region_empty_selection" });
    const framed = open(outside, null);
    expect(canvasContext(framed, incompatible, options.prompt)).toEqual({ kind: "extend", reason: "canvasRegion.reason.unsupported" });
    await expect(launchCanvasContext(framed, incompatible, options, new AbortController())).rejects.toMatchObject({ code: "result_invalid" });
    expect(regionApi.work).not.toHaveBeenCalled();
    expect(regionApi.launch).not.toHaveBeenCalled();
  });

  it("does not submit after changing tabs during preparation", async () => {
    const tab = open(outside, null);
    const work = Promise.withResolvers<Awaited<ReturnType<typeof regionApi.work>>>();
    vi.mocked(regionApi.work).mockReturnValueOnce(work.promise);
    const run = launchCanvasContext(tab, model, options, new AbortController());
    expect(regionApi.work).toHaveBeenCalledOnce();
    useCanvas.setState({ active: null });
    work.resolve({ id: "source", ...size } as Awaited<ReturnType<typeof regionApi.work>>);
    await expect(run).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(regionApi.launch).not.toHaveBeenCalled();
  });

  it.each(["reopen", "cancel"] as const)("does not stage an old completion after %s", async (action) => {
    const tab = open(interior, null);
    const waiting = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<unknown>();
    vi.mocked(regionApi.watch).mockImplementationOnce(() => { waiting.resolve(); return reply.promise; });
    const controller = new AbortController();
    const run = launchCanvasContext(tab, model, options, controller);
    await waiting.promise;
    if (action === "reopen") useCanvas.setState({ tabs: { [tab.key]: { ...tab, incarnation: "second" } } });
    else controller.abort();
    reply.resolve({ work_id: "result", work: "result", status: "accepted", attempts: [] });
    await expect(run).rejects.toBe(controller.signal.reason);
    expect(regionApi.launch).toHaveBeenCalledOnce();
    expect(useRegion.getState().documents[regionKey]).toBeUndefined();
    expect(useCanvas.getState().tabs[tab.key].doc.frame).toBe(interior);
    if (action === "cancel") expect(art.cancelJob).toHaveBeenCalledExactlyOnceWith("job");
    else expect(art.cancelJob).not.toHaveBeenCalled();
  });

  it("cancels the job when its ticket arrives after the user stops the launch", async () => {
    const tab = open(interior, null);
    const submitting = Promise.withResolvers<void>();
    const ticket = Promise.withResolvers<Awaited<ReturnType<typeof regionApi.launch>>>();
    vi.mocked(regionApi.launch).mockImplementationOnce(() => {
      submitting.resolve();
      return ticket.promise;
    });
    const controller = new AbortController();
    const run = launchCanvasContext(tab, model, options, controller);
    await submitting.promise;
    controller.abort();
    ticket.resolve({ task: null, jobs: ["job"] });
    await expect(run).rejects.toBe(controller.signal.reason);
    expect(art.cancelJob).toHaveBeenCalledExactlyOnceWith("job");
    expect(regionApi.watch).not.toHaveBeenCalled();
    expect(useRegion.getState().documents[regionKey]).toBeUndefined();
    expect(useCanvas.getState().tabs[tab.key].doc.frame).toBe(interior);
  });
});
