import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CanvasSession from "../src/components/canvas/CanvasSession";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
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
  it("keeps the document strip only in the standalone workspace", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
    const tabs = mount();
    const embedded = mount();
    try {
      await act(async () => tabs.root.render(createElement(I18nextProvider, { i18n }, createElement(CanvasSession))));
      expect(tabs.container.querySelector('[role="tablist"]')).not.toBeNull();
      await act(async () => embedded.root.render(createElement(I18nextProvider, { i18n },
        createElement(CanvasSession, { mode: "embedded", onExit: () => undefined }))));
      expect(embedded.container.querySelector('[role="tablist"]')).toBeNull();
      expect(embedded.container.querySelector(".cv-editor")).not.toBeNull();
      expect([...embedded.container.querySelectorAll(".cv-tabs-bar button")].map((button) => button.textContent))
        .toContain("canvas.closeEditor");
    } finally {
      await act(async () => { tabs.root.unmount(); embedded.root.unmount(); });
    }
  });

  it("leaves the editor of the stage while the viewer edits the same document", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
    const stage = mount();
    const viewer = mount();
    try {
      await act(async () => stage.root.render(createElement(I18nextProvider, { i18n }, createElement(CanvasSession, { mode: "embedded" }))));
      expect(stage.container.querySelector(".cv-editor")).not.toBeNull();
      await act(async () => viewer.root.render(createElement(I18nextProvider, { i18n },
        createElement(CanvasSession, { mode: "embedded", owner: "viewer" }))));
      expect(useCanvasHost.getState().viewer).toBe(true);
      expect(stage.container.querySelector(".cv-editor")).toBeNull();
      expect(viewer.container.querySelector(".cv-editor")).not.toBeNull();
      await act(async () => viewer.root.unmount());
      expect(useCanvasHost.getState().viewer).toBe(false);
      expect(stage.container.querySelector(".cv-editor")).not.toBeNull();
    } finally {
      await act(async () => { stage.root.unmount(); viewer.root.unmount(); });
    }
  });
});
