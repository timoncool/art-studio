import { createElement, act, useEffect, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.stubGlobal("fetch", () => new Promise(() => {}));
vi.stubGlobal("__APP_VERSION__", "0.0.0");

const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
const { default: HelpPanel } = await import("../src/components/shell/HelpPanel");
const { useFramePanels } = await import("../src/components/shell/framePanels");
const { BUILT_IN_ID, useLayouts } = await import("../src/lib/layouts");
const { useFrame } = await import("../src/lib/frame");
const { useUndo } = await import("../src/lib/undo");
const { OPEN_HELP_EVENT } = await import("../src/lib/settingsNav");
const { useStore } = await import("../src/store");
const { useCreate } = await import("../src/components/create/createStore");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

// The header's answer to F1, as TopBar gives it.
const HelpToggle: FunctionComponent = () => {
  useEffect(() => {
    const toggle = () => useFrame.getState().toggleHelp();
    window.addEventListener(OPEN_HELP_EVENT, toggle);
    return () => window.removeEventListener(OPEN_HELP_EVENT, toggle);
  }, []);
  return null;
};
const Panels: FunctionComponent = () => { useFramePanels(); return null; };

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const parts = [Panels, HelpToggle, Hotkeys, HelpPanel];
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, ...parts.map((part, at) => createElement(part, { key: at })))));
}

// A key goes to what holds the focus, as in a browser.
function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => { (document.activeElement ?? window).dispatchEvent(event); });
  return event;
}
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]');
const helpLayout = { id: "h", name: "With help", panels: { "create.tasks": false, "create.settings": false, help: true } };

beforeEach(() => {
  localStorage.clear();
  for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
  useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
  useFrame.setState({ helpOpen: false, helpFocus: false, helpTopic: null, helpQuery: "" });
  useCreate.setState({ panelOpen: false });
  useStore.setState({ section: "create" });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("the help's focus and F1", () => {
  it("opens the help by F1 with the focus in its search, and closes it by F1 from that search", async () => {
    await mount();
    expect(press({ key: "F1", code: "F1" }).defaultPrevented).toBe(true);
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(document.activeElement).toBe(search());
    expect(press({ key: "F1", code: "F1" }).defaultPrevented).toBe(true);
    expect(useFrame.getState().helpOpen).toBe(false);
  });

  it("leaves the focus where it is when a layout opens the help, so Alt+N and Ctrl+Z still work", async () => {
    useLayouts.setState({ kept: { custom: [helpLayout], active: BUILT_IN_ID } });
    await mount();
    press({ key: "2", code: "Digit2", altKey: true });
    expect(useLayouts.getState().kept.active).toBe("h");
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(search()).not.toBeNull();
    expect(document.activeElement).not.toBe(search());

    press({ key: "1", code: "Digit1", altKey: true });
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);
    expect(useFrame.getState().helpOpen).toBe(false);

    expect(press({ key: "z", code: "KeyZ", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(useLayouts.getState().kept.active).toBe("h");
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(document.activeElement).not.toBe(search());
  });

  it("reopens the help of the saved layout at start without taking the focus", async () => {
    useLayouts.setState({ kept: { custom: [helpLayout], active: "h" } });
    await mount();
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(search()).not.toBeNull();
    expect(document.activeElement).not.toBe(search());
    expect(useFrame.getState().helpFocus).toBe(false);
  });

  it("puts the focus in the search when the panel is opened at a topic while it is already open", async () => {
    useLayouts.setState({ kept: { custom: [helpLayout], active: "h" } });
    await mount();
    await act(async () => { useFrame.getState().openHelp("keys"); });
    expect(document.activeElement).toBe(search());
  });

  it("leaves IME Escape alone and handles query, topic and close on separate presses", async () => {
    await mount();
    act(() => {
      useFrame.getState().openHelp("memory");
      useFrame.getState().setHelpQuery("nvidia-smi");
    });
    expect(document.activeElement).toBe(search());
    expect(press({ key: "Escape", isComposing: true }).defaultPrevented).toBe(false);
    expect(search()?.value).toBe("nvidia-smi");

    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    expect(search()?.value).toBe("");
    expect(document.querySelector("[data-help-panel] article h3")?.textContent).toBe(en.frame.help.memory.title);
    press({ key: "Escape", repeat: true });
    expect(useFrame.getState().helpTopic).toBe("memory");
    act(() => document.querySelector<HTMLButtonElement>("[data-help-panel] article button")!.focus());
    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    expect(document.querySelector("[data-help-panel] article")).toBeNull();
    expect(document.activeElement).toBe(search());
    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    expect(useFrame.getState().helpOpen).toBe(false);
  });

  it("is toggled in the header by the store's own action", () => {
    const topBar = readFileSync(join(import.meta.dirname, "..", "src", "components", "shell", "TopBar.tsx"), "utf8");
    expect(topBar).toContain("useFrame.getState().toggleHelp()");
  });
});
