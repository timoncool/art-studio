import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { createElement, act, Fragment, StrictMode, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";
import type { FirstRunReport, HwSnapshot } from "../src/lib/api";
import type { HubItem } from "../src/lib/studioHub";

const GIB = 1024 ** 3;
const snapshot: HwSnapshot = {
  gpuName: "Test card", totalVram: 12 * GIB, usedVram: 3 * GIB, freeVram: 9 * GIB,
  gpuUtilization: 42, temperature: 50, powerDraw: 65, powerLimit: 100,
  processRam: GIB, totalRam: 32 * GIB, usedRam: 8 * GIB, message: "",
};
type Answers = { selection: Record<string, string>; loaded: unknown; queue: unknown; down: boolean; broken: boolean; hardware: HwSnapshot };
const answers: Answers = { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false, hardware: snapshot };
let snapshotDown = false;
let keySettingsGate: Promise<void> | undefined;
let hubItems: HubItem[] = [];
const hubNews: HubItem = {
  id: "keyboard-news", kind: "news", priority: 0, date: null, eligible: true, dismissible: true,
  theme: null, image: null, ad: null, rules: { delay_s: 0, views: null },
  content: { en: { title: "Hub keyboard fixture", body: "An item that can disappear.", buttons: [
    { label: "Open news fixture", action: "open", target: "news", style: "primary" },
    { label: "Open settings fixture", action: "open", target: "settings", style: "secondary" },
    { label: "Open models fixture", action: "open", target: "models", style: "secondary" },
    { label: "Open update fixture", action: "open", target: "update", style: "secondary" },
  ] } },
};
const asked: string[] = [];
const firstRun: FirstRunReport = {
  passed: false, how: null, low_memory: false, mode: "local", gpu: { name: snapshot.gpuName, vram_bytes: snapshot.totalVram },
  ram_bytes: snapshot.totalRam, verdict: "ready", reason: "", exits: [], recommended_set: null, free_bytes: null,
  minimum: null, sets: [],
};
const worksQueries: string[] = [];
const worksReplies: Promise<Response>[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const worksReply = (total?: number) => json({ works: [{ id: "only-one-in-page" }], next: 1, facets: total === undefined ? undefined : { total } });
const deferWorks = () => {
  let resolve!: (response: Response) => void;
  worksReplies.push(new Promise<Response>((accept) => { resolve = accept; }));
  return resolve;
};

vi.stubGlobal("fetch", async (input: string) => {
  const url = new URL(input, "http://x.test");
  const path = url.pathname;
  asked.push(path);
  if (answers.down) throw new TypeError("Failed to fetch");
  if (path === "/v1/hub/state") return json({
    telemetry: { enabled: false, acknowledged: false, disabledByEnv: true, install: null },
    source: null, fetchedAt: null, lastError: null, items: hubItems,
  });
  if (path.startsWith("/v1/hub/notices/")) return json({ ok: true });
  if (path === "/works") {
    worksQueries.push(url.search);
    return worksReplies.shift() ?? worksReply();
  }
  if (answers.broken && path === "/queue") return json({ error: "boom", detail: "the queue is broken" }, 500);
  if (path === "/engine/settings") return json({ selection: answers.selection, choices: { local_backend: [], run_mode: [] }, version: "0" });
  if (path === "/engine/openrouter/settings") {
    if (keySettingsGate) await keySettingsGate;
    return json({ configured: false, source: null, environment_variable: "OPENROUTER_API_KEY" });
  }
  if (path === "/engines") return json({ engines: [], loaded: { busy: false, loaded: answers.loaded } });
  if (path === "/queue") return json(answers.queue);
  if (path === "/hw/snapshot") {
    if (snapshotDown) throw new TypeError("Failed to fetch");
    return json(answers.hardware);
  }
  if (path === "/first-run") return json(firstRun);
  if (path === "/first-run/finish") return json({ passed: true, how: "look_around" });
  return new Promise<Response>(() => {});
});

vi.stubGlobal("EventSource", class { close() {} });
vi.stubGlobal("__APP_VERSION__", "0.0.0");

const { default: App } = await import("../src/App");
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { default: StatusChips } = await import("../src/components/shell/StatusChips");
const { default: ResourceMonitor } = await import("../src/components/ResourceMonitor");
const { default: TopBar } = await import("../src/components/shell/TopBar");
const { default: HubPopup } = await import("../src/components/HubPopup");
const { hubChanged, openNews } = await import("../src/lib/studioHub");
const { openSettings } = await import("../src/lib/settingsNav");
const { isVisibleLayerElement, topModal } = await import("../src/lib/modal");
const { useFrame } = await import("../src/lib/frame");
const { useStore } = await import("../src/store");
const { useProjects } = await import("../src/components/projects/projectStore");
const { default: KeysChip } = await import("../src/components/shell/KeysChip");
const { WORKS_CHANGED } = await import("../src/lib/mcpBridge");

const project = (id: string) => ({ id, name: id, revision: 1, pinned: false, boards: [] });
const worksChanged = (deleted = false) => window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "new-work", deleted } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function mount(part: ReactNode = createElement(StatusChips), useClock = false) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en }, ru: { t: ru } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  if (useClock) vi.useFakeTimers();
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, part)));
  if (!useClock) await settle();
  return i18n;
}

const chips = () => Array.from(document.querySelectorAll("[data-chip]")).map((chip) => `${chip.getAttribute("data-chip")}: ${chip.textContent}`);

