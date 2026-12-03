import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import en from "../src/locales/en.json";
import type { ModelCard } from "../src/lib/art";
import type { ModelInstall } from "../src/components/create/useModelInstall";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.mock("../src/components/create/ModelFit", () => ({ default: () => null }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { start } = await import("../src/components/create/sections/lora/watch");
const { useLora } = await import("../src/components/create/sections/lora/store");
const { useCreate } = await import("../src/components/create/createStore");
const { useFeed } = await import("../src/components/create/feedStore");
const { default: FeedCommands } = await import("../src/components/create/FeedCommands");
const { default: Panel } = await import("../src/components/create/Panel");
const { default: KeysList } = await import("../src/components/shell/KeysList");
const { useFrame } = await import("../src/lib/frame");
const { resetAllKeys, setKeys } = await import("../src/lib/keyStore");
const { OPEN_HELP_EVENT } = await import("../src/lib/settingsNav");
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
let host: HTMLDivElement;
let i18n: ReturnType<typeof createInstance>;

const install: ModelInstall = {
  status: null, downloading: false, asking: null, error: null, statusError: null,
  clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(), view: vi.fn(),
};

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
  i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(FeedCommands, { tasks: [], unit: null }))));
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  useFrame.getState().closeHelp();
  resetAllKeys();
  document.querySelectorAll(".cr-composer").forEach((node) => node.remove());
});

describe("the Create settings panel and key list", () => {
  it("reflects the focused help control's live remap and leaves unassigned controls without a shortcut", async () => {
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const generalHelp = vi.fn();
    window.addEventListener(OPEN_HELP_EVENT, generalHelp, { once: true });
    await act(async () => root!.render(createElement(I18nextProvider, { i18n },
      createElement(Hotkeys), createElement(Panel, { model: undefined, open: true, install }))));
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const help = button(en.frame.hints.panel);
    const pressHelp = (target: HTMLButtonElement, key: string) => {
      const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true });
      target.focus();
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(help.title).toBe(`${en.frame.hints.panel} (F1)`);
    expect(button(en.frame.panel.detach).title).toBe(en.frame.panel.detach);
    expect(button(en.create.closeSettings).title).toBe(en.create.closeSettings);
    await act(async () => setKeys("help", ["F4"]));
    expect(help.title).toBe(`${en.frame.hints.panel} (F4)`);
    await act(async () => {
      expect(pressHelp(help, "F1")).toBe(false);
      expect(pressHelp(help, "F4")).toBe(true);
      expect(generalHelp).not.toHaveBeenCalled();
      expect(pressHelp(button(en.frame.panel.detach), "F4")).toBe(true);
    });
    expect(useFrame.getState()).toMatchObject({ helpOpen: true, helpTopic: "settings" });
    expect(generalHelp).toHaveBeenCalledOnce();
    await act(async () => setKeys("help", []));
    expect(help.title).toBe(en.frame.hints.panel);
    expect(pressHelp(help, "F4")).toBe(false);
  });

  it("shows live bindings under their own areas and retains Escape for closing the list", async () => {
    const close = vi.fn();
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(KeysList, { onClose: close }))));
    const row = (id: string) => host.querySelector(`[data-action="${id}"]`)!;
    const keyOf = (id: string) => row(id).querySelector("kbd")?.textContent;
    expect(keyOf("create-go")).toBe("Ctrl+Enter");
    expect(keyOf("prompt-create")).toBe("Ctrl+Enter");
    await act(async () => {
      setKeys("create-go", ["J"]);
      setKeys("prompt-create", []);
      setKeys("feed-clear-selection", []);
    });
    expect(row("create-go").closest("section")?.getAttribute("aria-label")).toBe(en.keys.area.feed);
    expect(keyOf("create-go")).toBe("J");
    expect(row("prompt-create").closest("section")?.getAttribute("aria-label")).toBe(en.keys.area.prompt);
    expect(keyOf("prompt-create")).toBeUndefined();
    expect(row("prompt-create").textContent).toContain(en.keys.noKey);
    expect(Array.from(host.querySelectorAll("kbd")).at(-1)?.textContent).toBe("Esc");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    expect(close).toHaveBeenCalledOnce();
  });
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
  it("unbound panel commands do not borrow another area's binding", async () => {
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const { default: Lightbox } = await import("../src/components/viewer/Lightbox");
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const draft = "An unfinished image prompt";
    const before = useCreate.getState();
    const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const items = [{ id: "a", prompt: "A lake", width: 64, height: 64, remote: { file: image, thumb: image } }];
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const search = async (label: string) => {
      const field = host.querySelector<HTMLInputElement>("[data-command-palette] input")!;
      expect(document.activeElement).toBe(field);
      await act(async () => {
        setter.call(field, label);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const row = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((option) => option.firstElementChild?.textContent === label);
      expect(row).toBeDefined();
      return row!;
    };
    const tasksLabel = i18n.t("keys.showPanel", { name: i18n.t("create.tasks") });
    const detailsLabel = i18n.t("keys.showPanel", { name: i18n.t("viewer.parameters") });

    try {
      prompt.value = draft;
      await act(async () => {
        useCreate.setState({ tasksOpen: false, prompt: draft });
        root!.render(createElement(I18nextProvider, { i18n },
          createElement(Hotkeys),
          createElement(FeedCommands, { tasks: [], unit: null }),
          createElement(Lightbox, { items, currentId: "a", onChange: vi.fn(), onClose: vi.fn() })));
      });
      prompt.focus();
      for (let round = 0; round < 2; round += 1) {
        await act(async () => {
          expect(key({ key: "k", code: "KeyK", ctrlKey: true }).defaultPrevented).toBe(true);
        });
        const details = await search(detailsLabel);
        expect(details.querySelector("kbd")?.textContent).toBe(round === 0 ? "I" : "F4");
        if (round === 0) {
          await act(async () => setKeys("viewer-panel", ["F4"]));
          expect(details.querySelector("kbd")?.textContent).toBe("F4");
        }
        const tasks = await search(tasksLabel);
        expect(tasks.querySelector("kbd")).toBeNull();
        await act(async () => tasks.click());
        expect(host.querySelector("[data-command-palette]")).toBeNull();
        expect(useCreate.getState()).toMatchObject({ tasksOpen: true, prompt: draft });
        expect(prompt.value).toBe(draft);
        expect(document.activeElement).toBe(prompt);
      }
    } finally {
      await act(async () => useCreate.setState({ tasksOpen: before.tasksOpen, prompt: before.prompt }));
    }
  });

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
