import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import { WORK_DRAG } from "../src/components/create/feedLogic";
import { useKept } from "../src/components/create/form/kept";
import Panel from "../src/components/create/Panel";
import { contributed, problemsOf, toggleSection, useSections } from "../src/components/create/sections";
import { useStyle } from "../src/components/create/sections/style/store";
import { useLora } from "../src/components/create/sections/lora/store";
import { useReferences } from "../src/components/create/sections/references/store";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import type { ModelCard, Recipe } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import en from "../src/locales/en.json";

vi.mock("../src/components/create/ModelFit", () => ({ default: () => null }));
vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model: ModelCard = {
  id: "krea", name: "Krea", engine: "mock", engine_name: "Mock", family: "krea2", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 2, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
};
const recipe: Recipe = { model: model.id, prompt: "a cat" };

beforeEach(() => {
  useSections.setState({ switches: {}, asked: null });
  useCreate.setState({ models: [model], modelId: model.id, prompt: "a cat", loaded: false });
  useKept.setState({ presets: [], undo: null, notice: null });
  useLora.setState({ entries: [], phase: "ready", assets: [], modelKey: null });
  useReferences.setState({ slots: [] });
  useStyle.getState().clear();
});

it("omits a paused LoRA and its launch problems, then restores the exact draft", () => {
  const loras = [{ asset: "detail", weight: 0.64 }];
  useLora.getState().recall({ ...recipe, loras });
  const { entries } = useLora.getState();
  const { revision } = useSections.getState();
  expect(contributed(recipe, model).loras).toEqual(loras);
  expect(problemsOf(model).map(({ id }) => id)).toContain("lora.detail.missing");

  toggleSection("lora", model);
  expect(useSections.getState().revision).toBe(revision + 1);
  expect(contributed(recipe, model).loras).toBeUndefined();
  expect(problemsOf(model).map(({ id }) => id)).not.toContain("lora.detail.missing");
  expect(useLora.getState().entries).toBe(entries);

  toggleSection("lora", model);
  expect(contributed(recipe, model).loras).toEqual(loras);
});

