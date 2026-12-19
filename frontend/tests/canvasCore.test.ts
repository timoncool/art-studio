import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import CanvasSession from "../src/components/canvas/CanvasSession";
import CanvasSurface from "../src/components/canvas/CanvasSurface";
import { documentApi, documentTools, canvasError } from "../src/components/canvas/canvasApi";
import { vision } from "../src/components/canvas/region/regionApi";
import {
  centeredView, coverageAlpha, coversBounds, deviceTransform, drawBrush, inBounds, renderDocument, toDocument, toViewport, zoomAt,
} from "../src/components/canvas/canvasPixels";
import { canMoveLayer, createCanvasStore, mergeCanvas, openProjectCanvas, useCanvas, type CompositeResultDraft } from "../src/components/canvas/canvasStore";
import type { CanvasNode, Descriptor, EditorMetadata, HashRef, MediaRef, StoredDocument } from "../src/components/canvas/canvasTypes";
import { useProjects } from "../src/components/projects/projectStore";
import Hotkeys from "../src/components/shell/Hotkeys";
import { art } from "../src/lib/art";
import { projectsApi } from "../src/lib/projectsApi";

const png = () => new Blob(["mock PNG"], { type: "image/png" });
const group = { kind: "stack", name: "Group", visible: true, opacity: 1, isolated: false, op: "svg:src-over" } as const;
const raster = (name: string): CanvasNode => ({
  kind: "layer", name, visible: true, opacity: 1, x: -2, y: 3, op: "svg:src-over", png: { hash: name },
});
const descriptor = (id: string): Descriptor => ({
  width: 20, height: 18, merged: { hash: "merged" }, work_ids: [id], stack: [{ ...group, children: [raster(id)] }],
  edit_metadata: { unrelated: { kept: true } },
});
const initial = (id: string): StoredDocument => ({
  pid: "project", id, head: "root", active: "root", revision: 1, document: descriptor(id),
  steps: [{ id: "root", parent: null, timestamp: 100, reason: "open" }], points: [],
});
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });

const capturedCanvasGet = {
  pid: "2c0d5d1b48",
  id: "e38e13988b",
  head: "e83caca943",
  revision: 4,
  active: "e83caca943",
  steps: [{
    id: "e83caca943",
    parent: null,
    reason: "edit",
    at: 1796393886,
    preview: "b78334bb5ee7e1e0b6c04f81c7edbf118aede28a2dd0eed9bf0dab66930e1300",
  }],
  points: [],
  document: {
    width: 1024,
    height: 1024,
    resolution: null,
    merged: { hash: "ed259806ccd26e76f734d78447f2a50d2da65d40dbfc1de6d2423a543b4a8e5d" },
    stack: [{
      kind: "layer",
      name: "56ed1b5b3e364285889d77b8b25691c0",
      x: 0,
      y: 0,
      opacity: 1,
      visible: true,
      op: "svg:src-over",
      png: { hash: "ed259806ccd26e76f734d78447f2a50d2da65d40dbfc1de6d2423a543b4a8e5d" },
    }],
    work_ids: ["56ed1b5b3e364285889d77b8b25691c0"],
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

const strokeRaster = (encode: (callback: BlobCallback) => void) => ({ toBlob: encode }) as HTMLCanvasElement;

function service(...ids: string[]) {
  let revision = 1;
  const docs = new Map<string, { head: string; steps: StoredDocument["steps"]; versions: Map<string, Descriptor> }>(ids.map((id) => {
    const start = initial(id);
    return [id, { head: start.head, steps: [...start.steps], versions: new Map([[start.head, start.document]]) }];
  }));
  const toHash = (ref: MediaRef): HashRef => "hash" in ref ? ref : { hash: `hash-${ref.input_id}` };
  const tree = (nodes: CanvasNode<MediaRef>[]): CanvasNode[] => nodes.map((node) => node.kind === "stack"
    ? { ...node, children: tree(node.children) } : { ...node, png: toHash(node.png) });
  let uploaded = 0;
  const port: typeof documentApi = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn(async (pid, id, step) => {
      const record = docs.get(id)!;
      const active = step ?? record.head;
      return { pid, id, revision, head: record.head, active, steps: [...record.steps], points: [], document: record.versions.get(active)! };
    }),
    open: vi.fn(async (body) => {
      const id = "workId" in body ? body.workId : "ora";
      return { pid: body.pid ?? "project", id, revision, head: docs.get(id)!.head };
    }),
    save: vi.fn(async (pid, id, body, expected) => {
      if (expected !== revision) throw canvasError("project_changed");
      const record = docs.get(id)!;
      if (body.baseStep !== record.head) throw canvasError("document_superseded");
      revision++;
      const head = `step-${revision}`;
      record.steps.push({ id: head, parent: record.head, timestamp: 100 + revision, reason: body.reason });
      record.head = head;
      record.versions.set(head, { ...body.document, stack: tree(body.document.stack), merged: toHash(body.document.merged) });
      return { pid, id, revision, head };
    }),
    checkout: vi.fn(async (pid, id, step, expected) => {
      if (expected !== revision) throw canvasError("project_changed");
      docs.get(id)!.head = step;
      return { pid, id, revision: ++revision, head: step };
    }),
    media: vi.fn(async () => png()),
    upload: vi.fn(async () => ({ input_id: String(++uploaded) })),
    exportOra: vi.fn(async (_pid, _id, path) => ({ path })),
  };
  const merge = vi.fn<typeof mergeCanvas>(async () => png());
  return { port, merge, store: createCanvasStore(port, merge), saveProjectForm: () => ++revision };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("canvas coordinates and pixels", () => {
  it("requires a new brush raster when the old layer cannot cover the resized document", () => {
    const document = { x: 0, y: 0, width: 28, height: 26 };
    expect(coversBounds({ x: 4, y: 2, width: 20, height: 18 }, document)).toBe(false);
    expect(coversBounds({ ...document, x: 1 }, document)).toBe(false);
    expect(coversBounds({ x: -3, y: -1, width: 31, height: 27 }, document)).toBe(true);
  });

  it("round trips CSS positions after anchored zoom and separates DPR from the viewport transform", () => {
    const view = centeredView(925, 810, 624, 532);
    const point = { x: 600, y: 200 };
    const position = toViewport(view, point);
    const zoomed = zoomAt(view, position, 1.57);
    expect(toViewport(zoomed, point).x).toBeCloseTo(position.x);
    expect(toViewport(zoomed, point).y).toBeCloseTo(position.y);
    const panned = { ...zoomed, x: zoomed.x - 57, y: zoomed.y + 18 };
    const css = toViewport(panned, point);
    const roundTrip = toDocument(panned, { x: 91 + css.x, y: 23 + css.y }, { left: 91, top: 23 });
    expect(roundTrip.x).toBeCloseTo(point.x);
    expect(roundTrip.y).toBeCloseTo(point.y);
    expect(deviceTransform(panned, 2.25)).toEqual([panned.scale * 2.25, 0, 0, panned.scale * 2.25, panned.x * 2.25, panned.y * 2.25]);
    expect(inBounds({ x: -2, y: 3, width: 20, height: 18 }, { x: -2, y: 3 })).toBe(true);
    expect(inBounds({ x: -2, y: 3, width: 20, height: 18 }, { x: 18, y: 3 })).toBe(false);
  });

  it("clips an eraser to its stroke raster and leaves the source untouched", () => {
    const base = { fill: vi.fn() };
    const brush = { size: 12, hardness: 1, opacity: 0.8, foreground: "red", background: "white" };
    const modes: string[] = [];
    const stroke = {
      globalCompositeOperation: "", globalAlpha: 1, save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
      rect: vi.fn(), clip: vi.fn(), arc: vi.fn(), fill() { modes.push(this.globalCompositeOperation); },
    };
    const point = { x: 4, y: 7 };
    for (const eraser of [false, true]) {
      drawBrush(stroke as unknown as CanvasRenderingContext2D, point, point, brush, eraser, { x: -2, y: -1, width: 18, height: 17 });
    }
    expect(stroke.rect).toHaveBeenCalledWith(-2, -1, 18, 17);
    expect(modes).toEqual(["source-over", "destination-out"]);
    expect(base.fill).not.toHaveBeenCalled();
  });

  it("renders bottom first, applies the parent blend to a filter replacement and interprets grayscale masks as coverage", () => {
    const calls: [string, number, string][] = [];
    const context = {
      canvas: { width: 100, height: 100 }, save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), setTransform: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), clip: vi.fn(), rect: vi.fn(), globalAlpha: 1, globalCompositeOperation: "",
      drawImage(image: string) { calls.push([image, this.globalAlpha, this.globalCompositeOperation]); },
    };
    const doc = { ...descriptor("base"), stack: [
      raster("filtered"), raster("unused mask"), { ...raster("parent"), opacity: 0.4, op: "svg:multiply" }, raster("base"),
    ] };
    const tags: EditorMetadata = { version: 1, layers: [
      { id: "filter", kind: "filter", locked: false, meta: { parentId: "parent" } },
      { id: "mask", kind: "mask", locked: false }, { id: "parent", kind: "raster", locked: false },
      { id: "base", kind: "raster", locked: true },
    ] };
    renderDocument(context as unknown as CanvasRenderingContext2D, doc, tags, (ref) => (ref as HashRef).hash as unknown as ImageBitmap, { scale: 1, x: 0, y: 0 });
    expect(calls).toEqual([["base", 1, "source-over"], ["filtered", 0.4, "multiply"]]);
    const samples = new Uint8ClampedArray([0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 100]);
    coverageAlpha(samples);
    expect([samples[3], samples[7], samples[11]]).toEqual([0, 128, 100]);
  });
});

