import { createElement, act, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryStatus, WorkSummary } from "../src/lib/art";
import type { PanelGeometry } from "../src/lib/layouts";
import type { Command } from "../src/lib/commands";
import type { TaskView } from "../src/components/create/createStore";
import en from "../src/locales/en.json";
import es from "../src/locales/es.json";
import fr from "../src/locales/fr.json";
import pt from "../src/locales/pt.json";
import zh from "../src/locales/zh.json";

vi.stubGlobal("fetch", () => new Promise(() => {}));
vi.stubGlobal("__APP_VERSION__", "0.0.0");
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

const { default: UndoHost } = await import("../src/components/shell/UndoHost");
const { default: LayoutMenu } = await import("../src/components/shell/LayoutMenu");
const { default: LayoutTabs } = await import("../src/components/shell/LayoutTabs");
const { default: HelpPanel } = await import("../src/components/shell/HelpPanel");
const { default: PanelHelp } = await import("../src/components/shell/PanelHelp");
const { default: AccentPicker } = await import("../src/components/settings/AccentPicker");
const { default: MemorySection } = await import("../src/components/settings/MemorySection");
const { api, ApiError } = await import("../src/lib/api");
const { art, ArtError } = await import("../src/lib/art");
const { putSwatchTokens, token } = await import("./themeTokens");
const { default: Rail } = await import("../src/components/shell/Rail");
const { default: TopBar } = await import("../src/components/shell/TopBar");
const { default: Hint } = await import("../src/components/Hint");
const { useUndo } = await import("../src/lib/undo");
const { BUILT_IN_ID, registerPanel, useLayouts } = await import("../src/lib/layouts");
const { useFrame, applyHints } = await import("../src/lib/frame");
const { NVIDIA_DRIVER_FLOOR } = await import("../src/lib/helpTopics");
const { onOpenNews } = await import("../src/lib/studioHub");
const { useStore } = await import("../src/store");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

async function mount(...parts: FunctionComponent[]) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, ...parts.map((part, at) => createElement(part, { key: at })))));
  return i18n;
}

const click = (element: Element | null | undefined) => act(async () => {
  if (!element) throw new Error("nothing to click");
  (element as HTMLElement).click();
});
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const byText = (selector: string, text: string) => Array.from(document.querySelectorAll(selector)).find((element) => element.textContent?.includes(text));
const named = (label: string) => document.querySelector(`[aria-label="${label}"]`);

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
  useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
  useFrame.setState({ helpOpen: false, helpTopic: null, helpQuery: "", rail: "auto", width: null, hints: true });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("the notice with Undo in the window", () => {
  it("shows the words, takes the action back by its button and leaves", async () => {
    await mount(UndoHost);
    const undo = vi.fn();
    await act(async () => { useUndo.getState().offer({ words: { key: "frame.layout.removed", values: { name: "Wide" } }, undo }); });
    expect(document.querySelector("[data-undo-notice]")?.textContent).toContain("The layout “Wide” was deleted.");
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-undo-notice]")).toBeNull();
  });

  it("is made final by its cross without the action being taken back", async () => {
    await mount(UndoHost);
    const undo = vi.fn();
    const commit = vi.fn();
    await act(async () => { useUndo.getState().offer({ words: { key: "frame.layout.applied" }, undo, commit }); });
    await click(named("Close the notice"));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(undo).not.toHaveBeenCalled();
  });
});

describe("the narrow header overflow", () => {
  it("keeps the command palette and dock available, and reaches secondary commands by keyboard or click", async () => {
    const stage = useStore.getState().stage;
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 375, 56));
    const news = vi.fn();
    const stopNews = onOpenNews(news);
    const press = async (target: EventTarget, key: string) => act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    try {
      useStore.getState().setStage("ready");
      await mount(TopBar);
      const trigger = named("More");
      expect(document.querySelector("header")?.dataset.headerLevel).toBe("narrow");
      expect(named("Commands")).not.toBeNull();
      expect(document.querySelector("header #dock-slot")).not.toBeNull();
      expect(trigger).not.toBeNull();

      (trigger as HTMLElement).focus();
      await press(trigger!, "ArrowDown");
      const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
      expect(items.map((item) => item.textContent)).toEqual(["What's new", "Help", "Settings"]);
      expect(document.activeElement).toBe(items[0]);
      await press(items[0], "End");
      expect(document.activeElement).toBe(items[2]);
      await press(items[2], "Escape");
      expect(document.activeElement).toBe(trigger);
      expect(trigger?.getAttribute("aria-expanded")).toBe("false");

      await click(trigger);
      await act(async () => { (named("Commands") as HTMLElement).focus(); });
      expect(trigger?.getAttribute("aria-expanded")).toBe("false");

      await click(trigger);
      await click(byText('[role="menuitem"]', "Help"));
      expect(useFrame.getState().helpOpen).toBe(true);
      expect(document.activeElement).toBe(trigger);

      await click(trigger);
      await click(byText('[role="menuitem"]', "What's new"));
      expect(news).toHaveBeenCalledOnce();
    } finally {
      bounds.mockRestore();
      stopNews();
      await act(async () => useStore.getState().setStage(stage));
    }
  });
});

