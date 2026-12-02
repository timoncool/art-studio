import { StrictMode, act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Hotkeys from "../src/components/shell/Hotkeys";
import TopBar from "../src/components/shell/TopBar";
import { useCommands } from "../src/lib/commands";
import { useStore } from "../src/store";
import en from "../src/locales/en.json";

vi.mock("../src/components/projects/ProjectChip", () => ({ default: () => null }));
vi.mock("../src/components/models/DownloadsMark", () => ({ default: () => null }));
vi.mock("../src/components/shell/MemoryPin", () => ({ default: () => null }));
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
const toggle = (target: Element) => press(target, "k", { code: "KeyK", ctrlKey: true });
const search = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
const commandsButton = () => document.querySelector<HTMLButtonElement>(`header button[aria-label="${en.palette.title}"]`)!;

function Fixture() {
  const [newField, setNewField] = useState(false);
  useCommands("focus-test", [
    { id: "test-focus", label: "Focus an existing field", group: "Fixture", run: () => document.getElementById("focus-test-existing")?.focus() },
    { id: "test-open", label: "Open a new field", group: "Fixture", run: () => setNewField(true) },
    { id: "test-noop", label: "Leave focus alone", group: "Fixture", run: () => undefined },
  ]);
  return createElement(
    "main", null,
    createElement(TopBar),
    createElement(Hotkeys),
    createElement("div", { className: "cr-composer" }, createElement("textarea", { "aria-label": "Prompt" })),
    createElement("input", { "aria-label": "Existing field", id: "focus-test-existing" }),
    newField && createElement("input", { "aria-label": "New field", autoFocus: true }),
  );
}

describe("command palette focus", () => {
  let root: Root;
  let host: HTMLDivElement;
  let prompt: HTMLTextAreaElement;

  beforeEach(async () => {
    vi.stubGlobal("__APP_VERSION__", "test");
    useStore.setState({ stage: "ready", section: "create", loadJournal: async () => undefined });
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(StrictMode, null, createElement(I18nextProvider, { i18n }, createElement(Fixture)))));
    prompt = host.querySelector("textarea")!;
    act(() => prompt.focus());
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("returns Escape to the prompt and keeps subsequent keyboard events on it", () => {
    toggle(prompt);
    expect(document.activeElement).toBe(search());
    press(search(), "Escape");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(prompt);
    const nextKey = vi.fn();
    prompt.addEventListener("keydown", nextKey, { once: true });
    press(document.activeElement!, "p", { code: "KeyP" });
    expect(nextKey).toHaveBeenCalledOnce();
  });

  it("returns Escape to the real Commands button when the click did not focus it", () => {
    const button = commandsButton();
    expect(document.activeElement).toBe(prompt);
    act(() => button.click());
    expect(document.activeElement).toBe(search());
    press(search(), "Escape");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("returns focus when the same shortcut closes the palette", () => {
    toggle(prompt);
    toggle(search());
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(prompt);
  });

  it("returns focus when clicking the backdrop after the search loses focus", () => {
    toggle(prompt);
    const input = search();
    const backdrop = input.closest('[role="dialog"]')!.parentElement!;
    act(() => { input.blur(); backdrop.click(); });
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(prompt);
  });

  it.each([
    ["Focus an existing field", "Existing field"],
    ["Open a new field", "New field"],
    ["Leave focus alone", "Prompt"],
  ])("leaves focus on %s's destination after Enter", (label, destination) => {
    toggle(prompt);
    const input = search();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, label);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelector('[role="option"]')?.textContent).toContain(label);
    press(input, "Enter");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(`[aria-label="${destination}"]`));
  });
});
