import { documentTools } from "../src/components/canvas/canvasApi";
import { resolveSnapshotDrag, SNAPSHOT_DRAG } from "../src/components/assistant/imageDrag";
import { UI_SCALE_EVENT } from "../src/lib/uiScale";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import CreateScreen from "../src/components/create/CreateScreen";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { useProjects } from "../src/components/projects/projectStore";
import { useGrids } from "../src/components/create/grid/gridsStore";
import { art } from "../src/lib/art";
import { currentOverrides, restoreKeyOverrides } from "../src/lib/keyStore";
import en from "../src/locales/en.json";

vi.mock("../src/components/canvas/CanvasSession", () => ({
  default: () => <div data-key-area="canvas" data-test-canvas tabIndex={0} />,
}));
vi.mock("../src/components/create/Lineage", () => ({ default: () => null }));
vi.mock("../src/lib/useSetupStatus", () => ({
  useSetupStatus: () => ({ status: null, error: null, reload: vi.fn(), downloading: false }),
}));

const work = "completed-work";
const task: TaskView = {
  id: "selected-task", prompt: "A lighthouse", model: "fixture", operation: "create",
  units: [{
    index: 0, jobId: "completed-job", seed: 1, status: "done", position: null, stage: null,
    step: 20, steps: 20, pct: 100, frame: 0, work, size: { width: 1024, height: 1024 }, error: null, refusal: {},
  }],
};
const documentKey = "canvas-document";
const previousOverrides = currentOverrides();
const previousCanvas = useCanvas.getState();
const previousCreate = useCreate.getState();
const previousFeed = useFeed.getState();
const previousGrids = useGrids.getState();
const i18n = createInstance();
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useCanvas.setState({
    active: documentKey, opening: false,
    tabs: { [documentKey]: { key: documentKey, incarnation: "document-instance", doc: { sourceWork: work, pid: "source" } } as CanvasTab },
  });
  useCreate.setState({ tasks: [task], activeTask: task.id, activeUnit: 0, loaded: true, load: async () => {} });
  useFeed.setState({ flush: async () => {} });
  useGrids.setState({ shown: null, load: async () => {} });
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<I18nextProvider i18n={i18n}><CreateScreen /></I18nextProvider>));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  restoreKeyOverrides(previousOverrides);
  useCanvas.setState(previousCanvas, true);
  useCreate.setState(previousCreate, true);
  useFeed.setState(previousFeed, true);
  useGrids.setState(previousGrids, true);
  vi.unstubAllGlobals();
});

