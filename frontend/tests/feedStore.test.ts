import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError } from "../src/lib/art";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { UNDO_MS } from "../src/components/create/feedLogic";
import { useFeed } from "../src/components/create/feedStore";

vi.mock("../src/lib/art", async (original) => {
  const actual = await original<typeof import("../src/lib/art")>();
  return { ...actual, art: { ...actual.art, deleteWork: vi.fn() } };
});

const unit = (work: string, index: number): UnitView => ({
  jobId: null, index, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
  work, size: { width: 512, height: 512 }, error: null, refusal: {},
});
const tasks = (): TaskView[] => [
  { id: "t1", prompt: "one", model: "m", operation: "create", units: [unit("w1", 0), unit("w2", 1)] },
  { id: "t2", prompt: "two", model: "m", operation: "create", units: [unit("w3", 0)] },
];
const worksLeft = () => useCreate.getState().tasks.flatMap((task) => task.units.map((one) => one.work));
const deleteWork = vi.mocked(art.deleteWork);

beforeEach(() => {
  vi.useFakeTimers();
  deleteWork.mockReset();
  deleteWork.mockResolvedValue({ deleted: "x" });
  useCreate.setState({ tasks: tasks(), activeTask: "t2", activeUnit: 0, lineage: {}, marks: {} });
  useFeed.setState({ hidden: [], sent: [], notice: null });
});
afterEach(async () => {
  await useFeed.getState().flush();
  vi.useRealTimers();
});

describe("deferred delete with Undo", () => {
  it("hides the picture at once and sends the DELETE only after the Undo window", async () => {
    useFeed.getState().removeWorks(["w1"]);
    expect(useFeed.getState().hidden).toEqual(["w1"]);
    expect(deleteWork).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(deleteWork).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deleteWork).toHaveBeenCalledTimes(1);
    expect(deleteWork).toHaveBeenCalledWith("w1", false);
    expect(useFeed.getState().hidden).toEqual([]);
    expect(worksLeft()).toEqual(["w2", "w3"]);
  });

  it("sends nothing when Undo comes before the timer", async () => {
    useFeed.getState().removeWorks(["w1", "w2"]);
    useFeed.getState().undoRemove();
    expect(useFeed.getState().hidden).toEqual([]);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(deleteWork).not.toHaveBeenCalled();
    expect(worksLeft()).toEqual(["w1", "w2", "w3"]);
  });

  it("brings a work back and says so when its DELETE fails", async () => {
    deleteWork.mockImplementation((work) => (work === "w2" ? Promise.reject(new ArtError("io_error", "disk busy", {})) : Promise.resolve({ deleted: work })));
    useFeed.getState().removeWorks(["w1", "w2"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(useFeed.getState().hidden).toEqual([]);
    expect(worksLeft()).toEqual(["w2", "w3"]);
    expect(useFeed.getState().notice).toEqual({ words: { key: "create.feed.deleteFailed", values: { count: 1 } }, detail: "disk busy" });
  });

  it("flushes the waiting deletions when the screen is left, once", async () => {
    useFeed.getState().removeWorks(["w3"]);
    await useFeed.getState().flush();
    expect(deleteWork).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(deleteWork).toHaveBeenCalledTimes(1);
  });

  it("sends each DELETE once when the timer, the screen leaving and the page hide meet", async () => {
    let finish: () => void = () => undefined;
    deleteWork.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ deleted: "x" }); }));
    useFeed.getState().removeWorks(["w1"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(deleteWork).toHaveBeenCalledTimes(1);
    const leaving = useFeed.getState().flush();
    window.dispatchEvent(new Event("pagehide"));
    expect(deleteWork).toHaveBeenCalledTimes(1);
    finish();
    await leaving;
    await vi.advanceTimersByTimeAsync(0);
    expect(deleteWork).toHaveBeenCalledTimes(1);
    expect(useFeed.getState().notice).toBeNull();
  });

  it("keeps the picture hidden and tells the person when Undo comes during the DELETE", async () => {
    let finish: () => void = () => undefined;
    deleteWork.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ deleted: "x" }); }));
    useFeed.getState().removeWorks(["w1"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    useFeed.getState().undoRemove();
    expect(useFeed.getState().hidden).toEqual(["w1"]);
    expect(useFeed.getState().notice).toEqual({ words: { key: "create.feed.undoTooLate", values: { count: 1 } }, detail: null });
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(useFeed.getState().hidden).toEqual([]);
    expect(worksLeft()).toEqual(["w2", "w3"]);
  });

  it("moves the picture on screen off a deleted work at once", () => {
    useFeed.getState().removeWorks(["w3"]);
    expect(useCreate.getState().activeTask).toBe("t1");
  });
});
