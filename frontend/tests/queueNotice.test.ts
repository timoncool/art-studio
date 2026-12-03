import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { art, ArtError, type QueueTask } from "../src/lib/art";
import { useStore } from "../src/store";
import { setCurrentProjectId } from "../src/components/projects/current";
import QueueWatch from "../src/components/queue/QueueWatch";
import { useQueue } from "../src/components/queue/queueStore";
import { QUEUE_CHANGED, startBridge } from "../src/lib/mcpBridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (problem: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

class FakeStream {
  static last: FakeStream | null = null;
  static bridge: FakeStream | null = null;
  closed = false;
  readonly url: string;
  onmessage: ((message: { data: string }) => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    if (url.endsWith("/mcp/window")) FakeStream.bridge = this;
    FakeStream.last = this;
  }
  close() { this.closed = true; }
  async send(data: unknown) {
    await this.onmessage?.({ data: JSON.stringify(data) });
  }
}

beforeAll(() => {
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
  startBridge();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("the queue screen and the studio's queue notices", () => {
  it("reads the queue again on every queue notice of the studio, and not on a notice of the prompt tools", async () => {
    const load = vi.fn(async () => {});
    const originalLoad = useQueue.getState().load;
    useQueue.setState({ load });
    const heard: unknown[] = [];
    const listener = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener(QUEUE_CHANGED, listener);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(QueueWatch)));
    expect(load).toHaveBeenCalledTimes(1);

    const finished = { changed: "queue", why: "finished", jobs: ["j1"] };
    await act(async () => { await FakeStream.last!.send(finished); });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    const discarded = { changed: "queue", why: "discarded", task: "t1" };
    await act(async () => { await FakeStream.last!.send(discarded); });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(heard).toEqual([finished, discarded]);

    await act(async () => { await FakeStream.last!.send({ changed: "wildcards", name: "animal" }); });
    await act(async () => { await new Promise((done) => setTimeout(done, 200)); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(heard).toEqual([finished, discarded]);

    useQueue.setState({ load: originalLoad });
    window.removeEventListener(QUEUE_CHANGED, listener);
    act(() => root.unmount());
    host.remove();
  });

  it("refreshes after a job stream becomes unavailable without showing an older action's refusal", async () => {
    const unit = (job_id: string, status: QueueTask["units"][number]["status"]) =>
      ({ index: 0, seed: 1, job_id, status, work: null, error: null });
    const original: QueueTask & { project: string } = {
      id: "a", project: "p1", status: "running", count: 1, units: [unit("gone", "running")],
      created_at: 1, recipe: { model: "mock", prompt: "original" },
    };
    const other: QueueTask & { project: string } = {
      ...original, id: "b", project: "p2", status: "failed", units: [unit("failed", "error")],
    };
    const state = { paused: false, running: "gone", cancelling: false, waiting: 0, removed: 0 };
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [original, other], queue: state });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    const pendingStop = deferred<QueueTask>();
    const pendingRetry = deferred<QueueTask>();
    vi.spyOn(art, "taskStop").mockReturnValue(pendingStop.promise);
    vi.spyOn(art, "taskRetry").mockReturnValue(pendingRetry.promise);
    useStore.setState({ section: "queue" });
    useQueue.setState({ tasks: [], asked: {}, problem: null, loaded: false, panelOpen: false });
    setCurrentProjectId("p1");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(QueueWatch)));
      const gone = FakeStream.last;
      expect(gone?.url).toMatch(/\/jobs\/gone\/events$/);
      const queue = useQueue.getState();
      const stop = queue.stop("a", "now");
      setCurrentProjectId("p2");
      const retry = queue.retry("b");

      const completed: QueueTask = { ...original, status: "done", units: [unit("gone", "done")] };
      read.mockResolvedValue({ tasks: [completed, other], queue: { ...state, running: null } });
      await act(async () => {
        gone?.onerror?.();
        await FakeStream.bridge!.send({ changed: "queue", why: "finished", jobs: ["gone"] });
      });
      await act(async () => { await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2)); });
      expect(gone?.closed).toBe(true);
      expect(useQueue.getState().tasks).toEqual([completed, other]);
      expect(useQueue.getState().live).toBeNull();

      await act(async () => {
        pendingStop.reject(new ArtError("nothing_to_do", "The job no longer runs.", {}));
        await stop;
      });
      expect(useQueue.getState().problem).toBeNull();
      await act(async () => {
        pendingRetry.reject(new ArtError("retry_refused", "The retry was refused.", {}));
        await retry;
      });
      expect(useQueue.getState().problem).toMatchObject({ code: "retry_refused" });
    } finally {
      act(() => root.unmount());
      host.remove();
      setCurrentProjectId(null);
      vi.restoreAllMocks();
    }
  });

  it("stops only the active batch from the queue panel over Settings", async () => {
    const active: QueueTask = {
      id: "active", status: "running", count: 2, recipe: { model: "mock", prompt: "active batch" },
      units: [
        { index: 0, seed: 1, job_id: "in-progress", status: "running", work: null, error: null },
        { index: 1, seed: 2, job_id: "next-picture", status: "queued", position: 1, work: null, error: null },
      ],
    };
    const waiting: QueueTask = {
      id: "waiting", status: "queued", count: 1, recipe: { model: "mock", prompt: "waiting batch" },
      units: [{ index: 0, seed: 3, job_id: "waiting-picture", status: "queued", position: 2, work: null, error: null }],
    };
    const after: QueueTask = { ...active, units: [active.units[0], { ...active.units[1], status: "cancelled", position: null }] };
    const queue = { paused: false, running: "in-progress", cancelling: false, waiting: 2, removed: 0 };
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [active, waiting], queue });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    const stop = vi.spyOn(art, "taskStop").mockResolvedValueOnce(after).mockResolvedValueOnce(after);
    const previousQueue = useQueue.getState();
    const { overlay } = useStore.getState();
    useStore.setState({ overlay: "settings" });
    useQueue.setState({ tasks: [], asked: {}, problem: null, confirm: null, selected: null, panelOpen: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const button = (selector: string, label: string) => {
      const control = Array.from(host.querySelectorAll<HTMLButtonElement>(selector)).find((one) => one.textContent === label);
      if (!control) throw new Error(`Missing control: ${label}`);
      return control;
    };
    const activeButtons = '[data-row="active"] button';
    const waitingRow = () => host.querySelector('[data-row="waiting"]')?.textContent;
    try {
      await act(async () => root.render(createElement(QueueWatch)));
      await vi.waitFor(() => expect(host.querySelector(`aside ${activeButtons}[aria-haspopup="menu"]`)).not.toBeNull());
      const waitingBefore = waitingRow();
      expect(waitingBefore).toContain("waiting batch");

      await act(async () => button(activeButtons, "Stop").click());
      await act(async () => button('[role="menuitem"]', "After this picture").click());
      expect(stop).not.toHaveBeenCalled();
      read.mockResolvedValue({ tasks: [after, waiting], queue: { ...queue, waiting: 1 } });
      await act(async () => button('[role="alertdialog"] button', "Stop the task").click());
      expect(stop.mock.calls).toEqual([["active", "after_current"]]);
      expect(useQueue.getState().asked).toEqual({ active: "after_current" });
      expect(useQueue.getState().tasks).toEqual([after, waiting]);
      expect(waitingRow()).toBe(waitingBefore);

      await act(async () => button(activeButtons, "Now").click());
      expect(stop.mock.calls).toEqual([["active", "after_current"], ["active", "now"]]);
      expect(useQueue.getState().asked).toEqual({ active: "now" });
      expect(useQueue.getState().tasks).toEqual([after, waiting]);
      expect(host.querySelector('[data-row="active"] .qu-line')?.textContent).toBe("Stopping…");
      expect(waitingRow()).toBe(waitingBefore);
      expect(useStore.getState().overlay).toBe("settings");
    } finally {
      act(() => root.unmount());
      host.remove();
      useQueue.setState(previousQueue);
      useStore.setState({ overlay });
      vi.restoreAllMocks();
    }
  });
});
