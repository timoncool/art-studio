import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import CanvasWorkspace from "../src/components/canvas/CanvasWorkspace";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import type { Descriptor, HistoryStep, StoredDocument } from "../src/components/canvas/canvasTypes";
import { vision } from "../src/components/canvas/region/regionApi";
import { art } from "../src/lib/art";
import { setPaletteOpen, setRecording } from "../src/lib/keyStore";

vi.mock("../src/components/canvas/CanvasSurface", () => ({ default: () => null }));

const pid = "project";
const id = "history";
const point: HistoryStep = { id: "recovery", parent: "step-3", timestamp: 14, reason: "edit", name: "clear" };
const strokePng = new Blob(["stroke PNG"], { type: "image/png" });
const descriptor: Descriptor = {
  width: 20, height: 18, merged: { hash: "merged" }, work_ids: [],
  stack: [{ kind: "layer", name: "Original", visible: true, opacity: 1, x: 0, y: 0, op: "svg:src-over", png: { hash: "original" } }],
};

function seededService(last: number) {
  let revision = 1;
  const steps: HistoryStep[] = Array.from({ length: 64 }, (_, index) => {
    const number = last - 63 + index;
    return {
      id: `step-${number}`, parent: number === 1 ? null : `step-${number - 1}`,
      timestamp: number + 10, reason: number === 1 ? "open" : number === 4 ? "clear" : "edit", thumbnail: { hash: `preview-${number}` },
    };
  });
  const versions = new Map([...steps, point].map(({ id }) => [id, descriptor]));
  const records = new Map([
    [id, { head: `step-${last}`, steps, points: [point], versions }],
    ["other", { head: "other-root", steps: [{ id: "other-root", parent: null, timestamp: 1, reason: "open" }],
      points: [], versions: new Map([["other-root", descriptor]]) }],
  ]);
  const port = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    upload: vi.fn<typeof documentApi.upload>(async () => ({ hash: "stroke" })),
    get: vi.fn(async (pid, id, step): Promise<StoredDocument> => {
      const record = records.get(id)!;
      const active = step ?? record.head;
      return { pid, id, revision, head: record.head, active, steps: [...record.steps], points: [...record.points],
        document: record.versions.get(active)! };
    }),
    checkout: vi.fn(async (pid, id, step, expected) => {
      if (expected !== revision) throw canvasError("project_changed");
      const record = records.get(id)!;
      if (!record.versions.has(step)) throw canvasError("document_superseded");
      record.head = step;
      return { pid, id, head: step, revision: ++revision };
    }),
    save: vi.fn<typeof documentApi.save>(async (pid, id, change, expected) => {
      const record = records.get(id)!;
      if (expected !== revision || change.baseStep !== record.head) throw canvasError("project_changed");
      const head = "branch";
      record.steps.push({ id: head, parent: record.head, timestamp: last + 11, reason: change.reason });
      const evicted = record.steps.shift()!;
      record.versions.delete(evicted.id);
      record.head = head;
      record.versions.set(head, change.document as Descriptor);
      return { pid, id, head, revision: ++revision };
    }),
  } satisfies typeof documentApi;
  return {
    port,
    store: createCanvasStore(port, async () => strokePng),
    changeOutside: () => { records.get(id)!.head = "step-4"; revision++; },
  };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  setPaletteOpen(false);
  setRecording(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(last = 64) {
  const { store, port, changeOutside } = seededService(last);
  const editor = store.getState();
  await editor.openProject(pid, id);
  const key = store.getState().active!;
  const tab = () => store.getState().tabs[key];
  const change = (patch: Partial<CanvasTab>) => store.setState(({ tabs }) => ({ tabs: { ...tabs, [key]: { ...tab(), ...patch } } }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(art, "models").mockResolvedValue([]);
  vi.spyOn(vision, "status").mockResolvedValue({ backend: "unavailable", points: false, text: false, background: false, depth: false });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: { canvas: {
    history: "History", undo: "Undo", redo: "Redo", branches: "Branches", recovery: "Recovery points",
    historyStep: "{{reason}} {{date}}", historyState: { ancestor: "Ancestor", undone: "Undone" },
    reason: { open: "Open", edit: "Edit", clear: "Clear" },
  } } } } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const previous = useCanvas.getState();
  useCanvas.setState(store.getState(), true);
  const stop = store.subscribe((next) => useCanvas.setState(next, true));
  cleanup = async () => {
    await act(async () => root.unmount());
    stop();
    useCanvas.setState(previous, true);
    container.remove();
  };
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(CanvasWorkspace))));
  const select = <T extends Element>(selector: string) => container.querySelector<T>(selector)!;
  const history = 'section[aria-label="History"]';
  const rows = () => [...container.querySelectorAll<HTMLElement>(`${history} > ul > li`)];
  const row = (id: string) => select<HTMLElement>(`${history} > ul > li[data-step-id="${id}"]`);
  const button = (name: string) => select<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const dispatch = (target = select(".cv-viewport"), options?: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  };
  const keydown = async (options?: KeyboardEventInit, target?: Element) => {
    let event!: KeyboardEvent;
    await act(async () => { event = dispatch(target, options); });
    return event;
  };
  return { editor, store, port, key, tab, change, changeOutside, select, rows, row, button, dispatch, keydown };
}

