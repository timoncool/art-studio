import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard, type Work } from "../src/lib/art";
import { canvasContext, contextOperation, launchCanvasContext } from "../src/components/canvas/contextLaunch";
import { useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import type { CanvasBounds, CanvasSelection } from "../src/components/canvas/canvasTypes";
import { regionApi } from "../src/components/canvas/region/regionApi";
import { useRegion } from "../src/components/canvas/region/regionState";
import Composer from "../src/components/create/Composer";
import { useCreate } from "../src/components/create/createStore";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { restoreUpscaleRecipe } from "../src/components/upscale/upscaleState";
import en from "../src/locales/en.json";

vi.mock(import("../src/lib/art"), async (original) => ({
  ...await original(),
  followJob: vi.fn(() => () => {}),
}));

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
const source: Work = {
  id: "source", ...size, created_at: 1, file: "source.png", operation: "create",
  prompt: options.prompt, recipe: { model: model.id }, favorite: false, disliked: false,
  origin: { engine: model.engine, engine_version: "1", model: model.id, family: model.family, place: model.place, seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
};

function open(frame: CanvasBounds | null, mask: CanvasSelection | null, empty = false) {
  const layer = {
    id: "image", kind: "raster", name: "Image", x: 0, y: 0, visible: !empty, opacity: 1, locked: false, meta: {},
    node: { kind: "layer", name: "Image", x: 0, y: 0, visible: !empty, opacity: 1, op: "svg:src-over", png: { hash: "image" } },
    siblings: ["image"], depth: 0, editable: true, inheritedLock: false, rendered: !empty,
  } satisfies CanvasTab["layers"][number];
  const tab: CanvasTab = {
    key: "tab", incarnation: "first", generation: 1, saved: 1, pixelGeneration: 1, lastEdit: null,
    previews: new Map(), acknowledgedMedia: new WeakMap(),
    doc: {
      ...size, pid: "project", id: "document", name: "Canvas", sourceWork: "source", frame,
      layers: [layer],
    },
    layers: [layer],
    descriptor: { ...size, merged: { hash: "merged" }, stack: [layer.node], work_ids: ["source"] },
    tags: { version: 1, source_work: "source", layers: [{ id: layer.id, kind: layer.kind, locked: layer.locked }] },
    activeLayerId: layer.id, selection: mask, tool: "frame", temporaryPan: false,
    settings: { size: 1, hardness: 1, opacity: 1, foreground: "#000000", background: "#ffffff" },
    head: "root", revision: 1, history: { steps: [], points: [] }, pendingHistory: null,
    busy: false, painting: false, transitioning: false, saving: false, problem: null, notice: null,
    pendingStroke: null, strokeProblem: null,
  };
  useCanvas.setState({ active: tab.key, tabs: { [tab.key]: tab } });
  return tab;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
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
  const create = useCreate.getState();
  beforeEach(() => {
    raster();
    useCanvas.setState({ compositePixels: vi.fn(async () => composite) });
    vi.spyOn(regionApi, "work").mockResolvedValue(source);
    vi.spyOn(regionApi, "launch").mockResolvedValue({ task: null, jobs: ["job"] });
    vi.spyOn(regionApi, "watch").mockResolvedValue({ work_id: "result", work: "result", status: "accepted", attempts: [] });
    vi.spyOn(art, "cancelJob").mockImplementation(async () => {});
  });
  afterEach(() => {
    useCanvas.setState(canvas, true);
    useCreate.setState(create, true);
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
    const accepted = vi.fn();
    await launchCanvasContext(tab, model, options, new AbortController(), accepted);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(regionApi.watch).mock.invocationCallOrder[0]);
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

  it("does not submit into a new tab incarnation during preparation", async () => {
    const tab = open(outside, null);
    const work = deferred<Work>();
    vi.mocked(regionApi.work).mockReturnValueOnce(work.promise);
    const run = launchCanvasContext(tab, model, options, new AbortController());
    expect(regionApi.work).toHaveBeenCalledOnce();
    const reopened = { ...tab, incarnation: "second" };
    useCanvas.setState({ tabs: { [tab.key]: reopened } });
    work.resolve(source);
    await expect(run).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(regionApi.launch).not.toHaveBeenCalled();
    expect(useCanvas.getState().tabs[tab.key]).toBe(reopened);
    expect(useRegion.getState().documents[regionKey]).toBeUndefined();
  });

  it("stages the captured project and generation without editing Canvas after the project and pixel view switch", async () => {
    const tab = open(outside, selection);
    const previousProject = currentProjectId();
    const waiting = deferred<void>();
    const reply = deferred<unknown>();
    vi.mocked(regionApi.watch).mockImplementationOnce(() => { waiting.resolve(); return reply.promise; });
    const controller = new AbortController();
    setCurrentProjectId(tab.doc.pid);
    try {
      const run = launchCanvasContext(tab, model, options, controller);
      await waiting.promise;
      const switched = { ...tab, pixelGeneration: tab.pixelGeneration + 1 };
      setCurrentProjectId("other-project");
      useCanvas.setState({ tabs: { [tab.key]: switched } });
      reply.resolve({ work_id: "result", work: "result", status: "accepted", attempts: [] });
      await run;

      const request = vi.mocked(regionApi.launch).mock.calls[0][0];
      const stamp = { incarnation: tab.incarnation, generation: tab.generation, ...size };
      expect(request).toMatchObject({ pid: tab.doc.pid, bounds: selection.bounds, compositeStamp: stamp });
      expect(request.composite).toBe(composite);
      expect(Object.keys(useRegion.getState().documents)).toEqual([regionKey]);
      expect(useRegion.getState().documents[regionKey].staged).toEqual([
        expect.objectContaining({ id: "result", run: expect.objectContaining({ compositeStamp: stamp }) }),
      ]);
      expect(useCanvas.getState().tabs[tab.key]).toBe(switched);
    } finally {
      setCurrentProjectId(previousProject);
    }
  });

  it.each(["reopen", "cancel", "selection change", "generation change"] as const)("does not stage an old completion after %s", async (action) => {
    const tab = open(interior, null);
    const waiting = deferred<void>();
    const reply = deferred<unknown>();
    vi.mocked(regionApi.watch).mockImplementationOnce(() => { waiting.resolve(); return reply.promise; });
    const controller = new AbortController();
    const run = launchCanvasContext(tab, model, options, controller);
    await waiting.promise;
    if (action === "cancel") controller.abort();
    else {
      const patch = action === "reopen" ? { incarnation: "second" }
        : action === "selection change" ? { selection } : { generation: tab.generation + 1 };
      useCanvas.setState({ tabs: { [tab.key]: { ...tab, ...patch } } });
    }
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
    const submitting = deferred<void>();
    const ticket = deferred<Awaited<ReturnType<typeof regionApi.launch>>>();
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

  describe("Composer arbitration", () => {
    let host: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(async () => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
      useCreate.setState({ models: [model], modelId: model.id, prompt: options.prompt });
      open(interior, null);
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const i18n = createInstance();
      await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
      await act(async () => root.render(createElement(I18nextProvider, { i18n },
        createElement(Composer, { model, task: null, busy: false, busyPct: null }))));
    });

    afterEach(() => {
      act(() => root.unmount());
      host.remove();
    });

    it("routes an ordinary Create press to the active frame, not the Create endpoint", async () => {
      const ordinary = vi.spyOn(art, "create");
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-main")!.click());
      expect(regionApi.launch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: "region", operation: "refine", bounds: interior, first: false }), expect.any(AbortSignal),
      );
      expect(ordinary).not.toHaveBeenCalled();
    });

    it.each(["click", "shortcut"] as const)("forwards Shift priority to the active frame on %s", async (method) => {
      await act(async () => {
        if (method === "click") {
          host.querySelector<HTMLButtonElement>(".cr-main")!.dispatchEvent(new MouseEvent("click", {
            shiftKey: true, bubbles: true, cancelable: true,
          }));
        } else {
          window.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Enter", code: "Enter", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
          }));
        }
      });
      expect(regionApi.launch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: "region", operation: "refine", first: true }), expect.any(AbortSignal),
      );
    });

    it.each(["click", "shortcut", "ahead"] as const)("submits the current restored Upscale request on %s without launching Canvas", async (method) => {
      const receipt = restoreUpscaleRecipe({
        kind: "image_upscale", source_work: source.id, mode: "fast", scale: { kind: "factor", factor: 2 },
      });
      if (!receipt) throw new Error("Expected a valid Upscale receipt");
      vi.spyOn(art, "work").mockResolvedValue(source);
      const upscale = vi.spyOn(art, "createUpscale").mockResolvedValue({
        id: "upscale-task", units: [{ index: 0, seed: 7, job_id: "upscale-job" }],
      });
      const ordinary = vi.spyOn(art, "create");
      await act(async () => { expect(useCreate.getState().recallUpscale(receipt, source)).toBe(true); });
      const dialog = host.querySelector<HTMLFormElement>('form[aria-modal="true"]')!;
      const scale = dialog.querySelectorAll("select")[1];
      await act(async () => {
        scale.value = "4";
        scale.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(upscale).not.toHaveBeenCalled();
      await act(async () => {
        if (method === "click") dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
        else dialog.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Enter", code: "Enter", ctrlKey: true, shiftKey: method === "ahead", bubbles: true, cancelable: true,
        }));
      });
      expect(upscale).toHaveBeenCalledExactlyOnceWith({
        kind: "image_upscale", source_work: source.id, mode: "fast", scale: { kind: "factor", factor: 4 },
      }, { ahead: method === "ahead", project: null });
      expect(ordinary).not.toHaveBeenCalled();
      expect(regionApi.work).not.toHaveBeenCalled();
      expect(regionApi.launch).not.toHaveBeenCalled();
    });
  });
});