function pressKey(target: Element, init?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

/** The editor docked beside the picture; it is gone whenever the picture is shown on its own. */
const canvas = () => host.querySelector<HTMLElement>("[data-test-canvas]");
const picture = () => host.querySelector(".cr-picture-open img");
const stage = () => host.querySelector(".cr-stage .cr-hero");
const panel = () => host.querySelector(".cr-hud-tools");

it("keeps the saved picture's hover actions above the editor without a chat shortcut", async () => {
  const mark = vi.fn(async () => {});
  const save = vi.fn(async () => {});
  act(() => { useCreate.setState({ mark }); useFeed.setState({ saveWorks: save }); });
  const tools = host.querySelector(".cr-edit-surface .cr-hover-tools")!;
  expect(host.querySelectorAll(".cr-stage .cr-hover-tools")).toHaveLength(1);
  const buttons = [...tools.querySelectorAll("button")];
  expect(buttons.map(button => button.title)).toEqual([
    i18n.t("viewer.open"), i18n.t("create.cell.download"), i18n.t("libraryReview.disliked"),
    i18n.t("libraryReview.kept"), i18n.t("libraryReview.favorite"),
  ]);
  await act(async () => buttons.slice(1).forEach(button => button.click()));
  expect(save).toHaveBeenCalledWith([work]);
  expect(mark.mock.calls).toEqual([[work, "disliked"], [work, "kept"], [work, "favorite"]]);
  act(() => buttons[0].click());
  expect(useCreate.getState().viewing).toBe(work);
});

it("opens the picture menu on portalled pixels in brush mode, but not in a text field", () => {
  const tab = useCanvas.getState().tabs[documentKey];
  act(() => useCanvas.setState({ tabs: { [documentKey]: { ...tab, tool: "brush" } } }));
  const surface = host.querySelector(".cr-edit-surface")!;
  const pixels = surface.appendChild(document.createElement("canvas"));
  const input = surface.appendChild(document.createElement("textarea"));
  const right = (node: Element) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 91, clientY: 82 });
    act(() => { node.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect(right(input)).toBe(false);
  expect(right(pixels)).toBe(true);
  expect(useFeed.getState().context?.work).toBe(work);
  expect(host.querySelector(".cr-context")?.textContent).toContain(i18n.t("create.feed.menu.open"));
  expect(useCanvas.getState().tabs[documentKey].tool).toBe("brush");
});

it("drags visible layers on demand and refuses a stale composite without switching tools", async () => {
  const initial = useCanvas.getState().tabs[documentKey];
  const png = new Blob(["visible"], { type: "image/png" });
  const compositePixels = vi.fn(async () => png);
  const tab: CanvasTab = { ...initial, generation: 1, tool: "brush", previews: new Map() };
  act(() => useCanvas.setState({ tabs: { [documentKey]: tab }, compositePixels }));
  const drag = () => {
    const button = host.querySelector<HTMLButtonElement>(".cr-edit-surface .cr-open-result")!;
    // happy-dom does not reflect the enumerated draggable attribute on HTMLElement.
    expect(button.getAttribute("draggable")).toBe("true");
    const data = new Map<string, string>();
    const event = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { setData: (key: string, value: string) => data.set(key, value) } });
    act(() => { button.dispatchEvent(event); });
    expect(data.has(SNAPSHOT_DRAG)).toBe(true);
    return data.get(SNAPSHOT_DRAG)!;
  };
  const token = drag();
  expect(compositePixels).not.toHaveBeenCalled();
  await expect(resolveSnapshotDrag(token)).resolves.toBe(png);
  expect(useCanvas.getState().tabs[documentKey].tool).toBe("brush");
  const stale = drag();
  act(() => useCanvas.setState({ tabs: { [documentKey]: { ...tab, generation: 2 } } }));
  await expect(resolveSnapshotDrag(stale)).rejects.toThrow();
  expect(compositePixels).toHaveBeenCalledExactlyOnceWith(documentKey);
});

it("edits on the picture of the stage and puts the editor away to look at the result", () => {
  const mounted = canvas()!;
  mounted.focus();
  expect(panel()).not.toBeNull();
  expect(stage()).not.toBeNull();
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
  expect(pressKey(mounted)).toBe(true);
  expect(canvas()).toBeNull();
  expect(panel()).toBeNull();
  expect(stage()).not.toBeNull();
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
  expect(pressKey(document.body, { repeat: true })).toBe(false);
  expect(canvas()).toBeNull();
  expect(pressKey(document.body)).toBe(true);
  expect(canvas()).not.toBeNull();
  expect(panel()).not.toBeNull();
  expect(useCanvas.getState().active).toBe(documentKey);
  expect(useCreate.getState()).toMatchObject({ activeTask: task.id, activeUnit: 0 });
});

