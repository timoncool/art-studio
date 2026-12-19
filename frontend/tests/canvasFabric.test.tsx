import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readText } from "../src/components/canvas/adjust/adjustState";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import { useCanvasAnchors, type CanvasAnchors } from "../src/components/canvas/canvasAnchors";
import { useCanvasHost } from "../src/components/canvas/canvasSessionHost";
import type { CanvasNode, CanvasSelection, Descriptor, HashRef, MediaRef } from "../src/components/canvas/canvasTypes";
import { vision } from "../src/components/canvas/region/regionApi";
import { art } from "../src/lib/art";
import en from "../src/locales/en.json";

const png = () => new Blob(["mock PNG"], { type: "image/png" });
const docSize = { width: 40, height: 30 };
const hoisted = vi.hoisted(() => ({ rect: vi.fn(), lasso: vi.fn() }));
vi.mock("../src/components/canvas/tools/toolsInput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/components/canvas/tools/toolsInput")>();
  return { ...actual, rectSelection: hoisted.rect, lassoSelection: hoisted.lasso };
});
vi.mock("../src/components/canvas/region/RegionTools", () => ({ default: () => null }));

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
        if (prop === "measureText") return (text: string) => ({ width: text.length * 6 });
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

function service() {
  const record: { head: string; steps: { id: string; parent: string | null; timestamp: number; reason: string }[]; versions: Map<string, Descriptor> } = {
    head: "root",
    steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }],
    versions: new Map([["root", base]]),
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
  const merge = vi.fn(async () => png());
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

async function mountStage() {
  const { port, merge, store, save } = service();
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
  it("heals a detail in one stroke and restores the original stack in one undo", async () => {
    const { place, viewport, tab, key } = await mountStage();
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
    await waitFor(() => {
      expect(tab().layers[0].name).toBe(en.canvas.tool.heal);
      expect(tab().busy).toBe(false);
      expect(tab().saved).toBe(tab().generation);
    });
    expect(tab().descriptor.stack.slice(1)).toEqual(original);
    await act(async () => { await useCanvas.getState().undoEdit(key, tab().generation); });
    expect(tab().descriptor.stack).toEqual(original);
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

  it("scales by the corner directly, keeps the knockout in place and saves a single undo step", async () => {
    const { tab, key, save, viewport } = await mountStage();
    const original = tab().descriptor.stack;
    const selection = { mask: png(), bounds: { x: 4, y: 5, width: 16, height: 12 }, areas: 1 };
    sampleByte = 255;
    await act(async () => { useCanvas.getState().changeView(key, { selection, tool: "rect" }); });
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
      await settle(32);
    });
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
      expect(tab().tool).toBe("move");
      expect(tab().busy).toBe(false);
    });
    expect(encodedSizes).toContainEqual({ width: 8, height: 6 });
    expect(document.querySelector<HTMLInputElement>(".cv-fabric-field input[type=number]")?.value).toBe("50");
    expect(tab().descriptor.stack.slice(0, 2)).toMatchObject([
      { x: 12, y: 11, op: "svg:src-over" }, { x: 4, y: 5, op: "svg:dst-out" },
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
