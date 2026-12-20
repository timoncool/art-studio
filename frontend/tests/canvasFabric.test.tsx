import { act, createElement } from "react";
import { Canvas, Textbox } from "fabric";
import { initialShape, shapeEnd, shapeObject } from "../src/components/canvas/fabric/shapes";
import { fitTextFrame, textFrame } from "../src/components/canvas/fabric/textFrame";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TEXT, readText } from "../src/components/canvas/adjust/adjustState";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import { useCanvasAnchors, type CanvasAnchors } from "../src/components/canvas/canvasAnchors";
import { useCanvasHost } from "../src/components/canvas/canvasSessionHost";
import type { CanvasNode, CanvasSelection, Descriptor, HashRef, MediaRef } from "../src/components/canvas/canvasTypes";
import { flushInlineText, hasInlineText, subscribeInlineText } from "../src/components/canvas/fabric/inlineText";
import { vision } from "../src/components/canvas/region/regionApi";
import { art } from "../src/lib/art";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";

const png = () => new Blob(["mock PNG"], { type: "image/png" });
const docSize = { width: 40, height: 30 };
const hoisted = vi.hoisted(() => ({ rect: vi.fn(), lasso: vi.fn(), region: false }));
vi.mock("../src/components/canvas/tools/toolsInput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/components/canvas/tools/toolsInput")>();
  return { ...actual, rectSelection: hoisted.rect, lassoSelection: hoisted.lasso };
});
vi.mock("../src/components/canvas/region/RegionTools", async importOriginal => {
  const { default: RegionTools } = await importOriginal<typeof import("../src/components/canvas/region/RegionTools")>();
  return { default: (props: Parameters<typeof RegionTools>[0]) => hoisted.region ? createElement(RegionTools, props) : null };
});

let sampleByte = 0;
let pixels: WeakMap<HTMLCanvasElement, Map<string, CanvasRenderingContext2D>>;
const encodedSizes: { width: number; height: number }[] = [];

function installContexts() {
  sampleByte = 0;
  pixels = new WeakMap();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    let contexts = pixels.get(this);
    if (!contexts) { contexts = new Map(); pixels.set(this, contexts); }
    const existing = contexts.get(kind);
    if (existing) return existing;
    const target: Record<string, unknown> = {
      canvas: this, globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "#000000", strokeStyle: "#000000",
      font: "10px sans-serif", lineWidth: 1, lineCap: "butt", lineJoin: "miter", miterLimit: 1, textAlign: "left", textBaseline: "alphabetic",
      imageSmoothingEnabled: true, shadowBlur: 0, shadowColor: "black", shadowOffsetX: 0, shadowOffsetY: 0,
    };
    const noop = () => undefined;
    const context = new Proxy(target, {
      get(obj, prop) {
        if (prop in obj) return obj[prop as string];
        // Fabric measures glyphs at a cache font size, then scales back to the
        // actual font. A constant 6px advance collapses a 12px word below 1px.
        if (prop === "measureText") return (text: string) => {
          const size = Number(/([\d.]+)px/.exec(String(obj.font))?.[1] ?? 12);
          return { width: text.length * size * 0.5 };
        };
        if (prop === "getImageData") return (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(sampleByte) });
        if (prop === "createImageData") return (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
        if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        if (prop === "createLinearGradient" || prop === "createRadialGradient") return () => ({ addColorStop: noop });
        return noop;
      },
      set(obj, prop, value) { obj[prop as string] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    contexts.set(kind, context);
    return context;
  });
}

const base: Descriptor = {
  width: docSize.width, height: docSize.height, merged: { hash: "merged" }, work_ids: ["source"],
  stack: [{ kind: "layer", name: "Base", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "base" } }],
  edit_metadata: { art_studio_canvas: { version: 1, source_work: "source", layers: [{ id: "base", kind: "raster", locked: false }] } },
};

function service(initial = base) {
  const record: { head: string; steps: { id: string; parent: string | null; timestamp: number; reason: string }[]; versions: Map<string, Descriptor> } = {
    head: "root",
    steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }],
    versions: new Map([["root", initial]]),
  };
  let revision = 1;
  const toHash = (ref: MediaRef): HashRef => "hash" in ref ? ref : { hash: `hash-${ref.input_id}` };
  const tree = (nodes: CanvasNode<MediaRef>[]): CanvasNode[] => nodes.map((node) => node.kind === "stack"
    ? { ...node, children: tree(node.children) } : { ...node, png: toHash(node.png) });
  let uploaded = 0;
  const save = vi.fn(async (pid: string, id: string, body: { baseStep: string; document: Descriptor<MediaRef>; reason: string }, expected: number) => {
    if (expected !== revision) throw canvasError("project_changed");
    if (body.baseStep !== record.head) throw canvasError("document_superseded");
    revision++;
    const head = `step-${revision}`;
    record.steps.push({ id: head, parent: record.head, timestamp: 100 + revision, reason: body.reason });
    record.head = head;
    record.versions.set(head, { ...body.document, stack: tree(body.document.stack), merged: toHash(body.document.merged) });
    return { pid, id, revision, head };
  });
  const port: typeof documentApi = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn(async (pid: string, id: string, step?: string) => {
      const active = step ?? record.head;
      return { pid, id, revision, head: record.head, active, steps: [...record.steps], points: [], document: record.versions.get(active)! };
    }),
    checkout: vi.fn(async (pid: string, id: string, step: string) => {
      record.head = step;
      return { pid, id, head: step, revision: ++revision };
    }),
    save,
    media: vi.fn(async () => png()),
    upload: vi.fn(async () => ({ input_id: String(++uploaded) })),
  };
  const merge = vi.fn<(descriptor: Descriptor<HashRef | Blob>) => Promise<Blob>>(async () => png());
  return { port, merge, store: createCanvasStore(port, merge), save };
}

function mount() {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return { container, root };
}

function Place() {
  const { anchors, viewportRef, railRef, optionsRef, panelRef, resultsRef } = useCanvasAnchors();
  return (
    <div className="place">
      <div className="place-rail" ref={railRef} />
      <div className="place-options" ref={optionsRef} />
      <div className="place-panel" ref={panelRef} />
      <div className="place-results" ref={resultsRef} />
      <div className="place-viewport" ref={viewportRef} />
      {anchors && <CanvasSession anchors={anchors as CanvasAnchors} />}
    </div>
  );
}

async function settle(turns = 30) {
  for (let turn = 0; turn < turns; turn++) await Promise.resolve();
}
async function actSettle(turns = 30) {
  await act(async () => { await settle(turns); });
}
async function waitFor(check: () => void, attempts = 80) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try { check(); return; } catch (error) {
      if (attempt === attempts - 1) throw error;
      await actSettle(4);
    }
  }
}