it("keeps prompt, img2img and launch reachable across compact editor disclosures", () => {
  const toggle = host.querySelector<HTMLButtonElement>(".cr-prompt-toggle")!;
  const input = host.querySelector<HTMLTextAreaElement>(".cr-composer textarea")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  for (const id of toggle.getAttribute("aria-controls")!.split(" ")) expect(document.getElementById(id)).not.toBeNull();
  expect(host.querySelector(".cr-neuralize")).toBeNull();
  expect(host.querySelectorAll(".cr-composer-bar .cr-main")).toHaveLength(1);
  expect(host.querySelector('[data-canvas-editor="compact"] .cr-main')).not.toBeNull();
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector('[data-canvas-editor="expanded"] .cr-launch-options')).not.toBeNull();
  act(() => useCreate.setState({ prompt: "A beetle" }));
  act(() => toggle.click());
  expect(host.querySelector(".cr-composer textarea")).toBe(input);
  expect(input.value).toBe("A beetle");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

it("does not attach a stale work to a restored prompt when Create was unmounted", () => {
  const draft = useCanvas.getState().tabs[documentKey];
  act(() => useCanvas.setState({
    tabs: { [documentKey]: { ...draft, generation: 5, saved: 3, doc: { ...draft.doc, sourceWork: "stale" } } },
  }));
  expect(canvas()).toBeNull();
  expect(host.querySelector(".cr-neuralize")).toBeNull();
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
  expect(useCanvas.getState().tabs[documentKey]).toMatchObject({ generation: 5, saved: 3 });
});

it("leaves Z to a focused text field and does not consume it without a completed result", () => {
  const input = host.querySelector<HTMLTextAreaElement>(".cr-composer textarea")!;
  input.focus();
  expect(document.activeElement).toBe(input);
  expect(pressKey(input)).toBe(false);
  expect(canvas()).not.toBeNull();

  act(() => useCreate.setState({ tasks: [{ ...task, units: [{ ...task.units[0], status: "queued", work: null }] }] }));
  expect(canvas()).toBeNull();
  expect(pressKey(document.body)).toBe(false);
});

it("uncovers each live replacement frame and restores the held editor on cancellation", () => {
  const original = useCanvas.getState().tabs[documentKey];
  const next = (status: "queued" | "running" | "cancelled", frame: number): TaskView => ({
    ...task, id: "krea-next", model: "krea2-turbo",
    units: [{ ...task.units[0], status, frame, jobId: "krea-job", work: null, pct: 0, steps: 12, step: frame }],
  });
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  act(() => useCreate.setState({
    tasks: [next("queued", 0), task], held: { task: "krea-next", work, size: task.units[0].size },
  }));
  expect(canvas()).not.toBeNull();
  for (const frame of [1, 2]) {
    act(() => useCreate.setState({ tasks: [next("running", frame), task] }));
    expect(stage()?.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe(String(frame));
    expect(host.querySelector(".cr-edit-surface")).toBeNull();
    expect(canvas()).toBeNull();
    expect(useCanvas.getState().active).toBe(documentKey);
  }
  act(() => useCreate.setState({ tasks: [next("cancelled", 2), task] }));
  expect(canvas()).not.toBeNull();
  expect(useCanvas.getState().tabs[documentKey]).toBe(original);
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
});

it("resets the preview when the open document or displayed result changes", () => {
  expect(pressKey(canvas()!)).toBe(true);
  expect(canvas()).toBeNull();
  act(() => useCanvas.setState((state) => ({
    tabs: { [documentKey]: { ...state.tabs[documentKey], incarnation: "new-document-instance" } },
  })));
  expect(canvas()).not.toBeNull();

  expect(pressKey(canvas()!)).toBe(true);
  expect(canvas()).toBeNull();
  act(() => useCreate.setState({ tasks: [{ ...task, units: [{ ...task.units[0], work: "different-work" }] }] }));
  expect(canvas()).toBeNull();
  expect(useCanvas.getState().active).toBeNull();
  expect(useCanvas.getState().tabs[documentKey].doc.sourceWork).toBe(work);
  expect(pressKey(document.body)).toBe(false);
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl("different-work"));
});

it("shows the picture for a stale document key unless a document is opening", () => {
  act(() => useCanvas.setState({ active: "missing-document", opening: true }));
  expect(canvas()).toBeNull();
  expect(pressKey(document.body)).toBe(false);

  act(() => useCanvas.setState({ opening: false }));
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
  expect(pressKey(document.body)).toBe(false);
  expect(canvas()).toBeNull();
});

it("uses the remapped combo and leaves it alone while a menu or dialog is open", () => {
  act(() => restoreKeyOverrides({ "canvas-preview": ["Shift+Y"] }));
  const remapped = { key: "Y", code: "KeyY", shiftKey: true };
  expect(pressKey(canvas()!, remapped)).toBe(true);
  expect(canvas()).toBeNull();

  const overlay = host.appendChild(document.createElement("div"));
  overlay.setAttribute("role", "menu");
  expect(pressKey(document.body, remapped)).toBe(false);
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  expect(pressKey(document.body, remapped)).toBe(false);
  overlay.remove();

  expect(pressKey(document.body, remapped)).toBe(true);
  expect(canvas()).not.toBeNull();
});

it("restores the pre-drag HUD layout if the system cancels before release", () => {
  const tools = panel() as HTMLElement;
  const grip = tools.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  const docked = tools.dataset.docked;
  const style = tools.style.cssText;
  grip.setPointerCapture = vi.fn();
  grip.hasPointerCapture = () => true;
  const send = (type: string, clientX: number) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 40 });
    Object.defineProperty(event, "pointerId", { value: 5 });
    grip.dispatchEvent(event);
  });
  send("pointerdown", 50);
  send("pointermove", 120);
  expect(tools.dataset.docked).toBe("false");
  send("pointermove", 1);
  send("pointercancel", 1);
  send("lostpointercapture", 1);
  expect(tools.dataset.docked).toBe(docked);
  expect(tools.style.cssText).toBe(style);
  expect(tools.dataset.target).toBeUndefined();
});

