import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import { BUILT_IN_ID, registerPanel, useLayouts } from "../src/lib/layouts";
import { useUndo } from "../src/lib/undo";
import { useStore } from "../src/store";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const open: Record<string, boolean> = {};
const listeners = new Set<() => void>();
const port = (id: string) => ({
  id,
  read: () => open[id],
  write: (value: boolean) => { open[id] = value; listeners.forEach((tell) => tell()); },
  subscribe: (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
});
let stops: (() => void)[] = [];

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys))));
}

function press(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  localStorage.clear();
  for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
  Object.assign(open, { "create.tasks": false, "create.settings": false, help: false });
  useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
  useStore.setState({ section: "create" });
  stops = ["create.tasks", "create.settings", "help"].map((id) => registerPanel(port(id)));
});

afterEach(() => {
  stops.forEach((stop) => stop());
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
});

describe("the frame's keys", () => {
  it("switches to the layout of a slot by Alt+N, by the key's place whatever it types", async () => {
    port("create.settings").write(true);
    useLayouts.getState().saveAs("Wide");
    const wide = useLayouts.getState().kept.custom[0].id;
    useLayouts.getState().apply(BUILT_IN_ID);
    for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
    await mount();

    const second = press({ key: "™", code: "Digit2", altKey: true });
    expect(useLayouts.getState().kept.active).toBe(wide);
    expect(open["create.settings"]).toBe(true);
    expect(second.defaultPrevented).toBe(true);

    press({ key: "1", code: "Digit1", altKey: true });
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);
    expect(open["create.settings"]).toBe(false);
  });

  it("leaves Alt+5, Alt+Shift+2 and Alt+2 typed into a field alone", async () => {
    port("create.settings").write(true);
    useLayouts.getState().saveAs("Wide");
    useLayouts.getState().apply(BUILT_IN_ID);
    await mount();

    expect(press({ key: "5", code: "Digit5", altKey: true }).defaultPrevented).toBe(false);
    press({ key: "@", code: "Digit2", altKey: true, shiftKey: true });
    const field = document.createElement("input");
    document.body.append(field);
    press({ key: "2", code: "Digit2", altKey: true }, field);
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);
  });

  it("keeps Alt+N to the Create section, where the layouts' tabs are", async () => {
    port("create.settings").write(true);
    useLayouts.getState().saveAs("Wide");
    useLayouts.getState().apply(BUILT_IN_ID);
    useStore.setState({ section: "library" });
    await mount();
    expect(press({ key: "2", code: "Digit2", altKey: true }).defaultPrevented).toBe(false);
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);
  });

  it("takes back the last notice by Ctrl+Z, and leaves Ctrl+Z to a text field and to an empty list", async () => {
    await mount();
    const first = vi.fn();
    const last = vi.fn();
    useUndo.getState().offer({ words: { key: "frame.layout.applied" }, undo: first });
    useUndo.getState().offer({ words: { key: "frame.layout.applied" }, undo: last });

    const field = document.createElement("textarea");
    document.body.append(field);
    expect(press({ key: "z", code: "KeyZ", ctrlKey: true }, field).defaultPrevented).toBe(false);
    expect(last).not.toHaveBeenCalled();

    expect(press({ key: "я", code: "KeyZ", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    press({ key: "z", code: "KeyZ", ctrlKey: true });
    expect(first).toHaveBeenCalledTimes(1);
    expect(useUndo.getState().items).toHaveLength(0);
    expect(press({ key: "z", code: "KeyZ", ctrlKey: true }).defaultPrevented).toBe(false);
  });
});
