import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QueueView from "../src/components/queue/QueueView";
import QueueWatch from "../src/components/queue/QueueWatch";
import { useQueue } from "../src/components/queue/queueStore";
import type { QueueState, QueueTask } from "../src/lib/art";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

const empty: QueueState = { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 };
const initialQueue = useQueue.getState();
const initialShell = useStore.getState();

describe("Queue header global stop", () => {
  let host: HTMLDivElement;
  let root: Root;
  let queue: QueueState | null;
  let tasks: QueueTask[];
  let posts: string[];
  const dialog = () => host.querySelector('[role="alertdialog"]');
  const stop = () => host.querySelector<HTMLButtonElement>(`header button[aria-label="${en.queue.command.stopAll}"]`);
  const button = (label: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll("button")].find((element) => element.textContent === label)!;
  const click = async (element: HTMLButtonElement) => {
    await act(async () => element.click());
  };

  async function render(compact = false, watch = true) {
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <QueueView compact={compact} />
        {watch && <QueueWatch />}
      </I18nextProvider>,
    ));
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    useStore.setState({ section: "queue" });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    queue = empty;
    tasks = [];
    posts = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url, window.location.href).pathname;
      if (init.method === "POST") posts.push(path);
      switch (path) {
        case "/tasks": return Response.json({ tasks, queue });
        case "/works": return Response.json({ works: [], next: null });
        case "/queue/cancel":
          queue = empty;
          return Response.json({ waiting_cancelled: 0, running_stopping: ["training"], queue });
        case "/queue/pause":
          queue = { ...empty, ...queue, paused: true };
          return Response.json(queue);
        case "/jobs/clear":
          expect(JSON.parse(String(init.body))).toEqual({ what: "done" });
          tasks = tasks.filter((task) => task.status !== "done");
          return Response.json({ jobs: 1, tasks: 1 });
        default: throw new Error(`Unexpected request: ${path}`);
      }
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    useQueue.setState(initialQueue, true);
    useStore.setState(initialShell, true);
    vi.unstubAllGlobals();
  });

  it("retains keyboard focus and announces queue dispatch at narrow width without an unconditional animation", async () => {
    vi.stubGlobal("innerWidth", 375);
    tasks = [{ id: "cut", status: "interrupted", count: 1, units: [
      { job_id: "a", index: 0, status: "interrupted", seed: 1, work: null, error: null },
    ] }];
    await render();
    const resume = button(en.queue.action.continue);
    act(() => resume.focus());
    const status = host.querySelector(".qu-toasts");
    expect(status?.getAttribute("role")).toBe("status");
    act(() => useQueue.setState({ dispatches: new Map([["cut", { action: "continue", pending: true }]]) }));
    expect(document.activeElement).toBe(resume);
    expect(resume.tabIndex).toBe(0);
    expect(resume.getAttribute("aria-busy")).toBe("true");
    expect(resume.getAttribute("aria-disabled")).toBe("true");
    expect(resume.querySelector("svg")?.classList.contains("motion-safe:animate-spin")).toBe(true);
    expect(status?.textContent).toContain(en.batching.sending);
    await click(resume);
    expect(posts).toEqual([]);
    act(() => useQueue.setState({ dispatches: new Map([["cut", { action: "continue", pending: false }]]) }));
    expect(status?.textContent).toContain(en.batching.queued);
    expect(document.activeElement).toBe(resume);
  });

  it("confirms stopping a non-picture job and sends no cancel when dismissed", async () => {
    queue = { ...empty, running: "training" };
    await render();

    expect(stop()?.disabled).toBe(false);
    await click(stop()!);
    expect(dialog()?.textContent).toContain("The job in hand (not a picture");
    expect(posts).toEqual([]);
    await click(button(en.common.cancel, dialog()!));
    expect(dialog()).toBeNull();
    expect(posts).toEqual([]);

    await click(stop()!);
    await click(button(en.queue.confirm.stopAllDo, dialog()!));
    expect(dialog()).toBeNull();
    expect(posts).toEqual(["/queue/cancel"]);
    expect(stop()?.disabled).toBe(true);
  });

  it.each([{ waiting: 2 }, { removed: 2 }])("can stop waiting or removed jobs with no visible task: %j", async (counts) => {
    queue = { ...empty, ...counts, paused: true };
    await render();

    expect(stop()?.disabled).toBe(false);
    await click(stop()!);
    expect(dialog()?.textContent).toContain("Other waiting jobs cancelled (training, downloads, captions): 2.");
    expect(posts).toEqual([]);
  });

  it.each([null, empty, { ...empty, running: "training", cancelling: true }])("cannot arm a stop for %j", async (state) => {
    queue = state;
    await render();

    expect(stop()?.disabled).toBe(true);
    await click(stop()!);
    expect(dialog()).toBeNull();
    expect(posts).toEqual([]);
  });

  it("navigates enabled clear actions and returns focus without executing on Escape", async () => {
    tasks = [{ id: "finished", status: "done", count: 1, units: [] }];
    await render();
    const trigger = button(en.queue.clearMenu);
    const key = (code: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: code, code, bubbles: true, cancelable: true }));
      document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key: code, code, bubbles: true }));
    });
    trigger.focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(button(en.queue.clearFinished));
    expect(button(en.queue.clearErrors).disabled).toBe(true);
    key("ArrowDown");
    expect(document.activeElement).toBe(button(en.queue.clearAll));
    key("Home");
    expect(document.activeElement).toBe(button(en.queue.clearFinished));
    key("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(posts).toEqual([]);
  });

  it("keeps pause and clear finished independent, with no duplicate stop in compact mode", async () => {
    queue = { ...empty, waiting: 1 };
    tasks = [{ id: "finished", status: "done", count: 1, units: [] }];
    await render();
    await click(button(en.queue.pause));
    expect(button(en.queue.resume)).toBeDefined();
    expect(button(en.queue.clearFinished)).toBeUndefined();
    await click(button(en.queue.clearMenu));
    expect(document.activeElement).toBe(button(en.queue.clearFinished));
    await click(button(en.queue.clearFinished));
    expect(dialog()).toBeNull();
    expect(posts).toEqual(["/queue/pause", "/jobs/clear"]);
    expect(stop()?.disabled).toBe(false);

    await render(true);
    expect(stop()).toBeNull();
  });
});
