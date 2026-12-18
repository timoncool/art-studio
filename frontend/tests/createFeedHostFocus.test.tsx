import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CreateScreen from "../src/components/create/CreateScreen";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import Hotkeys from "../src/components/shell/Hotkeys";
import { art } from "../src/lib/art";
import { useStore } from "../src/store";
import en from "../src/locales/en.json";

const tasks: TaskView[] = ["First prompt", "Second prompt"].map((prompt, index) => ({
  id: `task-${index}`, prompt, model: "test", operation: "create", units: [],
}));
const previousCreate = useCreate.getState();
const previousFeed = useFeed.getState();
const previousShell = useStore.getState();
let host: HTMLElement;
let root: Root;

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  await act(async () => root.render(<I18nextProvider i18n={i18n}><CreateScreen /><Hotkeys /></I18nextProvider>));
}

function getElement<T extends HTMLElement>(selector: string): T {
  const element = host.querySelector<T>(selector);
  if (!element) throw new Error(`Missing fixture element: ${selector}`);
  return element;
}

const feed = () => getElement("[data-feed-host]");
const row = (index: number) => getElement<HTMLButtonElement>(`[data-cell="task-${index}"] .cr-cell-main`);
const hostButton = (name: string) => getElement<HTMLButtonElement>(`[data-feed-host] button[aria-label="${name}"]`);

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  return target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

function activate(button: HTMLButtonElement) {
  act(() => {
    button.focus();
    // Happy DOM leaves native button activation to the caller.
    if (press(button, "Enter")) button.click();
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.spyOn(art, "grids").mockResolvedValue([]);
  useCreate.setState({ tasks, activeTask: tasks[0].id, groupByTask: true, tasksOpen: true, panelOpen: true, load: vi.fn().mockResolvedValue(undefined) });
  useFeed.setState({ selection: { cells: [], anchor: null } });
  useStore.setState({ stage: "ready", section: "create" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(previousCreate, true);
  useFeed.setState(previousFeed, true);
  useStore.setState(previousShell, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the selected task and returns to its docked entry after navigating the floating feed", async () => {
  await mount();
  const dockedFeed = feed();
  const entry = row(1);
  expect(dockedFeed.dataset.feedHost).toBe("docked");
  act(() => {
    row(0).focus();
    press(row(0), "ArrowDown");
  });
  expect(document.activeElement).toBe(entry);
  act(() => { press(entry, " ", { code: "Space" }); });
  expect(useFeed.getState().selection).toEqual({ cells: [tasks[1].id], anchor: tasks[1].id });

  activate(hostButton(en.frame.panel.detach));
  expect(feed()).toBe(dockedFeed);
  expect(feed().dataset.feedHost).toBe("floating");
  expect(feed().style.left).toBe("16px");
  expect(document.activeElement).toBe(entry);
  expect(entry.tabIndex).toBe(0);
  expect(entry.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull();
  expect(entry.closest("li")?.querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");

  act(() => { press(entry, "ArrowUp"); });
  expect(document.activeElement).toBe(row(0));
  act(() => { press(row(0), "Escape"); });
  expect(feed().dataset.feedHost).toBe("docked");
  expect(feed().style.left).toBe("");
  expect(document.activeElement).toBe(entry);
  expect(entry.tabIndex).toBe(0);
  expect(useCreate.getState().activeTask).toBe(tasks[0].id);
  expect(useFeed.getState().selection.cells).toEqual([tasks[1].id]);
  act(() => { press(entry, "Escape"); });
  expect(useFeed.getState().selection.cells).toEqual([]);
});

it("still closes Settings by its palette command while focus is in the floating feed", async () => {
  await mount();
  activate(hostButton(en.frame.panel.detach));
  const entry = row(0);
  expect(document.activeElement).toBe(entry);
  act(() => { press(entry, "k", { code: "KeyK", ctrlKey: true }); });
  const search = getElement<HTMLInputElement>("[data-command-palette] input");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, en.create.closeSettings);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(getElement('[role="option"]').textContent).toContain(en.create.closeSettings);
  act(() => { press(search, "Enter"); });
  expect(useCreate.getState().panelOpen).toBe(false);
  expect(getElement(".cr-panel").hasAttribute("inert")).toBe(true);
  expect(feed().dataset.feedHost).toBe("floating");
  expect(document.activeElement).toBe(entry);
});
