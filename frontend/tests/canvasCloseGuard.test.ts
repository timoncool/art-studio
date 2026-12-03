import { describe, expect, it, vi } from "vitest";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasCloseGuard, listenForCanvasClose } from "../src/components/canvas/canvasCloseGuard";
import { createCanvasStore } from "../src/components/canvas/canvasStore";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";

type CloseState = ReturnType<Parameters<typeof createCanvasCloseGuard>[0]>;
type CloseTab = CloseState["tabs"][string];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function tab(key: string, patch: Partial<CloseTab> = {}): CloseTab {
  return {
    key, incarnation: key, generation: 0, saved: 0, painting: false, pendingStroke: null, pendingHistory: null,
    saving: false, busy: false, transitioning: false, strokeProblem: null, problem: null, ...patch,
  };
}

function setup(tabs: Record<string, CloseTab> = {}) {
  const flush = vi.fn<(key: string) => Promise<boolean>>().mockResolvedValue(true);
  let state: CloseState = { tabs, opening: false, flush };
  const read = () => state;
  const updateTabs = (next: CloseState["tabs"]) => { state = { ...state, tabs: next }; };
  return { verify: createCanvasCloseGuard(read), read, updateTabs, flush };
}

describe("canvas tab close", () => {
  it("keeps a failed save reopenable and persists the latest pixels on retry", async () => {
    const root = { id: "root", parent: null, timestamp: 1, reason: "open" };
    const initial: StoredDocument = {
      pid: "project", id: "canvas", head: root.id, active: root.id, revision: 1, steps: [root], points: [],
      document: {
        width: 1, height: 1, work_ids: [], merged: { hash: "original" },
        stack: [{ kind: "layer", name: "Layer", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "original" } }],
      },
    };
    const latest = new Blob(["latest pixels"], { type: "image/png" });
    const saveStarted = deferred<void>();
    const finishSave = deferred<void>();
    let stored = initial;
    const port = {
      ...documentApi,
      discover: vi.fn().mockResolvedValue(new Set(documentTools)),
      get: vi.fn<typeof documentApi.get>().mockImplementation(async () => stored),
      upload: vi.fn<typeof documentApi.upload>().mockResolvedValue({ input_id: "latest" }),
      media: vi.fn<typeof documentApi.media>().mockResolvedValue(latest),
      save: vi.fn<typeof documentApi.save>()
        .mockImplementationOnce(async () => {
          saveStarted.resolve();
          await finishSave.promise;
          throw new Error("offline");
        })
        .mockImplementationOnce(async () => {
          const step = { id: "edited", parent: root.id, timestamp: 2, reason: "edit" };
          stored = {
            ...initial, head: step.id, active: step.id, revision: 2, steps: [root, step],
            document: { ...initial.document, merged: { hash: "latest" }, stack: initial.document.stack.map((node) => ({ ...node, png: { hash: "latest" } })) },
          };
          return stored;
        }),
    };
    const store = createCanvasStore(port, async () => latest);
    const { openProject, patchLayer, close, deactivate, flush, layerPixels } = store.getState();
    await openProject(initial.pid, initial.id);
    const key = JSON.stringify([initial.pid, initial.id]);
    const layer = store.getState().tabs[key].layers[0].id;
    patchLayer(key, layer, { png: latest });
    const draft = store.getState().tabs[key];

    const closing = close(key);
    await saveStarted.promise;
    expect(store.getState()).toMatchObject({ order: [key], active: key });
    expect(store.getState().tabs[key]).toMatchObject({ transitioning: true, saving: true });
    finishSave.resolve();
    await closing;

    expect(store.getState()).toMatchObject({ order: [key], active: key });
    const retained = store.getState().tabs[key];
    expect(retained).toMatchObject({ head: root.id, generation: 1, saved: 0, transitioning: false, saving: false, problem: { detail: "offline" } });
    expect(retained.doc).toBe(draft.doc);
    expect(retained.history).toBe(draft.history);
    expect(await layerPixels(key, layer)).toBe(latest);

    deactivate();
    await openProject(initial.pid, initial.id);
    expect(store.getState()).toMatchObject({ order: [key], active: key });
    expect(Object.keys(store.getState().tabs)).toEqual([key]);
    expect(store.getState().tabs[key]).toBe(retained);
    expect(port.get).toHaveBeenCalledTimes(1);

    expect(await flush(key, true)).toBe(true);
    expect(port.save).toHaveBeenCalledTimes(2);
    expect(port.upload).toHaveBeenNthCalledWith(2, latest);
    expect(port.save).toHaveBeenLastCalledWith(initial.pid, initial.id, expect.objectContaining({
      baseStep: root.id, document: expect.objectContaining({
        merged: { input_id: "latest" }, stack: [expect.objectContaining({ png: { input_id: "latest" } })],
      }),
    }), initial.revision);
    expect(store.getState().tabs[key]).toMatchObject({ head: "edited", generation: 1, saved: 1, problem: null });
    expect(store.getState().tabs[key].history.steps.map((step) => step.id)).toEqual([root.id, "edited"]);
    await close(key);
    expect(store.getState()).toMatchObject({ order: [], active: null });
    expect(Object.keys(store.getState().tabs)).toEqual([]);
  });
});

