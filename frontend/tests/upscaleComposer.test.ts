import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Actions from "../src/components/create/Actions";
import { assistantApi } from "../src/lib/assistant";
import Composer from "../src/components/create/Composer";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { shownOf } from "../src/components/create/taskViews";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { art, type ModelCard, type Work } from "../src/lib/art";
import en from "../src/locales/en.json";

vi.mock(import("../src/lib/art"), async (original) => ({
  ...await original(),
  followJob: vi.fn(() => () => {}),
}));

const model: ModelCard = {
  id: "generator", name: "Generator", engine: "mock", engine_name: "Mock", family: "fixture", place: "local",
  unavailable: null, components: [],
  caps: {
    create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false,
    negative_prompt: false, preview: false, cancel: true, upscale: true,
  },
  defaults: { width: 512, height: 512, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 1024, multiple: 8, max_pixels: 1024 * 1024 },
  params: [],
};
const firstProject = "source-project";
const secondProject = "other-project";
const prompt = "A mountain in the snow";

function finishedTask(id: string, work: string, project: string): TaskView {
  return {
    id, project, prompt: "An older prompt", model: model.id, operation: "create", source: null,
    units: [{
      index: 0, jobId: null, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0,
      pct: 100, frame: 0, work, size: { width: 512, height: 512 }, error: null, refusal: {},
    }],
  };
}

