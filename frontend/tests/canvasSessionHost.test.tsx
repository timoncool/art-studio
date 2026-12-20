import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import { useCanvasAnchors, type CanvasAnchors } from "../src/components/canvas/canvasAnchors";
import { useCanvasHost } from "../src/components/canvas/canvasSessionHost";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";
import { vision } from "../src/components/canvas/region/regionApi";
import { art } from "../src/lib/art";

const png = () => new Blob(["mock PNG"], { type: "image/png" });

const stored: StoredDocument = {
  pid: "project", id: "document", head: "root", active: "root", revision: 1,
  steps: [{ id: "root", parent: null, timestamp: 0, reason: "open" }], points: [],
  document: {
    width: 8, height: 6, merged: { hash: "merged" }, work_ids: ["source"],
    stack: [{ kind: "layer", name: "Base", x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: "base" } }],
    edit_metadata: { art_studio_canvas: { version: 1, source_work: "source", layers: [{ id: "base", kind: "raster", locked: false }] } },
  },
};

function mount() {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return { container, root };
}

/** The place that shows the picture: slot anchors, nothing of the editor's own. */
function Place({ owner }: { owner?: "stage" | "viewer" }) {
  const { anchors, viewportRef, railRef, optionsRef, panelRef, historyRef, historyActionsRef, resultsRef } = useCanvasAnchors();
  return (
    <div className="place">
      <div className="place-rail" ref={railRef} />
      <div className="place-options" ref={optionsRef} />
      <div className="place-panel" ref={panelRef} />
      <div className="place-history-actions" ref={historyActionsRef} />
      <div className="place-history" ref={historyRef} />
      <div className="place-results" ref={resultsRef} />
      <div className="place-viewport" ref={viewportRef} />
      {anchors && <CanvasSession anchors={anchors as CanvasAnchors} owner={owner} />}
    </div>
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 8, height: 6, close: vi.fn() })));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(documentApi, "media").mockResolvedValue(png());
  vi.spyOn(art, "models").mockResolvedValue([]);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "unavailable", points: false, text: false, background: false, depth: false });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const noop = () => undefined;
    return {
      canvas: this, globalAlpha: 1, globalCompositeOperation: "source-over", imageSmoothingQuality: "low", lineWidth: 1, strokeStyle: "",
      setTransform: noop, resetTransform: noop, clearRect: noop, save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop,
      strokeRect: noop, setLineDash: noop, drawImage: noop, fillRect: noop, putImageData: noop,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    } as unknown as CanvasRenderingContext2D;
  });
  const store = createCanvasStore({
    ...documentApi,
    discover: async () => new Set(documentTools),
    get: async () => stored,
  }, async () => png());
  await store.getState().openProject("project", "document");
  useCanvas.setState(store.getState(), true);
  store.subscribe((next) => useCanvas.setState(next, true));
});

