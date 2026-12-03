import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveSketch, type LiveSketchState } from "../src/components/canvas/tools/liveSketch";

const stamp = (revision: number) => ({ key: "sketch", incarnation: "first", revision });

function setup() {
  const states: LiveSketchState<string>[] = [];
  const submissions: {
    stamp: ReturnType<typeof stamp>;
    seed: number;
    signal: AbortSignal;
    resolve(id: string): void;
    reject(error: unknown): void;
  }[] = [];
  const completions = new Map<string, (result: string) => void>();
  const jobs = {
    submit: vi.fn((revision: ReturnType<typeof stamp>, seed: number, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => submissions.push({ stamp: revision, seed, signal, resolve, reject }))),
    complete: vi.fn<(id: string, signal: AbortSignal) => Promise<string>>((id) =>
      new Promise<string>((resolve) => { completions.set(id, resolve); })),
    cancel: vi.fn<(id: string) => Promise<void>>(async () => {}),
  };
  const isFastSupported = vi.fn(() => true);
  const captureSeed = vi.fn().mockReturnValueOnce(42).mockReturnValueOnce(43);
  const sketch = createLiveSketch({
    debounceMs: 100, isFastSupported, captureSeed, jobs,
    report: (state) => states.push(state),
  });
  return { sketch, states, submissions, completions, jobs, isFastSupported, captureSeed };
}

describe("live sketch scheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces three edits and uses one seed until the next Start", async () => {
    const { sketch, jobs, submissions, captureSeed } = setup();
    sketch.start(stamp(0));
    for (const revision of [1, 2, 3]) {
      await vi.advanceTimersByTimeAsync(50);
      sketch.update(stamp(revision));
    }
    sketch.update(stamp(2));
    await vi.advanceTimersByTimeAsync(99);
    expect(jobs.submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(submissions.map(({ stamp, seed }) => [stamp.revision, seed])).toEqual([[3, 42]]);
    sketch.update(stamp(4));
    await vi.advanceTimersByTimeAsync(100);
    expect(submissions[1].seed).toBe(42);
    expect(captureSeed).toHaveBeenCalledTimes(1);
    sketch.start(stamp(4));
    await vi.advanceTimersByTimeAsync(100);
    expect(submissions[2].seed).toBe(43);
    expect(captureSeed).toHaveBeenCalledTimes(2);
  });

  it("aborts superseded submissions and cancels IDs that arrive late", async () => {
    const { sketch, submissions, jobs } = setup();
    sketch.start(stamp(1));
    await vi.advanceTimersByTimeAsync(100);
    sketch.update(stamp(2));
    expect(submissions[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    submissions[0].resolve("late");
    await Promise.resolve();
    expect(jobs.cancel.mock.calls).toEqual([["late"]]);
    expect(jobs.complete).not.toHaveBeenCalled();
    expect(submissions[1].signal.aborted).toBe(false);
  });

  it("only reports the latest result even if completion ignores abort", async () => {
    const { sketch, states, submissions, completions, jobs } = setup();
    sketch.start(stamp(1));
    await vi.advanceTimersByTimeAsync(100);
    submissions[0].resolve("old");
    await Promise.resolve();
    sketch.update(stamp(2));
    expect(jobs.cancel).toHaveBeenCalledWith("old");
    await vi.advanceTimersByTimeAsync(100);
    submissions[1].resolve("new");
    await Promise.resolve();
    completions.get("new")!("latest result");
    await Promise.resolve();
    completions.get("old")!("stale result");
    await Promise.resolve();
    expect(states.filter(({ kind }) => kind === "ready")).toEqual([
      { kind: "ready", stamp: stamp(2), result: "latest result" },
    ]);
  });

  it.each(["manual", "document-changed", "unsupported"] as const)("stops on %s without accepting later results", async (reason) => {
    const { sketch, submissions, completions, states, jobs, isFastSupported } = setup();
    sketch.start(stamp(1));
    await vi.advanceTimersByTimeAsync(100);
    submissions[0].resolve("old");
    await Promise.resolve();
    if (reason === "manual") sketch.stop();
    if (reason === "document-changed") sketch.update({ ...stamp(1), incarnation: "second" });
    if (reason === "unsupported") {
      isFastSupported.mockReturnValue(false);
      sketch.update(stamp(1));
    }
    expect(submissions[0].signal.aborted).toBe(true);
    expect(jobs.cancel).toHaveBeenCalledWith("old");
    completions.get("old")!("stale result");
    sketch.update(stamp(2));
    await vi.advanceTimersByTimeAsync(100);
    expect(states.at(-1)).toEqual({ kind: "stopped", reason });
    expect(jobs.submit).toHaveBeenCalledTimes(1);
  });

  it("refuses unsupported Start and rechecks capability before submission", async () => {
    const { sketch, states, jobs, captureSeed, isFastSupported } = setup();
    isFastSupported.mockReturnValue(false);
    sketch.start(stamp(1));
    expect(captureSeed).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ kind: "stopped", reason: "unsupported" });
    isFastSupported.mockReturnValue(true);
    sketch.start(stamp(1));
    isFastSupported.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(states.at(-1)).toEqual({ kind: "stopped", reason: "unsupported" });
    expect(jobs.submit).not.toHaveBeenCalled();
  });

  it("reports current errors and requires another Start", async () => {
    const { sketch, states, submissions, jobs } = setup();
    const error = new Error("submit failed");
    sketch.start(stamp(1));
    await vi.advanceTimersByTimeAsync(100);
    submissions[0].reject(error);
    await Promise.resolve();
    sketch.update(stamp(2));
    await vi.advanceTimersByTimeAsync(100);
    expect(states.at(-1)).toEqual({ kind: "error", stamp: stamp(1), error });
    expect(jobs.submit).toHaveBeenCalledTimes(1);
  });
});
