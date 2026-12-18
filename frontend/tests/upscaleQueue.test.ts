import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, followJob, type ArtJobEvent, type QueueTask, type Work } from "../src/lib/art";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { shownOf } from "../src/components/create/taskViews";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { useQueue } from "../src/components/queue/queueStore";
import type { UpscaleRequest } from "../src/components/upscale/upscaleState";
import { useStore } from "../src/store";

vi.mock(import("../src/lib/art"), async (original) => ({
  ...await original(),
  followJob: vi.fn(() => () => {}),
}));

const request: UpscaleRequest = {
  kind: "image_upscale", source_work: "source-work", mode: "fast", scale: { kind: "factor", factor: 2 },
};
const expected = { width: 1024, height: 768 };
const answer = { id: "upscale-task", units: [{ job_id: "upscale-job", index: 0, seed: 7 }] };
const done: ArtJobEvent = { type: "done", result: { work: "enlarged-work", width: 1020, height: 764, seed: 8 } };
const project = "original-project";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function finishedTask(id: string, work: string, owner: string): TaskView {
  return {
    id, project: owner, prompt: "", model: "", operation: "create", source: null,
    units: [{
      index: 0, jobId: null, seed: 1, status: "done", position: null, stage: null,
      step: 0, steps: 0, pct: 100, frame: 0, work, size: { width: 512, height: 384 }, error: null, refusal: {},
    }],
  };
}

const source = finishedTask("source-task", request.source_work, project);
const next = finishedTask("next-task", "next-work", "next-project");
let previousCreate: ReturnType<typeof useCreate.getState>;
let previousProject: string | null;

beforeEach(() => {
  previousCreate = useCreate.getState();
  previousProject = currentProjectId();
  setCurrentProjectId(project);
  useCreate.setState({
    tasks: [source, next], activeTask: source.id, activeUnit: 0, held: null, viewing: null,
    submitting: false, submitError: null, lineage: {}, marks: {}, mode: null, upscaleRestore: null,
  });
  vi.mocked(followJob).mockClear();
  vi.spyOn(art, "createUpscale").mockResolvedValue(answer);
});

afterEach(() => {
  useCreate.setState(previousCreate, true);
  setCurrentProjectId(previousProject);
  vi.restoreAllMocks();
});

function finishUpscale(): void {
  expect(followJob).toHaveBeenCalledExactlyOnceWith("upscale-job", expect.any(Function), expect.objectContaining({ task: expect.any(String), size: expect.any(Object) }));
  vi.mocked(followJob).mock.calls[0][1](done);
}

