import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

type Answers = { selection: Record<string, string>; loaded: unknown; queue: unknown; down: boolean; broken: boolean };
const answers: Answers = { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false };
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
  return new Promise<Response>(() => {});
});

const { default: StatusChips } = await import("../src/components/shell/StatusChips");
const { useFrame } = await import("../src/lib/frame");
const { useStore } = await import("../src/store");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(StatusChips))));
  await settle();
}

const chips = () => Array.from(document.querySelectorAll("[data-chip]")).map((chip) => `${chip.getAttribute("data-chip")}: ${chip.textContent}`);

beforeEach(() => {
  Object.assign(answers, { selection: { local_backend: "gpu" }, loaded: null, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 }, down: false, broken: false });
  asked.length = 0;
  useStore.setState({ activities: [], section: "create" });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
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
