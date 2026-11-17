import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import { conflictsOf, mustAction } from "../src/lib/keymap";
import { feedKey } from "../src/components/create/feedLogic";
import { heard, resetAllKeys, setKeys } from "../src/lib/keyStore";
import { comboOf } from "../src/lib/shortcuts";
import { useStore } from "../src/store";

vi.mock("../src/lib/api", () => ({ api: {} }));

const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
const { useCommands } = await import("../src/lib/commands");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const press = (key: string, code: string, init: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}, target?: Element) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init, target });

let prompt: HTMLTextAreaElement;

beforeEach(() => {
  useStore.setState({ section: "create" });
  const box = document.createElement("div");
  box.className = "cr-composer";
  prompt = document.createElement("textarea");
  box.append(prompt);
  document.body.append(box);
});

afterEach(() => {
  resetAllKeys();
  document.body.innerHTML = "";
});

describe("a plain key kept for an action of the prompt field stays text", () => {
  it("Quick LoRA and prompt history on a letter do not act in the prompt", () => {
    setKeys("prompt-lora", ["L"]);
    setKeys("create-feed-prompt-older", ["J"]);
    expect(heard(press("l", "KeyL", {}, prompt), "prompt-lora")).toBe(false);
    expect(heard(press("j", "KeyJ", {}, prompt), "create-feed-prompt-older")).toBe(false);
  });

  it("the default Alt chords still act in the prompt", () => {
    expect(heard(press("l", "KeyL", { altKey: true }, prompt), "prompt-lora")).toBe(true);
    expect(heard(press("ArrowUp", "ArrowUp", { altKey: true }, prompt), "create-feed-prompt-older")).toBe(true);
    expect(heard(press("ArrowDown", "ArrowDown", { altKey: true }, prompt), "create-feed-prompt-newer")).toBe(true);
  });
});

describe("the keys that were hard-coded are actions now", () => {
  const order = ["a", "b", "c"];

  it("Home, End, Ctrl+A and Escape of the feed read the table", () => {
    expect(feedKey(order, "b", press("Home", "Home"), false)).toEqual({ do: "focus", id: "a", extend: false });
    expect(feedKey(order, "b", press("End", "End", { shiftKey: true }), false)).toEqual({ do: "focus", id: "c", extend: true });
    expect(feedKey(order, "b", press("a", "KeyA", { ctrlKey: true }), false)).toEqual({ do: "all" });
    expect(feedKey(order, "b", press("Escape", "Escape"), true)).toEqual({ do: "clear" });
  });

  it("a remap moves them: the old key does nothing", () => {
    setKeys("feed-select-all", ["Ctrl+Shift+A"]);
    expect(feedKey(order, "b", press("a", "KeyA", { ctrlKey: true }), false)).toBeNull();
    expect(feedKey(order, "b", press("A", "KeyA", { ctrlKey: true, shiftKey: true }), false)).toEqual({ do: "all" });
    setKeys("feed-first", ["Alt+Home"]);
    expect(feedKey(order, "b", press("Home", "Home"), false)).toBeNull();
    expect(feedKey(order, "b", press("Home", "Home", { altKey: true }), false)).toEqual({ do: "focus", id: "a", extend: false });
  });

  it("the conflict check sees them", () => {
    expect(conflictsOf("feed-mark", "Ctrl+A", {}).red.map((def) => def.id)).toEqual(["feed-select-all"]);
    expect(conflictsOf("feed-pin", "Escape", {}).red.map((def) => def.id)).toEqual(["feed-clear-selection"]);
    expect(conflictsOf("models-mark", "B", {}).red.map((def) => def.id)).toEqual(["models-several"]);
    expect(conflictsOf("models-open", "Ctrl+A", {}).red.map((def) => def.id)).toEqual(["models-select-all"]);
    expect(conflictsOf("canvas-select-all", "Ctrl+A", {}).red).toEqual([]);
  });

  it("has a name in English", () => {
    for (const id of ["feed-first", "feed-last", "feed-select-all", "feed-clear-selection", "models-select-all", "models-several"]) {
      expect((en.keys.action as Record<string, string>)[id], id).toBeTruthy();
      expect(mustAction(id).live).toBe(true);
    }
  });
});

describe("an id outside the table is named, not skipped", () => {
  it("throws", () => {
    expect(() => mustAction("no-such-action")).toThrow("unknown action no-such-action");
  });
});

describe("the Russian layout types a comma for the question mark", () => {
  it("is still the question mark", () => {
    expect(comboOf(press(",", "Slash", { shiftKey: true }))).toBe("?");
  });
});

describe("the palette shows the key of a command whose id is not its action", () => {
  let root: Root | undefined;

  const Source = () => {
    useCommands("viewer", [
      { id: "viewer.compare", action: "viewer-compare", label: "Compare", group: "Viewer", run: () => undefined },
      { id: "viewer.strip", action: "viewer-strip", label: "Film strip", group: "Viewer", run: () => undefined },
      { id: "viewer.panel", action: "viewer-panel", label: "Details", group: "Viewer", run: () => undefined },
      { id: "viewer.upscale", action: "viewer-upscale", label: "Upscale", group: "Viewer", run: () => undefined },
      { id: "viewer.repeatAll", action: "viewer-repeat-all", label: "Repeat everything", group: "Viewer", run: () => undefined },
      { id: "lora-add", action: "prompt-lora", label: "Add a LoRA", group: "LoRA", run: () => undefined },
    ]);
    return null;
  };

  const open = async () => {
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Source))));
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Source), createElement(CommandPalette, { onClose: () => undefined }))));
  };

  afterEach(() => { act(() => root?.unmount()); });

  const rowOf = (label: string) => Array.from(document.querySelectorAll('[role="option"]')).find((li) => li.textContent?.includes(label));

  it("lists C, T, I, U, Shift+A and Alt+L beside them", async () => {
    await open();
    expect(rowOf("Compare")?.querySelector("kbd")?.textContent).toBe("C");
    expect(rowOf("Film strip")?.querySelector("kbd")?.textContent).toBe("T");
    expect(rowOf("Details")?.querySelector("kbd")?.textContent).toBe("I");
    expect(rowOf("Upscale")?.querySelector("kbd")?.textContent).toBe("U");
    expect(rowOf("Repeat everything")?.querySelector("kbd")?.textContent).toBe("Shift+A");
    expect(rowOf("Add a LoRA")?.querySelector("kbd")?.textContent).toBe("Alt+L");
  });

  it("finds a command by its key", async () => {
    await open();
    const search = document.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "alt+l");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelectorAll('[role="option"]').length).toBe(1);
    expect(rowOf("Add a LoRA")).toBeTruthy();
  });
});
