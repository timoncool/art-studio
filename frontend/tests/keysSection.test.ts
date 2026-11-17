import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));

const { default: KeysSection } = await import("../src/components/settings/KeysSection");
const { keysOf, resetAllKeys } = await import("../src/lib/keyStore");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(async () => {
  localStorage.clear();
  resetAllKeys();
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(KeysSection))));
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  resetAllKeys();
});

const row = (id: string) => document.querySelector(`[data-action="${id}"]`) as HTMLElement;
const click = (el: Element | null) => act(async () => { el?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const record = (key: string, code: string, init: KeyboardEventInit = {}) =>
  act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init })); });
const addButton = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label^="Add a key"]');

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
    await record("g", "KeyG");
    expect(keysOf("create-go")).toEqual(["Ctrl+Enter", "G"]);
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

  it("resets one action and then all of them", async () => {
    await click(addButton("palette"));
    await record("p", "KeyP", { ctrlKey: true, shiftKey: true });
    await click(row("palette").querySelector('button[aria-label^="Back to the default"]'));
    expect(keysOf("palette")).toEqual(["Ctrl+K"]);
    await click(addButton("help"));
    await record("F2", "F2");
    expect(keysOf("help")).toEqual(["F1", "F2"]);
    await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Reset all keys") ?? null);
    await click(Array.from(document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')).find((b) => b.textContent === "Reset all keys") ?? null);
    expect(keysOf("help")).toEqual(["F1"]);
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
