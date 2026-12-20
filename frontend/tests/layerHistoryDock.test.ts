import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { useCanvas } from "../src/components/canvas/canvasStore";
import type { Descriptor, HistoryStep } from "../src/components/canvas/canvasTypes";
import { vision } from "../src/components/canvas/region/regionApi";
import { art } from "../src/lib/art";
import en from "../src/locales/en.json";

vi.mock("../src/components/canvas/CanvasSurface", () => ({ default: () => null }));

const pid = "property-project";
const id = "property-document";
const reopenedRevision = 17;
const base: Descriptor = {
  width: 20, height: 18, merged: { hash: "merged" }, work_ids: ["source"],
  stack: ["Layer A", "Layer B"].map((name) => ({
    kind: "layer", name, visible: true, opacity: 1, x: 0, y: 0, op: "svg:src-over", png: { hash: name },
  })),
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(edit: { name?: string; opacity?: number } = {}) {
  const reopened = { ...base, stack: [{ ...base.stack[0], ...edit }, base.stack[1]] };
  const versions = new Map([["base", base], ["reopened", reopened]]);
  const steps: HistoryStep[] = [
    { id: "base", parent: null, timestamp: 1, reason: "open" },
    { id: "reopened", parent: "base", timestamp: 2, reason: "edit" },
  ];
  let head = "reopened";
  let revision = reopenedRevision;
  const get = vi.spyOn(documentApi, "get").mockImplementation(async (pid, id, step = head) => {
    const document = versions.get(step);
    if (!document) throw new Error(`Unexpected document step: ${step}`);
    return { pid, id, revision, head, active: step, steps: [...steps], points: [], document };
  });
  const checkout = vi.spyOn(documentApi, "checkout").mockImplementation(async (pid, id, step, expected) => {
    if (revision !== expected) throw canvasError("project_changed");
    head = step;
    return { pid, id, head, revision: ++revision };
  });
  let finishSave!: () => void;
  const pending = new Promise<void>((resolve) => { finishSave = resolve; });
  const save = vi.spyOn(documentApi, "save").mockImplementation(async (pid, id, change, expected) => {
    if (revision !== expected || change.baseStep !== head) throw canvasError("project_changed");
    await pending;
    if (revision !== expected || change.baseStep !== head) throw canvasError("project_changed");
    const parent = head;
    head = "saved";
    versions.set(head, change.document as Descriptor);
    steps.push({ id: head, parent, timestamp: 3, reason: change.reason });
    return { pid, id, head, revision: ++revision };
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(documentApi, "discover").mockResolvedValue(new Set(documentTools));
  vi.spyOn(art, "models").mockResolvedValue([]);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "fixture", points: true, text: false, background: false, depth: false });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const previous = useCanvas.getState();
  cleanup = async () => {
    finishSave();
    await act(async () => {
      const key = useCanvas.getState().active;
      if (key) await useCanvas.getState().flush(key);
      root.unmount();
    });
    useCanvas.setState(previous, true);
    container.remove();
  };
  await previous.openProject(pid, id);
  const key = useCanvas.getState().active!;
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(CanvasSession))));

  const select = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
  const button = (label: string) => [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  )!;
  const name = () => select<HTMLInputElement>('.cv-property-fields input:not([type="number"])');
  const opacity = () => select<HTMLInputElement>('.cv-property-fields input[type="number"]');
  const layerBButton = () => [...container.querySelectorAll<HTMLButtonElement>(".cv-layer-name")].find(
    (item) => item.textContent === "Layer B",
  )!;
  const tab = () => useCanvas.getState().tabs[key];
  const viewport = () => select(".cv-viewport");
  const press = (target: Element, key: string, options?: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  };
  const rename = (value: string) => act(async () => {
    const field = name();
    field.focus();
    field.value = value;
    press(field, "Enter");
  });
  return { container, select, button, name, opacity, layerBButton, tab, viewport, press, rename, get, checkout, save, finishSave,
    flush: () => useCanvas.getState().flush(key),
    changeOutside: () => { head = "base"; revision++; },
  };
}

it.each([{ name: "Renamed A" }, { opacity: 0.42 }])("undoes a reopened property edit: %j", async (edit) => {
  const { name, opacity, tab, viewport, press, get, checkout, save } = await mount(edit);
  expect(name().value).toBe(edit.name ?? "Layer A");
  expect(opacity().valueAsNumber).toBe(edit.opacity === undefined ? 100 : 42);
  await act(async () => {
    viewport().focus();
    expect(press(viewport(), "z", { ctrlKey: true, code: "KeyZ" }).defaultPrevented).toBe(true);
  });
  expect(checkout).toHaveBeenCalledExactlyOnceWith(pid, id, "base", reopenedRevision);
  expect(get).toHaveBeenLastCalledWith(pid, id, "base");
  expect(save).not.toHaveBeenCalled();
  expect(tab().descriptor.stack).toEqual(base.stack);
  expect(name().value).toBe("Layer A");
  expect(opacity().valueAsNumber).toBe(100);
});