it("keeps the editable surface registered to the image after changing interface scale", () => {
  const image = stage()!;
  const outer = image.closest(".cr-stage")!;
  const surface = outer.querySelector<HTMLElement>(".cr-edit-surface")!;
  const imageRect = vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(150, 90, 600, 450));
  const stageRect = vi.spyOn(outer, "getBoundingClientRect").mockReturnValue(new DOMRect(90, 60, 720, 600));
  const old = document.documentElement.style.zoom;
  try {
    document.documentElement.style.zoom = "1.5";
    act(() => { window.dispatchEvent(new Event(UI_SCALE_EVENT)); });
    const { left, top, width, height } = surface.style;
    expect([left, top, width, height]).toEqual(["40px", "20px", "400px", "300px"]);
  } finally {
    document.documentElement.style.zoom = old;
    imageRect.mockRestore();
    stageRect.mockRestore();
  }
});

it("keeps desktop sidebar choices across a compact project change, then restores focus after zooming out", () => {
  const current = useProjects.getState().current;
  const old = document.documentElement.style.zoom;
  vi.stubGlobal("innerWidth", 1080);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const zoom = (value: string) => act(() => {
    document.documentElement.style.zoom = value;
    window.dispatchEvent(new Event(UI_SCALE_EVENT));
  });
  try {
    const desktop = { tasksOpen: false, panelOpen: true };
    act(() => useCreate.setState({ ...desktop, groupByTask: true }));
    zoom("1.5");
    act(() => useCreate.getState().toggleTasks());
    const drawer = { desktopSidebars: desktop, tasksOpen: true, panelOpen: false };
    expect(useCreate.getState()).toMatchObject(drawer);
    act(() => useProjects.setState({ current: { id: "another", name: "Another", revision: 1, boards: [], pinned: false } }));
    expect(useCreate.getState()).toMatchObject(drawer);
    const close = host.querySelector<HTMLButtonElement>(".cr-sh > button:last-child")!;
    close.focus();
    zoom("1");
    expect(useCreate.getState()).toMatchObject({ ...desktop, desktopSidebars: null });
    expect(document.activeElement).toBe(host.querySelector(".cr-rail-right button"));
    expect(host.querySelector(".cr-center")?.hasAttribute("inert")).toBe(false);
  } finally {
    document.documentElement.style.zoom = old;
    act(() => useProjects.setState({ current }));
  }
});

