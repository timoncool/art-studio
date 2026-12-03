import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { menuFacts, runKeyItem, runMenuItem } from "../src/components/create/pictureActions";
import { useFeedSearch } from "../src/components/create/search/feedSearch";
import type { WorkSummary } from "../src/lib/art";

const found: WorkSummary = {
  id: "result:id", prompt: "Matching prompt", model: "m", operation: "create",
  seed: 42, width: 256, height: 768, created_at: 0, parent: null, task: "task", favorite: false, disliked: false,
};

function unit(work: string | null, status: UnitView["status"], index = 0): UnitView {
  return {
    jobId: null, index, seed: 73, status, position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
    work, size: { width: 512, height: 640 }, error: null, refusal: {},
  };
}

const task: TaskView = { id: "task", prompt: "Task prompt", model: "m", operation: "create", units: [unit(found.id, "done")] };
const showWork = vi.fn<(id: string) => Promise<TaskView | null>>();

beforeEach(() => {
  showWork.mockReset().mockResolvedValue(task);
  useFeed.setState({ showWork, hidden: [], notice: null });
  useCreate.setState({ tasks: [], prompt: "", seed: "", exactSize: null, viewing: "old-id", viewingCompare: true });
  const initial = useFeedSearch.getInitialState();
  useFeedSearch.setState({ ...initial, open: true, found: [found], state: { ...initial.state, words: "matching" } });
});

afterEach(() => {
  useCreate.setState(useCreate.getInitialState());
  useFeed.setState(useFeed.getInitialState());
  useFeedSearch.setState(useFeedSearch.getInitialState());
});

describe("actions of works found by Create search", () => {
  it("uses the exact result and clears the existing Create viewer before switching", () => {
    const open = vi.fn(useFeedSearch.getState().view);
    useFeedSearch.setState({ view: (id) => {
      expect(useCreate.getState()).toMatchObject({ viewing: null, viewingCompare: false });
      open(id);
    } });
    useCreate.setState({ tasks: [task] });
    runKeyItem("open", found.id);
    expect(open).toHaveBeenCalledExactlyOnceWith(found.id);
    expect(useFeedSearch.getState().viewing).toBe(found.id);
    expect(showWork).not.toHaveBeenCalled();
  });

  it("uses the matching prompt, seed and dimensions instead of a historical task's values", () => {
    useCreate.setState({ tasks: [task] });
    expect(menuFacts(found.id)).toMatchObject({ fromWords: true, sizeKnown: true });
    runMenuItem("promptOnly", found.id);
    runMenuItem("seed", found.id);
    runMenuItem("size", found.id);
    expect(useCreate.getState()).toMatchObject({
      prompt: found.prompt, seed: String(found.seed), exactSize: { width: found.width, height: found.height },
    });
    useFeedSearch.setState({ found: [{ ...found, operation: "upscale", width: 0 }] });
    expect(menuFacts(found.id)).toMatchObject({ fromWords: false, sizeKnown: false });
  });

  it("retains task behavior when a live task already represents the work", async () => {
    useCreate.setState({ tasks: [{ ...task, units: [...task.units, unit(null, "running", 1)] }] });
    runMenuItem("promptOnly", found.id);
    runMenuItem("seed", found.id);
    runMenuItem("size", found.id);
    runMenuItem("open", found.id);
    await Promise.resolve();
    expect(useCreate.getState()).toMatchObject({ prompt: task.prompt, seed: "73", exactSize: { width: 512, height: 640 }, viewing: found.id });
    expect(showWork).toHaveBeenCalledExactlyOnceWith(found.id);
    expect(useFeedSearch.getState().viewing).toBeNull();
  });

  it("keeps the old route after clearing filters or closing the search, and does not open hidden works", async () => {
    const search = useFeedSearch.getState();
    useFeedSearch.setState({ state: { ...search.state, words: "" } });
    runMenuItem("open", found.id);
    await Promise.resolve();
    expect(showWork).toHaveBeenCalledExactlyOnceWith(found.id);
    expect(useFeedSearch.getState().viewing).toBeNull();
    showWork.mockClear();

    useFeedSearch.setState({ ...search, open: false });
    runMenuItem("open", found.id);
    await Promise.resolve();
    expect(showWork).toHaveBeenCalledExactlyOnceWith(found.id);
    showWork.mockClear();

    useFeedSearch.setState({ open: true });
    useFeed.setState({ hidden: [found.id] });
    expect(menuFacts(found.id)).toMatchObject({ fromWords: false, sizeKnown: false });
    runMenuItem("open", found.id);
    expect(showWork).not.toHaveBeenCalled();
    expect(useFeedSearch.getState().viewing).toBeNull();
  });

  it("does not reopen a previous task viewer after its slow request completes", async () => {
    let complete!: (value: TaskView) => void;
    showWork.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    runMenuItem("open", "separate-work");
    runMenuItem("open", found.id);
    complete(task);
    await Promise.resolve();
    expect(useCreate.getState().viewing).toBeNull();
    expect(useFeedSearch.getState().viewing).toBe(found.id);
  });
});
