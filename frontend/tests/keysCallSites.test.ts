import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import en from "../src/locales/en.json";
import type { ModelCard } from "../src/lib/art";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { start } = await import("../src/components/create/sections/lora/watch");
const { useLora } = await import("../src/components/create/sections/lora/store");
const { useCreate } = await import("../src/components/create/createStore");
const { useFeed } = await import("../src/components/create/feedStore");
const { default: FeedCommands } = await import("../src/components/create/FeedCommands");
const { resetAllKeys, setKeys } = await import("../src/lib/keyStore");
const { useStore } = await import("../src/store");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = {
  id: "m", name: "m", engine: "mock", engine_name: "Mock", family: "krea2", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
} as ModelCard;

let prompt: HTMLTextAreaElement;
let opened: Mock<(quick: boolean) => void>;
let stepped: Mock<(dir: "older" | "newer") => void>;
let root: Root | undefined;

const key = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  prompt.dispatchEvent(event);
  return event;
};

beforeEach(async () => {
  resetAllKeys();
  useStore.setState({ section: "create" });
  useCreate.setState({ models: [card], modelId: "m" });
  opened = vi.fn<(quick: boolean) => void>();
  stepped = vi.fn<(dir: "older" | "newer") => void>();
  useLora.setState({ loadRecent: vi.fn(), load: vi.fn(async () => undefined), applyModel: vi.fn(), open: opened });
  useFeed.setState({ stepPrompt: stepped });
  start();
  const box = document.createElement("div");
  box.className = "cr-composer";
  prompt = document.createElement("textarea");
  box.append(prompt);
  document.body.append(box);
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(FeedCommands, { tasks: [], unit: null }))));
});

afterEach(() => {
  act(() => root?.unmount());
  resetAllKeys();
  document.querySelectorAll(".cr-composer").forEach((node) => node.remove());
});

describe("Quick LoRA in the prompt field (the real handler)", () => {
  it("opens on Alt+L", () => {
    const event = key({ key: "l", code: "KeyL", altKey: true });
    expect(opened).toHaveBeenCalledWith(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a plain L alone when it is the stored key: the letter is typed", () => {
    setKeys("prompt-lora", ["L"]);
    const event = key({ key: "l", code: "KeyL" });
    expect(opened).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("the palette rows of the real commands", () => {
  it("shows Alt+L beside the LoRA command and Esc beside clear the selection", async () => {
    const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => useFeed.setState({ selection: { ...useFeed.getState().selection, cells: ["a"] } }));
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(FeedCommands, { tasks: [], unit: null }), createElement(CommandPalette, { onClose: () => undefined }))));
    const rows = Array.from(document.querySelectorAll('[role="option"]'));
    const keyOf = (text: string) => rows.find((row) => row.textContent?.includes(text))?.querySelector("kbd")?.textContent;
    expect(rows.filter((row) => row.querySelector("kbd")?.textContent === "Alt+L").length).toBe(1);
    expect(keyOf(en.create.feed.cmd.clear)).toBe("Esc");
  });
});

describe("the task list command", () => {
  it("lists every panel of Create under 'panel' and only shows the task list: run twice it stays open", async () => {
    const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => useCreate.setState({ tasksOpen: false }));
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys), createElement(FeedCommands, { tasks: [], unit: null }), createElement(CommandPalette, { onClose: () => undefined }))));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const search = async () => {
      const input = document.querySelector<HTMLInputElement>("input[aria-label]")!;
      await act(async () => { setter.call(input, "panel"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    };
    const row = (name: string) => Array.from(document.querySelectorAll('[role="option"]')).find((li) => li.textContent?.includes(`Show panel: ${name}`));
    await search();
    expect(row("Settings")).toBeDefined();
    expect(row("Tasks")).toBeDefined();
    for (let round = 0; round < 2; round += 1) {
      await act(async () => row("Tasks")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(useCreate.getState().tasksOpen).toBe(true);
      await search();
    }
  });
});

describe("prompt history in the prompt field (the real handler)", () => {
  it("steps back on Alt+Up and forward on Alt+Down", () => {
    expect(key({ key: "ArrowUp", code: "ArrowUp", altKey: true }).defaultPrevented).toBe(true);
    expect(stepped).toHaveBeenLastCalledWith("older");
    key({ key: "ArrowDown", code: "ArrowDown", altKey: true });
    expect(stepped).toHaveBeenLastCalledWith("newer");
  });

  it("leaves a plain letter alone when it is the stored key", () => {
    setKeys("create-feed-prompt-older", ["J"]);
    setKeys("create-feed-prompt-newer", ["K"]);
    expect(key({ key: "j", code: "KeyJ" }).defaultPrevented).toBe(false);
    expect(key({ key: "k", code: "KeyK" }).defaultPrevented).toBe(false);
    expect(stepped).not.toHaveBeenCalled();
  });
});
