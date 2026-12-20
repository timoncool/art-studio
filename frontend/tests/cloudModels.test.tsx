import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type ModelCard } from "../src/lib/art";
import { sortCloudModels, type CloudForm } from "../src/lib/cloudModels";
import { preferredCloudChoice, rememberCloudChoice } from "../src/components/create/cloudChoices";
import i18n from "../src/lib/i18n";
import { generationModels } from "../src/components/create/generationModels";
import { formRecipe, useCreate, type TaskView } from "../src/components/create/createStore";
import Actions from "../src/components/create/Actions";
import CloudEdit from "../src/components/create/CloudEdit";
import ModelPicker from "../src/components/create/ModelPicker";
import { modelQuant } from "../src/components/create/modelLabel";
import { fieldsOf, settingsFrom } from "../src/components/create/form/settings";
import { useKept } from "../src/components/create/form/kept";
import { useCloudForm } from "../src/components/create/form/useCloudForm";
import CloudOptions from "../src/components/create/form/CloudOptions";

const local: ModelCard = {
  name: "Local", id: "local", engine_name: "SDCPP", engine: "sdcpp", family: "local", place: "local",
  components: [], unavailable: null, model_parts: { quant: "Q8", missing: [] }, params: [],
  defaults: { width: 1024, height: 1024, steps: 8, guidance: 3, sampler: "euler", scheduler: null },
  size: { min_side: 1, max_side: 4096, max_pixels: 0, multiple: 1 },
  caps: { create: true, refine: false, cancel: true, preview: false, lora: false, mask: "none",
    references: 0, negative_prompt: false, edit_by_words: false, upscale: false },
};
const cloud: ModelCard = {
  ...local, id: "cloud:openrouter:studio/paint", family: "cloud:openrouter:studio/paint",
  place: "cloud", engine: "cloud", name: "Paint", engine_name: "OpenRouter",
  caps: { ...local.caps, edit_by_words: true },
  params: [{ key: "aspect_ratio", kind: "choice", choices: ["1:1", "16:9"], default: "1:1", max: null, min: null, step: null }],
};
const form: CloudForm = {
  provider: "openrouter", family: cloud.family, model: "studio/paint", name: "Studio / Paint Pro v2",
  operations: ["create", "edit"], display_only_reason: null, description: "", rank: 3, rankings_as_of: "2026-12-17T00:00:00Z",
  price: { rates: [{ amount: 0.018, unit: "output" }, { amount: 0, unit: "image_input" }] },
  fields: [
    { key: "aspect_ratio", type: "select", label: "Ratio", required: false, advanced: false,
      options: ["1:1", "16:9", "unsupported"].map(value => ({ value, label: value })) },
    { key: "input_references", type: "media", label: "Images", min: 0, max: 1, required: false, advanced: false },
  ],
};
const mixed = { create: "local", edit: "cloud", upscale: "local" } as const;
const remote = { ...mixed, create: "cloud" } as const;
const state = useCreate.getState();
const defaults = useKept.getState();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  useCreate.setState(state, true);
  useKept.setState(defaults, true);
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("routes create separately from edit, excluding display-only, wrong-family and incompatible models", () => {
  const cards = [local, cloud];
  const split = generationModels(cards, mixed, [form]);
  expect(split.models).toEqual([local]);
  expect(split.cloudEditors.map(e => e.card.id)).toEqual([cloud.id]);
  for (const f of [{ ...form, display_only_reason: "no price" }, { ...form, model: "wrong" }]) {
    expect(generationModels(cards, remote, [f])).toMatchObject({ models: [], cloudEditors: [] });
  }
  expect(generationModels(cards, remote, [{ ...form, fields: [] }]).cloudEditors).toEqual([]);
  expect(generationModels(cards, remote, [{ ...form, operations: ["create"] }]).cloudEditors).toEqual([]);
});

