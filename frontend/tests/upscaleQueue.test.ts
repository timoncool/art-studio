import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, followJob, type ArtJobEvent } from "../src/lib/art";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { shownOf } from "../src/components/create/taskViews";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import type { UpscaleRequest } from "../src/components/upscale/upscaleState";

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
    submitting: false, submitError: null, lineage: {}, marks: {},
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
  expect(followJob).toHaveBeenCalledExactlyOnceWith("upscale-job", expect.any(Function));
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
