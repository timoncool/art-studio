import { createElement, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import type { Work } from "../src/lib/art";
import { WATCH_EVERY_MS } from "../src/lib/serviceWatch";

/** The stream the studio opens to the page, driven by the test. */
class FakeStream {
  static last: FakeStream | null = null;
  onmessage: ((message: { data: string }) => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeStream.last = this;
  }
  close() {}
  async send(data: unknown) {
    await this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const answers: Array<Record<string, unknown>> = [];
const health = vi.fn<(init?: RequestInit) => Promise<Response>>();
const setupStatus = vi.fn<() => Promise<Response>>();
const editedWork: Work = {
  id: "edited", prompt: "Edited picture", width: 64, height: 64, created_at: 0, file: "edited.png",
  recipe: { model: "mock" }, operation: "refine", parent: { work: "original", relation: "refine" },
  origin: { engine: "mock", engine_version: "1", model: "mock", family: "mock", place: "local", seed: 0, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, favorite: false, disliked: false,
};
vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/mcp/window/result")) {
    answers.push(JSON.parse(String(init?.body ?? "null")));
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (String(url).endsWith("/health")) return health(init);
  if (String(url).endsWith("/setup/status")) return setupStatus();
  if (String(url).endsWith("/engine/openrouter/settings")) {
    return Promise.resolve(Response.json({ configured: false, source: null, environment_variable: "OPENROUTER_API_KEY" }));
  }
  if (String(url).endsWith("/works/edited")) return Promise.resolve(Response.json(editedWork));
  return new Promise(() => {});
});
vi.stubGlobal("EventSource", FakeStream);
vi.stubGlobal("__APP_VERSION__", "0.0.0");
// The header's news button reads CHANGELOG.md outside the test root, which the test server does not serve.
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

const { default: App } = await import("../src/App");
const { BUILT_IN_ID, useLayouts } = await import("../src/lib/layouts");
const { useFrame } = await import("../src/lib/frame");
const { useStore } = await import("../src/store");
const { useProjects } = await import("../src/components/projects/projectStore");
const { resetKeys, setKeys, setPaletteOpen } = await import("../src/lib/keyStore");
const { openSettings } = await import("../src/lib/settingsNav");
const { startBridge } = await import("../src/lib/mcpBridge");
const { MotionGlobalConfig } = await import("motion/react");

// happy-dom rejects a cancelled animation's promise and motion leaves it unhandled; the first-run screen animates in.
MotionGlobalConfig.skipAnimations = true;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

async function mount(extra?: ReactNode) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(App), extra)));
}

async function toStage(stage: "setup" | "offline" | "ready") {
  await act(async () => { useStore.setState({ stage }); });
}

function pressF1() {
  act(() => { (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { key: "F1", code: "F1", bubbles: true, cancelable: true })); });
}

const panel = () => document.querySelector("[data-help-panel]");

// The panel's file loads lazily; awaiting the same module inside act lets React take it in there.
async function panelShown() {
  await act(async () => { await import("../src/components/shell/HelpPanel"); });
  expect(panel()).not.toBeNull();
}

beforeEach(() => {
  health.mockReset().mockImplementation(() => new Promise(() => {}));
  setupStatus.mockReset().mockImplementation(() => new Promise(() => {}));
  localStorage.clear();
  useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
  useFrame.setState({ helpOpen: false, helpFocus: false, helpTopic: null, helpQuery: "" });
  useStore.setState({ stage: "boot", section: "create" });
});
afterEach(() => {
  act(() => root?.unmount());
  resetKeys("projects");
  setPaletteOpen(false);
  useProjects.getState().set({ switcher: false });
  vi.useRealTimers();
  root = undefined;
  document.body.innerHTML = "";
});