afterEach(() => {
  useCanvasHost.setState({ viewer: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("canvas session in the place that shows the picture", () => {
  it("fills the boxes of the place and draws no editor screen of its own", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
    const place = mount();
    const workspace = mount();
    try {
      await act(async () => place.root.render(createElement(I18nextProvider, { i18n }, createElement(Place))));
      expect(place.container.querySelector('[role="tablist"]')).toBeNull();
      expect(place.container.querySelector(".cv-workspace")).toBeNull();
      expect(place.container.querySelector(".cv-tabs-bar")).toBeNull();
      expect(place.container.querySelector(".place-viewport .cv-viewport")).not.toBeNull();
      expect(place.container.querySelector(".place-rail .cv-rail")).not.toBeNull();
      expect(place.container.querySelector(".place-panel .cv-inspector")).not.toBeNull();
      expect(place.container.querySelector(".place-panel .cv-stack h2")).toBeNull();
      const panel = place.container.querySelector<HTMLElement>(".place-panel")!;
      const title = panel.querySelector<HTMLButtonElement>(".cv-layer-name")!;
      expect(title.querySelector("img")?.getAttribute("draggable")).toBe("false");
      expect(panel.querySelector(".cv-layer-rename")).toBeNull();
      expect(panel.querySelector<HTMLInputElement>('.cv-opacity input[type="range"]')?.value).toBe("100");
      await act(async () => { title.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true })); });
      const editor = panel.querySelector<HTMLInputElement>(".cv-layer-rename")!;
      expect(editor.value).toBe("Base");
      await act(async () => {
        editor.value = "Discarded";
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(title.textContent).toBe("Base");
      expect(document.activeElement).toBe(title);
      await act(async () => { panel.querySelector<HTMLButtonElement>(".cv-rename-trigger")!.click(); });
      await act(async () => {
        const field = panel.querySelector<HTMLInputElement>(".cv-layer-rename")!;
        field.value = "Layer A";
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(title.textContent).toBe("Layer A");
      expect(place.container.querySelector(".place-panel .cv-timeline")).toBeNull();
      expect(place.container.querySelector(".place-history .cv-timeline")).not.toBeNull();
      expect(place.container.querySelector(".place-history h2")).toBeNull();
      expect(place.container.querySelector(".place-history-actions button")).not.toBeNull();
      expect(place.container.querySelector(".place-options .cv-options")).not.toBeNull();
      expect(place.container.querySelector(".place-panel .cv-done")).toBeNull();
      await act(async () => workspace.root.render(createElement(I18nextProvider, { i18n }, createElement(CanvasSession))));
      expect(workspace.container.querySelector('[role="tablist"]')).not.toBeNull();
    } finally {
      await act(async () => { place.root.unmount(); workspace.root.unmount(); });
    }
  });

  it("leaves the editor of the stage while the viewer edits the same document", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
    const stage = mount();
    const viewer = mount();
    try {
      await act(async () => stage.root.render(createElement(I18nextProvider, { i18n }, createElement(Place))));
      expect(stage.container.querySelector(".cv-viewport")).not.toBeNull();
      await act(async () => viewer.root.render(createElement(I18nextProvider, { i18n }, createElement(Place, { owner: "viewer" }))));
      expect(useCanvasHost.getState().viewer).toBe(true);
      expect(stage.container.querySelector(".cv-viewport")).toBeNull();
      expect(viewer.container.querySelector(".cv-viewport")).not.toBeNull();
      await act(async () => viewer.root.unmount());
      expect(useCanvasHost.getState().viewer).toBe(false);
      expect(stage.container.querySelector(".cv-viewport")).not.toBeNull();
    } finally {
      await act(async () => { stage.root.unmount(); viewer.root.unmount(); });
    }
  });

  it("keeps the keys of the document inside the boxes of the place", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
    const place = mount();
    try {
      await act(async () => place.root.render(createElement(I18nextProvider, { i18n }, createElement(Place))));
      const viewport = place.container.querySelector<HTMLElement>(".place-viewport .cv-viewport")!;
      const outside = place.container.querySelector<HTMLElement>(".place-panel")!;
      const undo = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true });
      act(() => { viewport.dispatchEvent(undo); });
      expect(undo.defaultPrevented).toBe(false);
      // An unrelated pane with the same shortcut scope must not operate the editor.
      const other = document.body.appendChild(document.createElement("div"));
      other.dataset.keyArea = "canvas";
      try {
        const otherFit = new KeyboardEvent("keydown", { key: "0", code: "Digit0", ctrlKey: true, bubbles: true, cancelable: true });
        act(() => { other.dispatchEvent(otherFit); });
        expect(otherFit.defaultPrevented).toBe(false);
      } finally {
        other.remove();
      }
      const fit = new KeyboardEvent("keydown", { key: "0", code: "Digit0", ctrlKey: true, bubbles: true, cancelable: true });
      act(() => { outside.dispatchEvent(fit); });
      expect(fit.defaultPrevented).toBe(false);
    } finally {
      await act(async () => place.root.unmount());
    }
  });
});
