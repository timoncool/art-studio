import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MIN_MS, UNDO_MS, UNDO_SHOWN, useUndo } from "../src/lib/undo";

const words = { key: "frame.layout.applied" } as const;
const shown = () => useUndo.getState().items.map((item) => item.id);

describe("a notice with Undo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
  });
  afterEach(() => vi.useRealTimers());

  it("stays its time, then leaves and makes the action final", () => {
    const undo = vi.fn();
    const commit = vi.fn();
    const id = useUndo.getState().offer({ words, undo, commit });
    expect(shown()).toEqual([id]);
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(shown()).toEqual([id]);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual([]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(undo).not.toHaveBeenCalled();
  });

  it("never stays less than six seconds, whatever was asked", () => {
    const id = useUndo.getState().offer({ words, undo: vi.fn(), ms: 500 });
    expect(UNDO_MIN_MS).toBeGreaterThanOrEqual(6000);
    vi.advanceTimersByTime(UNDO_MIN_MS - 1);
    expect(shown()).toEqual([id]);
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual([]);
  });

  it("takes the action back once and does not make it final", () => {
    const undo = vi.fn();
    const commit = vi.fn();
    const id = useUndo.getState().offer({ words, undo, commit });
    expect(useUndo.getState().takeBack(id)).toBe(true);
    expect(useUndo.getState().takeBack(id)).toBe(false);
    vi.advanceTimersByTime(UNDO_MS * 2);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(shown()).toEqual([]);
  });

  it("takes back the newest first", () => {
    const first = vi.fn();
    const second = vi.fn();
    useUndo.getState().offer({ words, undo: first });
    useUndo.getState().offer({ words, undo: second });
    expect(useUndo.getState().takeBackLast()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(useUndo.getState().takeBackLast()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(useUndo.getState().takeBackLast()).toBe(false);
  });

  it("waits while it is held and goes on with the time that was left", () => {
    const commit = vi.fn();
    const id = useUndo.getState().offer({ words, undo: vi.fn(), commit });
    vi.advanceTimersByTime(UNDO_MS - 3000);
    useUndo.getState().hold(id);
    vi.advanceTimersByTime(60_000);
    expect(shown()).toEqual([id]);
    useUndo.getState().release(id);
    vi.advanceTimersByTime(2999);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("makes the oldest final when more than the shown number are on offer", () => {
    const commits = Array.from({ length: UNDO_SHOWN + 1 }, () => vi.fn());
    const ids = commits.map((commit) => useUndo.getState().offer({ words, undo: vi.fn(), commit }));
    expect(shown()).toEqual(ids.slice(1));
    expect(commits[0]).toHaveBeenCalledTimes(1);
    expect(commits[1]).not.toHaveBeenCalled();
  });

  it("is made final at once when dismissed", () => {
    const commit = vi.fn();
    const undo = vi.fn();
    const id = useUndo.getState().offer({ words, undo, commit });
    useUndo.getState().dismiss(id);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(undo).not.toHaveBeenCalled();
    expect(shown()).toEqual([]);
  });
});