describe("the service connection in the shell", () => {
  const banners = () => document.querySelectorAll<HTMLDialogElement>('dialog[role="alertdialog"][open]');
  const palette = () => document.querySelector("[data-command-palette]");
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const keydown = (key: string, code: string, modifiers: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...modifiers });
  const miss = new TypeError("network unavailable");

  it("releases the viewer's original image under the banner before recovering on 503", async () => {
    const { default: Lightbox } = await import("../src/components/viewer/Lightbox");
    await mount(createElement(Lightbox, {
      items: [editedWork], currentId: editedWork.id, onChange: vi.fn(), onClose: vi.fn(),
    }));
    vi.useFakeTimers();
    await toStage("ready");
    const viewer = document.querySelector<HTMLElement>(".lx-overlay")!;
    const original = () => viewer.querySelector<HTMLImageElement>(".lx-original img");
    expect(original()).toBeNull();
    act(() => { viewer.dispatchEvent(keydown("\\", "Backslash")); });
    expect(original()?.src).toMatch(/\/works\/original\/file$/);

    health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss)
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await advance(WATCH_EVERY_MS * 2);
    expect(banners()).toHaveLength(1);
    expect(original()).not.toBeNull();
    const retry = banners()[0].querySelector("button")!;
    expect(document.activeElement).toBe(retry);
    act(() => {
      retry.dispatchEvent(new KeyboardEvent("keyup", { key: "\\", code: "Backslash", bubbles: true }));
    });
    expect(original()).toBeNull();

    await act(async () => retry.click());
    expect(health).toHaveBeenCalledTimes(3);
    expect(banners()).toHaveLength(0);
    expect(document.querySelector(".lx-overlay")).toBe(viewer);
    expect(original()).toBeNull();
    expect(document.activeElement).toBe(viewer);
  });

  it("isolates keyboard commands and restores the palette and draft after a timed-out retry", async () => {
    await mount();
    act(() => openSettings("cloud"));
    await act(async () => { await import("../src/components/settings/SettingsHost"); });
    const draft = document.querySelector<HTMLInputElement>('[role="dialog"] input[data-mcp-secret]')!;
    expect(draft.disabled).toBe(false);
    act(() => {
      draft.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(draft, "unsaved draft");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.activeElement).toBe(draft);
    vi.useFakeTimers();
    await toStage("ready");
    const screen = document.querySelector("main");
    expect(screen).not.toBeNull();
    const ctrl = { ctrlKey: true };
    act(() => { draft.dispatchEvent(keydown("k", "KeyK", ctrl)); });
    const openPalette = palette();
    expect(openPalette?.querySelector('[role="option"][aria-selected="true"]')).not.toBeNull();
    const paletteInput = openPalette!.querySelector("input")!;
    expect(document.activeElement).toBe(paletteInput);

    let answerExpiredProbe!: (response: Response) => void;
    health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss)
      .mockReturnValueOnce(new Promise((resolve) => { answerExpiredProbe = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await advance(WATCH_EVERY_MS);
    expect(banners()).toHaveLength(0);
    await advance(WATCH_EVERY_MS);
    expect(banners()).toHaveLength(1);
    const retry = banners()[0].querySelector("button")!;
    expect(document.activeElement).toBe(retry);
    const print = keydown("p", "KeyP", ctrl);
    act(() => {
      retry.dispatchEvent(keydown("k", "KeyK", ctrl));
      retry.dispatchEvent(print);
    });
    expect(print.defaultPrevented).toBe(true);
    expect(useProjects.getState().switcher).toBe(false);
    expect(palette()).toBe(openPalette);

    act(() => setKeys("projects", ["Ctrl+Shift+P"]));
    const remapped = keydown("P", "KeyP", { ctrlKey: true, shiftKey: true });
    const escape = keydown("Escape", "Escape");
    const tab = keydown("Tab", "Tab");
    act(() => {
      retry.dispatchEvent(remapped);
      retry.dispatchEvent(escape);
      retry.dispatchEvent(tab);
    });
    expect(remapped.defaultPrevented).toBe(true);
    expect(useProjects.getState().switcher).toBe(false);
    expect(escape.defaultPrevented).toBe(true);
    expect(tab.defaultPrevented).toBe(false);
    expect(palette()).toBe(openPalette);
    expect(banners()).toHaveLength(1);

    await advance(1);
    const enter = keydown("Enter", "Enter");
    await act(async () => {
      // Synthetic keydown has no native button activation in happy-dom.
      if (retry.dispatchEvent(enter)) retry.click();
    });
    expect(enter.defaultPrevented).toBe(false);
    expect(health).toHaveBeenCalledTimes(3);
    expect(palette()).toBe(openPalette);
    const expiredSignal = health.mock.lastCall?.[0]?.signal;
    expect(expiredSignal?.aborted).toBe(false);
    await advance(WATCH_EVERY_MS);
    expect(expiredSignal?.aborted).toBe(true);
    expect(retry.getAttribute("aria-disabled")).toBe("false");
    await act(async () => { answerExpiredProbe(new Response(null, { status: 200 })); });
    expect(banners()).toHaveLength(1);
    await advance(2000);
    expect(health).toHaveBeenCalledTimes(4);
    expect(banners()).toHaveLength(0);
    expect(document.querySelector("main")).toBe(screen);
    expect(useStore.getState().stage).toBe("ready");
    expect(palette()).toBe(openPalette);
    expect(document.activeElement).toBe(paletteInput);
    act(() => { paletteInput.dispatchEvent(keydown("k", "KeyK", ctrl)); });
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe("unsaved draft");
    await advance(WATCH_EVERY_MS);
    expect(health).toHaveBeenCalledTimes(5);
    expect(banners()).toHaveLength(0);
  });

  it("treats an HTTP error as an answer between two isolated misses", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    health.mockRejectedValueOnce(miss).mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockRejectedValueOnce(miss);
    for (let probe = 1; probe <= 3; probe += 1) {
      await advance(WATCH_EVERY_MS);
      expect(health).toHaveBeenCalledTimes(probe);
      expect(banners()).toHaveLength(0);
    }
  });

  it("aborts the old watcher and ignores a late failure when setup turns ready", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("setup");
    let rejectProbe!: (error: TypeError) => void;
    health.mockRejectedValueOnce(miss).mockReturnValueOnce(new Promise((_, reject) => { rejectProbe = reject; }));
    await advance(WATCH_EVERY_MS * 2);
    const oldProbe = health.mock.lastCall?.[0]?.signal;
    expect(oldProbe?.aborted).toBe(false);
    await toStage("ready");
    expect(oldProbe?.aborted).toBe(true);
    await act(async () => { rejectProbe(miss); });
    expect(banners()).toHaveLength(0);
    expect(useStore.getState().stage).toBe("ready");
  });

  it("keeps the startup offline screen for a failure before the service ever answered", async () => {
    setupStatus.mockRejectedValueOnce(miss);
    await mount();
    expect(useStore.getState().stage).toBe("offline");
    expect(document.querySelector('[role="alert"] h2')?.textContent).toBe(en.offline.title);
    expect(banners()).toHaveLength(0);
    expect(document.querySelector("main")).toBeNull();
  });
});