beforeEach(() => {
  Object.assign(answers, { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false, hardware: snapshot });
  asked.length = 0;
  worksQueries.length = 0;
  worksReplies.length = 0;
  useProjects.setState({ current: null, status: "saved", conflict: null, failure: null });
  localStorage.removeItem("fl:monitor:on");
  localStorage.removeItem("art-seen-news");
  hubItems = [];
  snapshotDown = false;
  keySettingsGate = undefined;
  useStore.setState({ activities: [], stage: "boot", section: "create", overlay: null });
  useFrame.setState({ width: null });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the status line from the service's answers", () => {
  it("says only the device while nothing is loaded and nothing waits", async () => {
    await mount();
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
    expect(asked).toEqual(expect.arrayContaining(["/engine/settings", "/engines", "/queue"]));
  });

  it("says the automatic device on a fresh install, where nothing is chosen yet", async () => {
    answers.selection = {};
    await mount();
    expect(chips()).toEqual(["device: Auto"]);
  });

  it("says the cloud run mode beside the device", async () => {
    answers.selection = { local_backend: "auto", run_mode: "cloud" };
    await mount();
    expect(chips()).toEqual(["device: Auto", "runMode: cloud"]);
    answers.selection = { local_backend: "cpu", run_mode: "mixed" };
    await act(async () => { window.dispatchEvent(new CustomEvent("art:selection-changed")); });
    await settle();
    expect(chips()).toEqual(["device: CPU", "runMode: local + cloud"]);
  });

  it("names the model in memory with its card memory, and the queue that waits", async () => {
    answers.loaded = { engine: "sdcpp", set: "flux3-klein-q4", family: "flux3", vram_bytes: 6.5 * 1024 ** 3, idle_seconds: 4 };
    answers.queue = { paused: false, running: "j1", cancelling: false, waiting: 3, removed: 0 };
    await mount();
    expect(chips()).toEqual(["device: GPU (CUDA)", "model: flux3-klein-q4 · 6.5 GB", "queue: queue 3"]);
  });

  it("keeps the setup line focused on the device and model", async () => {
    answers.loaded = { engine: "sdcpp", set: "flux3-klein-q4", family: "flux3", vram_bytes: 6.5 * GIB, idle_seconds: 4 };
    answers.queue = { paused: true, waiting: 3 };
    useProjects.setState({ current: project("first") });
    await mount(createElement(StatusChips, { ready: false }));
    await act(async () => { worksChanged(); });
    expect(worksQueries).toEqual([]);
    expect(chips()).toEqual(["device: GPU (CUDA)", "model: flux3-klein-q4 · 6.5 GB"]);
  });

  it("reads the global total and refreshes it after works are added or deleted", async () => {
    answers.queue = { paused: false, waiting: 3 };
    useProjects.setState({ current: project("first") });
    worksReplies.push(Promise.resolve(worksReply(7)));
    await mount(createElement("footer", null, createElement(StatusChips), createElement(KeysChip)));
    const [queueButton, galleryButton, keysButton] = document.querySelectorAll<HTMLButtonElement>("footer button");
    const keysText = keysButton.textContent;
    expect(chips()).toEqual(["device: GPU (CUDA)", "queue: queue 3", "gallery: gallery 7", "autosave: saved"]);

    worksReplies.push(Promise.resolve(worksReply(8)));
    await act(async () => { worksChanged(); });
    expect(galleryButton.textContent).toBe("gallery 8");

    worksReplies.push(Promise.resolve(worksReply(7)));
    await act(async () => { worksChanged(true); });
    expect(galleryButton.textContent).toBe("gallery 7");
    expect(worksQueries).toEqual(Array(3).fill("?limit=1&facets=1"));
    expect(asked.filter((path) => path === "/queue")).toHaveLength(1);
    expect(queueButton.textContent).toBe("queue 3");
    expect(document.querySelector("footer > button")).toBe(keysButton);
    expect(keysButton.textContent).toBe(keysText);

    await act(async () => { galleryButton.click(); });
    expect(useStore.getState().section).toBe("library");
  });

  it("accepts zero, ignores older replies and drops the count when the latest read fails or has no facets", async () => {
    const older = deferWorks();
    const newer = deferWorks();
    await mount();
    await act(async () => { worksChanged(); });
    await act(async () => { newer(worksReply(0)); });
    expect(chips()).toContain("gallery: gallery 0");
    await act(async () => { older(worksReply(7)); });
    expect(chips()).toContain("gallery: gallery 0");

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    worksReplies.push(Promise.resolve(json({ error: "boom", detail: "the gallery is broken" }, 500)));
    await act(async () => { worksChanged(); });
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
    expect(logged).toHaveBeenCalledWith("[ERROR] the gallery count could not be read:", expect.any(Error));
    worksReplies.push(Promise.resolve(worksReply(9)), Promise.resolve(worksReply()));
    await act(async () => { worksChanged(); });
    expect(chips()).toContain("gallery: gallery 9");
    await act(async () => { worksChanged(); });
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
  });

  it("shows only the current project's autosave state", async () => {
    await mount();
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
    const state = async (patch: Partial<ReturnType<typeof useProjects.getState>>) => {
      await act(async () => { useProjects.setState(patch); });
    };
    await state({ current: project("first"), status: "pending" });
    expect(chips()).toContain("autosave: saving…");
    await state({ status: "saving" });
    expect(chips()).toContain("autosave: saving…");
    await state({ status: "saved" });
    expect(chips()).toContain("autosave: saved");
    await state({ status: "failed", failure: "cannot write first" });
    expect(chips()).toContain("autosave: not saved");

    await state({ current: project("second"), status: "saved", failure: null });
    expect(chips()).toContain("autosave: saved");
    await state({ status: "pending", conflict: { revision: 2, changedBy: null } });
    expect(chips()).toContain("autosave: not saved");
    await state({ status: "conflict", conflict: null });
    expect(chips()).toContain("autosave: not saved");
    await state({ current: null });
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
  });

  it("leads from the queue chip to the queue", async () => {
    answers.queue = { paused: true, running: null, cancelling: false, waiting: 2, removed: 0 };
    await mount();
    expect(chips()).toContain("queue: queue paused · 2");
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-chip="queue"]')!.click(); });
    expect(useStore.getState().section).toBe("queue");
  });

  it("counts errors that came after the journal was last looked at and opens the journal", async () => {
    await mount();
    const before = useFrame.getState().journalAsked;
    await act(async () => { useStore.setState({ activities: [{ t: Date.now() + 1000, text: "failed", kind: "error" }, { t: Date.now() + 1000, text: "fine", kind: "done" }] }); });
    expect(chips()).toContain("notices: errors 1");
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-chip="notices"]')!.click(); });
    expect(useFrame.getState().journalAsked).toBe(before + 1);
  });

  it("says a lost connection instead of everything else", async () => {
    answers.down = true;
    await mount();
    expect(chips()).toEqual(["connection: the studio's service does not answer"]);
    const chip = document.querySelector<HTMLButtonElement>('[data-chip="connection"]')!;
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.title).toBe("Start the studio again; if it does not help, look into the logs folder (service.offline). Click to check again");
    answers.down = false;
    await act(async () => { chip.click(); });
    await settle();
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
  });

  it("keeps what it showed when the service answers with an error, and logs it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount();
    answers.broken = true;
    await act(async () => { window.dispatchEvent(new CustomEvent("art:jobs-changed", { detail: { changed: "jobs" } })); });
    await settle();
    expect(chips()).toEqual(["device: GPU (CUDA)"]);
    expect(logged).toHaveBeenCalled();
  });
});