describe("the layouts in the header", () => {
  const open: Record<string, boolean> = { "create.tasks": false, "create.settings": false, help: false };
  const listeners = new Set<() => void>();
  const set = (id: string, value: boolean) => act(async () => { open[id] = value; listeners.forEach((tell) => tell()); });
  let geometry: PanelGeometry;
  const writeGeometry = (value: PanelGeometry) => {
    geometry = value;
    listeners.forEach((tell) => tell());
  };
  let stops: (() => void)[] = [];
  beforeEach(() => {
    Object.assign(open, { "create.tasks": false, "create.settings": false, help: false });
    geometry = { dockWidth: 320 };
    stops = Object.keys(open).map((id) => registerPanel({
      id, read: () => open[id], write: (value) => { open[id] = value; listeners.forEach((tell) => tell()); },
      subscribe: (changed) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
      ...(id === "create.settings" ? { readGeometry: () => geometry, writeGeometry } : {}),
    }));
  });
  afterEach(() => stops.forEach((stop) => stop()));
  const Menu = () => createElement(LayoutMenu, { words: true });
  const button = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');

  it("names the layout in force and marks panels that differ from it with a dot", async () => {
    await mount(Menu);
    expect(button()?.textContent).toBe("Create");
    expect(document.querySelector("[data-layout-changed]")).toBeNull();
    await set("create.settings", true);
    expect(document.querySelector("[data-layout-changed]")).not.toBeNull();
    expect(button()?.getAttribute("aria-label")).toBe("Layout: Create, the panels differ from the saved layout");
  });

  it("saves the panels under a name, lists the layout with its keys and switches back", async () => {
    await mount(Menu, UndoHost);
    await set("create.settings", true);
    await click(button());
    const name = document.querySelector<HTMLInputElement>('input[aria-label="Name of the layout"]')!;
    await click(named("Save the layout"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Give the layout a name.");
    await type(name, "Wide");
    await click(named("Save the layout"));
    expect(button()?.textContent).toBe("Wide");
    expect(document.querySelector("[data-layout-changed]")).toBeNull();

    await click(button());
    const rows = Array.from(document.querySelectorAll('[role="menuitemradio"]')).map((row) => row.textContent);
    expect(rows).toEqual(["CreateAlt+1", "WideAlt+2"]);
    await click(byText('[role="menuitemradio"]', "Create"));
    expect(open["create.settings"]).toBe(false);
    expect(document.querySelector("[data-undo-notice]")?.textContent).toContain("The layout changed the panels.");
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(open["create.settings"]).toBe(true);
    expect(button()?.textContent).toBe("Wide");
  });

  it("deletes a layout at once, without a question, and offers Undo", async () => {
    await mount(Menu, UndoHost);
    await act(async () => { useLayouts.getState().saveAs("Mine"); });
    await click(button());
    await click(named("Delete the layout “Mine”"));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(useLayouts.getState().kept.custom).toEqual([]);
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(useLayouts.getState().kept.custom.map((layout) => layout.name)).toEqual(["Mine"]);
  });

  const tabs = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-layout-tabs] [role="tab"]'));

  it("marks a width-only change, offers Save and Revert in the palette, and reverts with Undo from the menu", async () => {
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    useLayouts.getState().saveAs("Wide");
    await mount(Menu, LayoutTabs, UndoHost, Hotkeys);
    const saveLabel = en.frame.layout.save.replace("{{name}}", "Wide");
    const revertLabel = en.frame.layout.revert;
    const togglePalette = () => act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const paletteOption = (label: string) => byText('[data-command-palette] [role="option"]', label);

    await togglePalette();
    expect(document.querySelector("[data-command-palette]")).not.toBeNull();
    expect(paletteOption(saveLabel)).toBeUndefined();
    expect(paletteOption(revertLabel)).toBeUndefined();
    await togglePalette();
    expect(document.querySelector("[data-command-palette]")).toBeNull();

    await act(async () => writeGeometry({ dockWidth: 420 }));
    expect(document.querySelector("[data-layout-changed]")).not.toBeNull();
    expect(tabs()[1].querySelector("[data-tab-changed]")).not.toBeNull();
    await togglePalette();
    expect(paletteOption(saveLabel)).toBeDefined();
    expect(paletteOption(revertLabel)).toBeDefined();
    await togglePalette();

    await click(button());
    const save = byText('[role="menuitem"]', saveLabel);
    const revert = byText('[role="menuitem"]', revertLabel);
    expect(save).toHaveProperty("disabled", false);
    expect(revert).toHaveProperty("disabled", false);
    await click(revert);
    expect(geometry.dockWidth).toBe(320);
    expect(document.querySelector("[data-layout-changed]")).toBeNull();
    expect(tabs()[1].querySelector("[data-tab-changed]")).toBeNull();
    expect(document.querySelector("[data-undo-notice]")?.textContent).toContain(en.frame.layout.reverted);
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(geometry.dockWidth).toBe(420);
    expect(document.querySelector("[data-layout-changed]")).not.toBeNull();
    expect(tabs()[1].querySelector("[data-tab-changed]")).not.toBeNull();
  });

  it.each([
    { id: "wide", name: "Wide", panels: { "create.settings": false } },
    { id: "wide", name: "Wide", panels: { "create.settings": false }, geometry: { "create.settings": { dockWidth: 320 } } },
  ])("ignores a position change outside the saved geometry: %j", async (saved) => {
    useLayouts.setState({ kept: { custom: [saved], active: saved.id } });
    await mount(Menu, LayoutTabs);
    await act(async () => writeGeometry({ dockWidth: 320, x: 200 }));
    expect(document.querySelector("[data-layout-changed]")).toBeNull();
    expect(tabs()[1].querySelector("[data-tab-changed]")).toBeNull();
    await click(button());
    expect(byText('[role="menuitem"]', en.frame.layout.save.replace("{{name}}", "Wide"))).toHaveProperty("disabled", true);
    expect(byText('[role="menuitem"]', en.frame.layout.revert)).toHaveProperty("disabled", true);
  });

  it("shows the layouts as tabs at the top of the section, switches by a click and offers Undo", async () => {
    await mount(LayoutTabs, UndoHost);
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    await set("create.settings", true);
    await act(async () => { useLayouts.getState().saveAs("Wide"); });
    expect(document.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Layouts");
    expect(tabs().map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["Create", "false"], ["Wide", "true"]]);
    expect(tabs()[1].title).toBe("Wide (Alt+2)");

    await click(tabs()[0]);
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);
    expect(open["create.settings"]).toBe(false);
    expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[data-undo-notice]")?.textContent).toContain("The layout changed the panels.");
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(open["create.settings"]).toBe(true);
    expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  });

  it("marks the tab in force with a dot while the panels differ from it, and moves along the tabs by the arrows", async () => {
    await mount(LayoutTabs);
    await act(async () => { useLayouts.getState().saveAs("Wide"); });
    await click(tabs()[0]);
    expect(document.querySelector("[data-tab-changed]")).toBeNull();
    await set("create.settings", true);
    expect(tabs()[0].querySelector("[data-tab-changed]")).not.toBeNull();
    expect(tabs()[0].getAttribute("aria-label")).toBe("Create (Alt+1), the panels differ from the saved layout");
    tabs()[0].focus();
    await act(async () => { tabs()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(document.activeElement).toBe(tabs()[1]);
  });
});

it("loads saved Settings geometry and saves and restores it from the menu on the same host", async () => {
  localStorage.setItem("fl:create.settings:on", "1");
  localStorage.setItem("fl:create.settings:pos", JSON.stringify({ x: 900, y: 580 }));
  const { useFramePanels, useSettingsGeometry } = await import("../src/components/shell/framePanels");
  expect(useSettingsGeometry.getState().geometry).toEqual({ placement: "floating", x: 900, y: 580 });
  const { default: Panel } = await import("../src/components/create/Panel");
  const { useCreate } = await import("../src/components/create/createStore");
  const { useModelInstall } = await import("../src/components/create/useModelInstall");
  const { panelOpen, prompt } = useCreate.getState();
  const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(500);
  const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
  const Settings = () => {
    useFramePanels();
    const open = useCreate((state) => state.panelOpen);
    const install = useModelInstall(() => {});
    return createElement(Panel, { model: undefined, open, install });
  };
  try {
    useCreate.getState().set({ panelOpen: true, prompt: "Keep this Create draft" });
    await mount(Settings, () => createElement(LayoutMenu, { words: true }), UndoHost, () => createElement("button", { id: "outside-settings" }));
    const host = document.querySelector<HTMLElement>(".cr-panel")!;
    const position = () => [host.style.left, host.style.top];
    const raw = () => useLayouts.getState().nowGeometry?.["create.settings"];
    const saved = () => useLayouts.getState().kept.custom[0].geometry?.["create.settings"];
    expect(host.classList.contains("cr-float")).toBe(true);
    expect(position()).toEqual(["212px", "216px"]);
    expect([host.style.maxWidth, host.style.maxHeight]).toEqual(["calc(100% - 216px)", "calc(100% - 220px)"]);
    await act(async () => { useLayouts.getState().saveAs("Floating Settings"); });
    expect(saved()).toEqual({
      placement: "floating", x: 900, y: 580,
    });
    expect(localStorage.getItem("fl:create.settings:pos")).toBe('{"x":900,"y":580}');

    width.mockReturnValue(1200);
    height.mockReturnValue(800);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(position()).toEqual(["900px", "580px"]);
    const pointer = (target: EventTarget, event: string, clientX: number, clientY: number) => act(async () => {
      target.dispatchEvent(new MouseEvent(event, { bubbles: true, button: 0, clientX, clientY }));
    });
    await pointer(host.querySelector(".cr-panel-head")!, "pointerdown", 920, 590);
    await pointer(window, "pointermove", 220, 160);
    await pointer(window, "pointerup", 220, 160);
    expect(position()).toEqual(["200px", "150px"]);

    const changedMenuLabel = `Layout: Floating Settings, ${en.frame.layout.changed}`;
    await click(named(changedMenuLabel));
    await click(byText('[role="menuitem"]', en.frame.layout.save.replace("{{name}}", "Floating Settings")));
    expect(saved()).toEqual({ placement: "floating", x: 200, y: 150 });
    expect(document.querySelector("[data-layout-changed]")).toBeNull();
    expect(document.querySelector("[data-undo-notice]")?.textContent).toContain(en.frame.layout.saved.replace("{{name}}", "Floating Settings"));
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(saved()).toEqual({ placement: "floating", x: 900, y: 580 });
    expect(position()).toEqual(["200px", "150px"]);

    await click(named(en.frame.panel.dock));
    expect(raw()).toEqual({ placement: "dock", x: 200, y: 150 });

    await click(named(changedMenuLabel));
    await click(byText('[role="menuitem"]', en.frame.layout.revert));
    expect(position()).toEqual(["900px", "580px"]);
    await click(byText("[data-undo-notice] button", "Undo"));
    expect(host.classList.contains("cr-float")).toBe(false);
    expect(raw()).toEqual({ placement: "dock", x: 200, y: 150 });
    await click(named(en.frame.panel.detach));
    expect(position()).toEqual(["200px", "150px"]);

    const outside = document.querySelector<HTMLButtonElement>("#outside-settings")!;
    outside.focus();
    await act(async () => { useLayouts.getState().apply(BUILT_IN_ID); });
    expect(host.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(outside);
    expect(raw()).toEqual({ placement: "floating", x: 200, y: 150 });
    expect(document.querySelector(".cr-panel")).toBe(host);
    expect(useCreate.getState().prompt).toBe("Keep this Create draft");
  } finally {
    width.mockRestore();
    height.mockRestore();
    await act(async () => {
      useSettingsGeometry.getState().write({ placement: "dock" });
      useCreate.getState().set({ panelOpen, prompt });
    });
  }
});

describe("the Create panel rails", () => {
  const tasks: TaskView[] = ["First rail task", "Second rail task"].map((prompt, at) => ({
    id: `rail-${at}`, prompt, operation: "create", model: "test", units: [],
  }));
  let CreateScreen: FunctionComponent;
  let useCreate: typeof import("../src/components/create/createStore").useCreate;
  let useFeed: typeof import("../src/components/create/feedStore").useFeed;
  let useFeedSearch: typeof import("../src/components/create/search/feedSearch").useFeedSearch;
  let previousCreate: ReturnType<typeof useCreate.getState>;
  let previousFeed: ReturnType<typeof useFeed.getState>;
  let previousSearch: ReturnType<typeof useFeedSearch.getState>;

  beforeEach(async () => {
    ({ default: CreateScreen } = await import("../src/components/create/CreateScreen"));
    ({ useCreate } = await import("../src/components/create/createStore"));
    ({ useFeed } = await import("../src/components/create/feedStore"));
    ({ useFeedSearch } = await import("../src/components/create/search/feedSearch"));
    previousCreate = useCreate.getState();
    previousFeed = useFeed.getState();
    previousSearch = useFeedSearch.getState();
    useFeedSearch.getState().closeSearch();
    useCreate.setState({ tasks, activeTask: tasks[0].id, groupByTask: true, panelOpen: true, tasksOpen: true });
    useFeed.setState({ density: "compact", selection: { cells: [], anchor: null } });
  });

  afterEach(async () => {
    await act(async () => {
      useFeedSearch.getState().closeSearch();
      useFeedSearch.setState(previousSearch, true);
      useCreate.setState(previousCreate, true);
      useFeed.setState(previousFeed, true);
    });
  });

  it("toggles each panel from its own rail without replacing its content or disturbing its neighbor", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(join(import.meta.dirname, "..", "src", "components", "create", "create.css"), "utf8");
    document.body.append(style);
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
    try {
      await mount(CreateScreen, HelpPanel);
      const settings = document.querySelector<HTMLElement>(".cr-panel")!;
      const strip = document.querySelector<HTMLElement>(".cr-strip")!;
      const settingsButton = document.querySelector(`.cr-rail-left button[aria-label="${en.create.settings}"]`);
      const tasksButton = document.querySelector(`.cr-rail-right button[aria-label="${en.create.tasks}"]`);
      const helpButton = strip.querySelector(`button[aria-label="${en.frame.help.title}"]`);
      const task = strip.querySelector('[aria-current="true"]');
      const widths = () => [getComputedStyle(settings).width, getComputedStyle(strip).width];
      await click(named(en.create.form.presets));
      const draft = named(en.create.form.presetName) as HTMLInputElement;
      await type(draft, "Unfinished preset");
      expect(task?.getAttribute("aria-label")).toBe(tasks[0].prompt);
      expect(widths()).toEqual(["372px", "288px"]);

      await click(settingsButton);
      expect(settingsButton?.getAttribute("aria-expanded")).toBe("false");
      expect(settings.hasAttribute("inert")).toBe(true);
      expect(tasksButton?.getAttribute("aria-expanded")).toBe("true");
      expect(widths()).toEqual(["0px", "288px"]);
      await click(settingsButton);
      expect(settingsButton?.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector(".cr-panel")).toBe(settings);
      expect(named(en.create.form.presetName)).toBe(draft);
      expect(draft.value).toBe("Unfinished preset");
      expect(widths()).toEqual(["372px", "288px"]);

      await click(tasksButton);
      expect(tasksButton?.getAttribute("aria-expanded")).toBe("false");
      expect(strip.getAttribute("aria-hidden")).toBe("true");
      expect(getComputedStyle(strip).visibility).toBe("hidden");
      expect(settingsButton?.getAttribute("aria-expanded")).toBe("true");
      expect(widths()).toEqual(["372px", "0px"]);
      await click(tasksButton);
      expect(tasksButton?.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector(".cr-strip")).toBe(strip);
      expect(strip.querySelector('[aria-current="true"]')).toBe(task);
      expect(widths()).toEqual(["372px", "288px"]);

      await click(helpButton);
      expect(helpButton?.getAttribute("aria-expanded")).toBe("true");
      expect(document.querySelector('[data-help-panel="docked"]')).not.toBeNull();
      await click(helpButton);
      expect(helpButton?.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector("[data-help-panel]")).toBeNull();
      expect(widths()).toEqual(["372px", "288px"]);
    } finally {
      width.mockRestore();
    }
  });

  it("opens search after expanding the task panel and suspends load-more without losing the filter or selection", async () => {
    const { useAllCommands } = await import("../src/lib/commands");
    const commands: { more?: Command } = {};
    const Commands = () => {
      commands.more = useAllCommands().find(({ id }) => id === "create-feed-search-more");
      return null;
    };
    const more = vi.fn().mockResolvedValue(undefined);
    const work: WorkSummary = {
      id: "forest", created_at: 10, width: 512, height: 512, prompt: "Forest", operation: "create", model: "test", seed: 10,
      parent: null, task: null, favorite: false, disliked: false,
    };
    useCreate.setState({ tasksOpen: false });
    await mount(CreateScreen, Commands);
    const strip = document.querySelector<HTMLElement>(".cr-strip")!;
    const rail = document.querySelector(".cr-rail-right")!;
    const searchButton = strip.querySelector(`button[aria-label="${en.create.search.open}"]`)!;
    const tasksButton = rail.querySelector(`button[aria-label="${en.create.tasks}"]`)!;
    const search = () => strip.querySelector<HTMLInputElement>('[role="searchbox"]');
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    await click(tasksButton);
    expect(searchButton.closest('[aria-hidden="true"], [inert]')).toBeNull();
    await click(searchButton);
    expect(searchButton.getAttribute("aria-expanded")).toBe("true");
    expect(search()).not.toBeNull();
    expect(document.activeElement).toBe(search());
    act(() => useFeedSearch.setState(({ state }) => ({
      state: { ...state, words: "forest" }, next: 9, found: [work], phase: "ready", more,
    })));
    await click(strip.querySelector('[data-cell="work:forest"] [role="checkbox"]'));
    const selection = useFeed.getState().selection;
    expect(selection.cells).toEqual(["work:forest"]);
    expect(commands.more?.label).toBe(en.create.search.showMore);
    const offered = commands.more!;

    await click(tasksButton);
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    expect(search()).toBeNull();
    expect(commands.more).toBeUndefined();
    act(() => offered.run());
    expect(more).not.toHaveBeenCalled();
    expect(useFeedSearch.getState().state.words).toBe("forest");
    expect(useFeedSearch.getState().next).toBe(9);
    expect(useFeed.getState().selection).toEqual(selection);

    await click(tasksButton);
    expect(search()?.value).toBe("forest");
    expect(document.activeElement).toBe(search());
    expect(commands.more?.label).toBe(en.create.search.showMore);
    await click(strip.querySelector(`button[aria-label="${en.create.search.close}"]`));
    expect(search()).toBeNull();
  });

  it.each([[400, 216], [464, 280]])("clamps a saved floating task header at %i px and docks the same host with the selected task", async (viewport, top) => {
    localStorage.setItem("fl:create.tasks:on", "1");
    localStorage.setItem("fl:create.tasks:pos", JSON.stringify({ x: 900, y: 580 }));
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(500);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(viewport);
    try {
      await mount(CreateScreen);
      const strip = document.querySelector<HTMLElement>(".cr-strip")!;
      const title = byText(".cr-sh .cr-kick", en.create.tasks)!;
      expect(strip.dataset.feedHost).toBe("floating");
      expect([strip.style.left, strip.style.top]).toEqual(["208px", top + "px"]);
      const grip = strip.querySelector(".cr-height")!;
      expect(grip.getAttribute("aria-valuemin")).toBe("180");
      expect(viewport - top - 4).toBe(180);
      await act(async () => {
        title.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 228, clientY: top + 20 }));
      });
      await act(async () => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 140, clientY: 180 }));
        window.dispatchEvent(new MouseEvent("pointerup"));
      });
      expect([strip.style.left, strip.style.top]).toEqual(["120px", "160px"]);
      const second = strip.querySelector(`button[aria-label="${tasks[1].prompt}"]`);
      await click(second);
      await click(strip.querySelector(`button[aria-label="${en.frame.panel.dock}"]`));
      expect(document.querySelector(".cr-strip")).toBe(strip);
      expect(strip.dataset.feedHost).toBe("docked");
      expect(strip.querySelector('[aria-current="true"]')).toBe(second);
      expect(localStorage.getItem("fl:create.tasks:on")).toBe("0");
      expect(localStorage.getItem("fl:create.tasks:pos")).toBe('{"x":120,"y":160}');
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });
});

