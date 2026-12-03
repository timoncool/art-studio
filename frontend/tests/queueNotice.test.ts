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

});