describe("the upscale job in the Create queue", () => {
  it("uses predicted dimensions until the terminal job supplies the saved work and its dimensions", async () => {
    expect(await useCreate.getState().queueUpscale(request, expected, project, true)).toBe(true);
    expect(art.createUpscale).toHaveBeenCalledExactlyOnceWith(request, { ahead: true, project });
    const state = useCreate.getState();
    expect(state.tasks[0]).toMatchObject({
      id: answer.id, source: request.source_work, operation: "upscale", project,
      units: [{ index: 0, jobId: "upscale-job", status: "queued", size: expected, work: null }],
    });
    expect(state.tasks[0].units).toHaveLength(1);
    expect(shownOf(state).unit?.work).toBe(request.source_work);

    finishUpscale();
    const finished = useCreate.getState();
    expect(shownOf(finished).unit).toMatchObject({
      status: "done", work: "enlarged-work", size: { width: 1020, height: 764 }, seed: 8,
    });
    expect(finished.lineage["enlarged-work"]).toEqual({ parent: request.source_work, operation: "upscale" });
  });

  it.each(["project", "selection"] as const)("keeps a changed %s when an earlier request replies", async (change) => {
    const reply = deferred<typeof answer>();
    vi.mocked(art.createUpscale).mockReturnValueOnce(reply.promise);
    const pending = useCreate.getState().queueUpscale(request, expected, project, false);
    if (change === "project") setCurrentProjectId("next-project");
    else useCreate.getState().select(next.id);
    const selected = useCreate.getState().activeTask;

    reply.resolve(answer);
    expect(await pending).toBe(true);
    expect(useCreate.getState()).toMatchObject({ activeTask: selected, held: null });
    finishUpscale();
    expect(useCreate.getState()).toMatchObject({ activeTask: selected, held: null });
    expect(useCreate.getState().tasks[0].units[0].work).toBe("enlarged-work");
  });

  it("keeps the refusal without inserting or following a task", async () => {
    vi.mocked(art.createUpscale).mockRejectedValueOnce(new ArtError("upscale_not_larger", "Choose a larger size.", {}));
    expect(await useCreate.getState().queueUpscale(request, expected, project, false)).toBe(false);
    expect(useCreate.getState()).toMatchObject({
      tasks: [source, next], activeTask: source.id, held: null, submitting: false, submitError: "Choose a larger size.",
    });
    expect(followJob).not.toHaveBeenCalled();
  });

  it("rejects a server reply with no usable job ID", async () => {
    vi.mocked(art.createUpscale).mockResolvedValueOnce({ ...answer, units: [{ ...answer.units[0], job_id: "" }] });
    expect(await useCreate.getState().queueUpscale(request, expected, project, false)).toBe(false);
    expect(useCreate.getState()).toMatchObject({ tasks: [source, next], activeTask: source.id, held: null, submitting: false });
    expect(followJob).not.toHaveBeenCalled();
  });

  it("submits once while an upscale request is waiting for its reply", async () => {
    const reply = deferred<typeof answer>();
    vi.mocked(art.createUpscale).mockReturnValueOnce(reply.promise);
    const pending = useCreate.getState().queueUpscale(request, expected, project, false);
    expect(await useCreate.getState().queueUpscale(request, expected, project, false)).toBe(false);
    reply.resolve(answer);
    expect(await pending).toBe(true);
    expect(art.createUpscale).toHaveBeenCalledTimes(1);
    expect(useCreate.getState().tasks.filter((task) => task.id === answer.id)).toHaveLength(1);
  });
});

const saved = {
  kind: "image_upscale", operation: "upscale", source_work: request.source_work, source: { work: request.source_work },
  mode: "huge", scale: { kind: "factor", factor: 4 }, tile: 1024, overlap: 96,
  options: {
    model: "recorded-refiner", strength: 0.625, prompt: "", negative: null, steps: null, seed: null,
    guidance: null, sampler: null, scheduler: null, loras: [], raw: {},
  },
};

function queued(recipe: unknown): QueueTask {
  // The queue's wire recipe can contain the tagged Upscale shape rather than a Create recipe.
  return { id: "old-upscale", status: "done", count: 1, units: [], recipe: recipe as QueueTask["recipe"] };
}