describe("the help in every stage of the window", () => {
  it("opens by F1 on the first-run screen", async () => {
    await mount();
    await toStage("setup");
    pressF1();
    expect(useFrame.getState().helpOpen).toBe(true);
    await panelShown();
    expect(panel()!.getAttribute("data-help-panel")).toBe("docked");
    act(() => { document.querySelector<HTMLButtonElement>(`button[aria-label="${en.frame.help.detach}"]`)!.click(); });
    expect(panel()!.getAttribute("data-help-panel")).toBe("floating");
  });

  it("opens by F1 on the screen that says the service does not answer", async () => {
    await mount();
    await toStage("offline");
    pressF1();
    await panelShown();
    pressF1();
    expect(useFrame.getState().helpOpen).toBe(false);
    expect(panel()).toBeNull();
  });

  it("does not open by itself when the window turns ready", async () => {
    await mount();
    await toStage("setup");
    expect(panel()).toBeNull();
    await toStage("ready");
    expect(useFrame.getState().helpOpen).toBe(false);
    expect(panel()).toBeNull();
  });

  it("stays as it was across the turn to ready: open in setup, still open, the same panel", async () => {
    await mount();
    await toStage("setup");
    pressF1();
    await panelShown();
    const before = panel();
    await toStage("ready");
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(panel()).toBe(before);
  });

  it("shows the help it answers ui_open_help with, on the first-run screen and offline", async () => {
    startBridge();
    const stream = FakeStream.last!;
    await stream.send({ window: 1 });
    await mount();
    for (const [at, stage] of (["setup", "offline"] as const).entries()) {
      await act(async () => { useFrame.getState().closeHelp(); });
      await toStage(stage);
      expect(panel()).toBeNull();
      answers.length = 0;
      await act(async () => { await stream.send({ id: `h${at}`, window: 1, command: "open_help", args: {} }); });
      expect(answers).toEqual([{ id: `h${at}`, result: { open: "help" } }]);
      await panelShown();
    }
  });
});