describe("section rows", () => {
  let screen: HTMLDivElement;
  let composer: HTMLTextAreaElement;
  let mount: HTMLDivElement;
  let root: Root;
  const noop = () => {};
  const install: ModelInstall = {
    status: null, downloading: false, asking: null, error: null, statusError: null, clearError: noop,
    reload: noop, ask: noop, start: async () => {}, pause: noop,
    view: () => ({
      need: { ids: [], bytes: 0 }, job: null, running: false, paused: false, failed: false, pct: 0,
      line: i18n.t("create.notInstalled"), cause: undefined,
    }),
  };

  beforeEach(() => {
    screen = document.createElement("div");
    screen.className = "cr-screen";
    composer = document.createElement("textarea");
    composer.className = "cr-composer";
    mount = document.createElement("div");
    screen.append(composer, mount);
    document.body.append(screen);
    root = createRoot(mount);
  });
  afterEach(() => { act(() => root.unmount()); screen.remove(); });

  const render = (card = model) => act(() => root.render(createElement(Panel, { model: card, open: true, install })));
  const toggle = (name: string) => mount.querySelector<HTMLButtonElement>(`button[aria-pressed][aria-label="${name}"]`);
  const fold = (name: string) => [...mount.querySelectorAll<HTMLButtonElement>(".cr-layer[aria-expanded]")]
    .find((button) => button.querySelector(".cr-l")?.textContent === name)!;

  it("preserves required contribution and validation even with a previously disabled References preference", () => {
    const required = { ...model, caps: { ...model.caps, required_reference: "Input" } };
    const source = { work: "first" };
    useReferences.setState({ slots: [
      { id: "ready", source, width: 512, height: 512, enabled: true, meaning: "none", crop: null, pad: null, offer: false, sent: { state: "ready", ref: source } },
      { id: "pending", source: { work: "second" }, width: 0, height: 0, enabled: true, meaning: "none", crop: null, pad: null, offer: false, sent: { state: "pending" } },
    ] });
    toggleSection("references", model);
    expect(contributed(recipe, model).references).toBeUndefined();
    render();
    const refs = fold(en.create.layer.references);
    if (refs.getAttribute("aria-expanded") !== "true") act(() => refs.click());
    const count = (on: number) => i18n.t("create.refs.limit.line", { on, limit: 2 });
    expect(mount.textContent).toContain(count(0));
    act(() => toggle(en.create.layer.references)!.click());
    expect(mount.textContent).toContain(count(2));
    act(() => toggle(en.create.layer.references)!.click());
    expect(mount.textContent).toContain(count(0));
    render(required);
    expect(toggle(en.create.layer.references)).toBeNull();
    expect(toggle(en.create.layer.parts)).toBeNull();
    expect(contributed(recipe, required).references).toEqual([source]);
    expect(problemsOf(required).map(({ id }) => id)).toContain("references.pending.pending");
  });

  it("shows only populated layers and keeps styles intact while disabled", () => {
    render();
    for (const name of [en.create.layer.lora, en.create.layer.references, en.create.layer.style]) expect(toggle(name)).toBeNull();
    act(() => useStyle.getState().toggle("ink"));
    act(() => toggle(en.create.layer.style)!.click());
    expect(contributed(recipe, model).styles).toBeUndefined();
    act(() => toggle(en.create.layer.style)!.click());
    expect(contributed(recipe, model).styles).toEqual(["ink"]);
    act(() => useStyle.getState().clear());
    expect(toggle(en.create.layer.style)).toBeNull();
  });

  it("lets a user bypass LoRA without opening or closing its settings", () => {
    useLora.getState().recall({ ...recipe, loras: [{asset:"detail", weight:0.64}] });
    render();
    const row = fold(en.create.layer.lora);
    const bypass = toggle(en.create.layer.lora)!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    act(() => bypass.click());
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(bypass.getAttribute("aria-pressed")).toBe("false");
    act(() => row.click());
    expect(bypass.getAttribute("aria-pressed")).toBe("false");
    act(() => bypass.click());
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(bypass.getAttribute("aria-pressed")).toBe("true");
  });

  it("resets at preset application, not at dismissal", () => {
    const preset = { id: "preset", name: "Saved", withPrompt: true, seedMode: "random", recipe } as const;
    useLora.getState().recall({ ...recipe, loras: [{asset:"detail", weight:0.64}] });
    useKept.setState({ presets: [preset] });
    render();
    act(() => toggle(en.create.layer.lora)?.click());
    expect(toggle(en.create.layer.lora)?.getAttribute("aria-pressed")).toBe("false");
    const presets = mount.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("create.form.presets")}"]`)!;
    act(() => presets.click());
    expect(presets.getAttribute("aria-expanded")).toBe("true");
    act(() => presets.click());
    expect(presets.getAttribute("aria-expanded")).toBe("false");
    expect(toggle(en.create.layer.lora)?.getAttribute("aria-pressed")).toBe("false");
    act(() => presets.click());
    const applyTitle = i18n.t("create.form.presetApply", { name: preset.name });
    const apply = [...mount.querySelectorAll<HTMLButtonElement>(".cr-preset button")].find((button) => button.title === applyTitle);
    expect(apply).toBeDefined();
    act(() => apply!.click());
    expect(presets.getAttribute("aria-expanded")).toBe("false");
    expect(toggle(en.create.layer.lora)).toBeNull();
    expect(useSections.getState().switches.lora).toBeUndefined();
  });

  it("temporarily discloses only References for accepted drags, without handling the drop", () => {
    render();
    const references = fold(en.create.layer.references);
    const lora = fold(en.create.layer.lora);
    const expanded = () => references.getAttribute("aria-expanded");
    const drag = (type: string, transferType: string, target: HTMLElement = composer) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: {
        types: [transferType], items: [{ kind: transferType.startsWith("image/") ? "file" : "string", type: transferType }],
      } });
      act(() => { target.dispatchEvent(event); });
      return event;
    };

    drag("dragover", "text/plain");
    expect(expanded()).toBe("false");
    drag("dragover", WORK_DRAG, lora);
    expect(expanded()).toBe("false");
    drag("dragover", "image/png");
    expect(expanded()).toBe("true");
    expect(lora.getAttribute("aria-expanded")).toBe("false");
    drag("dragleave", "image/png");
    expect(expanded()).toBe("false");
    drag("dragover", WORK_DRAG);
    expect(expanded()).toBe("true");
    expect(drag("drop", WORK_DRAG).defaultPrevented).toBe(false);
    expect(expanded()).toBe("false");

    drag("dragover", WORK_DRAG);
    act(() => { composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(expanded()).toBe("false");
    act(() => references.click());
    drag("dragover", WORK_DRAG);
    drag("dragend", WORK_DRAG);
    expect(expanded()).toBe("true");
  });
});
