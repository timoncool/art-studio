import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import QueueWatch from "../src/components/queue/QueueWatch";
import { useQueue } from "../src/components/queue/queueStore";
import { QUEUE_CHANGED, startBridge } from "../src/lib/mcpBridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

    window.removeEventListener(QUEUE_CHANGED, listener);
    act(() => root.unmount());
    host.remove();
  });
});
