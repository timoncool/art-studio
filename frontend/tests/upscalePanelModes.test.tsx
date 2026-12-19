import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Actions from "../src/components/create/Actions";
import Composer from "../src/components/create/Composer";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { art, type ModelCard, type Work } from "../src/lib/art";
import en from "../src/locales/en.json";

vi.mock(import("../src/lib/art"), async (original) => ({
  ...await original(),
  followJob: vi.fn(() => () => {}),
}));

const model: ModelCard = {
  id: "refiner", name: "Refiner", engine: "mock", engine_name: "Mock", family: "fixture", place: "local",
  unavailable: null, components: [],
  caps: {
    create: true, refine: true, mask: "none", edit_by_words: false, references: 0, lora: false,
    negative_prompt: false, preview: false, cancel: true, upscale: true,
  },
  defaults: { width: 512, height: 512, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 1024, multiple: 8, max_pixels: 1024 * 1024 },
  params: [],
};
const project = "source-project";
const source: Work = {
  id: "source-work", width: 512, height: 384, created_at: 1, file: "source.png", operation: "create",
  prompt: "Original prompt", favorite: false, disliked: false, recipe: { model: model.id },
  origin: { engine: model.engine, engine_version: "1", model: model.id, family: model.family, place: model.place, seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
};
const task: TaskView = {
  id: "source-task", project, prompt: source.prompt, model: model.id, operation: "create", source: null,
  units: [{
    index: 0, jobId: null, seed: 1, status: "done", position: null, stage: null, step: 1, steps: 1,
    pct: 100, frame: 0, work: source.id, size: { width: source.width, height: source.height }, error: null, refusal: {},
  }],
};

let host: HTMLDivElement;
let root: Root;
let previousCreate: ReturnType<typeof useCreate.getState>;
let previousProject: string | null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  previousCreate = useCreate.getState();
  previousProject = currentProjectId();
  setCurrentProjectId(project);
  useCreate.setState({
    tasks: [task], activeTask: task.id, activeUnit: 0, held: null, viewing: null,
    mode: null, prompt: source.prompt, models: [model], modelId: model.id, submitting: false, submitError: null,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  await act(async () => root.render(
    <I18nextProvider i18n={i18n}>
      <Actions task={task} unit={task.units[0]} />
      <Composer model={model} task={task} busy={false} busyPct={null} />
    </I18nextProvider>,
  ));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(previousCreate, true);
  setCurrentProjectId(previousProject);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(name: string, scope: ParentNode = host) {
  const result = Array.from(scope.querySelectorAll("button"))
    .find((element) => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name);
  if (!result) throw new Error(`Button not found: ${name}`);
  return result;
}

const dialog = () => host.querySelector<HTMLFormElement>('[role="dialog"]');

function switchMode(method: HTMLSelectElement, mode: "fast" | "detail" | "upscaler") {
  act(() => {
    method.focus();
    method.value = mode;
    method.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.activeElement).toBe(method);
}

it.each(["fast", "detail"] as const)("keeps the panel compact and confirms only %s", async (confirmMode) => {
  const read = vi.spyOn(art, "work").mockResolvedValue(source);
  const queue = vi.spyOn(art, "createUpscale").mockResolvedValue({
    id: "upscale-task", units: [{ job_id: "upscale-job", index: 0, seed: 7 }],
  });
  const create = vi.spyOn(art, "create");
  await act(async () => button(en.create.upscale).click());
  const panel = dialog()!;
  const method = panel.querySelector("select")!;
  const geometry = () => expect(Array.from(panel.querySelectorAll('[role="status"]'), (line) => line.textContent))
    .toEqual(["Source 512 × 384 → output 1,024 × 768 px", "0.786432 MP"]);
  const quick = () => {
    expect(panel.querySelector("textarea")).toBeNull();
    expect(panel.querySelector('input[type="range"]')).toBeNull();
    expect(panel.querySelectorAll("select")).toHaveLength(2);
    geometry();
  };
  expect(method.value).toBe("fast");
  quick();

  switchMode(method, "detail");
  geometry();
  expect(panel.querySelectorAll("select")[2].value).toBe(model.id);
  expect(panel.querySelector('input[type="range"]')).not.toBeNull();
  const prompt = panel.querySelector("textarea")!;
  expect(prompt).not.toBeNull();
  expect(prompt.labels?.[0].textContent).toBe(en.create.prompt.group);
  const draft = "Keep the grain";
  act(() => {
    prompt.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt, draft);
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.activeElement).toBe(prompt);
  switchMode(method, "fast");
  quick();
  switchMode(method, "detail");
  expect(panel.querySelector("textarea")?.value).toBe(draft);
  geometry();
  switchMode(method, confirmMode);
  expect(dialog()).toBe(panel);
  expect(read).toHaveBeenCalledExactlyOnceWith(source.id);
  expect(queue).not.toHaveBeenCalled();

  await act(async () => button(en.upscale.enqueue, panel).click());
  expect(queue).toHaveBeenCalledExactlyOnceWith({
    kind: "image_upscale", source_work: source.id, mode: confirmMode, scale: { kind: "factor", factor: 2 },
    ...(confirmMode === "detail" ? { options: { model: model.id, strength: 0.35, prompt: draft } } : {}),
  }, { ahead: false, project });
  expect(create).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
});

it("queues an installed upscaler model with its asset and tile defaults", async () => {
  vi.spyOn(art, "work").mockResolvedValue(source);
  vi.spyOn(art, "assets").mockResolvedValue([{
    id: "asset-up", name: "4x UltraSharp", kind: "upscaler", sub_kind: "ESRGAN", family: null, base: null,
    bytes: 1024, verified: true, file: "models/upscaler/other/4x.pth", triggers: [], description: null,
    cover: false, examples: [], problems: [],
  }]);
  const queue = vi.spyOn(art, "createUpscale").mockResolvedValue({
    id: "upscale-task", units: [{ job_id: "upscale-job", index: 0, seed: 7 }],
  });
  await act(async () => button(en.create.upscale).click());
  const panel = dialog()!;
  switchMode(panel.querySelector("select")!, "upscaler");
  await act(async () => {});
  const selects = panel.querySelectorAll("select");
  expect(selects).toHaveLength(3);
  const upscaler = selects[2];
  expect(Array.from(upscaler.options).map((option) => option.value)).toEqual(["", "asset-up"]);
  expect(Array.from(panel.querySelectorAll('[role="status"]'), (line) => line.textContent))
    .toEqual(["Source 512 × 384 → output 1,024 × 768 px", "0.786432 MP", en.upscale.error.upscaler]);
  expect(panel.querySelector("textarea")).toBeNull();
  expect(panel.querySelector('input[type="range"]')).toBeNull();
  expect(Array.from(panel.querySelectorAll<HTMLInputElement>('input[type="number"]'), (input) => input.value)).toEqual(["512", "64"]);
  expect(button(en.upscale.enqueue, panel).disabled).toBe(true);
  await act(async () => {
    upscaler.focus();
    upscaler.value = "asset-up";
    upscaler.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(Array.from(panel.querySelectorAll('[role="status"]'), (line) => line.textContent))
    .toEqual(["Source 512 × 384 → output 1,024 × 768 px", "0.786432 MP"]);
  expect(button(en.upscale.enqueue, panel).disabled).toBe(false);
  await act(async () => button(en.upscale.enqueue, panel).click());
  expect(queue).toHaveBeenCalledExactlyOnceWith({
    kind: "image_upscale", source_work: source.id, mode: "upscaler", scale: { kind: "factor", factor: 2 },
    upscaler_asset: "asset-up", tile: 512, overlap: 64,
  }, { ahead: false, project });
  expect(dialog()).toBeNull();
});

it("returns focus to the trigger on Escape from the Refine prompt without queuing", async () => {
  vi.spyOn(art, "work").mockResolvedValue(source);
  const queue = vi.spyOn(art, "createUpscale");
  const trigger = button(en.create.upscale);
  await act(async () => trigger.click());
  const panel = dialog()!;
  switchMode(panel.querySelector("select")!, "detail");
  const prompt = panel.querySelector("textarea")!;
  prompt.focus();
  act(() => prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  expect(queue).not.toHaveBeenCalled();
});
