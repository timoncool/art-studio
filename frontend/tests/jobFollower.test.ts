import { afterEach, expect, it, vi } from "vitest";
import { followJob, type ArtJobEvent } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";

const initial = useCreate.getState();
afterEach(() => {
  useCreate.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fakeStreams() {
  const active = new Map<string, Source>();
  let peak = 0;
  class Source {
    id: string;
    onmessage?: (message: { data: string }) => void;
    onerror?: () => void;
    constructor(url: string) {
      this.id = new URL(url, "http://local").pathname.split("/")[2];
      expect(active.has(this.id)).toBe(false);
      active.set(this.id, this);
      peak = Math.max(peak, active.size);
    }
    emit(event: ArtJobEvent) { this.onmessage?.({ data: JSON.stringify(event) }); }
    close() { active.delete(this.id); }
  }
  vi.stubGlobal("EventSource", Source);
  return { active, peak: () => peak };
}

it("limits a long queue, follows a promoted group and restores terminal events across a page change and disconnect", async () => {
  vi.useFakeTimers();
  const { active, peak } = fakeStreams();
  const recipe = { model: "m", prompt: "sky", batch_count: 10, batch_size: 2, width: 512, height: 512 };
  const units = Array.from({ length: 10 }, (_, index) => ({
    index, job_id: "j" + index, seed: 10 + index, seeds: [10 + index, 40 + index],
  }));
  const receipt = { id: "series", recipe, units };
  const result = { work: "w8", works: ["w8", "w8b"], seed: 18, seeds: [18, 48], width: 512, height: 512 };
  let polls = 0;
  let recovered = 0;
  const request = vi.fn(async (url: string) => {
    const path = new URL(url, "http://local").pathname;
    if (path === "/tasks") return Response.json(receipt);
    if (path === "/tasks/series") {
      recovered++;
      return Response.json({ id: "series", status: "done", units: [
        { ...units[9], status: "done", work: "saved", works: ["saved", "saved-b"] },
      ] });
    }
    if (path !== "/jobs") throw Error(path);
    polls++;
    if (polls === 2) throw new TypeError("temporarily unreachable");
    const jobs = units.slice(0, 9).map(({ job_id: id }, index) => {
      if (index === 8) return { id, status: polls === 4 ? "done" : "running", result };
      if (index === 7) return { id, status: "error", error: "failed", error_details: { code: "bad_input" } };
      if (index === 6 || polls === 4) return { id, status: "cancelled" };
      return { id, status: "queued", position: 6 - index };
    });
    return Response.json({ jobs });
  });
  vi.stubGlobal("fetch", request);
  const state = useCreate.getState;
  expect(await state().queue({ ...recipe, count: 10 }, { width: 512, height: 512 })).toBe(true);
  const slot = (n: number) => state().tasks[0].units[n];
  expect([...active.keys()]).toEqual(["j0", "j1"]);
  const stale = active.get("j0")!;
  await vi.advanceTimersByTimeAsync(750);
  expect([...active.keys()]).toEqual(["j8", "j5"]);
  expect(slot(0)).toMatchObject({ status: "queued", position: 6 });
  expect(slot(12).status).toBe("cancelled");
  expect(slot(14)).toMatchObject({ status: "error", refusal: { code: "bad_input" } });
  expect(slot(19)).toMatchObject({ status: "done", work: "saved-b", seed: 49 });
  expect(recovered).toBe(1);
  stale.emit({ type: "cancelled" });
  expect(slot(0).status).toBe("queued");

  const live = active.get("j8")!;
  live.emit({ type: "progress", step: 3, preview: 7, pct: 30 });
  const queuePage = vi.fn();
  const leave = followJob("j8", queuePage);
  expect(queuePage).toHaveBeenCalledWith(expect.objectContaining({ preview: 7, step: 3 }));
  leave();
  expect(active.get("j8")).toBe(live);
  live.emit({ type: "progress", preview: 8 });
  expect(slot(17)).toMatchObject({ frame: 8, step: 3 });
  live.onerror!();
  await vi.advanceTimersByTimeAsync(750);
  expect(slot(17).status).toBe("running");
  await vi.advanceTimersByTimeAsync(750);
  expect(active.get("j8")).not.toBe(live);
  active.get("j8")!.emit({ type: "progress", preview: 15, step: 5 });
  expect(slot(17)).toMatchObject({ frame: 15, step: 5 });
  await vi.advanceTimersByTimeAsync(750);
  expect(slot(17)).toMatchObject({ status: "done", work: "w8b", seed: 48 });
  expect(slot(16).work).toBe("w8");
  expect(active.size).toBe(0);
  expect(peak()).toBe(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(polls).toBe(4);
});

it("recovers a dropped sole stream without opening a second subscription and stops after the last listener", async () => {
  vi.useFakeTimers();
  const { active } = fakeStreams();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ jobs: [{ id: "job", status: "running" }] })));
  const on = vi.fn();
  const stop = followJob("job", on);
  const before = active.get("job")!;
  before.onerror!();
  await vi.advanceTimersByTimeAsync(750);
  const after = active.get("job")!;
  expect(after).not.toBe(before);
  before.emit({ type: "cancelled" });
  expect(on).toHaveBeenCalledExactlyOnceWith({ type: "running" });
  after.emit({ type: "progress", step: 2, preview: 2 });
  stop();
  expect(active.size).toBe(0);
  after.emit({ type: "cancelled" });
  expect(on).toHaveBeenCalledTimes(2);
});
