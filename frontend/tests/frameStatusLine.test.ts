import { createElement, act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import type { HwSnapshot } from "../src/lib/api";

const GIB = 1024 ** 3;
const snapshot: HwSnapshot = {
  gpuName: "Test card", totalVram: 12 * GIB, usedVram: 3 * GIB, freeVram: 9 * GIB,
  gpuUtilization: 42, temperature: 50, powerDraw: 65, powerLimit: 100,
  processRam: GIB, totalRam: 32 * GIB, usedRam: 8 * GIB, message: "",
};
type Answers = { selection: Record<string, string>; loaded: unknown; queue: unknown; down: boolean; broken: boolean; hardware: HwSnapshot };
const answers: Answers = { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false, hardware: snapshot };
const asked: string[] = [];

vi.stubGlobal("fetch", async (input: string) => {
  const path = new URL(input, "http://x.test").pathname;
  asked.push(path);
  if (answers.down) throw new TypeError("Failed to fetch");
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (answers.broken && path === "/queue") return json({ error: "boom", detail: "the queue is broken" }, 500);
  if (path === "/engine/settings") return json({ selection: answers.selection, choices: { local_backend: [], run_mode: [] }, version: "0" });
  if (path === "/engines") return json({ engines: [], loaded: { busy: false, loaded: answers.loaded } });
  if (path === "/queue") return json(answers.queue);
  if (path === "/hw/snapshot") return json(answers.hardware);
  return new Promise<Response>(() => {});
});

const { default: StatusChips } = await import("../src/components/shell/StatusChips");
const { default: ResourceMonitor } = await import("../src/components/ResourceMonitor");
const { useFrame } = await import("../src/lib/frame");
const { useStore } = await import("../src/store");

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
  localStorage.removeItem("fl:monitor:on");
  useStore.setState({ activities: [], section: "create", overlay: null });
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
    await mount(createElement(StatusChips, { ready: false }));
    expect(chips()).toEqual(["device: GPU (CUDA)", "model: flux3-klein-q4 · 6.5 GB"]);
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