describe("the help beside the work", () => {
  const topics = () => Array.from(document.querySelectorAll("[data-help-topic]")).map((row) => row.getAttribute("data-help-topic"));

  it.each([
    { language: "zh", translations: zh, copy: "将选中的备份复制到", keep: "保留原始备份不动" },
    { language: "es", translations: es, copy: "Copie el archivo elegido", keep: "deje intacta la copia de seguridad original" },
    { language: "fr", translations: fr, copy: "Copiez la sauvegarde choisie", keep: "en laissant la sauvegarde d’origine en place" },
    { language: "pt", translations: pt, copy: "Copie o arquivo escolhido", keep: "mantendo a cópia original no lugar" },
  ])("explains numbered backups and keeps the original in $language rollback help", async ({ language, translations, copy, keep }) => {
    const i18n = await mount(HelpPanel);
    i18n.addResourceBundle(language, "t", translations);
    await act(async () => {
      await i18n.changeLanguage(language);
      useFrame.getState().openHelp();
    });
    expect(byText("[data-help-panel] button", translations.hotkeys.title)).toBeDefined();
    const rollback = document.querySelector('[data-help-part="rollback"] p')?.textContent;
    expect(rollback).toContain("library.db.schema-N.bak");
    expect(rollback).toContain("library.db.schema-N-2.bak");
    expect(rollback).toContain("library.db-wal");
    expect(rollback).toContain("library.db-shm");
    expect(rollback).toContain(copy);
    expect(rollback).toContain(keep);
  });

  it("is closed until asked for, then lists its topics at the side, not over the page", async () => {
    await mount(HelpPanel);
    expect(document.querySelector("[data-help-panel]")).toBeNull();
    await act(async () => { useFrame.getState().openHelp(); });
    expect(document.querySelector("[data-help-panel]")?.getAttribute("data-help-panel")).toBe("docked");
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    expect(topics()).toEqual(["start", "settings", "panels", "undo", "keys", "symptoms", "memory", "hardware"]);
  });

  it("searches its own texts and says what to do when nothing is found", async () => {
    await mount(HelpPanel);
    await act(async () => { useFrame.getState().openHelp(); });
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await type(search, "nvidia-smi");
    expect(topics()).toEqual(["memory"]);
    await type(search, "xyzzy");
    expect(topics()).toEqual([]);
    expect(document.body.textContent).toContain("Nothing in the help for “xyzzy”.");
    await click(byText("button", "Clear the search"));
    expect(topics()).toHaveLength(8);
  });

  it("opens the symptom guide with its four answers and the numbers filled in", async () => {
    await mount(HelpPanel);
    await act(async () => { useFrame.getState().openHelp("symptoms"); });
    expect(Array.from(document.querySelectorAll("article h4")).map((head) => head.textContent)).toEqual([
      "The card ran out of memory", "Pictures are made slowly", "The program closes or a picture fails on an older computer", "A model does not load",
    ]);
    expect(document.querySelector("article")?.textContent).toContain(`driver ${NVIDIA_DRIVER_FLOOR} or newer`);
    expect(document.querySelector("article")?.textContent).not.toContain("{{");
    await click(byText("button", "All topics"));
    expect(topics()).toHaveLength(8);
  });

  it("names the hardware it was checked on and what was not checked", async () => {
    await mount(HelpPanel);
    await act(async () => { useFrame.getState().openHelp("hardware"); });
    const text = document.querySelector("article")?.textContent ?? "";
    expect(text).toContain("NVIDIA GeForce RTX 4090 with 24 GB of memory, Windows 11");
    expect(text).toContain("Not checked on a real machine yet");
  });

  it("opens at a panel's topic from the panel's own mark", async () => {
    await mount(HelpPanel, () => createElement(PanelHelp, { topic: "panels" }));
    await click(named("Help on this panel"));
    expect(document.querySelector("article h3")?.textContent).toBe("Panels and layouts");
    expect(document.querySelector("article")?.textContent).toContain("The task list on the left of Create");
  });

  it("puts a “?” on the frame's panels, each opening the topic about that panel", async () => {
    const source = (...path: string[]) => readFileSync(join(import.meta.dirname, "..", "src", ...path), "utf8");
    expect(source("components", "create", "Panel.tsx")).toContain('<PanelHelp topic="settings" />');
    expect(source("components", "ResourceMonitor.tsx")).toContain('<PanelHelp topic="memory" />');
    expect(source("components", "create", "Strip.tsx")).toContain('<PanelHelp topic="panels" />');
    await mount(HelpPanel, () => createElement(PanelHelp, { topic: "settings" }));
    await click(named("Help on this panel"));
    expect(document.querySelector("article h3")?.textContent).toBe("The Create settings panel");
    expect(document.querySelector("article")?.textContent).toContain("The presets button in its head");
  });

  it("names the driver the service asks for", () => {
    const hw = readFileSync(join(import.meta.dirname, "..", "..", "crates", "art-server", "src", "engines", "hw.rs"), "utf8");
    expect(hw).toContain(`pub const CUDA13_DRIVER: u32 = ${NVIDIA_DRIVER_FLOOR};`);
  });
});

