import { createHash } from "node:crypto";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SELECTION_CHANGED } from "../src/lib/api";
import { art, type ModelCard } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import { frameView, toViewport } from "../src/components/canvas/canvasPixels";
import { useCreate } from "../src/components/create/createStore";
import RegionTools from "../src/components/canvas/region/RegionTools";
import { regionApi, vision, type Host } from "../src/components/canvas/region/regionApi";
import { DISCARD_MS, initialState, useRegion } from "../src/components/canvas/region/regionState";
import { aspectInsets, percentInsets } from "../src/components/canvas/region/reframe";

const size = { width: 320, height: 192 };
const insets = { left: 32, right: 64, top: 48, bottom: 0 };

afterEach(() => {
  useRegion.setState({ documents: {} });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("outpaint viewport", () => {
  it("keeps the source and every grip inside a wide editor through asymmetric expansion and manual zoom", () => {
    const original = { width: 1680, height: 944 };
    const area = { width: 971, height: 546 };
    const fitted = frameView({ ...original, frame: null }, area.width, area.height);
    expect(fitted.x).toBeGreaterThan(96);
    expect(fitted.y).toBeGreaterThan(60);
    const frame = { x: -320, y: -96, width: 2176, height: 1440 };
    for (const current of [fitted, { scale: 3, x: -440, y: -330 }, { scale: 0.125, x: 30, y: 200 }]) {
      const view = frameView({ ...original, frame }, area.width, area.height, current);
      const start = toViewport(view, frame);
      const end = toViewport(view, { x: frame.x + frame.width, y: frame.y + frame.height });
      expect(Math.min(start.x, start.y)).toBeGreaterThanOrEqual(23.999);
      expect(end.x).toBeLessThanOrEqual(area.width - 23.999);
      expect(end.y).toBeLessThanOrEqual(area.height - 23.999);
      expect(view.scale).toBeLessThanOrEqual(current.scale);
    }
  });
});

describe("reframe geometry", () => {
  it("converts each percentage against its original axis and rounds independently", () => {
    expect(percentInsets(size, { left: 10, right: 20, top: 25, bottom: 0 })).toEqual(insets);
    expect(percentInsets({ width: 5, height: 15 }, { left: 10, right: 9, top: 10, bottom: 9 }))
      .toEqual({ left: 1, right: 0, top: 2, bottom: 1 });
    expect(percentInsets(size, { ...insets, top: -0.01 })).toBeNull();
    expect(percentInsets(size, { ...insets, top: NaN })).toBeNull();
  });

  it("keeps the limiting axis, rounds up, and puts the remainder on the trailing edge", () => {
    expect(aspectInsets(size, "1:1")).toEqual({ left: 0, right: 0, top: 64, bottom: 64 });
    expect(aspectInsets({ width: 3, height: 5 }, "3:2")).toEqual({ left: 2, right: 3, top: 0, bottom: 0 });
    expect(aspectInsets({ width: 5, height: 3 }, "2:3")).toEqual({ left: 0, right: 0, top: 2, bottom: 3 });
    expect(aspectInsets(size, "0:1")).toBeNull();
    expect(aspectInsets(size, "1/1")).toBeNull();
  });
});

it("applies formats in Frame Controls, submits the native composite, discards only the result, and resets", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = new Blob([new Uint8Array([137, 80, 78, 71, 0, 128, 255])], { type: "image/png" });
  const hash = async (blob: Blob) => createHash("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex");
  const sourceHash = await hash(source);
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => {
    expect(blob).toBe(source);
    return { ...size, close: vi.fn() };
  }));
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/works/source") return Response.json({ id: "source", ...size });
    if (path === "/inputs") return Response.json({ id: "composite", ...size });
    if (path === "/tasks") return Response.json({ id: "task", units: [{ job_id: "job" }] });
    if (path === "/works/result" && init?.method === "DELETE") return Response.json({ deleted: "result" });
    if (path === "/works/result") return Response.json({ id: "result", parent: { work: "source" } });
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result" });
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: false, text: false, background: false, depth: false });
  const model: ModelCard = {
    id: "m", name: "Model", engine: "mock", engine_name: "Mock", family: "m", place: "local",
    unavailable: null, components: [], params: [],
    caps: {
      create: true, refine: true, mask: "native", edit_by_words: false, references: 0,
      lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false,
    },
    defaults: { ...size, steps: 4, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 16, max_side: 512, multiple: 16, max_pixels: 128 * 1024 },
  };
  const models = vi.spyOn(art, "models").mockResolvedValue([model]);
  const key = JSON.stringify(["project", "tab", "source"]);
  useRegion.getState().patch(key, { draft: { ...initialState.draft, model: model.id, words: "blue sky" } });
  const stamp = { ...size, incarnation: "tab", generation: 7 };
  const captureComposite = vi.fn(async () => ({ png: source, stamp }));
  const acceptComposite = vi.fn();
  const mount = document.body.appendChild(document.createElement("div"));
  const slot = () => mount.appendChild(document.createElement("div"));
  const slots = { rail: slot(), options: slot(), viewport: slot(), properties: slot(), results: slot() };
  const root = createRoot(slot());
  const proposed = vi.fn<Host["setFrame"]>();
  const { prompt, extendContext } = useCreate.getState();
  let ratio = 2;
  function CanvasFixture() {
    const [frame, setFrame] = useState<Host["doc"]["frame"]>(null);
    const host = {
      doc: { ...size, pid: "project", id: "tab", sourceWork: "source", name: "Canvas", frame, layers: [] },
      viewport: slots.viewport, tool: "frame", activeLayerId: null, selection: null, temporaryPan: false,
      layerPixels: vi.fn(), toDocument: (x, y) => ({ x: x * ratio, y: y * ratio }), toViewport: (point) => point,
      setTool: vi.fn(), setSelection: vi.fn(), addLayer: vi.fn(), undoLastEdit: vi.fn(), setBusy: vi.fn(),
      captureComposite, acceptComposite, readCompositeStamp: () => stamp,
      setFrame: (next) => { proposed(next); setFrame(next); },
    } satisfies Host & { readCompositeStamp(): typeof stamp };
    return createElement(RegionTools, { host, slots });
  }
  const primary = () => document.querySelector<HTMLButtonElement>(".region-primary")!;
  const setMode = async (mode: string) => {
    const select = slots.options.querySelector("select")!;
    await act(async () => {
      select.value = mode;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const enter = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const apply = async () => {
    await act(async () => {
      slots.options.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  };
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === "POST");

  try {
    await act(async () => root.render(createElement(CanvasFixture)));
    expect(slots.viewport.querySelectorAll(".region-frame-handle")).toHaveLength(4);
    expect(document.querySelector(".region-words")).toBeNull();
    expect(document.querySelector(".region-operation")).toBeNull();
    expect(primary().textContent).toBe(i18n.t("canvasRegion.verb.extend"));
    for (const [side, dx, dy] of [["left", -16, 0], ["right", 16, 0], ["top", 0, -16], ["bottom", 0, 16]] as const) {
      const handle = slots.viewport.querySelector<HTMLButtonElement>(".region-frame-handle." + side)!;
      handle.setPointerCapture = vi.fn();
      const pointer = async (type: string, x: number, y: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
        Object.defineProperty(event, "pointerId", { value: 4 });
        await act(async () => { handle.dispatchEvent(event); });
      };
      ratio = 2;
      await pointer("pointerdown", 100, 100);
      await pointer("pointermove", 100 + dx, 100 + dy);
      expect(proposed).toHaveBeenLastCalledWith({
        x: Math.min(dx * 2, 0), y: Math.min(dy * 2, 0),
        width: size.width + Math.abs(2 * dx), height: size.height + Math.abs(2 * dy),
      });
      // The viewport changed to keep handles visible. Returning to the start must still clear the inset.
      ratio = 3;
      await pointer("pointermove", 100, 100);
      expect(proposed).toHaveBeenLastCalledWith(null);
      await pointer("pointermove", 100 - dx, 100 - dy);
      expect(proposed).toHaveBeenLastCalledWith(null);
      await pointer("lostpointercapture", 100, 100);
    }
    proposed.mockClear();
    await setMode("percent");
    await apply();
    expect(slots.options.querySelector('[role="alert"]')).not.toBeNull();
    expect(proposed).not.toHaveBeenCalled();
    expect(primary().disabled).toBe(true);
    await act(async () => primary().click());

    const percentFields = slots.options.querySelectorAll<HTMLInputElement>("form input");
    await enter(percentFields[0], "100");
    await apply();
    expect(proposed).not.toHaveBeenCalled();
    expect(primary().disabled).toBe(true);
    await act(async () => primary().click());
    expect(posts()).toEqual([]);

    for (const [index, value] of ["10", "20", "25", "0"].entries()) await enter(percentFields[index], value);
    await apply();
    const percentFrame = { x: -32, y: -48, width: 416, height: 240 };
    expect(proposed).toHaveBeenCalledExactlyOnceWith(percentFrame);
    expect([...slots.options.querySelectorAll<HTMLInputElement>('[role="group"] input')].map((input) => input.value))
      .toEqual(["32", "64", "48", "0"]);

    models.mockResolvedValue([{ ...model, caps: { ...model.caps, mask: "none", edit_by_words: true, references: 1 } }]);
    await act(async () => { window.dispatchEvent(new Event(SELECTION_CHANGED)); });
    expect(primary().disabled).toBe(true);
    await act(async () => primary().click());
    expect(captureComposite).not.toHaveBeenCalled();
    expect(posts()).toEqual([]);

    models.mockResolvedValue([model]);
    await act(async () => { window.dispatchEvent(new Event(SELECTION_CHANGED)); });
    expect(primary().disabled).toBe(false);
    await act(async () => useCreate.setState({ prompt: "live sky", extendContext: 64 }));
    await act(async () => primary().click());
    expect(posts()).toHaveLength(2);
    const [upload, task] = posts();
    expect(upload[0]).toMatch(/\/inputs$/);
    expect(upload[1]?.body).toBe(source);
    expect(await hash(upload[1]?.body as Blob)).toBe(sourceHash);
    expect(task[0]).toMatch(/\/tasks$/);
    expect(JSON.parse(task[1]?.body as string)).toEqual({
      model: "m", operation: "extend", prompt: "live sky", extend: insets, width: 416, height: 240,
      source: { input: "composite", of: "source", preserve_alpha: true }, project: "project",
    });
    expect(useRegion.getState().documents[key].staged).toHaveLength(1);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const discard = [...slots.results.querySelectorAll("button")].find((button) => button.textContent === i18n.t("canvasRegion.discard"))!;
    await act(async () => discard.click());
    await act(async () => vi.advanceTimersByTimeAsync(DISCARD_MS));
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => new URL(url, "http://localhost").pathname))
      .toEqual(["/works/result"]);
    expect(useRegion.getState().documents[key].staged).toEqual([]);
    expect(acceptComposite).not.toHaveBeenCalled();
    expect(proposed).toHaveBeenCalledExactlyOnceWith(percentFrame);
    expect(await hash(source)).toBe(sourceHash);
    vi.useRealTimers();

    await setMode("aspect");
    const aspect = slots.options.querySelector<HTMLInputElement>("form input")!;
    await enter(aspect, "8:1");
    await apply();
    expect(slots.options.querySelector('[role="alert"]')).not.toBeNull();
    expect(proposed).toHaveBeenCalledTimes(1);
    await enter(aspect, "1:1");
    await apply();
    expect(proposed).toHaveBeenLastCalledWith({ x: 0, y: -64, width: 320, height: 320 });
    const reset = slots.options.querySelector<HTMLButtonElement>(".region-options > button")!;
    await act(async () => reset.click());
    expect(proposed).toHaveBeenLastCalledWith(null);
    expect(primary().disabled).toBe(true);
    expect(posts()).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    useCreate.setState({ prompt, extendContext });
    mount.remove();
  }
});
