import { describe, expect, it, vi } from "vitest";
import { createLibraryBatch } from "../src/components/library/libraryBatch";
import type { WorkSummary } from "../src/lib/art";

const marks = { favorite: true, disliked: false };

function work(id: string, favorite = false, disliked = false): WorkSummary {
  return {
    id, favorite, disliked, prompt: id, width: 64, height: 64, seed: 1, model: "test",
    operation: "create", created_at: 1, parent: null, task: null,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const markWork = vi.fn<(id: string, patch: Partial<typeof marks>) => Promise<typeof marks>>().mockResolvedValue(marks);
  const saveWork = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
  const onMarked = vi.fn<(id: string, value: typeof marks) => void>();
  const onMarksSettled = vi.fn<() => void>();
  const store = createLibraryBatch({ markWork, saveWork, onMarked, onMarksSettled });
  return { batch: store.getState, markWork, saveWork, onMarked, onMarksSettled };
}

describe("library batch actions", () => {
  it("marks the missing subset once and applies the marks returned by the service", async () => {
    const { batch, markWork, onMarked, onMarksSettled } = fixture();
    const serviceMarks = { favorite: true, disliked: true };
    markWork.mockResolvedValueOnce(serviceMarks);
    await batch().mark([work("a", true), work("b"), work("b"), work("c")], "favorite");
    expect(markWork.mock.calls).toEqual([["b", { favorite: true }], ["c", { favorite: true }]]);
    expect(onMarked.mock.calls).toEqual([["b", serviceMarks], ["c", marks]]);
    expect(onMarksSettled).toHaveBeenCalledTimes(1);
    expect(onMarked).toHaveBeenCalledBefore(onMarksSettled);
    expect(batch().failure).toBeNull();
  });

  it("clears an existing mark across the entire selection and keeps the false intent on retry", async () => {
    const { batch, markWork, onMarked, onMarksSettled } = fixture();
    markWork.mockRejectedValueOnce(new Error("one failed"));
    await batch().mark([work("a", false, true), work("b", true, true)], "disliked");
    expect(batch().failure).toEqual({ kind: "mark", ids: ["a"] });
    expect(onMarked).toHaveBeenCalledExactlyOnceWith("b", marks);
    expect(onMarksSettled).toHaveBeenCalledTimes(1);

    markWork.mockRejectedValueOnce(new Error("still failing"));
    await batch().retry();
    expect(batch().failure).toEqual({ kind: "mark", ids: ["a"] });
    expect(onMarksSettled).toHaveBeenCalledTimes(1);
    await batch().retry();
    expect(markWork.mock.calls).toEqual([
      ["a", { disliked: false }], ["b", { disliked: false }], ["a", { disliked: false }], ["a", { disliked: false }],
    ]);
    expect(onMarksSettled).toHaveBeenCalledTimes(2);
    expect(batch().failure).toBeNull();
  });

  it("saves sequentially through partial failure and drops recovered IDs from retry", async () => {
    const { batch, saveWork, markWork, onMarksSettled } = fixture();
    const first = deferred();
    saveWork.mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("b failed"))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("d failed"));
    const saving = batch().save(["a", "b", "c", "d", "a"]);
    expect(saveWork).toHaveBeenCalledExactlyOnceWith("a");
    expect(batch().busy).toBe("save");
    first.resolve();
    await saving;
    expect(saveWork.mock.calls).toEqual([["a"], ["b"], ["c"], ["d"]]);
    expect(batch().failure).toEqual({ kind: "save", ids: ["b", "d"] });
    saveWork.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("d still failed"));
    await batch().retry();
    expect(batch().failure).toEqual({ kind: "save", ids: ["d"] });
    await batch().retry();
    expect(saveWork.mock.calls).toEqual([["a"], ["b"], ["c"], ["d"], ["b"], ["d"], ["d"]]);
    expect(markWork).not.toHaveBeenCalled();
    expect(onMarksSettled).not.toHaveBeenCalled();
    expect(batch().failure).toBeNull();
  });

  it("ignores mark, save and retry calls while a package runs", async () => {
    const { batch, saveWork, markWork, onMarksSettled } = fixture();
    const gate = deferred();
    markWork.mockImplementationOnce(async () => { await gate.promise; return marks; });
    const marking = batch().mark([work("a")], "favorite");
    expect(batch().busy).toBe("mark");
    await batch().save(["b"]);
    await batch().mark([work("a")], "favorite");
    await batch().retry();
    expect(saveWork).not.toHaveBeenCalled();
    expect(markWork).toHaveBeenCalledExactlyOnceWith("a", { favorite: true });
    expect(batch().busy).toBe("mark");
    gate.resolve();
    await marking;
    expect(onMarksSettled).toHaveBeenCalledTimes(1);
    expect(batch().busy).toBeNull();
  });
});

it("keeps only unmarked items in a mixed selection and can clear a keep mark", async () => {
  const { batch, markWork } = fixture();
  const kept = { ...work("yes"), kept: true };
  await batch().mark([kept, work("new")], "kept");
  expect(markWork.mock.calls).toEqual([["new", { kept: true }]]);
  await batch().mark([kept], "kept");
  expect(markWork).toHaveBeenLastCalledWith("yes", { kept: false });
});
