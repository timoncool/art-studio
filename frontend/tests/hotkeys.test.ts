import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
const { useStore } = await import("../src/store");
const { setKeys, resetAllKeys, setRecording } = await import("../src/lib/keyStore");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(async () => {
  useStore.setState({ section: "home", stage: "ready" });
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys))));
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  resetAllKeys();
  setRecording(false);
});

const press = (key: string, code: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init })); });

const field = () => {
  const input = document.createElement("input");
  input.type = "text";
  document.body.append(input);
  input.focus();
  return input;
};

describe("the window's hotkeys", () => {
  it("goes to a section on Ctrl+digit by the rail order, Ctrl+8 being Plugins", async () => {
    await press("2", "Digit2", { ctrlKey: true });
    expect(useStore.getState().section).toBe("create");
    await press("4", "Digit4", { ctrlKey: true });
    expect(useStore.getState().section).toBe("library");
    await press("8", "Digit8", { ctrlKey: true });
    expect(useStore.getState().section).toBe("plugins");
  });

  it("leaves the keys of a section that does not exist yet unbound", async () => {
    await press("3", "Digit3", { ctrlKey: true });
    expect(useStore.getState().section).toBe("home");
  });

  it("opens the palette from a field (W9)", async () => {
    const input = field();
    await press("k", "KeyK", { ctrlKey: true }, input);
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("opens the project switcher on Ctrl+P from a field, and never lets the browser print on it", async () => {
    const { useProjects } = await import("../src/components/projects/projectStore");
    useProjects.setState({ switcher: false });
    const input = field();
    const event = new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(event); });
    expect([event.defaultPrevented, useProjects.getState().switcher]).toEqual([true, true]);
    useProjects.setState({ switcher: false });
    useStore.setState({ stage: "boot" });
    const early = new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(early); });
    expect([early.defaultPrevented, useProjects.getState().switcher]).toEqual([true, false]);
  });

  it("closes the palette on the same key", async () => {
    await press("k", "KeyK", { ctrlKey: true });
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await press("k", "KeyK", { ctrlKey: true });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it("keeps a plain key silent in a field and shows the list otherwise", async () => {
    const input = field();
    await press("?", "Slash", { shiftKey: true }, input);
    expect(document.querySelector("#hotkeys-title")).toBeNull();
    input.blur();
    await press("?", "Slash", { shiftKey: true });
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(document.querySelector("#hotkeys-title")).not.toBeNull();
  });

  it("follows a remapped key and drops the old one", async () => {
    setKeys("section-create", ["Ctrl+Shift+Y"]);
    await press("2", "Digit2", { ctrlKey: true });
    expect(useStore.getState().section).toBe("home");
    await press("y", "KeyY", { ctrlKey: true, shiftKey: true });
    expect(useStore.getState().section).toBe("create");
  });

  it("stands down while a key is being recorded", async () => {
    setRecording(true);
    await press("2", "Digit2", { ctrlKey: true });
    expect(useStore.getState().section).toBe("home");
  });

  it("lists the keys beside the commands of the palette", async () => {
    await press("k", "KeyK", { ctrlKey: true });
    const row = Array.from(document.querySelectorAll('[role="option"]')).find((li) => li.textContent?.includes("Open Library"));
    expect(row?.textContent).toContain("Ctrl+4");
  });
});
