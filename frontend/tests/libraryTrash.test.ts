import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLibraryTrash } from "../src/components/library/libraryTrash";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

function fixture() {
  const deleteWork = vi.fn<(id: string, keepalive: boolean) => Promise<unknown>>().mockResolvedValue(undefined);
  const onDeleted = vi.fn<(ids: string[]) => void>();
  const store = createLibraryTrash({ deleteWork, onDeleted });
  return { trash: store.getState, deleteWork, onDeleted };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("library trash queue", () => {
  it("hides unique works immediately and sends none until 6500 ms", async () => {
    const { trash, deleteWork, onDeleted } = fixture();
    trash().remove(["a", "b", "a"]);
    expect(trash().pending).toEqual(["a", "b"]);
    expect(trash().hidden).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(6499);
    trash().remove(["b"]);
    expect(deleteWork).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deleteWork.mock.calls).toEqual([["a", false], ["b", false]]);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["a", "b"]);
    expect(trash().hidden).toEqual([]);
  });

  it("starts a new window for all pending works when adding another and undoes them together", async () => {
    const { trash, deleteWork } = fixture();
    trash().remove(["a"]);
    await vi.advanceTimersByTimeAsync(6000);
    trash().remove(["b"]);
    await vi.advanceTimersByTimeAsync(6499);
    expect(deleteWork).not.toHaveBeenCalled();
    expect(trash().pending).toEqual(["a", "b"]);
    trash().undo();
    expect(trash().pending).toEqual([]);
    expect(trash().hidden).toEqual([]);
    await vi.advanceTimersByTimeAsync(6500);
    expect(deleteWork).not.toHaveBeenCalled();
  });

  it("keeps rapid Trash and Undo operations scoped to existing IDs across project filters", async () => {
    const { trash, deleteWork, onDeleted } = fixture();
    const firstProject = ["a", "b"];
    const secondProject = ["c", "d"];
    let project = firstProject;
    const visibleIds = () => project.filter((id) => !trash().hidden.includes(id));

    trash().remove([visibleIds()[0]]);
    expect(visibleIds()).toEqual(["b"]);
    trash().remove(visibleIds());
    expect(trash().pending).toEqual(["a", "b"]);
    expect(visibleIds()).toEqual([]);

    project = secondProject;
    trash().undo();
    expect(trash().hidden).toEqual([]);
    expect(visibleIds()).toEqual(["c", "d"]);
    await vi.advanceTimersByTimeAsync(1);
    trash().remove([visibleIds()[0]]);
    trash().undo();
    trash().remove(visibleIds().slice(1));
    expect(trash().pending).toEqual(["d"]);
    expect(visibleIds()).toEqual(["c"]);
    await vi.advanceTimersByTimeAsync(6499);
    expect(deleteWork).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deleteWork).toHaveBeenCalledExactlyOnceWith("d", false);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["d"]);

    project = firstProject;
    expect(visibleIds()).toEqual(["a", "b"]);
  });

  it("flushes with keepalive and undo leaves in-flight work hidden", async () => {
    const { trash, deleteWork, onDeleted } = fixture();
    const a = deferred();
    deleteWork.mockReturnValueOnce(a.promise);
    trash().remove(["a"]);
    const flushing = trash().flush(true);
    expect(deleteWork).toHaveBeenCalledExactlyOnceWith("a", true);
    expect(trash().pending).toEqual([]);
    trash().remove(["a", "b"]);
    expect(trash().pending).toEqual(["b"]);
    trash().undo();
    expect(trash().hidden).toEqual(["a"]);
    a.resolve();
    await flushing;
    await vi.advanceTimersByTimeAsync(6500);
    expect(deleteWork).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["a"]);
    expect(trash().hidden).toEqual([]);
  });

  it("confirms successful works before unhiding and retries only the failed works", async () => {
    const { trash, deleteWork, onDeleted } = fixture();
    const outcomes: string[][] = [];
    onDeleted.mockImplementation(() => outcomes.push(trash().hidden));
    deleteWork.mockRejectedValueOnce(new Error("access denied"));
    trash().remove(["a", "b"]);
    await trash().flush();
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["b"]);
    expect(outcomes).toEqual([["a", "b"]]);
    expect(trash().hidden).toEqual([]);
    expect(trash().failure).toEqual({ ids: ["a"], detail: "access denied" });

    deleteWork.mockRejectedValueOnce(new Error("still busy"));
    await trash().retry();
    expect(trash().failure).toEqual({ ids: ["a"], detail: "still busy" });
    await trash().retry();
    expect(deleteWork.mock.calls).toEqual([["a", false], ["b", false], ["a", false], ["a", false]]);
    expect(onDeleted.mock.calls).toEqual([[["b"]], [["a"]]]);
    expect(trash().failure).toBeNull();
    expect(trash().hidden).toEqual([]);
  });

  it("keeps a pending timer and a separate in-flight batch through out-of-order failures", async () => {
    const { trash, deleteWork, onDeleted } = fixture();
    const a = deferred();
    const b = deferred();
    deleteWork.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    trash().remove(["a"]);
    const first = trash().flush();
    trash().remove(["b"]);
    const second = trash().flush();
    trash().remove(["a", "c"]);
    b.reject("b failed");
    await second;
    expect(trash().hidden).toEqual(["a", "c"]);
    expect(trash().pending).toEqual(["c"]);
    await trash().retry();
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["b"]);
    expect(trash().hidden).toEqual(["a", "c"]);
    a.reject(new Error("a failed"));
    await first;
    expect(trash().failure).toEqual({ ids: ["a"], detail: "a failed" });
    await vi.advanceTimersByTimeAsync(6500);
    expect(deleteWork.mock.calls).toEqual([["a", false], ["b", false], ["b", false], ["c", false]]);
    expect(trash().hidden).toEqual([]);
    expect(trash().failure?.ids).toEqual(["a"]);
  });
});