describe("the resource monitor", () => {
  const monitor = () => document.querySelector<HTMLButtonElement>("[data-resource-monitor] > button")!;
  const samples = () => asked.filter((path) => path === "/hw/snapshot").length;
  const tick = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const mountMonitor = () => mount(createElement(StrictMode, null,
    createElement("header", null, createElement("div", { id: "dock-slot" }), createElement(ResourceMonitor))), true);

  it("keeps the same monitor and polling subscription from first run through Home and Create", async () => {
    useStore.setState({ stage: "setup", section: "home" });
    await mount(createElement(StrictMode, null, createElement(App)), true);
    await act(async () => { await import("../src/components/setup/FirstRun"); });
    expect(document.querySelector("h1")?.textContent).toBe(en.firstRun.machineTitle);
    const button = monitor();
    expect(button?.closest("#dock-slot")).not.toBeNull();
    expect(samples()).toBe(1);

    const skip = Array.from(document.querySelectorAll("button")).find(button => button.textContent === en.firstRun.skip);
    expect(skip).toBeDefined();
    await act(async () => { skip!.click(); });
    expect(document.querySelector('main[data-section="home"]')).not.toBeNull();
    expect(monitor()).toBe(button);
    await tick();
    expect(samples()).toBe(2);

    await act(async () => {
      useStore.setState({ section: "create" });
      useFrame.getState().setWidth(360);
    });
    expect(document.querySelector('main[data-section="create"]')).not.toBeNull();
    expect(document.querySelector("header")?.dataset.headerLevel).toBe("narrow");
    expect(monitor()).toBe(button);
    expect(button.getAttribute("aria-label")).toContain("GPU 42%");
    await tick();
    expect(samples()).toBe(3);
  });

  it("moves one focusable chip into the scoped settings slot and back without restarting the sampler", async () => {
    await mountMonitor();
    const header = document.querySelector("header")!;
    expect(monitor().closest("#dock-slot")).not.toBeNull();
    expect(samples()).toBe(1);
    const settings = document.createElement("div");
    settings.dataset.settingsMonitorScope = "settings-fixture";
    settings.innerHTML = '<div role="dialog" aria-modal="true"><div><div data-resource-monitor-slot data-settings-monitor-slot><button>Done</button></div></div></div>';
    await act(async () => {
      header.append(settings);
      useStore.setState({ overlay: "settings" });
    });
    const chip = monitor();
    expect(settings.contains(chip)).toBe(true);
    chip.focus();
    await act(async () => { chip.click(); });
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(settings.querySelector("section")?.textContent).toContain("3.0 GB / 12.0 GB");
    expect(document.activeElement).toBe(chip);

    const profile = document.createElement("div");
    profile.innerHTML = '<div role="alertdialog" aria-modal="true"><div data-resource-monitor-slot><button>Cancel</button></div></div>';
    await act(async () => { settings.append(profile); });
    expect(profile.contains(chip)).toBe(false);
    expect(monitor()).toBe(chip);
    expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
    await act(async () => { profile.remove(); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(samples()).toBe(1);
    await tick();
    expect(samples()).toBe(2);
    await act(async () => {
      settings.remove();
      useStore.setState({ overlay: null });
    });
    expect(monitor().closest("#dock-slot")).not.toBeNull();
    expect(samples()).toBe(2);
  });

  it("keeps its button when readings are lost and displays them again after reconnecting", async () => {
    await mountMonitor();
    const button = monitor();
    expect(button.getAttribute("aria-label")).toContain("GPU 42%");
    answers.down = true;
    await tick();
    expect(monitor()).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Resources: the studio's service does not answer");
    expect(button.textContent).not.toContain("42%");
    answers.down = false;
    answers.hardware = { ...snapshot, gpuName: "", totalRam: 0, usedRam: 0 };
    await tick();
    expect(button.getAttribute("aria-label")).toBe("Resources: unknown");
    answers.hardware = { ...snapshot, gpuName: "" };
    await tick();
    expect(button.getAttribute("aria-label")).toBe("Resources: RAM 25%");
    expect(samples()).toBe(4);
  });

  const press = (key: string, shiftKey = false) => act(async () => {
    const focused = document.activeElement!;
    const allowed = focused.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    if (!allowed) return;
    // Happy DOM does not implement native button activation or sequential focus navigation.
    if (key === "Enter" && focused instanceof HTMLButtonElement) focused.click();
    if (key === "Tab") {
      const controls = Array.from(document.querySelectorAll<HTMLElement>("button, a[href], [tabindex]"))
        .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && isVisibleLayerElement(element));
      controls.at(controls.indexOf(focused as HTMLElement) + (shiftKey ? -1 : 1))?.focus();
    }
  });
  const dispatchModalTab = async (shiftKey = false) => {
    const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    await act(async () => { document.activeElement!.dispatchEvent(tab); });
    return tab.defaultPrevented;
  };
  const wrapModalTab = async (shiftKey = false) => {
    expect(await dispatchModalTab(shiftKey)).toBe(true);
  };
  const mountHeaderMonitor = async (width = 1280, useClock = false, Header = TopBar, Monitor = ResourceMonitor, extra?: ReactNode) => {
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches("header") ? new DOMRect(0, 0, width, 56) : measure.call(this);
    });
    // Vitest does not process Tailwind utilities into CSS for Happy DOM.
    const layers = createElement("style", null, `
      .fixed { position: fixed; }
      [class~="z-50"] { z-index: 50; }
      [class~="z-[68]"] { z-index: 68; }
      [class~="z-[70]"] { z-index: 70; }
      [class~="z-[80]"] { z-index: 80; }
      ${width < 640 ? 'nav[class~="sm:flex"] { display: none; }' : ""}
    `);
    const i18n = await mount(createElement(StrictMode, null, layers, extra, createElement(Header), createElement(Monitor),
      createElement("button", { type: "button" }, "Outside")), useClock);
    await act(async () => { hubChanged(); });
    return i18n;
  };
  const labelButton = (label: string, within: ParentNode) =>
    within.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const newsDialog = () => document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${en.news.title}"]`);
  const activeDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
  const newsControl = (label: string) => Array.from(newsDialog()!.querySelectorAll<HTMLButtonElement>("article button"))
    .find((button) => button.textContent === label)!;
  const readSettings = () => act(async () => { await vi.dynamicImportSettled(); });
  const requestSettings = async () => {
    await act(async () => { openSettings("about"); });
    await readSettings();
  };
  const readings = () => document.getElementById(monitor().getAttribute("aria-controls")!)!
    .querySelector<HTMLElement>('[tabindex="0"]')!;
  const openNewsFromHeader = async (width: number) => {
    const opener = labelButton(width === 500 ? en.nav.more : en.news.title, document.querySelector("header")!);
    opener.focus();
    if (width === 500) await press("ArrowDown");
    await press("Enter");
    return opener;
  };

  it.each([1280, 500])("marks new Hub news on repeat without moving focus at width %i", async (width) => {
    hubItems = [hubNews];
    await mountHeaderMonitor(width);
    const opener = await openNewsFromHeader(width);
    const dialog = newsDialog()!;
    expect(document.activeElement).toBe(labelButton(en.news.close, dialog));
    const focused = newsControl("Open news fixture");
    focused.focus();
    hubItems = [{ ...hubNews, id: "new-top", date: "2026-12-04", content: { en: { title: "New fixture", body: "", buttons: [] } } }, hubNews];
    await act(async () => { hubChanged(); });
    expect(localStorage.getItem("art-seen-news")).toBe("hub:keyboard-news");
    await press("Enter");
    expect(newsDialog()).toBe(dialog);
    expect(document.activeElement).toBe(focused);
    await press("Tab");
    expect(document.activeElement).toBe(newsControl("Open settings fixture"));
    await press("Tab", true);
    expect(document.activeElement).toBe(focused);
    await press("Escape");
    expect(newsDialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(localStorage.getItem("art-seen-news")).toBe("hub:new-top");
  });

  it("ships localized news and the complete local changelog even without Hub", async () => {
    const bundled = JSON.parse(readFileSync(new NodeURL("../src/data/news.json", import.meta.url), "utf8")) as {
      id: string; date: string; title: Record<string, string>; body: Record<string, string>;
    }[];
    expect(bundled.length).toBeGreaterThan(0);
    expect(new Set(bundled.map(item => item.id)).size).toBe(bundled.length);
    for (const item of bundled) {
      expect(item.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const lang of ["en", "ru", "zh", "es", "pt", "fr"]) {
        expect(item.title[lang]?.trim()).toBeTruthy();
        expect(item.body[lang]?.trim()).toBeTruthy();
      }
    }
    hubItems = [];
    await mountHeaderMonitor();
    await act(async () => { openNews(); });
    const dialog = newsDialog()!;
    expect(dialog.querySelectorAll("article")).toHaveLength(bundled.length);
    expect(dialog.querySelector("article h3")?.textContent).toBe(bundled[0].title.en);
    const support = "https://timoncool.github.io/art-studio/donate.html";
    for (const body of Object.values(bundled[0].body)) expect(body).toContain("](" + support + ")");
    expect(dialog.querySelector("article a")?.getAttribute("href")).toBe(support);
    expect(dialog.querySelectorAll("article time")).toHaveLength(new Set(bundled.map(item => item.date)).size);
    expect(dialog.textContent).toContain("EdgeTAM");
    expect(dialog.textContent).toContain("OpenRouter");
    expect(dialog.textContent).toContain("MI-GAN");
    expect(dialog.textContent).not.toContain(en.news.empty);
    const tab = Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === en.news.tabChangelog)!;
    await act(async () => tab.click());
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelector("section h3 span")?.textContent).toBe("v1.0.0");
    expect(dialog.textContent).toContain("Object selection and inpainting");
    expect(dialog.textContent).toContain("Assistant and automation");
    expect(JSON.stringify(bundled)).not.toContain("0.0.1");
    const version = dialog.querySelector('time[datetime="2026-12-06"]');
    expect(version?.parentElement?.querySelector("span")?.textContent).toBe("v0.0.1");
  });

  it("marks deferred news only when it is shown", async () => {
    hubItems = [hubNews];
    await mountHeaderMonitor();
    await requestSettings();
    const settings = activeDialog();
    const settingsClose = labelButton(en.prefs.close, settings);
    expect(settings.contains(monitor())).toBe(true);
    expect(document.activeElement).toBe(settingsClose);
    await act(async () => { openNews(); });
    expect(newsDialog()).toBeNull();
    expect(settings.contains(monitor())).toBe(true);
    expect(document.activeElement).toBe(settingsClose);
    expect(localStorage.getItem("art-seen-news")).toBeNull();
    await press("Escape");
    expect(document.activeElement).toBe(labelButton(en.news.close, newsDialog()!));
    expect(localStorage.getItem("art-seen-news")).toBe("hub:keyboard-news");
  });

  it.each([1280, 500])("restores changelog scroll and keyboard focus without a monitor after settings at width %i", async (width) => {
    await mountHeaderMonitor(width);
    const opener = await openNewsFromHeader(width);
    const dialog = newsDialog()!;
    const changelog = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === en.news.tabChangelog)!;
    changelog.focus();
    await press("Enter");
    const content = dialog.querySelector<HTMLElement>('[tabindex="0"]')!;
    content.scrollTop = 90;
    expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
    content.focus();

    await requestSettings();
    expect(newsDialog()).toBe(dialog);
    content.scrollTop = 0;
    const settings = activeDialog();
    expect(document.activeElement).toBe(labelButton(en.prefs.close, settings));
    expect(settings.contains(monitor())).toBe(true);
    expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
    await press("Escape");
    expect(newsDialog()).toBe(dialog);
    expect(content.textContent).toContain(en.news.changelogNote);
    expect(content.scrollTop).toBe(90);
    expect(document.activeElement).toBe(content);
    expect(monitor().closest("#dock-slot")).not.toBeNull();
    await press("Tab", true);
    expect(document.activeElement).toBe(changelog);
    await press("Escape");
    expect(newsDialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("focuses news close when the Hub opener disappears behind loaded settings", async () => {
    hubItems = [hubNews];
    await mountHeaderMonitor();
    await act(async () => { openNews(); });
    const dialog = newsDialog()!;
    const button = newsControl("Open update fixture");
    button.focus();
    await press("Enter");
    await readSettings();
    const settings = activeDialog();
    expect(settings.querySelector("h3")?.textContent).toBe(en.prefs.sections.about);
    expect(newsDialog()).toBe(dialog);
    hubItems = [];
    await act(async () => { hubChanged(); });
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(labelButton(en.prefs.close, settings));
    await press("Escape");
    expect(newsDialog()).toBe(dialog);
    expect(document.activeElement).toBe(labelButton(en.news.close, dialog));
  });

  it.each([
    { width: 1280, floating: false },
    { width: 500, floating: true },
  ])("keeps the monitor out of News at width $width (floating: $floating)", async ({ width, floating }) => {
    localStorage.setItem("fl:monitor:on", floating ? "1" : "0");
    await mountHeaderMonitor(width, true);
    await openNewsFromHeader(width);
    const dialog = newsDialog()!;
    const close = labelButton(en.news.close, dialog);
    expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
    await requestSettings();
    await press("Escape");
    expect(activeDialog()).toBe(dialog);
    expect(document.activeElement).toBe(close);
    expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
    expect(samples()).toBe(1);
  });

  it("contains Tab in active news after the focused Hub button is removed", async () => {
    hubItems = [hubNews];
    await mountHeaderMonitor();
    await act(async () => { openNews(); });
    const dialog = newsDialog()!;
    const button = newsControl("Open news fixture");
    button.focus();
    hubItems = [];
    await act(async () => { hubChanged(); });
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(labelButton(en.news.close, dialog));
    await press("Tab", true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(monitor());
    await press("Tab");
    expect(document.activeElement).toBe(labelButton(en.news.close, dialog));
  });

  it.each([false, true])("keeps a single poll through snapshot failure and recovery in news (floating: %s)", async (floating) => {
    localStorage.setItem("fl:monitor:on", floating ? "1" : "0");
    await mountHeaderMonitor(1280, true);
    expect(samples()).toBe(1);
    await act(async () => { openNews(); });
    const dialog = activeDialog();
    const outside = () => document.querySelector<HTMLElement>("[data-resource-monitor] > [aria-label]")!;
    const button = outside();
    expect(dialog).toBe(newsDialog());
    expect(dialog.contains(button)).toBe(false);
    expect(button.getAttribute("aria-label")).toContain("GPU 42%");
    expect(samples()).toBe(1);

    snapshotDown = true;
    await tick();
    expect(outside()).toBe(button);
    expect(button.getAttribute("aria-label")).toBe(`${en.monitor.title}: ${en.frame.chip.offline}`);
    expect(button.textContent).not.toContain("42%");
    expect(samples()).toBe(2);

    snapshotDown = false;
    answers.hardware = { ...snapshot, gpuUtilization: 57 };
    await tick();
    expect(outside()).toBe(button);
    expect(activeDialog()).toBe(dialog);
    expect(dialog.contains(button)).toBe(false);
    expect(button.getAttribute("aria-label")).toContain("GPU 57%");
    expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
    await press("Escape");
    expect(newsDialog()).toBeNull();
    const restored = document.querySelector("[data-resource-monitor]")!;
    expect(Boolean(restored.closest("#dock-slot"))).toBe(!floating);
    expect(Boolean(restored.querySelector(`button[aria-label="${en.float.dock}"]`))).toBe(floating);
    expect(samples()).toBe(3);
    await tick();
    expect(samples()).toBe(4);
  });

  it("focuses the explicit part in standalone settings", async () => {
    const { default: SettingsHost } = await import("../src/components/settings/SettingsHost");
    await mount(createElement(SettingsHost, { target: "interface:accent", request: 1, onClose: vi.fn() }));
    const settings = activeDialog();
    const accent = settings.querySelector('[data-settings-part="accent"] button');
    expect(settings.querySelector("h3")?.textContent).toBe(en.prefs.sections.interface);
    expect(accent).not.toBeNull();
    expect(document.activeElement).toBe(accent);
  });

  it("keeps language-picker focus after a fulfilled request over inactive News", async () => {
    const i18n = await mountHeaderMonitor(1280, false, TopBar, ResourceMonitor,
      createElement("div", { role: "dialog", "aria-modal": true, hidden: true, className: "fixed z-[80]" }));
    await openNewsFromHeader(1280);
    const news = newsDialog()!;
    await act(async () => { openSettings("interface:accent"); });
    await readSettings();
    const settings = document.querySelector<HTMLElement>('header [role="dialog"][aria-modal="true"]')!;
    expect(news.isConnected).toBe(true);
    expect(news.getAttribute("aria-modal")).toBeNull();
    const accent = settings.querySelector('[data-settings-part="accent"] button');
    expect(accent).not.toBeNull();
    expect(document.activeElement).toBe(accent);

    const languageLabel = Array.from(settings.querySelectorAll("label")).find((label) => label.textContent === en.prefs.uiLanguage);
    const languagePicker = languageLabel?.control;
    expect(languagePicker).toBeInstanceOf(HTMLSelectElement);
    languagePicker!.focus();
    await act(async () => { await i18n.changeLanguage("ru"); });
    expect(labelButton(ru.prefs.close, settings)).not.toBeNull();
    expect(document.activeElement).toBe(languagePicker);
  });

  it.each(["body", "palette opener", "independent opener"])("enters a later confirmation and returns focus after both Escapes (%s)", async (destination) => {
    const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
    const { default: ConfirmDialog } = await import("../src/components/ConfirmDialog");
    const { useEscapeLayer } = await import("../src/lib/escape");
    const closeUnscoped = vi.fn();
    function UnscopedLayer() {
      useEscapeLayer(closeUnscoped);
      return null;
    }
    function Overlays() {
      const [paletteOpen, setPaletteOpen] = useState(false);
      const [confirming, setConfirming] = useState(false);
      return createElement("div", null,
        paletteOpen && createElement(CommandPalette, { onClose: () => setPaletteOpen(false) }),
        createElement("button", { id: "mount-palette", onClick: () => setPaletteOpen(true) }, "Open palette"),
        createElement("button", { id: "mount-confirmation", onClick: () => setConfirming(true) }, "Open confirmation"),
        confirming && createElement(ConfirmDialog, {
          title: "Later confirmation", message: "Continue?", confirmLabel: "Continue",
          onConfirm: () => setConfirming(false), onCancel: () => setConfirming(false),
        }),
        confirming && createElement(UnscopedLayer));
    }
    await mountHeaderMonitor(1280, true, TopBar, ResourceMonitor, createElement(Overlays));
    const opener = document.querySelector<HTMLButtonElement>("#mount-palette")!;
    const confirmationOpener = document.querySelector<HTMLButtonElement>("#mount-confirmation")!;
    if (destination !== "body") opener.focus();
    else expect(document.activeElement).toBe(document.body);
    await act(async () => { opener.click(); });
    const palette = document.querySelector("[data-command-palette]")!;
    const input = palette.querySelector("input");
    expect(document.activeElement).toBe(input);
    if (destination === "independent opener") confirmationOpener.focus();
    await act(async () => { confirmationOpener.click(); });
    const confirmation = document.querySelector('[role="alertdialog"]')!;
    expect(confirmation.isConnected).toBe(true);
    expect(topModal(document)).toBe(palette);
    expect(document.activeElement).toBe(destination === "independent opener" ? confirmationOpener : input);

    await press("Escape");
    expect(palette.isConnected).toBe(false);
    expect(confirmation.isConnected).toBe(true);
    expect(topModal(document)).toBe(confirmation);
    expect(closeUnscoped).not.toHaveBeenCalled();
    const [cancel, confirm] = confirmation.querySelectorAll<HTMLButtonElement>("button");
    expect(document.activeElement).toBe(confirm);
    await wrapModalTab();
    expect(document.activeElement).toBe(cancel);
    await wrapModalTab(true);
    expect(document.activeElement).toBe(confirm);
    await press("Escape");
    expect(confirmation.isConnected).toBe(false);
    expect(closeUnscoped).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(destination === "body" ? document.body :
      destination === "independent opener" ? confirmationOpener : opener);
  });

  it("keeps Settings-owned Escape above the real picture viewer, even under a nondismissible Hub", async () => {
    const lightboxCss = readFileSync(new NodeURL("../src/components/viewer/lightbox.css", import.meta.url), "utf8");
    const { default: Lightbox } = await import("../src/components/viewer/Lightbox");
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const { useUnsaved } = await import("../src/lib/unsaved");
    function UnsavedEdit() {
      useUnsaved("viewer-layer-fixture", true);
      return null;
    }
    const onViewerClose = vi.fn();
    const popup: HubItem = {
      ...hubNews, id: "viewer-popup", kind: "popup", dismissible: false,
      content: { en: { title: "Hub above viewer settings", body: "Visible above settings.", buttons: [] } },
    };
    const onHubClose = vi.fn();
    function ViewerPopup() {
      const [open, setOpen] = useState(false);
      return createElement("div", null,
        createElement("button", { id: "toggle-viewer-popup", onClick: () => setOpen(!open) }, "Toggle popup"),
        open && createElement(HubPopup, { item: popup, onClose: onHubClose }));
    }
    await mountHeaderMonitor(1280, true, TopBar, ResourceMonitor, createElement(StrictMode, null,
      createElement("style", null, lightboxCss),
      createElement(Hotkeys),
      createElement(UnsavedEdit),
      createElement(ViewerPopup),
      createElement(Lightbox, {
        items: [{ id: "picture", prompt: "Picture fixture", width: 64, height: 64, remote: { file: "/fixture.png", thumb: "/fixture.png" } }],
        currentId: "picture", onChange: vi.fn(), onClose: onViewerClose,
      })));
    const viewer = document.querySelector<HTMLElement>(".lx-overlay")!;
    expect(viewer.parentElement).toBe(document.body);
    expect(getComputedStyle(viewer).position).toBe("fixed");
    expect(getComputedStyle(viewer).zIndex).toBe("70");
    expect(topModal(document)).toBe(viewer);
    const viewerOpener = labelButton(en.viewer.zoomIn, viewer);
    viewerOpener.focus();
    expect(document.activeElement).toBe(viewerOpener);
    await act(async () => {
      viewerOpener.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const palette = document.querySelector("[data-command-palette]");
    expect(palette).not.toBeNull();
    expect(topModal(document)).toBe(palette);
    expect(document.activeElement).toBe(palette?.querySelector("input"));
    const runJournal = Array.from(palette!.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((option) => option.querySelector("span")?.textContent === en.runs.open);
    expect(runJournal).toBeDefined();
    await act(async () => { runJournal!.click(); });
    await readSettings();
    const settings = document.querySelector<HTMLElement>('header [role="dialog"][aria-modal="true"]')!;
    const target = settings.querySelector('[data-settings-part="runs"] button');
    expect(palette?.isConnected).toBe(false);
    expect(viewer.isConnected).toBe(true);
    expect(onViewerClose).not.toHaveBeenCalled();
    expect(getComputedStyle(viewer).zIndex).toBe("67");
    expect(topModal(document)).toBe(settings);
    expect(target?.textContent).toBe(en.runs.generation);
    expect(document.activeElement).toBe(target);

    await act(async () => {
      target!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const upperPalette = document.querySelector("[data-command-palette]");
    expect(upperPalette).not.toBeNull();
    expect(topModal(document)).toBe(upperPalette);
    expect(document.activeElement).toBe(upperPalette?.querySelector("input"));
    await press("Escape");
    expect(topModal(document)).toBe(settings);
    expect(document.activeElement).toBe(target);

    const settingsChip = monitor();
    await act(async () => { settingsChip.click(); });
    const settingsReadings = readings();
    settingsReadings.focus();
    settingsReadings.scrollTop = 35;
    expect(samples()).toBe(1);

    await act(async () => { labelButton(en.prefs.close, settings).click(); });
    const cancelledConfirmation = settings.parentElement!.querySelector('[role="alertdialog"]')!;
    expect(topModal(document)).toBe(cancelledConfirmation);
    expect(cancelledConfirmation.contains(document.activeElement)).toBe(true);
    expect(settings.contains(settingsReadings)).toBe(true);
    expect(monitor()).toBe(settingsChip);
    expect(readings()).toBe(settingsReadings);
    await press("Escape");
    expect(cancelledConfirmation.isConnected).toBe(false);
    expect(topModal(document)).toBe(settings);
    expect(monitor()).toBe(settingsChip);
    expect(settingsChip.getAttribute("aria-expanded")).toBe("true");
    expect(readings()).toBe(settingsReadings);
    expect(settingsReadings.scrollTop).toBe(35);
    expect(document.activeElement).toBe(settingsReadings);
    expect(samples()).toBe(1);
    await tick();
    expect(samples()).toBe(2);

    const togglePopup = document.querySelector<HTMLButtonElement>("#toggle-viewer-popup")!;
    await act(async () => { togglePopup.click(); });
    const hub = document.querySelector('[aria-labelledby="hub-viewer-popup"]')!;
    expect(topModal(document)).toBe(hub);
    expect(document.activeElement).toBe(settingsReadings);
    expect(labelButton(en.hub.close, hub)).toBeNull();
    expect(monitor()).toBe(settingsChip);
    expect(readings()).toBe(settingsReadings);
    expect(settingsReadings.scrollTop).toBe(35);
    await press("Escape");
    expect(topModal(document)).toBe(hub);
    expect(settings.isConnected).toBe(true);
    expect(viewer.isConnected).toBe(true);
    expect(onViewerClose).not.toHaveBeenCalled();
    expect(onHubClose).not.toHaveBeenCalled();
    expect(monitor()).toBe(settingsChip);
    expect(settingsChip.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(settingsChip);
    expect(samples()).toBe(2);
    await act(async () => { togglePopup.click(); });
    expect(hub.isConnected).toBe(false);
    expect(topModal(document)).toBe(settings);
    await press("Escape");
    const confirmation = settings.parentElement!.querySelector('[role="alertdialog"]');
    expect(confirmation).not.toBeNull();
    expect(topModal(document)).toBe(confirmation);
    expect(confirmation?.contains(document.activeElement)).toBe(true);
    await act(async () => { Array.from(confirmation!.querySelectorAll("button"))
      .find((button) => button.textContent === en.shell.unsaved.leave)!.click(); });
    expect(settings.isConnected).toBe(false);
    expect(getComputedStyle(viewer).zIndex).toBe("70");
    expect(topModal(document)).toBe(viewer);
    expect(document.activeElement).toBe(viewerOpener);
    expect(onViewerClose).not.toHaveBeenCalled();
  });

  it.each([false, true])("returns Escape focus to More after resize only without another modal (Hub: %s)", async (withHub) => {
    const popup: HubItem = {
      ...hubNews, id: "resize-popup", kind: "popup", dismissible: false,
      content: { en: { title: "Hub resize fixture", body: "Visible above settings.", buttons: [] } },
    };
    function ResizePopup() {
      const [open, setOpen] = useState(false);
      return open ? createElement(HubPopup, { item: popup, onClose: () => setOpen(false) })
        : createElement("button", { id: "open-resize-popup", onClick: () => setOpen(true) }, "Open popup");
    }
    await mountHeaderMonitor(1280, false, TopBar, ResourceMonitor, withHub ? createElement(ResizePopup) : undefined);
    const header = document.querySelector("header")!;
    const opener = labelButton(en.prefs.title, header);
    opener.focus();
    await press("Enter");
    await readSettings();
    expect(document.activeElement).toBe(labelButton(en.prefs.close, activeDialog()));
    await act(async () => { useFrame.getState().setWidth(500); });
    expect(opener.isConnected).toBe(false);
    const more = labelButton(en.nav.more, header);
    expect(more).not.toBeNull();
    if (withHub) {
      await act(async () => { document.querySelector<HTMLButtonElement>("#open-resize-popup")!.click(); });
      const hub = document.querySelector('[aria-labelledby="hub-resize-popup"]');
      expect(hub).not.toBeNull();
      expect(topModal(document)).toBe(hub);
      expect(header.contains(document.activeElement)).toBe(true);
      await press("Escape");
      expect(header.querySelector('[role="dialog"]')).toBeNull();
      expect(topModal(document)).toBe(hub);
      expect(document.activeElement).toBe(document.body);
      return;
    }
    await press("Escape");
    expect(activeDialog()).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it.each([
    "manual page focus",
    "a Hub popup opened and closed while loading",
  ])("does not reclaim focus when SettingsHost resolves without News after %s", async (interruption) => {
    vi.resetModules();
    let releaseSettings!: () => void;
    const gate = new Promise<void>((resolve) => { releaseSettings = resolve; });
    vi.doMock("../src/components/settings/SettingsHost", async (importOriginal) => {
      await gate;
      return importOriginal<typeof import("../src/components/settings/SettingsHost")>();
    });
    try {
      const { default: FreshTopBar } = await import("../src/components/shell/TopBar");
      const { default: FreshHubPopup } = await import("../src/components/HubPopup");
      const popup: HubItem = {
        ...hubNews, id: "loading-popup", kind: "popup",
        content: { en: { title: "Hub during Settings load", body: "Visible while Settings loads.", buttons: [] } },
      };
      function LoadingPopup() {
        const [open, setOpen] = useState(false);
        return open ? createElement(FreshHubPopup, { item: popup, onClose: () => setOpen(false) })
          : createElement("button", { id: "open-loading-popup", onClick: () => setOpen(true) }, "Open popup");
      }
      await mountHeaderMonitor(1280, true, FreshTopBar, ResourceMonitor, createElement(LoadingPopup));
      const opener = labelButton(en.prefs.title, document.querySelector("header")!);
      opener.focus();
      await act(async () => { openSettings("interface:accent"); });
      expect(newsDialog()).toBeNull();
      expect(activeDialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
      let focus = opener;
      if (interruption === "manual page focus") {
        focus = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Outside")!;
        focus.focus();
      } else {
        await act(async () => { document.querySelector<HTMLButtonElement>("#open-loading-popup")!.click(); });
        const hub = document.querySelector('[aria-labelledby="hub-loading-popup"]')!;
        expect(topModal(document)).toBe(hub);
        expect(document.activeElement).toBe(opener);
        await press("Escape");
        expect(hub.isConnected).toBe(false);
        expect(topModal(document)).toBeNull();
      }
      expect(document.activeElement).toBe(focus);
      await act(async () => { releaseSettings(); await vi.dynamicImportSettled(); });
      const settings = activeDialog();
      expect(settings.querySelector('[data-settings-part="accent"] button')).not.toBeNull();
      expect(document.activeElement).toBe(focus);
    } finally {
      releaseSettings();
      vi.doUnmock("../src/components/settings/SettingsHost");
    }
  });

  it.each([
    { width: 1280, floating: false, expanded: false, settingsPart: false, interruption: "none" },
    { width: 500, floating: true, expanded: false, settingsPart: false, interruption: "none" },
    { width: 1280, floating: false, expanded: true, settingsPart: false, interruption: "none" },
    { width: 500, floating: true, expanded: true, settingsPart: false, interruption: "none" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "none" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "new request" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "user focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette with live focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette with background focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "confirmation" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "confirmation with live focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "confirmation with background focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "confirmation button with background focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation with background focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command with background focus" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command with Tab into confirmation" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command with Shift+Tab into confirmation" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command with Tab into settings" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "palette then confirmation after command with Shift+Tab into settings" },
    { width: 500, floating: true, expanded: true, settingsPart: true, interruption: "hub" },
  ])("hands off the pending monitor at width $width (floating: $floating, expanded: $expanded, settings target: $settingsPart, interruption: $interruption)", async ({ width, floating, expanded, settingsPart, interruption }) => {
    vi.resetModules();
    let releaseSettings!: () => void;
    const settingsGate = new Promise<void>((resolve) => { releaseSettings = resolve; });
    let releaseKeySettings!: () => void;
    const keyResponse = new Promise<void>((resolve) => { releaseKeySettings = resolve; });
    if (settingsPart) keySettingsGate = keyResponse;
    vi.doMock("../src/components/settings/SettingsHost", async (importOriginal) => {
      await settingsGate;
      return importOriginal<typeof import("../src/components/settings/SettingsHost")>();
    });
    try {
      const { default: FreshTopBar } = await import("../src/components/shell/TopBar");
      const { default: FreshMonitor } = await import("../src/components/ResourceMonitor");
      const layered = interruption.startsWith("palette then confirmation");
      const focusBackground = interruption.endsWith("with background focus");
      const runCommand = interruption.includes("after command");
      const enterConfirmation = interruption.endsWith("into confirmation");
      const enterSettings = interruption.endsWith("into settings");
      const shiftTab = interruption.includes("Shift+Tab");
      const paletteOpen = interruption.startsWith("palette");
      const confirmationOpen = interruption.startsWith("confirmation") || layered;
      const closeWithButton = interruption === "confirmation button with background focus";
      const upperModal = paletteOpen || confirmationOpen;
      let extra: ReactNode;
      if (paletteOpen) {
        const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
        extra = createElement(Hotkeys);
      }
      if (confirmationOpen) {
        const { default: ConfirmDialog } = await import("../src/components/ConfirmDialog");
        function Confirmation() {
          const [open, setOpen] = useState(false);
          return open ? createElement(ConfirmDialog, {
            title: "Confirm fixture", message: "Continue?", confirmLabel: "Continue",
            onConfirm: () => setOpen(false), onCancel: () => setOpen(false),
          }) : createElement("button", { id: "open-confirmation", onClick: () => setOpen(true) }, "Open confirmation");
        }
        extra = createElement(Fragment, null, extra, createElement(Confirmation));
      } else if (interruption === "hub") {
        const popup: HubItem = {
          ...hubNews, id: "keyboard-popup", kind: "popup",
          content: { en: { title: "Hub popup fixture", body: "Visible above settings.", buttons: [] } },
        };
        function DelayedPopup() {
          const [open, setOpen] = useState(false);
          return open ? createElement(HubPopup, { item: popup, onClose: () => setOpen(false) })
            : createElement("button", { id: "open-hub-popup", onClick: () => setOpen(true) }, "Open popup");
        }
        extra = createElement(DelayedPopup);
      }
      if (focusBackground) {
        extra = createElement(Fragment, null, extra, createElement("input", { id: "background-field" }));
      }
      if (runCommand) {
        const { default: PromptBlock } = await import("../src/components/create/prompt/PromptBlock");
        function Prompt() {
          const boxRef = useRef<HTMLTextAreaElement>(null);
          const [value, setValue] = useState("");
          return createElement(PromptBlock, { boxRef, model: undefined, mode: false, value, onChange: setValue, placeholder: "Prompt fixture" });
        }
        extra = createElement(Fragment, null, extra, createElement(Prompt));
      }
      hubItems = [hubNews];
      localStorage.setItem("fl:monitor:on", floating ? "1" : "0");
      const i18n = await mountHeaderMonitor(width, true, FreshTopBar, FreshMonitor, extra);
      const commandTarget = runCommand ? document.querySelector<HTMLTextAreaElement>('textarea[data-key-area="prompt"]') : null;
      if (runCommand) expect(commandTarget).not.toBeNull();
      const headerOpener = await openNewsFromHeader(width);
      const dialog = newsDialog()!;
      const opener = newsControl("Open update fixture");
      opener.focus();
      await press("Enter");
      const pending = activeDialog();
      const pendingChip = monitor();
      expect(pending).not.toBe(dialog);
      expect(pending.contains(pendingChip)).toBe(true);
      expect(document.activeElement).toBe(labelButton(en.lazy.close, pending));
      await press("Tab");
      expect(document.activeElement).toBe(pendingChip);
      let pendingReadings: HTMLElement | undefined;
      if (expanded) {
        await press("Enter");
        expect(pendingChip.getAttribute("aria-expanded")).toBe("true");
        await press("Tab");
        pendingReadings = readings();
        expect(document.activeElement).toBe(pendingReadings);
        pendingReadings.scrollTop = 35;
      }
      if (settingsPart) {
        await act(async () => { openSettings(upperModal ? "interface:accent" : "cloud:key"); });
        expect(document.activeElement).toBe(pendingReadings);
      }
      let upperControl: HTMLElement | null = null;
      if (paletteOpen) {
        await act(async () => {
          pendingReadings!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
        });
        upperControl = document.querySelector("[data-command-palette] input");
      }
      let confirmation: HTMLElement | null = null;
      let confirmControl: HTMLButtonElement | null = null;
      if (confirmationOpen) {
        await act(async () => { document.querySelector<HTMLButtonElement>("#open-confirmation")!.click(); });
        confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
        confirmControl = Array.from(confirmation.querySelectorAll<HTMLButtonElement>("button"))
          .find((button) => button.textContent === "Continue") ?? null;
        if (!paletteOpen) upperControl = confirmControl;
      }
      if (upperModal) {
        expect(upperControl).not.toBeNull();
        expect(document.activeElement).toBe(upperControl);
      }
      expect(samples()).toBe(1);

      await act(async () => { releaseSettings(); await vi.dynamicImportSettled(); });
      const settings = document.querySelector<HTMLElement>('header [role="dialog"][aria-modal="true"]')!;
      expect(settings).not.toBe(pending);
      expect(settings.contains(monitor())).toBe(true);
      expect(pendingChip.isConnected).toBe(false);
      expect(monitor().getAttribute("aria-expanded")).toBe(String(expanded));
      if (expanded) {
        expect(pendingReadings?.isConnected).toBe(false);
        expect(readings().scrollTop).toBe(35);
      }
      let target: Element | null = expanded ? readings() : monitor();
      if (upperModal) {
        const accent = settings.querySelector<HTMLButtonElement>('[data-settings-part="accent"] button');
        expect(accent?.disabled).toBe(false);
        expect(topModal(document)).toBe(upperControl?.closest('[aria-modal="true"]'));
        target = upperControl;
      } else if (settingsPart) {
        const input = settings.querySelector<HTMLInputElement>('[data-settings-part="key"] input')!;
        expect(input.disabled).toBe(true);
        if (interruption === "new request") {
          await act(async () => { openSettings("interface:accent"); });
          expect(input.isConnected).toBe(false);
          target = settings.querySelector('[data-settings-part="accent"] button');
          expect(document.activeElement).toBe(target);
        } else if (interruption === "user focus") {
          const closeSettings = labelButton(en.prefs.close, settings);
          closeSettings.focus();
          target = closeSettings;
        } else if (interruption === "hub") {
          expect(document.activeElement).toBe(readings());
          await act(async () => { document.querySelector<HTMLButtonElement>("#open-hub-popup")!.click(); });
          const popup = document.querySelector<HTMLElement>('[aria-labelledby="hub-keyboard-popup"]')!;
          expect(popup.getAttribute("aria-modal")).toBe("true");
          expect(document.activeElement).toBe(readings());
          target = readings();
        } else {
          target = input;
        }
        await act(async () => { releaseKeySettings(); await keyResponse; });
        if (interruption !== "new request") expect(input.disabled).toBe(false);
        expect(monitor().getAttribute("aria-expanded")).toBe("true");
        expect(readings().scrollTop).toBe(35);
        if (interruption === "hub") {
          expect(document.activeElement).toBe(target);
          const popup = document.querySelector<HTMLElement>('[aria-labelledby="hub-keyboard-popup"]')!;
          const first = labelButton(en.prefs.close, settings);
          expect(topModal(document)).toBe(popup);
          expect(await dispatchModalTab()).toBe(false);
          expect(document.activeElement).toBe(target);
          first.focus();
          expect(document.activeElement).toBe(first);
          expect(await dispatchModalTab(true)).toBe(false);
          expect(document.activeElement).toBe(first);
          await act(async () => { labelButton(en.hub.close, popup).click(); });
          expect(popup.isConnected).toBe(false);
          expect(topModal(document)).toBe(settings);
          await wrapModalTab(true);
          expect(document.activeElement).toBe(target);
          await wrapModalTab();
          expect(document.activeElement).toBe(first);
          await wrapModalTab(true);
          expect(document.activeElement).toBe(target);
          await act(async () => { await i18n.changeLanguage("ru"); });
          expect(labelButton(ru.prefs.close, settings)).not.toBeNull();
          expect(document.activeElement).toBe(target);
          expect(readings().scrollTop).toBe(35);
          await act(async () => { await i18n.changeLanguage("en"); });
        }
      }
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
      expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
      expect(samples()).toBe(1);
      const readyChip = monitor();
      const liveFocus = interruption.endsWith("with live focus") ? labelButton(en.prefs.close, settings) : null;
      const retainedFocus = (focusBackground || enterConfirmation ? null : commandTarget) ?? liveFocus;
      let focusAfterSettingsEntry: HTMLElement | null = null;
      if (upperModal) {
        const readyReadings = readings();
        liveFocus?.focus();
        const focusBackgroundField = () => {
          const field = document.querySelector<HTMLInputElement>("#background-field")!;
          field.focus();
          expect(document.activeElement).toBe(field);
        };
        if (focusBackground && !layered) focusBackgroundField();
        if (runCommand) {
          const command = Array.from(document.querySelectorAll<HTMLElement>('[data-command-palette] [role="option"]'))
            .find((option) => option.firstElementChild?.textContent === en.create.prompt.clear);
          expect(command).toBeDefined();
          await act(async () => { command!.click(); });
        } else if (closeWithButton) {
          await act(async () => { confirmation!.querySelector<HTMLButtonElement>("button")!.click(); });
        } else {
          await press("Escape");
        }
        expect(upperControl?.isConnected).toBe(false);
        if (layered) {
          expect(topModal(document)).toBe(confirmation);
          expect(document.activeElement).toBe(commandTarget ?? confirmControl);
          if (enterConfirmation) {
            await wrapModalTab(shiftTab);
            expect(document.activeElement).toBe(shiftTab ? confirmControl : confirmation!.querySelector("button"));
          }
          if (!runCommand) {
            await wrapModalTab();
            expect(document.activeElement).toBe(confirmation!.querySelector("button"));
            await wrapModalTab(true);
            expect(document.activeElement).toBe(confirmControl);
          }
          if (focusBackground) focusBackgroundField();
          await press("Escape");
          expect(confirmation?.isConnected).toBe(false);
        }
        expect(topModal(document)).toBe(settings);
        expect(monitor()).toBe(readyChip);
        expect(readyChip.getAttribute("aria-expanded")).toBe("true");
        expect(readings()).toBe(readyReadings);
        expect(readyReadings.scrollTop).toBe(35);
        expect(document.activeElement).toBe(retainedFocus ?? readyReadings);
        if (enterSettings) {
          const desktopNav = settings.querySelector<HTMLElement>('nav[class~="sm:flex"]')!;
          expect(getComputedStyle(desktopNav).display).toBe("none");
          const first = labelButton(en.prefs.close, settings);
          await wrapModalTab(shiftTab);
          expect(document.activeElement).toBe(shiftTab ? readyReadings : first);
          expect(readings().scrollTop).toBe(35);
          focusAfterSettingsEntry = shiftTab ? readyChip : first;
        }
        if (!retainedFocus) {
          await wrapModalTab();
          expect(settings.contains(document.activeElement)).toBe(true);
          expect(document.activeElement).not.toBe(readyReadings);
          await wrapModalTab(true);
          expect(document.activeElement).toBe(readyReadings);
        }
      }
      if (expanded) {
        await press("Escape");
        expect(activeDialog()).toBe(settings);
        expect(document.activeElement).toBe(focusAfterSettingsEntry ?? retainedFocus ??
          (!upperModal && settingsPart && interruption !== "hub" ? target : readyChip));
        expect(monitor()).toBe(readyChip);
        expect(readyChip.getAttribute("aria-expanded")).toBe("false");
      }
      if (upperModal && !retainedFocus) {
        await press("Tab");
        expect(settings.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(readyChip);
        await press("Tab", true);
        expect(document.activeElement).toBe(readyChip);
      }
      await press("Escape");
      expect(activeDialog()).toBe(dialog);
      expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
      expect(document.activeElement).toBe(opener);
      if (upperModal) {
        await press("Escape");
        expect(newsDialog()).toBeNull();
        expect(document.activeElement).toBe(headerOpener);
      }
      expect(samples()).toBe(1);
    } finally {
      releaseKeySettings();
      vi.doUnmock("../src/components/settings/SettingsHost");
    }
  });

  it.each([false, true])("keeps the monitor available during cancellation and a rejected SettingsHost import (floating: %s)", async (floating) => {
    // React.lazy caches a rejected import on its component type.
    vi.resetModules();
    let rejectSettingsLoad!: (problem: Error) => void;
    vi.doMock("../src/components/settings/SettingsHost", () => new Promise<never>((_resolve, reject) => {
      rejectSettingsLoad = reject;
    }));
    try {
      const { default: FreshTopBar } = await import("../src/components/shell/TopBar");
      const { default: FreshMonitor } = await import("../src/components/ResourceMonitor");
      const hub = await import("../src/lib/studioHub");
      const logged = vi.spyOn(console, "error");
      hubItems = [hubNews];
      localStorage.setItem("fl:monitor:on", floating ? "1" : "0");
      await mountHeaderMonitor(1280, true, FreshTopBar, FreshMonitor);
      await act(async () => { hub.openNews(); });
      const dialog = newsDialog()!;
      const content = dialog.querySelector<HTMLElement>('[tabindex="0"]')!;
      content.scrollTop = 40;
      expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
      expect(samples()).toBe(1);

      for (const label of ["Open settings fixture", "Open models fixture", "Open update fixture"]) {
        const button = newsControl(label);
        button.focus();
        await press("Enter");
        const pending = activeDialog();
        const cancel = labelButton(en.lazy.close, pending);
        expect(pending).not.toBe(dialog);
        expect(document.activeElement).toBe(cancel);
        expect(dialog.closest("[inert]")).not.toBeNull();
        expect(pending.contains(monitor())).toBe(true);
        expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
        await press("Tab");
        expect(document.activeElement).toBe(monitor());
        await press("Tab");
        expect(document.activeElement).toBe(cancel);
        await press("Tab", true);
        expect(document.activeElement).toBe(monitor());
        await press("Escape");
        expect(cancel.isConnected).toBe(false);
        expect(newsDialog()).toBe(dialog);
        expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(content.scrollTop).toBe(40);
      }

      const button = newsControl("Open settings fixture");
      button.focus();
      await press("Enter");
      const pending = activeDialog();
      const cancel = labelButton(en.lazy.close, pending);
      const chip = monitor();
      const rejected = new Error("SettingsHost import rejected");
      await act(async () => {
        rejectSettingsLoad(rejected);
        await vi.dynamicImportSettled();
      });
      const failure = pending.querySelector('[role="alert"]')!;
      expect(failure.textContent).toContain("window.part_failed");
      expect(logged).toHaveBeenCalledWith("[ERROR] window.part_failed:", expect.objectContaining({ cause: rejected }), expect.any(String));
      expect(activeDialog()).toBe(pending);
      expect(pending.contains(chip)).toBe(true);
      expect(monitor()).toBe(chip);
      expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
      await press("Tab");
      expect(failure.contains(document.activeElement)).toBe(true);
      await press("Tab");
      expect(document.activeElement).toBe(chip);
      await tick();
      expect(samples()).toBe(2);
      expect(chip.getAttribute("aria-label")).toContain("GPU 42%");
      await press("Tab");
      expect(document.activeElement).toBe(cancel);
      await press("Enter");
      expect(failure.isConnected).toBe(false);
      expect(newsDialog()).toBe(dialog);
      expect(dialog.querySelector("[data-resource-monitor]")).toBeNull();
      expect(document.activeElement).toBe(button);
      expect(content.scrollTop).toBe(40);
      expect(samples()).toBe(2);
    } finally {
      vi.doUnmock("../src/components/settings/SettingsHost");
    }
  });

  it("closes the foreground palette before the cold shortcuts list and restores the opener", async () => {
    vi.resetModules();
    let startImport!: () => void;
    let releaseImport!: () => void;
    const started = new Promise<void>((resolve) => { startImport = resolve; });
    const gate = new Promise<void>((resolve) => { releaseImport = resolve; });
    vi.doMock("../src/components/shell/KeysList", async (importOriginal) => {
      startImport();
      await gate;
      return importOriginal<typeof import("../src/components/shell/KeysList")>();
    });

    const keysList = () => document.querySelector('[role="dialog"][aria-labelledby="hotkeys-title"]');
    const palette = () => document.querySelector("[data-command-palette]");
    const keydown = async (key: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
      await act(async () => { document.activeElement!.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    const openKeys = () => keydown("?", { code: "Slash", shiftKey: true });

    try {
      const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
      // Happy DOM does not receive the Tailwind stacking utilities.
      await mount(createElement(StrictMode, null,
        createElement("style", null, '.fixed { position: fixed; } [class~="z-[60]"] { z-index: 60; } [class~="z-[80]"] { z-index: 80; }'),
        createElement("button", { id: "shortcuts-opener" }, "Shortcuts opener"),
        createElement(Hotkeys)));
      const opener = document.querySelector<HTMLButtonElement>("#shortcuts-opener")!;
      opener.focus();
      expect(await openKeys()).toBe(true);
      await started;
      expect(keysList()).toBeNull();

      expect(await keydown("k", { code: "KeyK", ctrlKey: true })).toBe(true);
      const paletteInput = palette()?.querySelector("input");
      expect(paletteInput).toBeInstanceOf(HTMLInputElement);
      expect(document.activeElement).toBe(paletteInput);
      expect(keysList()).toBeNull();

      await act(async () => { releaseImport(); await vi.dynamicImportSettled(); });
      const shortcuts = keysList()!;
      expect(shortcuts).not.toBeNull();
      expect(topModal(document)).toBe(palette());
      expect(document.activeElement).toBe(paletteInput);

      expect(await keydown("Escape")).toBe(true);
      expect(palette()).toBeNull();
      expect(topModal(document)).toBe(shortcuts);
      expect(document.activeElement).toBe(shortcuts.querySelector("input"));
      expect(await keydown("Escape", { repeat: true })).toBe(true);
      expect(keysList()).toBe(shortcuts);
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
      });
      expect(await keydown("Escape")).toBe(true);
      expect(keysList()).toBeNull();
      expect(document.activeElement).toBe(opener);

      expect(await openKeys()).toBe(true);
      const ordinary = keysList()!;
      expect(document.activeElement).toBe(ordinary.querySelector("input"));
      expect(await keydown("Escape")).toBe(true);
      expect(keysList()).toBeNull();
      expect(document.activeElement).toBe(opener);

      const addListener = vi.spyOn(window, "addEventListener");
      const removeListener = vi.spyOn(window, "removeEventListener");
      expect(await openKeys()).toBe(true);
      expect(keysList()).not.toBeNull();
      act(() => root!.unmount());
      root = undefined;
      for (const type of ["keydown", "keyup", "blur"]) {
        const registration = addListener.mock.calls.find(([name]) => name === type);
        expect(registration).toBeDefined();
        expect(removeListener).toHaveBeenCalledWith(...registration!);
      }
      expect(await keydown("Escape")).toBe(false);
    } finally {
      releaseImport();
      vi.doUnmock("../src/components/shell/KeysList");
    }
  });
});
