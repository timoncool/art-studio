import { createElement, act, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.stubGlobal("fetch", () => new Promise(() => {}));
vi.stubGlobal("__APP_VERSION__", "0.0.0");
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

const { default: UndoHost } = await import("../src/components/shell/UndoHost");
const { default: LayoutMenu } = await import("../src/components/shell/LayoutMenu");
const { default: LayoutTabs } = await import("../src/components/shell/LayoutTabs");
const { default: HelpPanel } = await import("../src/components/shell/HelpPanel");
const { default: PanelHelp } = await import("../src/components/shell/PanelHelp");
const { default: AccentPicker } = await import("../src/components/settings/AccentPicker");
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
      expect(items.map((item) => item.textContent)).toEqual(["What's new", "Keyboard shortcuts", "Help", "Settings"]);
      expect(document.activeElement).toBe(items[0]);
      await press(items[0], "End");
      expect(document.activeElement).toBe(items[3]);
      await press(items[3], "Escape");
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
  let stops: (() => void)[] = [];
  beforeEach(() => {
    Object.assign(open, { "create.tasks": false, "create.settings": false, help: false });
    stops = Object.keys(open).map((id) => registerPanel({
      id, read: () => open[id], write: (value) => { open[id] = value; listeners.forEach((tell) => tell()); },
      subscribe: (changed) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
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

  it("shows the layouts as tabs at the top of the section, switches by a click and offers Undo", async () => {
    await mount(LayoutTabs, UndoHost);
    expect(document.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Layouts");
    expect(tabs().map((tab) => [tab.textContent, tab.getAttribute("aria-selected"), tab.title])).toEqual([["Create", "true", "Create (Alt+1)"]]);
    await set("create.settings", true);
    await act(async () => { useLayouts.getState().saveAs("Wide"); });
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

it("restores Settings geometry on its existing mounted host", async () => {
  localStorage.setItem("fl:create.settings:on", "1");
  localStorage.setItem("fl:create.settings:pos", JSON.stringify({ x: 900, y: 580 }));
  const { useFramePanels, useSettingsGeometry } = await import("../src/components/shell/framePanels");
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
    await mount(Settings, UndoHost, () => createElement("button", { id: "outside-settings" }));
    const host = document.querySelector<HTMLElement>(".cr-panel")!;
    const position = () => [host.style.left, host.style.top];
    const raw = () => useLayouts.getState().nowGeometry?.["create.settings"];
    expect(host.classList.contains("cr-float")).toBe(true);
    expect(position()).toEqual(["440px", "360px"]);
    await act(async () => { useLayouts.getState().saveAs("Floating Settings"); });
    expect(useLayouts.getState().kept.custom[0].geometry?.["create.settings"]).toEqual({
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
    await click(named(en.frame.panel.dock));
    expect(raw()).toEqual({ placement: "dock", x: 200, y: 150 });

    await act(async () => { useLayouts.getState().revert(); });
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

describe("the help beside the work", () => {
  const topics = () => Array.from(document.querySelectorAll("[data-help-topic]")).map((row) => row.getAttribute("data-help-topic"));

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
    await click(named("Show the names of the sections"));
    expect(rail()).toBe("words");
    expect(localStorage.getItem("art-studio:rail")).toBe("words");
    await click(named("Show icons only"));
    expect(rail()).toBe("icons");
    await click(named("Models"));
    expect(useStore.getState().section).toBe("models");
  });

  it("ends with the Assistant under the Queue, in words or as an icon, opening the agent's settings", async () => {
    const asked: string[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent<string>).detail);
    window.addEventListener("art:open-settings", listen);
    try {
      await mount(Rail);
      const items = () => Array.from(document.querySelectorAll("nav > button, nav > span > button")).map((button) => button.getAttribute("data-rail-item") ?? button.textContent);
      const assistant = () => document.querySelector('[data-rail-item="assistant"]');
      expect(items().slice(-3)).toEqual(["Queue", "assistant", ""]);
      expect(assistant()?.textContent).toBe("Assistant");
      const section = useStore.getState().section;
      await click(assistant());
      expect(asked).toEqual(["agent"]);
      expect(useStore.getState().section).toBe(section);
      await act(async () => { useFrame.getState().setWidth(1280); });
      expect(assistant()?.textContent).toBe("");
      expect(assistant()?.getAttribute("aria-label")).toBe("Assistant");
    } finally {
      window.removeEventListener("art:open-settings", listen);
    }
  });
});