it("keeps the deferred edit on layer A after layer B is selected", async () => {
  const { layerBButton, name, opacity, tab, rename, save, finishSave, flush } = await mount();
  const [layerA, layerB] = tab().layers;
  await rename("Saved A");
  expect(save).toHaveBeenCalledExactlyOnceWith(pid, id, expect.objectContaining({
    baseStep: "reopened", reason: "edit", document: expect.objectContaining({
      stack: [{ ...base.stack[0], name: "Saved A" }, base.stack[1]],
      edit_metadata: { art_studio_canvas: expect.objectContaining({
        layers: [expect.objectContaining({ id: layerA.id }), expect.objectContaining({ id: layerB.id })],
      }) },
    }),
  }), reopenedRevision);
  expect(tab().saving).toBe(true);
  await act(async () => layerBButton().click());
  expect(name().value).toBe("Layer B");
  await act(async () => {
    finishSave();
    expect(await flush()).toBe(true);
  });
  expect(tab().head).toBe("saved");
  expect(tab().activeLayerId).toBe(layerB.id);
  expect(name().value).toBe("Layer B");
  expect(opacity().valueAsNumber).toBe(100);
  expect(tab().layers.map(({ id, name }) => ({ id, name }))).toEqual([
    { id: layerA.id, name: "Saved A" }, { id: layerB.id, name: "Layer B" },
  ]);
});

it("keeps the local edit and conflict when the save revision is stale", async () => {
  const { button, layerBButton, select, name, tab, rename, save, checkout, changeOutside, viewport, press, flush } = await mount();
  changeOutside();
  await rename("Unsaved A");
  await act(async () => { expect(await flush()).toBe(false); });
  const edited = tab();
  expect(edited.problem?.code).toBe("project_changed");
  expect(select('[role="alert"]').textContent).toContain("The saved document changed (project_changed)");
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => {
    viewport().focus();
    expect(press(viewport(), "z", { ctrlKey: true, code: "KeyZ" }).defaultPrevented).toBe(false);
    button("Close without saving").click();
  });
  expect(select('[role="group"][aria-label="Discard unsaved changes and close this document?"]')).not.toBeNull();
  await act(async () => {
    viewport().click();
    layerBButton().click();
  });
  expect(name().value).toBe("Layer B");
  expect(tab().head).toBe("reopened");
  expect(tab().incarnation).toBe(edited.incarnation);
  expect(tab().descriptor).toBe(edited.descriptor);
  expect(tab().layers[0].name).toBe("Unsaved A");
  expect(tab().generation).toBeGreaterThan(tab().saved);
  expect(select('[role="alert"]').textContent).toContain("The saved document changed (project_changed)");
  expect(checkout).not.toHaveBeenCalled();
});

it("renders one property dock before the tool options and leaves Smart Select and Clear keyboard reachable", async () => {
  const { container, select, button, viewport, press, tab } = await mount();
  const fields = select(".cv-options .cv-property-fields");
  const options = select('[data-canvas-slot="options"]');
  expect(fields.compareDocumentPosition(options) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelectorAll(".cv-property-fields input, .cv-property-fields select")).toHaveLength(3);
  expect(select('.cv-inspector [data-canvas-slot="properties"]')).not.toBeNull();
  expect(select('.cv-inspector section[aria-label="History"]')).not.toBeNull();
  expect(button("Undo").closest(".cv-options")).not.toBeNull();
  const smart = button(en.canvasRegion.smart);
  const frame = button(en.canvasRegion.frame);
  const regionTools = select('.cv-rail .region-rail[role="group"]');
  for (const tool of [smart, frame]) {
    expect(tool.parentElement).toBe(regionTools);
    expect(tool.classList.contains("region-icon")).toBe(false);
    expect(tool.querySelector("svg")?.getAttribute("width")).toBe("17");
    expect(tool.getAttribute("aria-pressed")).toBe("false");
  }
  smart.focus();
  expect(document.activeElement).toBe(smart);
  await act(async () => { expect(press(smart, "s", { code: "KeyS" }).defaultPrevented).toBe(true); });
  expect(tab().tool).toBe("smart");
  expect(button(en.canvasRegion.smart).getAttribute("aria-pressed")).toBe("true");
  expect(button(en.canvasRegion.frame).getAttribute("aria-pressed")).toBe("false");
  await act(async () => button("Mask from layer").click());
  const clear = button("Clear layer mask");
  clear.focus();
  expect(document.activeElement).toBe(clear);
  await act(async () => { expect(press(clear, "Escape", { code: "Escape" }).defaultPrevented).toBe(true); });
  expect(button("Clear layer mask")).toBeUndefined();
  viewport().focus();
  expect(document.activeElement).toBe(viewport());
});
