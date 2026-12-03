import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));

const { default: KeysSection } = await import("../src/components/settings/KeysSection");
const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
const { default: UndoHost } = await import("../src/components/shell/UndoHost");
const { useEscapeLayer } = await import("../src/lib/escape");
const { currentOverrides, keysOf, resetAllKeys, retryKeys, setKeys } = await import("../src/lib/keyStore");
const { OPEN_HELP_EVENT } = await import("../src/lib/settingsNav");
const { useUndo } = await import("../src/lib/undo");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let i18n: ReturnType<typeof createInstance>;

beforeEach(async () => {
  localStorage.clear();
  resetAllKeys();
  i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(KeysSection), createElement(UndoHost))));
});

afterEach(() => {
  act(() => root?.unmount());
  for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
  host?.remove();
  document.body.innerHTML = "";
  resetAllKeys();
});

const row = (id: string) => document.querySelector(`[data-action="${id}"]`) as HTMLElement;
const click = (el: Element | null) => act(async () => { el?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const record = (key: string, code: string, init: KeyboardEventInit = {}) =>
  act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init })); });
const addButton = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label^="Add a key"]');
const resetButton = (id: string) => row(id).querySelector('button[aria-label^="Back to the default"]');
const buttonWithText = (label: string, parent: ParentNode = document) =>
  Array.from(parent.querySelectorAll("button")).find((button) => button.textContent === label) ?? null;
const undoButton = () => buttonWithText(en.frame.undo.undo, document.querySelector("[data-undo-notice]")!);

