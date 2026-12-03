import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stage from "../src/components/create/Stage";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { applied, shownOf } from "../src/components/create/taskViews";
import { art, type ModelCard } from "../src/lib/art";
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
  useCreate.setState(useCreate.getInitialState(), true);
  useCreate.setState({ models: [previewModel, noPreviewModel], modelId: noPreviewModel.id });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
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
    expect(host.querySelector<HTMLElement>(".cr-bar i")?.style.width).toBe("25%");
    expect(host.querySelector(".cr-grain")).not.toBeNull();
    expect(host.querySelector(".cr-frame")).toBeNull();

    act(() => useCreate.setState({
      tasks: useCreate.getState().tasks.map((view) => ({
        ...view,
        units: view.units.map((unit) => unit.jobId === running.jobId ? applied(unit, { type: "progress", preview: 1 }) : unit),
      })),
    }));
    expect(host.textContent).not.toContain(waiting);
    expect(host.querySelector(".cr-frame")?.getAttribute("src")).toBe(art.previewUrl(running.jobId, 1));
    expect(host.querySelector(".cr-grain")).not.toBeNull();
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
    expect(host.querySelector<HTMLElement>(".cr-bar i")?.style.width).toBe("25%");
    expect(host.querySelector(".cr-grain")).not.toBeNull();
  });

  it("uses the replacement model without changing the earlier picture", () => {
    const previous = { ...running, jobId: "previous-job", status: "done", work: "previous-work" } satisfies UnitView;
    const previousTask = { ...task, id: "previous-task", model: noPreviewModel.id, units: [previous] };
    useCreate.setState({
      held: { task: task.id, work: previous.work, size: previous.size },
    });
    render(previous, previousTask, [task]);
    const picture = host.querySelector(".cr-picture-open img");
    expect(picture?.getAttribute("src")).toBe(art.fileUrl(previous.work));
    expect(host.querySelector(".cr-glab")?.textContent).toContain(waiting);

    act(() => useCreate.setState({ tasks: [{ ...task, model: noPreviewModel.id }, previousTask] }));
    expect(host.textContent).not.toContain(waiting);

    act(() => useCreate.setState({ tasks: [{ ...task, units: [applied(running, { type: "progress", preview: 1 })] }, previousTask] }));
    expect(host.querySelector(".cr-picture-open img")).toBe(picture);
    expect(host.querySelector(".cr-frame")).toBeNull();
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
    expect(host.querySelector(".cr-frame")?.getAttribute("src")).toBe(art.previewUrl(next.jobId, 1));
    expect(host.textContent).not.toContain(waiting);
    expect(host.querySelector(".cr-failure")).toBeNull();
  });
});