it("uses mutually exclusive drawers at narrow widths and restores both desktop choices", () => {
  act(() => { useCreate.setState({ tasksOpen: true, panelOpen: true }); });
  const saved = localStorage.getItem("art-studio:create-gallery-open");
  let narrow = true;
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: narrow && media === "(max-width: 850px)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  const resize = () => act(() => { window.dispatchEvent(new Event("resize")); });
  const state = (tasksOpen: boolean, panelOpen: boolean) => {
    expect(useCreate.getState()).toMatchObject({ tasksOpen, panelOpen });
  };
  const click = (selector: string) => act(() => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
  resize();
  state(false, false);
  click(".cr-rail-right button");
  state(true, false);
  resize();
  state(true, false);
  click(".cr-rail-left button");
  state(false, true);
  const closeSettings = host.querySelector<HTMLButtonElement>(`.cr-panel-head button[aria-label="${en.create.closeSettings}"]`)!;
  expect(document.activeElement).toBe(closeSettings);
  act(() => closeSettings.click());
  state(false, false);
  click(".cr-rail-left button");
  click(".cr-rail-right button");
  state(true, false);
  pressKey(host.querySelector(".cr-sh > button:last-child")!, { key: "Escape", code: "Escape" });
  state(false, false);
  expect(localStorage.getItem("art-studio:create-gallery-open")).toBe(saved);
  const editor = canvas()!;
  editor.focus();
  narrow = false;
  resize();
  state(true, true);
  expect(document.activeElement).toBe(editor);
});

it("keeps a restored cell on stage without pinning, and never silently selects another picture", () => {
  act(() => {
    useCreate.setState({ canvasPinned: false });
    useGrids.setState({ list: [{
      id: "series", created_at: 1, project: null, cells: 1, tasks: [task.id], axes: [], labels: [], model: task.model, prompt: task.prompt,
    }] });
  });
  expect(picture()?.getAttribute("src")).toBe(art.fileUrl(work));
  expect(useCreate.getState().canvasPinned).toBe(false);
  act(() => {
    useGrids.setState({ list: [] });
    useCreate.setState({ activeTask: null });
  });
  expect(picture()).toBeNull();
});

it("shares the right dock without unmounting the canvas or either tab's controls", () => {
  const mounted = canvas();
  const dock = host.querySelector<HTMLElement>(".cr-panel")!;
  const generation = dock.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:first-child")!;
  const editing = dock.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:last-child")!;
  const pane = (tab: HTMLButtonElement) => document.getElementById(tab.getAttribute("aria-controls")!)!;
  const model = dock.querySelector(".cr-model-card");
  const options = dock.querySelector(".cr-hud-options");
  expect(mounted).not.toBeNull();
  expect(model).not.toBeNull();
  expect(options).not.toBeNull();
  expect(dock.querySelector(".cr-edit-dock .cr-hud-layers")).not.toBeNull();
  expect(dock.querySelector(".cr-edit-dock > .cr-hud-history")).not.toBeNull();
  expect(dock.querySelector(".cr-hud-layers .cr-hud-history")).toBeNull();
  expect(host.querySelector(".cr-edit-space .cr-edit-dock")).toBeNull();
  expect(generation.getAttribute("aria-selected")).toBe("true");
  act(() => editing.click());
  expect(editing.getAttribute("aria-selected")).toBe("true");
  expect(pane(editing).hidden).toBe(false);
  expect(pane(generation).hidden).toBe(true);
  editing.focus();
  expect(pressKey(editing, { key: "ArrowLeft", code: "ArrowLeft" })).toBe(true);
  expect(document.activeElement).toBe(generation);
  expect(generation.tabIndex).toBe(0);
  expect(editing.tabIndex).toBe(-1);
  act(() => useCreate.setState({ prompt: "Keep my choice" }));
  expect(pane(generation).hidden).toBe(false);
  expect(pane(editing).hidden).toBe(true);
  expect(dock.querySelector(".cr-hud-options")).toBe(options);
  expect(dock.querySelector(".cr-model-card")).toBe(model);
  expect(canvas()).toBe(mounted);
  expect(pressKey(generation, { key: "End", code: "End" })).toBe(true);
  expect(document.activeElement).toBe(editing);
  expect(pressKey(editing, { key: "Home", code: "Home" })).toBe(true);
  expect(document.activeElement).toBe(generation);
  act(() => useCanvas.getState().changeView(documentKey, { tool: "eraser" }));
  expect(editing.getAttribute("aria-selected")).toBe("true");
  expect(canvas()).toBe(mounted);
  act(() => dock.querySelector<HTMLButtonElement>("button[data-close-settings]")!.click());
  expect(dock.hasAttribute("inert")).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>(".cr-rail-left button")!.click());
  expect(generation.getAttribute("aria-selected")).toBe("true");
  expect(canvas()).toBe(mounted);
});