describe("the key editor", () => {
  it("lists every area and finds an action by its name or by its key", async () => {
    expect(document.querySelectorAll("section[aria-label]").length).toBe(11);
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Find by name or key"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "ctrl+k");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(row("palette")).not.toBeNull();
    expect(row("tool-brush")).toBeNull();
  });

  it("records a free key by pressing it, and keeps it", async () => {
    await click(addButton("palette"));
    expect(row("palette").textContent).toContain("Press the keys");
    await record("p", "KeyP", { ctrlKey: true, shiftKey: true });
    expect(keysOf("palette")).toEqual(["Ctrl+K", "Ctrl+Shift+P"]);
    expect(localStorage.getItem("art-studio:keys")).toContain("Ctrl+Shift+P");
  });

  it("gives recording priority over hotkeys and cancels only recording on Escape", async () => {
    const closeSettings = vi.fn();
    const openHelp = vi.fn();
    function SettingsLayer() {
      useEscapeLayer(closeSettings);
      return createElement(KeysSection);
    }

    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys), createElement(SettingsLayer))));

    window.addEventListener(OPEN_HELP_EVENT, openHelp);
    try {
      await click(addButton("palette"));
      await record("F1", "F1");
      expect(openHelp).not.toHaveBeenCalled();
      expect(row("palette").querySelector('[role="alert"]')).not.toBeNull();
      expect(row("palette").querySelector('[role="status"]')?.textContent).toBe(en.keys.press);

      await record("Escape", "Escape");
      expect(closeSettings).not.toHaveBeenCalled();
      expect(addButton("palette")).not.toBeNull();
      expect(keysOf("palette")).toEqual(["Ctrl+K"]);
      expect(currentOverrides()).toEqual({});

      await record("F1", "F1");
      expect(openHelp).toHaveBeenCalledOnce();
      await record("Escape", "Escape");
      expect(closeSettings).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(OPEN_HELP_EVENT, openHelp);
    }
  });

  it("refuses a key that two actions would hear together, naming the other", async () => {
    await click(addButton("tool-pose"));
    await record("f", "KeyF");
    expect(keysOf("tool-pose")).toEqual(["P"]);
    expect(row("tool-pose").textContent).toContain("Tool: Area with its own prompt");
    expect(row("tool-pose").querySelector('[role="alert"]')).not.toBeNull();
  });

  it("allows a key used in an area apart and marks it", async () => {
    await click(addButton("prompt-create"));
    await record("Enter", "Enter", { ctrlKey: true, shiftKey: true });
    expect(keysOf("prompt-create")).toEqual(["Ctrl+Enter", "Ctrl+Shift+Enter"]);
    expect(row("prompt-create").querySelector('[title^="The same key elsewhere"]')).not.toBeNull();
    await click(addButton("create-go"));
    await record("Enter", "Enter", { ctrlKey: true, altKey: true });
    expect(keysOf("create-go")).toEqual(["Ctrl+Enter"]);
  });

  it("refuses a plain key for an action of the prompt field, with the reason named", async () => {
    await click(addButton("prompt-lora"));
    await record("l", "KeyL");
    expect(keysOf("prompt-lora")).toEqual(["Alt+L"]);
    expect(row("prompt-lora").querySelector('[role="alert"]')?.textContent).toContain("typed as text in the prompt field");
    await click(addButton("prompt-create"));
    await record("g", "KeyG");
    expect(keysOf("prompt-create")).toEqual(["Ctrl+Enter"]);
    await click(addButton("create-feed-prompt-older"));
    await record("j", "KeyJ", { shiftKey: true });
    expect(keysOf("create-feed-prompt-older")).toEqual(["Alt+ArrowUp"]);
  });

  it("accepts a plain key for the feed, and a Ctrl chord for the prompt field", async () => {
    await click(addButton("create-go"));
    await record("j", "KeyJ");
    expect(keysOf("create-go")).toEqual(["Ctrl+Enter", "J"]);
    await click(addButton("prompt-lora"));
    await record("l", "KeyL", { ctrlKey: true, shiftKey: true });
    expect(keysOf("prompt-lora")).toEqual(["Alt+L", "Ctrl+Shift+L"]);
  });

  it("refuses a key that the same area already reads for one of the extra actions", async () => {
    await click(addButton("feed-mark"));
    await record("a", "KeyA", { ctrlKey: true });
    expect(keysOf("feed-mark")).toEqual(["Space"]);
    expect(row("feed-mark").querySelector('[role="alert"]')?.textContent).toContain("Select all tiles");
    await click(addButton("models-mark"));
    await record("b", "KeyB");
    expect(keysOf("models-mark")).toEqual(["Space"]);
    expect(row("models-mark").querySelector('[role="alert"]')?.textContent).toContain("Choose several files");
  });

  it("resets a customized action and restores its old keys through the Undo notice", async () => {
    await click(addButton("palette"));
    await record("p", "KeyP", { ctrlKey: true, shiftKey: true });
    await click(resetButton("palette"));
    expect(keysOf("palette")).toEqual(["Ctrl+K"]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => setKeys("help", ["F2"]));
    await click(undoButton());
    expect(keysOf("palette")).toEqual(["Ctrl+K", "Ctrl+Shift+P"]);
    expect(keysOf("help")).toEqual(["F2"]);
    expect(JSON.parse(localStorage.getItem("art-studio:keys")!)).toEqual(currentOverrides());
  });

  it("keeps an explicit binding edit made after a single reset", async () => {
    await act(async () => setKeys("palette", []));
    await click(resetButton("palette"));
    await act(async () => setKeys("palette", ["Ctrl+Shift+P"]));
    await click(undoButton());
    expect(keysOf("palette")).toEqual(["Ctrl+Shift+P"]);
  });

  it("restores a single action to an explicitly unassigned state", async () => {
    await click(row("help").querySelector('button[aria-label^="Remove F1"]'));
    await click(resetButton("help"));
    expect(keysOf("help")).toEqual(["F1"]);
    await click(undoButton());
    expect(currentOverrides()).toEqual({ help: [] });
    expect(row("help").textContent).toContain(en.keys.noKey);
  });

  it("blocks a single reset if its default is in use elsewhere in the same area", async () => {
    await act(async () => {
      setKeys("palette", []);
      setKeys("help", ["Ctrl+K"]);
    });
    await click(resetButton("palette"));
    expect(keysOf("palette")).toEqual([]);
    expect(row("palette").querySelector('[role="alert"]')?.textContent).toContain("The default Ctrl+K is now taken");
    expect(document.querySelector("[data-undo-notice]")).toBeNull();
  });

  it("resets all bindings immediately and restores an exact snapshot across areas, including empty overrides", async () => {
    const before = { "create-go": ["J", "Ctrl+Enter"], "prompt-create": ["Ctrl+Shift+Enter"], "feed-mark": [], "help": ["F1"] };
    await act(async () => {
      localStorage.setItem("art-studio:keys", JSON.stringify(before));
      retryKeys();
    });
    await click(buttonWithText(en.keys.resetAll));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(currentOverrides()).toEqual({});
    expect(keysOf("feed-mark")).toEqual(["Space"]);
    expect(localStorage.getItem("art-studio:keys")).toBeNull();
    await click(undoButton());
    expect(currentOverrides()).toEqual(before);
    expect(localStorage.getItem("art-studio:keys")).toBe(JSON.stringify(before));
    expect(row("feed-mark").textContent).toContain(en.keys.noKey);
  });

  it("restores the remaining bindings across areas while keeping later edits after Reset all", async () => {
    await act(async () => {
      setKeys("help", ["F2"]);
      setKeys("feed-mark", []);
    });
    await click(buttonWithText(en.keys.resetAll));
    await act(async () => {
      setKeys("help", ["F3"]);
      setKeys("prompt-create", ["Alt+Enter"]);
    });
    await click(undoButton());
    expect(currentOverrides()).toEqual({ help: ["F3"], "feed-mark": [], "prompt-create": ["Alt+Enter"] });
  });

  it("avoids restoring a conflict against a key assigned since the reset", async () => {
    await act(async () => setKeys("help", ["F2"]));
    await click(resetButton("help"));
    await click(addButton("palette"));
    await record("F2", "F2");
    await click(undoButton());
    expect(keysOf("help")).toEqual(["F1"]);
    expect(keysOf("palette")).toEqual(["Ctrl+K", "F2"]);
    expect(row("help").querySelector('[role="alert"]')?.textContent).toContain("F2 is taken by");
  });

  it("offers to reset the filter when nothing is found (section 15)", async () => {
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Find by name or key"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "zzzz");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(row("palette")).toBeNull();
    await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Reset the filter") ?? null);
    expect(row("palette")).not.toBeNull();
  });

  it("removes a key from an action", async () => {
    await click(row("feed-prev").querySelector('button[aria-label="Remove ↑: Previous tile"]'));
    expect(keysOf("feed-prev")).toEqual(["ArrowLeft"]);
  });
});