describe("revisioned canvas documents", () => {
  it("renders the live composite without saving or changing the active document", async () => {
    const { port, merge, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const layer = store.getState().tabs[key].layers.find((item) => item.node.kind === "layer")!;
    const preview = png();
    state.preview(key, layer.id, preview);
    const start = store.getState().tabs[key];
    const result = await state.compositePixels(key);
    expect(result.type).toBe("image/png");
    expect(merge).toHaveBeenCalledWith(start.descriptor, start.tags, expect.any(Function), new Map([[layer.id, preview]]));
    expect(store.getState().tabs[key]).toBe(start);
    expect(port.save).not.toHaveBeenCalled();
  });

  it("discards an encoded composite when the document preview changes while rendering", async () => {
    const { merge, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const layer = store.getState().tabs[key].layers.find((item) => item.node.kind === "layer")!;
    const rendered = deferred<Blob>();
    merge.mockImplementationOnce(() => rendered.promise);
    const result = state.compositePixels(key);
    state.preview(key, layer.id, png());
    rendered.resolve(png());
    await expect(result).rejects.toMatchObject({ code: "canvas_stale_action" });
  });

  it("blocks export while the brush is still painting", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    state.changeView(key, { painting: true });
    await expect(state.exportOra(key, "D:/stroke.ora")).rejects.toMatchObject({ code: "canvas_busy" });
    expect(port.exportOra).not.toHaveBeenCalled();
  });

  it("exports the acknowledged stroke revision after a deferred encoder and save", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const { incarnation } = store.getState().tabs[key];
    const encoded = deferred<Blob>();
    const saved = deferred<void>();
    const saveStarted = deferred<void>();
    const save = vi.mocked(port.save).getMockImplementation()!;
    vi.mocked(port.save).mockImplementationOnce(async (...args) => {
      saveStarted.resolve();
      await saved.promise;
      return save(...args);
    });
    const pixels = png();
    const raster = strokeRaster((callback) => { void encoded.promise.then(callback); });
    state.releaseStroke(key, incarnation, { id: null, x: 0, y: 0, generation: 0, name: "Stroke", raster });
    const exporting = state.exportOra(key, "D:/stroke.ora");
    expect(port.exportOra).not.toHaveBeenCalled();
    expect(port.save).not.toHaveBeenCalled();
    encoded.resolve(pixels);
    await saveStarted.promise;
    expect(port.exportOra).not.toHaveBeenCalled();
    saved.resolve();
    await exporting;

    expect(port.upload).toHaveBeenCalledWith(pixels);
    expect(port.exportOra).toHaveBeenCalledExactlyOnceWith("project", "one", "D:/stroke.ora", "step-2");
    expect(store.getState().tabs[key]).toMatchObject({ generation: 1, saved: 1, pendingStroke: null, strokeProblem: null });
  });

  it("keeps the released raster after an encoding failure and keeps its PNG after a save failure", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const { incarnation } = store.getState().tabs[key];
    const pixels = png();
    const toBlob = vi.fn<(callback: BlobCallback) => void>().mockImplementationOnce((callback) => callback(null))
      .mockImplementation((callback) => callback(pixels));
    const raster = strokeRaster(toBlob);
    state.releaseStroke(key, incarnation, { id: null, x: 0, y: 0, generation: 0, name: "Stroke", raster });
    await expect(state.exportOra(key, "D:/stroke.ora")).rejects.toMatchObject({ code: "canvas_unsaved" });
    expect(port.exportOra).not.toHaveBeenCalled();
    expect(store.getState().tabs[key]).toMatchObject({ pendingStroke: { raster }, strokeProblem: { code: "canvas_encode" }, head: "root" });

    vi.mocked(port.save).mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(state.flush(key, true)).resolves.toBe(false);
    await expect(state.exportOra(key, "D:/stroke.ora")).rejects.toMatchObject({ code: "canvas_unsaved" });
    const tab = store.getState().tabs[key];
    expect(tab.descriptor.stack[0]).toMatchObject({ png: pixels });
    expect(tab).toMatchObject({ generation: 1, saved: 0, problem: { detail: "disk unavailable" }, pendingStroke: null, strokeProblem: null });
    expect(port.exportOra).not.toHaveBeenCalled();
    expect(toBlob).toHaveBeenCalledTimes(2);

    await expect(state.flush(key, true)).resolves.toBe(true);
    await state.exportOra(key, "D:/stroke.ora");
    expect(port.exportOra).toHaveBeenCalledExactlyOnceWith("project", "one", "D:/stroke.ora", "step-2");
    expect(toBlob).toHaveBeenCalledTimes(2);
  });

  it("keeps the promoted bitmap paintable while the media endpoint is delayed", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const start = store.getState().tabs[key];
    state.changeView(key, { settings: { ...start.settings, hardness: 1 } });
    const first = png();
    const second = png();
    const remote = png();
    const bitmap = () => ({ width: 20, height: 18, close: vi.fn() });
    const firstBitmap = bitmap();
    const secondBitmap = bitmap();
    const remoteBitmap = bitmap();
    vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => (
      blob === first ? firstBitmap : blob === second ? secondBitmap : blob === remote ? remoteBitmap : bitmap()
    )));
    const acknowledged = deferred<void>();
    const acknowledgementStarted = deferred<void>();
    const getVersion = vi.mocked(port.get).getMockImplementation()!;
    vi.mocked(port.get).mockImplementationOnce(async (...args) => {
      acknowledgementStarted.resolve();
      await acknowledged.promise;
      return getVersion(...args);
    });
    const media = deferred<Blob>();
    const getMedia = vi.spyOn(documentApi, "media").mockImplementation(async (_pid, _id, hash) => {
      if (hash === "one") return png();
      if (hash === "different-remote-image") return remote;
      return media.promise;
    });
    const contexts = new Map<HTMLCanvasElement, { drawImage: ReturnType<typeof vi.fn>; fill: ReturnType<typeof vi.fn> }>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      const existing = contexts.get(this);
      if (existing) return existing as unknown as CanvasRenderingContext2D;
      const context = {
        canvas: this, save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), setTransform: vi.fn(), setLineDash: vi.fn(),
        clearRect: vi.fn(), beginPath: vi.fn(), clip: vi.fn(), strokeRect: vi.fn(), rect: vi.fn(), arc: vi.fn(),
        drawImage: vi.fn(), fill: vi.fn(),
      };
      contexts.set(this, context);
      return context as unknown as CanvasRenderingContext2D;
    });
    const rasters: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
      rasters.push(this);
      callback(rasters.length === 1 ? first : second);
    });
    const viewport = document.createElement("div");
    Object.defineProperties(viewport, { clientWidth: { value: 100 }, clientHeight: { value: 100 } });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    document.body.append(viewport);
    const root = createRoot(viewport);
    const previous = useCanvas.getState();
    useCanvas.setState(store.getState(), true);
    const stop = store.subscribe((next) => useCanvas.setState(next, true));
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: { canvas: { title: "Canvas", kind: { stroke: "Brush strokes" } } } } } });
    function Surface() {
      const tab = useCanvas((current) => current.tabs[key]);
      return createElement(CanvasSurface, { tab, viewport, ref: null });
    }
    let picture!: HTMLCanvasElement;
    const pointer = (type: string, x: number) => picture.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: 49 }));
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Surface))));
      picture = viewport.querySelector<HTMLCanvasElement>("canvas.cv-picture")!;
      Object.assign(picture, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() });
      await act(frame);
      await act(async () => { pointer("pointerdown", 47); pointer("pointerup", 47); await acknowledgementStarted.promise; });
      await act(frame);
      expect(contexts.get(picture)?.drawImage).toHaveBeenCalledWith(firstBitmap, 0, 0);

      await act(async () => { acknowledged.resolve(); await state.flush(key); });
      await act(frame);
      expect(getMedia.mock.calls.map(([, , hash]) => hash)).toEqual(["one"]);
      expect(firstBitmap.close).not.toHaveBeenCalled();
      await act(async () => { pointer("pointerdown", 54); pointer("pointerup", 54); await state.flush(key); });
      expect(rasters).toHaveLength(2);
      expect(contexts.get(rasters[1])?.drawImage).toHaveBeenCalledWith(firstBitmap, 0, 0);
      expect(contexts.get(rasters[1])?.fill).toHaveBeenCalledOnce();
      expect(port.upload).toHaveBeenCalledWith(second);
      expect(store.getState().tabs[key]).toMatchObject({ generation: 2, saved: 2 });

      const current = await port.get("project", "one");
      const layer = current.document.stack[0];
      if (layer.kind !== "layer") throw new Error("Expected the stroke layer");
      const changed = { ...current.document, stack: [{ ...layer, png: { hash: "different-remote-image" } }, ...current.document.stack.slice(1)] };
      vi.mocked(port.get).mockResolvedValueOnce({ ...current, document: changed });
      await act(async () => {
        store.setState({ tabs: { [key]: { ...store.getState().tabs[key], problem: { code: "project_changed", detail: "remote" } } } });
        await state.reloadConflict(key);
      });
      await act(frame);
      expect(getMedia).toHaveBeenCalledWith("project", "one", "different-remote-image");
      expect(contexts.get(picture)?.drawImage).toHaveBeenCalledWith(remoteBitmap, 0, 0);

      let resultGroupId = "";
      await act(async () => {
        media.resolve(png());
        const live = store.getState().tabs[key];
        resultGroupId = state.addCompositeResult(key, {
          name: "Region result", knockoutName: "Clear", png: png(),
          incarnation: live.incarnation, generation: live.generation, width: live.doc.width, height: live.doc.height,
        }, png()).id;
        expect(await state.flush(key)).toBe(true);
        const knockout = store.getState().tabs[key].tags.layers[0].children![1];
        state.changeView(key, { activeLayerId: knockout.id });
      });
      await act(frame);
      await act(async () => { pointer("pointerdown", 49); pointer("pointerup", 49); await state.flush(key); });
      const painted = store.getState().tabs[key];
      expect(painted.tags.layers[0]).toMatchObject({ kind: "stroke" });
      expect(painted.tags.layers[1]).toMatchObject({ id: resultGroupId, children: [{ kind: "region" }, { kind: "mask" }] });
    } finally {
      await act(async () => root.unmount());
      stop();
      useCanvas.setState(previous, true);
      viewport.remove();
      expect(firstBitmap.close).toHaveBeenCalledOnce();
    }
  });

  it("coalesces edits during a save without overwriting the latest snapshot or reuploading retained pixels", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openWork("one", null);
    const key = store.getState().active!;
    const gate = deferred<void>();
    const began = deferred<void>();
    const save = vi.mocked(port.save).getMockImplementation()!;
    vi.mocked(port.save).mockImplementationOnce(async (...args) => {
      began.resolve();
      await gate.promise;
      return save(...args);
    });
    const id = state.addLayer(key, { name: "Stroke", kind: "stroke", png: png() }).id;
    await began.promise;
    state.patchLayer(key, id, { name: "Sketch" });
    state.patchLayer(key, id, { opacity: 0.25 });
    gate.resolve();
    expect(await state.flush(key)).toBe(true);
    const tab = store.getState().tabs[key];
    expect(tab.layers[0]).toMatchObject({ name: "Sketch", opacity: 0.25 });
    expect(tab.generation).toBe(tab.saved);
    expect(port.upload).toHaveBeenCalledTimes(3);
    expect(port.save).toHaveBeenLastCalledWith("project", "one", expect.objectContaining({ baseStep: "step-2" }), 2);
    expect(tab.history.steps.map((step) => step.id)).toEqual(["root", "step-2", "step-3"]);
  });

  it("keeps dirty data when a write fails, retries explicitly, and never retries a conflict", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const base = store.getState().tabs[key].layers[1];
    vi.mocked(port.save).mockRejectedValueOnce(new Error("offline"));
    state.patchLayer(key, base.id, { locked: true });
    expect(await state.flush(key)).toBe(false);
    await state.close(key);
    expect(store.getState().tabs[key]).toMatchObject({ generation: 1, saved: 0, problem: { detail: "offline" } });
    expect(await state.flush(key, true)).toBe(true);
    const savedTab = store.getState().tabs[key];
    expect(() => state.patchLayer(key, base.id, { png: png() })).toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    expect(store.getState().tabs[key]).toBe(savedTab);
    vi.mocked(port.save).mockRejectedValueOnce(canvasError("project_changed"));
    state.patchLayer(key, base.id, { locked: false });
    expect(await state.flush(key)).toBe(false);
    expect(await state.flush(key, true)).toBe(false);
    expect(port.save).toHaveBeenCalledTimes(3);
  });

  it("retries at a newer project revision only while the saved document head matches", async () => {
    const { port, store, saveProjectForm } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const base = store.getState().tabs[key].layers[1];
    expect(saveProjectForm()).toBe(2);
    state.patchLayer(key, base.id, { name: "Draft" });
    expect(await state.flush(key)).toBe(true);
    expect(vi.mocked(port.save).mock.calls.map((call) => call[3])).toEqual([1, 2]);
    expect(store.getState().tabs[key]).toMatchObject({ head: "step-3", revision: 3, saved: 1, problem: null });

    await port.checkout("project", "one", "root", 3);
    state.patchLayer(key, base.id, { name: "Conflicting draft" });
    expect(await state.flush(key)).toBe(false);
    expect(await state.flush(key, true)).toBe(false);
    expect(vi.mocked(port.save).mock.calls.map((call) => call[3])).toEqual([1, 2, 3]);
    expect(store.getState().tabs[key]).toMatchObject({ head: "step-3", generation: 2, saved: 1, problem: { code: "project_changed" } });
  });

  it("discards a failed local draft only on explicit close and leaves other tabs intact", async () => {
    const { port, store } = service("one", "two");
    const state = store.getState();
    await state.openProject("project", "one");
    const one = store.getState().active!;
    await state.openProject("project", "two");
    const two = store.getState().active!;
    vi.mocked(port.save).mockRejectedValueOnce(canvasError("project_missing"));
    state.addLayer(two, { name: "Draft", kind: "stroke", png: png() });
    await state.close(two, true);
    expect(store.getState().tabs[two]).toBeDefined();
    await state.close(two);
    expect(store.getState().tabs[two]).toMatchObject({ generation: 1, saved: 0, problem: { code: "project_missing" } });
    await state.close(two, true);
    expect(store.getState().tabs[two]).toBeUndefined();
    expect(store.getState()).toMatchObject({ order: [one], active: one });
    expect(port.save).toHaveBeenCalledTimes(1);
  });

  it("restores the selected work and ignores a late open from a different project", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    const gate = deferred<StoredDocument>();
    const began = deferred<void>();
    vi.mocked(port.get).mockImplementationOnce(() => { began.resolve(); return gate.promise; });
    const old = state.openWork("one", "project");
    await began.promise;
    expect(store.getState().openTarget).toEqual({ work: "one", pid: "project" });
    await state.openWork("one", "other");
    gate.resolve(initial("one"));
    await old;
    const { tabs, active, openTarget, order } = store.getState();
    expect(openTarget).toBeNull();
    expect(order).toEqual([active]);
    expect(tabs[active!].doc).toMatchObject({ sourceWork: "one", pid: "other" });
  });

  it("does not expose a document with mismatched identity or saved source", async () => {
    const { port, store } = service("one", "two");
    const state = store.getState();
    const stale = initial("one");
    stale.document.edit_metadata = { art_studio_canvas: {
      version: 1, source_work: "two", layers: [{ id: "parent", kind: "group", locked: false,
        children: [{ id: "child", kind: "raster", locked: false }] }],
    } };
    vi.mocked(port.get).mockResolvedValueOnce(initial("two")).mockResolvedValueOnce(stale);
    for (const detail of ["document_identity", "source_identity"]) {
      await state.openWork("one", "project");
      expect(store.getState()).toMatchObject({ active: null, order: [], openProblem: { code: "canvas_bad_response", detail } });
    }
    state.deactivate();
    state.retryOpen();
    expect(store.getState()).toMatchObject({ active: null, opening: false, openTarget: null });
  });

  it("returns to the preview without closing tabs or letting a late open take over", async () => {
    const { port, store } = service("one", "two");
    const state = store.getState();
    await state.openProject("project", "one");
    const one = store.getState().active!;
    const gate = deferred<StoredDocument>();
    const began = deferred<void>();
    vi.mocked(port.get).mockImplementationOnce(() => { began.resolve(); return gate.promise; });
    const opening = state.openProject("project", "two");
    await began.promise;
    state.deactivate();
    gate.resolve(initial("two"));
    await opening;
    expect(store.getState()).toMatchObject({ active: null, order: [one], opening: false });
    state.focus(one);
    expect(store.getState().active).toBe(one);
  });

  it("deactivates the canvas on project switches without dropping the draft", async () => {
    const { port, store } = service("one");
    const previousCanvas = useCanvas.getState();
    const previousProject = useProjects.getState().current;
    const current = { id: "project", name: "First", revision: 1, pinned: false, boards: [] };
    try {
      const state = store.getState();
      await state.openProject(current.id, "one");
      const key = store.getState().active!;
      vi.mocked(port.save).mockRejectedValueOnce(new Error("offline"));
      state.addLayer(key, { name: "Draft", kind: "stroke", png: png() });
      expect(await state.flush(key)).toBe(false);
      const { tabs, order } = store.getState();

      useProjects.setState({ current });
      useCanvas.setState({ active: key, order, tabs });
      useProjects.setState({ current: { ...current, revision: 2 } });
      expect(useCanvas.getState().active).toBe(key);
      useProjects.setState({ current: { ...current, id: "another" } });
      expect(useCanvas.getState()).toMatchObject({ active: null, order: [key] });
      expect(useCanvas.getState().tabs[key]).toBe(tabs[key]);
    } finally {
      useProjects.setState({ current: previousProject });
      useCanvas.setState(previousCanvas, true);
    }
  });

  it("keeps opacity and blend on the parent of an attached filter", async () => {
    const { store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const parent = store.getState().tabs[key].layers[1];
    const filter = state.addLayer(key, { name: "Filter", kind: "filter", png: png(), parentId: parent.id });
    expect(await state.flush(key)).toBe(true);
    const before = store.getState().tabs[key];
    expect(() => state.patchLayer(key, filter.id, { opacity: 0, meta: { strength: 1 } }))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    expect(() => state.patchLayer(key, filter.id, { op: "svg:multiply" }))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    expect(store.getState().tabs[key]).toBe(before);
    state.patchLayer(key, parent.id, { opacity: 0.5, op: "svg:multiply" });
    state.patchLayer(key, filter.id, { visible: false });
    state.patchLayer(key, filter.id, { png: png(), meta: { adjustment: { brightness: 8 } } });
    expect(store.getState().tabs[key].layers.find((layer) => layer.id === filter.id)).toMatchObject({
      visible: false, meta: { parentId: parent.id, adjustment: { brightness: 8 } },
    });
    state.patchLayer(key, parent.id, { locked: true });
    expect(() => state.patchLayer(key, filter.id, { png: png() }))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    expect(await state.flush(key)).toBe(true);
  });

  it("accepts a full composite at the root and undoes both its clear and result in one checkout", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const originalLayer = store.getState().tabs[key].layers[1];
    state.changeView(key, { activeLayerId: originalLayer.id });
    const before = store.getState().tabs[key];
    const resultPng = new Blob(["result pixels"], { type: "image/png" });
    const knockoutPng = new Blob(["opaque clear"], { type: "image/png" });
    const receipt = state.addCompositeResult(key, {
      name: "Region result", png: resultPng, knockoutName: "Clear canvas for result", workId: "result",
      meta: { regionWork: "result", sourceWork: "one" },
      incarnation: before.incarnation, generation: before.generation, width: before.doc.width, height: before.doc.height,
    }, knockoutPng);
    const current = store.getState().tabs[key];

    expect(receipt.generation).toBe(before.generation + 1);
    expect(current.activeLayerId).toBe(receipt.id);
    expect(current.descriptor.work_ids).toEqual(["one", "result"]);
    expect(current.descriptor.stack[1]).toBe(before.descriptor.stack[0]);
    expect(current.tags.layers[1]).toBe(before.tags.layers[0]);
    expect(current.descriptor.stack[0]).toEqual({
      kind: "stack", isolated: false, opacity: 1, visible: true, op: "svg:src-over", name: "Region result",
      children: [
        { kind: "layer", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", name: "Region result", png: resultPng },
        { kind: "layer", x: 0, y: 0, visible: true, opacity: 1, op: "svg:dst-out", name: "Clear canvas for result", png: knockoutPng },
      ],
    });
    const tag = current.tags.layers[0];
    expect(tag).toMatchObject({
      id: receipt.id, kind: "group", meta: { regionWork: "result", sourceWork: "one", compositeResult: true },
      children: [{ kind: "region", locked: false }, { kind: "mask", locked: true }],
    });

    let alpha = 0;
    const drawOrder: string[] = [];
    const opacities: Record<string, number> = {
      [originalLayer.id]: 0.75, [tag.children![0].id]: 0.5, [tag.children![1].id]: 1,
    };
    const context = {
      canvas: before.doc, save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), setTransform: vi.fn(),
      clearRect: () => { alpha = 0; }, beginPath: vi.fn(), clip: vi.fn(), rect: vi.fn(),
      globalAlpha: 1, globalCompositeOperation: "",
      drawImage(id: string) {
        const amount = opacities[id] * this.globalAlpha;
        alpha = this.globalCompositeOperation === "destination-out" ? alpha * (1 - amount) : amount + alpha * (1 - amount);
        drawOrder.push(id);
      },
    };
    renderDocument(context as unknown as CanvasRenderingContext2D, current.descriptor, current.tags,
      (_ref, id) => id as unknown as ImageBitmap, { scale: 1, x: 0, y: 0 });
    expect(drawOrder).toEqual([originalLayer.id, tag.children![1].id, tag.children![0].id]);
    expect(alpha).toBe(0.5);

    expect(await state.flush(key)).toBe(true);
    const saved = store.getState().tabs[key];
    expect(saved.revision).toBe(before.revision + 1);
    expect(port.save).toHaveBeenCalledTimes(1);
    expect(saved.history.steps).toHaveLength(before.history.steps.length + 1);
    await state.undoEdit(key, receipt.generation);
    expect(port.checkout).toHaveBeenCalledExactlyOnceWith("project", "one", before.head, saved.revision);
    expect(store.getState().tabs[key].descriptor).toEqual(before.descriptor);
    expect(store.getState().tabs[key].tags).toEqual(before.tags);
  });

  it("keeps the original visible for a hidden composite and toggles only the group", async () => {
    const { store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const before = store.getState().tabs[key];
    const { id } = state.addCompositeResult(key, {
      name: "Hidden result", knockoutName: "Clear", png: png(), visible: false,
      incarnation: before.incarnation, generation: before.generation, width: before.doc.width, height: before.doc.height,
    }, png());
    const childIds = store.getState().tabs[key].tags.layers[0].children!.map(child => child.id);
    const view = () => store.getState().tabs[key].layers;
    expect(view()[0]).toMatchObject({ id, visible: false });
    expect(view().filter(layer => childIds.includes(layer.id)).map(layer => [layer.visible, layer.rendered]))
      .toEqual([[true, false], [true, false]]);
    expect(view().find(layer => layer.id === before.layers[1].id)).toMatchObject({ visible: true, rendered: true });
    expect(await state.flush(key)).toBe(true);

    state.patchLayer(key, id, { visible: true });
    expect(view().filter(layer => childIds.includes(layer.id)).map(layer => [layer.visible, layer.rendered]))
      .toEqual([[true, true], [true, true]]);
    expect(await state.flush(key)).toBe(true);
    state.patchLayer(key, id, { visible: false });
    expect(view().filter(layer => childIds.includes(layer.id)).map(layer => [layer.visible, layer.rendered]))
      .toEqual([[true, false], [true, false]]);
    expect(view().find(layer => layer.id === before.layers[1].id)).toMatchObject({ visible: true, rendered: true });
    expect(store.getState().tabs[key].descriptor.stack[1]).toStrictEqual(before.descriptor.stack[0]);
    expect(await state.flush(key)).toBe(true);
  });

  it("keeps the saved result and knockout together through the Canvas workspace", async () => {
    const { store, port, merge } = service("one");
    await store.getState().openProject("project", "one");
    const key = store.getState().active!;
    const before = store.getState().tabs[key];
    const { id } = store.getState().addCompositeResult(key, {
      name: "Region result", knockoutName: "Clear", png: png(),
      incarnation: before.incarnation, generation: before.generation, width: before.doc.width, height: before.doc.height,
    }, png());
    expect(await store.getState().flush(key)).toBe(true);

    const reopened = createCanvasStore(port, merge);
    const editor = reopened.getState();
    await editor.openProject("project", "one");
    const tab = () => reopened.getState().tabs[key];
    const saved = tab();
    const [result, knockout] = saved.tags.layers[0].children!;
    const invalidLayer = expect.objectContaining({ code: "canvas_invalid_layer" });
    expect.soft(canMoveLayer(saved, result.id, knockout.id, "after")).toBe(false);
    expect.soft(() => editor.moveLayer(key, result.id, knockout.id, "after")).toThrow(invalidLayer);
    for (const child of [result, knockout]) {
      expect.soft(() => editor.patchLayer(key, child.id, { visible: false })).toThrow(invalidLayer);
    }
    const added = { name: "Replacement", kind: "edit" as const, png: png() };
    expect.soft(() => editor.addLayer(key, added, { above: result.id, hideOnAccept: true })).toThrow(invalidLayer);
    expect.soft(() => editor.addLayer(key, added, { above: knockout.id })).toThrow(invalidLayer);
    expect.soft(() => editor.addLayer(key, { ...added, parentId: result.id })).toThrow(invalidLayer);
    expect.soft(() => editor.patchLayer(key, result.id, { opacity: 0 })).toThrow(invalidLayer);
    expect.soft(() => editor.patchLayer(key, result.id, { op: "svg:dst-out" })).toThrow(invalidLayer);
    expect.soft(() => editor.patchLayer(key, knockout.id, { locked: false })).toThrow(invalidLayer);
    expect.soft(() => editor.patchLayer(key, id, { op: "svg:multiply" })).toThrow(invalidLayer);
    expect.soft(() => editor.patchLayer(key, id, { meta: { compositeResult: false } })).toThrow(invalidLayer);
    expect(tab()).toBe(saved);

    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {
      canvas: {
        hide: "Hide {{name}}", show: "Show {{name}}", unlock: "Unlock {{name}}", up: "Up", down: "Down",
        reloadSaved: "Reload saved", reloadConfirm: "Reload this document?",
      },
    } } } });
    // Keep image decoding out of the inspector interaction test.
    const media = deferred<Blob>();
    vi.spyOn(documentApi, "media").mockReturnValue(media.promise);
    vi.spyOn(art, "models").mockResolvedValue([]);
    vi.spyOn(vision, "status").mockResolvedValue({
      backend: "unavailable", points: false, text: false, background: false, depth: false,
    });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const previous = useCanvas.getState();
    useCanvas.setState(editor, true);
    const stop = reopened.subscribe(next => useCanvas.setState(next, true));
    const buttons = (selector = "button") => [...container.querySelectorAll<HTMLButtonElement>(selector)];
    const namedButton = (name: string) => buttons().find(button => button.getAttribute("aria-label") === name)!;
    const layerButton = (name: string) => buttons(".cv-layer-name").find(button => button.textContent === name)!;
    const activate = async (button: HTMLButtonElement) => {
      expect(button.disabled).toBe(false);
      button.focus();
      expect(document.activeElement).toBe(button);
      // Happy DOM does not synthesize the native button click from Enter or Space.
      await act(async () => button.click());
    };
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n },
        createElement(CanvasSession), createElement(Hotkeys))));
      const resultButton = buttons(".cv-layer-name").filter(button => button.textContent === "Region result")[1];
      await activate(resultButton);
      expect(tab().activeLayerId).toBe(result.id);
      const row = resultButton.closest(".cv-layer")!;
      expect(resultButton.getAttribute("aria-pressed")).toBe("true");
      expect(namedButton("Up").disabled).toBe(true);
      expect(namedButton("Down").disabled).toBe(true);
      expect(row.getAttribute("draggable")).toBe("false");
      expect(row.querySelector<HTMLButtonElement>('button[aria-label="Hide Region result"]')?.disabled).toBe(true);
      expect(namedButton("Hide Clear").disabled).toBe(true);
      expect(namedButton("Unlock Clear").disabled).toBe(true);
      expect(container.querySelector<HTMLInputElement>('.cv-property-fields input[type="number"]')?.disabled).toBe(true);
      expect(container.querySelector<HTMLSelectElement>(".cv-property-fields select")?.disabled).toBe(true);

      // Another editor saves a replacement raster to the same selected layer.
      const outside = createCanvasStore(port, merge).getState();
      await outside.openProject("project", "one");
      outside.patchLayer(key, result.id, { png: png() });
      expect(await outside.flush(key)).toBe(true);
      const changed = await port.get("project", "one");
      await act(async () => {
        editor.patchLayer(key, before.layers[0].id, { name: "Stale edit" });
        expect(await editor.flush(key)).toBe(false);
      });
      const reload = () => buttons().find(button => button.textContent === "Reload saved")!;
      await activate(reload());
      await activate(reload());
      expect(tab().activeLayerId).toBe(result.id);
      expect(tab().descriptor).toEqual(changed.document);
      expect(container.querySelector('.cv-layer[data-current="true"] .cv-layer-name')?.textContent).toBe("Region result");

      const viewport = container.querySelector<HTMLElement>(".cv-viewport")!;
      const rail = container.querySelector(".cv-rail .canvas-manual-rail")!;
      expect(container.querySelectorAll(".canvas-manual-rail")).toHaveLength(1);
      viewport.focus();
      const hand = new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true, cancelable: true });
      await act(async () => { viewport.dispatchEvent(hand); });
      expect(hand.defaultPrevented).toBe(true);
      expect(tab()).toMatchObject({ tool: "hand", activeLayerId: result.id });
      await activate(namedButton("canvas.tool.rect"));
      expect(tab()).toMatchObject({ tool: "rect", activeLayerId: result.id });
      expect(container.querySelector(".canvas-manual-rail")).toBe(rail);

      Object.defineProperties(viewport, { clientWidth: { value: 20 }, clientHeight: { value: 18 } });
      vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 20, 18));
      const capture = vi.fn();
      const release = vi.fn();
      Object.assign(viewport, { setPointerCapture: capture, hasPointerCapture: () => true, releasePointerCapture: release });
      const touch = (target: Element, type: string) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 7, clientX: 2, clientY: 3,
      }));
      const picture = viewport.querySelector(".cv-picture")!;
      await act(async () => {
        expect(touch(rail, "pointerdown")).toBe(true);
        expect(touch(picture, "pointerdown")).toBe(false);
      });
      expect(capture).toHaveBeenCalledExactlyOnceWith(7);
      expect(viewport.querySelector(".canvas-manual-preview")).not.toBeNull();
      await act(async () => {
        touch(viewport, "pointercancel");
        touch(viewport, "pointerup");
      });
      expect(release).toHaveBeenCalledExactlyOnceWith(7);
      expect(viewport.querySelector(".canvas-manual-preview")).toBeNull();
      expect(tab().selection).toBeNull();

      await activate(namedButton("Hide Region result"));
      expect(tab().layers.find(layer => layer.id === id)?.visible).toBe(false);
      expect(tab().layers.find(layer => layer.id === result.id)).toMatchObject({ visible: true, rendered: false });
      expect(tab().layers.find(layer => layer.id === before.layers[1].id)?.rendered).toBe(true);
      await activate(namedButton("Show Region result"));

      await activate(layerButton("Group"));
      const originalId = before.layers[0].id;
      const rootOrder = () => tab().tags.layers.map(layer => layer.id);
      await activate(namedButton("Up"));
      expect(rootOrder()).toEqual([originalId, id]);
      expect(tab().activeLayerId).toBe(originalId);
      await activate(namedButton("Down"));
      expect(rootOrder()).toEqual([id, originalId]);
      expect(tab().activeLayerId).toBe(originalId);
      await act(async () => { expect(await editor.flush(key)).toBe(true); });
      expect(tab().notice).toBeNull();
    } finally {
      await act(async () => root.unmount());
      stop();
      useCanvas.setState(previous, true);
      container.remove();
    }

    const ordinaryLayerId = before.layers[1].id;
    const ordinary = editor.addLayer(key, added, { above: ordinaryLayerId }).id;
    editor.moveLayer(key, ordinary, ordinaryLayerId, "after");
    editor.patchLayer(key, ordinary, { opacity: 0.5, op: "svg:multiply", visible: false });
    expect(tab().layers.find(layer => layer.id === ordinary)).toMatchObject({ opacity: 0.5, visible: false, node: { op: "svg:multiply" } });
    expect(await editor.flush(key)).toBe(true);
  });

  it("expands a composited result around the original layers in one undoable revision", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const before = store.getState().tabs[key];
    const draft: CompositeResultDraft = {
      name: "Extended result", knockoutName: "Clear expanded canvas", png: png(), workId: "result",
      incarnation: before.incarnation, generation: before.generation, width: before.doc.width, height: before.doc.height,
    };
    expect(() => state.addCompositeResult(key, draft, png(), { width: 23, height: 26, offsetX: 4, offsetY: 2 }))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_resize" }));
    expect(store.getState().tabs[key]).toBe(before);
    const result = state.addCompositeResult(key, draft, png(), { width: 28, height: 26, offsetX: 4, offsetY: 2 });
    const expanded = store.getState().tabs[key];
    expect(expanded.doc).toMatchObject({ width: 28, height: 26 });
    expect(expanded.descriptor.work_ids).toEqual(["one", "result"]);
    expect(expanded.layers.find((layer) => layer.id === before.layers[1].id)).toMatchObject({
      x: 2, y: 5, visible: true,
    });
    expect(expanded.layers.filter((layer) => layer.id !== result.id).slice(0, 2))
      .toMatchObject([{ x: 0, y: 0, visible: true }, { x: 0, y: 0, visible: true }]);
    expect(await state.flush(key)).toBe(true);
    expect(port.save).toHaveBeenCalledTimes(1);
    await state.undoEdit(key, result.generation);
    expect(store.getState().tabs[key].descriptor).toEqual(before.descriptor);
    expect(store.getState().tabs[key].tags).toEqual(before.tags);
  });

  it("refuses invalid composite media and stale geometry without changing the tab", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const tab = store.getState().tabs[key];
    const draft: CompositeResultDraft = {
      name: "Region result", knockoutName: "Clear", png: png(), incarnation: tab.incarnation,
      generation: tab.generation, width: tab.doc.width, height: tab.doc.height,
    };
    expect(() => state.addCompositeResult(key, { ...draft, width: draft.width + 1 }, png()))
      .toThrow(expect.objectContaining({ code: "canvas_stale_action" }));
    expect(() => state.addCompositeResult(key, { ...draft, incarnation: "closed-document" }, png()))
      .toThrow(expect.objectContaining({ code: "canvas_stale_action" }));
    expect(() => state.addCompositeResult(key, { ...draft, generation: draft.generation - 1 }, png()))
      .toThrow(expect.objectContaining({ code: "canvas_stale_action" }));
    expect(() => state.addCompositeResult(key, { ...draft, png: new Blob(["bad"], { type: "image/jpeg" }) }, png()))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_png" }));
    expect(() => state.addCompositeResult(key, draft, new Blob([], { type: "image/png" })))
      .toThrow(expect.objectContaining({ code: "canvas_invalid_png" }));
    expect(store.getState().tabs[key]).toBe(tab);
    const unsaved = { ...tab, generation: tab.generation + 1 };
    store.setState({ tabs: { [key]: unsaved } });
    expect(() => state.addCompositeResult(key, { ...draft, generation: unsaved.generation }, png()))
      .toThrow(expect.objectContaining({ code: "canvas_unsaved" }));
    expect(store.getState().tabs[key]).toBe(unsaved);
    expect(port.save).not.toHaveBeenCalled();
  });

  it("reopens the retained branch with grouped offsets and unknown metadata, and makes resize/hide/insert one step", async () => {
    const { port, store } = service("one");
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const base = store.getState().tabs[key].layers[1].id;
    const edit = state.addLayer(key, { name: "Outpaint", kind: "edit", png: png() }, {
      above: base, hideOnAccept: true, resize: { width: 28, height: 26, offsetX: 4, offsetY: 2 },
    });
    expect(await state.flush(key)).toBe(true);
    expect(store.getState().tabs[key].layers[2]).toMatchObject({ id: base, x: 2, y: 5, visible: false });
    await state.undoEdit(key, edit.generation);
    const original = store.getState().tabs[key];
    expect(original.doc.width).toBe(20);
    state.patchLayer(key, base, { name: "On another branch" });
    expect(await state.flush(key)).toBe(true);
    await state.close(key);
    await state.openProject("project", "one");
    expect(store.getState().tabs[key].history.steps.filter((step) => step.parent === "root")).toHaveLength(2);
    await state.checkout(key, "step-2");
    expect(store.getState().tabs[key]).toMatchObject({
      doc: { width: 28, height: 26 }, descriptor: { edit_metadata: { unrelated: { kept: true } } },
    });
    expect(store.getState().tabs[key].layers.map((layer) => layer.id)).toEqual([original.layers[0].id, edit.id, base]);
    expect(port.checkout).toHaveBeenCalledTimes(2);
  });

  it("discards late opens and keeps view state and add-on undo isolated to the intended tab and edit", async () => {
    const { port, store } = service("one", "two");
    const state = store.getState();
    const gate = deferred<StoredDocument>();
    const began = deferred<void>();
    vi.mocked(port.get).mockImplementationOnce(() => { began.resolve(); return gate.promise; });
    const first = state.openProject("project", "one");
    await began.promise;
    await state.openProject("project", "two");
    const two = store.getState().active!;
    gate.resolve(initial("one"));
    await first;
    expect(store.getState().order).toEqual([two]);
    state.frame(two, { x: 4, y: 5, width: 10, height: 10 });
    const stroke = state.addLayer(two, { name: "Stroke", kind: "stroke", png: png() });
    await state.flush(two);
    state.patchLayer(two, stroke.id, { name: "Latest" });
    await expect(state.undoEdit(two, stroke.generation)).rejects.toMatchObject({ code: "canvas_stale_action" });
    await state.openProject("project", "one");
    const one = store.getState().active!;
    expect(store.getState().tabs[one].doc.frame).toBeNull();
    expect(store.getState().tabs[two].doc.frame?.x).toBe(4);
    expect(port.checkout).not.toHaveBeenCalled();
  });

  it("reorders only within a group and preserves an unknown SVG operation for metadata-only edits", async () => {
    const { port, store } = service("one");
    const doc = initial("one");
    doc.document.stack = [{ ...group, op: "svg:future", children: [raster("top"), raster("bottom")] }, raster("outside")];
    vi.mocked(port.get).mockResolvedValueOnce(doc);
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    const original = store.getState().tabs[key];
    const [parent, top, bottom, outside] = original.layers;
    expect(() => state.moveLayer(key, top.id, outside.id)).toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    expect(store.getState().tabs[key]).toBe(original);
    state.patchLayer(key, parent.id, { locked: true });
    expect(await state.flush(key)).toBe(true);
    expect(store.getState().tabs[key].descriptor.stack[0].op).toBe("svg:future");
    state.patchLayer(key, parent.id, { locked: false });
    await state.flush(key);
    state.moveLayer(key, top.id, bottom.id);
    await state.flush(key);
    expect(store.getState().tabs[key].layers.map((layer) => layer.id)).toEqual([parent.id, bottom.id, top.id, outside.id]);
  });

  it("saves and undoes ungrouping a neutral nested group at its sibling position", async () => {
    const { port, store, merge } = service("one");
    const { document } = await port.get("project", "one");
    const first = { ...raster("first"), x: 7, y: -5 };
    const second = raster("second");
    const before = raster("before");
    const after = raster("after");
    const siblings = [before, first, second, after];
    const nested = { ...group, children: [first, second] };
    document.stack = [{ ...group, children: [before, nested, after] }];
    const rasterTag = (id: string) => ({ id, kind: "raster", locked: false } as const);
    const children = [{ ...rasterTag("first-id"), meta: { label: "kept" } }, rasterTag("second-id")];
    const parentTag = { id: "outer", kind: "group", locked: false } as const;
    const beforeTag = rasterTag("before-id");
    const afterTag = rasterTag("after-id");
    const tags: EditorMetadata = { version: 1, source_work: "one", layers: [{ ...parentTag, children: [beforeTag,
      { ...parentTag, id: "inner", children }, afterTag,
    ] }] };
    document.edit_metadata = { ...document.edit_metadata, art_studio_canvas: tags };
    const state = store.getState();
    await state.openProject("project", "one");
    const key = store.getState().active!;
    state.changeView(key, { activeLayerId: "inner" });
    state.ungroupLayer(key, "inner");
    expect(store.getState().tabs[key].activeLayerId).toBe("first-id");
    expect(await state.flush(key)).toBe(true);
    expect(port.save).toHaveBeenCalledTimes(1);
    expect(merge).not.toHaveBeenCalled();
    const saved = await port.get("project", "one");
    expect(saved.document.stack).toEqual([{ ...group, children: siblings }]);
    expect(saved.document.edit_metadata).toEqual({ ...document.edit_metadata, art_studio_canvas: {
      ...tags, layers: [{ ...parentTag, children: [beforeTag, ...children, afterTag] }],
    } });
    await state.undoEdit(key, 1);
    const restored = store.getState().tabs[key];
    expect(restored.head).toBe("root");
    expect(restored.descriptor.stack).toEqual(document.stack);
    expect(restored.tags.layers).toEqual(tags.layers);
  });

  it.each(["locked ancestor", "isolated group", "composite result", "locked child", "external reference"])(
    "rejects ungrouping with a %s without editing history", async (reason) => {
      const { port, store } = service("one");
      const doc = initial("one");
      doc.document.stack = [{ ...group, children: [
        { ...group, isolated: reason === "isolated group", children: [raster("child")] }, raster("sibling"),
      ] }];
      const tags: EditorMetadata = { version: 1, layers: [{
        id: "outer", kind: "group", locked: reason === "locked ancestor", children: [{
          id: "inner", kind: "group", locked: false, meta: reason === "composite result" ? { compositeResult: true } : {},
          children: [{ id: "child", kind: "raster", locked: reason === "locked child" }],
        }, {
          id: "sibling", kind: "mask", locked: false, meta: reason === "external reference" ? { parentId: "inner" } : {},
        }],
      }] };
      doc.document.edit_metadata = { art_studio_canvas: tags };
      vi.mocked(port.get).mockResolvedValueOnce(doc);
      const state = store.getState();
      await state.openProject("project", "one");
      const key = store.getState().active!;
      const original = store.getState().tabs[key];
      expect(() => state.ungroupLayer(key, "inner")).toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
      expect(store.getState().tabs[key]).toBe(original);
      expect(await state.flush(key)).toBe(true);
      expect(port.save).not.toHaveBeenCalled();
    },
  );
});