const sourceTask = finishedTask("source-task", "source-work", firstProject);
const otherTask = finishedTask("other-task", "other-work", secondProject);
const sourceWork: Work = {
  id: "source-work", width: 512, height: 384, created_at: 1, file: "source.png", operation: "create",
  prompt: sourceTask.prompt, recipe: { model: model.id }, favorite: false, disliked: false,
  origin: { engine: model.engine, engine_version: "1", model: model.id, family: model.family, place: model.place, seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
};

let host: HTMLDivElement;
let root: Root;
let previousCreate: ReturnType<typeof useCreate.getState>;
let previousProject: string | null;

function button(name: string, scope: ParentNode = host): HTMLButtonElement {
  const result = Array.from(scope.querySelectorAll("button"))
    .find((element) => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name);
  if (!result) throw new Error(`Button not found: ${name}`);
  return result;
}

const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  previousCreate = useCreate.getState();
  previousProject = currentProjectId();
  setCurrentProjectId(firstProject);
  useCreate.setState({
    tasks: [sourceTask, otherTask], activeTask: sourceTask.id, activeUnit: 0, held: null, viewing: null,
    mode: null, prompt, models: [model], modelId: model.id, submitting: false, submitError: null,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  await act(async () => root.render(createElement(I18nextProvider, { i18n },
    createElement("div", null,
      createElement(Actions, { task: sourceTask, unit: sourceTask.units[0] }),
      createElement(Composer, { model, task: sourceTask, busy: false, busyPct: null }),
    ))));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(previousCreate, true);
  setCurrentProjectId(previousProject);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Asynchronous composer edits", () => {
  it("discards a delayed edit after switching projects even when the prompt matches again", async () => {
    let finish!: () => void;
    vi.spyOn(assistantApi, "action").mockImplementation(() =>
      new Promise((resolve) => { finish = () => resolve({ text: "late", provider: "test" }); }));
    await act(async () => button(en.create.improve).click());
    setCurrentProjectId(secondProject);
    setCurrentProjectId(firstProject);
    await act(async () => finish());
    expect(useCreate.getState().prompt).toBe(prompt);
  });

  it("does not overwrite typed text when a slow prompt improvement arrives", async () => {
    let finish!: () => void;
    const request = vi.spyOn(assistantApi, "action").mockImplementation(() =>
      new Promise((resolve) => { finish = () => resolve({ text: "late", provider: "test" }); }));
    await act(async () => button(en.create.improve).click());
    expect(request).toHaveBeenCalledWith({ action: "improve", text: prompt });
    await act(async () => useCreate.setState({ prompt: "my newer prompt" }));
    await act(async () => finish());
    expect(useCreate.getState().prompt).toBe("my newer prompt");
    expect(button(en.create.improve).disabled).toBe(false);
  });
});

describe("Upscale from the Composer", () => {
  it("submits the original source and project after selection changes and returns focus to the trigger", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValue(sourceWork);
    const queue = vi.spyOn(art, "createUpscale").mockResolvedValue({
      id: "upscale-task", units: [{ job_id: "upscale-job", index: 0, seed: 7 }],
    });
    const trigger = button(en.create.upscale);
    await act(async () => trigger.click());
    expect(useCreate.getState().mode).toBe("upscale");
    expect(read).toHaveBeenCalledExactlyOnceWith(sourceWork.id);
    const openDialog = dialog()!;
    expect(document.activeElement).toBe(openDialog);
    expect(openDialog.querySelector('[role="status"]')?.textContent).toContain("1,024");

    act(() => {
      setCurrentProjectId(secondProject);
    });
    expect(dialog()).toBe(openDialog);
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => button(en.upscale.enqueue, openDialog).click());
    expect(queue).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: sourceWork.id, mode: "fast", scale: { kind: "factor", factor: 2 },
    }, { ahead: false, project: firstProject });
    expect(useCreate.getState().tasks[0]).toMatchObject({
      operation: "upscale", source: sourceWork.id, project: firstProject,
      units: [{ status: "queued", size: { width: 1024, height: 768 } }],
    });
    expect(dialog()).toBeNull();
    await act(nextPaint);
    expect(document.activeElement).toBe(host.querySelector("textarea"));

    await act(async () => button(en.create.upscale).click());
    expect(dialog()).not.toBeNull();
    act(() => {
      useCreate.getState().select(otherTask.id);
    });
    expect(shownOf(useCreate.getState()).unit?.work).toBe("other-work");
    expect(dialog()).toBeNull();
  });

  it("opens the compact Fast panel from the result action with the restored multiplier", async () => {
    vi.spyOn(art, "work").mockResolvedValue(sourceWork);
    const queue = vi.spyOn(art, "createUpscale").mockResolvedValue({
      id: "restored-upscale", units: [{ job_id: "upscale-job", index: 0, seed: 7 }],
    });
    await act(async () => useCreate.setState({ mode: "upscale", factor: 4 }));

    const openDialog = dialog()!;
    expect(openDialog.querySelector("textarea")).toBeNull();
    expect(host.querySelector(".cr-composer")).toBeNull();
    expect(openDialog.querySelector('[role="status"]')?.textContent).toContain("2,048");
    await act(async () => button(en.upscale.enqueue, openDialog).click());

    expect(queue).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: sourceWork.id, mode: "fast", scale: { kind: "factor", factor: 4 },
    }, { ahead: false, project: firstProject });
    expect(useCreate.getState().mode).toBeNull();
    expect(host.querySelector("textarea")?.value).toBe(prompt);
  });

  it("opens a restored tiled recipe without submitting until the user queues it", async () => {
    vi.spyOn(art, "work").mockResolvedValue(sourceWork);
    const queue = vi.spyOn(art, "createUpscale").mockResolvedValue({
      id: "restored-tiled", units: [{ job_id: "upscale-job", index: 0, seed: 7 }],
    });
    const refiner = { ...model, id: "refiner", caps: { ...model.caps, refine: true } };
    const draft = { mode: "huge", scale: { kind: "size", width: 1536, height: 1152 },
      model: refiner.id, strength: 0.62, tile: 384, overlap: 48 } as const;
    await act(async () => useCreate.setState({ models: [model, refiner], mode: "upscale",
      upscaleRestore: { workId: sourceWork.id, draft, partial: true } }));

    const openDialog = dialog()!;
    expect(openDialog.textContent).toContain(en.upscale.restorePartial);
    expect(Array.from(openDialog.querySelectorAll("select"), (select) => select.value)).toEqual(["huge", "size", "refiner"]);
    expect(queue).not.toHaveBeenCalled();
    await act(async () => button(en.upscale.enqueue, openDialog).click());

    expect(queue).toHaveBeenCalledExactlyOnceWith({
      kind: "image_upscale", source_work: sourceWork.id, mode: draft.mode, scale: draft.scale,
      options: { model: refiner.id, strength: draft.strength }, tile: draft.tile, overlap: draft.overlap,
    }, { ahead: false, project: firstProject });
    expect(useCreate.getState().upscaleRestore).toBeNull();
    expect(host.querySelector("textarea")?.value).toBe(prompt);
  });

  it("blocks saved settings when the exact model is missing or its strength limit dropped", async () => {
    vi.spyOn(art, "work").mockResolvedValue(sourceWork);
    const queue = vi.spyOn(art, "createUpscale");
    const refiner = { ...model, id: "saved-refiner", caps: { ...model.caps, refine: true, max_refine_strength: 0.5 } };
    const draft = { mode: "detail", scale: { kind: "factor", factor: 4 },
      model: refiner.id, strength: 0.75, tile: 512, overlap: 64 } as const;
    await act(async () => useCreate.setState({ mode: "upscale",
      upscaleRestore: { workId: sourceWork.id, draft, partial: false } }));

    const openDialog = dialog()!;
    const select = openDialog.querySelectorAll("select")[2];
    expect(select.value).toBe(refiner.id);
    expect(select.selectedOptions[0].disabled).toBe(true);
    expect(button(en.upscale.enqueue, openDialog).disabled).toBe(true);
    await act(async () => useCreate.setState({ models: [model, refiner] }));
    expect(openDialog.querySelector<HTMLInputElement>('input[type="range"]')?.value).toBe("0.75");
    expect(openDialog.textContent).toContain("Set the strength to 0.5 or less");
    expect(button(en.upscale.enqueue, openDialog).disabled).toBe(true);
    expect(queue).not.toHaveBeenCalled();
  });

  it("keeps the main launch on the ordinary Create endpoint", async () => {
    const read = vi.spyOn(art, "work");
    const upscale = vi.spyOn(art, "createUpscale");
    const create = vi.spyOn(art, "create").mockImplementation(async (recipe) => ({
      id: "create-task", recipe, units: [{ job_id: "create-job", index: 0, seed: 7 }],
    }));
    await act(async () => button(en.create.go).click());
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: model.id, prompt }), {
      ahead: false, project: firstProject,
    });
    expect(upscale).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
});
