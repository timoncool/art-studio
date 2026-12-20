import { StrictMode, act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Hotkeys from "../src/components/shell/Hotkeys";
import TopBar from "../src/components/shell/TopBar";
import { useCommands } from "../src/lib/commands";
import { openSettings } from "../src/lib/settingsNav";
import { useStore } from "../src/store";
import en from "../src/locales/en.json";

vi.mock("../src/components/projects/ProjectChip", () => ({ default: () => null }));
vi.mock("../src/components/models/DownloadsMark", () => ({ default: () => null }));
vi.mock("../src/components/shell/MemoryPin", () => ({ default: () => null }));
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));
const about = vi.hoisted(() => ({ pending: null as Promise<void> | null, dirty: false }));
vi.mock("../src/components/settings/AboutSection", async () => {
  const { useUnsaved } = await import("../src/lib/unsaved");
  function AboutPart() {
    useUnsaved("test-about", about.dirty);
    return createElement("div", { "data-settings-part": "compat" },
      createElement("button", { type: "button" }, "Test compatibility"));
  }
  return { default: function AboutSection() {
    if (about.pending) throw about.pending;
    return createElement(AboutPart);
  } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
const toggle = (target: Element) => press(target, "k", { code: "KeyK", ctrlKey: true });
const search = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
const commandsButton = () => document.querySelector<HTMLButtonElement>(`header button[aria-label="${en.palette.title}"]`)!;

function searchFor(query: string) {
  const input = search();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function selectCommand(label: string) {
  searchFor(label);
  expect(document.querySelector('[role="option"]')?.textContent).toContain(label);
  press(document.activeElement!, "Enter");
}

function Fixture() {
  const [newField, setNewField] = useState(false);
  useCommands("focus-test", [
    { id: "test-focus", label: "Focus an existing field", group: "Fixture", run: () => document.getElementById("focus-test-existing")?.focus() },
    { id: "test-open", label: "Open a new field", group: "Fixture", run: () => setNewField(true) },
    { id: "test-noop", label: "Leave focus alone", group: "Fixture", run: () => undefined },
    { id: "test-settings-part", label: "Open compatibility part", group: "Fixture", run: () => openSettings("about:compat") },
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
    about.pending = null;
    about.dirty = false;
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

  it("restores focus once on Escape from no results and runs a keyboard command after reopening", () => {
    toggle(prompt);
    searchFor("no matching command in the focus fixture");
    const input = search();
    const list = input.closest('[role="dialog"]')!.querySelector('[role="listbox"]')!;
    expect(list.querySelector('[role="option"]')).toBeNull();
    expect(list.textContent).toBe(en.palette.none);
    expect(document.activeElement).toBe(input);

    const restored = vi.fn();
    prompt.addEventListener("focus", restored);
    press(input, "Escape");
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(document.activeElement).toBe(prompt);
    expect(restored).toHaveBeenCalledOnce();

    toggle(prompt);
    expect(document.activeElement).toBe(search());
    expect(search().value).toBe("");
    selectCommand("Open a new field");
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    const newField = host.querySelector('[aria-label="New field"]');
    expect(newField).not.toBeNull();
    expect(document.activeElement).toBe(newField);
  });

  it("restores the opener on Escape after focus moves outside the palette", () => {
    toggle(prompt);
    const outside = host.querySelector<HTMLInputElement>("#focus-test-existing")!;
    act(() => outside.focus());
    expect(document.activeElement).toBe(outside);
    press(outside, "Escape");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(prompt);
  });

  it("keeps the focused field when a selected command focuses that same field", () => {
    act(() => commandsButton().click());
    const outside = host.querySelector<HTMLInputElement>("#focus-test-existing")!;
    act(() => outside.focus());
    selectCommand("Focus an existing field");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("restores the opener when a command leaves escaped focus alone", () => {
    toggle(prompt);
    act(() => host.querySelector<HTMLInputElement>("#focus-test-existing")!.focus());
    selectCommand("Leave focus alone");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(prompt);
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
    selectCommand(label);
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(`[aria-label="${destination}"]`));
  });

  it("keeps focus in the palette when pending Settings finishes loading behind it", async () => {
    let release!: () => void;
    about.pending = new Promise<void>((resolve) => { release = resolve; });
    act(() => openSettings("about"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    toggle(prompt);
    await act(async () => {
      about.pending = null;
      release();
      await vi.dynamicImportSettled();
    });
    expect(host.querySelector(`[role="dialog"] button[aria-label="${en.prefs.close}"]`)).not.toBeNull();
    expect(document.activeElement).toBe(search());
  });

  it("focuses Settings opened outside the palette and restores its opener on Escape", async () => {
    act(() => openSettings("about"));
    await act(async () => { await vi.dynamicImportSettled(); });
    const close = host.querySelector(`[role="dialog"] button[aria-label="${en.prefs.close}"]`)!;
    expect(close).not.toBeNull();
    expect(document.activeElement).toBe(close);
    press(close, "Escape");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(prompt);
  });

  it("focuses the Settings dialog opened by the About command", async () => {
    toggle(prompt);
    selectCommand(`${en.prefs.title}: ${en.prefs.sections.about}`);
    await act(async () => { await vi.dynamicImportSettled(); });
    const close = host.querySelector(`[role="dialog"] button[aria-label="${en.prefs.close}"]`);
    expect(close).not.toBeNull();
    expect(document.activeElement).toBe(close);
    press(close!, "Escape");
    expect(document.activeElement).toBe(prompt);
  });

  it.each(["library", "detectors"] as const)("opens the independent %s page from search", async section => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: false, choices: {}, selection: {} })));
    toggle(prompt);
    selectCommand(`${en.prefs.title}: ${en.prefs.sections[section]}`);
    await act(async () => { await vi.dynamicImportSettled(); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h3")?.textContent).toBe(en.prefs.sections[section]);
    expect(dialog.querySelector("nav [aria-current=page]")?.textContent).toBe(en.prefs.sections[section]);
    expect(dialog.textContent?.includes(en.detector.title)).toBe(section === "detectors");
    expect(!!dialog.querySelector('[data-settings-part="gallery"]')).toBe(section === "library");
    press(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(prompt);
  });

  it("restores the original field when Settings opens directly at a part", async () => {
    toggle(prompt);
    selectCommand("Open compatibility part");
    await act(async () => { await vi.dynamicImportSettled(); });
    const focused = document.activeElement!;
    expect(focused.textContent).toBe("Test compatibility");
    press(focused, "Escape");
    expect(document.activeElement).toBe(prompt);
  });

  it("keeps focus in the unsaved confirmation when a command requests the current Settings section", async () => {
    about.dirty = true;
    act(() => openSettings("about"));
    await act(async () => { await vi.dynamicImportSettled(); });
    press(document.activeElement!, "Escape");
    const confirmation = host.querySelector('[role="alertdialog"]')!;
    const confirm = document.activeElement!;
    expect(confirmation.contains(confirm)).toBe(true);
    toggle(confirm);
    selectCommand(`${en.prefs.title}: ${en.prefs.sections.about}`);
    await act(async () => {});
    expect(confirmation.isConnected).toBe(true);
    expect(document.activeElement).toBe(confirm);
  });
});