describe("canvas document history over HTTP", () => {
  const { pid, id, head } = capturedCanvasGet;
  const [root] = capturedCanvasGet.steps;
  const clearStep = {
    id: "aa00bb11cc", parent: root.id, reason: "clear", at: root.at + 1, preview: "a".repeat(64),
  };
  const checkpoint = {
    id: "123456789a", parent: root.id, reason: root.reason, at: clearStep.at, preview: root.preview, name: "clear",
  };
  const badDocument = { code: "canvas_bad_response", message: "document" };

  function boundedHistory(stepCount: number, pointCount: number) {
    const steps = [root, ...Array.from({ length: stepCount - 1 }, (_, index) => ({
      id: `step${index + 1}`, parent: index === 0 ? root.id : `step${index}`, at: root.at + index + 1,
      reason: index < pointCount ? "clear" : "edit", preview: clearStep.preview,
    }))];
    const points = steps.slice(0, pointCount).map((step, index) => ({
      id: `point${index + 1}`, parent: step.id, reason: step.reason, at: steps[index + 1].at, preview: step.preview, name: "clear",
    }));
    const last = steps[steps.length - 1].id;
    return { ...capturedCanvasGet, head: last, active: last, steps, points };
  }

  it("opens the captured Preview GET and keeps seconds and the document media identity", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(capturedCanvasGet));
    vi.stubGlobal("fetch", fetch);
    const document = await documentApi.get(pid, id);

    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/projects\/2c0d5d1b48\/documents\/e38e13988b$/),
      expect.objectContaining({ method: "GET" }));
    expect(document).toEqual({
      ...capturedCanvasGet,
      steps: [{ id: head, parent: null, reason: "edit", timestamp: 1_796_393_886, thumbnail: { hash: root.preview } }],
    });
    const [step] = document.steps;
    expect(new Date(step.timestamp * 1000).toISOString()).toBe("2026-12-04T14:18:06.000Z");
    expect(documentApi.mediaUrl(pid, id, step.thumbnail!.hash))
      .toMatch(/\/documents\/e38e13988b\/media\/b78334bb5ee7e1e0b6c04f81c7edbf118aede28a2dd0eed9bf0dab66930e1300$/);
  });

  it.each(["clear", "discard"])("maps a %s recovery point separately from its snapshot reason and allows selecting it", async (action) => {
    const actionStep = { ...clearStep, reason: action };
    const point = { ...checkpoint, name: action };
    const response = {
      ...capturedCanvasGet, head: actionStep.id, revision: 5, active: point.id, steps: [root, actionStep], points: [point],
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(response))
      .mockResolvedValueOnce(json({ ...response, head: point.id, revision: 6 }));
    vi.stubGlobal("fetch", fetch);

    const selected = await documentApi.get(pid, id, point.id);
    expect(fetch).toHaveBeenNthCalledWith(1, expect.stringContaining(`?step=${point.id}`), expect.objectContaining({ method: "GET" }));
    expect(selected).toMatchObject({ head: actionStep.id, active: point.id, revision: 5 });
    expect(selected.steps[1]).toEqual({
      id: actionStep.id, parent: root.id, reason: action, timestamp: root.at + 1, thumbnail: { hash: actionStep.preview },
    });
    expect(selected.points).toEqual([{
      id: point.id, parent: root.id, reason: "edit", name: action, timestamp: root.at + 1, thumbnail: { hash: root.preview },
    }]);
    await expect(documentApi.get(pid, id)).resolves.toMatchObject({ head: point.id, active: point.id, revision: 6, points: selected.points });
  });

  it("accepts 64 steps and 5 points in the same retained history", async () => {
    const response = boundedHistory(64, 5);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(response)));
    const document = await documentApi.get(pid, id);
    expect(document.steps.map((step) => step.id)).toEqual(response.steps.map((step) => step.id));
    expect(document.points.map((point) => point.id)).toEqual(response.points.map((point) => point.id));
  });

  it.each([[65, 5], [64, 6]])("does not open a tab with %i retained steps and %i recovery points", async (steps, points) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ document_tools: documentTools }))
      .mockResolvedValueOnce(json(boundedHistory(steps, points)));
    vi.stubGlobal("fetch", fetch);
    const store = createCanvasStore();
    await store.getState().openProject(pid, id);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      active: null, order: [], openProblem: { code: "canvas_bad_response", detail: "document" },
    });
    expect(store.getState().tabs).toEqual({});
  });

  it.each([0, 8_640_000_000_000])("accepts the timestamp bound %s in seconds", async (at) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...capturedCanvasGet, steps: [{ ...root, at }] })));
    const document = await documentApi.get(pid, id);
    expect(document.steps[0].timestamp).toBe(at);
  });

  it.each([
    ["a missing timestamp despite client fields", { at: undefined, timestamp: root.at, thumbnail: { hash: root.preview } }],
    ["a string timestamp", { at: String(root.at) }],
    ["a fractional timestamp", { at: root.at + 0.5 }],
    ["a negative timestamp", { at: -1 }],
    ["a timestamp beyond the Date limit", { at: 8_640_000_000_001 }],
    ["a missing preview", { preview: undefined }],
    ["a non-hex preview", { preview: "z".repeat(64) }],
    ["an uppercase preview", { preview: root.preview.toUpperCase() }],
    ["a short preview", { preview: root.preview.slice(1) }],
    ["an invalid step ID", { id: "e83caca94/" }],
    ["a missing parent", { parent: undefined }],
    ["an invalid parent", { parent: "" }],
    ["an unknown reason", { reason: "unknown" }],
    ["a named ordinary step", { name: "clear" }],
  ])("rejects %s in a history step", async (_label, patch) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...capturedCanvasGet, steps: [{ ...root, ...patch }] })));
    await expect(documentApi.get(pid, id)).rejects.toMatchObject(badDocument);
  });

  it.each([
    ["empty steps", { steps: [] }],
    ["a non-object step", { steps: [null] }],
    ["missing points", { points: undefined }],
    ["non-array points", { points: {} }],
    ["a point without its name", { points: [{ ...checkpoint, name: undefined }] }],
    ["an invalid checkpoint name", { points: [{ ...checkpoint, name: "edit" }] }],
    ["a duplicate identity across steps and points", { points: [{ ...checkpoint, id: root.id }] }],
    ["a dangling parent", { steps: [{ ...root, parent: clearStep.id }] }],
    ["a parent cycle", { steps: [{ ...root, parent: clearStep.id }, clearStep] }],
    ["a parent cycle through a point", { steps: [{ ...root, parent: checkpoint.id }], points: [checkpoint] }],
    ["an unretained HEAD", { head: clearStep.id, active: clearStep.id }],
    ["a non-HEAD active step without a selector", { active: clearStep.id, steps: [root, clearStep] }],
    ["a mismatched project", { pid: "OtherProject" }],
    ["a mismatched document", { id: "OtherDocument" }],
    ["an invalid merged hash", { document: { ...capturedCanvasGet.document, merged: { hash: "notahash" } } }],
    ["an invalid layer hash", { document: { ...capturedCanvasGet.document,
      stack: [{ ...capturedCanvasGet.document.stack[0], png: { hash: "notahash" } }] } }],
  ])("rejects %s in the document response", async (_label, patch) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...capturedCanvasGet, ...patch })));
    await expect(documentApi.get(pid, id)).rejects.toMatchObject(badDocument);
  });

  it.each([{ head: "" }, { revision: -1 }, { revision: 1.5 }, { revision: Number.MAX_SAFE_INTEGER + 1 }])(
    "rejects malformed HEAD metadata %j", async (patch) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...capturedCanvasGet, ...patch })));
      await expect(documentApi.get(pid, id)).rejects.toMatchObject({ code: "canvas_bad_response", message: "head" });
    },
  );

  it("rejects a response for a different active step than the requested step", async () => {
    const response = { ...capturedCanvasGet, steps: [root, clearStep] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(response)));
    await expect(documentApi.get(pid, id, clearStep.id)).rejects.toMatchObject(badDocument);
  });

  it("rejects an unretained active step even when it matches the selector", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...capturedCanvasGet, active: clearStep.id })));
    await expect(documentApi.get(pid, id, clearStep.id)).rejects.toMatchObject(badDocument);
  });

  it("does not open a tab from a malformed history response", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ document_tools: documentTools }))
      .mockResolvedValueOnce(json({ ...capturedCanvasGet, points: [{ ...checkpoint, preview: null }] }));
    vi.stubGlobal("fetch", fetch);
    const store = createCanvasStore();
    await store.getState().openProject(pid, id);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      active: null, order: [], tabs: {}, openProblem: { code: "canvas_bad_response", detail: "document" },
    });
  });
});

