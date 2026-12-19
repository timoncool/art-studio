import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import CreateScreen from "../src/components/create/CreateScreen";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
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
    tabs: { [documentKey]: { key: documentKey, incarnation: "document-instance" } as CanvasTab },
  });
  useCreate.setState({ tasks: [task], activeTask: task.id, activeUnit: 0, load: async () => {} });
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
  expect(canvas()).not.toBeNull();
  expect(pressKey(canvas()!)).toBe(true);
  expect(canvas()).toBeNull();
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