describe("a part of the window loaded on first use", () => {
  it("says what happened and what to do when its file does not load, and the notice closes", async () => {
    const { default: LazyPart } = await import("../src/components/LazyPart");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const closed = vi.fn();
    const Broken: FunctionComponent = () => { throw new Error("chunk did not load"); };
    await mount(() => createElement(LazyPart, { floating: true, onClose: closed, children: createElement(Broken) }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Reload the window");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("(window.part_failed)");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("chunk did not load");
    expect(Array.from(document.querySelectorAll('[role="alert"] button')).some((one) => one.textContent === "Reload the window")).toBe(true);
    await click(named("Close"));
    expect(closed).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });
});

describe("help mode", () => {
  it("marks every “?” so one switch hides them all", async () => {
    await mount(() => createElement(Hint, { text: "what it does" }), () => createElement(PanelHelp, { topic: "start" }));
    expect(document.querySelectorAll(".hint-mark")).toHaveLength(2);
    applyHints(false);
    expect(document.documentElement.dataset.hints).toBe("off");
    const css = readFileSync(join(import.meta.dirname, "..", "src", "index.css"), "utf8");
    expect(css).toContain(':root[data-hints="off"] .hint-mark { display: none; }');
    useFrame.getState().setHints(true);
    expect(document.documentElement.dataset.hints).toBe("on");
    expect(localStorage.getItem("art-studio:hints")).toBe("on");
  });
});

describe("field help in Memory Settings", () => {
  const words = en.prefs.memory;
  const memory: MemoryStatus = {
    rules: { mode: "ram", reserve_bytes: 1024 ** 3, limit_bytes: null, idle: 600, pin: false, weights: "full" },
    limits: { vram_reserve_mb: [0, 8192], vram_limit_mb: [0, 8192], idle_unload_seconds: [0, 3600] },
    cards: [],
    ram: { total_bytes: 32 * 1024 ** 3, free_bytes: 16 * 1024 ** 3 },
    budget: { card_bytes: null, ram_bytes: 16 * 1024 ** 3 },
    status: { busy: false, loaded: null },
    driver: null,
    measures: [],
    quants: [{ family: "test", name: "Test model", quant: "Q8", in_use: true }],
    last_run: null,
  };

  beforeEach(() => { vi.spyOn(art, "models").mockResolvedValue([]); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("opens each field's localized help by keyboard without writing settings", async () => {
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ assets: [] }));
    const selectionWrites = vi.spyOn(api, "setSelection");
    await mount(MemorySection);
    // Background catalogue reads are unrelated to changing memory settings.
    await fetch("http://127.0.0.1:8798/assets?kind=lora");

    const labels = Array.from(document.querySelectorAll<HTMLLabelElement>("[data-settings-part=memory] label"));
    const fields = [
      [words.mode, words.modeHint.ram], [words.reserve, words.reserveHint], [words.limit, words.limitHint],
      [words.idle, words.idleHint], [words.weights, words.weightsHint.full], [words.calibration, words.calibrationHint],
    ];
    expect(labels.map((label) => label.textContent)).toEqual(fields.map(([label]) => label));

    const markName = (label: string) => `${en.a11y.fieldHelp}: ${label}`;
    for (const [index, [label, description]] of fields.entries()) {
      const control = labels[index].control;
      if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement)) {
        throw new Error(`Expected an input or select for "${label}"`);
      }
      expect(control.labels).toHaveLength(1);
      expect(control.labels?.[0]).toBe(labels[index]);
      expect(control.labels?.[0].textContent).toBe(label);
      expect(control.hasAttribute("aria-label")).toBe(false);
      expect(control.hasAttribute("aria-labelledby")).toBe(false);
      expect(document.getElementById(control.getAttribute("aria-describedby")!.split(" ")[0])?.textContent).toBe(description);
      expect(labels[index].nextElementSibling).toBe(named(markName(label)));
    }

    const pin = document.querySelector('[role="switch"]')!;
    const pinLabel = document.getElementById(pin.getAttribute("aria-labelledby")!);
    expect(pinLabel?.textContent).toBe(words.pin);
    expect(pinLabel?.nextElementSibling).toBe(named(words.pinHint));
    expect(document.getElementById(pin.getAttribute("aria-describedby")!)?.textContent).toBe(words.pinHint);
    expect(named(words.pinHint)?.closest("button, label")).toBeNull();
    expect(document.querySelectorAll("[data-settings-part=memory] .hint-mark")).toHaveLength(7);
    expect(Array.from(document.querySelectorAll("[data-settings-part=memory] button:not([role])")).map((button) => button.textContent))
      .toEqual([words.calibrate, words.quantAuto]);

    const tooltip = () => document.querySelector('[role="tooltip"]');
    for (const [name, description] of [...fields.map(([label, text]) => [markName(label), text]), [words.pinHint, words.pinHint]]) {
      const mark = named(name);
      if (!(mark instanceof HTMLElement)) throw new Error(`Missing help control "${name}"`);
      expect(mark.getAttribute("role")).toBe("button");
      expect(mark.tabIndex).toBe(0);
      expect(tooltip()).toBeNull();
      await act(async () => mark.focus());
      expect(document.activeElement).toBe(mark);
      expect(tooltip()?.textContent).toBe(description);
      await act(async () => mark.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(tooltip()).toBeNull();
      expect(document.activeElement).toBe(mark);
      await act(async () => mark.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(tooltip()?.textContent).toBe(description);
      expect(mark.getAttribute("aria-describedby")).toBe(tooltip()?.id);
      await act(async () => mark.blur());
    }
    expect(pin.getAttribute("aria-checked")).toBe("false");
    expect(selectionWrites).not.toHaveBeenCalled();
    const mutations = fetch.mock.calls.filter(([input, init]) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      return !["GET", "HEAD"].includes(method.toUpperCase());
    });
    expect(mutations).toEqual([]);
  });

  it("keeps focus on the reserve input when the service rejects its value", async () => {
    const reason = "The reserve is outside the allowed range";
    const code = "memory.invalid_reserve";
    vi.spyOn(art, "memory").mockResolvedValue(memory);
    const save = vi.spyOn(api, "setSelection").mockRejectedValue(new ApiError(code, reason));
    await mount(MemorySection);

    const reserve = document.querySelector('[data-settings-part=memory] input[type="range"]');
    if (!(reserve instanceof HTMLInputElement)) throw new Error("Missing reserve slider");
    await act(async () => reserve.focus());
    expect(document.activeElement).toBe(reserve);
    await type(reserve, "1536");
    await act(async () => reserve.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true })));

    expect(save).toHaveBeenCalledExactlyOnceWith("vram_reserve_mb", "1536");
    expect(document.querySelector('[data-settings-part=memory] [role="alert"] span')?.textContent)
      .toBe(`${words.failed.replace("{{reason}}", reason)} (${code})`);
    expect(document.activeElement).toBe(reserve);
    expect(reserve.value).toBe("1024");
  });

  it("shows the refusal and retry without fields or help until the rules load", async () => {
    const reason = "The rules could not be loaded";
    const code = "memory.rules_unavailable";
    const read = vi.spyOn(art, "memory").mockRejectedValueOnce(new ArtError(code, reason, {})).mockResolvedValue(memory);
    await mount(MemorySection);

    const alert = () => document.querySelector('[data-settings-part=memory] [role="alert"]');
    expect(alert()?.querySelector("span")?.textContent).toBe(`${words.failed.replace("{{reason}}", reason)} (${code})`);
    expect(document.querySelector('[data-settings-part=memory] :is(label, select, input, [role="switch"], .hint-mark)')).toBeNull();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    const retry = alert()?.querySelector("button");
    expect(retry?.textContent).toBe(en.memory.retry);
    await click(retry);
    expect(read).toHaveBeenCalledTimes(2);
    expect(alert()).toBeNull();
    expect(document.querySelectorAll("[data-settings-part=memory] .hint-mark")).toHaveLength(7);
  });
});

