import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stage from "../src/components/create/Stage";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { applied, shownOf } from "../src/components/create/taskViews";
import { art, type ArtJobEvent, type ModelCard } from "../src/lib/art";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const previewModel: ModelCard = {
  id: "preview-model", name: "Preview model", engine: "mock", engine_name: "Mock", family: "f", place: "local",
  unavailable: null, components: [], params: [],
  caps: { create: true, refine: true, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: true, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};
const noPreviewModel: ModelCard = {
  ...previewModel, id: "no-preview-model", name: "No preview", caps: { ...previewModel.caps, preview: false },
};
const running = {
  jobId: "running-job", index: 0, seed: 1, status: "running", position: null, stage: "sampling",
  step: 5, steps: 20, pct: 25, frame: 0, work: null, size: { width: 1024, height: 1024 }, error: null, refusal: {},
} satisfies UnitView;
const task: TaskView = {
  id: "running-task", prompt: "a lighthouse at dusk", model: previewModel.id, operation: "create", units: [running],
};
const waiting = "Waiting for the first preview";
const i18n = createInstance();
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/engine/settings") return Response.json({ selection: { preview_mode: "proj" } });
    if (path === "/jobs") return Response.json({ jobs: [] });
    // These tests assert stage transitions and frame numbers, not RGB decoding.
    return Response.json({ error: "no_preview" }, { status: 404 });
  }));
  useCreate.setState(useCreate.getInitialState(), true);
  useCreate.setState({ models: [previewModel, noPreviewModel], modelId: noPreviewModel.id });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  // Dropping one watch can promote a queued job into the two SSE slots.
  // Drain every subscription before restoring the network globals.
  useCreate.setState(useCreate.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function StageFixture() {
  return createElement(Stage, shownOf(useCreate()));
}

function render(unit: UnitView, view = task, otherTasks: TaskView[] = []) {
  act(() => {
    useCreate.setState({ tasks: [{ ...view, units: [unit, ...view.units.filter((one) => one.index !== unit.index)] }, ...otherTasks], activeTask: view.id, activeUnit: unit.index });
    root.render(createElement(I18nextProvider, { i18n }, createElement(StageFixture)));
  });
}

describe("waiting for the first preview on the Create stage", () => {
  it("announces waiting while queued and running and clears it at the active job's first frame", () => {
    render({ ...running, status: "queued" });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(waiting);

    const other = { ...running, index: 1, jobId: "other-job" };
    render(running, { ...task, units: [running, applied(other, { type: "progress", preview: 2 })] });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(waiting);
    expect(host.querySelector(".cr-glab")?.textContent).toContain(
      i18n.t("create.launch.stepOf", { step: running.step, steps: running.steps }),
    );
    expect(host.querySelector('.cr-bar, [role="timer"]')).toBeNull();
    expect(host.querySelector(".cr-preview-pending")).not.toBeNull();
    expect(host.querySelector(".cr-hero canvas")).toBeNull();
    expect(host.querySelector(".cr-frame")).toBeNull();

    act(() => useCreate.setState({
      tasks: useCreate.getState().tasks.map((view) => ({
        ...view,
        units: view.units.map((unit) => unit.jobId === running.jobId ? applied(unit, { type: "progress", preview: 1 }) : unit),
      })),
    }));
    expect(host.textContent).not.toContain(waiting);
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("1");
    expect(host.querySelector(".cr-preview-pending")).toBeNull();
    const first = host.querySelector(".cr-frame");
    act(() => useCreate.setState({
      tasks: useCreate.getState().tasks.map((view) => ({
        ...view,
        units: view.units.map((unit) => unit.jobId === running.jobId ? applied(unit, { type: "progress", preview: 2 }) : unit),
      })),
    }));
    expect(host.querySelector(".cr-frame")).toBe(first);
    expect(first?.getAttribute("data-frame")).toBe("2");
    expect(first?.querySelectorAll("canvas")).toHaveLength(2);
  });

  it.each(["queued", "running"] as const)("does not wait for a %s unit without a job ID", (status) => {
    render({ ...running, status, jobId: null });
    expect(host.textContent).not.toContain(waiting);
  });

  it.each(["done", "error", "cancelled"] as const)("clears waiting on %s without a preview", (status) => {
    render(running);
    expect(host.textContent).toContain(waiting);

    render({ ...running, status, work: status === "done" ? "new-work" : null, error: status === "error" ? "Generation failed" : null });
    expect(host.textContent).not.toContain(waiting);
  });

  it.each([noPreviewModel.id, "missing-model"])("does not wait for %s despite a preview-capable form selection", (model) => {
    useCreate.setState({ modelId: previewModel.id });
    render(running, { ...task, model });
    expect(host.textContent).not.toContain(waiting);
    expect(host.querySelector('.cr-bar, [role="timer"]')).toBeNull();
    expect(host.querySelector(".cr-preview-pending")).not.toBeNull();
    expect(host.querySelector(".cr-hero canvas")).toBeNull();
  });

  it.each(["queued", "running"] as const)("shows the actual flattened input while a refinement is %s", (status) => {
    const previous = { ...running, jobId: "old", status: "done", work: "unmodified" } satisfies UnitView;
    const original = { ...task, id: "base", units: [previous] };
    const edited = { ...task, operation: "refine", units: [{ ...running, status }],
      recipe: { model: task.model, operation: "refine" as const, source: { input: "with-text", strength: 0.33 } } };
    useCreate.setState({ held: { task: edited.id, work: previous.work, size: previous.size } });
    render(previous, original, [edited]);
    expect(host.querySelector(".cr-preview-backdrop")?.getAttribute("src")).toBe(art.inputUrl("with-text"));
    expect(host.querySelector(".cr-picture-open, .cr-preview-pending")).toBeNull();
    // A queue reattachment has no previous gallery item to fall back to.
    act(() => useCreate.setState({ held: null }));
    render({ ...running, status }, edited);
    expect(host.querySelector(".cr-preview-backdrop")?.getAttribute("src")).toBe(art.inputUrl("with-text"));
  });

  it("uses the replacement model and shows its live frames instead of the earlier picture", () => {
    const previous = { ...running, jobId: "previous-job", status: "done", work: "previous-work" } satisfies UnitView;
    const previousTask = { ...task, id: "previous-task", model: noPreviewModel.id, units: [previous] };
    useCreate.setState({
      held: { task: task.id, work: previous.work, size: previous.size },
    });
    render(previous, previousTask, [task]);
    expect(host.querySelector(".cr-picture-open img")).toBeNull();
    expect(host.querySelector(".cr-preview-backdrop")).not.toBeNull();
    expect(host.querySelector(".cr-glab")?.textContent).toContain(waiting);

    act(() => useCreate.setState({ tasks: [{ ...task, model: noPreviewModel.id }, previousTask] }));
    expect(host.textContent).not.toContain(waiting);

    act(() => useCreate.setState({ tasks: [{ ...task, units: [applied(running, { type: "progress", preview: 1 })] }, previousTask] }));
    expect(host.querySelector(".cr-picture-open img")).toBeNull();
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("1");
    expect(host.textContent).not.toContain(waiting);

    const result = { work: "new-work", seed: running.seed, ...running.size };
    act(() => useCreate.setState({
      tasks: [{ ...task, units: [applied(running, { type: "done", result })] }, previousTask],
      activeTask: task.id,
      activeUnit: running.index,
      held: null,
    }));
    expect(host.querySelector(".cr-picture-open img")?.getAttribute("src")).toBe(art.fileUrl(result.work));
    expect(host.textContent).not.toContain(waiting);
  });

  it("clears the failed replacement when another task is selected", () => {
    const previous = { ...running, jobId: "previous-job", status: "done", work: "previous-work" } satisfies UnitView;
    const previousTask = { ...task, id: "previous-task", units: [previous] };
    const next = { ...running, jobId: "next-job" } satisfies UnitView;
    const nextTask = { ...task, id: "next-task", units: [next] };
    useCreate.setState({ held: { task: task.id, work: previous.work, size: previous.size } });
    render(previous, previousTask, [task, nextTask]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe(waiting);

    const error = "Generation failed";
    const failedTask = { ...task, units: [applied(running, { type: "error", error })] };
    act(() => useCreate.setState({ tasks: [previousTask, failedTask, nextTask] }));
    expect(host.querySelector(".cr-picture-open img")?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    expect(host.querySelector('.cr-failure[role="status"]')?.textContent).toBe(error);
    expect(host.textContent).not.toContain(waiting);

    act(() => useCreate.getState().select(nextTask.id, next.index));
    expect(host.querySelector(".cr-failure")).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(waiting);
    expect(host.querySelector(".cr-picture-open")).toBeNull();

    act(() => useCreate.setState({
      tasks: [previousTask, failedTask, { ...nextTask, units: [applied(next, { type: "progress", preview: 1 })] }],
    }));
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("1");
    expect(host.textContent).not.toContain(waiting);
    expect(host.querySelector(".cr-failure")).toBeNull();
  });
});

describe("a Create batch queued over a finished picture", () => {
  const previous = { ...running, status: "done", work: "previous-work" } satisfies UnitView;
  const previousTask = { ...task, id: "previous-task", units: [previous] };
  const recipe = { model: previewModel.id, prompt: task.prompt, count: 3 };
  const units = [0, 1, 2].map((index) => ({ job_id: `batch-${index}`, index, seed: index + 1 }));
  const streams = new Map<string, Events>();

  class Events {
    onmessage: ((event: MessageEvent<string>) => void) | null = null;

    constructor(url: string) {
      streams.set(url.split("/").at(-2)!, this);
    }

    close() {}
  }

  function send(index: number, event: ArtJobEvent) {
    act(() => streams.get(units[index].job_id)!.onmessage!(new MessageEvent("message", { data: JSON.stringify(event) })));
  }

  const picture = () => host.querySelector(".cr-picture-open img");
  const cells = () => [...host.querySelectorAll<HTMLButtonElement>(".cr-thumb")];

  beforeEach(async () => {
    streams.clear();
    vi.stubGlobal("EventSource", Events);
    vi.spyOn(art, "create").mockResolvedValue({ id: "batch", recipe, units });
    render(previous, previousTask);
    await act(async () => { expect(await useCreate.getState().enqueue(recipe)).toBe(true); });
  });

  it("replaces a held work with the running job's frames and restores it on cancellation", () => {
    send(0, { type: "progress", step: 1 });
    expect(picture()).toBeNull();
    expect(host.querySelector(".cr-preview-backdrop")?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    send(0, { type: "progress", preview: 1 });
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("1");
    send(0, { type: "cancelled" });
    expect(picture()?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    send(1, { type: "progress", preview: 2 });
    expect(picture()).toBeNull();
    expect(host.querySelector(".cr-frame")?.getAttribute("data-frame")).toBe("2");
  });

  it.each([false, true])("holds only this job's painted canvas during final decode (switch=%s)", async switched => {
    vi.stubGlobal("ImageData", class { data = new Uint8ClampedArray(4); width = 1; height = 1; });
    const draw = vi.fn();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ putImageData: draw } as unknown as CanvasRenderingContext2D);
    const request = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) =>
      url.includes("/jobs/batch-0/preview?raw=")
        ? new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "application/octet-stream; width=1; height=1; channels=3" } })
        : request(url, options)));
    send(0, { type: "progress", preview: 1 });
    await act(async () => { await Promise.resolve(); });
    expect(draw).toHaveBeenCalled();
    const live = host.querySelector(".cr-hero .cr-frame[data-painted]");
    expect(live).not.toBeNull();
    send(0, { type: "done", result: { work: "final", seed: 1, width: 1024, height: 1024 } });
    expect(host.querySelector(".cr-hero .cr-frame")).toBe(live);
    const final = picture() as HTMLImageElement;
    expect(final.style.visibility).toBe("hidden");
    let resolve!: () => void;
    const decoded = new Promise<void>(done => { resolve = done; });
    Object.defineProperty(final, "decode", { value: () => decoded });
    act(() => { final.dispatchEvent(new Event("load")); });
    expect(host.querySelector(".cr-hero .cr-frame")).toBe(live);
    if (switched) {
      act(() => { useCreate.getState().select(previousTask.id, 0); });
      expect(picture()?.getAttribute("src")).toBe(art.fileUrl(previous.work));
      expect(host.querySelector(".cr-hero .cr-frame")).toBeNull();
    }
    await act(async () => { resolve(); await decoded; });
    expect(host.querySelector(".cr-hero .cr-frame")).toBeNull();
    expect((picture() as HTMLImageElement).style.visibility).toBe("");
    expect(picture()?.getAttribute("src")).toBe(art.fileUrl(switched ? previous.work : "final"));
  });

  it("keeps an active replacement visible when another request is queued", async () => {
    send(0, { type: "progress", preview: 1 });
    vi.mocked(art.create).mockResolvedValueOnce({
      id: "later", recipe, units: units.map(unit => ({ ...unit, job_id: "later-" + unit.index })),
    });
    await act(async () => { expect(await useCreate.getState().enqueue(recipe)).toBe(true); });
    expect(useCreate.getState().held?.task).toBe("batch");
    send(0, { type: "progress", preview: 2 });
    expect(host.querySelector(".cr-hero .cr-frame")?.getAttribute("data-frame")).toBe("2");
  });

  it("follows the second live picture until the user picks a result", () => {
    send(0, { type: "done", result: { work: "first", seed: 1, width: 1024, height: 1024 } });
    send(1, { type: "progress", step: 1 });
    expect(host.querySelector(".cr-preview-backdrop")?.getAttribute("src")).toBe(art.fileUrl("first"));
    send(1, { type: "progress", preview: 1 });
    expect(useCreate.getState().activeUnit).toBe(1);
    expect(host.querySelector(".cr-hero .cr-frame")).not.toBeNull();
    act(() => cells()[0].click());
    send(1, { type: "progress", preview: 2 });
    expect(useCreate.getState().activeUnit).toBe(0);
    expect(picture()?.getAttribute("src")).toBe(art.fileUrl("first"));
  });

  it("shows three unselected placeholders immediately and fills each cell in place as it finishes", () => {
    expect(picture()?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    const queued = cells();
    expect(queued).toHaveLength(3);
    for (const cell of queued) {
      expect(cell.getAttribute("aria-current")).toBe("false");
      expect(cell.classList.contains("wait")).toBe(true);
      expect(cell.querySelector("img")).toBeNull();
    }

    send(1, { type: "done", result: { work: "second-work", seed: 2, width: 1024, height: 1024 } });
    expect(picture()?.getAttribute("src")).toBe(art.fileUrl("second-work"));
    const after = cells();
    expect(after).toHaveLength(3);
    after.forEach((cell, index) => expect(cell).toBe(queued[index]));
    expect(after.map((cell) => cell.getAttribute("aria-current"))).toEqual(["false", "true", "false"]);
    expect(after.map((cell) => cell.querySelector("img")?.getAttribute("src"))).toEqual([
      undefined, art.thumbUrl("second-work", 192), undefined,
    ]);
  });

  it("keeps the old picture and shows refusal and cancellation in their own cells", () => {
    const oldPicture = picture();
    send(0, { type: "error", error: "Generation refused" });
    expect(picture()).toBe(oldPicture);
    expect(oldPicture?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    expect(cells().map((cell) => cell.getAttribute("aria-label"))).toEqual(["1: Generation refused", "2", "3"]);

    send(1, { type: "cancelled" });
    send(2, { type: "cancelled" });
    const cancelled = i18n.t("create.cancelled");
    expect(cells().map((cell) => cell.getAttribute("aria-label"))).toEqual([
      "1: Generation refused", `2: ${cancelled}`, `3: ${cancelled}`,
    ]);
    expect(picture()).toBe(oldPicture);
  });

  it("keeps the old picture with three cancelled cells if none finishes", () => {
    const oldPicture = picture();
    for (const { index } of units) send(index, { type: "cancelled" });
    const cancelled = i18n.t("create.cancelled");
    expect(cells().map((cell) => cell.getAttribute("aria-label"))).toEqual([
      `1: ${cancelled}`, `2: ${cancelled}`, `3: ${cancelled}`,
    ]);
    expect(oldPicture?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    expect(picture()).toBe(oldPicture);
  });

  it("honors a cell selected by the user even when a different cell finishes first", () => {
    act(() => cells()[2].click());
    expect(useCreate.getState()).toMatchObject({ activeTask: "batch", activeUnit: 2 });
    send(1, { type: "done", result: { work: "second-work", seed: 2, width: 1024, height: 1024 } });
    expect(cells().map((cell) => cell.getAttribute("aria-current"))).toEqual(["false", "false", "true"]);
    expect(cells()[1].querySelector("img")?.getAttribute("src")).toBe(art.thumbUrl("second-work", 192));
  });
});
