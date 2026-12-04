import { describe, expect, it, vi } from "vitest";
import type { Work, WorkSummary } from "../src/lib/art";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import {
  activeAfter, batchFor, cellOf, extendTo, extensionOf, feedKey, viewingAfter, marksToFlip, menuFor, mergedTasks, NO_SELECTION, orderOf, pick, pruned, repeatRecipe, selectAll, shownWork,
  similarRecipe, stepsOf, summaryOf, toggle, withoutWorks, worksOf,
} from "../src/components/create/feedLogic";

const unit = (patch: Partial<UnitView> = {}): UnitView => ({
  jobId: "j", index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
  work: null, size: { width: 512, height: 512 }, error: null, refusal: {}, ...patch,
});
const task = (id: string, units: Partial<UnitView>[]): TaskView => ({
  id, prompt: id, model: "m", operation: "create", units: units.map((one, index) => unit({ index, ...one })),
});
const key = (name: string, extra: Partial<KeyboardEvent> = {}) => ({ key: name, code: "", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
const order = ["a", "b", "c", "d", "e"];
const foundWork = (id: string): WorkSummary => ({
  id, created_at: 1, width: 512, height: 512, prompt: id, operation: "create",
  model: "m", seed: 1, parent: null, task: null, favorite: false, disliked: false,
});

describe("cellOf", () => {
  it("shows the live step of a running picture and the earliest place of the waiting ones", () => {
    const cell = cellOf(task("t", [{ status: "running", step: 3, steps: 8 }, { status: "queued", position: 4 }, { status: "queued", position: 2 }]));
    expect(cell.phase).toBe("running");
    expect(cell.running?.step).toBe(3);
    expect(cell.place).toBe(2);
  });
  it("waits while nothing runs and something is queued", () => {
    expect(cellOf(task("t", [{ status: "queued", position: 1 }])).phase).toBe("waiting");
  });
  it("fails only when no picture was made", () => {
    expect(cellOf(task("t", [{ status: "error", error: "x" }])).phase).toBe("failed");
    const mixed = cellOf(task("t", [{ status: "error", error: "x" }, { status: "done", work: "w1" }]));
    expect(mixed.phase).toBe("done");
    expect(mixed.failed).toBe(1);
    expect(mixed.works).toEqual(["w1"]);
  });
  it("has no place when the queue gave none", () => {
    expect(cellOf(task("t", [{ status: "queued", position: null }])).place).toBeNull();
  });
});

describe("selection", () => {
  it("toggles one cell with Ctrl and keeps the feed's order", () => {
    let selection = pick(NO_SELECTION, order, "c", { ctrl: true, shift: false });
    selection = pick(selection, order, "a", { ctrl: true, shift: false });
    expect(selection.cells).toEqual(["a", "c"]);
    selection = pick(selection, order, "c", { ctrl: true, shift: false });
    expect(selection.cells).toEqual(["a"]);
  });
  it("takes the range from the anchor with Shift, both ways", () => {
    const first = pick(NO_SELECTION, order, "b", { ctrl: true, shift: false });
    expect(pick(first, order, "d", { ctrl: false, shift: true }).cells).toEqual(["b", "c", "d"]);
    expect(pick(first, order, "a", { ctrl: false, shift: true }).cells).toEqual(["a", "b"]);
  });
  it("adds the range to what is selected with Ctrl and Shift", () => {
    const base = { cells: ["a", "b"], anchor: "d" };
    expect(pick(base, order, "e", { ctrl: true, shift: true }).cells).toEqual(["a", "b", "d", "e"]);
  });
  it("takes the one cell for a Shift click without an anchor and without a focused cell", () => {
    expect(pick(NO_SELECTION, order, "c", { ctrl: false, shift: true })).toEqual({ cells: ["c"], anchor: "c" });
  });
  it("takes the range from the focused cell for a Shift click without an anchor", () => {
    expect(pick(NO_SELECTION, order, "c", { ctrl: false, shift: true }, "a")).toEqual({ cells: ["a", "b", "c"], anchor: "a" });
    expect(pick({ cells: ["d"], anchor: "d" }, order, "b", { ctrl: false, shift: true }, "a").anchor).toBe("d");
  });
  it("extends from the anchor as the focus moves", () => {
    const start = toggle(NO_SELECTION, order, "b");
    expect(extendTo(start, order, "b", "c").cells).toEqual(["b", "c"]);
    expect(extendTo(start, order, "b", "a").cells).toEqual(["a", "b"]);
  });
  it("selects everything and prunes what the feed lost", () => {
    expect(selectAll(order).cells).toEqual(order);
    const lost = pruned({ cells: ["a", "x", "c"], anchor: "x" }, order);
    expect(lost).toEqual({ cells: ["a", "c"], anchor: "a" });
    const same = { cells: ["a"], anchor: "a" };
    expect(pruned(same, order)).toBe(same);
  });
});

describe("feedKey", () => {
  it("walks the cells with the arrows and stops at the ends", () => {
    expect(feedKey(order, "b", key("ArrowDown"), false)).toEqual({ do: "focus", id: "c", extend: false });
    expect(feedKey(order, "e", key("ArrowDown"), false)).toEqual({ do: "focus", id: "e", extend: false });
    expect(feedKey(order, "a", key("ArrowUp"), false)).toEqual({ do: "focus", id: "a", extend: false });
    expect(feedKey(order, "c", key("End"), false)).toEqual({ do: "focus", id: "e", extend: false });
    expect(feedKey(order, "c", key("ArrowDown", { shiftKey: true }), false)).toEqual({ do: "focus", id: "d", extend: true });
  });
  it("upscales with U, makes similar with V and edits with E, by the physical key and without modifiers", () => {
    expect(feedKey(order, "c", key("u", { code: "KeyU" }), false)).toEqual({ do: "item", item: "upscale", id: "c" });
    expect(feedKey(order, "c", key("м", { code: "KeyV" }), false)).toEqual({ do: "item", item: "similar", id: "c" });
    expect(feedKey(order, "c", key("e", { code: "KeyE" }), false)).toEqual({ do: "item", item: "edit", id: "c" });
    expect(feedKey(order, "c", key("v", { code: "KeyV", ctrlKey: true }), false)).toBeNull();
    expect(feedKey(order, "c", key("U", { code: "KeyU", shiftKey: true }), false)).toBeNull();
  });
  it("marks with Space, opens with Enter, deletes with Delete", () => {
    expect(feedKey(order, "c", key(" "), false)).toEqual({ do: "toggle", id: "c" });
    expect(feedKey(order, "c", key("Enter"), false)).toEqual({ do: "open", id: "c" });
    expect(feedKey(order, "c", key("Delete"), false)).toEqual({ do: "remove" });
  });
  it("clears with Esc only while something is selected, selects all with Ctrl+A", () => {
    expect(feedKey(order, "c", key("Escape"), true)).toEqual({ do: "clear" });
    expect(feedKey(order, "c", key("Escape"), false)).toBeNull();
    expect(feedKey(order, "c", key("a", { ctrlKey: true, code: "KeyA" }), false)).toEqual({ do: "all" });
    expect(feedKey(order, "c", key("ф", { ctrlKey: true, code: "KeyA" }), false)).toEqual({ do: "all" });
    expect(feedKey(order, "c", key("a", { code: "KeyA" }), false)).toBeNull();
  });
  it("leaves Alt combinations and an empty feed alone", () => {
    expect(feedKey(order, "c", key("ArrowDown", { altKey: true }), false)).toBeNull();
    expect(feedKey([], null, key("ArrowDown"), false)).toBeNull();
  });
  it("starts from the first cell when the focus is not in the feed", () => {
    expect(feedKey(order, null, key(" "), false)).toEqual({ do: "toggle", id: "a" });
  });
});

describe("the order of tasks and search results", () => {
  const tasks = [
    task("completed", [{ work: "completed-picture" }]),
    task("waiting", [{ status: "queued" }]),
    task("active", [{ work: "shown" }, { work: "another-picture" }, { status: "running" }]),
    task("failed", [{ status: "error" }]),
  ];
  const found = ["match", "shown", "hidden", "another-picture", "completed-picture", "match"].map(foundWork);

  it("keeps the original task order outside search", () => {
    expect(orderOf(tasks, found, ["hidden"], false)).toEqual(["completed", "waiting", "active", "failed"]);
  });

  it("leads with live tasks and only adds distinct visible matches in result order", () => {
    expect(orderOf(tasks, found, ["hidden"], true)).toEqual([
      "waiting", "active", "work:match", "work:another-picture", "work:completed-picture",
    ]);
    expect(orderOf(tasks, [], [], true)).toEqual(["waiting", "active"]);
  });
});

describe("works of selected cells", () => {
  const tasks = [task("t1", [{ work: "w1" }, { work: "w2" }]), task("t2", [{ work: "w3" }, { status: "running" }]), task("t3", [{ status: "queued" }])];
  it("are the finished pictures of every selected task, in the feed's order", () => {
    expect(worksOf(tasks, ["t2", "t1"])).toEqual(["w1", "w2", "w3"]);
    expect(worksOf(tasks, ["t3"])).toEqual([]);
    expect(shownWork(tasks[1])).toBe("w3");
  });
  it("adds only exact selected matches after the finished works of selected tasks", () => {
    const found = ["first", "w3", "second", "first"].map(foundWork);
    expect(worksOf(tasks, ["work:second", "t2", "work:w3", "work:unknown", "work:first", "t3"], found))
      .toEqual(["w3", "first", "second"]);
    expect(worksOf(tasks, ["work:second"], found)).toEqual(["second"]);
    expect(worksOf(tasks, ["work:unknown", "second", "work:w1"], found)).toEqual([]);
    expect(worksOf(tasks, ["work:w3"])).toEqual([]);
  });
  it("leave the feed without the deleted ones, and a task without pictures goes", () => {
    const left = withoutWorks(tasks, ["w1", "w3"]);
    expect(left.map((one) => one.id)).toEqual(["t1", "t2", "t3"]);
    expect(left[0].units.map((one) => one.work)).toEqual(["w2"]);
    expect(left[1].units.map((one) => one.status)).toEqual(["running"]);
    expect(withoutWorks(tasks, ["w1", "w2"]).map((one) => one.id)).toEqual(["t2", "t3"]);
    expect(withoutWorks(tasks, [])).toBe(tasks);
  });
});

describe("batchFor", () => {
  it("offers the five actions of the bar", () => {
    expect(batchFor(2, true).map((item) => item.id)).toEqual(["like", "dislike", "reference", "download", "remove"]);
    expect(batchFor(2, true).every((item) => item.enabled)).toBe(true);
  });
  it("dims the reference action with its reason while the section is not there", () => {
    const reference = batchFor(2, false).find((item) => item.id === "reference");
    expect(reference).toEqual({ id: "reference", enabled: false, reason: "create.feed.referencesMissing" });
    expect(batchFor(2, false).filter((item) => !item.enabled)).toHaveLength(1);
  });
  it("dims everything when no picture is finished", () => {
    expect(batchFor(0, true).every((item) => !item.enabled && item.reason === "create.feed.nothingFinished")).toBe(true);
  });
});

describe("marksToFlip", () => {
  const marks = { a: { favorite: true, disliked: false }, b: { favorite: false, disliked: false } };
  it("flips only the works that lack the mark", () => {
    expect(marksToFlip(["a", "b"], marks, "favorite")).toEqual(["b"]);
  });
  it("takes the mark off all when all have it", () => {
    expect(marksToFlip(["a"], marks, "favorite")).toEqual(["a"]);
  });
  it("treats an unknown work as unmarked", () => {
    expect(marksToFlip(["z"], marks, "disliked")).toEqual(["z"]);
  });
});

describe("menuFor", () => {
  const all = (facts: Parameters<typeof menuFor>[0]) => Object.fromEntries(menuFor(facts).flatMap((group) => group.items).map((item) => [item.id, item]));
  it("keeps the groups in order: Continue, Use as, Repeat, the rest", () => {
    expect(menuFor({ canUpscale: true, canExtend: true, referencesReady: true, fromWords: true, sizeKnown: true }).map((group) => group.id)).toEqual(["continue", "use", "repeat", "other"]);
  });
  it("dims the canvas and control items with the stage that brings them", () => {
    const items = all({ canUpscale: true, canExtend: true, referencesReady: true, fromWords: true, sizeKnown: true });
    expect(items.edit).toEqual({ id: "edit", enabled: false, reason: "create.feed.stage5" });
    expect(items.control).toEqual({ id: "control", enabled: false, reason: "create.feed.stage6" });
    expect(items.upscale.enabled).toBe(true);
    expect(items.reference.enabled).toBe(true);
    expect(items.size).toEqual({ id: "size", enabled: true, reason: null });
  });
  it("dims what the model or the form cannot do, with the reason", () => {
    const items = all({ canUpscale: false, canExtend: false, referencesReady: false, fromWords: false, sizeKnown: false });
    expect(items.upscale.reason).toBe("create.modelCant");
    expect(items.extend.reason).toBe("create.modelCant");
    expect(items.reference.reason).toBe("create.feed.referencesMissing");
    expect(items.prompt.reason).toBe("create.feed.notFromWords");
    expect(items.promptOnly.reason).toBe("create.feed.notFromWords");
    expect(items.size.reason).toBe("create.feed.sizeUnknown");
    expect(items.similar.enabled && items.seed.enabled && items.open.enabled && items.download.enabled && items.remove.enabled).toBe(true);
  });
  it("carries every item of the row: new project, template and compare are present and dimmed, the gallery works", () => {
    const items = all({ canUpscale: true, canExtend: true, referencesReady: true, fromWords: true, sizeKnown: true });
    expect(items.newProject.reason).toBe("create.feed.stage5");
    for (const id of ["template", "compare"] as const) expect(items[id]).toEqual({ id, enabled: false, reason: "create.soon" });
    expect(items.gallery).toEqual({ id: "gallery", enabled: true, reason: null });
  });
});

describe("viewingAfter", () => {
  const tasks = [task("t1", [{ work: "w1" }, { work: "w2" }, { work: "w3" }])];
  it("keeps the picture that stays", () => {
    expect(viewingAfter(tasks, "w2", ["w1"])).toBe("w2");
    expect(viewingAfter(tasks, null, ["w1"])).toBeNull();
  });
  it("takes the next picture of the task, else the previous, else none", () => {
    expect(viewingAfter(tasks, "w1", ["w1"])).toBe("w2");
    expect(viewingAfter(tasks, "w3", ["w3"])).toBe("w2");
    expect(viewingAfter(tasks, "w2", ["w2", "w3"])).toBe("w1");
    expect(viewingAfter(tasks, "w2", ["w1", "w2", "w3"])).toBeNull();
  });
});

describe("extensionOf", () => {
  it("names the real format of the picture and refuses a type that is not a picture", () => {
    expect(extensionOf("image/png")).toBe("png");
    expect(extensionOf("image/jpeg; charset=binary")).toBe("jpg");
    expect(extensionOf("image/webp")).toBe("webp");
    expect(extensionOf("text/html")).toBeNull();
  });
});

describe("activeAfter", () => {
  const tasks = [task("t1", [{ work: "w1" }, { work: "w2" }]), task("t2", [{ work: "w3" }])];
  it("keeps the picture on screen when it is not among the gone", () => {
    expect(activeAfter(tasks, { task: "t1", unit: 1 }, ["w1"])).toEqual({ task: "t1", unit: 1, moved: false });
  });
  it("moves to the first picture left of the task when the one on screen goes", () => {
    expect(activeAfter(tasks, { task: "t1", unit: 0 }, ["w1"])).toEqual({ task: "t1", unit: 1, moved: true });
  });
  it("moves to the first task when the whole task goes, and to nothing when nothing is left", () => {
    expect(activeAfter(tasks, { task: "t1", unit: 0 }, ["w1", "w2"])).toEqual({ task: "t2", unit: 0, moved: true });
    expect(activeAfter(tasks, { task: "t1", unit: 0 }, ["w1", "w2", "w3"])).toEqual({ task: null, unit: 0, moved: true });
  });
  it("takes the first picture for an index the task does not have", () => {
    expect(activeAfter(tasks, { task: "t2", unit: 5 }, ["w3"]).moved).toBe(true);
  });
});

describe("stepsOf", () => {
  const lineage = {
    a: { parent: null, operation: "create" },
    b: { parent: "a", operation: "upscale" },
    c: { parent: "b", operation: "extend" },
  };
  it("lists the steps from the source to the work", () => {
    expect(stepsOf("c", lineage)).toEqual({ steps: [{ work: "a", operation: "create" }, { work: "b", operation: "upscale" }, { work: "c", operation: "extend" }], missing: null });
    expect(stepsOf("a", lineage).steps).toHaveLength(1);
  });
  it("names the parent that is not known yet so it can be read", () => {
    expect(stepsOf("d", { d: { parent: "gone", operation: "extend" } })).toEqual({ steps: [{ work: "d", operation: "extend" }], missing: "gone" });
    expect(stepsOf("z", lineage)).toEqual({ steps: [], missing: "z" });
  });
  it("stops at a loop", () => {
    const loop = { x: { parent: "y", operation: "upscale" }, y: { parent: "x", operation: "create" } };
    expect(stepsOf("x", loop)).toEqual({ steps: [{ work: "y", operation: "create" }, { work: "x", operation: "upscale" }], missing: null });
  });
});

const read = (patch: Partial<Work> = {}): Work => ({
  id: "w2", created_at: 5, file: "f", width: 1024, height: 768, prompt: "a lake", operation: "create",
  recipe: { model: "m1", prompt: "a lake", seed: 100, count: 4, steps: 20 },
  origin: { engine: "e", engine_version: "1", model: "m1", family: "f", place: "local", seed: 102, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 }, favorite: false, disliked: false, ...patch,
});

describe("recipes of a step", () => {
  it("repeat gives the step's own seed and one picture", () => {
    expect(repeatRecipe(read())).toMatchObject({ model: "m1", prompt: "a lake", seed: 102, count: 1, steps: 20 });
  });
  it("posts a saved Fill with its recipe seed when repeating a feed step", async () => {
    const recipe = {
      kind: "region_edit", operation: "fill", model: "m1", source_work: "source", mask_input: "mask",
      options: { model: "m1", prompt: "a lake", seed: 7 },
    };
    const work = read({ operation: "fill" });
    const saved = { ...work, recipe, origin: { ...work.origin, seed: 108 } };
    const posts: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/works/w2") && (init.method ?? "GET") === "GET") return Response.json(saved);
      if (url.endsWith("/tasks") && init.method === "POST") {
        posts.push(JSON.parse(init.body as string));
        return Response.json({ id: "fill-repeat", recipe, units: [{ index: 0, job_id: "fill-job", seed: 7 }] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const beforeCreate = useCreate.getState();
    const beforeFeed = useFeed.getState();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("EventSource", class { onmessage: unknown = null; close() {} });
    try {
      await useFeed.getState().repeatStep(saved.id);

      expect(useCreate.getState().tasks[0]?.id).toBe("fill-repeat");
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ kind: "region_edit", count: 1, options: { seed: 7 } });
      expect(Object.hasOwn(posts[0], "seed")).toBe(false);
    } finally {
      useCreate.setState(beforeCreate);
      useFeed.setState(beforeFeed);
      vi.unstubAllGlobals();
    }
  });
  it("similar keeps the prompt and settings and leaves the seed to the service", () => {
    const made = similarRecipe(read());
    expect(made.seed).toBeUndefined();
    expect(made).toMatchObject({ prompt: "a lake", steps: 20, count: 1 });
  });
});

describe("a work the feed has not loaded", () => {
  it("becomes the line of the feed from the whole work", () => {
    expect(summaryOf(read({ parent: { work: "w1", relation: "upscale" }, task: "t9", favorite: true }))).toMatchObject({
      id: "w2", model: "m1", seed: 102, parent: "w1", task: "t9", favorite: true, width: 1024,
    });
  });
  it("joins a known task as a new picture and an unknown one behind", () => {
    const have = [task("t1", [{ work: "w1" }])];
    const merged = mergedTasks(have, [task("t1", [{ work: "w1" }, { work: "w5" }]), task("t7", [{ work: "w7" }])]);
    expect(merged.map((one) => one.id)).toEqual(["t1", "t7"]);
    expect(merged[0].units.map((one) => [one.work, one.index])).toEqual([["w1", 0], ["w5", 1]]);
    expect(have[0].units).toHaveLength(1);
  });
});
