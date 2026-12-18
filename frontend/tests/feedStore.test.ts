import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, followJob, nextWorkMarkGeneration, type ArtJobEvent, type Work } from "../src/lib/art";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { summaryOf, UNDO_MS } from "../src/components/create/feedLogic";
import { useFeed } from "../src/components/create/feedStore";
import { useFeedSearch } from "../src/components/create/search/feedSearch";
import { shownOf } from "../src/components/create/taskViews";

vi.mock("../src/lib/art", async (original) => {
  const actual = await original<typeof import("../src/lib/art")>();
  return {
    ...actual,
    art: { ...actual.art, create: vi.fn(), taskStop: vi.fn(), deleteWork: vi.fn(), work: vi.fn(), markWork: vi.fn() },
    followJob: vi.fn(),
  };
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
const readWorkMock = vi.mocked(art.work);
const markWorkMock = vi.mocked(art.markWork);

beforeEach(() => {
  vi.useFakeTimers();
  readWorkMock.mockReset();
  markWorkMock.mockReset();
  deleteWork.mockReset();
  deleteWork.mockResolvedValue({ deleted: "x" });
  useCreate.setState({ tasks: tasks(), activeTask: "t2", activeUnit: 0, held: null, mode: null, lineage: {}, marks: {}, viewing: null });
  useFeed.setState({ hidden: [], sent: [], notice: null, gone: [] });
});

describe("a new task while a saved work is on screen", () => {
  const recipe = { model: "m", prompt: "replacement", count: 2 };
  const answer = (id: string) => ({
    id, recipe,
    units: [{ job_id: `${id}-0`, index: 0, seed: 1 }, { job_id: `${id}-1`, index: 1, seed: 2 }],
  });
  const jobs = new Map<string, (event: ArtJobEvent) => void>();
  const send = (id: string, event: ArtJobEvent) => jobs.get(id)!(event);
  const shows = () => shownOf(useCreate.getState()).unit?.work;
  const done = (work: string): ArtJobEvent => ({ type: "done", result: { work, seed: 1, width: 512, height: 512 } });

  beforeEach(() => {
    jobs.clear();
    vi.mocked(art.create).mockReset();
    vi.mocked(art.taskStop).mockReset();
    vi.mocked(followJob).mockImplementation((id, on) => { jobs.set(id, on); return () => jobs.delete(id); });
  });

  it("keeps a saved result through a preview, a cell cancellation, and a failed batch, then follows a successful retry", async () => {
    vi.mocked(art.create).mockResolvedValueOnce(answer("b")).mockResolvedValueOnce(answer("retry"));
    const create = useCreate.getState();
    expect(await create.enqueue(recipe)).toBe(true);
    expect(shows()).toBe("w3");
    send("b-0", { type: "progress", preview: 1 });
    expect(shows()).toBe("w3");
    await create.stop("b", "b-0");
    expect(art.taskStop).toHaveBeenCalledExactlyOnceWith("b", "after_current");
    send("b-0", { type: "cancelled" });
    expect(useCreate.getState().tasks[0].units.map((cell) => cell.status)).toEqual(["cancelled", "queued"]);
    send("b-1", { type: "error", error: "out of memory" });
    expect(shows()).toBe("w3");
    expect(await create.enqueue(recipe)).toBe(true);
    send("retry-1", done("fresh"));
    expect(shows()).toBe("fresh");
    expect(useCreate.getState().activeUnit).toBe(1);
    expect(worksLeft()).toEqual([null, "fresh", null, null, "w1", "w2", "w3"]);
  });

  it("adds the task without moving the screen when the queue answers after a new selection", async () => {
    let release!: (value: ReturnType<typeof answer>) => void;
    vi.mocked(art.create).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const create = useCreate.getState();
    const queued = create.enqueue(recipe);
    create.select("t1", 1);
    create.select("t2");
    release(answer("late"));
    expect(await queued).toBe(true);
    send("late-0", done("background"));
    expect(shows()).toBe("w3");
    expect(worksLeft()).toContain("background");
  });

  it("does not move the screen when a replacement finishes after the person picks another saved cell", async () => {
    vi.mocked(art.create).mockResolvedValueOnce(answer("b"));
    const create = useCreate.getState();
    await create.enqueue(recipe);
    create.select("t1", 1);
    send("b-0", done("background"));
    expect(shows()).toBe("w2");
    expect(worksLeft()).toContain("background");
  });
});
afterEach(async () => {
  await useFeed.getState().flush();
  useFeedSearch.getState().closeSearch();
  vi.useRealTimers();
});

describe("feed search updates", () => {
  function seedSearch() {
    const { state } = useFeedSearch.getInitialState();
    useFeedSearch.setState({
      open: true, state: { ...state, words: "test" }, phase: "ready",
      found: ["w1", "w2"].map((id) => ({
        id, created_at: 1, width: 512, height: 512, prompt: "test", operation: "create",
        model: "m", seed: 42, parent: null, task: "t1", favorite: false, disliked: false,
      })),
    });
  }

  it("removes only a confirmed deletion from search results before releasing the hidden cards", async () => {
    seedSearch();
    deleteWork.mockImplementation(async (id) => {
      if (id === "w2") throw new ArtError("io_error", "", {});
      return { deleted: id };
    });
    useFeed.getState().removeWorks(["w1", "w2"]);
    await useFeed.getState().flush();
    expect(useFeedSearch.getState().found.map(({ id }) => id)).toEqual(["w2"]);
    expect(useFeed.getState().hidden).toEqual([]);
  });

  it("updates a found work from the server response to a batch mark", async () => {
    seedSearch();
    markWorkMock.mockResolvedValue({ favorite: true, disliked: false, kept: false });
    await useFeed.getState().markWorks(["w1"], "favorite");
    expect(markWorkMock).toHaveBeenCalledExactlyOnceWith("w1", { favorite: true });
    expect(useFeedSearch.getState().found.map(({ favorite }) => favorite)).toEqual([true, false]);
  });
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

const readWork = (id: string, parent: string | null) =>
  ({ id, operation: "refine", favorite: false, disliked: false, parent: parent ? { work: parent, relation: "refine" } : undefined }) as unknown as Work;

describe("lineage walk", () => {
  it("reads each missing parent once however many walks are asked for", async () => {
    const chain: Record<string, string | null> = { w9: "w8", w8: "w7", w7: null };
    readWorkMock.mockImplementation((id) => Promise.resolve(readWork(id, chain[id])));
    await Promise.all([useFeed.getState().ensureLineage("w9"), useFeed.getState().ensureLineage("w9"), useFeed.getState().ensureLineage("w9")]);
    expect(readWorkMock.mock.calls.map(([id]) => id)).toEqual(["w9", "w8", "w7"]);
    await useFeed.getState().ensureLineage("w9");
    expect(readWorkMock).toHaveBeenCalledTimes(3);
  });
});

describe("a read that comes back after the person moved on", () => {
  it("does not announce a failed read of the previous selection", async () => {
    readWorkMock.mockRejectedValueOnce(new Error("stale"));
    const asked = useFeed.getState().showWork("w9");
    useCreate.getState().select("t1", 1);
    expect(await asked).toBeNull();
    expect(useFeed.getState().notice).toBeNull();
  });

  it("does not move the screen back", async () => {
    let answer: (work: Work) => void = () => undefined;
    readWorkMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const asked = useFeed.getState().showWork("w9");
    useCreate.getState().select("t1", 1);
    answer({ ...readWork("w9", null), task: "tx", created_at: 1, width: 8, height: 8, prompt: "p", recipe: { model: "m" }, origin: { seed: 1 } } as unknown as Work);
    expect(await asked).toBeNull();
    expect(worksLeft()).not.toContain("w9");
    expect(useCreate.getState().activeTask).toBe("t1");
    expect(useCreate.getState().activeUnit).toBe(1);
  });
});

describe("opening a work the feed has not loaded", () => {
  it("keeps the newer mark and uses it for the next toggle after an old reconciliation", async () => {
    const original: Work = {
      id: "lazy-mark", task: "lazy-task", operation: "create", created_at: 1, width: 512, height: 512,
      prompt: "picture", file: "picture.png", recipe: { model: "mock" }, favorite: false, disliked: false,
      origin: { engine: "mock", engine_version: "1", model: "mock", family: "mock", place: "cpu", seed: 1, settings: {} },
      timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
    };
    const local = { favorite: true, disliked: false, kept: false };
    const newer = { favorite: false, disliked: true };
    const { knowMarks, mark } = useCreate.getState();
    const olderPage = nextWorkMarkGeneration();
    markWorkMock.mockResolvedValueOnce(local);
    await mark(original.id, "favorite");

    let finishReconciliation!: (work: Work) => void;
    readWorkMock.mockImplementationOnce(() => new Promise((resolve) => { finishReconciliation = resolve; }));
    knowMarks([summaryOf(original)], olderPage);
    expect(readWorkMock).toHaveBeenCalledExactlyOnceWith(original.id, true);
    expect(worksLeft()).not.toContain(original.id);

    readWorkMock.mockResolvedValueOnce({ ...original, ...newer });
    expect(await useFeed.getState().showWork(original.id)).toMatchObject({ id: original.task });
    expect(readWorkMock).toHaveBeenNthCalledWith(2, original.id);
    expect(useCreate.getState().marks[original.id]).toEqual(newer);

    finishReconciliation({ ...original, ...local });
    await vi.advanceTimersByTimeAsync(0);
    expect(useCreate.getState().marks[original.id]).toEqual(newer);

    markWorkMock.mockResolvedValueOnce({ favorite: false, disliked: false, kept: false });
    await mark(original.id, "disliked");
    expect(markWorkMock).toHaveBeenNthCalledWith(2, original.id, { disliked: false });
  });

  it("reports a missing work without adding it or learning its marks", async () => {
    const missing = "missing-work";
    readWorkMock.mockRejectedValueOnce(new ArtError("work_not_found", "work is missing", {}));

    expect(await useFeed.getState().showWork(missing)).toBeNull();
    expect(useFeed.getState().notice).toEqual({ words: { key: "create.feed.readFailed" }, detail: "work is missing" });
    expect(worksLeft()).not.toContain(missing);
    expect(useCreate.getState().marks[missing]).toBeUndefined();
  });
});

describe("the viewer on a deleted picture", () => {
  it("moves to the next picture of the task, then to none", () => {
    useCreate.setState({ viewing: "w1" });
    useFeed.getState().removeWorks(["w1"]);
    expect(useCreate.getState().viewing).toBe("w2");
    useFeed.getState().removeWorks(["w2"]);
    expect(useCreate.getState().viewing).toBeNull();
  });
});

describe("saving a picture", () => {
  it("saves the chosen export bytes under their real extension and revokes the temporary URL", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(new Blob(["encoded"], { type: "image/jxl" })));
    vi.stubGlobal("fetch", fetch);
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.isConnected).toBe(true);
      clicked.push(this.download);
    });
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    localStorage.setItem("art.export.format", "jxl");
    try {
      await useFeed.getState().saveWorks(["w1"]);
      expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/works\/w1\/file\?format=jxl$/));
      expect(clicked).toEqual(["w1.jxl"]);
      expect(document.querySelector("a[download]")).toBeNull();
      await vi.advanceTimersByTimeAsync(10000);
      expect(revoke).toHaveBeenCalledOnce();
    } finally {
      localStorage.removeItem("art.export.format");
      click.mockRestore();
      revoke.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it("says so when the service sends something that is not a picture", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Blob(["x"], { type: "text/html" }))));
    await useFeed.getState().saveWorks(["w1"]);
    expect(useFeed.getState().notice?.words).toEqual({ key: "create.feed.downloadFailed" });
    vi.unstubAllGlobals();
  });
});