describe("canvas entrypoints and feature discovery", () => {
  it("retries opening the imported IDs after a read failure without repeating the ORA POST", async () => {
    const { port, store } = service("ora");
    vi.mocked(port.get).mockRejectedValueOnce(new Error("read temporarily unavailable"));
    const state = store.getState();
    await state.openOra(new Blob(["OpenRaster"]), null, "Imported.ora");
    expect(store.getState().openProblem).toMatchObject({ detail: "read temporarily unavailable" });
    expect(store.getState().order).toEqual([]);

    state.retryOpen();
    await vi.waitFor(() => expect(store.getState().opening).toBe(false));
    expect(port.open).toHaveBeenCalledTimes(1);
    expect(vi.mocked(port.get).mock.calls).toEqual([["project", "ora"], ["project", "ora"]]);
    const { active, order, tabs } = store.getState();
    expect(order).toEqual([active]);
    expect(tabs[active!].doc).toMatchObject({ pid: "project", id: "ora", name: "Imported.ora" });
  });

  it("can retry the ORA POST when the import itself was refused", async () => {
    const { port, store } = service("ora");
    vi.mocked(port.open).mockRejectedValueOnce(canvasError("ora_import_failed", "invalid source path"));
    const state = store.getState();
    await state.openOra(new Blob(["OpenRaster"]), null, "Imported.ora");
    expect(store.getState().openProblem).toMatchObject({ code: "ora_import_failed" });
    expect(port.get).not.toHaveBeenCalled();

    state.retryOpen();
    await vi.waitFor(() => expect(store.getState().opening).toBe(false));
    expect(port.open).toHaveBeenCalledTimes(2);
    expect(port.get).toHaveBeenCalledOnce();
    expect(store.getState().order).toHaveLength(1);
  });

  it("allows a failed capability probe to be retried without opening a document", async () => {
    const { port, store } = service();
    vi.mocked(port.discover).mockRejectedValueOnce(new Error("offline"));
    await expect(store.getState().discover()).rejects.toThrow("offline");
    expect(store.getState()).toMatchObject({ tools: null, discoveryProblem: { detail: "offline" } });
    await expect(store.getState().discover()).resolves.toEqual(new Set(documentTools));
    expect(store.getState()).toMatchObject({ discoveryProblem: null, active: null });
    expect(port.open).not.toHaveBeenCalled();
  });

  it("identifies canvas and project form writes as the same window to the shared revision guard", async () => {
    const head = { pid: "project", id: "one", revision: 2, head: "step-2" };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(head))
      .mockResolvedValueOnce(json({ id: "project", revision: 3 }));
    vi.stubGlobal("fetch", fetch);
    await documentApi.save("project", "one", { document: descriptor("one"), baseStep: "root", reason: "edit" }, 1);
    await projectsApi.save("project", { settings: { form: {} } }, 1);
    const [canvas, form] = fetch.mock.calls.map(([, request]) => new Headers(request?.headers));
    expect(canvas.get("x-art-window")).toBeTruthy();
    expect(form.get("x-art-window")).toBe(canvas.get("x-art-window"));
    expect(canvas.get("x-project-rev")).toBe("1");
    expect(form.get("x-project-rev")).toBe("1");
  });

  it("discovers registered tools with a read-only status request and can retry after a network failure", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(json({ document_tools: [...documentTools] }));
    vi.stubGlobal("fetch", fetch);
    await expect(documentApi.discover()).rejects.toThrow("offline");
    await expect(documentApi.discover()).resolves.toEqual(new Set(documentTools));
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, request] of fetch.mock.calls) {
      expect(String(url)).toMatch(/\/mcp\/status$/);
      expect(request?.method).toBe("GET");
      expect(request?.body).toBeUndefined();
      expect(new Headers(request?.headers).has("x-art-window")).toBe(true);
    }
  });

  it.each([
    ["older status", { agent_connected: false, agent_last_call: null, agent_seconds_ago: null, agent_calls: 0 }, []],
    ["partial registration", { document_tools: ["document_open"] }, ["document_open"]],
  ])("gates open with %s", async (_label, status, tools) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => json(status));
    vi.stubGlobal("fetch", fetch);
    const store = createCanvasStore();
    await store.getState().openWork("local", null);
    expect(store.getState().tools).toEqual(new Set(tools));
    expect(store.getState().openProblem).toMatchObject({ code: "canvas_service_unavailable" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/mcp\/status$/);
  });

  it.each([
    ["SPA response", () => new Response("<html/>", { headers: { "Content-Type": "text/html" } })],
    ["invalid JSON", () => new Response("{", { headers: { "Content-Type": "application/json" } })],
    ["null status", () => json(null)],
    ["array status", () => json([])],
    ["wrong tool list type", () => json({ document_tools: null })],
    ["wrong tool name type", () => json({ document_tools: ["document_open", 1] })],
  ])("refuses %s during discovery", async (_label, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response()));
    await expect(documentApi.discover()).rejects.toMatchObject({ code: "canvas_bad_response" });
  });

  it("uses only work or ORA opens and the documented project, media and export paths", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementation(async (url, request) => {
        const path = String(url);
        if (path.endsWith("/documents")) return json({ pid: "p/q", id: "d?", revision: 5, head: "root" });
        if (path.endsWith("/export")) return json({ path: "D:/new.ora" });
        if (path.endsWith("/projects/p%2Fq")) return json({ id: "p/q", canvas: { "d?": {} } });
        if (request?.method === "PUT") return new Response(JSON.stringify({ error: "document_superseded", detail: "moved" }),
          { status: 409, headers: { "Content-Type": "application/json" } });
        throw new Error(`Unexpected route ${path}`);
      });
    vi.stubGlobal("fetch", fetch);
    await documentApi.open({ workId: "local" });
    await documentApi.open({ pid: "p/q", oraBase64: "YWJj" });
    const firstBodies = fetch.mock.calls.slice(0, 2).map(([, init]) => JSON.parse(String(init?.body)));
    expect(firstBodies).toEqual([{ work_id: "local" }, { pid: "p/q", ora_base64: "YWJj" }]);
    expect(await documentApi.projectDocuments("p/q")).toEqual(["d?"]);
    expect(documentApi.mediaUrl("p/q", "d?", "a#b")).toMatch(/\/projects\/p%2Fq\/documents\/d%3F\/media\/a%23b$/);
    await expect(documentApi.save("p/q", "d?", { document: descriptor("local"), baseStep: "root", reason: "edit" }, 5))
      .rejects.toMatchObject({ code: "document_superseded" });
    expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).get("x-project-rev")).toBe("5");
    await expect(documentApi.exportOra("p/q", "d?", "D:/new.ora", "root")).resolves.toEqual({ path: "D:/new.ora" });
  });

  it("keeps the work opener gated by the document tools and refuses export when the service cannot export", async () => {
    const { port, store } = service("work");
    const probe = new Set<string>(documentTools.filter((name) => name !== "document_export"));
    const previous = useCanvas.getState();
    useCanvas.setState({ tools: probe });
    const open = vi.fn(store.getState().openWork);
    useCanvas.setState({ openWork: open });
    try {
      const openProject = vi.fn(store.getState().openProject);
      useCanvas.setState({ tools: new Set(["document_open"]), openProject });
      openProjectCanvas("project", "work");
      expect(openProject).not.toHaveBeenCalled();
      useCanvas.setState({ tools: probe });
      await open("work", null);
      expect(open).toHaveBeenCalledWith("work", null);
      expect(port.open).toHaveBeenCalledWith({ workId: "work", pid: undefined });
      store.setState({ tools: probe });
      await expect(store.getState().exportOra(store.getState().active!, "D:/new.ora")).rejects.toMatchObject({ code: "canvas_service_unavailable" });
      expect(port.exportOra).not.toHaveBeenCalled();
    } finally {
      useCanvas.setState(previous, true);
    }
  });
});