it("renders provider choices, sends even an explicit default and restores the recorded choice without local knobs", async () => {
  const catalogue = generationModels([cloud], remote, [form]);
  const model = catalogue.models[0];
  useCreate.setState({ ...catalogue, modelId: model.id, steps: "34", guidance: "7", sampler: "euler", prompt: "scene" });
  expect(modelQuant(model)).toBeUndefined();
  expect(fieldsOf(model)).toEqual(["raw.aspect_ratio"]);
  expect(formRecipe(useCreate.getState(), model).raw).toEqual({ aspect_ratio: "1:1" });
  function Options() {
    const schema = useCloudForm(catalogue.models, model);
    return <CloudOptions model={model} schema={schema} open={false} toggle={() => {}} />;
  }
  await act(async () => root.render(<Options />));
  const select = host.querySelector("select")!;
  expect(Array.from(select.options, option => option.textContent)).toEqual(["1:1", "16:9"]);
  await act(async () => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  const made = formRecipe(useCreate.getState(), model);
  expect(made.raw).toEqual({ aspect_ratio: "16:9" });
  expect(made.steps).toBeUndefined();
  expect(made.guidance).toBeUndefined();
  expect(made.sampler).toBeUndefined();
  expect(settingsFrom(made, model, undefined).raw).toEqual(made.raw);
});

it("leaves provider defaults unset, drops stale fields and does not leak a hidden seed", async () => {
  const auto = { ...cloud, params: [{ ...cloud.params[0], default: null }] };
  const catalogue = generationModels([auto], remote, [form]);
  const model = catalogue.models[0];
  useCreate.setState({ ...catalogue, modelId: model.id, prompt: "test", seed: "143", seedMode: "locked",
    raw: { aspect_ratio: "9:21", resolution: "1K" } });
  function Options() {
    const schema = useCloudForm(catalogue.models, model);
    return <CloudOptions model={model} schema={schema} open={false} toggle={() => {}} />;
  }
  await act(async () => root.render(<Options />));
  const select = host.querySelector("select")!;
  const recipe = () => formRecipe(useCreate.getState(), model);
  expect(select.value).toBe("-1");
  expect(recipe().raw).toBeUndefined();
  expect(recipe().seed).toBeUndefined();
  await act(async () => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(recipe().raw).toEqual({ aspect_ratio: "16:9" });
  await act(async () => { select.value = "-1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(recipe().raw).toBeUndefined();
});

it("finds full cloud names by the provider id, showing image input rather than a local quant", async () => {
  const { models } = generationModels([cloud], remote, [form]);
  await act(async () => root.render(<ModelPicker models={models} current={undefined} onPick={vi.fn()} />));
  expect(host.textContent).toContain(form.name);
  expect(host.textContent).toContain(i18n.t("create.cloudControls.accepts"));
  expect(host.textContent).not.toContain("Q8");
  expect(host.textContent).not.toContain("#3");
  expect(host.textContent).not.toMatch(/0[.,]018/);
  expect(host.querySelector('a[href="https://openrouter.ai/rankings"]')).toBeNull();
  const input = host.querySelector("input")!;
  const search = (query: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await search("missing");
  expect(host.textContent).not.toContain(form.name);
  await search("STUDIO/PAINT");
  expect(host.textContent).toContain(form.name);
});

it("returns to the local sampler, CFG, prompt and exact size after a hot policy reload", async () => {
  let stages: typeof mixed | typeof remote = remote;
  vi.spyOn(art, "models").mockResolvedValue([local, cloud]);
  vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    Response.json(url.endsWith("/cloud/policy") ? { stages } : { models: [form] })));
  useCreate.setState({ models: [local], modelId: local.id, prompt: "fog", steps: "19", guidance: "4",
    sampler: "euler", exactSize: { width: 1152, height: 768 }, loaded: true, activeTask: "kept" });
  await useCreate.getState().load();
  expect(useCreate.getState()).toMatchObject({ modelId: cloud.id, steps: "", guidance: "", prompt: "fog" });
  useCreate.getState().setForm({ raw: { aspect_ratio: "16:9" } });
  stages = mixed;
  await useCreate.getState().load();
  expect(useCreate.getState()).toMatchObject({ modelId: local.id, steps: "19", guidance: "4", sampler: "euler",
    prompt: "fog", exactSize: { width: 1152, height: 768 } });
  stages = remote;
  await useCreate.getState().load();
  expect(useCreate.getState().raw).toEqual({ aspect_ratio: "16:9" });
});

function reviewButton() {
  const reviews = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
    .filter(button => button.textContent?.includes(i18n.t("partsBrowser.generate")));
  expect(reviews).toHaveLength(1);
  return reviews[0];
}

it("exposes OpenRouter on the auto-opened canvas but cannot quote until the original is shown", async () => {
  const queue = vi.fn(async () => true);
  const showOriginal = vi.fn();
  const task = { id: "t", model: local.id, units: [{ status: "done", work: "pic", index: 0 }] } as TaskView;
  useCreate.setState({ ...generationModels([cloud, local], mixed, [form]), modelId: local.id,
    tasks: [task], activeTask: "t", activeUnit: 0, queue });
  const render = (editing: boolean, ready = true) => act(async () => root.render(
    <Actions task={task} unit={task.units[0]} canvasEditing={editing} showOriginal={ready ? showOriginal : undefined} />
  ));
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="' + i18n.t("create.cloudControls.editTitle") + '"]')!;
  await render(true, false);
  expect(button().disabled).toBe(true);
  await render(true);
  await act(async () => button().click());
  expect(showOriginal).toHaveBeenCalledOnce();
  const text = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text, "retouch");
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(reviewButton().disabled).toBe(true);
  expect(queue).not.toHaveBeenCalled();
  await render(false);
  expect(reviewButton().disabled).toBe(false);
  await act(async () => reviewButton().click());
  expect(queue).toHaveBeenCalledOnce();
  expect(queue).toHaveBeenCalledWith(expect.objectContaining({ operation: "edit", model: cloud.id,
    source: { work: "pic" }, prompt: "retouch" }), expect.anything());
});

it("opens an edit draft without sending, then submits the selected work as the source, not a reference", async () => {
  const queue = vi.fn(async () => true);
  useCreate.setState({ ...generationModels([cloud, local], mixed, [form]), modelId: local.id, prompt: "local",
    tasks: [{ id: "t", units: [{ status: "done", work: "pic", index: 0 }] } as TaskView], activeTask: "t", queue });
  await act(async () => root.render(<CloudEdit work="pic" />));
  await act(async () => host.querySelector("button")!.click());
  expect(queue).not.toHaveBeenCalled();
  const ratio = document.querySelector<HTMLSelectElement>('select[name="aspect_ratio"]')!;
  expect(Array.from(ratio.options, o => o.text)).toEqual(["1:1", "16:9"]);
  expect(document.querySelector('input[name="seed"]')).toBeNull();
  await act(async () => {
    ratio.value = "1";
    ratio.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const text = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text, "make it blue");
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(reviewButton().disabled).toBe(false);
  await act(async () => reviewButton().click());
  expect(queue).toHaveBeenCalledOnce();
  expect(queue).toHaveBeenCalledWith(expect.objectContaining({ operation: "edit", model: cloud.id,
    source: { work: "pic" }, prompt: "make it blue", raw: { aspect_ratio: "16:9" } }), expect.anything());
  expect(useCreate.getState().prompt).toBe("local");
});

it("groups available models by name regardless of ranking or price without mutating the input", () => {
  const second = { ...form, name: "V2", rank: 1 };
  const first = { ...form, name: "V1", rank: null, price: { rates: [] } };
  const unavailable = { ...form, name: "A", display_only_reason: "Unsupported" };
  const input = [unavailable, second, first];
  expect(sortCloudModels(input)).toEqual([first, second, unavailable]);
  expect(input).toEqual([unavailable, second, first]);
});

it("keeps independent manual preferences; a missing model or unknown price never forces the other operation", () => {
  const alt = { ...cloud, id: "other", family: "cloud:openrouter:studio/other" };
  const extra = { ...form, family: alt.family, model: "studio/other", name: "Zebra Paint", rank: 4 };
  const { models, cloudEditors } = generationModels([local, alt, cloud], remote, [extra, form]);
  const editors = cloudEditors.map(e => e.card);
  const createKey = "art-studio:openrouter:preferred:create";
  const editKey = "art-studio:openrouter:preferred:edit";
  try {
    expect(models.map(card => card.id)).toEqual([cloud.id, alt.id]);
    expect(preferredCloudChoice("create", models)?.id).toBe(cloud.id);
    useCreate.setState({ models, cloudCreate: true, modelId: cloud.id });
    useCreate.getState().set({ modelId: alt.id });
    expect(preferredCloudChoice("create", models)?.id).toBe(alt.id);
    expect(preferredCloudChoice("edit", editors)?.id).toBe(cloud.id);
    rememberCloudChoice("edit", alt.id);
    expect(preferredCloudChoice("edit", editors)?.id).toBe(alt.id);
    expect(preferredCloudChoice("edit", [editors[0]])?.id).toBe(cloud.id);
    expect(preferredCloudChoice("edit", editors)?.id).toBe(alt.id);
    const missing = generationModels([cloud], remote, [{ ...form, price: { rates: [] } }]);
    expect(preferredCloudChoice("create", missing.models)?.id).toBe(cloud.id);
    expect(preferredCloudChoice("edit", missing.cloudEditors.map(e => e.card))?.id).toBe(cloud.id);
  } finally {
    localStorage.removeItem(createKey);
    localStorage.removeItem(editKey);
  }
});

it("keeps cloud marks first, puts selection last and never renders a duplicate fallback title", async () => {
  const { models } = generationModels([cloud], remote, [form]);
  for (const current of [undefined, cloud.id]) {
    await act(async () => root.render(<ModelPicker models={models} current={current} onPick={vi.fn()} />));
    const tile = host.querySelector(".cr-cloud-tile")!;
    expect(tile.querySelector(".md-marks > :first-child .lucide-cloud")).not.toBeNull();
    expect(!!tile.querySelector(".md-marks > :last-child .lucide-check")).toBe(!!current);
    expect(tile.querySelector(".md-ph")).toBeNull();
    expect(tile.textContent!.split(form.name)).toHaveLength(2);
  }
});