let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => {
  hoisted.region = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: docSize.width, height: docSize.height, close: vi.fn() })));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(art, "models").mockResolvedValue([]);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "unavailable", points: false, text: false, background: false, depth: false });
  installContexts();
  encodedSizes.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
    encodedSizes.push({ width: this.width, height: this.height });
    callback(png());
  });
  hoisted.rect.mockImplementation(async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const x = Math.max(0, Math.floor(Math.min(from.x, to.x)));
    const y = Math.max(0, Math.floor(Math.min(from.y, to.y)));
    const width = Math.max(0, Math.floor(Math.max(from.x, to.x)) - x);
    const height = Math.max(0, Math.floor(Math.max(from.y, to.y)) - y);
    if (width < 1 || height < 1) return null;
    const selection: CanvasSelection = { mask: png(), bounds: { x, y, width, height }, areas: 1 };
    return selection;
  });
  hoisted.lasso.mockImplementation(async () => null);
});

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  useCanvasHost.setState({ viewer: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountStage(initial = base) {
  const { port, merge, store, save } = service(initial);
  const previous = useCanvas.getState();
  await store.getState().openProject("project", "document");
  useCanvas.setState(store.getState(), true);
  const stop = store.subscribe((next) => useCanvas.setState(next, true));
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const place = mount();
  cleanup = async () => {
    await act(async () => place.root.unmount());
    stop();
    useCanvas.setState(previous, true);
    place.container.remove();
  };
  await act(async () => place.root.render(createElement(I18nextProvider, { i18n }, createElement(Place))));
  await actSettle();
  const viewport = await (async () => {
    let found: HTMLElement | null = null;
    await waitFor(() => {
      found = place.container.querySelector<HTMLElement>(".place-viewport .cv-viewport");
      expect(found).not.toBeNull();
    });
    return found!;
  })();
  Object.defineProperties(viewport, { clientWidth: { value: 100, configurable: true }, clientHeight: { value: 100, configurable: true } });
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  viewport.style.setProperty("--color-accent", "#3366ff");
  await act(async () => { window.dispatchEvent(new Event("resize")); await settle(); });
  await actSettle();
  const key = useCanvas.getState().active!;
  const tab = () => useCanvas.getState().tabs[key];
  return { place, viewport, key, tab, save, port, merge };
}

const pe = (target: EventTarget, type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, {
  bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y,
}));

const buttonNamed = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find(
  (item) => (item.getAttribute("aria-label") ?? item.textContent ?? "").includes(label),
)!;

describe("Fabric quick-edit surface in the stage anchors", () => {
  it("pans the view over the base and empty area, zooms at the cursor and fits without altering layers", async () => {
    const { place, viewport, tab, save } = await mountStage();
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const frame = viewport.querySelector<HTMLElement>(".cv-fabric-root")!;
    const view = () => ["--cv-origin-x", "--cv-origin-y", "--cv-zoom"].map(key => parseFloat(frame.style.getPropertyValue(key)));
    const layers = tab().layers;
    await act(async () => buttonNamed(place.container, en.canvas.tool.move).click());
    expect(view()).toEqual([30, 35, 1]);
    await act(async () => {
      pe(upper, "pointerdown", 50, 50);
      pe(document, "pointermove", 60, 60);
      pe(document, "pointerup", 60, 60);
    });
    expect(view()).toEqual([40, 45, 1]);
    await act(async () => {
      const wheel = new WheelEvent("wheel", { deltaY: -Math.log(2) / 0.002, cancelable: true, bubbles: true });
      Object.defineProperties(wheel, { clientX: { value: 50 }, clientY: { value: 50 } });
      upper.dispatchEvent(wheel);
    });
    expect(view()).toEqual([30, 40, 2]);
    await act(async () => {
      pe(upper, "pointerdown", 8, 8);
      pe(document, "pointermove", 900, 900);
      pe(document, "pointerup", 900, 900);
    });
    expect(view()).toEqual([75, 75, 2]);
    await act(async () => buttonNamed(place.container, en.keys.action["canvas-fit"]).click());
    expect(view()).toEqual([30, 35, 1]);
    expect(tab().layers).toEqual(layers);
    expect(save).not.toHaveBeenCalled();
  });

  it("temporarily pans from a brush with Space or middle drag and rolls back pointer cancellation", async () => {
    const { place, viewport, tab, save } = await mountStage();
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const frame = viewport.querySelector<HTMLElement>(".cv-fabric-root")!;
    const x = () => frame.style.getPropertyValue("--cv-origin-x");
    await act(async () => buttonNamed(place.container, en.canvas.tool.brush).click());
    await act(async () => {
      viewport.focus();
      viewport.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true }));
      pe(upper, "pointerdown", 50, 50);
      pe(document, "pointermove", 65, 50);
      expect(x()).toBe("45px");
      pe(document, "pointercancel", 65, 50);
      viewport.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }));
    });
    expect(x()).toBe("30px");
    await act(async () => {
      upper.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 1, buttons: 4,
        clientX: 50, clientY: 50, bubbles: true, cancelable: true }));
      pe(document, "pointermove", 41, 50);
      pe(document, "pointerup", 41, 50);
    });
    expect(x()).toBe("21px");
    expect(tab().tool).toBe("brush");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps selection, frame, painting and drawing tools in visual keyboard order across portals", async () => {
    hoisted.region = true;
    vi.mocked(vision.status).mockResolvedValue({ backend: "fixture", points: true, text: false, background: false, depth: false });
    const { place } = await mountStage();
    const rail = place.container.querySelector(".place-rail")!;
    await waitFor(() => expect(buttonNamed(rail, en.canvasRegion.smart)).toBeTruthy());
    const tools = [...rail.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
    const labels = en.canvas.tool;
    expect(tools.map(tool => tool.getAttribute("aria-label"))).toEqual([
      labels.move, labels.rect, labels.lasso, labels.maskBrush, en.canvasRegion.smart, en.canvasRegion.frame,
      labels.brush, labels.heal, labels.text, labels.shapes,
    ]);
    tools[2].focus();
    for (const [index, key] of [[3, "ArrowRight"], [4, "ArrowDown"], [5, "ArrowRight"], [4, "ArrowUp"]] as const) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(tools[index]);
    }
  });

  it("paints a manual mask from the dock without creating layers, continues a prior mask and clears it", async () => {
    hoisted.region = true;
    const { place, tab, key, viewport, save } = await mountStage();
    const original = { mask: png(), bounds: { x: 2, y: 2, width: 3, height: 3 }, areas: 1 };
    await act(async () => useCanvas.getState().changeView(key, { selection: original }));
    const layers = tab().layers;
    const options = place.container.querySelector(".place-options")!;
    await act(async () => buttonNamed(place.container.querySelector(".place-rail")!, en.canvas.tool.maskBrush).click());
    expect(tab().selection).toBe(original);
    expect(options.querySelector(".cv-fabric-size input[type=range]")).toBeTruthy();
    const overlay = viewport.querySelector<HTMLCanvasElement>(".cv-mask-brush")!;
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 80, 60));
    const ctx = overlay.getContext("2d")!;
    const arc = vi.fn();
    const line = vi.fn();
    ctx.arc = arc;
    ctx.lineTo = line;
    sampleByte = 255;
    await act(async () => {
      pe(overlay, "pointerdown", 20, 40);
      pe(overlay, "pointermove", 40, 50);
      pe(overlay, "pointerup", 40, 50);
      await settle();
    });
    expect(arc.mock.calls[0].slice(0, 2)).toEqual([5, 10]);
    expect(line).toHaveBeenCalledWith(15, 15);
    expect(createImageBitmap).toHaveBeenCalledWith(original.mask, { colorSpaceConversion: "none" });
    const added = tab().selection;
    expect(added?.mask).toBeInstanceOf(Blob);
    expect(added?.mask).not.toBe(original.mask);
    expect(viewport.querySelector(".region-selection .region-ants")).not.toBeNull();
    expect(tab().busy).toBe(false);
    await act(async () => buttonNamed(options, en.canvas.tool.maskErase).click());
    expect(buttonNamed(options, en.canvas.tool.maskErase).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      pe(overlay, "pointerdown", 20, 40);
      pe(overlay, "pointercancel", 20, 40);
    });
    expect(tab().selection).toBe(added);
    await act(async () => {
      pe(overlay, "pointerdown", 20, 40);
      pe(overlay, "pointerup", 20, 40);
      pe(overlay, "pointerdown", 22, 42);
      pe(overlay, "pointerup", 22, 42);
      await settle(60);
    });
    expect(tab().selection?.mask).not.toBe(added?.mask);
    expect(tab().busy).toBe(false);
    await act(async () => buttonNamed(options, en.canvas.tool.maskClear).click());
    expect(viewport.querySelector(".region-selection")).toBeNull();
    expect(tab().selection).toBeNull();
    expect(tab().layers).toBe(layers);
    expect(save).not.toHaveBeenCalled();
  });

  it("edits, swaps and resets the active brush colors in the palette without changing tools", async () => {
    const { place, tab } = await mountStage();
    const rail = place.container.querySelector(".place-rail")!;
    const original = tab().tool;
    const [front, back] = rail.querySelectorAll<HTMLInputElement>('input[type="color"]');
    expect(front.getAttribute("aria-label")).toBe(en.canvas.brush.foreground);
    expect(back.getAttribute("aria-label")).toBe(en.canvas.brush.background);
    const setColor = (input: HTMLInputElement, value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await setColor(front, "#153e70");
    await setColor(back, "#a34910");
    expect(tab().settings).toMatchObject({ foreground: "#153e70", background: "#a34910" });
    await act(async () => buttonNamed(rail, en.canvas.brush.swap).click());
    expect([front.value, back.value]).toEqual(["#a34910", "#153e70"]);
    await act(async () => buttonNamed(rail, en.canvas.brush.reset).click());
    expect(tab().settings).toMatchObject({ foreground: "#000000", background: "#ffffff" });
    expect(tab().tool).toBe(original);
  });

  it.each(["line", "arrow", "rectangle", "ellipse", "triangle"] as const)("draws %s with the chosen stroke and constrains its geometry", kind => {
    const style = { ...initialShape, kind, filled: true, stroke: "#112233", width: 3, fill: "#ffdd99" };
    const start = { x: 25, y: 21 }, end = { x: 10, y: 19 };
    expect(shapeObject(start, start, style, false)).toBeNull();
    expect(shapeEnd(start, end, kind, false)).toEqual(end);
    const constrained = shapeEnd(start, end, kind, true);
    const object = shapeObject(start, end, style, true)!;
    expect(object.stroke).toBe(style.stroke);
    expect(object.strokeWidth).toBe(3);
    if (kind === "line" || kind === "arrow") {
      expect(constrained.y).toBeCloseTo(start.y);
      expect(object.fill).toBeNull();
      expect(object.height).toBeCloseTo(kind === "line" ? 0 : Math.hypot(15, 2) * 0.45);
    } else {
      expect(constrained).toEqual({ x: 10, y: 6 });
      expect(object.width).toBe(object.height);
      expect(object.fill).toBe(style.fill);
      expect(shapeObject(start, end, { ...style, filled: false }, false)?.fill).toBeNull();
    }
  });

  it("previews, cancels, commits and moves a shape without baking it into the base", async () => {
    const { place, viewport, tab, save, merge, key } = await mountStage();
    const rail = place.container.querySelector(".place-rail")!;
    const options = place.container.querySelector(".place-options")!;
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    await act(async () => { buttonNamed(rail, en.canvas.tool.shapes).click(); });
    expect(tab().tool).toBe("shapes");
    await act(async () => { buttonNamed(options, en.canvas.tool.shape_ellipse).click(); });
    await act(async () => { options.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const add = vi.spyOn(Canvas.prototype, "add");
    await act(async () => {
      pe(upper, "pointerdown", 38, 43);
      pe(document, "pointermove", 53, 50);
    });
    expect(add.mock.calls.some(([obj]) => obj.type === "ellipse" && obj.fill === initialShape.fill)).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      pe(document, "pointerup", 53, 50);
      await settle();
    });
    expect(tab().busy).toBe(false);
    expect(tab().layers).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      pe(upper, "pointerdown", 38, 43);
      pe(document, "pointermove", 53, 50);
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, shiftKey: true, pointerId: 1,
        isPrimary: true, button: 0, clientX: 53, clientY: 50 }));
      await settle(80);
    });
    const layer = tab().layers[0];
    expect(layer).toMatchObject({ kind: "raster", name: en.canvas.tool.shape_ellipse, meta: { shape: "ellipse" } });
    expect(layer.meta.width).toBe(layer.meta.height);
    expect(tab().selection).toBeNull();
    expect(tab().saved).toBe(tab().generation);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { await useCanvas.getState().compositePixels(key); });
    expect(merge.mock.calls.at(-1)?.[0].stack).toHaveLength(2);
    const step = tab().head;
    await act(async () => { buttonNamed(rail, en.canvas.tool.move).click(); });
    await act(async () => {
      pe(upper, "pointerdown", 44, 49);
      pe(document, "pointermove", 49, 51);
      pe(document, "pointerup", 49, 51);
      await settle(80);
    });
    expect(tab().layers[0]).toMatchObject({ id: layer.id, x: layer.x + 5, y: layer.y + 2 });
    expect(tab().descriptor.stack[1]).toEqual(base.stack[0]);
    expect(save).toHaveBeenCalledTimes(2);
    const moved = tab().head;
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().head).toBe(step);
    expect(tab().layers[0]).toMatchObject({ id: layer.id, x: layer.x, y: layer.y });
    await act(async () => { await useCanvas.getState().checkout(key, moved); });
    expect(tab().layers[0]).toMatchObject({ id: layer.id, x: layer.x + 5, y: layer.y + 2 });
  });

  it("loads the original work once on a sized mount and uses the compositor for subsequent previews", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const { key, merge, port, viewport } = await mountStage({ ...base, merged: { hash: "base" } });
    expect(port.media).toHaveBeenCalledExactlyOnceWith("project", "document", "base");
    expect(merge).not.toHaveBeenCalled();
    expect(viewport.querySelector("canvas.lower-canvas")).not.toBeNull();
    await act(async () => {
      useCanvas.getState().preview(key, "base", png());
      await settle();
    });
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it("composites only once when the initial raster uses opacity, even if its hash matches", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const { merge } = await mountStage({
      ...base, merged: { hash: "base" }, stack: base.stack.map(node => ({ ...node, opacity: 0.5 })),
    });
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it("uncovers the docked editor only when the lower canvas has painted its composite", async () => {
    const pending = new Set<Canvas>();
    vi.spyOn(Canvas.prototype, "requestRenderAll").mockImplementation(function (this: Canvas) {
      pending.add(this);
      return this;
    });
    const { viewport } = await mountStage();
    const canvas = [...pending].find(item => viewport.contains(item.lowerCanvasEl))!;
    expect(canvas.backgroundImage).toBeTruthy();
    expect(viewport.hasAttribute("data-composite-ready")).toBe(false);
    canvas.fire("after:render", { ctx: canvas.contextTop });
    expect(viewport.hasAttribute("data-composite-ready")).toBe(false);
    canvas.renderAll();
    expect(viewport.dataset.compositeReady).toBe("true");
  });

  async function startHealing() {
    const { place, viewport, tab, key, save } = await mountStage();
    // The default 40px brush would mask the entire 40x30 fixture, leaving no context.
    await act(async () => {
      useCanvas.getState().changeView(key, { settings: { ...tab().settings, size: 4 } });
    });
    let reply!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>((resolve) => { reply = resolve; }));
    vi.stubGlobal("fetch", request);
    await waitFor(() => expect(viewport.querySelector("canvas.upper-canvas")).not.toBeNull());
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const original = tab().descriptor.stack;
    sampleByte = 255;
    await act(async () => { buttonNamed(place.container, en.canvas.tool.heal).click(); await settle(5); });
    expect(tab().tool).toBe("heal");
    await act(async () => {
      pe(upper, "pointerdown", 38, 42);
      pe(document, "pointermove", 40, 44);
      pe(document, "pointerup", 42, 46);
      await settle(10);
    });
    // FileReader delivers the PNG data URLs on a later task, not a microtask.
    await act(async () => {
      await vi.waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(BASE + "/vision/erase",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ image_png: btoa("mock PNG"), mask_png: btoa("mock PNG") }),
        })));
    });
    expect(tab().busy).toBe(true);
    expect(tab().descriptor.stack).toEqual(original);
    async function anotherStroke() {
      await act(async () => {
        pe(upper, "pointerdown", 54, 45);
        pe(document, "pointermove", 56, 47);
        pe(document, "pointerup", 58, 49);
        await settle(10);
      });
      expect(request).toHaveBeenCalledTimes(1);
    }
    return { tab, key, save, original, reply: (response: Response) => reply(response), viewport, anotherStroke, request };
  }

  function healedImage() {
    // The real transport checks the IHDR dimensions before invoking the bitmap decoder double.
    const header = new Uint8Array(24);
    header.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(header.buffer);
    view.setUint32(16, docSize.width);
    view.setUint32(20, docSize.height);
    return Response.json({ image_png: btoa(String.fromCharCode(...header)) });
  }

  it("heals a detail in one stroke and restores the original stack in one undo", async () => {
    const { tab, key, original, reply, viewport } = await startHealing();
    expect(viewport.querySelector(".cv-erase-feedback")?.textContent).toBe(en.canvas.tool.healLoading);
    await act(async () => {
      reply(healedImage());
      await settle();
    });
    await waitFor(() => {
      expect(tab().layers[0].name).toBe(en.canvas.tool.heal);
      expect(viewport.querySelector(".cv-erase-feedback")).toBeNull();
      expect(tab().busy).toBe(false);
      expect(tab().saved).toBe(tab().generation);
    });
    expect(tab().descriptor.stack.slice(1)).toEqual(original);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
  });


  it("serializes rapid MI-GAN strokes on the new head and undoes only the last stroke", async () => {
    const { tab, key, save, original, reply, anotherStroke, request } = await startHealing();
    await anotherStroke();
    await act(async () => {
      reply(healedImage());
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    });
    const first = tab().descriptor.stack;
    expect(first.slice(1)).toEqual(original);
    expect(tab().busy).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const firstHead = tab().head;
    await act(async () => { reply(healedImage()); await settle(); });
    await waitFor(() => expect(tab().busy).toBe(false));
    expect(tab().notice).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
    expect(tab().lastEdit?.parent).toBe(firstHead);
    expect(tab().layers.map(layer => layer.name)).toEqual([en.canvas.tool.heal, en.canvas.tool.heal, "Base"]);
    expect(tab().descriptor.stack.slice(1)).toEqual(first);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(first);
  });

  it("does not rebase pending MI-GAN strokes onto an unrelated edit", async () => {
    const { tab, key, reply, anotherStroke, request } = await startHealing();
    await anotherStroke();
    await act(async () => {
      useCanvas.getState().patchLayer(key, "base", { opacity: 0.7 });
      await useCanvas.getState().flush(key);
    });
    const edited = tab().descriptor.stack;
    await act(async () => { reply(healedImage()); await settle(); });
    await waitFor(() => expect(tab().busy).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);
    expect(tab().notice?.code).toBe("canvas_stale_action");
    expect(tab().descriptor.stack).toEqual(edited);
  });

  it("ends the busy state without committing a layer on a failed MI-GAN request", async () => {
    const { tab, save, original, reply } = await startHealing();
    const { generation, head } = tab();
    await act(async () => {
      reply(Response.json({ error: "vision_unavailable", detail: "not installed" }, { status: 503 }));
      await settle();
    });
    await waitFor(() => {
      expect(tab().busy).toBe(false);
      expect(tab().notice?.code).toBe("vision_unavailable");
    });
    expect(tab().descriptor.stack).toEqual(original);
    expect(tab().layers.map(layer => layer.name)).toEqual(["Base"]);
    expect(tab().generation).toBe(generation);
    expect(tab().head).toBe(head);
    expect(save).not.toHaveBeenCalled();
  });

  it("tracks brush and eraser diameter on the canvas, including after zoom and changing tools", async () => {
    const { place, viewport, tab } = await mountStage();
    const upper = viewport.querySelector<HTMLCanvasElement>("canvas.upper-canvas")!;
    const options = place.container.querySelector(".place-options")!;
    const ring = () => viewport.querySelector<HTMLDivElement>(".cv-brush-guide")!;
    const size = () => options.querySelector<HTMLInputElement>('input[type="range"]')!;
    const changeSize = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(size(), value);
        size().dispatchEvent(new Event("input", { bubbles: true }));
        await settle(3);
      });
      expect(tab().settings.size).toBe(Number(value));
      expect(options.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe(value);
    };
    expect(ring().hidden).toBe(true);
    await changeSize("32");
    pe(upper, "pointermove", 42, 37);
    expect(ring().hidden).toBe(false);
    expect(ring().style.transform).toContain("42px, 37px");
    const before = parseFloat(ring().style.width);
    expect(before).toBeGreaterThan(0);
    expect(ring().style.height).toBe(ring().style.width);
    await act(async () => { buttonNamed(place.container, en.canvas.tool.heal).click(); await settle(4); });
    await changeSize("64");
    expect(parseFloat(ring().style.width)).toBeCloseTo(before * 2);
    await act(async () => {
      upper.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, clientX: 42, clientY: 37 }));
      await settle(4);
    });
    expect(parseFloat(ring().style.width)).toBeGreaterThan(before * 2);
    pe(viewport, "pointerleave", 105, 45);
    expect(ring().hidden).toBe(true);
    await act(async () => { buttonNamed(place.container, en.canvas.tool.rect).click(); await settle(4); });
    expect(ring()).toBeNull();
  });

  it("draws with the Fabric brush, saves the layer, selects, cuts out with controls and writes text", async () => {
    const { place, viewport, tab, save } = await mountStage();
    const upper = await (async () => {
      let canvas: HTMLCanvasElement | null = null;
      await waitFor(() => {
        canvas = viewport.querySelector<HTMLCanvasElement>("canvas.upper-canvas");
        expect(canvas).not.toBeNull();
      });
      return canvas!;
    })();
    expect(viewport.querySelector(".cv-fabric .canvas-container")).not.toBeNull();
    const rail = place.container.querySelector(".place-rail")!;
    const options = place.container.querySelector(".place-options")!;

    // Initial tool is brush: paint a stroke and release it.
    expect(tab().tool).toBe("brush");
    await act(async () => {
      pe(upper, "pointerdown", 35, 40);
      pe(document, "pointermove", 45, 50);
      pe(document, "pointermove", 55, 60);
      pe(document, "pointerup", 60, 65);
      await settle(10);
    });
    await waitFor(() => {
      expect(tab().layers.some((layer) => layer.kind === "stroke" && layer.name === en.canvas.kind.stroke)).toBe(true);
      expect(tab().saved).toBe(tab().generation);
    });
    expect(save).toHaveBeenCalled();
    expect(hoisted.rect).not.toHaveBeenCalled();

    // Rectangular marquee creates a selection, then Cut out to layer makes a Fabric object with controls.
    await act(async () => { buttonNamed(rail, en.canvas.tool.rect).click(); await settle(5); });
    expect(tab().tool).toBe("rect");
    await act(async () => {
      pe(upper, "pointerdown", 35, 40);
      pe(document, "pointermove", 55, 60);
      pe(document, "pointerup", 55, 60);
      await settle(15);
    });
    await waitFor(() => {
      expect(hoisted.rect).toHaveBeenCalled();
      expect(tab().selection?.bounds).toEqual({ x: 5, y: 5, width: 20, height: 20 });
    });
    const recovery = options.querySelector<HTMLInputElement>("[data-cutout-recovery]")!;
    expect(recovery.checked).toBe(true);
    await act(async () => { recovery.click(); });
    expect(tab().recoverCutout).toBe(false);
    const beforeCutout = tab().layers.length;
    const original = tab().descriptor.stack;
    const beforeSave = save.mock.calls.length;
    await act(async () => { buttonNamed(options, en.canvas.cutout.action).click(); await settle(20); });
    await waitFor(() => {
      expect(tab().layers.length).toBe(beforeCutout + 2);
      expect(tab().descriptor.stack[1].op).toBe("svg:dst-out");
      expect(tab().descriptor.stack.slice(2)).toEqual(original);
      expect(save.mock.calls.length).toBe(beforeSave + 1);
      expect(tab().busy).toBe(false);
      expect(tab().layers.some((layer) => layer.name === en.canvas.cutout.layerName)).toBe(true);
      expect(tab().saved).toBe(tab().generation);
      expect(tab().selection).toBeNull();
      expect(tab().tool).toBe("move");
    });
    // Fabric corner handles scale the cut-out object and patch the layer on release.
    const savesAfterCutout = save.mock.calls.length;
    const encodesAfterCutout = encodedSizes.length;
    await act(async () => {
      pe(upper, "pointerdown", 55, 60);
      pe(document, "pointermove", 65, 70);
      pe(document, "pointermove", 70, 75);
      pe(document, "pointerup", 70, 75);
      await settle(20);
    });
    await waitFor(() => {
      expect(save.mock.calls.length).toBeGreaterThan(savesAfterCutout);
      expect(tab().saved).toBe(tab().generation);
      expect(encodedSizes.slice(encodesAfterCutout).some(({ width }) => width > 20)).toBe(true);
    });

    // Text tool: a click creates an inline-edited IText; typing and leaving commits a text layer.
    await act(async () => { buttonNamed(rail, en.canvas.tool.text).click(); await settle(5); });
    expect(tab().tool).toBe("text");
    await act(async () => {
      pe(upper, "pointerdown", 40, 45);
      pe(document, "pointerup", 40, 45);
      await settle(5);
    });
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-fabric="textarea"]');
    expect(textarea).not.toBeNull();
    await act(async () => {
      textarea!.value = "Hello";
      textarea!.dispatchEvent(new Event("input", { bubbles: true }));
      await settle(5);
    });
    const beforeText = tab().layers.length;
    await act(async () => {
      pe(upper, "pointerdown", 90, 85);
      pe(document, "pointerup", 90, 85);
      await settle(20);
    });
    await waitFor(() => {
      expect(tab().layers.length).toBe(beforeText + 1);
      const text = tab().layers.find(layer => layer.kind === "text" && layer.name === en.canvas.kind.text);
      expect(text && readText(text)).toMatchObject({ text: "Hello", anchor: { x: 10, y: 10 }, style: { size: 12 } });
      expect(tab().saved).toBe(tab().generation);
    });
  });

  it("keeps the text rectangle inside the page in all four directions and ignores pointer jitter", () => {
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      const bounds = textFrame({ x: 20, y: 15 }, { x: 20 + x * 80, y: 15 + y * 80 }, docSize, 1);
      expect(bounds).toEqual({ x: x < 0 ? 0 : 20, y: y < 0 ? 0 : 15, width: 20, height: 15 });
    }
    expect(textFrame({ x: 10, y: 10 }, { x: 15, y: 15 }, docSize, 0.5)).toBeNull();
  });

  it("fits Cyrillic and explicit line breaks while preserving glyph proportions and the origin", () => {
    const frame = { x: 10, y: 20, width: 200, height: 100 };
    const text = new Textbox("Фон", { left: 10, top: 20, originX: "left", originY: "top", width: 200 });
    fitTextFrame(text, frame, 0);
    const large = text.fontSize;
    text.set("text", "Ветер и дождь\nМоре волнуется\nНа рассвете");
    fitTextFrame(text, frame, 0);
    expect(text.fontSize).toBeLessThan(large);
    expect(text.height).toBeLessThanOrEqual(100);
    expect(text.width).toBeLessThanOrEqual(200);
    expect(text).toMatchObject({ left: 10, top: 20, scaleX: 1, scaleY: 1 });
    text.set("text", "Фон");
    fitTextFrame(text, frame, 0);
    expect(text.fontSize).toBe(large);
    text.dispose();
  });

  it("creates a reversed drag frame, reopens it in place, refits on input and cancels without another layer", async () => {
    const { place, viewport, tab, key, save } = await mountStage();
    const rail = place.container.querySelector(".place-rail")!;
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const field = () => document.querySelector<HTMLTextAreaElement>("textarea[data-fabric]")!;
    await act(async () => buttonNamed(rail, en.canvas.tool.text).click());
    await act(async () => {
      pe(upper, "pointerdown", 65, 60);
      pe(document, "pointermove", 35, 40);
      pe(document, "pointerup", 35, 40);
      await settle();
    });
    await act(async () => {
      field().value = "Лето";
      field().dispatchEvent(new Event("input", { bubbles: true }));
      await flushInlineText(key);
    });
    const first = readText(tab().layers[0])!;
    expect(first).toMatchObject({ text: "Лето", anchor: { x: 5, y: 5 }, boxWidth: 30, boxHeight: 20 });
    const id = tab().layers[0].id;
    async function reopen() {
      await act(async () => {
        pe(upper, "pointerdown", 41, 45);
        pe(document, "pointerup", 41, 45);
        await settle();
      });
    }
    await reopen();
    expect(field().value).toBe("Лето");
    await act(async () => {
      field().value = "Зима\nВесна";
      field().dispatchEvent(new Event("input", { bubbles: true }));
      field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
      await flushInlineText(key);
    });
    const second = readText(tab().layers[0])!;
    expect(second).toMatchObject({ text: "Зима\nВесна", anchor: first.anchor, boxWidth: 30, boxHeight: 20 });
    expect(second.style.size).toBeLessThan(first.style.size);
    expect(tab().layers.map(layer => layer.id)).toEqual([id, "base"]);
    await reopen();
    await act(async () => {
      field().value = "Отмена";
      field().dispatchEvent(new Event("input", { bubbles: true }));
      field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await settle();
    });
    expect(readText(tab().layers[0])).toEqual(second);
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(readText(tab().layers[0])).toEqual(first);
  });

  const titleStyle = { ...DEFAULT_TEXT, size: 12, colour: "#a34567", weight: 700, italic: true };
  const titleDoc: Descriptor = {
    ...base,
    stack: [
      ...base.stack,
      { kind: "layer", name: "Текст", x: 8, y: 8, visible: true, opacity: 0.75, op: "svg:src-over", png: { hash: "title" } },
    ],
    edit_metadata: { art_studio_canvas: { version: 1, source_work: "source", layers: [
      { id: "base", kind: "raster", locked: false },
      { id: "title", kind: "text", locked: false, meta: { text: {
        text: "Привет", anchorOffset: { x: 2, y: 2 }, boxWidth: 22, style: titleStyle, extension: { factor: 2 },
      } } },
    ] } },
  };

  it.each([0.5, 1, 2])("moves lettering from its centre on first drag at %sx zoom and keeps the recipe through undo", async zoom => {
    const { place, viewport, tab, key, save } = await mountStage(titleDoc);
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const rail = place.container.querySelector(".place-rail")!;
    await act(async () => {
      buttonNamed(rail, en.canvas.tool.move).click();
      useCanvas.getState().changeView(key, { activeLayerId: "base" });
      if (zoom !== 1) {
        // happy-dom's WheelEvent extends UIEvent rather than MouseEvent.
        const wheel = new WheelEvent("wheel", { deltaY: -Math.log(zoom) / 0.002, cancelable: true });
        Object.defineProperties(wheel, { clientX: { value: 50 }, clientY: { value: 50 } });
        viewport.dispatchEvent(wheel);
      }
    });
    const original = tab().layers[1];
    // The same hover and first drag should hit the original text at every zoom.
    upper.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerId: 1, isPrimary: true, buttons: 0, clientX: 50, clientY: 50,
    }));
    expect((upper as HTMLElement).style.cursor).toBe("move");
    await act(async () => {
      pe(upper, "pointerdown", 50, 50);
      pe(document, "pointermove", 50 + 6 * zoom, 50 - 3 * zoom);
      await settle();
    });
    expect(tab().activeLayerId).toBe("title");
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      pe(document, "pointerup", 50 + 6 * zoom, 50 - 3 * zoom);
      await settle(60);
    });
    await waitFor(() => expect(tab().busy).toBe(false));
    expect(tab().layers.map(layer => layer.id)).toEqual(["base", "title"]);
    expect(tab().layers[1].node).toEqual({ ...original.node, x: 14, y: 5 });
    expect(tab().layers[1].meta).toEqual(original.meta);
    expect(readText(tab().layers[1])).toMatchObject({ text: "Привет", anchor: { x: 16, y: 7 }, style: titleStyle });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(titleDoc.stack);
  });

  it("cancels a text move on Escape without changing the layer or writing a history entry", async () => {
    const { place, viewport, tab, save } = await mountStage(titleDoc);
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    await act(async () => { buttonNamed(place.container.querySelector(".place-rail")!, en.canvas.tool.move).click(); });
    await act(async () => {
      pe(upper, "pointerdown", 50, 50);
      pe(document, "pointermove", 55, 55);
      await settle();
    });
    expect(tab().activeLayerId).toBe("title");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      pe(document, "pointerup", 55, 55);
      await settle();
    });
    expect(save).not.toHaveBeenCalled();
    expect(tab().descriptor.stack).toEqual(titleDoc.stack);
  });

  it("does not lose the first move while the text object is still being saved", async () => {
    const { place, viewport, tab, save } = await startTypingTitle();
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const rail = place.container.querySelector(".place-rail")!;
    let finish!: () => void;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(callback => {
      finish = () => callback(png());
    });
    await act(async () => { buttonNamed(rail, en.canvas.tool.move).click(); await settle(); });
    expect(tab().busy).toBe(true);
    await act(async () => {
      pe(upper, "pointerdown", 53, 53);
      pe(document, "pointermove", 48, 51);
      pe(document, "pointerup", 48, 51);
      finish();
      await settle(100);
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(tab().layers).toHaveLength(2);
    expect(readText(tab().layers[0])).toMatchObject({ text: "Весна", anchor: { x: 15, y: 13 } });
  });

  it.each([{ visible: false }, { locked: true }])("does not drag unavailable lettering: %j", async patch => {
    const { place, viewport, key, tab, save } = await mountStage(titleDoc);
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    await act(async () => {
      useCanvas.getState().patchLayer(key, "title", patch);
      await useCanvas.getState().flush(key);
      useCanvas.getState().changeView(key, { activeLayerId: "base" });
      buttonNamed(place.container.querySelector(".place-rail")!, en.canvas.tool.move).click();
    });
    await act(async () => {
      pe(upper, "pointerdown", 50, 50);
      pe(document, "pointermove", 55, 55);
      pe(document, "pointerup", 55, 55);
      await settle();
    });
    expect(tab().activeLayerId).toBe("base");
    expect(readText(tab().layers[1])?.anchor).toEqual({ x: 10, y: 10 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each(["text", "move"])("reopens saved Cyrillic lettering via %s without duplicating or lifting the layer", async tool => {
    const { place, viewport, tab, key, merge, save } = await mountStage(titleDoc);
    const upper = viewport.querySelector("canvas.upper-canvas")!;
    const rail = place.container.querySelector(".place-rail")!;
    await act(async () => { buttonNamed(rail, tool === "text" ? en.canvas.tool.text : en.canvas.tool.move).click(); });
    await act(async () => {
      if (tool === "move") upper.dispatchEvent(new MouseEvent("dblclick", {
        detail: 2, bubbles: true, clientX: 42, clientY: 47,
      }));
      else {
        pe(upper, "pointerdown", 42, 47);
        pe(document, "pointerup", 42, 47);
      }
      await settle();
    });
    const input = document.querySelector<HTMLTextAreaElement>("textarea[data-fabric]")!;
    expect(input?.value).toBe("Привет");
    expect(tab().activeLayerId).toBe("title");
    expect(merge.mock.calls.at(-1)?.[0].stack).toEqual(base.stack);
    expect(tab().descriptor.stack).toEqual(titleDoc.stack);
    await act(async () => {
      input.value = "Мир";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
      await settle(60);
    });
    await waitFor(() => expect(tab().busy).toBe(false));
    expect(tab().layers.map(layer => layer.id)).toEqual(["base", "title"]);
    expect(tab().layers[1].opacity).toBe(0.75);
    expect(tab().layers[1].meta.text).toMatchObject({ extension: { factor: 2 } });
    expect(readText(tab().layers[1])).toMatchObject({ text: "Мир", style: titleStyle, anchor: { x: 10, y: 10 } });
    expect(tab().descriptor.stack[0]).toEqual(base.stack[0]);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(titleDoc.stack);
  });

  it.each(["button", "double click"])("opens the selected text recipe from the layer %s", async method => {
    const { place, tab } = await mountStage(titleDoc);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ families: ["Onest"] })));
    const panel = place.container.querySelector(".place-panel")!;
    const name = [...panel.querySelectorAll<HTMLButtonElement>(".cv-layer-name")].find(row => row.textContent === "Текст")!;
    await act(async () => name.click());
    await act(async () => {
      if (method === "button") buttonNamed(panel, en.canvas.text.edit).click();
      else name.dispatchEvent(new MouseEvent("dblclick", { detail: 2, bubbles: true }));
      await settle();
    });
    expect(tab().activeLayerId).toBe("title");
    expect(panel.querySelector("textarea")?.value).toBe("Привет");
  });

  async function startTypingTitle() {
    const stage = await mountStage();
    const { key, place, viewport } = stage;
    const rail = place.container.querySelector(".place-rail")!;
    await act(async () => { buttonNamed(rail, en.canvas.tool.text).click(); });
    await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", bubbles: true, cancelable: true,
    })); });
    const input = document.querySelector<HTMLTextAreaElement>("textarea[data-fabric]")!;
    expect(hasInlineText(key)).toBe(false);
    const changed = vi.fn();
    const unsubscribe = subscribeInlineText(changed);
    try {
      await act(async () => {
        input.value = "Весна";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(hasInlineText(key)).toBe(true);
      expect(changed).toHaveBeenCalled();
    } finally { unsubscribe(); }
    return { ...stage, input };
  }

  it.each(["focused", "blurred"])("flushes %s lettering before the generation snapshot", async state => {
    const { input, tab, key, save, merge } = await startTypingTitle();
    await act(async () => {
      if (state === "blurred") input.blur();
      expect(hasInlineText(key)).toBe(true);
      await flushInlineText(key);
      expect(tab().busy).toBe(false);
      expect(tab().saved).toBe(tab().generation);
      await useCanvas.getState().compositePixels(key);
    });
    expect(hasInlineText(key)).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(readText(tab().layers[0])?.text).toBe("Весна");
    expect(merge.mock.calls.at(-1)?.[0].stack).toEqual(tab().descriptor.stack);
    expect(tab().descriptor.stack).toHaveLength(2);
  });

  it("refuses a generation snapshot after a failed text save", async () => {
    const { key, save } = await startTypingTitle();
    save.mockRejectedValueOnce(canvasError("canvas_unsaved"));
    await act(async () => {
      await expect(flushInlineText(key)).rejects.toMatchObject({ code: "canvas_unsaved" });
    });
  });

  it("consumes Ctrl+Enter inside the inline editor before the global launch handler", async () => {
    const { input, key, save } = await startTypingTitle();
    const launch = vi.fn();
    window.addEventListener("keydown", launch);
    try {
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
        await flushInlineText(key);
      });
      expect(launch).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("keydown", launch); }
  });

  it("enters text from the keyboard in a narrow viewport and returns focus after Ctrl+Enter", async () => {
    const { place, viewport, tab, save } = await mountStage();
    Object.defineProperty(viewport, "clientWidth", { value: 375, configurable: true });
    await act(async () => { window.dispatchEvent(new Event("resize")); await settle(5); });
    await act(async () => { buttonNamed(place.container.querySelector(".place-rail")!, en.canvas.tool.text).click(); });
    expect(document.activeElement).toBe(viewport);
    const key = (target: HTMLElement, ctrlKey: boolean) => target.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true, cancelable: true, key: "Enter", code: "Enter", ctrlKey,
    }));
    await act(async () => { key(viewport, false); });
    const field = document.querySelector<HTMLTextAreaElement>("textarea[data-fabric]")!;
    expect(field.getAttribute("aria-label")).toBe(en.canvas.tool.text);
    expect(document.activeElement).toBe(field);
    await act(async () => {
      field.value = "A";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      key(field, true);
      await settle(32);
    });
    expect(document.activeElement).toBe(viewport);
    expect(save).toHaveBeenCalledTimes(1);
    expect(readText(tab().layers[0])?.text).toBe("A");
    await act(async () => { key(viewport, false); });
    const empty = document.querySelector<HTMLTextAreaElement>("textarea[data-fabric]")!;
    await act(async () => {
      empty.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(viewport);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("strokes the selection on a separate layer, including the composite, undo and redo", async () => {
    const { tab, key, save, place, merge } = await mountStage();
    const original = tab().descriptor.stack;
    const selection = { mask: png(), bounds: { x: 33, y: 22, width: 7, height: 8 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { tool: "rect", selection }); });
    const options = place.container.querySelector(".place-options")!;
    const input = options.querySelector<HTMLInputElement>(".cv-selection-stroke input")!;
    expect(input.getAttribute("aria-label")).toBe(en.canvas.cutout.strokeWidth);
    const change = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await change("0");
    expect(buttonNamed(options, en.canvas.cutout.stroke).disabled).toBe(true);
    await change("2");
    await act(async () => { buttonNamed(options, en.canvas.cutout.stroke).click(); await settle(40); });
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
      expect(tab().busy).toBe(false);
      expect(tab().selection).toBeNull();
    });
    const outline = tab().descriptor.stack[0];
    expect(outline).toMatchObject({ x: 33, y: 22, name: en.canvas.cutout.stroke, op: "svg:src-over" });
    expect(encodedSizes).toContainEqual({ width: 7, height: 8 });
    expect(tab().descriptor.stack.slice(1)).toEqual(original);
    const step = tab().head;
    await useCanvas.getState().compositePixels(key);
    expect(merge.mock.calls.at(-1)?.[0].stack[0]).toEqual(outline);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
    await act(async () => { await useCanvas.getState().checkout(key, step); });
    expect(tab().descriptor.stack).toEqual([outline, ...original]);
  });

  it("does not save an empty outline or replace a selection changed while encoding", async () => {
    const { tab, key, save, place } = await mountStage();
    const selection = { mask: png(), bounds: { x: 0, y: 0, width: 5, height: 5 }, areas: 1 };
    const options = place.container.querySelector(".place-options")!;
    await act(async () => { useCanvas.getState().changeView(key, { tool: "rect", selection }); });
    await act(async () => { buttonNamed(options, en.canvas.cutout.stroke).click(); await settle(30); });
    expect(tab().notice?.detail).toBe(en.canvasRegion.error.region_empty_selection);
    expect(tab().selection).toBe(selection);
    sampleByte = 255;
    let finish!: BlobCallback;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(callback => { finish = callback; });
    await act(async () => { useCanvas.getState().changeView(key, { selection: { ...selection, mask: png() } }); });
    await act(async () => { buttonNamed(options, en.canvas.cutout.stroke).click(); await settle(20); });
    await act(async () => {
      useCanvas.getState().changeView(key, { selection });
      finish(png());
      await settle(30);
    });
    expect(tab().notice?.code).toBe("canvas_stale_action");
    expect(tab().selection).toBe(selection);
    expect(save).not.toHaveBeenCalled();
  });

  it("recolors only the selection in one undoable action and preserves the original layers", async () => {
    const { tab, key, save, place } = await mountStage();
    const original = tab().descriptor.stack;
    const selection = { mask: png(), bounds: { x: 4, y: 5, width: 7, height: 8 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { selection }); });
    const options = place.container.querySelector(".place-options")!;
    await act(async () => { buttonNamed(options, en.canvas.cutout.recolour).click(); await settle(32); });
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
      expect(tab().selection).toBeNull();
      expect(tab().busy).toBe(false);
    });
    expect(tab().descriptor.stack[0]).toMatchObject({
      kind: "stack", children: [
        { x: 4, y: 5, op: "svg:src-over" },
        { x: 4, y: 5, op: "svg:dst-out" },
      ],
    });
    expect(tab().descriptor.stack.slice(1)).toEqual(original);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
  });

  it("scales by the corner directly, restores the source in place and saves a single undo step", async () => {
    const { tab, key, save, viewport } = await mountStage();
    const original = tab().descriptor.stack;
    const selection = { mask: png(), bounds: { x: 4, y: 5, width: 16, height: 12 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { selection, tool: "rect" }); });
    const request = vi.fn(async () => healedImage());
    vi.stubGlobal("fetch", request);
    const handle = viewport.querySelector<HTMLButtonElement>('[data-corner="nw"]')!;
    await act(async () => {
      pe(handle, "pointerdown", 34, 40);
      pe(handle, "pointermove", 42, 46);
      pe(handle, "pointercancel", 42, 46);
    });
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      pe(handle, "pointerdown", 34, 40);
      pe(handle, "pointermove", 42, 46);
      pe(handle, "pointerup", 42, 46);
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    });
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
      expect(tab().tool).toBe("move");
      expect(tab().busy).toBe(false);
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(BASE + "/vision/erase", expect.objectContaining({ method: "POST" }));
    expect(tab().descriptor.stack.slice(2)).toEqual(original);
    expect(encodedSizes).toContainEqual({ width: 8, height: 6 });
    expect(document.querySelector<HTMLInputElement>(".cv-fabric-field input[type=number]")?.value).toBe("50");
    expect(tab().descriptor.stack.slice(0, 2)).toMatchObject([
      { x: 12, y: 11, op: "svg:src-over" },
      { x: 4, y: 5, op: "svg:src-over", name: en.canvas.cutout.recovered },
    ]);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
  });

  it.each(["copy", "fillAction"] as const)("preserves the original under a %s and undoes both in one step", async action => {
    const { tab, key, save, place } = await mountStage();
    const original = tab().descriptor.stack;
    const selection = { mask: png(), bounds: { x: 3, y: 4, width: 12, height: 9 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { selection, tool: "rect" }); });
    await act(async () => {
      buttonNamed(place.container, en.canvas.cutout[action]).click();
      await settle(32);
    });
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
      expect(tab().busy).toBe(false);
    });
    const newLayers = action === "copy" ? 1 : 2;
    expect(tab().descriptor.stack.slice(newLayers)).toEqual(original);
    for (const layer of tab().descriptor.stack.slice(0, newLayers)) {
      expect(layer).toMatchObject({ x: 3, y: 4, op: "svg:src-over" });
    }
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
  });

  it.each(["offline", "changed selection"])("discards incomplete cutout recovery: %s", async reason => {
    const { tab, key, save, place } = await mountStage();
    const selection = { mask: png(), bounds: { x: 3, y: 4, width: 12, height: 9 }, areas: 1 };
    const original = tab().descriptor;
    sampleByte = 255;
    let reply!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>(resolve => { reply = resolve; }));
    vi.stubGlobal("fetch", request);
    await act(async () => { useCanvas.getState().changeView(key, { selection, tool: "rect" }); });
    await act(async () => {
      buttonNamed(place.container, en.canvas.cutout.action).click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    });
    const next = reason === "offline" ? selection : { ...selection, mask: png() };
    await act(async () => {
      if (next !== selection) useCanvas.getState().changeView(key, { selection: next });
      reply(reason === "offline" ? Response.json({ error: "vision_unavailable" }, { status: 503 }) : healedImage());
      await vi.waitFor(() => expect(tab().busy).toBe(false));
    });
    expect(tab().selection).toBe(next);
    expect(tab().descriptor).toBe(original);
    expect(save).not.toHaveBeenCalled();
    if (reason === "offline") {
      expect(tab().notice?.code).toBe("canvas_cutout_recovery");
      await act(async () => { place.container.querySelector<HTMLInputElement>("[data-cutout-recovery]")!.click(); });
      await act(async () => {
        buttonNamed(place.container, en.canvas.cutout.action).click();
        await settle(32);
      });
      await waitFor(() => expect(tab().descriptor.stack[1].op).toBe("svg:dst-out"));
      expect(request).toHaveBeenCalledTimes(1);
      expect(tab().notice).toBeNull();
    }
  });

  it("does not overwrite a later layer edit when a cutout finishes scaling", async () => {
    const { place, key, tab, save } = await mountStage();
    const selection = { mask: png(), bounds: { x: 3, y: 4, width: 12, height: 9 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { selection, tool: "rect" }); });
    await act(async () => {
      buttonNamed(place.container, en.canvas.cutout.copy).click();
      await settle(32);
    });
    await waitFor(() => expect(tab().tool).toBe("move"));
    const id = tab().layers[0].id;
    let finish!: BlobCallback;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(callback => { finish = callback; });
    const size = place.container.querySelector<HTMLInputElement>(".cv-fabric-field input[type=number]")!;
    await act(async () => {
      size.focus();
      size.value = "175";
      size.blur();
      await settle(5);
    });
    expect(finish).toBeTypeOf("function");
    await act(async () => {
      useCanvas.getState().patchLayer(key, id, { x: 9 });
      await useCanvas.getState().flush(key);
      finish(png());
      await settle(20);
    });
    expect(tab().layers[0].x).toBe(9);
    expect(tab().notice?.code).toBe("canvas_stale_action");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("rejects a stale cut without inserting a partially applied layer", async () => {
    const { tab, key, save } = await mountStage();
    const selection = { mask: png(), bounds: { x: 1, y: 1, width: 3, height: 4 }, areas: 1 };
    const { addCutout, changeView } = useCanvas.getState();
    const before = tab().descriptor;
    await act(async () => changeView(key, { selection }));
    expect(() => addCutout(key, {
      name: "Cut", backingName: "Fill", fill: true, backing: png(), png: png(), selection,
      generation: tab().generation + 1,
    })).toThrow();
    expect(tab().descriptor).toBe(before);
    expect(save).not.toHaveBeenCalled();
  });

  it("shows the lasso tool and creates a selection from a polygon gesture", async () => {
    const { place, viewport, tab } = await mountStage();
    let upper: HTMLCanvasElement | null = null;
    await waitFor(() => {
      upper = viewport.querySelector<HTMLCanvasElement>("canvas.upper-canvas");
      expect(upper).not.toBeNull();
    });
    const rail = place.container.querySelector(".place-rail")!;
    await act(async () => { buttonNamed(rail, en.canvas.tool.lasso).click(); await settle(5); });
    expect(tab().tool).toBe("lasso");
    hoisted.lasso.mockResolvedValueOnce({ mask: png(), bounds: { x: 2, y: 3, width: 10, height: 12 }, areas: 1 });
    await act(async () => {
      pe(upper!, "pointerdown", 35, 40);
      pe(document, "pointermove", 45, 40);
      pe(document, "pointermove", 45, 55);
      pe(document, "pointerup", 40, 58);
      await settle(15);
    });
    await waitFor(() => {
      expect(hoisted.lasso).toHaveBeenCalled();
      expect(tab().selection?.bounds).toEqual({ x: 2, y: 3, width: 10, height: 12 });
    });
  });
});
