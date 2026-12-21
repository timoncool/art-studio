import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, type ModelCard, type QueueState, type QueueTask, type QueueUnit, type Recipe, type ZoneBoundarySettings } from "../src/lib/art";
import * as sfx from "../src/lib/sfx";
import { useStore } from "../src/store";
import {
  actionsOf, activeCount, countsOf, endedBetween, livingUndo, movable, paceWorks, phaseKey, placeFor, rowsOf, runningLine, secondsLeft, statusesOf, stopAllLosses, UNDO_MS, waitingLeft,
} from "../src/components/queue/queueLogic";
import { stopFollowing, useQueue } from "../src/components/queue/queueStore";
import { useCreate } from "../src/components/create/createStore";
import { setCurrentProjectId } from "../src/components/projects/current";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (problem: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const model = {
  id: "m1", name: "m1", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
} as ModelCard;
const recipe = (change: Partial<Recipe> = {}): Recipe => ({ model: "m1", prompt: "a lake", ...change });
const unit = (index: number, status: QueueUnit["status"], change: Partial<QueueUnit> = {}): QueueUnit => ({ index, seed: index, job_id: `j${index}`, status, work: null, error: null, ...change });
const task = (id: string, status: QueueTask["status"], units: QueueUnit[], change: Partial<QueueTask> = {}): QueueTask => ({
  id, status, count: units.length, units, created_at: 100, recipe: recipe(), ...change,
});
const waiting = (id: string, positions: number[]) => task(id, "queued", positions.map((position, index) => unit(index, "queued", { job_id: `${id}-${index}`, position })));
const ids = (tasks: QueueTask[]) => rowsOf(tasks).map((row) => row.id);

describe("the rows of the queue", () => {
  it("takes every state of the service as a row state", () => {
    const rows = rowsOf([
      task("run", "running", [unit(0, "running", { stage: "sampling", eta_s: 12 }), unit(1, "queued", { position: 1 })], { count: 2 }),
      waiting("wait", [2]),
      task("gone", "removed", [unit(0, "removed")]),
      task("cut", "interrupted", [unit(0, "done", { work: "w1" }), unit(1, "interrupted")], { count: 2 }),
      task("done", "done", [unit(0, "done", { work: "w2" })]),
      task("bad", "failed", [unit(0, "error", { error: "engine_stalled", error_text: "No answer" })]),
      task("stop", "cancelled", [unit(0, "cancelled")]),
      { id: "broken", status: "broken", count: 0, units: [], code: "task_broken", error_text: "Cannot read" },
    ]);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.state]))).toEqual({
      run: "running", wait: "waiting", gone: "removed", cut: "interrupted", done: "done", bad: "failed", stop: "cancelled", broken: "broken",
    });
    expect(rows.find((row) => row.id === "bad")?.problem).toEqual({ code: "engine_stalled", text: "No answer" });
    expect(rows.find((row) => row.id === "broken")?.problem).toEqual({ code: "task_broken", text: "Cannot read" });
  });

  it("puts what is made first, then the waiting in the queue's order, then what needs a decision, then what is over, newest first", () => {
    const tasks = [
      task("old", "done", [unit(0, "done")], { created_at: 10 }),
      waiting("second", [3]),
      task("new", "done", [unit(0, "done")], { created_at: 50 }),
      waiting("first", [1]),
      task("cut", "interrupted", [unit(0, "interrupted")]),
      task("run", "running", [unit(0, "running")]),
    ];
    expect(ids(tasks)).toEqual(["run", "first", "second", "cut", "new", "old"]);
    expect(rowsOf(tasks).filter((row) => row.state === "waiting").map((row) => row.place)).toEqual([1, 2]);
  });

  it("counts the pictures of a batch: made, failed and waiting", () => {
    const [row] = rowsOf([task("b", "running", [unit(0, "done"), unit(1, "error"), unit(2, "running"), unit(3, "queued", { position: 1 })])]);
    expect([row.count, row.made, row.failed, row.waiting]).toEqual([4, 1, 1, 1]);
  });

  it("says a stop is on its way from the service's word or from the window's own ask", () => {
    const running = task("r", "running", [unit(0, "running")]);
    expect(rowsOf([running], { r: "after_current" })[0].stopping).toBe("after_current");
    expect(rowsOf([{ ...running, stopping: true }])[0].stopping).toBe("now");
    expect(rowsOf([task("d", "done", [unit(0, "done")])], { d: "now" })[0].stopping).toBeNull();
  });
});

describe("the counter", () => {
  it("only enables unconfirmed clearing for fully successful tasks", () => {
    const rows = rowsOf([
      task("fail", "failed", [unit(0, "done"), unit(1, "error")]),
      task("cancel", "cancelled", [unit(0, "cancelled")]),
    ]);
    expect(countsOf(rows)).toMatchObject({ finished: 0, errors: 2, clearable: 2 });
  });

  it("counts the tasks made and waiting, and the ones that need a decision apart", () => {
    const counts = countsOf(rowsOf([
      task("r", "running", [unit(0, "running")]), waiting("a", [1]), waiting("b", [2]),
      task("cut", "interrupted", [unit(0, "interrupted")]), task("done", "done", [unit(0, "done")]), task("gone", "removed", [unit(0, "removed")]),
    ]));
    expect(counts).toEqual({ running: 1, waiting: 2, interrupted: 1, removed: 1, finished: 1, errors: 1, clearable: 2 });
    expect(activeCount(counts)).toBe(3);
  });
});

describe("the order", () => {
  const line = [waiting("a", [0, 1]), waiting("b", [2]), waiting("c", [3, 4, 5])];

  it("lists the waiting tasks by the place of their first picture", () => {
    expect(movable([line[2], line[0], line[1]]).map((one) => one.id)).toEqual(["a", "b", "c"]);
  });

  it("turns a place among tasks into the number of pictures that stand before it", () => {
    expect(placeFor(line, "c", 0)).toBe(0);
    expect(placeFor(line, "c", 1)).toBe(2);
    expect(placeFor(line, "a", 1)).toBe(1);
    expect(placeFor(line, "a", 2)).toBe(4);
    expect(placeFor(line, "b", 2)).toBe(5);
  });

  it("does nothing for the place the task already holds and keeps a place inside the line", () => {
    expect(placeFor(line, "b", 1)).toBeNull();
    expect(placeFor(line, "a", 0)).toBeNull();
    expect(placeFor(line, "a", 9)).toBe(4);
    expect(placeFor(line, "a", -3)).toBeNull();
    expect(placeFor(line, "nobody", 0)).toBeNull();
  });

  it("never puts a task inside the pictures of the task in hand", () => {
    const tasks = [task("run", "running", [unit(0, "running"), unit(1, "queued", { position: 1 }), unit(2, "queued", { position: 2 })]), waiting("a", [3]), waiting("b", [4])];
    // the snapshot's position counts the picture in hand, so the pictures that wait stand at 1 and 2 behind it
    expect(placeFor(tasks, "b", 0, true)).toBe(2);
    expect(placeFor(tasks, "a", 1, true)).toBe(3);
  });

  it("counts a waiting job that is no task of the list, so the place is right with such a job in the queue", () => {
    const withForeignJob = [waiting("a", [0]), waiting("b", [2]), waiting("c", [3])];
    expect(placeFor(withForeignJob, "c", 1)).toBe(1);
    expect(placeFor(withForeignJob, "a", 2)).toBe(3);
  });

  it("leaves a task that was taken out of the queue where it is", () => {
    expect(placeFor([...line, task("gone", "removed", [unit(0, "removed")])], "gone", 0)).toBeNull();
  });
});

describe("what a row offers", () => {
  const offered = (t: QueueTask, others = 3) => actionsOf(rowsOf([t])[0], others);

  it("offers two stops while a picture is made and one after the first is asked", () => {
    const running = task("r", "running", [unit(0, "running")]);
    expect(offered(running)).toEqual(["stopAfter", "stopNow"]);
    expect(actionsOf(rowsOf([running], { r: "after_current" })[0], 0)).toEqual(["stopNow"]);
    expect(actionsOf(rowsOf([{ ...running, stopping: true }])[0], 0)).toEqual([]);
  });

  it("offers order moves to a waiting task only where they lead somewhere", () => {
    const rows = rowsOf([waiting("a", [1]), waiting("b", [2]), waiting("c", [3])]);
    expect(actionsOf(rows[0], 3)).toEqual(["cancel", "down", "remove"]);
    expect(actionsOf(rows[1], 3)).toEqual(["cancel", "up", "top", "down", "remove"]);
    expect(actionsOf(rows[2], 3)).toEqual(["cancel", "up", "top", "remove"]);
  });

  it("offers Continue and Discard to what a restart interrupted, and only Discard to a record that cannot be read", () => {
    expect(offered(task("cut", "interrupted", [unit(0, "interrupted")]))).toEqual(["continue", "discard"]);
    expect(actionsOf(rowsOf([{ id: "x", status: "broken", count: 0, units: [] }])[0], 0)).toEqual(["discard"]);
  });

  it("offers Repeat and Duplicate for the supported recipes", () => {
    const of = (operation: NonNullable<Recipe["operation"]>) => offered(task("o", "done", [unit(0, "done")], { recipe: recipe({ operation }) }));
    for (const operation of ["create", "refine", "upscale", "extend", "fill", "edit"] as const) expect(of(operation)).toEqual(["repeat", "duplicate"]);
  });

  it("offers Put back to a removed task and repeat and duplicate to a finished one", () => {
    expect(offered(task("g", "removed", [unit(0, "removed")]))).toEqual(["restore", "cancel"]);
    expect(offered(task("d", "done", [unit(0, "done", { work: "w" })]))).toEqual(["repeat", "duplicate", "open"]);
    expect(offered(task("f", "failed", [unit(0, "error")]))).toEqual(["editFailure"]);
  });

  it("keeps Open the result alongside duplication for a finished fill", () => {
    expect(offered(task("u", "done", [unit(0, "done", { work: "w" })], { recipe: recipe({ operation: "fill" }) }))).toEqual(["repeat", "duplicate", "open"]);
  });
});

describe("the line of a task being made", () => {
  const running = rowsOf([task("r", "running", [unit(0, "done"), unit(1, "running", { job_id: "jr", stage: "sampling", eta_s: 30 })], { count: 4 })])[0];
  const live = { jobId: "jr", stage: "sampling", step: 6, steps: 9, eta: 12, etaAt: 1000, stageAt: 1000 };

  it("names the picture, the step and the rounded time left, counted down from the moment the service said it", () => {
    expect(runningLine(running, live, 1000).map((part) => part.key)).toEqual(["create.launch.pictureOf", "create.launch.stepOfLong", "create.launch.leftSeconds"]);
    expect(secondsLeft(running, live, 1000)).toBe(12);
    expect(secondsLeft(running, live, 6000)).toBe(7);
  });

  it("shows no estimate once it is outlived, so no countdown stands still", () => {
    expect(secondsLeft(running, live, 14000)).toBeNull();
    expect(runningLine(running, live, 14000).map((part) => part.key)).not.toContain("create.launch.leftSeconds");
  });

  it("names the phase from the first moment, also before any step", () => {
    const early = rowsOf([task("r", "running", [unit(0, "running")])])[0];
    expect(runningLine(early, null, 0).map((part) => part.key)).toEqual(["queue.phase.starting"]);
    expect(phaseKey("starting_engine")).toBe("queue.phase.starting_engine");
    expect(phaseKey("waiting_card")).toBe("queue.phase.waiting_card");
    expect(phaseKey("something_new")).toBe("queue.phase.working");
  });

  it("takes the service's count for a picture the stream has not reached", () => {
    expect(secondsLeft(running, null, 5)).toBe(30);
    expect(secondsLeft(running, { ...live, jobId: "other" }, 5)).toBe(30);
  });
});

describe("the end of a task", () => {
  it("names a task that ended well or badly since the last look, not a stop and not the first look", () => {
    const before = statusesOf([task("a", "running", [unit(0, "running")]), task("b", "queued", [unit(0, "queued")]), task("c", "running", [unit(0, "running")]), task("old", "done", [unit(0, "done")])]);
    const now = [task("a", "done", [unit(0, "done")]), task("b", "failed", [unit(0, "error")]), task("c", "cancelled", [unit(0, "cancelled")]), task("old", "done", [unit(0, "done")])];
    expect(endedBetween(before, now)).toEqual([{ id: "a", outcome: "done" }, { id: "b", outcome: "failed" }]);
    expect(endedBetween(null, now)).toEqual([]);
    expect(endedBetween(statusesOf(now), now)).toEqual([]);
  });
});

describe("the undo of a removal", () => {
  it("lasts at least six seconds", () => {
    expect(UNDO_MS).toBeGreaterThanOrEqual(6000);
    const list = [{ task: "a", until: 1000 }, { task: "b", until: 9000 }];
    expect(livingUndo(list, 500).map((one) => one.task)).toEqual(["a", "b"]);
    expect(livingUndo(list, 1000).map((one) => one.task)).toEqual(["b"]);
    expect(livingUndo(list, 9000)).toEqual([]);
  });
});

