import { act, createElement, Fragment, useLayoutEffect, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ToolsRail from "../src/components/canvas/tools/ToolsRail";
import { brushValue, lassoSelection, rectSelection, selectionMask } from "../src/components/canvas/tools/toolsInput";
import Hotkeys from "../src/components/shell/Hotkeys";
import { resetAllKeys, setKeys } from "../src/lib/keyStore";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));

type Pixels = { width: number; height: number; data: Uint8ClampedArray };
let bitmaps: WeakMap<Blob, Pixels>;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  bitmaps = new WeakMap();
  const backing = new WeakMap<HTMLCanvasElement, Pixels>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const pixels = { width: this.width, height: this.height, data: new Uint8ClampedArray(this.width * this.height * 4) };
    backing.set(this, pixels);
    return {
      canvas: this,
      fillStyle: "black",
      fillRect(this: { fillStyle: string }, x: number, y: number, width: number, height: number) {
        const value = this.fillStyle === "white" ? 255 : 0;
        const alpha = this.fillStyle === "transparent" ? 0 : 255;
        for (let row = y; row < y + height; row++) {
          for (let col = x; col < x + width; col++) pixels.data.set([value, value, value, alpha], (row * pixels.width + col) * 4);
        }
      },
      getImageData: (_x: number, y: number, width: number, height: number) => ({
        width, height, data: pixels.data.slice(y * width * 4, (y + height) * width * 4),
      }),
      putImageData: (image: Pixels) => { pixels.data.set(image.data); },
      drawImage: (image: Pixels) => { pixels.data.set(image.data); },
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
  document.body.replaceChildren();
  resetAllKeys();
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

async function mount(tool: string) {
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
  area.append(rail, options, viewport);
  document.body.append(container, outside, area);
  const slots = { rail, options, viewport };
  const capture = new Set<number>();
  Object.assign(viewport, {
    setPointerCapture: (id: number) => { capture.add(id); },
    hasPointerCapture: (id: number) => capture.has(id),
    releasePointerCapture: (id: number) => { capture.delete(id); },
  });
  const reactRoot = createRoot(container);
  root = reactRoot;
  let renderHost!: (next: Host) => void;
  function Harness() {
    const [renderedHost, setRenderedHost] = useState(host);
    useLayoutEffect(() => { renderHost = setRenderedHost; }, [setRenderedHost]);
    return createElement(ToolsRail, { host: renderedHost, slots });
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
  const sample = vi.fn<Host["sample"]>();
  let host: Host = {
    doc: { pid: "project", id: "canvas", width: 6, height: 4, layers: [] },
    viewport, selection: null, tool, settings: { size: 512, hardness: 0.8, opacity: 1, foreground: "#112233", background: "#aabbcc" },
    activeLayerId: null, temporaryPan: false,
    setTool: setters.tool, setBrush: setters.brush, setTemporaryPan: setters.pan, setSelection: setters.selection,
    fit: vi.fn(), actual: vi.fn(),
    toDocument: (x, y) => ({ x: (x - 20) / 2, y: (y - 40) / 2 }),
    toViewport: ({ x, y }) => ({ x: x * 2 + 20, y: y * 2 + 40 }),
    sample,
  };
  await act(async () => reactRoot.render(createElement(I18nextProvider, { i18n },
    createElement(Fragment, null, createElement(Hotkeys), createElement(Harness)))));
  return { rail, options, viewport, outside, sample, setters, change, host: () => host };
}

function key(target: EventTarget, code: string, key: string, options?: KeyboardEventInit, type = "keydown") {
  return target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, code, key, ...options }));
}

function pointer(target: HTMLElement, type: string, clientX: number, clientY: number) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, button: 0, clientX, clientY }));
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
    let resolveFirst!: (color: string) => void;
    const first = new Promise<string>((resolve) => { resolveFirst = resolve; });
    sample.mockReturnValueOnce(first).mockResolvedValueOnce("#ff0000");
    const click = (x: number) => {
      pointer(viewport, "pointerdown", x, 44);
      pointer(viewport, "pointerup", x, 44);
    };
    await act(async () => { click(22); click(24); });
    expect(sample.mock.calls).toEqual([[{ x: 1, y: 2 }], [{ x: 2, y: 2 }]]);
    expect(setters.brush).toHaveBeenCalledExactlyOnceWith({ foreground: "#ff0000" });
    await act(async () => resolveFirst("#00ff00"));
    expect(host().settings.foreground).toBe("#ff0000");

    let resolveStale!: (color: string) => void;
    const stale = new Promise<string>((resolve) => { resolveStale = resolve; });
    sample.mockReturnValueOnce(stale);
    await act(async () => click(22));
    await act(async () => change({ doc: { ...host().doc, id: "another tab" } }));
    await act(async () => resolveStale("#00ff00"));
    expect(setters.brush).toHaveBeenCalledTimes(1);

    sample.mockResolvedValueOnce("transparent").mockRejectedValueOnce(new Error("sample unavailable"))
      .mockResolvedValueOnce("not-a-css-color");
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