describe("the accent in Settings", () => {
  it("puts a swatch on the page at once and gives the studio's own back", async () => {
    document.documentElement.style.setProperty("--color-surface-2", "#1a1c22");
    putSwatchTokens();
    await mount(AccentPicker);
    expect(named("Fuchsia, the studio's own")?.getAttribute("aria-checked")).toBe("true");
    expect(named("Fuchsia, the studio's own")?.className).toContain("bg-[var(--color-accent-default)]");
    expect((named("Blue") as HTMLElement).style.background).toBe("var(--color-swatch-blue)");
    await click(named("Blue"));
    expect(document.documentElement.style.getPropertyValue("--color-accent-fill")).toBe(token("--color-swatch-blue"));
    expect(named("Blue")?.getAttribute("aria-checked")).toBe("true");
    expect(named("Fuchsia, the studio's own")?.getAttribute("aria-checked")).toBe("false");
    await click(named("Fuchsia, the studio's own"));
    expect(document.documentElement.style.getPropertyValue("--color-accent-fill")).toBe("");
    expect(localStorage.getItem("art-studio:accent")).toBeNull();
  });

  it("takes any colour of the person's own", async () => {
    document.documentElement.style.setProperty("--color-surface-2", "#1a1c22");
    putSwatchTokens();
    await mount(AccentPicker);
    const input = document.querySelector<HTMLInputElement>('input[type="color"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#facc15");
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.documentElement.style.getPropertyValue("--color-accent-fill")).toBe("#facc15");
    expect(document.documentElement.style.getPropertyValue("--color-on-accent")).toBe("#0b0c0e");
  });
});

