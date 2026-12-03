import { createElement, act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import type { FirstRunReport, HwSnapshot } from "../src/lib/api";

const GIB = 1024 ** 3;
const snapshot: HwSnapshot = {
  gpuName: "Test card", totalVram: 12 * GIB, usedVram: 3 * GIB, freeVram: 9 * GIB,
  gpuUtilization: 42, temperature: 50, powerDraw: 65, powerLimit: 100,
  processRam: GIB, totalRam: 32 * GIB, usedRam: 8 * GIB, message: "",
};
type Answers = { selection: Record<string, string>; loaded: unknown; queue: unknown; down: boolean; broken: boolean; hardware: HwSnapshot };
const answers: Answers = { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false, hardware: snapshot };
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
  if (path === "/works") {
    worksQueries.push(url.search);
    return worksReplies.shift() ?? worksReply();
  }
  if (answers.broken && path === "/queue") return json({ error: "boom", detail: "the queue is broken" }, 500);
  if (path === "/engine/settings") return json({ selection: answers.selection, choices: { local_backend: [], run_mode: [] }, version: "0" });
  if (path === "/engines") return json({ engines: [], loaded: { busy: false, loaded: answers.loaded } });
  if (path === "/queue") return json(answers.queue);
  if (path === "/hw/snapshot") return json(answers.hardware);
  if (path === "/first-run") return json(firstRun);
  if (path === "/first-run/finish") return json({ passed: true, how: "look_around" });
  return new Promise<Response>(() => {});
});

vi.stubGlobal("EventSource", class { close() {} });
vi.stubGlobal("__APP_VERSION__", "0.0.0");
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

const { default: App } = await import("../src/App");
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { default: StatusChips } = await import("../src/components/shell/StatusChips");
const { default: ResourceMonitor } = await import("../src/components/ResourceMonitor");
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
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  if (useClock) vi.useFakeTimers();
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, part)));
  if (!useClock) await settle();
}

const chips = () => Array.from(document.querySelectorAll("[data-chip]")).map((chip) => `${chip.getAttribute("data-chip")}: ${chip.textContent}`);

beforeEach(() => {
  Object.assign(answers, { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false, hardware: snapshot });
  asked.length = 0;
  worksQueries.length = 0;
  worksReplies.length = 0;
  useProjects.setState({ current: null, status: "saved", conflict: null, failure: null });
  localStorage.removeItem("fl:monitor:on");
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

  it("moves one focusable chip into settings and its nested dialog without restarting the sampler", async () => {
    await mountMonitor();
    const header = document.querySelector("header")!;
    expect(monitor().closest("#dock-slot")).not.toBeNull();
    expect(samples()).toBe(1);
    const settings = document.createElement("div");
    settings.innerHTML = '<div role="dialog" aria-modal="true"><div><div data-resource-monitor-slot><button>Done</button></div></div></div>';
    await act(async () => {
      header.append(settings);
      useStore.setState({ overlay: "settings" });
    });
    expect(settings.contains(monitor())).toBe(true);
    const profile = document.createElement("div");
    profile.innerHTML = '<div role="alertdialog" aria-modal="true"><div data-resource-monitor-slot><button>Cancel</button></div></div>';
    await act(async () => { settings.append(profile); });
    expect(profile.contains(monitor())).toBe(true);
    expect(document.querySelectorAll("[data-resource-monitor]")).toHaveLength(1);
    monitor().focus();
    await act(async () => { monitor().click(); });
    expect(monitor().getAttribute("aria-expanded")).toBe("true");
    expect(profile.querySelector("section")?.textContent).toContain("3.0 GB / 12.0 GB");
    expect(profile.contains(document.activeElement)).toBe(true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(monitor().getAttribute("aria-expanded")).toBe("false");
    expect(samples()).toBe(1);
    await tick();
    expect(samples()).toBe(2);
    await act(async () => { profile.remove(); });
    expect(settings.contains(monitor())).toBe(true);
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
});
