import { createElement, act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance, type i18n as I18n } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import type { Card } from "../src/lib/catalog";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { default: KeysSection } = await import("../src/components/settings/KeysSection");
const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
const { default: ModelTile } = await import("../src/components/models/ModelTile");
const { usePicks } = await import("../src/components/models/picksStore");
const { feedKey } = await import("../src/components/create/feedLogic");
const { MINE_KEYS, MINE_LOOSE } = await import("../src/components/models/modelsLogic");
const { keysOf, pickKey, resetAllKeys, setKeys, setRecording } = await import("../src/lib/keyStore");
const { plainEverywhere, mustAction } = await import("../src/lib/keymap");
const { useStore } = await import("../src/store");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let i18n: I18n;

const mount = async <P extends object>(element: ComponentType<P>, props: P = {} as P) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(element, props))));
};

beforeEach(async () => {
  localStorage.clear();
  resetAllKeys();
  useStore.setState({ section: "home", stage: "ready" });
  i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = "";
  resetAllKeys();
  setRecording(false);
});

const press = (key: string, code: string, init: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init });
const keydown = (target: EventTarget, key: string, code: string, init: KeyboardEventInit = {}) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init })); });
const row = (id: string) => document.querySelector(`[data-action="${id}"]`) as HTMLElement;
const click = (el: Element | null) => act(async () => { el?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const resetButton = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label^="Back to the default"]');
const addButton = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label^="Add a key"]');

describe("reset of one action checks its defaults (item 1)", () => {
  it("refuses to give Delete back its Del when Clear the selection holds it now", async () => {
    await mount(KeysSection);
    await act(async () => { setKeys("feed-delete", []); setKeys("feed-clear-selection", ["Escape", "Delete"]); });
    await click(resetButton("feed-delete"));
    expect(keysOf("feed-delete")).toEqual([]);
    expect(keysOf("feed-clear-selection")).toEqual(["Escape", "Delete"]);
    const alert = row("feed-delete").querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("The default Del is now taken by: Clear the selection");
  });

  it("refuses to give the palette back Ctrl+K when Settings holds it now", async () => {
    await mount(KeysSection);
    await act(async () => { setKeys("palette", []); setKeys("settings", ["Ctrl+,", "Ctrl+K"]); });
    await click(resetButton("palette"));
    expect(keysOf("palette")).toEqual([]);
    expect(row("palette").querySelector('[role="alert"]')?.textContent).toContain("Settings");
  });

  it("resets when the defaults are free", async () => {
    await mount(KeysSection);
    await act(async () => { setKeys("feed-delete", []); });
    await click(resetButton("feed-delete"));
    expect(keysOf("feed-delete")).toEqual(["Delete"]);
    expect(row("feed-delete").querySelector('[role="alert"]')).toBeNull();
  });

  it("marks red a key two actions of one area hold already, on both rows", async () => {
    await mount(KeysSection);
    await act(async () => { setKeys("feed-mark", ["Space", "Delete"]); });
    const mark = row("feed-mark").querySelector('[data-conflict="red"]');
    expect(mark?.textContent).toContain("Del");
    expect(mark?.getAttribute("title")).toContain("Delete");
    expect(row("feed-delete").querySelector('[data-conflict="red"]')?.getAttribute("title")).toContain("Mark");
    expect(row("feed-mark").querySelectorAll('[data-conflict="red"]').length).toBe(1);
  });
});

describe("the note under a row: refusals red, neutral notes yellow", () => {
  const tone = (id: string) => row(id).querySelector('[role="alert"]');

  it("a refusal for a key the area already reads is red with the stop icon", async () => {
    await mount(KeysSection);
    await click(addButton("feed-mark"));
    await keydown(window, "a", "KeyA", { ctrlKey: true });
    expect(tone("feed-mark")?.getAttribute("data-tone")).toBe("bad");
    expect(tone("feed-mark")?.className).toContain("--color-bad");
    expect(tone("feed-mark")?.querySelector("svg")).not.toBeNull();
  });

  it("the refusals of a plain key and of a reset are red too", async () => {
    await mount(KeysSection);
    await click(addButton("palette"));
    await keydown(window, "r", "KeyR");
    expect(tone("palette")?.getAttribute("data-tone")).toBe("bad");
    await click(addButton("prompt-lora"));
    await keydown(window, "l", "KeyL");
    expect(tone("prompt-lora")?.getAttribute("data-tone")).toBe("bad");
    await act(async () => { setKeys("feed-delete", []); setKeys("feed-clear-selection", ["Escape", "Delete"]); });
    await click(resetButton("feed-delete"));
    expect(tone("feed-delete")?.getAttribute("data-tone")).toBe("bad");
  });

  it("a key the action already has is a yellow note, not a refusal", async () => {
    await mount(KeysSection);
    await click(addButton("palette"));
    await keydown(window, "k", "KeyK", { ctrlKey: true });
    expect(tone("palette")?.getAttribute("data-tone")).toBe("warn");
    expect(tone("palette")?.className).toContain("--color-warn");
  });
});