describe("the rail of sections", () => {
  const rail = () => document.querySelector("nav")?.getAttribute("data-rail");

  it("shows words in a wide window and icons with names for a reader in a narrow one", async () => {
    await mount(Rail);
    expect(rail()).toBe("words");
    await act(async () => { useFrame.getState().setWidth(1280); });
    expect(rail()).toBe("icons");
    expect(named("Library")).not.toBeNull();
    expect(document.querySelector("nav")?.textContent).toBe("");
  });

  it("follows a person's choice at any width and keeps it", async () => {
    await mount(Rail);
    await act(async () => { useFrame.getState().setWidth(1280); });
    await act(async () => { useFrame.getState().setRail("words"); });
    expect(rail()).toBe("words");
    expect(localStorage.getItem("art-studio:rail")).toBe("words");
    await act(async () => { useFrame.getState().setRail("icons"); });
    expect(rail()).toBe("icons");
    await click(named("Models"));
    expect(useStore.getState().section).toBe("models");
  });

  it("places Editor after Library and Animations beside Plugins without replacing it", async () => {
    await mount(Rail);
    const buttons = Array.from(document.querySelectorAll("nav button"));
    const labels = buttons.map(b => b.getAttribute("aria-label") || b.textContent);
    expect(labels[labels.indexOf(en.rail.library) + 1]).toBe(en.rail.editor);
    expect(labels).toContain(en.rail.plugins);
    expect(labels[labels.indexOf(en.rail.plugins) + 1]).toBe(en.rail.animations);
    await click(buttons[labels.indexOf(en.rail.animations)]);
    expect(useStore.getState().section).toBe("animations");
    await click(buttons[labels.indexOf(en.rail.editor)]);
    expect(useStore.getState().section).toBe("editor");
  });

  it("ends with Queue and does not duplicate the header assistant in either rail layout", async () => {
    await mount(Rail);
    for (const width of [1920, 1280]) {
      await act(async () => { useFrame.getState().setWidth(width); });
      expect(document.querySelector('[data-rail-item="assistant"]')).toBeNull();
      const last = Array.from(document.querySelectorAll("nav > button, nav > span > button")).at(-1);
      expect(last?.getAttribute("aria-label") || last?.textContent).toBe("Queue");
    }
  });
});
