import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, followJob, type ModelCard, type Task } from "../src/lib/art";
import type { Example } from "../src/lib/catalog";
import { useStore } from "../src/store";
import { useCanvas } from "../src/components/canvas/canvasStore";
import { useCreate } from "../src/components/create/createStore";
import { exampleFacts } from "../src/components/models/exampleFacts";
import ExampleGenerate from "../src/components/models/ExampleGenerate";
import Details from "../src/components/viewer/Details";
import i18n from "../src/lib/i18n";

vi.mock("../src/lib/art", async importActual => ({
  ...await importActual<typeof import("../src/lib/art")>(), followJob: vi.fn(() => () => {}),
}));

const source: Example = {
  prompt: "Silver birch", negative: "fog",
  media: { kind: "image", url: "https://example.invalid/tree", preview_url: null, width: 1024, height: 768, adult_level: 0 },
  params: { model: "local-base", seed: 72, steps: 18, cfg: 5, raw: { first: true }, count: 20 },
};
const model = {
  id: "local-base", name: "Local model", family: "test", place: "local", engine: "test", engine_name: "Test engine", params: [], unavailable: null,
  components: [], size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2097152 },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 5, sampler: null, scheduler: null },
  caps: { create: true, negative_prompt: true, references: 0, refine: false, mask: "none", edit_by_words: false,
    lora: false, preview: true, cancel: true, upscale: false },
} satisfies ModelCard;
const close = vi.fn();
const host = document.createElement("div");
let root: Root;
const initial = useCreate.getState();
const canvas = useCanvas.getState();
const app = useStore.getState();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useStore.setState({ section: "models" });
  useCreate.setState({ models: [model], modelId: model.id, prompt: "current prompt", count: 8, loop: true, mode: "refine" });
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(initial, true);
  useCanvas.setState(canvas, true);
  useStore.setState(app, true);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
function mount(example = source) {
  act(() => root.render(<Details item={{ id: "3", prompt: example.prompt ?? "", steps: 18, width: 1024, height: 768,
    remote: { file: source.media.url, thumb: source.media.url } }}
    info={{ work: null, error: null, reload: vi.fn() }} variant={null}
    actions={() => <ExampleGenerate example={example} checkpoint={null} family="test" close={close} />} />));
  return host.querySelector<HTMLButtonElement>(".md-btn.main")!;
}

it("warns when a differently named source forces local sampling defaults", () => {
  const button = mount({ ...source, params: { ...source.params, model: "Other fine-tune" } });
  expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent)
    .toContain(i18n.t("models.generateExample.profile"));
});

it("displays source metadata without confusing it with the chosen local target", () => {
  const facts = exampleFacts({ model: "Source", quant: "Q8", cfg: "3.5", steps: "25", seed: "0", raw: { foo: true } });
  expect(facts).toMatchObject({ model: "Source · Q8", guidance: 3.5, steps: 25, seed: 0 });
  expect(facts).not.toHaveProperty("raw");
});

it("queues one local example between description and facts, then follows its receipt on the stage", async () => {
  let resolve!: (value: Task) => void;
  const sent = vi.spyOn(art, "create").mockReturnValue(new Promise<Task>(done => { resolve = done; }));
  const button = mount();
  expect(button.textContent).toBe(i18n.t("models.generateExample.run"));
  expect(host.querySelector(".lx-prompt")!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(button.compareDocumentPosition(host.querySelector(".lx-facts")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  act(() => { button.click(); button.click(); });
  expect(button.disabled).toBe(true);
  expect(sent).toHaveBeenCalledTimes(1);
  expect(useStore.getState().section).toBe("models");
  const recipe = sent.mock.calls[0][0];
  expect(recipe).toMatchObject({ prompt: source.prompt, model: model.id, steps: 18, seed: 72, count: 1, width: 1024, height: 768 });
  expect(recipe).not.toHaveProperty("raw");
  expect(recipe).not.toHaveProperty("source");
  await act(async () => resolve({ id: "new-task", recipe, units: [{ index: 0, seed: 72, job_id: "new-job" }] }));
  expect(followJob).toHaveBeenCalledTimes(1);
  expect(useStore.getState().section).toBe("create");
  expect(useCreate.getState()).toMatchObject({ activeTask: "new-task", prompt: source.prompt, mode: null, count: 1, loop: false, seed: "72" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("keeps the selected work, open canvas and form on refusal", async () => {
  vi.spyOn(art, "create").mockRejectedValue(new Error("Queue unavailable"));
  useCanvas.setState({ active: "editing" });
  useCreate.setState({ activeTask: "prior" });
  const button = mount();
  await act(async () => button.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Queue unavailable");
  expect(button.disabled).toBe(false);
  expect(close).not.toHaveBeenCalled();
  expect(useCanvas.getState().active).toBe("editing");
  expect(useCreate.getState()).toMatchObject({ activeTask: "prior", prompt: "current prompt", mode: "refine" });
  expect(useStore.getState().section).toBe("models");
});

it.each(["prompt", "local", "model"] as const)("explains a blocked generation: %s", reason => {
  const sent = vi.spyOn(art, "create");
  if (reason === "local") useCreate.setState({ cloudCreate: true });
  if (reason === "model") useCreate.setState({ models: [{ ...model, place: "cloud" }] });
  const button = mount(reason === "prompt" ? { ...source, prompt: null } : source);
  expect(button.disabled).toBe(true);
  expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(i18n.t(`models.generateExample.${reason}`));
  button.click();
  expect(sent).not.toHaveBeenCalled();
});
