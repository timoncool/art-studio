import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CanvasLayers from "../src/components/canvas/CanvasLayers";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";

const stored: StoredDocument = {
  pid: "project", id: "canvas", head: "fork", active: "fork", revision: 1,
  document: { width: 20, height: 18, merged: { hash: "merged" }, work_ids: [], stack: [] },
  steps: [
    { id: "root", parent: null, timestamp: 3, reason: "open" },
    { id: "fork", parent: "root", timestamp: 3, reason: "edit" },
    { id: "left", parent: "fork", timestamp: 3, reason: "edit" },
    { id: "right", parent: "fork", timestamp: 3, reason: "clear" },
  ],
  points: [
    { id: "recovery", parent: "fork", timestamp: 3, reason: "edit", name: "clear" },
    { id: "beforeDiscard", parent: "left", timestamp: 4, reason: "edit", name: "discard" },
  ],
};

describe("canvas history presentation", () => {
  let container: HTMLDivElement;
  let root: Root;
  const checkout = vi.fn(async () => {});
  const previous = useCanvas.getState();

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    checkout.mockClear();
    const store = createCanvasStore({
      ...documentApi,
      discover: async () => new Set(documentTools),
      open: async () => stored,
      get: async () => stored,
    });
    await store.getState().openWork("work", stored.pid);
    const state = store.getState();
    if (!state.active) throw new Error("Test canvas did not open");
    const tab = state.tabs[state.active];
    useCanvas.setState({ tabs: state.tabs, active: state.active, checkout });

    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: { canvas: {
      history: "History", branches: "Branches", recovery: "Recovery",
      historyStep: "{{reason}} · {{date}}",
      historyState: { ancestor: "Ancestor", undone: "Undone" },
      reason: { open: "Open", edit: "Edit", clear: "Clear canvas", discard: "Discard changes" },
    } } } } });
    await act(async () => root.render(createElement(I18nextProvider, { i18n },
      createElement(CanvasLayers, { tab, properties: () => {} }))));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useCanvas.setState(previous, true);
    vi.unstubAllGlobals();
  });

  it("italicizes only the text span for off-ancestry steps in the history list and branch choices", async () => {
    const history = container.querySelector('section[aria-label="History"]')!;
    for (const id of ["left", "right"]) {
      const main = history.querySelector<HTMLButtonElement>(`:scope > ul > [data-step-id="${id}"] > button`)!;
      const branch = history.querySelector<HTMLButtonElement>(`.cv-history-subset [data-step-id="${id}"] > button`)!;
      for (const button of [main, branch]) {
        expect(button.classList.contains("italic")).toBe(false);
        expect(button.querySelector(":scope > span")?.classList.contains("italic")).toBe(true);
        expect(button.querySelector("small")?.textContent).toBe("Undone");
        expect(button.hasAttribute("aria-current")).toBe(false);
      }
      await act(async () => branch.click());
    }
    expect(checkout.mock.calls).toEqual([
      [useCanvas.getState().active, "left"], [useCanvas.getState().active, "right"],
    ]);
  });

  it("does not italicize ancestors, the current step or state-less recovery rows", () => {
    const history = container.querySelector('section[aria-label="History"]')!;
    const ancestor = history.querySelector('[data-step-id="root"] > button')!;
    const current = history.querySelector('[data-step-id="fork"] > button')!;
    const recovery = history.querySelector('.cv-history-subset [data-step-id="recovery"] > button')!;
    for (const button of [ancestor, current, recovery]) {
      expect(button.querySelector(":scope > span")?.classList.contains("italic")).toBe(false);
    }
    expect(ancestor.querySelector("small")?.textContent).toBe("Ancestor");
    expect(current.getAttribute("aria-current")).toBe("step");
    expect(current.querySelector("small")).toBeNull();
    expect(recovery.parentElement?.hasAttribute("data-history-state")).toBe(false);
    expect(recovery.querySelector("small")).toBeNull();
  });

  it("labels the recovery action in its separate group without changing the snapshot reason", () => {
    const history = container.querySelector('section[aria-label="History"]')!;
    for (const [id, label] of [["recovery", "Clear canvas"], ["beforeDiscard", "Discard changes"]]) {
      const recovery = history.querySelector(`.cv-history-subset [data-step-id="${id}"]`)!;
      expect(recovery.closest(".cv-history-subset")?.querySelector("b")?.textContent).toBe("Recovery");
      expect(recovery.textContent).toContain(`${label} · `);
      expect(history.querySelector(`:scope > ul > [data-step-id="${id}"]`)).toBeNull();
    }
    const { active, tabs } = useCanvas.getState();
    expect(tabs[active!].history.points.map(({ reason }) => reason)).toEqual(["edit", "edit"]);
  });
});
