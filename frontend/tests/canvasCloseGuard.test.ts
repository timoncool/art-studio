import { describe, expect, it, vi } from "vitest";
import { createCanvasCloseGuard, listenForCanvasClose } from "../src/components/canvas/canvasCloseGuard";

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