describe("opening a queued Upscale in Create", () => {
  let previousQueue: ReturnType<typeof useQueue.getState>;
  let previousSection: ReturnType<typeof useStore.getState>["section"];

  beforeEach(() => {
    previousQueue = useQueue.getState();
    previousSection = useStore.getState().section;
    useStore.setState({ section: "queue" });
    useCreate.setState({ loaded: true, loadError: null, models: [], modelId: null, prompt: "Draft to keep", activeTask: next.id });
    useQueue.setState({ tasks: [queued(saved)], asked: {}, problem: null });
  });

  afterEach(() => {
    useQueue.setState(previousQueue, true);
    useStore.setState({ section: previousSection });
  });

  it("restores a canonical ×4 Huge recipe with defaults in the server record without submitting", async () => {
    const legacySend = vi.spyOn(art, "create");
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(true);
    expect(useStore.getState().section).toBe("create");
    expect(useCreate.getState()).toMatchObject({
      mode: "upscale", activeTask: source.id, activeUnit: 0, prompt: "Draft to keep",
      upscaleRestore: {
        workId: request.source_work, partial: false,
        draft: {
          mode: "huge", scale: { kind: "factor", factor: 4 }, model: "recorded-refiner", strength: 0.625, tile: 1024, overlap: 96,
        },
      },
    });
    expect(legacySend).not.toHaveBeenCalled();
    expect(art.createUpscale).not.toHaveBeenCalled();
    useCreate.getState().setMode(null);
    expect(useCreate.getState().upscaleRestore).toBeNull();
  });

  it("restores an explicit resize box and discloses unsupported recorded options", async () => {
    useQueue.setState({ tasks: [queued({
      ...saved, mode: "detail", scale: { kind: "size", width: 3072, height: 2048 }, tile: null, overlap: null,
      options: { ...saved.options, steps: 5, seed: 23, prompt: "recorded redraw prompt" },
    })] });
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(true);
    expect(useCreate.getState().upscaleRestore).toMatchObject({
      partial: true,
      draft: { mode: "detail", scale: { kind: "size", width: 3072, height: 2048 }, model: "recorded-refiner", strength: 0.625 },
    });
    expect(useCreate.getState().prompt).toBe("Draft to keep");
  });

  it("restores the recorded source dimensions without submitting", async () => {
    const scale = { kind: "source_size", width: 512, height: 384 };
    useQueue.setState({ tasks: [queued({ ...saved, scale })] });
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(true);
    expect(useCreate.getState().upscaleRestore).toMatchObject({
      workId: request.source_work, draft: { scale },
    });
    expect(art.createUpscale).not.toHaveBeenCalled();
  });

  it.each([
    { ...saved, scale: null },
    { ...saved, scale: { kind: "source_size", width: 0, height: 384 } },
    { ...saved, scale: { kind: "factor", factor: 3 } },
    { ...saved, options: null },
    { ...saved, source: { work: "different-work" } },
  ])("refuses an incomplete or unsupported saved recipe without a legacy fallback", async (recipe) => {
    useQueue.setState({ tasks: [queued(recipe)] });
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(false);
    expect(useQueue.getState().problem?.code).toBe("form_upscale_recipe");
    expect(useStore.getState().section).toBe("queue");
    expect(useCreate.getState()).toMatchObject({ mode: null, upscaleRestore: null, activeTask: next.id, prompt: "Draft to keep" });
    expect(art.createUpscale).not.toHaveBeenCalled();
  });

  const librarySource: Work = {
    id: request.source_work, created_at: 1, file: "source.png", width: 512, height: 384, recipe: { model: "old" },
    origin: { engine: "test", engine_version: "1", model: "old", family: "test", place: "local", seed: 1, settings: {} },
    prompt: "Stored prompt", operation: "create", timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
    favorite: false, disliked: false, project,
  };

  it("can load the exact source from the Library beyond the Create history", async () => {
    useCreate.setState({ tasks: [next] });
    const read = vi.spyOn(art, "work").mockResolvedValue(librarySource);
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith(request.source_work);
    expect(shownOf(useCreate.getState()).unit?.work).toBe(request.source_work);
    expect(useCreate.getState().prompt).toBe("Draft to keep");
  });

  it("refuses a missing source and does not substitute the work on screen", async () => {
    useCreate.setState({ tasks: [next] });
    vi.spyOn(art, "work").mockRejectedValue(new TypeError("No original"));
    expect(await useQueue.getState().duplicate("old-upscale")).toBe(false);
    expect(useQueue.getState().problem?.code).toBe("form_source");
    expect(shownOf(useCreate.getState()).unit?.work).toBe("next-work");
    expect(useCreate.getState().upscaleRestore).toBeNull();
  });

  it("ignores the older source read if the project changes during restore", async () => {
    useCreate.setState({ tasks: [next] });
    const reply = deferred<Work>();
    const read = vi.spyOn(art, "work").mockReturnValue(reply.promise);
    const pending = useQueue.getState().duplicate("old-upscale");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    setCurrentProjectId("next-project");
    reply.resolve(librarySource);
    expect(await pending).toBe(false);
    expect(useStore.getState().section).toBe("queue");
    expect(useCreate.getState()).toMatchObject({ tasks: [next], mode: null, upscaleRestore: null });
  });
});