describe("desktop canvas close guard", () => {
  it("accepts a clean canvas with no persistence work", async () => {
    const { verify, flush } = setup({ clean: tab("clean") });
    expect(await verify()).toBeNull();
    expect(flush).not.toHaveBeenCalled();
  });

  it("leaves all tabs untouched while a pointer is drawing in any tab", async () => {
    const live = tab("live", { painting: true });
    const { verify, flush, read } = setup({ dirty: tab("dirty", { generation: 1 }), live });
    expect(await verify()).toEqual({ reason: "stroke", key: "live" });
    expect(read().tabs.live).toBe(live);
    expect(flush).not.toHaveBeenCalled();
  });

  it("waits for released raster and saving, sharing the pending check", async () => {
    const raster = {} as NonNullable<CloseTab["pendingStroke"]>;
    const { verify, flush, updateTabs } = setup({ a: tab("a", { painting: true, pendingStroke: raster }) });
    const done = deferred<boolean>();
    flush.mockReturnValueOnce(done.promise);
    const first = verify();
    expect(verify()).toBe(first);
    const resolved = vi.fn();
    void first.then(resolved);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    expect(flush).toHaveBeenCalledExactlyOnceWith("a");
    updateTabs({ a: tab("a", { generation: 1, saved: 1 }) });
    done.resolve(true);
    expect(await first).toBeNull();
  });

  it("returns a failing tab and keeps the released raster for a later retry", async () => {
    const raster = {} as NonNullable<CloseTab["pendingStroke"]>;
    const { verify, flush, updateTabs, read } = setup({ a: tab("a", { painting: true, pendingStroke: raster }) });
    flush.mockImplementationOnce(async () => {
      updateTabs({ a: tab("a", { pendingStroke: raster, strokeProblem: { code: "canvas_png_failed", detail: "image" },
        problem: { code: "offline", detail: "network" } }) });
      return false;
    });
    expect(await verify()).toEqual({ reason: "save", key: "a", code: "canvas_png_failed" });
    expect(read().tabs.a.pendingStroke).toBe(raster);
    expect(await verify()).toMatchObject({ reason: "save", key: "a" });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("refuses to close if a tab becomes dirty while another tab saves", async () => {
    const { verify, flush, updateTabs } = setup({ a: tab("a"), b: tab("b", { generation: 1 }) });
    const saved = deferred<boolean>();
    flush.mockReturnValueOnce(saved.promise);
    const check = verify();
    updateTabs({ a: tab("a", { generation: 1 }), b: tab("b", { generation: 1, saved: 1 }) });
    saved.resolve(true);
    expect(await check).toEqual({ reason: "pending", key: "a" });
  });

  it("requires a fresh check if a tab opens while another tab saves", async () => {
    const { verify, flush, updateTabs } = setup({ a: tab("a", { generation: 1 }) });
    const saved = deferred<boolean>();
    flush.mockReturnValueOnce(saved.promise);
    const check = verify();
    updateTabs({ a: tab("a", { generation: 1, saved: 1 }), b: tab("b") });
    saved.resolve(true);
    expect(await check).toEqual({ reason: "pending", key: "b" });
    expect(await verify()).toBeNull();
  });

  it("refuses a tab that changed and auto-saved while another tab was settling", async () => {
    const { verify, flush, updateTabs } = setup({ a: tab("a"), b: tab("b", { generation: 1 }) });
    const saved = deferred<boolean>();
    flush.mockReturnValueOnce(saved.promise);
    const check = verify();
    updateTabs({ a: tab("a", { generation: 1, saved: 1 }), b: tab("b", { generation: 1, saved: 1 }) });
    saved.resolve(true);
    expect(await check).toEqual({ reason: "pending", key: "a" });
  });

  it("ignores repeat requests and stale timeouts while native close holds input", async () => {
    const invoke = vi.fn();
    const hidden = deferred<boolean>();
    invoke.mockReturnValueOnce(hidden.promise).mockResolvedValue(true);
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });
    const { read } = setup();
    const report = vi.fn();
    const disconnect = listenForCanvasClose(read, report);
    const request = (id: string) => window.dispatchEvent(new CustomEvent("art:canvas-close-request", { detail: id }));
    try {
      request("1");
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "1", ready: true }));
      expect(document.body.inert).toBe(true);
      request("2");
      window.dispatchEvent(new CustomEvent("art:canvas-close-timeout", { detail: "0" }));
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(report).not.toHaveBeenCalledWith({ reason: "timeout" });
      hidden.resolve(true);
      await vi.waitFor(() => expect(document.body.inert).toBeFalsy());
      request("3");
      await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("canvas_close_reply", { id: "3", ready: true }));
    } finally {
      disconnect?.();
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("leaves the renderer active and drops a stale reply after a timeout", async () => {
    const invoke = vi.fn().mockResolvedValue(true);
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });
    const { flush, read, updateTabs } = setup({ a: tab("a", { generation: 1 }) });
    const saved = deferred<boolean>();
    flush.mockReturnValueOnce(saved.promise);
    const report = vi.fn();
    const disconnect = listenForCanvasClose(read, report);
    const dispatch = (name: string, id: string) => window.dispatchEvent(new CustomEvent(name, { detail: id }));
    try {
      dispatch("art:canvas-close-request", "1");
      dispatch("art:canvas-close-timeout", "1");
      expect(report).toHaveBeenCalledWith({ reason: "timeout" });
      expect(document.body.inert).toBeFalsy();
      updateTabs({ a: tab("a", { generation: 1, saved: 1 }) });
      saved.resolve(true);
      dispatch("art:canvas-close-request", "2");
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "2", ready: true }));
    } finally {
      disconnect?.();
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });
});