it("allows detached tools from either tab while the dock is closed and redocks into their own tab", () => {
  const mounted = canvas();
  const dock = host.querySelector<HTMLElement>(".cr-panel")!;
  const options = dock.querySelector<HTMLElement>(".cr-hud-options")!;
  const model = dock.querySelector<HTMLElement>(".cr-hud-model")!;
  const optionPin = options.querySelector<HTMLButtonElement>(".cr-hud-pin")!;
  const modelPin = model.querySelector<HTMLButtonElement>(".cr-hud-pin")!;
  const genTab = dock.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:first-child")!;
  act(() => dock.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:last-child")!.click());
  act(() => optionPin.click());
  act(() => genTab.click());
  act(() => modelPin.click());
  act(() => dock.querySelector<HTMLButtonElement>("button[data-close-settings]")!.click());
  expect(dock.hasAttribute("inert")).toBe(true);
  expect(options.parentElement).toBe(document.body);
  expect(model.parentElement).toBe(document.body);
  expect(optionPin.closest("[inert],[hidden]")).toBeNull();
  expect(modelPin.closest("[inert],[hidden]")).toBeNull();
  act(() => optionPin.click());
  expect(dock.hasAttribute("inert")).toBe(false);
  expect(genTab.getAttribute("aria-selected")).toBe("false");
  expect(dock.querySelector(".cr-edit-dock .cr-hud-options")).toBe(options);
  act(() => modelPin.click());
  expect(genTab.getAttribute("aria-selected")).toBe("true");
  expect(dock.querySelector(".cr-generation-dock .cr-hud-model")).toBe(model);
  expect(canvas()).toBe(mounted);
});

it("keeps a manual tab choice through automatic gallery opens, but follows an explicit editor entry", async () => {
  const tab = () => host.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:last-child")!;
  const original = useCanvas.getState();
  const openWork = vi.fn(async (id: string, pid: string | null) => {
    useCanvas.setState({ opening: true, openTarget: { work: id, pid } });
    await Promise.resolve();
    useCanvas.setState({ active: documentKey, openTarget: null, opening: false });
  });
  act(() => useCanvas.setState({ openWork, tools: new Set(documentTools), openProblem: null }));
  const reload = async () => {
    await act(async () => useCanvas.setState({ active: null }));
  };
  expect(tab().getAttribute("aria-selected")).toBe("false");
  await reload();
  expect(openWork).toHaveBeenCalledWith(work, null);
  expect(tab().getAttribute("aria-selected")).toBe("false");
  act(() => tab().click());
  await reload();
  expect(tab().getAttribute("aria-selected")).toBe("true");
  act(() => host.querySelector<HTMLButtonElement>(".cr-dock-tabs [role=tab]:first-child")!.click());
  await act(async () => openWork(work, null));
  expect(tab().getAttribute("aria-selected")).toBe("true");
  act(() => useCanvas.setState({ openWork: original.openWork }));
});

it("refreshes the mounted Create model catalogue when the OpenRouter policy or cache changes", async () => {
  const reload = vi.fn(async () => {});
  await act(async () => { useCreate.setState({ load: reload }); });
  reload.mockClear();
  await act(async () => { window.dispatchEvent(new Event("art:cloud-models-changed")); });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(useCreate.getState().activeTask).toBe(task.id);
});
