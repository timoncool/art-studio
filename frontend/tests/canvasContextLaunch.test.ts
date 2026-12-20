import { bindInlineText } from "../src/components/canvas/fabric/inlineText";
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
import { initialState, regionSampling, useRegion } from "../src/components/canvas/region/regionState";
import Composer from "../src/components/create/Composer";
import Actions from "../src/components/create/Actions";
import { fromWorks } from "../src/components/create/taskViews";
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

  it("uses the soft img2img strength limit for manual P-H3 masks even with word editing available", async () => {
    const tab = open(null, selection);
    const card = { ...incompatible, family: "p-h3-image", caps: { ...incompatible.caps, edit_by_words: true, references: 4, max_refine_strength: 0.35 } };
    await launchCanvasContext(tab, card, options, new AbortController());
    expect(vi.mocked(regionApi.launch).mock.calls[0][0]).toMatchObject({
      kind: "region", operation: "edit", options: { prompt: options.prompt, strength: 0.35 },
    });
  });

  it("applies sampling, feather and context from the selection, not from a different model", async () => {
    const tab = open(null, selection);
    const draft = { ...initialState.draft, sampling: { model: model.id, steps: 7, guidance: 2.5, seed: 0 },
      strength: 0.3, area: { ...initialState.draft.area, blend: 10, context: "whole" as const } };
    useRegion.getState().patch(regionKey, { draft });
    const card = { ...model, defaults: { ...model.defaults, guidance: 5 } };
    await launchCanvasContext(tab, card, options, new AbortController());
    expect(vi.mocked(regionApi.launch).mock.calls[0][0]).toMatchObject({
      area: { blend: 10, context: "whole" }, options: { steps: 7, guidance: 2.5, seed: 0, strength: 0.3 },
    });
    expect(regionSampling({ ...card, id: "another" }, draft)).toEqual({});
    expect(regionSampling(model, draft)).toEqual({ steps: 7, seed: 0 });
  });

  it.each([8, 9])("shares the mask generation resolution %i with the main launch and repeat", async (side) => {
    const tab = open(null, selection);
    const draft = initialState.draft;
    useRegion.getState().patch(regionKey, { draft: { ...draft, area: { ...draft.area, target_long_side: side } } });
    await launchCanvasContext(tab, model, options, new AbortController());
    const run = vi.mocked(regionApi.launch).mock.calls[0][0];
    if (run.kind !== "region") throw Error("mask edit expected");
    expect(run.area.target_long_side).toBe(side === 8 ? side : undefined);
    expect(useRegion.getState().documents[regionKey].staged[0].run).toMatchObject({ area: run.area });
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

    // The saved head and digest are captured asynchronously before the POST.
    const submitted = () => act(async () => {
      await vi.waitFor(() => expect(regionApi.launch).toHaveBeenCalledTimes(1));
    });

    it.each(["automatic", "manual", "failed"] as const)("routes %s mask generation to the displayed local model exactly once", async mode => {
      const maskModel: ModelCard = { ...model, id: "edit-turbo", name: "Fibo Edit", family: "fibo2-edit-turbo", inpaint: "dedicated" };
      const soft: ModelCard = { ...incompatible, inpaint: "software", name: "Local soft" };
      const expected = mode === "manual" ? soft : maskModel;
      if (mode === "failed") vi.mocked(regionApi.launch).mockRejectedValueOnce(new Error("fixture"));
      await act(async () => {
        open(null, selection);
        useRegion.getState().patch(regionKey, { cards: [soft, maskModel], draft: {
          ...initialState.draft, model: mode === "manual" ? soft.id : "",
        } });
        useCreate.setState({ raw: { custom: "only for the main form" } });
      });
      expect(host.textContent).toContain(expected.name);
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-main")!.click());
      await submitted();
      const run = vi.mocked(regionApi.launch).mock.calls[0][0];
      if (run.kind !== "region") throw Error("expected region");
      expect(run.options.model).toBe(expected.id);
      expect(run.options).not.toHaveProperty("loras");
      expect(run.options).not.toHaveProperty("raw");
      expect(useCreate.getState().modelId).toBe(model.id);
    });

    it.each(["click", "shortcut", "clean"] as const)("keeps the composer text-only for %s outside frames and selections", async method => {
      const press = vi.fn(async () => true);
      const add = vi.spyOn(art, "addInput").mockResolvedValue({ id: "composite-input", ...size });
      await act(async () => {
        const tab = open(null, null);
        useCanvas.setState({
          flush: vi.fn(async () => true),
          tabs: { tab: { ...tab, pixelGeneration: method === "clean" ? 0 : 1 } },
        });
        useCreate.setState({ press });
      });
      expect(host.querySelector(".cr-neuralize")).toBeNull();
      const edited = method === "click" || method === "shortcut";
      const button = host.querySelector<HTMLButtonElement>(".cr-main")!;
      expect(!!host.querySelector(".cr-only-text")).toBe(edited);
      await act(async () => {
        if (method === "shortcut") window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Enter", code: "Enter", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
        }));
        else button.click();
      });
      expect(press).toHaveBeenCalledExactlyOnceWith({ ahead: method === "shortcut" });
      expect(add).not.toHaveBeenCalled();
      expect(useCreate.getState().mode).toBeNull();
      expect(regionApi.launch).not.toHaveBeenCalled();
    });

    it("keeps Enter local to each control after picking a refinement source", async () => {
      const press = vi.fn(async () => true);
      const start = { input: "prepared", size };
      await act(async () => useCreate.setState({ press, mode: "refine", modePrompt: "A new line", start }));
      const key = (target: Element, init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...init });
        act(() => { target.dispatchEvent(event); });
        return event.defaultPrevented;
      };
      const prompt = host.querySelector("textarea")!;
      const button = host.querySelector<HTMLButtonElement>(".cr-main")!;
      const settings = document.createElement("div");
      settings.innerHTML = '<input type="number"><select></select><div role="combobox"></div><div contenteditable="true"></div>';
      host.append(settings);
      for (const control of [prompt, ...settings.children, button]) expect(key(control)).toBe(false);
      expect(key(prompt, { shiftKey: true })).toBe(false);
      expect(press).not.toHaveBeenCalled();
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-caret")!.click());
      const menu = host.querySelector(".cr-split [role=menu]")!;
      expect(menu.textContent).not.toContain(en.create.launch.refine);
      expect(menu.textContent).toContain(en.create.go);
      expect(host.querySelector(".cr-cx-refine .cr-start")?.getAttribute("src")).toBe(art.inputUrl(start.input));
      expect(key(menu.querySelector("button")!, { key: "Escape", code: "Escape" })).toBe(true);
      expect(useCreate.getState()).toMatchObject({ mode: "refine", start, modePrompt: "A new line" });
      expect(key(prompt, { ctrlKey: true })).toBe(true);
      expect(press).toHaveBeenCalledExactlyOnceWith({ ahead: false });
      // Happy DOM does not synthesize the native click from a keydown.
      await act(async () => button.click());
      expect(press).toHaveBeenCalledTimes(2);
      expect(key(prompt, { key: "Escape", code: "Escape" })).toBe(true);
      expect(useCreate.getState().mode).toBeNull();
    });

    it.each(["model", "alternate"])("pairs the selected series member's prompt with exactly the previewed composite on %s", async id => {
      const alternate = { ...model, id: "alternate", name: "Alternate", family: "other" };
      const queue = vi.fn<ReturnType<typeof useCreate.getState>["queue"]>(async build => {
        const recipe = typeof build === "function" ? await build() : build;
        expect(recipe).toMatchObject({ model: id, operation: "refine", prompt: source.prompt, source: { input: "visible" } });
        return true;
      });
      const read = vi.spyOn(art, "work").mockResolvedValue(source);
      const add = vi.spyOn(art, "addInput").mockResolvedValue({ id: "visible", ...size });
      const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:visible");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      const chosen = { ...source, parent: null, model: model.id, task: "variants", seed: 2 };
      const [task] = fromWorks([{ ...chosen, id: "sibling", prompt: "Wrong prompt" }, chosen]);
      const app = createInstance();
      await app.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
      await act(async () => {
        open(null, null);
        useCanvas.setState({ flush: vi.fn(async () => true) });
        useCreate.setState({ queue, modelId: id, models: [model, alternate], prompt: "Different draft",
          tasks: [task], activeTask: task.id, activeUnit: 0 });
        root.render(createElement(I18nextProvider, { i18n: app }, createElement(Actions, {
          task, unit: task.units[0], canvasEditing: true,
        })));
      });
      // Other result controls may have read this work when mounting.
      read.mockClear();
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-transform-trigger")!.click());
      const panel = document.querySelector(".cr-transform")!;
      expect(read).toHaveBeenCalledWith(source.id);
      expect(panel.querySelector("textarea")!.value).toBe(source.prompt);
      expect(panel.querySelector("img")!.getAttribute("src")).toBe("blob:visible");
      expect(url).toHaveBeenCalledWith(composite);
      expect(add).not.toHaveBeenCalled();
      await act(async () => panel.querySelector<HTMLButtonElement>(".cr-main")!.click());
      expect(add).toHaveBeenCalledExactlyOnceWith(composite);
      expect(queue).toHaveBeenCalledOnce();
      expect(document.querySelector(".cr-transform")).toBeNull();
      expect(useCreate.getState().prompt).toBe("Different draft");
    });

    it.each(["current", "changed", "error"] as const)("snapshots visible layers, not stale text, in the dedicated panel: %s", async scenario => {
      const queue = vi.fn<ReturnType<typeof useCreate.getState>["queue"]>(async build => {
        const recipe = typeof build === "function" ? await build() : build;
        expect(recipe).toMatchObject({ operation: "refine", prompt: source.prompt, source: { input: "pencil-input", strength: 0.25 } });
        return true;
      });
      const flush = vi.fn(async () => { if (scenario === "error") throw new Error("Uncommitted text"); });
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:canvas");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      const unbind = bindInlineText("tab", { hasText: () => true, flush });
      const press = vi.fn(async () => true);
      const add = vi.spyOn(art, "addInput").mockResolvedValue({ id: "pencil-input", ...size });
      const [task] = fromWorks([{ ...source, parent: null, model: model.id, seed: 1, task: "selected" }]);
      const app = createInstance();
      await app.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
      await act(async () => {
        open(null, null);
        useCanvas.setState({ flush: vi.fn(async () => true) });
        useCreate.setState({ press, queue, prompt: "Unrelated beetle", tasks: [task], activeTask: task.id, activeUnit: 0 });
        root.render(createElement(I18nextProvider, { i18n: app }, createElement(Actions, {
          task, unit: task.units[0], canvasEditing: true,
        })));
      });
      try {
        await act(async () => host.querySelector<HTMLButtonElement>(".cr-transform-trigger")!.click());
        expect(flush).toHaveBeenCalledOnce();
        const panel = document.querySelector(".cr-transform")!;
        expect(panel.querySelector("textarea")!.value).toBe(source.prompt);
        expect(add).not.toHaveBeenCalled();
        expect(press).not.toHaveBeenCalled();
        const submit = panel.querySelector<HTMLButtonElement>(".cr-main")!;
        if (scenario === "error") {
          expect(submit.disabled).toBe(true);
          expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Uncommitted text");
          return;
        }
        expect(submit.disabled).toBe(false);
        await act(async () => {
          useCreate.setState({ strength: 60 });
          if (scenario === "changed") open(null, null);
        });
        await act(async () => submit.click());
        if (scenario === "changed") {
          expect(queue).not.toHaveBeenCalled();
          expect(add).not.toHaveBeenCalled();
          expect(panel.querySelector('[role="alert"]')).toBeTruthy();
        } else {
          expect(add).toHaveBeenCalledExactlyOnceWith(composite);
          expect(queue).toHaveBeenCalledOnce();
          expect(document.querySelector(".cr-transform")).toBeNull();
          expect(useCreate.getState().prompt).toBe("Unrelated beetle");
        }
      } finally {
        await act(async () => unbind());
      }
    });

    it("keeps the edited sky prompt and single-edge context through the bottom composer", async () => {
      await act(async () => {
        open(outside, null);
        useCreate.setState({ prompt: "красивое голубое небо // draft", extendContext: 192, seed: "42", steps: "8" });
      });
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-main")!.click());
      await submitted();
      expect(regionApi.launch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: "extend", recipe: expect.objectContaining({
          prompt: "красивое голубое небо", extend_context: 192, seed: 42, steps: 8, extend: { left: 2, top: 0, right: 0, bottom: 0 },
        }) }), expect.any(AbortSignal),
      );
    });

    it("routes an ordinary Create press to the active frame, not the Create endpoint", async () => {
      const ordinary = vi.spyOn(art, "create");
      await act(async () => host.querySelector<HTMLButtonElement>(".cr-main")!.click());
      await submitted();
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
      await submitted();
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