describe("retained canvas history", () => {
  it.each([64, 65])("reopens the retained history at step %i and marks a new branch without relabeling recovery points", async (last) => {
    const { editor, port, key, tab, select, rows, row, button, keydown } = await mount(last);
    const ids = Array.from({ length: 64 }, (_, index) => `step-${last - index}`);
    const recovery = () => select<HTMLElement>('.cv-history-subset [data-step-id="recovery"]');
    const pointText = recovery().textContent;
    expect(rows().map((row) => row.dataset.stepId)).toEqual(ids);
    expect(row(ids[0]).querySelector('[aria-current="step"]')).not.toBeNull();
    expect(row(ids[63]).dataset.historyState).toBe("ancestor");
    expect(row(ids[63]).textContent).toContain("Ancestor");
    expect(recovery().dataset.historyState).toBeUndefined();

    expect((await keydown()).defaultPrevented).toBe(true);
    expect(port.checkout).toHaveBeenLastCalledWith(pid, id, ids[1], 1);
    expect(tab().head).toBe(ids[1]);
    expect((await keydown({ shiftKey: true })).defaultPrevented).toBe(true);
    expect(tab().head).toBe(ids[0]);
    await act(async () => row(ids[63]).querySelector("button")!.click());
    expect(button("Undo").disabled).toBe(true);
    expect((await keydown()).defaultPrevented).toBe(false);
    expect(port.checkout).toHaveBeenCalledTimes(3);

    await act(async () => row("step-3").querySelector("button")!.click());
    expect(tab().head).toBe("step-3");
    expect(row("step-4").textContent).toContain("Undone");
    await act(async () => {
      editor.patchLayer(key, tab().layers[0].id, { name: "New branch" });
      expect(await editor.flush(key)).toBe(true);
    });
    expect(tab().head).toBe("branch");
    expect(rows().map((row) => row.dataset.stepId)).toEqual(["branch", ...ids.slice(0, -1)]);
    expect(row("branch").querySelector('[aria-current="step"]')).not.toBeNull();
    expect(row("step-3").dataset.historyState).toBe("ancestor");
    expect(row("step-4").dataset.historyState).toBe("undone");
    expect(tab().history.points).toEqual([point]);
    expect(recovery().textContent).toBe(pointText);

    await act(async () => button("Undo").click());
    expect(tab().head).toBe("step-3");
    expect(button("Redo").disabled).toBe(true);
    const checkoutCount = port.checkout.mock.calls.length;
    expect((await keydown({ shiftKey: true })).defaultPrevented).toBe(false);
    expect(port.checkout).toHaveBeenCalledTimes(checkoutCount);
    const branchList = select(".cv-history-subset");
    expect(branchList.textContent).toContain("Branches");
    expect([...branchList.querySelectorAll("li")].map((item) => item.dataset.stepId)).toEqual(["branch", "step-4"]);
    await act(async () => branchList.querySelector<HTMLButtonElement>('[data-step-id="step-4"] button')!.click());
    expect(tab().head).toBe("step-4");
    expect(row("branch").dataset.historyState).toBe("undone");
  });

  it("restores a recovery point, saves a stroke there, and undoes and redoes the saved branch", async () => {
    const { editor, port, key, tab, select, row, button, keydown } = await mount();
    const recovery = () => select<HTMLButtonElement>('.cv-history-subset [data-step-id="recovery"] > button');
    await act(async () => recovery().click());
    expect(port.checkout).toHaveBeenLastCalledWith(pid, id, point.id, 1);
    expect(tab().head).toBe(point.id);
    expect(recovery().getAttribute("aria-current")).toBe("step");
    expect(row("step-3").dataset.historyState).toBe("ancestor");
    expect(row("step-4").dataset.historyState).toBe("undone");

    const raster = { toBlob: (callback: BlobCallback) => callback(strokePng) } as HTMLCanvasElement;
    await act(async () => {
      const { incarnation, generation } = tab();
      editor.releaseStroke(key, incarnation, { id: null, x: 0, y: 0, generation, name: "Stroke", raster });
      expect(await editor.flush(key)).toBe(true);
    });

    expect(port.upload).toHaveBeenCalledWith(strokePng);
    expect(port.save).toHaveBeenCalledWith(pid, id, expect.objectContaining({ baseStep: point.id, reason: "edit" }), 2);
    expect(tab().head).toBe("branch");
    expect(tab().history.steps.at(-1)).toMatchObject({ id: "branch", parent: point.id });
    expect(tab().layers.map((layer) => layer.kind)).toContain("stroke");
    expect(row("step-3").dataset.historyState).toBe("ancestor");
    expect(row("step-4").dataset.historyState).toBe("undone");

    expect(button("Undo").disabled).toBe(false);
    expect((await keydown()).defaultPrevented).toBe(true);
    expect(port.checkout).toHaveBeenLastCalledWith(pid, id, point.id, 3);
    expect(tab().head).toBe(point.id);
    expect(tab().layers.map((layer) => layer.kind)).not.toContain("stroke");
    expect(row("branch").dataset.historyState).toBe("undone");

    expect(button("Redo").disabled).toBe(false);
    await act(async () => button("Redo").click());
    expect(port.checkout).toHaveBeenLastCalledWith(pid, id, "branch", 4);
    expect(tab().head).toBe("branch");
    expect(tab().layers.map((layer) => layer.kind)).toContain("stroke");
    expect(tab().history.points).toEqual([point]);
  });

  it("uses live eligibility for shortcuts and buttons without replacing unsaved edits", async () => {
    const { editor, port, key, tab, change, button, dispatch } = await mount();
    const original = tab();
    const undo = button("Undo");
    for (const blocked of [{ transitioning: true }, { busy: true }, { painting: true }, { saving: true }]) {
      await act(async () => {
        change(blocked);
        expect(dispatch().defaultPrevented).toBe(false);
        undo.click();
      });
      expect(button("Undo").disabled).toBe(true);
      await act(async () => change(original));
    }
    port.save.mockRejectedValueOnce(canvasError("save_failed"));
    await act(async () => {
      editor.patchLayer(key, tab().layers[0].id, { name: "Unsaved name" });
      expect(dispatch().defaultPrevented).toBe(false);
      undo.click();
      expect(await editor.flush(key)).toBe(false);
    });
    expect(port.checkout).not.toHaveBeenCalled();
    expect(tab().head).toBe(original.head);
    expect(tab().layers[0].name).toBe("Unsaved name");
    expect(tab().generation).toBeGreaterThan(tab().saved);
  });

  it("keeps history keys out of editable targets, other scopes, and a tab that just lost focus", async () => {
    const { editor, store, port, key, tab, select, dispatch, keydown } = await mount();
    const viewport = select(".cv-viewport");
    const nested = document.createElement("div");
    nested.dataset.keyArea = "library";
    viewport.append(nested);
    for (const target of [select(".cv-property-fields input"), select(".cv-property-fields select"), nested]) {
      expect((await keydown(undefined, target)).defaultPrevented).toBe(false);
      expect((await keydown({ shiftKey: true }, target)).defaultPrevented).toBe(false);
    }
    const editable = document.createElement("span");
    nested.removeAttribute("data-key-area");
    nested.contentEditable = "true";
    nested.append(editable);
    expect((await keydown(undefined, editable)).defaultPrevented).toBe(false);
    expect((await keydown({ isComposing: true })).defaultPrevented).toBe(false);
    expect((await keydown({ repeat: true })).defaultPrevented).toBe(false);
    viewport.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    await keydown();
    setPaletteOpen(true);
    expect((await keydown()).defaultPrevented).toBe(false);
    setPaletteOpen(false);
    setRecording(true);
    expect((await keydown()).defaultPrevented).toBe(false);
    setRecording(false);

    await act(async () => editor.openProject(pid, "other"));
    const other = store.getState().active!;
    await act(async () => editor.focus(key));
    const oldViewport = select(".cv-viewport");
    await act(async () => {
      editor.focus(other);
      expect(dispatch(oldViewport).defaultPrevented).toBe(false);
    });
    expect(port.checkout).not.toHaveBeenCalled();
    expect(tab().head).toBe("step-64");
    expect(store.getState().tabs[other].head).toBe("other-root");
  });

  it("does not change the local head on a thumbnail error, checkout rejection, or revision conflict", async () => {
    const { port, tab, row, button, changeOutside, keydown } = await mount();
    const original = tab();
    await act(async () => row("step-63").querySelector("img")!.dispatchEvent(new Event("error")));
    expect(tab().notice?.detail).toBe("canvas.thumbnailFailed");
    expect(port.checkout).not.toHaveBeenCalled();
    expect(tab().head).toBe(original.head);

    port.checkout.mockRejectedValueOnce(canvasError("checkout_failed"));
    expect((await keydown()).defaultPrevented).toBe(true);
    expect(tab().notice?.code).toBe("checkout_failed");
    expect(tab().head).toBe(original.head);
    expect(tab().descriptor).toBe(original.descriptor);
    changeOutside();
    await act(async () => button("Undo").click());
    expect(port.checkout).toHaveBeenCalledTimes(2);
    expect(tab().problem?.code).toBe("project_changed");
    expect(tab().head).toBe(original.head);
    expect(tab().descriptor).toBe(original.descriptor);
    expect((await keydown()).defaultPrevented).toBe(false);
    expect(port.checkout).toHaveBeenCalledTimes(2);
  });
});
