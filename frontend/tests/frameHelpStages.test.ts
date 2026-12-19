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
const writes: string[] = [];
const health = vi.fn<(init?: RequestInit) => Promise<Response>>();
const setupStatus = vi.fn<() => Promise<Response>>();
const editedWork: Work = {
  id: "edited", prompt: "Edited picture", width: 64, height: 64, created_at: 0, file: "edited.png",
  recipe: { model: "mock" }, operation: "refine", parent: { work: "original", relation: "refine" },
  origin: { engine: "mock", engine_version: "1", model: "mock", family: "mock", place: "local", seed: 0, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, favorite: false, disliked: false,
};
vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
  if (init?.method && init.method !== "GET") writes.push(String(url));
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

const panel = () => document.querySelector<HTMLElement>("[data-help-panel]");
const shell = () => document.querySelector<HTMLElement>("[data-help-shell]")!;
const helpButton = (label: string) => panel()!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const clientRects = (...rects: DOMRect[]): DOMRectList =>
  Object.assign(rects, { item: (index: number) => rects[index] ?? null });
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? window) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
};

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
    expect(original()?.src).toMatch(/\/works\/original\/display$/);

    health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss).mockRejectedValueOnce(miss)
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await advance(WATCH_EVERY_MS * 3);
    expect(banners()).toHaveLength(1);
    expect(original()).not.toBeNull();
    const retry = banners()[0].querySelector("button")!;
    expect(document.activeElement).toBe(retry);
    act(() => {
      retry.dispatchEvent(new KeyboardEvent("keyup", { key: "\\", code: "Backslash", bubbles: true }));
    });
    expect(original()).toBeNull();

    await act(async () => retry.click());
    expect(health).toHaveBeenCalledTimes(4);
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
    health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss).mockRejectedValueOnce(miss)
      .mockReturnValueOnce(new Promise((resolve) => { answerExpiredProbe = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await advance(WATCH_EVERY_MS);
    expect(banners()).toHaveLength(0);
    await advance(2 * WATCH_EVERY_MS);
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
    expect(health).toHaveBeenCalledTimes(4);
    expect(palette()).toBe(openPalette);
    const expiredSignal = health.mock.lastCall?.[0]?.signal;
    expect(expiredSignal?.aborted).toBe(false);
    await advance(WATCH_EVERY_MS);
    expect(expiredSignal?.aborted).toBe(true);
    expect(retry.getAttribute("aria-disabled")).toBe("false");
    await act(async () => { answerExpiredProbe(new Response(null, { status: 200 })); });
    expect(banners()).toHaveLength(1);
    writes.length = 0;
    await advance(2000);
    expect(writes).toEqual([]);
    expect(health).toHaveBeenCalledTimes(5);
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
    expect(health).toHaveBeenCalledTimes(6);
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

  it("drops the pre-sleep miss and ignores the cancelled probe when the window returns", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    let rejectStale!: (error: TypeError) => void;
    health.mockRejectedValueOnce(miss)
      .mockReturnValueOnce(new Promise((_, reject) => { rejectStale = reject; }))
      .mockRejectedValueOnce(miss).mockResolvedValueOnce(new Response());
    await advance(2 * WATCH_EVERY_MS);
    const stale = health.mock.lastCall?.[0]?.signal;
    const hidden = vi.spyOn(document, "hidden", "get");
    try {
      hidden.mockReturnValue(true);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(stale?.aborted).toBe(true);
      await advance(125_000);
      expect(health).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(false);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pageshow"));
        rejectStale(miss);
      });
      expect(health).toHaveBeenCalledTimes(3);
      expect(banners()).toHaveLength(0);
      await advance(WATCH_EVERY_MS);
      expect(health).toHaveBeenCalledTimes(4);
      expect(banners()).toHaveLength(0);
    } finally {
      hidden.mockRestore();
    }
  });

  it("revalidates an overdue timeout after sleep without visibility events", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    health.mockRejectedValueOnce(miss).mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(new Response());
    await advance(2 * WATCH_EVERY_MS);
    vi.setSystemTime(Date.now() + 125_000);
    await advance(2 * WATCH_EVERY_MS + 1);
    expect(health).toHaveBeenCalledTimes(3);
    expect(banners()).toHaveLength(0);
  });

  it("allows a slow confirmation, but sustained timeouts still report a real outage", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    let resolveSlow!: (response: Response) => void;
    health.mockRejectedValueOnce(miss)
      .mockReturnValueOnce(new Promise((resolve) => { resolveSlow = resolve; }));
    await advance(3 * WATCH_EVERY_MS + 1);
    expect(health).toHaveBeenCalledTimes(2);
    expect(banners()).toHaveLength(0);
    await act(async () => { resolveSlow(new Response()); });
    // Quiet interval after the slow response, 4/8/8 s deadlines, two quiet intervals.
    await advance(26_000 - 1);
    expect(banners()).toHaveLength(0);
    await advance(1);
    expect(banners()).toHaveLength(1);
    expect(health).toHaveBeenCalledTimes(5);
    for (const [init] of health.mock.calls.slice(2)) expect(init?.signal?.aborted).toBe(true);
  });

  it("never interrupts the editor on two quick failures or a long GPU stall followed by an answer", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    const screen = document.querySelector("main");
    const show = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    try {
      health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss).mockResolvedValueOnce(new Response())
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce(new Response());
      for (const ms of [4000, 4000, 4000, 4000, 6000, 10000]) await advance(ms);
      expect(health).toHaveBeenCalledTimes(6);
      expect(show).not.toHaveBeenCalled();
      expect(document.querySelector("main")).toBe(screen);
    } finally {
      show.mockRestore();
    }
  });

  it("discards both failures after a delayed browser timer and waits for new evidence", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    health.mockRejectedValue(miss);
    await advance(2 * WATCH_EVERY_MS);
    vi.setSystemTime(Date.now() + 1500);
    await advance(2 * WATCH_EVERY_MS);
    expect(health).toHaveBeenCalledTimes(4);
    expect(banners()).toHaveLength(0);
    await advance(WATCH_EVERY_MS);
    expect(banners()).toHaveLength(1);
  });

  it("starts a fresh elapsed clock on resume and never launches overlapping retries", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    health.mockRejectedValue(miss);
    await advance(3 * WATCH_EVERY_MS);
    const elapsed = (n: number) => expect(banners()[0].textContent).toContain(en.offline.retrying.replace("{{seconds}}", String(n)));
    await advance(3000);
    elapsed(3);
    act(() => { document.dispatchEvent(new Event("freeze")); });
    expect(banners()).toHaveLength(0);
    await advance(60_000);
    await act(async () => { document.dispatchEvent(new Event("resume")); });
    await advance(2 * WATCH_EVERY_MS);
    elapsed(0);
    const count = health.mock.calls.length;
    health.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(new Response());
    const retry = banners()[0].querySelector("button")!;
    act(() => { retry.click(); retry.click(); });
    await advance(2000);
    expect(health).toHaveBeenCalledTimes(count + 1);
    elapsed(2);
    await advance(4000);
    expect(health).toHaveBeenCalledTimes(count + 2);
    expect(banners()).toHaveLength(0);
  });

  it("does not reopen a background alert before a fresh answer, ignoring stale retry success", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    let answerStale!: (response: Response) => void;
    let answerFresh!: (response: Response) => void;
    health.mockRejectedValueOnce(miss).mockRejectedValueOnce(miss).mockRejectedValueOnce(miss)
      .mockReturnValueOnce(new Promise((resolve) => { answerStale = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { answerFresh = resolve; }))
      .mockResolvedValueOnce(new Response());
    await advance(3 * WATCH_EVERY_MS);
    expect(banners()).toHaveLength(1);
    await advance(2000);
    const stale = health.mock.lastCall?.[0]?.signal;
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(stale?.aborted).toBe(true);
    expect(banners()).toHaveLength(0);
    await advance(125_000);
    expect(health).toHaveBeenCalledTimes(4);
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    await act(async () => { answerStale(new Response()); });
    expect(health).toHaveBeenCalledTimes(5);
    expect(banners()).toHaveLength(0);
    await act(async () => { answerFresh(new Response()); });
    await advance(WATCH_EVERY_MS);
    expect(health).toHaveBeenCalledTimes(6);
    expect(banners()).toHaveLength(0);
  });

  it("requires fresh failures to show a previous alert again on resume", async () => {
    await mount();
    vi.useFakeTimers();
    await toStage("ready");
    health.mockRejectedValue(miss);
    await advance(3 * WATCH_EVERY_MS);
    expect(banners()).toHaveLength(1);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await advance(124_000);
    await act(async () => { window.dispatchEvent(new Event("pageshow")); });
    expect(health).toHaveBeenCalledTimes(4);
    expect(banners()).toHaveLength(0);
    await advance(WATCH_EVERY_MS);
    expect(health).toHaveBeenCalledTimes(5);
    expect(banners()).toHaveLength(0);
    await advance(WATCH_EVERY_MS);
    expect(health).toHaveBeenCalledTimes(6);
    expect(banners()).toHaveLength(1);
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
    const width = Math.min(window.innerWidth, 1280);
    Object.defineProperty(shell(), "clientWidth", { value: width });
    vi.spyOn(shell(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, width, 640));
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

describe("Help placement and ownership", () => {
  it("docks only when measured workspace chrome leaves enough room, without replacing Help or its contents", async () => {
    const originalObserver = globalThis.ResizeObserver;
    const observed = new Map<Element, () => void>();
    vi.stubGlobal("ResizeObserver", class {
      private readonly callback: () => void;
      private readonly targets = new Set<Element>();
      constructor(callback: () => void) { this.callback = callback; }
      observe(target: Element) { this.targets.add(target); observed.set(target, this.callback); }
      unobserve(target: Element) { this.targets.delete(target); observed.delete(target); }
      disconnect() { for (const target of this.targets) observed.delete(target); }
    });
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
    try {
      await mount();
      await toStage("ready");
      const row = shell();
      const rail = row.querySelector<HTMLElement>("[data-rail]")!;
      const inspector = row.querySelector<HTMLElement>(".cr-panel")!;
      const workspace = row.querySelector("[data-help-workspace]");
      let inspectorWidth = 344;
      Object.defineProperty(row, "clientWidth", { value: 1000 });
      Object.defineProperty(rail, "offsetWidth", { value: 56 });
      Object.defineProperty(inspector, "offsetWidth", { get: () => inspectorWidth });
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 1000, 720));
      act(() => {
        useFrame.getState().openHelp("memory");
        useFrame.getState().setHelpQuery("nvidia-smi");
      });
      await panelShown();
      const help = panel()!;
      const search = help.querySelector("input")!;
      const scroll = help.querySelector(".overflow-y-auto")!;
      expect(help.dataset.helpPanel).toBe("drawer");
      expect(observed.has(row)).toBe(true);
      expect(observed.has(rail)).toBe(true);
      inspectorWidth = 0;
      act(() => observed.get(inspector)!());
      expect(help.dataset.helpPanel).toBe("docked");
      expect(help.style.width).toBe("360px");
      expect(panel()).toBe(help);
      expect(help.querySelector("input")).toBe(search);
      expect(row.querySelector("[data-help-workspace]")).toBe(workspace);
      expect(document.activeElement).toBe(search);
      expect(search.value).toBe("nvidia-smi");
      expect(useFrame.getState().helpTopic).toBe("memory");
      inspectorWidth = 344;
      act(() => observed.get(rail)!());
      expect(help.dataset.helpPanel).toBe("drawer");
      expect(help.querySelector(".overflow-y-auto")).toBe(scroll);
      expect(localStorage.getItem("fl:help:on")).toBeNull();
    } finally {
      width.mockRestore();
      vi.stubGlobal("ResizeObserver", originalObserver);
    }
  });

  it("pins Help to the visible shell after Create has already scrolled at 500×800 and keeps the monitor's actions underneath", async () => {
    localStorage.setItem("fl:monitor:on", "1");
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(500);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    try {
      await mount();
      await toStage("ready");
      const row = shell();
      Object.defineProperty(row, "clientWidth", { value: 500 });
      const bounds = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -179, 500, 720));
      const monitor = document.querySelector<HTMLElement>("[data-resource-monitor].fixed")!;
      const opener = monitor.querySelector<HTMLButtonElement>("button.hint-mark")!;
      const dock = monitor.querySelector<HTMLButtonElement>(`button[aria-label="${en.float.dock}"]`)!;
      act(() => { opener.focus(); opener.click(); });
      await panelShown();
      const help = panel()!;
      const search = help.querySelector("input")!;
      const scroll = help.querySelector(".overflow-y-auto")!;
      const detach = helpButton(en.frame.help.detach);
      const close = helpButton(en.frame.help.close);
      expect(help.dataset.helpPanel).toBe("drawer");
      expect(help.classList.contains("fixed")).toBe(true);
      expect([help.style.left, help.style.top, help.style.width, help.style.height]).toEqual(["136px", "4px", "360px", "533px"]);
      expect(scroll.classList.contains("overscroll-contain")).toBe(true);
      expect(monitor.classList.contains("z-50")).toBe(true);
      expect(help.classList.contains("z-50")).toBe(true);
      expect(monitor.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.activeElement).toBe(search);

      bounds.mockReturnValue(new DOMRect(0, 56, 500, 720));
      act(() => { window.dispatchEvent(new Event("scroll")); });
      expect([help.style.top, help.style.height]).toEqual(["60px", "712px"]);
      expect(panel()).toBe(help);
      expect(help.querySelector(".overflow-y-auto")).toBe(scroll);

      act(() => useFrame.getState().setHelpQuery("nvidia-smi"));
      const result = help.querySelector<HTMLButtonElement>('[data-help-topic="memory"]')!;
      act(() => detach.focus());
      expect(press("Tab", { shiftKey: true }).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(result);
      expect(press("Tab").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(detach);
      expect(press("Tab").defaultPrevented).toBe(false);

      const backgroundKey = vi.fn();
      window.addEventListener("keydown", backgroundKey);
      try {
        expect(press("Enter", {}, result).defaultPrevented).toBe(false);
        expect(backgroundKey).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("keydown", backgroundKey);
      }

      const hitTest = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
      Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(() => [close, dock]) });
      const dockBounds = vi.spyOn(dock, "getClientRects").mockReturnValue(clientRects(new DOMRect(460, 68, 13, 13)));
      try {
        act(() => dock.focus());
        expect(document.activeElement).toBe(search);
        expect(press("Enter", {}, dock).defaultPrevented).toBe(true);
      } finally {
        dockBounds.mockRestore();
        if (hitTest) Object.defineProperty(document, "elementsFromPoint", hitTest);
        else Reflect.deleteProperty(document, "elementsFromPoint");
      }
      press("Escape");
      expect(search.value).toBe("");
      expect(help.querySelector("article h3")?.textContent).toBe(en.frame.help.memory.title);
      press("Escape");
      expect(help.querySelector("article")).toBeNull();
      press("Escape");
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(document.querySelector("[data-resource-monitor].fixed")).toBe(monitor);
      expect(localStorage.getItem("fl:monitor:on")).toBe("1");
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it.each([500, 600, 601])("keeps the drawer usable when the shell is outside the visible viewport at %ipx", async (size) => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(size);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    const visual = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: size, height: 800 });
    const saved = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: visual });
    try {
      await mount();
      await toStage("ready");
      const row = shell();
      Object.defineProperty(row, "clientWidth", { value: size });
      const bounds = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -760, size, 720));
      pressF1();
      await panelShown();
      const help = panel()!;
      const search = help.querySelector("input")!;
      const body = help.querySelector(".overflow-y-auto");
      const geometry = () => [help.style.left, help.style.top, help.style.width, help.style.height];
      expect(geometry()).toEqual([`${size - 364}px`, "4px", "360px", "792px"]);
      expect(document.activeElement).toBe(search);

      bounds.mockReturnValue(new DOMRect(0, -715, size, 720));
      act(() => { window.dispatchEvent(new Event("scroll")); });
      expect(geometry()).toEqual([`${size - 364}px`, "4px", "360px", "792px"]);

      bounds.mockReturnValue(new DOMRect(size + 30, 20, size, 720));
      act(() => {
        Object.assign(visual, { offsetLeft: 31, offsetTop: 40, width: 320, height: 450 });
        visual.dispatchEvent(new Event("resize"));
      });
      expect(geometry()).toEqual(["35px", "44px", "312px", "442px"]);
      act(() => {
        visual.offsetTop = 100;
        visual.dispatchEvent(new Event("scroll"));
      });
      expect(geometry()).toEqual(["35px", "104px", "312px", "442px"]);
      expect(panel()).toBe(help);
      expect(help.querySelector("input")).toBe(search);
      expect(help.querySelector(".overflow-y-auto")).toBe(body);

      press("Escape");
      expect(panel()).toBeNull();
      bounds.mockClear();
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        window.dispatchEvent(new Event("resize"));
        visual.dispatchEvent(new Event("scroll"));
        visual.dispatchEvent(new Event("resize"));
      });
      expect(bounds).not.toHaveBeenCalled();
    } finally {
      width.mockRestore();
      height.mockRestore();
      if (saved) Object.defineProperty(window, "visualViewport", saved);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("uses the same Help at 1280px when the shell is offscreen and restores its dock when the shell returns", async () => {
    const saved = '{"x":900,"y":500}';
    localStorage.setItem("fl:help:on", "0");
    localStorage.setItem("fl:help:pos", saved);
    localStorage.setItem("fl:monitor:on", "1");
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    try {
      await mount();
      await toStage("ready");
      const row = shell();
      Object.defineProperty(row, "clientWidth", { value: 1280 });
      const bounds = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -760, 1280, 720));
      const opener = document.querySelector<HTMLButtonElement>("[data-resource-monitor].fixed button.hint-mark")!;
      act(() => { opener.focus(); opener.click(); });
      await panelShown();
      const help = panel()!;
      const search = help.querySelector("input")!;
      const body = help.querySelector(".overflow-y-auto")!;
      const close = helpButton(en.frame.help.close);
      act(() => useFrame.getState().setHelpQuery("nvidia-smi"));
      expect(help.dataset.helpPanel).toBe("drawer");
      expect([help.style.left, help.style.top, help.style.width, help.style.height]).toEqual(["916px", "4px", "360px", "792px"]);
      expect(document.activeElement).toBe(search);
      expect(body.classList.contains("overscroll-contain")).toBe(true);

      bounds.mockReturnValue(new DOMRect(1310, 56, 1280, 720));
      act(() => window.dispatchEvent(new Event("scroll")));
      expect(help.dataset.helpPanel).toBe("drawer");

      bounds.mockReturnValue(new DOMRect(0, 56, 1280, 720));
      act(() => window.dispatchEvent(new Event("scroll")));
      expect(help.dataset.helpPanel).toBe("docked");
      expect(help.style.top).toBe("");
      expect(panel()).toBe(help);
      expect(help.querySelector("input")).toBe(search);
      expect(help.querySelector(".overflow-y-auto")).toBe(body);
      expect(helpButton(en.frame.help.close)).toBe(close);
      expect(search.value).toBe("nvidia-smi");
      expect(useFrame.getState().helpTopic).toBe("memory");
      expect(document.activeElement).toBe(search);
      expect(localStorage.getItem("fl:help:on")).toBe("0");
      expect(localStorage.getItem("fl:help:pos")).toBe(saved);
      act(() => close.click());
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(opener);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("redirects an already-focused lower action only when changed geometry covers it, not a modal's focus", async () => {
    localStorage.setItem("fl:monitor:on", "1");
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(500);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    const hitTest = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    try {
      await mount();
      await toStage("ready");
      const row = shell();
      Object.defineProperty(row, "clientWidth", { value: 500 });
      const bounds = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 500, 720));
      const dock = document.querySelector<HTMLButtonElement>(`[data-resource-monitor].fixed button[aria-label="${en.float.dock}"]`)!;
      vi.spyOn(dock, "getClientRects").mockReturnValue(clientRects(new DOMRect(460, 36, 28, 28)));
      Object.defineProperty(document, "elementsFromPoint", {
        configurable: true,
        value: (_x: number, y: number) => {
          const help = panel();
          return help && y >= parseFloat(help.style.top) ? [help, dock] : [dock];
        },
      });
      act(() => { dock.focus(); useFrame.getState().setHelpOpen(true); });
      await panelShown();
      const help = panel()!;
      const search = help.querySelector("input")!;
      expect(document.activeElement).toBe(dock);

      bounds.mockReturnValue(new DOMRect(0, 52, 500, 720));
      act(() => window.dispatchEvent(new Event("scroll")));
      expect(document.activeElement).toBe(dock);

      bounds.mockReturnValue(new DOMRect(0, -80, 500, 720));
      act(() => window.dispatchEvent(new Event("scroll")));
      expect(panel()).toBe(help);
      expect(help.style.top).toBe("4px");
      expect(document.activeElement).toBe(search);
      expect(press("Escape").defaultPrevented).toBe(true);
      expect(panel()).toBeNull();
      expect(localStorage.getItem("fl:monitor:on")).toBe("1");

      await act(async () => useFrame.getState().setHelpOpen(true));
      await panelShown();
      act(() => openSettings("cloud"));
      await act(async () => { await import("../src/components/settings/SettingsHost"); });
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]')!;
      const active = document.activeElement as HTMLElement;
      expect(dialog.contains(active)).toBe(true);
      vi.spyOn(active, "getClientRects").mockReturnValue(clientRects(new DOMRect(460, 36, 28, 28)));
      const modalHits = vi.fn(() => [helpButton(en.frame.help.close), active]);
      Object.defineProperty(document, "elementsFromPoint", {
        configurable: true,
        value: modalHits,
      });
      bounds.mockReturnValue(new DOMRect(0, -100, 500, 720));
      act(() => window.dispatchEvent(new Event("resize")));
      expect(document.activeElement).toBe(active);
      expect(modalHits).not.toHaveBeenCalled();
      press("Escape");
      expect(dialog.isConnected).toBe(false);
      expect(panel()).not.toBeNull();
    } finally {
      width.mockRestore();
      height.mockRestore();
      if (hitTest) Object.defineProperty(document, "elementsFromPoint", hitTest);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  });

  it("moves focus after scrolling covers the last visible strip of a clipped button", async () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(500);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    const hitTest = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    const activate = vi.fn();
    try {
      await mount(createElement("div", { "data-clip": "", style: { overflowY: "auto" } },
        createElement("button", { onClick: activate }, "Lower action")));
      const row = shell();
      Object.defineProperty(row, "clientWidth", { value: 500 });
      const bounds = vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 500, 720));
      const clip = document.querySelector<HTMLElement>("[data-clip]")!;
      const lower = clip.querySelector("button")!;
      Object.defineProperties(clip, { clientTop: { value: 2 }, clientHeight: { value: 26 } });
      vi.spyOn(clip, "getBoundingClientRect").mockReturnValue(new DOMRect(430, 54, 70, 30));
      const buttonRect = new DOMRect(460, 44, 28, 1600);
      vi.spyOn(lower, "getClientRects").mockReturnValue(clientRects(buttonRect));
      vi.spyOn(lower, "getBoundingClientRect").mockReturnValue(buttonRect);
      const hits = vi.fn((x: number, y: number) => {
        if (x < 460 || x >= 488 || y < 56 || y >= 82) return [];
        const help = panel()!;
        return y >= Number.parseFloat(help.style.top) ? [help, lower] : [lower];
      });
      Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: hits });
      act(() => { lower.focus({ preventScroll: true }); useFrame.getState().setHelpOpen(true); });
      await panelShown();
      const help = panel()!;
      vi.spyOn(help, "getBoundingClientRect").mockImplementation(() =>
        new DOMRect(136, Number.parseFloat(help.style.top), 360, Number.parseFloat(help.style.height)));
      const search = help.querySelector("input")!;
      expect(help.style.top).toBe("60px");
      expect(hits(474, buttonRect.top + buttonRect.height / 2)).toEqual([]);
      expect(document.activeElement).toBe(lower);
      expect(press("Enter").defaultPrevented).toBe(false);
      expect(press(" ").defaultPrevented).toBe(false);

      const lowerFocus = vi.fn();
      const lowerKeys = vi.fn();
      lower.addEventListener("focusin", lowerFocus);
      lower.addEventListener("keydown", lowerKeys);
      lower.addEventListener("keyup", lowerKeys);
      hits.mockClear();
      bounds.mockReturnValue(new DOMRect(0, -80, 500, 720));
      act(() => clip.dispatchEvent(new Event("scroll")));
      expect(panel()).toBe(help);
      expect(help.style.top).toBe("4px");
      expect(lowerFocus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(search);
      expect(hits).toHaveBeenCalled();
      expect(hits.mock.calls.every(([, y]) => y >= 56 && y < 82)).toBe(true);

      expect(press("Enter", {}, lower).defaultPrevented).toBe(true);
      expect(press(" ", {}, lower).defaultPrevented).toBe(true);
      const spaceUp = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
      act(() => { lower.dispatchEvent(spaceUp); });
      expect(spaceUp.defaultPrevented).toBe(true);
      expect(lowerKeys).not.toHaveBeenCalled();
      expect(activate).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(search);
    } finally {
      width.mockRestore();
      height.mockRestore();
      if (hitTest) Object.defineProperty(document, "elementsFromPoint", hitTest);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  });

  it("clamps detached Help without rewriting coordinates and returns to the saved position on a larger viewport", async () => {
    const saved = '{"x":900,"y":500}';
    localStorage.setItem("fl:help:on", "1");
    localStorage.setItem("fl:help:pos", saved);
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(280);
    const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(300);
    try {
      await mount();
      Object.defineProperty(shell(), "clientWidth", { get: () => window.innerWidth });
      vi.spyOn(shell(), "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 56, window.innerWidth, 720));
      pressF1();
      await panelShown();
      const help = panel()!;
      expect(help.dataset.helpPanel).toBe("floating");
      expect(help.style.width).toBe("272px");
      expect([help.style.left, help.style.top]).toEqual(["4px", "136px"]);
      act(() => helpButton(en.frame.help.dock).click());
      expect(panel()).toBe(help);
      expect(help.dataset.helpPanel).toBe("drawer");
      expect(localStorage.getItem("fl:help:on")).toBe("0");
      width.mockReturnValue(1280);
      height.mockReturnValue(800);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(help.dataset.helpPanel).toBe("docked");
      act(() => helpButton(en.frame.help.detach).click());
      expect(panel()).toBe(help);
      expect(help.dataset.helpPanel).toBe("floating");
      expect([help.style.left, help.style.top]).toEqual(["900px", "500px"]);
      expect(localStorage.getItem("fl:help:pos")).toBe(saved);
      act(() => helpButton(en.frame.help.dock).click());
      expect(panel()).toBe(help);
      expect(help.dataset.helpPanel).toBe("docked");
      expect(localStorage.getItem("fl:help:pos")).toBe(saved);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it.each([
    { position: "{", preference: "1", placement: "floating" },
    { position: '{"x":"no","y":72}', preference: "0", placement: "docked" },
  ])("recovers from invalid Help coordinates ($position) without clearing placement", async ({ position, preference, placement }) => {
    localStorage.setItem("fl:help:on", preference);
    localStorage.setItem("fl:help:pos", position);
    await mount();
    const width = Math.min(window.innerWidth, 1280);
    Object.defineProperty(shell(), "clientWidth", { value: width });
    vi.spyOn(shell(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, width, 640));
    pressF1();
    await panelShown();
    const help = panel()!;
    const warning = help.querySelector('[role="alert"]')!;
    expect(warning.textContent).toContain("help.position_invalid");
    const reset = warning.querySelector("button")!;
    expect(reset.textContent).toBe(en.canvasRegion.reset);
    expect(document.activeElement).toBe(reset);
    expect(localStorage.getItem("fl:help:pos")).toBe(position);
    act(() => reset.click());
    expect(panel()).toBe(help);
    expect(help.dataset.helpPanel).toBe(placement);
    expect(help.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(help.querySelector("input"));
    expect(localStorage.getItem("fl:help:pos")).toBeNull();
    expect(localStorage.getItem("fl:help:on")).toBe(preference);
    press("Escape");
    pressF1();
    await panelShown();
    expect(panel()!.dataset.helpPanel).toBe(placement);
  });

  it("returns to the live rail opener but leaves a newer Settings dialog in control", async () => {
    await mount();
    await toStage("ready");
    Object.defineProperty(shell(), "clientWidth", { value: 500 });
    const { useCreate } = await import("../src/components/create/createStore");
    act(() => useCreate.setState({ groupByTask: true, tasksOpen: true }));
    const rail = document.querySelector(".cr-strip")!;
    const opener = rail.querySelector<HTMLButtonElement>(`button[aria-label="${en.frame.help.title}"]`)!;
    act(() => opener.click());
    await panelShown();
    press("Escape");
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(opener);

    act(() => opener.click());
    await panelShown();
    rail.setAttribute("inert", "");
    press("Escape");
    expect(panel()).toBeNull();
    expect(document.activeElement).not.toBe(opener);
    rail.removeAttribute("inert");

    act(() => opener.click());
    await panelShown();
    act(() => openSettings("cloud"));
    await act(async () => { await import("../src/components/settings/SettingsHost"); });
    const settings = document.querySelector('[role="dialog"][aria-modal="true"]')!;
    expect(settings.contains(document.activeElement)).toBe(true);
    press("Escape");
    expect(settings.isConnected).toBe(false);
    expect(panel()).not.toBeNull();

    await act(async () => openSettings("cloud"));
    const focus = document.activeElement;
    expect(document.querySelector('[role="dialog"][aria-modal="true"]')!.contains(focus)).toBe(true);
    act(() => useFrame.getState().closeHelp());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(focus);
  });
});