describe("a plain key for an action of Everywhere (item 3)", () => {
  it("the rule: plain keys refused, the action's own default allowed", () => {
    expect(plainEverywhere(mustAction("palette"), "R")).toBe(true);
    expect(plainEverywhere(mustAction("palette"), "Shift+R")).toBe(true);
    expect(plainEverywhere(mustAction("palette"), "Ctrl+Shift+P")).toBe(false);
    expect(plainEverywhere(mustAction("palette"), "F9")).toBe(false);
    expect(plainEverywhere(mustAction("shortcuts"), "?")).toBe(false);
    expect(plainEverywhere(mustAction("feed-mark"), "R")).toBe(false);
  });

  it("the editor refuses R for the palette and names why", async () => {
    await mount(KeysSection);
    await click(addButton("palette"));
    await keydown(window, "r", "KeyR");
    expect(keysOf("palette")).toEqual(["Ctrl+K"]);
    expect(row("palette").querySelector('[role="alert"]')?.textContent).toContain("would be typed into every field");
  });

  it("the editor takes ? back for the keys list after it was removed", async () => {
    await mount(KeysSection);
    await act(async () => { setKeys("shortcuts", []); });
    await click(addButton("shortcuts"));
    await keydown(window, "?", "Slash", { shiftKey: true });
    expect(keysOf("shortcuts")).toEqual(["?"]);
  });

  it("typing a stored plain key of the palette into its search field does not close it", async () => {
    await mount(Hotkeys);
    setKeys("palette", ["Ctrl+K", "R"]);
    await keydown(window, "k", "KeyK", { ctrlKey: true });
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Commands"]');
    expect(search).not.toBeNull();
    await keydown(search!, "r", "KeyR");
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await keydown(search!, "k", "KeyK", { ctrlKey: true });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe("an exact key of any action wins over Shift taken off (item 2)", () => {
  const order = ["a", "b", "c"];

  it("feed: Mark on Shift+ArrowDown marks instead of extending the walk", () => {
    setKeys("feed-mark", ["Shift+ArrowDown"]);
    expect(feedKey(order, "b", press("ArrowDown", "ArrowDown", { shiftKey: true }), false)).toEqual({ do: "toggle", id: "b" });
  });

  it("feed: Delete on Shift+Space deletes instead of marking", () => {
    setKeys("feed-delete", ["Shift+Space"]);
    expect(feedKey(order, "b", press(" ", "Space", { shiftKey: true }), false)).toEqual({ do: "remove" });
    expect(feedKey(order, "b", press(" ", "Space"), false)).toEqual({ do: "toggle", id: "b" });
  });

  it("feed: Shift on the default keys still extends", () => {
    expect(feedKey(order, "b", press("ArrowDown", "ArrowDown", { shiftKey: true }), false)).toEqual({ do: "focus", id: "c", extend: true });
    expect(feedKey(order, "b", press("ArrowDown", "ArrowDown"), false)).toEqual({ do: "focus", id: "c", extend: false });
  });

  it("My models: Several on Shift+Space is Several, not a tick", () => {
    setKeys("models-several", ["Shift+Space"]);
    expect(pickKey(press(" ", "Space", { shiftKey: true }), MINE_KEYS, MINE_LOOSE)).toEqual({ id: "models-several", extend: false });
    expect(pickKey(press(" ", "Space"), MINE_KEYS, MINE_LOOSE)).toEqual({ id: "models-mark", extend: false });
    expect(pickKey(press("ArrowDown", "ArrowDown", { shiftKey: true }), MINE_KEYS, MINE_LOOSE)).toEqual({ id: "models-down", extend: true });
    setKeys("models-several", ["B"]);
    expect(pickKey(press(" ", "Space", { shiftKey: true }), MINE_KEYS, MINE_LOOSE)).toEqual({ id: "models-mark", extend: true });
  });

  it("a model tile runs one action per press: open on Shift+Space opens and does not tick", async () => {
    const toggle = vi.fn();
    const download = vi.fn();
    const onOpen = vi.fn();
    usePicks.setState({ toggle, download });
    const card = { source: "s", id: "1", name: "One", author: null, kind: "lora", sub_kind: null, base: null, family: null, adult_level: 0, cover: null, downloads: null, likes: null, updated: null, access: null, url: "", installed: null } as unknown as Card;
    await mount(ModelTile, { card, families: [], tile: 200, adult: false, owned: null, ignored: { model: false, versions: new Set<string>() }, favourite: false, onOpen, onMenu: vi.fn() });
    setKeys("models-open", ["Enter", "Shift+Space"]);
    const tile = document.querySelector("[data-tile]")!;
    await keydown(tile, " ", "Space", { shiftKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(toggle).not.toHaveBeenCalled();
    await keydown(tile, " ", "Space");
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