describe("the orders of the window", () => {
  const answer = (tasks: QueueTask[]) => ({ tasks, queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 } });
  let calls: [string, ...unknown[]][];

  beforeEach(() => {
    calls = [];
    vi.stubGlobal("EventSource", class { onmessage = null; close() {} });
    useQueue.setState({ tasks: [], asked: {}, undo: [], selected: null, problem: null, loaded: false, live: null, paces: {}, confirm: null, editingDuplicate: null, duplicateDrafts: new Map() });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    const note = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return Promise.resolve({} as never); };
    vi.spyOn(art, "taskMove").mockImplementation(note("move"));
    vi.spyOn(art, "taskRemove").mockImplementation(note("remove"));
    vi.spyOn(art, "taskRestore").mockImplementation(note("restore"));
    vi.spyOn(art, "taskContinue").mockImplementation(note("continue"));
    vi.spyOn(art, "taskDiscard").mockImplementation(note("discard"));
    vi.spyOn(art, "taskStop").mockImplementation(note("stop"));
    vi.spyOn(art, "queuePause").mockImplementation(note("pause"));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const given = async (tasks: QueueTask[]) => {
    vi.spyOn(art, "queueTasks").mockResolvedValue(answer(tasks));
    await useQueue.getState().load();
  };

  it.each([
    ["repeat", "taskRepeat"], ["retry", "taskRetry"], ["resumeTask", "taskContinue"],
  ] as const)("deduplicates %s only until the POST has been accepted", async (action, api) => {
    await given([]);
    const accepted = deferred<never>();
    const read = deferred<ReturnType<typeof answer>>();
    vi.mocked(art.queueTasks).mockReturnValueOnce(read.promise);
    const post = vi.spyOn(art, api).mockClear().mockReturnValueOnce(accepted.promise).mockResolvedValue({} as never);
    const first = useQueue.getState()[action]("source");
    expect(useQueue.getState().dispatches.get("source")?.pending).toBe(true);
    await useQueue.getState()[action]("source");
    expect(post).toHaveBeenCalledOnce();
    accepted.resolve({} as never);
    await vi.waitFor(() => expect(useQueue.getState().dispatches.get("source")?.pending).toBe(false));
    await useQueue.getState()[action]("source");
    expect(post).toHaveBeenCalledTimes(2);
    read.resolve(answer([]));
    await first;
  });

  it("keeps a retry refusal when the queue recovers from an earlier read failure", async () => {
    const failed = task("f", "failed", [unit(0, "error")]);
    vi.spyOn(art, "queueTasks").mockResolvedValue(answer([failed]))
      .mockRejectedValueOnce(new Error("Queue unavailable"));
    vi.spyOn(art, "taskRetry").mockRejectedValue(new ArtError("queue_refused", "The retry was refused.", {}));
    await useQueue.getState().load();
    expect(useQueue.getState().problem).toMatchObject({ kind: "unreachable" });

    await useQueue.getState().retry("f");

    expect(useQueue.getState().tasks).toEqual([failed]);
    expect(useQueue.getState().dispatches.has("f")).toBe(false);
    expect(useQueue.getState().problem).toMatchObject({ kind: "refused", code: "queue_refused" });
  });

  it.each(["succeeds", "fails"])("keeps a clear-finished refusal when an earlier retry %s", async (outcome) => {
    const failed = task("f", "failed", [unit(0, "error")]);
    const refreshed = waiting("other", [1]);
    let releaseRetry = () => {};
    const retryPending = new Promise<void>((resolve) => { releaseRetry = resolve; });
    vi.spyOn(art, "taskRetry").mockImplementation(async () => {
      await retryPending;
      if (outcome === "fails") throw new ArtError("retry_refused", "The retry was refused.", {});
      return waiting("f", [1]);
    });
    vi.spyOn(art, "queueClearFinished").mockRejectedValue(new ArtError("clear_refused", "Clearing history was refused.", {}));
    const list = vi.spyOn(art, "queueTasks")
      .mockResolvedValueOnce(answer([failed]))
      .mockResolvedValueOnce(answer([refreshed]));

    const retry = useQueue.getState().retry("f");
    await useQueue.getState().clearFinished();
    expect(useQueue.getState().problem).toMatchObject({ code: "clear_refused" });

    releaseRetry();
    await retry;

    expect(list).toHaveBeenCalledTimes(2);
    expect(useQueue.getState().tasks).toEqual([refreshed]);
    expect(useQueue.getState().problem).toMatchObject({ code: "clear_refused" });
  });

  it("explains a cloud refusal without local disk advice or untrusted provider text", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    await given([task("cloud", "failed", [unit(0, "error", {
      error: "engine_failed", error_text: "cloud_provider_failed: openrouter (HTTP 402). PRIVATE",
    })])]);
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(QueueView)));
      const text = host.querySelector(".qu-problem")?.textContent;
      expect(text).toContain("OpenRouter · HTTP 402");
      expect(text).toContain("balance");
      expect(text).not.toMatch(/disk|PRIVATE|engine_failed/);
    } finally {
      act(() => root.unmount());
    }
  });

  it("shows measured loading speed only during loading and replaces the spinner with a known countdown", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const sources: Source[] = [];
    class Source {
      onmessage?: (event: MessageEvent) => void;
      constructor() { sources.push(this); }
      close() {}
    }
    vi.stubGlobal("EventSource", Source);
    await given([task("active", "running", [unit(0, "running", { job_id: "measured-job", stage: "loading" })])]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const line = () => host.querySelector(".qu-line")?.textContent;
    const send = (event: object) => act(() => sources[0].onmessage!(new MessageEvent("message", { data: JSON.stringify(event) })));
    try {
      act(() => root.render(createElement(QueueView)));
      expect(line()).not.toContain("MB/s");
      expect(host.querySelector('[role="timer"]')).toBeNull();
      send({ type: "progress", stage: "loading", asset_read_bytes: 2_000_000, asset_read_bps: 2_000_000 });
      expect(line()).toContain("2 MB/s");
      send({ type: "progress", stage: "sampling", step: 2, steps: 20, eta_s: 12 });
      expect(line()).not.toContain("MB/s");
      expect(host.querySelector('[role="timer"]')?.textContent).toBe("~12 s left");
      expect(host.querySelector(".qu-ico .animate-spin")).toBeNull();
      send({ type: "progress", stage: "sampling", step: 3, steps: 20, eta_s: 3_780 });
      expect(host.querySelector('[role="timer"]')?.textContent).toBe("~1 h 3 min left");
      send({ type: "error", error: "Engine process exited", details: { code: "engine_process_exited" } });
      expect(host.querySelector('[role="timer"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      stopFollowing();
      host.remove();
    }
  });

  it("opens a lazy queue stack, copies the selected work and opens its exact picture without submitting", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const work = vi.spyOn(art, "work").mockImplementation(async id => ({
      id, created_at: 1, file: id + ".png", operation: "create", favorite: false, disliked: false,
      prompt: "actual " + id, width: 1440, height: 1088, recipe: recipe({ prompt: "actual " + id }),
      origin: { model: "m1", family: "m1", engine: "sdcpp", engine_version: "1", place: "local", seed: id === "resultB" ? 42 : 0, settings: { steps: 12, quant: "Q8_0" } },
      timings: { load_ms: 2, steps_ms: 3000, decode_ms: 50 },
    }));
    const originalOpen = useQueue.getState().open;
    const open = vi.fn<typeof originalOpen>().mockResolvedValue(undefined);
    useQueue.setState({ open });
    await given([task("stack", "done", [unit(0, "done", { work: "resultA", works: ["resultA", "resultB"], seeds: [0, 42] })])]);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(QueueView)));
      const thumb = host.querySelector<HTMLButtonElement>(".qu-thumb")!;
      expect(host.querySelector(".qu-row > .qu-ico")).toBeNull();
      expect(host.querySelector(".qu-row.done .qu-line > .qu-ico")).not.toBeNull();
      expect(thumb.textContent).toBe("2");
      expect(thumb.querySelector("img")?.getAttribute("src")).toBe(art.thumbUrl("resultA", 192));
      expect(thumb.querySelector("img")?.getAttribute("loading")).toBe("lazy");
      expect(work).not.toHaveBeenCalled();
      act(() => thumb.focus());
      expect(document.querySelector(".qu-peek")?.getAttribute("src")).toBe(art.thumbUrl("resultA", 384));
      act(() => thumb.blur());
      expect(document.querySelector(".qu-peek")).toBeNull();
      const title = host.querySelector<HTMLElement>(".qu-title")!;
      expect(title.querySelector("b")).toBeNull();
      expect(title.textContent).toBe(title.title);
      await act(async () => title.click());
      expect(host.querySelector(".qu-facts dd")?.textContent).toBeTruthy();
      const details = host.querySelector<HTMLButtonElement>(".qu-acts [aria-expanded]")!;
      expect(details.getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector(".qu-extra")?.textContent).toContain("actual resultA");
      const buttons = () => [...host.querySelectorAll<HTMLButtonElement>(".qu-copy button")];
      await act(async () => buttons()[1].click());
      expect(writeText).toHaveBeenCalledWith("0");
      await act(async () => host.querySelectorAll<HTMLButtonElement>(".qu-pictures [aria-pressed]")[1].click());
      expect(host.querySelector(".qu-extra")?.textContent).toContain("1440 × 1088");
      expect(host.querySelector(".qu-extra")?.textContent).toContain("Q8_0");
      for (const button of buttons()) await act(async () => button.click());
      expect(writeText).toHaveBeenCalledWith("actual resultB");
      expect(writeText).toHaveBeenCalledWith("42");
      expect(JSON.parse(writeText.mock.calls.at(-1)![0])).toMatchObject({ seed: 42, settings: { steps: 12 } });
      await act(async () => host.querySelectorAll<HTMLButtonElement>(".qu-pictures .qu-thumb")[1].click());
      expect(open).toHaveBeenCalledWith("stack", "resultB");
      expect(calls).toEqual([]);
      expect(details.getAttribute("aria-expanded")).toBe("true");
      act(() => details.click());
      expect(host.querySelector(".qu-extra")).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
      useQueue.setState({ open: originalOpen });
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("never reveals a protected thumbnail on focus or after a deleted result fails", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { ResultThumb } = await import("../src/components/queue/QueueResults");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(art, "work").mockResolvedValue({ id: "private", detector: { nsfw: { medium: 0.5, explicit: 0.2 } } } as Awaited<ReturnType<typeof art.work>>);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(ResultThumb, { task: "private", picture: { id: "private", index: 1 }, blur: true })));
      const thumb = host.querySelector("button")!;
      const image = host.querySelector("img")!;
      expect(thumb.getAttribute("data-blurred")).toBe("true");
      await act(async () => { image.dispatchEvent(new Event("load")); });
      act(() => thumb.focus());
      expect(thumb.getAttribute("data-blurred")).toBe("true");
      expect(document.querySelector(".qu-peek")).toBeNull();
      act(() => { image.dispatchEvent(new Event("error")); });
      expect(thumb.disabled).toBe(true);
      expect(host.querySelector("img")).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("sends an arrow or a drop as a number of pictures", async () => {
    await given([waiting("a", [0, 1]), waiting("b", [2]), waiting("c", [3])]);
    await useQueue.getState().move("c", 1);
    await useQueue.getState().move("a", 2);
    await useQueue.getState().top("b");
    expect(calls).toEqual([["move", "c", 2], ["move", "a", 2], ["move", "b", "top"]]);
  });

  it("sends nothing for a drop where the task already stands", async () => {
    await given([waiting("a", [1]), waiting("b", [2])]);
    await useQueue.getState().move("b", 1);
    expect(calls).toEqual([]);
  });

  it("keeps a removal to undo and takes it off the list when it is put back", async () => {
    await given([waiting("a", [1]), waiting("b", [2])]);
    await useQueue.getState().remove("a");
    expect(calls).toEqual([["remove", "a"]]);
    expect(useQueue.getState().undo.map((one) => one.task)).toEqual(["a"]);
    expect(useQueue.getState().undo[0].until - Date.now()).toBeGreaterThan(6000);
    await useQueue.getState().restore("a");
    expect(calls[1]).toEqual(["restore", "a"]);
    expect(useQueue.getState().undo).toEqual([]);
  });

  it("does not keep an undo for a removal the service refused", async () => {
    await given([waiting("a", [1])]);
    vi.spyOn(art, "taskRemove").mockRejectedValue(new ArtError("not_waiting", "not waiting", {}));
    await useQueue.getState().remove("a");
    expect(useQueue.getState().undo).toEqual([]);
    expect(useQueue.getState().problem).toEqual({ kind: "refused", code: "not_waiting", text: "not waiting" });
  });

  it("continues or discards what a restart interrupted", async () => {
    await given([task("cut", "interrupted", [unit(0, "interrupted")])]);
    await useQueue.getState().resumeTask("cut");
    await useQueue.getState().discard("cut");
    expect(calls).toEqual([["continue", "cut"], ["discard", "cut"]]);
  });

  it.each(["the task ends", "another job starts for the task"])("remembers a stop after the current picture until %s", async (until) => {
    await given([task("r", "running", [unit(0, "running")])]);
    await useQueue.getState().stop("r", "after_current");
    expect(calls).toEqual([["stop", "r", "after_current"]]);
    expect(useQueue.getState().asked).toEqual({ r: "after_current" });
    await given([until === "the task ends"
      ? task("r", "done", [unit(0, "done")])
      : task("r", "running", [unit(0, "running", { job_id: "next-job" })])]);
    expect(useQueue.getState().asked).toEqual({});
  });

  it.each([
    ["queuePause", true],
    ["queueResume", false],
  ] as const)("reconciles a late %s across projects without clearing the newer retry refusal", async (api, paused) => {
    const old = { ...task("a", "running", [unit(0, "running", { job_id: "old-job" })]), project: "p1" };
    const next = { ...task("b", "running", [unit(0, "running", { job_id: "new-job" })]), project: "p2" };
    const failed = { ...task("f", "failed", [unit(0, "error")]), project: "p2" };
    const snapshot = (tasks: QueueTask[], isPaused: boolean) => {
      const response = answer(tasks);
      return { ...response, queue: { ...response.queue, paused: isPaused } };
    };
    const before = snapshot([old, failed], !paused);
    const switched = snapshot([next, failed], !paused);
    const after = snapshot([next, failed], paused);
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue(before);
    const controlResponse = deferred<typeof after.queue>();
    const controlApi = vi.spyOn(art, api).mockReturnValue(controlResponse.promise);
    const retryResponse = deferred<QueueTask>();
    const retryApi = vi.spyOn(art, "taskRetry").mockReturnValue(retryResponse.promise);

    setCurrentProjectId("p1");
    try {
      const queue = useQueue.getState();
      await queue.load();
      await queue.stop("a", "after_current");
      expect(useQueue.getState().asked).toEqual({ a: "after_current" });

      const control = paused ? queue.pause() : queue.resume();
      expect(controlApi.mock.calls).toEqual([[]]);
      expect(read).toHaveBeenCalledTimes(2);

      setCurrentProjectId("p2");
      read.mockResolvedValue(switched);
      await queue.load();
      await queue.stop("b", "after_current");
      const retry = queue.retry("f");
      expect(retryApi).toHaveBeenCalledExactlyOnceWith("f");
      expect(useQueue.getState().asked).toEqual({ b: "after_current" });

      retryResponse.reject(new ArtError("retry_refused", "The retry was refused.", {}));
      await retry;
      expect(useQueue.getState().problem).toMatchObject({ code: "retry_refused" });
      expect(useQueue.getState().queue?.paused).toBe(!paused);

      read.mockResolvedValue(after);
      controlResponse.resolve(snapshot([old], paused).queue);
      await control;
      expect(read).toHaveBeenCalledTimes(6);
      expect(useQueue.getState()).toMatchObject({
        tasks: [next, failed],
        queue: { paused },
        problem: { code: "retry_refused" },
      });
      expect(useQueue.getState().asked).toEqual({ b: "after_current" });
    } finally {
      stopFollowing();
      setCurrentProjectId(null);
    }
  });

  it("keeps the replacement job's progress and stop marker through late cancel and reorder replies", async () => {
    const old = task("a", "queued", [unit(0, "queued", { job_id: "old-job", position: 1 })]);
    const replacement = task("a", "running", [unit(0, "running", { job_id: "new-job" })]);
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue(answer([old]));
    const cancellation = deferred<QueueTask>();
    const reorder = deferred<QueueTask>();
    const stopped = vi.spyOn(art, "taskStop").mockReturnValueOnce(cancellation.promise);
    const moved = vi.spyOn(art, "taskMove").mockReturnValueOnce(reorder.promise);
    let stream: EventSource | undefined;
    vi.stubGlobal("EventSource", class {
      onmessage: EventSource["onmessage"] = null;
      readonly url: string;
      constructor(url: string) {
        this.url = url;
        stream = this as unknown as EventSource;
      }
      close() {}
    });
    try {
      const queue = useQueue.getState();
      await queue.load();
      const cancelled = queue.cancel("a");
      const reordered = queue.top("a");
      expect(stopped).toHaveBeenCalledWith("a", "after_current");
      expect(moved).toHaveBeenCalledExactlyOnceWith("a", "top");

      read.mockResolvedValue(answer([replacement]));
      await queue.load();
      await queue.stop("a", "after_current");
      expect(stream?.url).toMatch(/\/jobs\/new-job\/events$/);
      stream?.onmessage?.call(stream, new MessageEvent("message", {
        data: JSON.stringify({ type: "progress", stage: "sampling", step: 2, steps: 20, eta_s: 12 }),
      }));
      const progress = useQueue.getState().live;
      expect(progress).toMatchObject({ jobId: "new-job", step: 2, eta: 12 });
      const checkReplacement = () => {
        expect(useQueue.getState().tasks).toEqual([replacement]);
        expect(useQueue.getState().live).toBe(progress);
        expect(useQueue.getState().asked).toEqual({ a: "after_current" });
      };
      checkReplacement();

      cancellation.resolve({ ...old, status: "cancelled" });
      await cancelled;
      checkReplacement();
      reorder.resolve(old);
      await reordered;
      checkReplacement();
      expect(read).toHaveBeenCalledTimes(5);
    } finally {
      stopFollowing();
    }
  });

  it("shows the finishing picture when a restored task starts during cancellation", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    const { default: QueueWatch } = await import("../src/components/queue/QueueWatch");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const restored = waiting("a", [0]);
    const removed = task("a", "removed", [{ ...restored.units[0], status: "removed", position: undefined }]);
    const running = task("a", "running", [{ ...restored.units[0], status: "running", position: undefined }]);
    const failed = task("b", "failed", [unit(0, "error", { job_id: "b-failed" })]);
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue(answer([removed, failed]));
    const restoredResponse = deferred<QueueTask>();
    const stopResponse = deferred<QueueTask & {
      stopped: { waiting_cancelled: number; running_stopping: string[]; running_finishing: string[] };
    }>();
    const restoreApi = vi.spyOn(art, "taskRestore").mockReturnValue(restoredResponse.promise);
    const stopApi = vi.spyOn(art, "taskStop").mockReturnValue(stopResponse.promise);
    const retryApi = vi.spyOn(art, "taskRetry").mockRejectedValue(new ArtError("retry_refused", "The retry was refused.", {}));
    useStore.setState({ section: "queue" });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const row = (id: string) => host.querySelector(`[data-row="${id}"]`);
    const click = (scope: Element | null, name: string) => {
      const button = [...scope!.querySelectorAll("button")].find((candidate) => candidate.textContent === name);
      expect(button).toBeDefined();
      button!.click();
    };
    try {
      await act(async () => root.render([createElement(QueueWatch, { key: "watch" }), createElement(QueueView, { key: "queue" })]));
      await act(async () => click(row("a"), "Put back"));
      expect(restoreApi).toHaveBeenCalledExactlyOnceWith("a");
      read.mockResolvedValue(answer([restored, failed]));
      await act(async () => useQueue.getState().load());
      expect(row("a")?.getAttribute("data-state")).toBe("waiting");
      await act(async () => click(row("a"), "Stop"));
      await act(async () => click(host.querySelector('[role="alertdialog"]'), "Stop the task"));
      expect(stopApi).toHaveBeenCalledExactlyOnceWith("a", "after_current");

      read.mockResolvedValue({ tasks: [running, failed], queue: { ...answer([]).queue, running: "a-0" } });
      await act(async () => useQueue.getState().retry("b"));
      expect(retryApi).toHaveBeenCalledExactlyOnceWith("b");
      expect(row("a")?.getAttribute("data-state")).toBe("running");
      expect(host.textContent).toContain("The retry was refused.");

      await act(async () => restoredResponse.resolve(restored));
      await act(async () => stopResponse.resolve({
        ...running, stopped: { waiting_cancelled: 0, running_stopping: [], running_finishing: ["a-0"] },
      }));
      expect(row("a")?.textContent).toContain("Stopping after this picture");
      expect(row("b")?.getAttribute("data-state")).toBe("failed");
      const replacement = { ...running, units: [unit(0, "running", { job_id: "a-next" })] };
      read.mockResolvedValue({ tasks: [replacement, failed], queue: { ...answer([]).queue, running: "a-next" } });
      await act(async () => useQueue.getState().load());
      expect(row("a")?.textContent).not.toContain("Stopping after this picture");
      expect(host.textContent).toContain("The retry was refused.");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it.each(["another task", "the same task"])("keeps the next job in %s free of a late stop indicator", async (target) => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const sameTask = target === "the same task";
    const old = { ...task("a", "running", [unit(0, "running", { job_id: "old-job" })]), project: "p1" };
    const next = { ...task(sameTask ? "a" : "b", "running", [unit(0, "running", { job_id: "new-job" })]), project: sameTask ? "p1" : "p2" };
    const cancelled = { ...task("a", "cancelled", [unit(0, "cancelled")]), project: "p1" };
    const snapshot = answer(sameTask ? [next] : [cancelled, next]);
    const read = vi.spyOn(art, "queueTasks").mockResolvedValue(answer([old]));
    let releaseStop = () => {};
    const stopPending = new Promise<void>((resolve) => { releaseStop = resolve; });
    vi.spyOn(art, "taskStop").mockImplementation(async () => { await stopPending; return old; });
    vi.spyOn(art, "queueResume").mockResolvedValue(snapshot.queue);
    vi.spyOn(art, "taskRetry").mockResolvedValue(next);
    useStore.setState({ section: "queue" });
    setCurrentProjectId("p1");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        await useQueue.getState().load();
        root.render(createElement(QueueView));
      });
      const stop = useQueue.getState().stop("a", "after_current");
      read.mockResolvedValue(snapshot);
      await act(async () => {
        const resume = sameTask ? useQueue.getState().retry("a") : useQueue.getState().resume();
        setCurrentProjectId("p2");
        await resume;
      });
      const row = () => host.querySelector(`[data-row="${next.id}"]`);
      expect(row()?.getAttribute("data-state")).toBe("running");
      expect(row()?.textContent).not.toContain("Stopping after this picture");

      await act(async () => {
        releaseStop();
        await stop;
      });
      expect(read).toHaveBeenCalledTimes(3);
      expect(row()?.getAttribute("data-state")).toBe("running");
      expect(row()?.textContent).not.toContain("Stopping after this picture");
    } finally {
      act(() => root.unmount());
      stopFollowing();
      setCurrentProjectId(null);
      host.remove();
    }
  });

  it.each([
    ["taskStop", () => useQueue.getState().stop("a", "now")],
    ["queueResume", () => useQueue.getState().resume()],
    ["taskRetry", () => useQueue.getState().retry("a")],
    ["taskRemove", () => useQueue.getState().remove("a")],
    ["queueClearFinished", () => useQueue.getState().clearFinished()],
    ["queueClearErrors", () => useQueue.getState().clearErrors()],
    ["queueClearAll", () => useQueue.getState().clearAll()],
  ] as const)("reconciles the global queue and shows the %s refusal after switching projects", async (api, actOnQueue) => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    const original = { ...waiting("a", [1]), project: "p1" };
    const added = { ...waiting("b", [2]), project: "p2" };
    const read = vi.spyOn(art, "queueTasks").mockResolvedValueOnce(answer([original]))
      .mockResolvedValueOnce(answer([original, added]));
    let releaseOrder = () => {};
    const pending = new Promise<void>((resolve) => { releaseOrder = resolve; });
    vi.spyOn(art, api).mockImplementation(async () => {
      await pending;
      throw new ArtError("queue_refused", "The queue order was refused.", {});
    });
    useStore.setState({ section: "queue" });
    setCurrentProjectId("p1");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        await useQueue.getState().load();
        root.render(createElement(QueueView));
      });
      await act(async () => {
        const order = actOnQueue();
        setCurrentProjectId("p2");
        releaseOrder();
        await order;
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect([...host.querySelectorAll("[data-row]")].map((row) => row.getAttribute("data-row"))).toEqual(["a", "b"]);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("The queue order was refused. [queue_refused]");
    } finally {
      act(() => root.unmount());
      stopFollowing();
      setCurrentProjectId(null);
      host.remove();
    }
  });

  it("tells a refusal of the service from a service that was not reached", async () => {
    await given([waiting("a", [1])]);
    vi.spyOn(art, "queuePause").mockRejectedValue(new Error("Failed to fetch"));
    await useQueue.getState().pause();
    expect(useQueue.getState().problem).toEqual({ kind: "unreachable", code: "unreachable", text: "Failed to fetch" });
    vi.spyOn(art, "queueResume").mockRejectedValue(new ArtError("nothing_to_do", "the queue is not paused", {}));
    await useQueue.getState().resume();
    expect(useQueue.getState().problem).toEqual({ kind: "refused", code: "nothing_to_do", text: "the queue is not paused" });
  });

  it("shows the count of today as unknown, with the reason, when the library cannot be read", async () => {
    vi.spyOn(art, "works").mockRejectedValue(new Error("library down"));
    await given([]);
    await vi.waitFor(() => expect(useQueue.getState().problem?.code).toBe("works_unreadable"));
    expect(useQueue.getState().today).toBeNull();
    expect(useQueue.getState().problem?.text).toContain("library down");
  });

  it("opens the picture the row names, not the first one of the task", async () => {
    const shownTask = (id: string, works: (string | null)[]) => ({ id, prompt: "p", model: "m1", operation: "create", units: works.map((work, index) => ({ jobId: null, index, seed: index, status: work ? "done" : "error", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work, size: { width: 1, height: 1 }, error: null, refusal: {} })) }) as never;
    await given([task("batch", "failed", [unit(0, "error", { error: "x" }), unit(1, "done", { work: "w2" })], { count: 2 })]);
    useCreate.setState({ loaded: true, models: [model], tasks: [shownTask("batch", [null, "w2"])], activeTask: null, activeUnit: 0, load: vi.fn(async () => {}) });
    useStore.setState({ section: "queue" });
    await useQueue.getState().open("batch");
    expect([useCreate.getState().activeTask, useCreate.getState().activeUnit, useStore.getState().section]).toEqual(["batch", 1, "create"]);
  });

  it("opens the picture in the library by its id when Create does not hold it, or holds it hidden", async () => {
    const { useLibraryNav } = await import("../src/components/library/libraryNav");
    const { useFeed } = await import("../src/components/create/feedStore");
    const shown = { id: "seen", prompt: "p", model: "m1", operation: "create", units: [{ jobId: null, index: 0, seed: 0, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w-hidden", size: { width: 1, height: 1 }, error: null, refusal: {} }] } as never;
    await given([task("old", "done", [unit(0, "done", { work: "w-old" })]), task("seen", "done", [unit(0, "done", { work: "w-hidden" })])]);
    useCreate.setState({ loaded: true, models: [model], tasks: [shown], activeTask: null, load: vi.fn(async () => {}) });
    useStore.setState({ section: "queue" });
    useQueue.setState({ panelOpen: true });
    await useQueue.getState().open("old");
    expect([useLibraryNav.getState().request, useStore.getState().section, useQueue.getState().problem, useQueue.getState().panelOpen]).toEqual(["w-old", "library", null, false]);
    useLibraryNav.setState({ request: null });
    useFeed.setState({ hidden: ["w-hidden"] });
    useStore.setState({ section: "queue" });
    await useQueue.getState().open("seen");
    expect([useLibraryNav.getState().request, useStore.getState().section]).toEqual(["w-hidden", "library"]);
    useFeed.setState({ hidden: [] });
    useLibraryNav.setState({ request: null });
  });

  it("counts the pictures made today from the library", async () => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const since = Math.floor(midnight.getTime() / 1000);
    const work = (id: string, created_at: number) => ({ id, created_at, width: 1, height: 1, prompt: "", operation: "create", model: "m", seed: 1, parent: null, task: null, favorite: false, disliked: false }) as never;
    vi.spyOn(art, "works").mockResolvedValue({ works: [work("a", since + 5), work("b", since + 1), work("c", since - 10)], next: null });
    await given([]);
    await vi.waitFor(() => expect(useQueue.getState().today).toBe(2));
  });

  describe("the notice at the end of a task", () => {
    const shown: { title: string; options?: NotificationOptions }[] = [];
    class FakeNotification {
      static permission: NotificationPermission = "granted";
      constructor(title: string, options?: NotificationOptions) { shown.push({ title, options }); }
    }
    const startedAgo = (seconds: number) => Math.floor(Date.now() / 1000) - seconds;
    beforeEach(() => {
      shown.length = 0;
      FakeNotification.permission = "granted";
      vi.stubGlobal("Notification", FakeNotification);
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
    });

    it("plays a single cue for new jobs and none for subsequent polls or cancellation", async () => {
      await given([]);
      const sent = vi.spyOn(sfx, "playSend");
      const finished = vi.spyOn(sfx, "playSfx");
      const running = task("send-once", "running", [unit(0, "running")]);
      await given([running]);
      await given([running]);
      await given([task("send-once", "cancelled", [unit(0, "cancelled")])]);
      expect(sent).toHaveBeenCalledTimes(1);
      expect(finished).not.toHaveBeenCalled();
    });

    it.each([8, 90])("announces a task that ran for %i seconds once", async (seconds) => {
      const sound = vi.spyOn(sfx, "playSfx");
      const created_at = startedAgo(seconds);
      await given([task("completed", "running", [unit(0, "running")], { created_at })]);
      await given([task("completed", "done", [unit(0, "done")], { created_at })]);
      await useQueue.getState().load();

      expect(sound).toHaveBeenCalledExactlyOnceWith("success");
      expect(shown).toHaveLength(1);
      expect(shown[0].options).toEqual({ body: "a lake", tag: "completed" });
    });

    it.each([
      { focused: true, permission: "granted" },
      { focused: false, permission: "denied" },
      { focused: false, permission: "default" },
    ] as const)("does not notify with focus=$focused and permission=$permission", async ({ focused, permission }) => {
      const sound = vi.spyOn(sfx, "playSfx");
      vi.mocked(document.hasFocus).mockReturnValue(focused);
      FakeNotification.permission = permission;
      const created_at = startedAgo(8);
      await given([task("quiet-notice", "running", [unit(0, "running")], { created_at })]);
      await given([task("quiet-notice", "done", [unit(0, "done")], { created_at })]);

      expect(sound).toHaveBeenCalledExactlyOnceWith("success");
      expect(shown).toHaveLength(0);
    });

    it("is none after the person's own stop", async () => {
      const sound = vi.spyOn(sfx, "playSfx");
      const created_at = startedAgo(8);
      await given([task("stopped", "running", [unit(0, "running")], { created_at })]);
      await given([task("stopped", "cancelled", [unit(0, "cancelled")], { created_at })]);
      expect(sound).not.toHaveBeenCalled();
      expect(shown).toHaveLength(0);
    });

    it("does not announce an earlier engine failure when the person stops the rest of the batch", async () => {
      const created_at = startedAgo(90);
      const failed = unit(0, "error", { error: "engine_process_exited" });
      await given([task("partial-stop", "running", [failed, unit(1, "running")], { created_at })]);
      await given([task("partial-stop", "failed", [failed, unit(1, "cancelled")], { created_at })]);
      expect(shown).toHaveLength(0);
      expect(rowsOf(useQueue.getState().tasks)[0].problem?.code).toBe("engine_process_exited");
    });

    it("announces a new failure of the picture that finishes after a stop request", async () => {
      const created_at = startedAgo(90);
      const running = unit(0, "running");
      await given([task("stop-after", "running", [running, unit(1, "queued")], { created_at })]);
      await given([task("stop-after", "running", [running, unit(1, "cancelled")], { created_at })]);
      expect(shown).toHaveLength(0);
      await given([task("stop-after", "failed", [unit(0, "error", { error: "engine_process_exited" }), unit(1, "cancelled")], { created_at })]);
      expect(shown).toHaveLength(1);
      expect(shown[0].options?.tag).toBe("stop-after");
    });

    it("announces a failed batch that finishes normally after a previous per-picture cancellation", async () => {
      const created_at = startedAgo(90);
      const cancelled = unit(0, "cancelled");
      const failed = unit(1, "error", { error: "engine_process_exited" });
      await given([task("cancelled-picture", "running", [cancelled, failed, unit(2, "running")], { created_at })]);
      await given([task("cancelled-picture", "failed", [cancelled, failed, unit(2, "done")], { created_at })]);
      expect(shown).toHaveLength(1);
      expect(shown[0].options?.tag).toBe("cancelled-picture");
    });
  });

  it("opens failed generation settings without posting a retry or repeat", async () => {
    const { runAction } = await import("../src/components/queue/queueActions");
    const original = recipe({ prompt: "a pier at dusk", count: 3, width: 768, height: 768, steps: 18 });
    await given([task("bad", "failed", [unit(0, "error")], { recipe: original })]);
    useCreate.setState({ loaded: true, models: [model], modelId: "m1", prompt: "old" });
    useStore.setState({ section: "queue" });
    const retry = vi.spyOn(art, "taskRetry");
    const repeat = vi.spyOn(art, "taskRepeat");
    runAction("editFailure", "bad");
    await vi.waitFor(() => expect(useStore.getState().section).toBe("create"));
    expect(useCreate.getState()).toMatchObject({ prompt: "a pier at dusk", count: 3, modelId: "m1" });
    expect(retry).not.toHaveBeenCalled();
    expect(repeat).not.toHaveBeenCalled();
  });

  it("fills the Create form with the recipe of a duplicated task and says why when it cannot", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w" })], { recipe: recipe({ prompt: "a pier at dusk", count: 3 }) })]);
    useCreate.setState({ loaded: true, models: [], prompt: "typed" });
    expect(await useQueue.getState().duplicate("d")).toBe(false);
    expect(useQueue.getState().problem?.text).toContain("could not be filled");
    expect(useCreate.getState().prompt).toBe("typed");
    useCreate.setState({ models: [model], modelId: "m1" });
    useStore.setState({ section: "queue" });
    expect(await useQueue.getState().duplicate("d")).toBe(true);
    expect([useCreate.getState().prompt, useCreate.getState().count, useStore.getState().section]).toEqual(["a pier at dusk", 3, "create"]);
  });

  describe("duplicating saved fill, edit and detail zones in the queue", () => {
    const boundaries = ["expansion", "blend", "softness"] as const;
    const savedBoundaries = { expansion: 12, blend: 6, softness: 4 };
    const savedZones = (settings: ZoneBoundarySettings) => ({
      ...recipe({ operation: "refine" }), kind: "image_detail_zones", source_work: "source",
      settings: { ...settings, context: "whole" },
      class_options: { "0": { model: "saved-zone-model", strength: 0.6 } },
      zones: [{ class: 0, box: [20, 18, 40, 42], score: 0.9, seed: 31, steps: 3 }],
    });
    const savedFill = () => recipe({ operation: "fill", source: { work: "source" }, mask: { input: "deleted-mask" }, seed: 23 });
    const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

    function activateWithEnter(button: HTMLButtonElement) {
      button.focus();
      const enter = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
      // Happy DOM does not synthesize button activation from a key event.
      if (button.dispatchEvent(enter)) button.click();
    }

    async function mount(tasks: QueueTask[], compact = false) {
      const { createElement, act } = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { default: QueueView } = await import("../src/components/queue/QueueView");
      const { default: QueuePanel } = await import("../src/components/queue/QueuePanel");
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      // Background asset refreshes are independent of queue commands.
      vi.spyOn(art, "assets").mockResolvedValue([]);
      const read = vi.spyOn(art, "queueTasks").mockResolvedValue(answer(tasks));
      const lookup = vi.spyOn(art, "queueTask").mockImplementation(async (id) => waiting(id, [0]));
      const fetch = vi.fn<typeof globalThis.fetch>();
      vi.stubGlobal("fetch", fetch);
      useStore.setState({ section: compact ? "create" : "queue" });
      useQueue.setState({ panelOpen: compact });
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      await act(async () => {
        await useQueue.getState().load();
        root.render(compact ? createElement(QueuePanel) : createElement(QueueView));
      });
      const row = (id: string) => host.querySelector(`[data-row="${id}"]`)!;
      const button = (id: string, label: string) => [...row(id).querySelectorAll("button")].find((control) => control.textContent === label)!;
      const more = (id: string) => row(id).querySelector<HTMLButtonElement>('.qu-acts [aria-haspopup="menu"]')!;
      const opener = (id: string) => {
        if (row(id).getAttribute("data-state") === "failed") return button(id, "Open in editor");
        act(() => more(id).click());
        return button(id, "Duplicate with changes");
      };
      const open = (id: string, keyboard = false) => {
        const target = opener(id);
        act(() => keyboard ? activateWithEnter(target) : target.click());
      };
      const form = () => host.querySelector("form")!;
      const field = (key?: typeof boundaries[number]) => key
        ? form().querySelectorAll("input")[boundaries.indexOf(key)] : form().querySelector("textarea")!;
      const edit = (value: string, key?: typeof boundaries[number]) => act(() => {
        const input = field(key);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const cancel = () => {
        const controls = [...form().querySelectorAll("button")].filter(button => button.textContent === "Cancel");
        expect(controls).toHaveLength(1);
        act(() => controls[0].click());
        expect(form()).toBeNull();
      };
      const confirm = () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      const show = async (next: QueueTask[]) => {
        read.mockResolvedValue(answer(next));
        await act(async () => useQueue.getState().load());
      };
      const clearFinished = async (remaining: QueueTask[]) => {
        const clear = vi.spyOn(art, "queueClearFinished").mockImplementation(async () => {
          read.mockResolvedValue(answer(remaining));
          return { jobs: 1, tasks: 1 };
        });
        act(() => host.querySelector<HTMLButtonElement>(".qu-head .qu-menu > button")!.click());
        const control = [...host.querySelectorAll<HTMLButtonElement>(".qu-head button")].find((button) => button.textContent === "Clear finished")!;
        await act(async () => control.click());
        expect(clear).toHaveBeenCalledOnce();
      };
      const dispose = () => {
        act(() => root.unmount());
        host.remove();
        stopFollowing();
        useQueue.setState({ panelOpen: false, editingDuplicate: null, duplicateDrafts: new Map() });
        useStore.setState({ section: "queue" });
      };
      return { host, act, fetch, lookup, row, button, more, open, form, field, edit, confirm, cancel, show, clearFinished, dispose };
    }

    it.each([["Clear history", "clearAll"], ["Clear errors", "clearErrors"]] as const)(
      "asks before %s can erase resumable work", async (label, kind) => {
        const ui = await mount([task("paused", "interrupted", [unit(0, "interrupted")])]);
        try {
          ui.act(() => ui.host.querySelector<HTMLButtonElement>(".qu-head .qu-menu > button")!.click());
          const action = [...ui.host.querySelectorAll<HTMLButtonElement>(".qu-head button")].find(b => b.textContent === label)!;
          await ui.act(async () => action.click());
          expect(useQueue.getState().confirm).toEqual({ kind });
          expect(ui.fetch).not.toHaveBeenCalled();
        } finally {
          useQueue.getState().ask(null);
          ui.dispose();
        }
      },
    );

    const cases = (["done", "failed"] as const).flatMap((status) => [
      { status, operation: "fill" as const, boundary: undefined },
      { status, operation: "edit" as const, boundary: undefined },
      ...boundaries.map((boundary) => ({ status, operation: "refine" as const, boundary })),
    ]);

    it.each(cases)("sends only the changed field on a $status $operation ($boundary)", async ({ status, operation, boundary }) => {
      const saved = boundary ? savedZones(savedBoundaries) : operation === "fill" ? savedFill() : recipe({ operation, source: { work: "source" }, seed: 23 });
      const original = task("old/task", status, [unit(0, status === "done" ? "done" : "error", { seed: boundary ? 31 : 23 })], { recipe: saved });
      const snapshot = structuredClone(original);
      const recall = vi.spyOn(useCreate.getState(), "recallRecipe");
      const ui = await mount([original]);
      try {
        ui.fetch.mockResolvedValue(reply({ id: "copy" }));
        ui.open(original.id);
        expect(ui.fetch).not.toHaveBeenCalled();
        expect(recall).not.toHaveBeenCalled();
        expect(ui.form().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
        const value = boundary ? "9" : "a lake at dusk";
        expect(ui.field(boundary).value).toBe(boundary ? String(savedBoundaries[boundary]) : "a lake");
        ui.edit(value, boundary);
        await ui.act(async () => ui.confirm());
        expect(ui.fetch).toHaveBeenCalledOnce();
        const [url, init] = ui.fetch.mock.calls[0];
        expect(url).toMatch(/\/tasks\/old%2Ftask\/duplicate$/);
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ patch: boundary ? { settings: { [boundary]: 9 } } : { prompt: value } });
        expect(useQueue.getState().tasks).toEqual([snapshot]);
        expect(useQueue.getState().duplicateDrafts.get(original.id)).toMatchObject({ operation: { kind: "tracking", copyId: "copy" }, problem: null });
        expect(ui.form()).toBeNull();
        expect(useStore.getState().section).toBe("queue");
      } finally {
        ui.dispose();
      }
    });

    it.each([false, true])("validates through the form and restores keyboard focus on cancellation (compact=%s)", async (compact) => {
      const zone = task("zone", "done", [unit(0, "done")], { recipe: savedZones({ expansion: 248, blend: 7, softness: 0 }) });
      const ui = await mount([zone], compact);
      try {
        const button = ui.more(zone.id);
        expect(ui.row(zone.id).textContent).not.toContain("Duplicate with changes");
        ui.open(zone.id, true);
        expect(document.activeElement).toBe(ui.field("expansion"));
        ui.edit("257", "blend");
        expect(ui.form().checkValidity()).toBe(false);
        await ui.act(async () => ui.confirm());
        expect(ui.fetch).not.toHaveBeenCalled();
        ui.edit("9", "blend");
        expect(ui.form().checkValidity()).toBe(true);
        await ui.act(async () => ui.confirm());
        expect(ui.fetch).not.toHaveBeenCalled();
        expect(ui.form().querySelector('[role="alert"]')?.textContent).toContain("256 pixels or less");
        expect(ui.field("blend").value).toBe("9");
        expect(ui.field("expansion").value).toBe("248");
        const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        ui.act(() => { ui.field("expansion").dispatchEvent(escape); });
        expect(escape.defaultPrevented).toBe(true);
        expect(ui.form()).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(useQueue.getState().panelOpen).toBe(compact);
        ui.open(zone.id);
        expect(ui.field("blend").value).toBe("7");
        ui.edit("8", "blend");
        ui.cancel();
        expect(ui.form()).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(ui.fetch).not.toHaveBeenCalled();
      } finally {
        ui.dispose();
      }
    });

    it("keeps a copy refusal with its draft while another row and queue command are in use", async () => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const edit = task("edit", "failed", [unit(0, "error")], { recipe: recipe({ operation: "edit" }) });
      const ui = await mount([fill, edit], true);
      try {
        const response = deferred<Response>();
        ui.fetch.mockReturnValueOnce(response.promise);
        ui.open(fill.id);
        ui.edit("replace the lake");
        ui.act(() => ui.confirm());
        ui.open(edit.id);
        ui.edit("other draft");
        await ui.act(async () => useQueue.getState().pause());
        await ui.act(async () => response.resolve(reply({
          error: "work_not_found", detail: "The work deleted-mask is not in the library.",
        }, 404)));
        expect(ui.field().value).toBe("other draft");
        expect(ui.form().querySelector('[role="alert"]')).toBeNull();
        expect(ui.row(fill.id).querySelector('[role="status"]')?.textContent).toContain("The work deleted-mask is not in the library. [work_not_found]");
        await ui.show([fill, edit]);
        ui.open(fill.id, true);
        expect(document.activeElement).toBe(ui.field());
        expect(ui.field().value).toBe("replace the lake");
        expect(ui.form().querySelector('[role="alert"]')?.textContent).toContain("[work_not_found]");
        expect(ui.fetch).toHaveBeenCalledOnce();
        ui.fetch.mockResolvedValueOnce(reply({ id: "retry" }));
        await ui.act(async () => ui.confirm());
        expect(ui.fetch).toHaveBeenCalledTimes(2);
        expect(JSON.parse(String(ui.fetch.mock.calls[1][1]?.body))).toEqual({ patch: { prompt: "replace the lake" } });
      } finally {
        ui.dispose();
      }
    });

    it("drops an unsent draft and rejects submit after Clear finished removes its source", async () => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const ui = await mount([fill]);
      try {
        ui.open(fill.id);
        ui.edit("not sent");

        await ui.clearFinished([]);

        expect(ui.row(fill.id)).toBeNull();
        expect(ui.form()).toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(await useQueue.getState().duplicate(fill.id, { prompt: "not sent" })).toBe(false);
        expect(ui.fetch).not.toHaveBeenCalled();
      } finally {
        ui.dispose();
      }
    });

    it("drops a busy draft when Clear finished removes the source and copy before a terminal snapshot", async () => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const copy = task("copy", "running", [unit(0, "running")]);
      const ui = await mount([fill]);
      try {
        ui.fetch.mockResolvedValueOnce(reply({ id: copy.id }));
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        await ui.act(async () => ui.confirm());
        await ui.show([fill, copy]);
        ui.open(fill.id);
        expect(ui.field().value).toBe("the copy's prompt");
        expect(ui.field().readOnly).toBe(true);

        await ui.clearFinished([]);

        expect(ui.form()).toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it("waits for an unseen copy but drops its draft when Clear finished removes only the observed copy", async () => {
      const fill = task("fill", "failed", [unit(0, "error")], { recipe: savedFill() });
      const runningFill = task(fill.id, "running", [{ ...fill.units[0], status: "running" }], { recipe: fill.recipe });
      const copy = task("copy", "running", [unit(0, "running", { job_id: "copy-job" })]);
      const finished = task("finished", "done", [unit(0, "done", { job_id: "finished-job" })]);
      const ui = await mount([fill]);
      try {
        const exact = deferred<QueueTask | null>();
        ui.lookup.mockReturnValueOnce(exact.promise);
        ui.fetch.mockResolvedValueOnce(reply({ id: copy.id }));
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        await ui.act(async () => ui.confirm());
        await ui.show([fill]);

        ui.open(fill.id);
        expect(ui.field().value).toBe("the copy's prompt");
        expect(ui.field().readOnly).toBe(true);
        await ui.show([runningFill, copy, finished]);
        await ui.act(async () => exact.resolve(copy));
        expect(ui.field().readOnly).toBe(true);

        await ui.clearFinished([runningFill]);

        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.row(copy.id)).toBeNull();
        expect(ui.form()).toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each([false, true])("requires a causally ordered disappearance before the duplicate ID arrives (overlap=%s)", async (overlap) => {
      const fill = task("fill", "failed", [unit(0, "error")], { recipe: savedFill() });
      const copy = task("copy", "running", [unit(0, "running", { job_id: "copy-job" })]);
      const ui = await mount([fill]);
      try {
        const response = deferred<Response>();
        const exact = deferred<QueueTask | null>();
        ui.lookup.mockReturnValueOnce(exact.promise);
        ui.fetch.mockReturnValueOnce(response.promise);
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        ui.act(() => ui.confirm());

        const read = vi.mocked(art.queueTasks);
        const appearance = deferred<ReturnType<typeof answer>>();
        const disappearance = deferred<ReturnType<typeof answer>>();
        read.mockReturnValueOnce(appearance.promise).mockReturnValueOnce(disappearance.promise);
        ui.act(() => { void useQueue.getState().load(); });
        if (overlap) ui.act(() => { void useQueue.getState().load(); });
        await ui.act(async () => appearance.resolve(answer([fill, copy])));
        if (!overlap) ui.act(() => { void useQueue.getState().load(); });
        await ui.act(async () => disappearance.resolve(answer([fill])));
        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.row(copy.id)).toBeNull();

        const followup = deferred<ReturnType<typeof answer>>();
        read.mockReturnValueOnce(followup.promise);
        await ui.act(async () => response.resolve(reply({ id: copy.id })));
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(overlap);
        expect(ui.form()).toBeNull();
        await ui.act(async () => followup.resolve(answer([fill])));
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        await ui.act(async () => exact.resolve(copy));
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it("retains a lone copy sighting through sixteen later snapshots before Duplicate returns its ID", async () => {
      const fill = task("fill", "failed", [unit(0, "error")], { recipe: savedFill() });
      const copy = task("copy", "running", [unit(0, "running", { job_id: "copy-job" })]);
      const ui = await mount([fill]);
      try {
        const response = deferred<Response>();
        ui.fetch.mockReturnValueOnce(response.promise);
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        ui.act(() => ui.confirm());
        await ui.show([fill, copy]);
        expect(ui.row(copy.id)).not.toBeNull();
        for (let snapshot = 0; snapshot < 16; snapshot++) await ui.show([fill]);
        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.row(copy.id)).toBeNull();
        expect(ui.field().readOnly).toBe(true);

        const followup = deferred<ReturnType<typeof answer>>();
        vi.mocked(art.queueTasks).mockReturnValueOnce(followup.promise);
        await ui.act(async () => response.resolve(reply({ id: copy.id })));
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.form()).toBeNull();
        await ui.act(async () => followup.resolve(answer([fill])));
        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.lookup).not.toHaveBeenCalled();
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each([false, true])("looks up an unseen copy without touching a newer editor (source removed=%s)", async (removeSource) => {
      const fill = task("fill", "failed", [unit(0, "error")], { recipe: savedFill() });
      const other = task("edit", "done", [unit(0, "done")], { recipe: recipe({ operation: "edit" }) });
      const ui = await mount([fill, other]);
      try {
        ui.lookup.mockRestore();
        const posted = deferred<Response>();
        const exact = deferred<Response>();
        ui.fetch.mockReturnValueOnce(posted.promise).mockReturnValueOnce(exact.promise);
        ui.open(fill.id);
        ui.edit("the unseen copy");
        ui.act(() => ui.confirm());
        await ui.show([fill, other]);
        expect(ui.fetch).toHaveBeenCalledOnce();

        await ui.act(async () => posted.resolve(reply({ id: "copy/unseen" })));
        expect(ui.fetch).toHaveBeenCalledTimes(2);
        expect(ui.fetch.mock.calls[1][0]).toMatch(/\/tasks\/copy%2Funseen$/);
        expect(ui.fetch.mock.calls[1][1]?.method ?? "GET").toBe("GET");
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(true);
        if (removeSource) await ui.show([other]);
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(!removeSource);

        ui.open(other.id);
        ui.edit("discard this draft");
        ui.cancel();
        ui.open(other.id);
        ui.edit("keep this newer draft");
        await ui.act(async () => exact.resolve(reply({ error: "not_found", detail: "The copy was cleared." }, 404)));
        expect(ui.row(fill.id) !== null).toBe(!removeSource);
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.field().value).toBe("keep this newer draft");
        expect(ui.field().readOnly).toBe(false);
        expect(ui.fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
        expect(ui.fetch).toHaveBeenCalledTimes(2);
      } finally {
        ui.dispose();
      }
    });

    it.each([
      { status: "queued", overlap: false },
      { status: "running", overlap: true },
    ] as const)("releases a directly observed $status copy only on fresh full absence (overlap=$overlap)", async ({ status, overlap }) => {
      const fill = task("fill", "failed", [unit(0, "error")], { recipe: savedFill() });
      const runningFill = task(fill.id, "running", [{ ...fill.units[0], status: "running" }], { recipe: fill.recipe });
      const copy = task("copy", status, [unit(0, status, { job_id: "copy-job" })]);
      const ui = await mount([fill]);
      try {
        const exact = deferred<QueueTask | null>();
        const preissued = deferred<ReturnType<typeof answer>>();
        const read = vi.mocked(art.queueTasks).mockClear().mockReturnValueOnce(preissued.promise);
        ui.lookup.mockReturnValueOnce(exact.promise);
        ui.fetch.mockResolvedValueOnce(reply({ id: copy.id }));
        ui.open(fill.id);
        ui.edit("the directly observed copy");
        await ui.act(async () => ui.confirm());
        expect(ui.lookup).toHaveBeenCalledExactlyOnceWith(copy.id);
        expect(read).toHaveBeenCalledOnce();
        ui.open(fill.id);

        if (!overlap) await ui.act(async () => preissued.resolve(answer([fill])));
        await ui.act(async () => exact.resolve(copy));
        expect(useQueue.getState().duplicateDrafts.get(fill.id)?.operation).toMatchObject({ phase: "active" });
        expect(ui.field().readOnly).toBe(true);
        expect(ui.row(copy.id)).toBeNull();

        if (overlap) {
          await ui.act(async () => preissued.resolve(answer([runningFill])));
          expect(useQueue.getState().tasks).toEqual([runningFill]);
          expect(useQueue.getState().duplicateDrafts.get(fill.id)?.operation).toMatchObject({ phase: "active" });
          expect(ui.field().value).toBe("the directly observed copy");
          expect(ui.field().readOnly).toBe(true);
          expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        }

        await ui.show([runningFill]);
        expect(ui.row(fill.id)).not.toBeNull();
        expect(ui.row(copy.id)).toBeNull();
        expect(ui.form()).toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.lookup).toHaveBeenCalledOnce();
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each([null, 401, 404, 500])("keeps an exact read failure blocked until an explicit refresh (status=%s)", async (status) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const ui = await mount([fill]);
      try {
        ui.lookup.mockRestore();
        const exact = deferred<Response>();
        ui.fetch.mockResolvedValueOnce(reply({ id: "copy" })).mockReturnValueOnce(exact.promise);
        ui.open(fill.id);
        ui.edit("keep these edits");
        await ui.act(async () => ui.confirm());
        ui.open(fill.id);
        for (let snapshot = 0; snapshot < 16; snapshot++) await ui.show([fill]);
        expect(ui.fetch).toHaveBeenCalledTimes(2);

        await ui.act(async () => {
          if (status === null) exact.reject(new Error("Read unavailable"));
          else exact.resolve(reply({ error: status === 404 ? "wrong_route" : "not_found", detail: "Read unavailable" }, status));
        });
        const alert = () => ui.form().querySelector('[role="alert"]')?.textContent;
        expect(alert()).toContain("Read unavailable");
        await ui.show([fill]);
        expect(alert()).toContain("Read unavailable");
        expect(ui.field().readOnly).toBe(true);
        expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        expect(ui.fetch).toHaveBeenCalledTimes(2);

        const failed = task("copy", "failed", [unit(0, "error", { error: "engine_stalled", error_text: "Fresh failure" })]);
        ui.fetch.mockResolvedValueOnce(reply(failed));
        const refresh = [...ui.form().querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
        await ui.act(async () => refresh.click());
        expect(alert()).toContain("Fresh failure [engine_stalled]");
        expect(ui.field().value).toBe("keep these edits");
        expect(ui.field().readOnly).toBe(false);
        expect(ui.fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
        expect(ui.fetch).toHaveBeenCalledTimes(3);
      } finally {
        ui.dispose();
      }
    });

    it.each(["queued", "gone"] as const)("does not apply a delayed exact %s result to a replacement attempt for the same source", async (oldOutcome) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const failed = task("old-copy", "failed", [unit(0, "error", { error: "unknown_model", error_text: "First failure" })]);
      const ui = await mount([fill]);
      try {
        const old = deferred<QueueTask | null>();
        const fresh = deferred<QueueTask | null>();
        ui.lookup.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
        ui.fetch.mockResolvedValueOnce(reply({ id: failed.id })).mockResolvedValueOnce(reply({ id: "new-copy" }));
        ui.open(fill.id);
        ui.edit("first attempt");
        await ui.act(async () => ui.confirm());
        await ui.show([fill, failed]);
        ui.open(fill.id);
        expect(ui.field().readOnly).toBe(false);
        ui.cancel();

        ui.open(fill.id);
        ui.edit("replacement attempt");
        await ui.act(async () => ui.confirm());
        ui.open(fill.id);
        await ui.act(async () => old.resolve(oldOutcome === "queued" ? waiting(failed.id, [0]) : null));
        expect(useQueue.getState().duplicateDrafts.get(fill.id)?.operation).toMatchObject({ copyId: "new-copy", phase: "unknown" });
        expect(ui.field().value).toBe("replacement attempt");
        expect(ui.field().readOnly).toBe(true);
        expect(ui.lookup.mock.calls).toEqual([[failed.id], ["new-copy"]]);
        expect(ui.fetch).toHaveBeenCalledTimes(2);

        await ui.act(async () => fresh.resolve(null));
        expect(ui.form()).toBeNull();
        expect(ui.row(fill.id)).not.toBeNull();
      } finally {
        ui.dispose();
      }
    });

    it.each(["done", "running", "gone"] as const)("ignores an exact GET returning %s after a newer Retry acknowledgment", async (oldOutcome) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const queued = waiting("copy", [0]);
      const failed = task(queued.id, "failed", [unit(0, "error", { job_id: "first-job", error: "unknown_model", error_text: "First failure" })]);
      const ui = await mount([fill]);
      try {
        ui.lookup.mockRestore();
        const old = deferred<Response>();
        const fresh = deferred<Response>();
        ui.fetch.mockResolvedValueOnce(reply({ id: queued.id })).mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
        ui.open(fill.id);
        ui.edit("keep these edits");
        await ui.act(async () => ui.confirm());
        await ui.show([fill, failed]);
        ui.open(fill.id);
        expect(ui.field().readOnly).toBe(false);

        const retryResponse = deferred<QueueTask>();
        const retry = vi.spyOn(art, "taskRetry").mockReturnValueOnce(retryResponse.promise);
        ui.act(() => { void useQueue.getState().retry(queued.id); });
        await ui.show([fill]);
        expect(ui.field().readOnly).toBe(true);
        vi.mocked(art.queueTasks).mockRejectedValueOnce(new Error("Queue unavailable"));
        await ui.act(async () => retryResponse.resolve(queued));
        expect(retry).toHaveBeenCalledExactlyOnceWith(queued.id);
        expect(ui.fetch).toHaveBeenCalledTimes(2);

        const stale = oldOutcome === "gone" ? reply({ error: "not_found" }, 404)
          : reply(task(queued.id, oldOutcome, [unit(0, oldOutcome)]));
        await ui.act(async () => old.resolve(stale));
        expect(useQueue.getState().duplicateDrafts.get(fill.id)?.operation).toMatchObject({ phase: "unknown" });
        expect(ui.field().readOnly).toBe(true);
        expect(ui.form().querySelector('[role="alert"]')?.textContent).toContain("Queue unavailable");
        expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        expect(ui.fetch).toHaveBeenCalledTimes(3);

        await ui.act(async () => fresh.resolve(reply(task(queued.id, "done", [unit(0, "done")]))));
        expect(ui.form()).toBeNull();
        expect(ui.row(fill.id)).not.toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
      } finally {
        ui.dispose();
      }
    });

    it.each([false, true])("tracks Retry started before Duplicate binds its copy ID (bind while Retry is pending=%s)", async (bindWhilePending) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const queued = waiting("copy", [0]);
      const failed = task(queued.id, "failed", [
        { ...queued.units[0], job_id: "first-job", status: "error", error: "unknown_model", error_text: "First failure" },
      ]);
      const failedAgain = task(queued.id, "failed", [
        { ...queued.units[0], status: "error", error: "engine_stalled", error_text: "Second failure" },
      ]);
      const ui = await mount([fill]);
      try {
        const duplicateResponse = deferred<Response>();
        ui.fetch.mockReturnValueOnce(duplicateResponse.promise);
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        ui.act(() => ui.confirm());
        await ui.show([fill, failed]);
        expect(useQueue.getState().duplicateDrafts.get(fill.id)?.operation.kind).toBe("posting");

        const retryResponse = deferred<QueueTask>();
        const retry = vi.spyOn(art, "taskRetry").mockReturnValueOnce(retryResponse.promise);
        ui.act(() => { void useQueue.getState().retry(queued.id); });
        expect(retry).toHaveBeenCalledExactlyOnceWith(queued.id);
        const read = vi.mocked(art.queueTasks);
        read.mockRejectedValue(new Error("Queue unavailable"));
        if (bindWhilePending) {
          await ui.act(async () => duplicateResponse.resolve(reply({ id: queued.id })));
          ui.open(fill.id);
          expect(ui.field().readOnly).toBe(true);
        }

        await ui.act(async () => retryResponse.resolve(queued));
        expect(useQueue.getState().problem?.kind).toBe("unreachable");
        if (!bindWhilePending) {
          await ui.act(async () => duplicateResponse.resolve(reply({ id: queued.id })));
          ui.open(fill.id);
        }
        const alert = () => ui.form().querySelector('[role="alert"]')?.textContent;
        expect(useQueue.getState().tasks).toEqual([fill, failed]);
        expect(alert()).toContain("Queue unavailable");
        expect(alert()).not.toContain("First failure");
        expect(ui.field().readOnly).toBe(true);
        expect(ui.field().value).toBe("the copy's prompt");
        await ui.act(async () => {
          ui.confirm();
          expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        });
        expect(ui.fetch).toHaveBeenCalledOnce();

        await ui.show([fill, failedAgain]);
        expect(useQueue.getState().problem).toBeNull();
        expect(alert()).toContain("Second failure [engine_stalled]");
        expect(ui.field().readOnly).toBe(false);
        expect(ui.field().value).toBe("the copy's prompt");
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each([true, false])("compares retried unit IDs when a read overlaps Retry (new attempt=%s)", async (newAttempt) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const queued = waiting("copy", [0]);
      const failed = task(queued.id, "failed", [
        { ...queued.units[0], job_id: "first-job", status: "error", error: "unknown_model", error_text: "First failure" },
      ]);
      const failedAgain = task(queued.id, "failed", [
        { ...queued.units[0], job_id: newAttempt ? queued.units[0].job_id : failed.units[0].job_id,
          status: "error", error: "engine_stalled", error_text: "Second failure" },
      ]);
      const ui = await mount([fill]);
      try {
        ui.fetch.mockResolvedValueOnce(reply({ id: queued.id }));
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        await ui.act(async () => ui.confirm());
        await ui.show([fill, failed]);
        ui.open(fill.id);
        const alert = () => ui.form().querySelector('[role="alert"]');
        expect(alert()?.textContent).toContain("First failure [unknown_model]");

        const response = deferred<QueueTask>();
        const retry = vi.spyOn(art, "taskRetry").mockReturnValueOnce(response.promise);
        ui.act(() => { void useQueue.getState().retry(queued.id); });
        expect(retry).toHaveBeenCalledExactlyOnceWith(queued.id);
        expect(ui.field().readOnly).toBe(true);
        await ui.show([fill, failedAgain]);
        expect(ui.field().readOnly).toBe(true);

        const read = vi.mocked(art.queueTasks);
        const followup = deferred<ReturnType<typeof answer>>();
        read.mockClear().mockReturnValueOnce(followup.promise);
        await ui.act(async () => response.resolve(queued));
        expect(read).toHaveBeenCalledOnce();
        if (newAttempt) expect(alert()?.textContent).toContain("Second failure [engine_stalled]");
        else expect(alert()).toBeNull();
        await ui.act(async () => followup.reject(new Error("Queue unavailable")));

        expect(useQueue.getState().problem?.kind).toBe("unreachable");
        expect(useQueue.getState().tasks).toEqual([fill, failedAgain]);
        expect(ui.field().value).toBe("the copy's prompt");
        expect(ui.field().readOnly).toBe(!newAttempt);
        expect(alert()?.textContent).toContain(newAttempt ? "Second failure [engine_stalled]" : "Queue unavailable");
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it("ignores a pre-acknowledgment failure delivered after Retry, and unlocks only on a fresh result", async () => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const queued = waiting("copy", [0]);
      const failed = task(queued.id, "failed", [unit(0, "error", { job_id: "first-job", error: "unknown_model", error_text: "First failure" })]);
      const failedAgain = task(queued.id, "failed", [{ ...queued.units[0], status: "error", error: "engine_stalled", error_text: "Second failure" }]);
      const ui = await mount([fill]);
      try {
        ui.fetch.mockResolvedValueOnce(reply({ id: queued.id }));
        ui.open(fill.id);
        ui.edit("the copy's prompt");
        await ui.act(async () => ui.confirm());
        await ui.show([fill, failed]);
        ui.open(fill.id);

        const read = vi.mocked(art.queueTasks);
        const oldRead = deferred<ReturnType<typeof answer>>();
        const failedRead = deferred<ReturnType<typeof answer>>();
        read.mockClear().mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(failedRead.promise);
        ui.act(() => { void useQueue.getState().load(); });
        const response = deferred<QueueTask>();
        const retry = vi.spyOn(art, "taskRetry").mockReturnValueOnce(response.promise);
        ui.act(() => { void useQueue.getState().retry(queued.id); });
        expect(retry).toHaveBeenCalledExactlyOnceWith(queued.id);
        const stale = answer([fill, failed]);
        const unsubscribe = useQueue.subscribe((state) => {
          const operation = state.duplicateDrafts.get(fill.id)?.operation;
          if (operation?.kind === "tracking" && operation.phase === "active") oldRead.resolve({ ...stale, queue: { ...stale.queue, paused: true } });
        });
        try {
          await ui.act(async () => response.resolve(queued));
        } finally {
          unsubscribe();
        }
        expect(read).toHaveBeenCalledTimes(2);
        expect(useQueue.getState().queue?.paused).toBe(true);
        await ui.act(async () => failedRead.reject(new Error("Queue unavailable")));

        const alert = () => ui.form().querySelector('[role="alert"]')?.textContent;
        expect(alert()).toContain("Queue unavailable");
        expect(alert()).not.toContain("First failure");
        expect(ui.field().readOnly).toBe(true);
        expect(ui.field().value).toBe("the copy's prompt");
        await ui.act(async () => {
          expect(await useQueue.getState().duplicate(fill.id, { prompt: "no second copy" })).toBe(false);
        });
        expect(ui.fetch).toHaveBeenCalledOnce();

        const slowQueued = deferred<ReturnType<typeof answer>>();
        read.mockReturnValueOnce(slowQueued.promise);
        ui.act(() => { void useQueue.getState().load(); });
        await ui.show([fill, failedAgain]);
        await ui.act(async () => slowQueued.resolve(answer([fill, queued])));
        expect(useQueue.getState().problem).toBeNull();
        expect(alert()).toContain("Second failure [engine_stalled]");
        expect(ui.field().readOnly).toBe(false);
        expect(ui.field().value).toBe("the copy's prompt");
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each([200, 404])("does not restore a cleared draft on a late duplicate response (%s)", async (status) => {
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const ui = await mount([fill]);
      try {
        const response = deferred<Response>();
        ui.fetch.mockReturnValueOnce(response.promise);
        ui.open(fill.id);
        ui.edit("sent before clearing");
        ui.act(() => ui.confirm());
        expect(ui.fetch).toHaveBeenCalledOnce();
        await ui.clearFinished([]);

        const body = status === 200 ? { id: "copy" } : { error: "not_found", detail: "The task is gone." };
        const restoreDraft = vi.fn();
        const unsubscribe = useQueue.subscribe((state) => {
          if (state.duplicateDrafts.has(fill.id)) restoreDraft();
        });
        try {
          await ui.act(async () => response.resolve(reply(body, status)));
          expect(restoreDraft).not.toHaveBeenCalled();
        } finally {
          unsubscribe();
        }

        expect(ui.form()).toBeNull();
        expect(useQueue.getState().duplicateDrafts.has(fill.id)).toBe(false);
        expect(ui.lookup).not.toHaveBeenCalled();
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it.each(["done", "failed"] as const)("tracks the same failed copy through Retry until %s", async (outcome) => {
      const zone = task("zone", "done", [unit(0, "done", { seed: 31 })], { recipe: savedZones(savedBoundaries) });
      const queued = waiting("zone-copy", [0]);
      const failed = task(queued.id, "failed", [unit(0, "error", { error: "unknown_model", error_text: "First failure" })]);
      const running = task(queued.id, "running", [{ ...queued.units[0], status: "running", position: undefined }]);
      const ui = await mount([zone]);
      try {
        ui.fetch.mockResolvedValueOnce(reply({ id: queued.id }));
        ui.open(zone.id);
        ui.edit("9", "blend");
        await ui.act(async () => ui.confirm());
        expect(ui.form()).toBeNull();
        await ui.show([zone, queued]);
        await ui.show([zone, failed]);
        expect(ui.row(zone.id).querySelector('[role="status"]')?.textContent).toContain("First failure [unknown_model]");
        ui.open(zone.id);
        expect(ui.field("blend").value).toBe("9");
        expect(ui.field("blend").readOnly).toBe(false);
        const response = deferred<QueueTask>();
        const retry = vi.spyOn(art, "taskRetry").mockReturnValue(response.promise);
        ui.act(() => { void useQueue.getState().retry(queued.id); });
        expect(retry).toHaveBeenCalledExactlyOnceWith(queued.id);
        expect(ui.field("blend").readOnly).toBe(true);
        await ui.act(async () => ui.confirm());
        expect(ui.fetch).toHaveBeenCalledOnce();
        await ui.show([zone, queued]);
        await ui.act(async () => response.resolve(queued));
        expect(ui.field("blend").value).toBe("9");
        expect(ui.form().querySelector('[role="alert"]')).toBeNull();
        await ui.show([zone, running]);
        expect(ui.field("blend").readOnly).toBe(true);
        await ui.act(async () => {
          expect(await useQueue.getState().duplicate(zone.id, { settings: { blend: 9 } })).toBe(false);
        });
        const final = outcome === "done" ? task(queued.id, "done", [unit(0, "done")])
          : task(queued.id, "failed", [unit(0, "error", { error: "engine_stalled", error_text: "Second failure" })]);
        await ui.show([zone, final]);
        if (outcome === "done") {
          expect(ui.form()).toBeNull();
          expect(ui.row(zone.id).querySelector('[role="status"]')).toBeNull();
          expect(useQueue.getState().duplicateDrafts.has(zone.id)).toBe(false);
        } else {
          expect(ui.field("blend").readOnly).toBe(false);
          expect(ui.field("blend").value).toBe("9");
          expect(ui.form().querySelector('[role="alert"]')?.textContent).toContain("Second failure [engine_stalled]");
        }
        expect(ui.fetch).toHaveBeenCalledOnce();
      } finally {
        ui.dispose();
      }
    });

    it("keeps the compact editor and its input when an earlier Create recall finishes loading", async () => {
      const create = task("create", "done", [unit(0, "done")], { recipe: recipe({ prompt: "old prompt" }) });
      const fill = task("fill", "done", [unit(0, "done")], { recipe: savedFill() });
      const ui = await mount([create, fill], true);
      const previous = useCreate.getState();
      const reading = deferred<void>();
      const load = vi.fn(async () => {
        await reading.promise;
        useCreate.setState({ loaded: true, modelId: "m1", models: [model], loadError: null });
      });
      useCreate.setState({ loaded: false, prompt: "current prompt", load });
      const recall = vi.spyOn(useCreate.getState(), "recallRecipe");
      try {
        ui.open(create.id);
        expect(load).toHaveBeenCalledOnce();
        ui.open(fill.id);
        ui.edit("a draft that stays open");
        await ui.act(async () => reading.resolve());
        expect(recall).not.toHaveBeenCalled();
        expect(useCreate.getState().prompt).toBe("current prompt");
        expect(useStore.getState().section).toBe("create");
        expect(useQueue.getState().panelOpen).toBe(true);
        expect(ui.field().value).toBe("a draft that stays open");
        expect(ui.fetch).not.toHaveBeenCalled();
      } finally {
        ui.dispose();
        useCreate.setState(previous);
      }
    });
  });

  it("does not fill the form of a task whose model is gone, and names the model", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w" })], { recipe: recipe({ model: "gone-model", prompt: "other" }) })]);
    useCreate.setState({ loaded: true, models: [model], modelId: "m1", prompt: "typed" });
    useStore.setState({ section: "queue" });
    expect(await useQueue.getState().duplicate("d")).toBe(false);
    expect(useQueue.getState().problem?.code).toBe("form_model");
    expect(useQueue.getState().problem?.text).toContain("gone-model");
    expect([useCreate.getState().prompt, useCreate.getState().modelId, useStore.getState().section]).toEqual(["typed", "m1", "queue"]);
  });

  it.each([
    { modelId: "m1", models: [model], savedModel: "m1", factor: 4 },
    { modelId: null, models: [], savedModel: "gone-model", factor: 2 },
  ])("opens a legacy enlargement on its source at $factor× without a model requirement", async ({ modelId, models, savedModel, factor }) => {
    const shownTask = { id: "src", prompt: "p", model: "m1", operation: "create", units: [{ jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w-src", size: { width: 512, height: 512 }, error: null, refusal: {} }] } as never;
    await given([task("up", "done", [unit(0, "done", { work: "w-up" })], {
      recipe: recipe({ model: savedModel, operation: "upscale", source: { work: "w-src" }, upscale: { factor } }),
    })]);
    useCreate.setState({ loaded: true, models, modelId, tasks: [shownTask], activeTask: null, activeUnit: 0, mode: null });
    useStore.setState({ section: "queue" });
    expect(await useQueue.getState().duplicate("up")).toBe(true);
    expect([useCreate.getState().mode, useCreate.getState().factor, useCreate.getState().activeTask, useStore.getState().section]).toEqual(["upscale", factor, "src", "create"]);
    expect(useCreate.getState().modelId).toBe(modelId);
  });

  it("says why when the source picture of an extension is not on Create, and when the model cannot extend", async () => {
    const extension = recipe({ operation: "extend", source: { work: "w-src" }, extend: { left: 0, right: 64, top: 0, bottom: 0 } });
    await given([task("ex", "done", [unit(0, "done", { work: "w-ex" })], { recipe: extension })]);
    useCreate.setState({ loaded: true, models: [model], modelId: "m1", tasks: [], mode: null });
    expect(await useQueue.getState().duplicate("ex")).toBe(false);
    expect(useQueue.getState().problem?.code).toBe("form_source");
    const shownTask = { id: "src", prompt: "p", model: "m1", operation: "create", units: [{ jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w-src", size: { width: 512, height: 512 }, error: null, refusal: {} }] } as never;
    useCreate.setState({ tasks: [shownTask] });
    expect(await useQueue.getState().duplicate("ex")).toBe(false);
    expect(useQueue.getState().problem?.code).toBe("form_mode");
    expect(useCreate.getState().mode).toBeNull();
  });

  it("loads the Create models first when the window opened on the queue", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w" })])]);
    const load = vi.fn(async () => { useCreate.setState({ loaded: true, models: [model], modelId: "m1" }); });
    useCreate.setState({ loaded: false, models: [], load });
    expect(await useQueue.getState().duplicate("d")).toBe(true);
    expect(load).toHaveBeenCalledOnce();
    expect(useCreate.getState().prompt).toBe("a lake");
  });

  it("shows what Create could not read, with its code, instead of saying the picture or the form is missing", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w" })])]);
    const broken = vi.fn(async () => { useCreate.setState({ loaded: true, loadError: "no answer from the service", models: [] }); });
    useCreate.setState({ loaded: true, loadError: "no answer from the service", models: [], tasks: [], load: broken });
    useQueue.setState({ panelOpen: true });
    expect(await useQueue.getState().duplicate("d")).toBe(false);
    expect(broken).toHaveBeenCalledOnce();
    expect(useQueue.getState().problem).toMatchObject({ kind: "unreachable", code: "create_unreadable", text: "no answer from the service" });
    expect(useQueue.getState().panelOpen).toBe(true);
    await useQueue.getState().open("d");
    expect(broken).toHaveBeenCalledTimes(2);
    expect(useQueue.getState().problem).toMatchObject({ code: "create_unreadable" });
  });

  it("reads Create again before it looks for a picture made since Create was last read", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w-new" })])]);
    const fresh = { id: "tk", prompt: "p", model: "m1", operation: "create", units: [{ jobId: null, index: 0, seed: 0, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w-new", size: { width: 1, height: 1 }, error: null, refusal: {} }] } as never;
    const load = vi.fn(async () => { useCreate.setState({ tasks: [fresh] }); });
    useCreate.setState({ loaded: true, loadError: null, models: [model], tasks: [], activeTask: null, load });
    useStore.setState({ section: "queue" });
    await useQueue.getState().open("d");
    expect(load).toHaveBeenCalledOnce();
    expect(useQueue.getState().problem).toBeNull();
    expect(useStore.getState().section).toBe("create");
  });

  it("closes the slide-out panel when it opens Create", async () => {
    await given([task("d", "done", [unit(0, "done", { work: "w" })])]);
    useCreate.setState({ loaded: true, loadError: null, models: [model], modelId: "m1", load: vi.fn(async () => {}) });
    useQueue.setState({ panelOpen: true });
    expect(await useQueue.getState().duplicate("d")).toBe(true);
    expect(useQueue.getState().panelOpen).toBe(false);
  });

  it("asks before it drops a task and sends the order only on the yes", async () => {
    await given([task("cut", "interrupted", [unit(0, "interrupted")])]);
    const { runAction } = await import("../src/components/queue/queueActions");
    runAction("discard", "cut");
    expect(useQueue.getState().confirm).toEqual({ kind: "discard", id: "cut" });
    expect(calls).toEqual([]);
    await useQueue.getState().discard("cut");
    expect(useQueue.getState().confirm).toBeNull();
    expect(calls).toEqual([["discard", "cut"]]);
  });

  it("stops the whole queue through the service's own route once confirmed", async () => {
    await given([waiting("a", [1])]);
    const cancel = vi.spyOn(art, "queueCancel").mockResolvedValue({} as never);
    useQueue.getState().ask({ kind: "stopAll" });
    expect(cancel).not.toHaveBeenCalled();
    await useQueue.getState().stopAll();
    expect(cancel).toHaveBeenCalledOnce();
    expect(useQueue.getState().confirm).toBeNull();
  });

  it("counts what stop-all loses from the service's state: parked tasks too, and a running job that is no picture", () => {
    const state = (over: Partial<QueueState>): QueueState => ({ paused: false, running: null, cancelling: false, waiting: 0, removed: 0, ...over });
    const rows = rowsOf([waiting("a", [1])]);
    expect(stopAllLosses(null, rows)).toEqual({ pictures: 0, tasks: 0, jobs: 0, running: "none" });
    expect(stopAllLosses(state({ waiting: 2, removed: 1 }), rows)).toEqual({ pictures: 1, tasks: 1, jobs: 2, running: "none" });
    expect(stopAllLosses(state({ running: "a-0" }), rowsOf([task("a", "running", [unit(0, "running", { job_id: "a-0" })])])).running).toBe("picture");
    expect(stopAllLosses(state({ running: "train-1" }), rows).running).toBe("other");
  });

  it("counts a batch's pictures as pictures, not as tasks, and names the queue's other jobs apart", () => {
    const state: QueueState = { paused: false, running: "run-0", cancelling: false, waiting: 6, removed: 1 };
    const rows = rowsOf([
      task("run", "running", [unit(0, "running", { job_id: "run-0" }), unit(1, "queued", { job_id: "run-1", position: 0 }), unit(2, "queued", { job_id: "run-2", position: 1 }), unit(3, "queued", { job_id: "run-3", position: 2 })]),
      waiting("batch", [3, 4]),
      task("parked", "removed", [unit(0, "removed", { job_id: "parked-0" })]),
      task("over", "done", [unit(0, "done", { work: "w" })]),
    ]);
    expect(stopAllLosses(state, rows)).toEqual({ pictures: 6, tasks: 3, jobs: 1, running: "picture" });
  });

  it("saves the waiting tasks to a new file in the folder the person picks, and does nothing when the dialog is cancelled", async () => {
    const { api } = await import("../src/lib/api");
    const save = vi.spyOn(art, "queueSave").mockResolvedValue({ path: "C:\\q\\x.json", tasks: 2 });
    const pick = vi.spyOn(api, "pickFolder").mockResolvedValueOnce({ dir: null });
    await useQueue.getState().save();
    expect(save).not.toHaveBeenCalled();
    pick.mockResolvedValueOnce({ dir: "C:\\q" });
    await useQueue.getState().save();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toMatch(/^C:\\q\\art-queue-\d{8}-\d{6}\.json$/);
    expect(useQueue.getState().info).toContain("2");
    pick.mockResolvedValueOnce({ dir: "/home/q/" });
    save.mockRejectedValueOnce(new ArtError("nothing_to_do", "Nothing waits.", {}));
    await useQueue.getState().save();
    expect(save.mock.calls[1][0]).toMatch(/^\/home\/q\/art-queue-/);
    expect(useQueue.getState().problem).toMatchObject({ kind: "refused", code: "nothing_to_do" });
    pick.mockResolvedValueOnce({ dir: "C:\\q" });
    save.mockRejectedValueOnce(new ArtError("queue_file", "The file C:\\q\\x.json exists already.", {}));
    await useQueue.getState().save();
    expect(useQueue.getState().problem).toMatchObject({ kind: "window", code: "queue_file" });
    expect(useQueue.getState().problem?.text).toContain("Pick another folder");
  });

  it("asks before a stop that cancels waiting pictures, naming what is lost, and stops only on the yes", async () => {
    const { runAction } = await import("../src/components/queue/queueActions");
    await given([
      task("w", "queued", [unit(0, "queued", { position: 1 }), unit(1, "queued", { position: 2 })]),
      task("b", "running", [unit(0, "running"), unit(1, "queued", { position: 0 })]),
      task("one", "running", [unit(0, "running")]),
    ]);
    runAction("cancel", "w");
    expect(useQueue.getState().confirm).toEqual({ kind: "stop", id: "w", when: "after_current" });
    runAction("stopNow", "b");
    expect(useQueue.getState().confirm).toEqual({ kind: "stop", id: "b", when: "now" });
    expect(calls).toEqual([]);
    await useQueue.getState().cancel("w");
    expect(useQueue.getState().confirm).toBeNull();
    expect(calls).toEqual([["stop", "w", "after_current"]]);
    runAction("stopAfter", "one");
    await vi.waitFor(() => expect(calls).toEqual([["stop", "w", "after_current"], ["stop", "one", "after_current"]]));
    expect(useQueue.getState().confirm).toBeNull();
  });

  it("shows the stop dialog with the task's name and the pictures lost, and sends the stop on its button", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueWatch } = await import("../src/components/queue/QueueWatch");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await given([task("w", "queued", [unit(0, "queued", { position: 1 }), unit(1, "queued", { position: 2 }), unit(2, "queued", { position: 3 })])]);
    useQueue.setState({ confirm: { kind: "stop", id: "w", when: "after_current" }, panelOpen: false });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(QueueWatch)));
    expect(document.body.textContent).toContain("Stop a lake?");
    expect(document.body.textContent).toContain("cancelled for good: 3");
    const yes = [...document.querySelectorAll("button")].find((one) => one.textContent === "Stop the task");
    await act(async () => { yes?.click(); });
    expect(calls).toContainEqual(["stop", "w", "after_current"]);
    act(() => root.unmount());
    host.remove();
  });

  it("shows the time left of a waiting batch from how long its own made picture took, and of a fresh task from a like one", async () => {
    const read = vi.spyOn(art, "work").mockImplementation(async (id: string) => ({ id, timings: { load_ms: 9000, steps_ms: 8000, decode_ms: 1000 } }) as never);
    const batch = task("batch", "queued", [unit(0, "done", { work: "w-own" }), unit(1, "queued", { position: 1 }), unit(2, "queued", { position: 2 })], { count: 3 });
    const fresh = task("fresh", "queued", [unit(0, "queued", { position: 3 })]);
    await given([batch, fresh]);
    await vi.waitFor(() => expect(useQueue.getState().paces).toEqual({ "w-own": 9 }));
    expect(read).toHaveBeenCalledOnce();
    const rows = rowsOf(useQueue.getState().tasks);
    const row = (id: string) => rows.find((one) => one.id === id) as (typeof rows)[number];
    expect(waitingLeft(row("batch"), rows, useQueue.getState().paces)).toBe(18);
    expect(waitingLeft(row("fresh"), rows, useQueue.getState().paces)).toBe(9);
    expect(paceWorks(row("fresh"), rowsOf([fresh, task("other", "done", [unit(0, "done", { work: "w-big" })], { recipe: recipe({ width: 2048 }) })]))).toEqual([]);
    await useQueue.getState().load();
    expect(read).toHaveBeenCalledOnce();
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(QueueView)));
    expect(host.querySelector('[data-row="batch"] .qu-line')?.textContent).toBe("Waiting · 1 · 1 of 3 · ~20 s left");
    act(() => root.unmount());
    host.remove();
  });

  it("says once why the time left could not be counted and asks again only on Try again", async () => {
    const read = vi.spyOn(art, "work").mockRejectedValue(new ArtError("work_not_found", "No such picture.", {}));
    await given([task("batch", "queued", [unit(0, "done", { work: "w-gone" }), unit(1, "queued", { position: 1 })], { count: 2 })]);
    await vi.waitFor(() => expect(useQueue.getState().problem?.code).toBe("works_unreadable"));
    expect(useQueue.getState().problem?.text).toContain("No such picture.");
    await useQueue.getState().load();
    expect(read).toHaveBeenCalledOnce();
    read.mockResolvedValue({ id: "w-gone", timings: { load_ms: 0, steps_ms: 4000, decode_ms: 0 } } as never);
    await useQueue.getState().again();
    await vi.waitFor(() => expect(useQueue.getState().paces["w-gone"]).toBe(4));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("knows a running task was told to stop after its picture when nothing of it waits and some were cancelled", () => {
    expect(rowsOf([task("r", "running", [unit(0, "running"), unit(1, "cancelled")])])[0].stopping).toBe("after_current");
    expect(rowsOf([task("r", "running", [unit(0, "done"), unit(1, "running")])])[0].stopping).toBeNull();
  });
});

describe("an order given away from the Queue section", () => {
  it("slides the panel out with what came of it, on Create with the panel closed", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { api } = await import("../src/lib/api");
    const { default: QueueWatch } = await import("../src/components/queue/QueueWatch");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("EventSource", class { onmessage = null; close() {} });
    vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [waiting("w", [1])], queue: { paused: false, running: null, cancelling: false, waiting: 1, removed: 0 } });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    vi.spyOn(art, "queuePause").mockRejectedValue(new ArtError("queue_refused", "The queue is busy.", {}));
    vi.spyOn(api, "pickFolder").mockResolvedValue({ dir: "C:\\q" });
    vi.spyOn(art, "queueSave").mockResolvedValue({ path: "C:\\q\\x.json", tasks: 1 });
    useStore.setState({ section: "create" });
    useQueue.setState({ tasks: [], problem: null, info: null, panelOpen: false, loaded: false });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(QueueWatch)));
    expect(host.querySelector("aside")).toBeNull();
    await act(async () => { await useQueue.getState().pause(); });
    await vi.waitFor(() => expect(host.querySelector("[role=alert]")?.textContent).toContain("The queue is busy. [queue_refused]"));
    expect(useStore.getState().section).toBe("create");
    act(() => { useQueue.getState().dismiss(); useQueue.getState().setPanel(false); });
    expect(host.querySelector("aside")).toBeNull();
    await act(async () => { await useQueue.getState().save(); });
    await vi.waitFor(() => expect(host.querySelector("aside")?.textContent).toContain("Waiting tasks saved: 1. File: C:\\q\\x.json"));
    act(() => root.unmount());
    host.remove();
    useStore.setState({ section: "queue" });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stays on the Queue section without sliding the panel out", async () => {
    vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [], queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 } });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    vi.spyOn(art, "queuePause").mockRejectedValue(new ArtError("queue_refused", "The queue is busy.", {}));
    useStore.setState({ section: "queue" });
    useQueue.setState({ problem: null, panelOpen: false });
    await useQueue.getState().pause();
    expect(useQueue.getState().problem).toMatchObject({ code: "queue_refused" });
    expect(useQueue.getState().panelOpen).toBe(false);
    vi.restoreAllMocks();
  });

  it("reads Create again when Try again follows a failed read of Create", async () => {
    const load = vi.fn(async () => { useCreate.setState({ loaded: true, loadError: null }); });
    useCreate.setState({ loaded: false, loadError: "down", load });
    useQueue.setState({ problem: { kind: "unreachable", code: "create_unreadable", text: "down" } });
    await useQueue.getState().again();
    expect(load).toHaveBeenCalledOnce();
    expect(useQueue.getState().problem).toBeNull();
  });
});

describe("the keys of the list", () => {
  it("keep the Enter and the arrows to themselves, so Create behind the panel does not start a task", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("EventSource", class { onmessage = null; close() {} });
    vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [], queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 } });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    useQueue.setState({ tasks: [waiting("w", [1])], selected: "w", loaded: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(QueueView)));
    const seenByWindow = vi.fn();
    window.addEventListener("keydown", seenByWindow);
    const list = host.querySelector("ul") as HTMLElement;
    for (const key of ["Enter", "ArrowDown", "ArrowUp"]) {
      const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true });
      act(() => { list.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    }
    expect(seenByWindow).not.toHaveBeenCalled();
    window.removeEventListener("keydown", seenByWindow);
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("do not take the Enter pressed on a button of a row", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { default: QueueView } = await import("../src/components/queue/QueueView");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("EventSource", class { onmessage = null; close() {} });
    const repeat = vi.spyOn(art, "taskRepeat").mockResolvedValue({} as never);
    vi.spyOn(art, "queueTasks").mockResolvedValue({ tasks: [], queue: { paused: false, running: null, cancelling: false, waiting: 0, removed: 0 } });
    vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
    const open = vi.spyOn(art, "work");
    useQueue.setState({ tasks: [task("d", "done", [unit(0, "done", { work: "w" })])], selected: "d", loaded: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(QueueView)));
    const button = [...host.querySelectorAll("button")].find((one) => one.textContent === "Repeat");
    expect(button).toBeDefined();
    const enter = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    act(() => { button?.dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
    const list = host.querySelector("ul") as HTMLElement;
    const own = new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true });
    act(() => { list.dispatchEvent(own); });
    expect(own.defaultPrevented).toBe(true);
    expect(repeat).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
