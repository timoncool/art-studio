import { createElement, act, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import { art, ArtError, type ModelCard } from "../src/lib/art";
import type { GridPlan, GridView } from "../src/lib/grids";
import { projectsApi } from "../src/lib/projectsApi";
import type { ModelInstall } from "../src/components/create/useModelInstall";

vi.mock(import("../src/lib/api"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    api: {
      ...original.api,
      engineSettings: vi.fn<typeof original.api.engineSettings>().mockResolvedValue({
        selection: {}, choices: { local_backend: [], run_mode: [] }, version: "test",
      }),
    },
  };
});
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { default: Body } = await import("../src/components/create/sections/grid/Body");
const { default: Composer } = await import("../src/components/create/Composer");
const { default: Panel } = await import("../src/components/create/Panel");
const { default: FieldMenu } = await import("../src/components/create/sections/grid/FieldMenu");
const { default: FrameCard } = await import("../src/components/create/prompt/FrameCard");
const { default: GridStage } = await import("../src/components/create/grid/GridStage");
const { useCreate } = await import("../src/components/create/createStore");
const { useLaunch } = await import("../src/components/create/useLaunch");
const { usePlanAsk } = await import("../src/components/create/usePlanAsk");
const { useSections } = await import("../src/components/create/sections");
const { useGrids } = await import("../src/components/create/grid/gridsStore");
const { useFamilies } = await import("../src/components/models/familiesStore");
const { useGrid } = await import("../src/components/create/sections/grid/store");
const { default: LoraBody } = await import("../src/components/create/sections/lora/Body");
const { useLora } = await import("../src/components/create/sections/lora/store");
const { useReferences } = await import("../src/components/create/sections/references/store");
const { compare, compareLora } = await import("../src/components/create/sections/grid/entry");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = {
  id: "m", name: "m", engine: "mock", engine_name: "Mock", family: "krea2", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
} as ModelCard;

const param = { default: null, min: null, max: null, step: null, choices: [] };
const collisionValues = ["", "   ", '""', '"␠␠␠"', "␠␠␠"];
const collisionLabels = ['""', '"␠␠␠"', '\\"\\"', '\\"\\u2420\\u2420\\u2420\\"', "\\u2420\\u2420\\u2420"];
const plan: GridPlan = {
  cells: 2, labels: [], reset: [], seed: 1, seconds: 12, seconds_unknown: 0, vram_bytes: 0, ram_bytes: 0, model_loads: 1, blocked: [],
};
const install: ModelInstall = {
  status: null, downloading: false, asking: null, error: null, statusError: null,
  clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(async () => {}), pause: vi.fn(),
  view: () => ({ need: { ids: [], bytes: 0 }, running: false, paused: false, failed: false, job: null, pct: 0, line: "", cause: undefined }),
};

function ComparisonForm({ model, withComposer }: { model: ModelCard; withComposer: boolean }) {
  usePlanAsk();
  const launch = useLaunch({ model, task: null, busy: false, focusPrompt: () => {}, shake: () => {} });
  const shown = useGrids((s) => s.shown);
  return createElement(Fragment, null,
    createElement(Panel, { model, open: true, install }),
    createElement(FieldMenu),
    createElement(FrameCard, { value: "a sea", onChange: () => {} }),
    shown && createElement(GridStage, { id: shown }),
    withComposer
      ? createElement(Fragment, null,
        createElement(Composer, { model, task: null, busy: false, busyPct: null }),
        createElement(LoraBody, { model }),
      )
      : createElement("button", { id: "launch", onClick: () => launch.go(), "aria-label": launch.name }, launch.label),
  );
}

async function openForm(model: ModelCard, withComposer = false) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
  vi.spyOn(useFamilies.getState(), "load").mockResolvedValue(undefined);
  vi.spyOn(projectsApi, "history").mockResolvedValue({ history: [], kept: 0 });
  useCreate.setState({ loaded: true, models: [model], modelId: model.id, prompt: "a sea" });
  return createElement(I18nextProvider, { i18n }, createElement(ComparisonForm, { model, withComposer }));
}

async function mountForm(root: Root, form: Awaited<ReturnType<typeof openForm>>) {
  await act(async () => root.render(form));
  // The panel starts the LoRA watcher lazily; its asset load changes the section revision.
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(useLora.getState()).toMatchObject({ phase: "ready", error: null, bootError: null });
  const advGroup = document.querySelector<HTMLButtonElement>("button.cr-adv-toggle");
  if (advGroup && advGroup.getAttribute("aria-expanded") !== "true") {
    act(() => advGroup.click());
  }
}

const planned = () => act(async () => { await vi.advanceTimersByTimeAsync(320); });

function typeValue(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")!.set!.call(control, value);
  control.dispatchEvent(new Event("input", { bubbles: true }));
}

function enter(input: HTMLInputElement, isComposing = false) {
  return input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing }));
}

async function openAdvanced(host: HTMLElement) {
  const advGroup = host.querySelector<HTMLButtonElement>("button.cr-adv-toggle");
  if (advGroup && advGroup.getAttribute("aria-expanded") !== "true") act(() => advGroup.click());
  const button = [...host.querySelectorAll<HTMLButtonElement>(".cr-layer")].find((row) => row.textContent?.includes(en.create.form.advanced))!;
  await act(async () => button.click());
}

function mockGridCreate(labels: string[][] = []) {
  const [columns = [], rows = [""]] = labels;
  const cells = columns.flatMap((_, column) => rows.map((_, row) => ({
    at: labels.length > 1 ? [column, row] : [column], task: null, status: "queued" as const,
  })));
  return vi.spyOn(art, "gridCreate").mockImplementation(async ({ base, axes }) => ({
    id: "grid", created_at: 0, project: null, base, axes, reset: [], labels, live: false, counts: {}, cells,
  }));
}

beforeEach(() => {
  vi.spyOn(art, "assets").mockResolvedValue([{
    id: "lora-a", name: "Watercolor", kind: "lora", sub_kind: null, family: card.family, base: null,
    bytes: 1, verified: true, file: "loras/watercolor.safetensors", triggers: [], description: null,
    cover: false, examples: [], problems: [],
  }]);
});

afterEach(() => {
  useCreate.setState(useCreate.getInitialState(), true);
  useGrid.setState(useGrid.getInitialState(), true);
  useSections.setState({ asked: null, switches: {} });
  useGrids.setState(useGrids.getInitialState(), true);
  useLora.setState({ entries: [] });
  useReferences.setState(useReferences.getInitialState(), true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the Comparison section", () => {
  it("draws an axis of a LoRA's weight without updating itself without end", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    useLora.setState({ entries: [{ asset: "lora-a", name: "Watercolor", family: "krea2", base: null, triggers: [], weight: 1, enabled: true, autoOff: false }] as never });
    compareLora("lora-a");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(I18nextProvider, { i18n }, createElement(Body, { model: card }))); });
    expect(host.textContent).toContain("Columns");
    expect(host.querySelector("select")?.value).toBe("lora:lora-a");
    // a range from 0 to 1 by a quarter: five values
    expect(host.textContent).toContain("5 values");
    await act(async () => root.unmount());
  });

  it.each([true, false])("uses the cell memory plan when blocks is %s", async (blocks) => {
    vi.useFakeTimers();
    const problem = {
      code: "work_memory" as const, memory: "card" as const, when: "drawing" as const, blocks,
      text: "Cell needs more drawing memory", needed_bytes: 20, budget_bytes: 10, exits: [],
    };
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
      recipe, plan: { fit: "does_not_fit", vram_bytes: 20, ram_bytes: 0, seconds: null, strategy: "" },
      problems: [{ ...problem, text: "The base does not fit", blocks: true }], time_source: "engine", time_stale: false,
    }));
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue({ ...plan, blocked: [{ cell: 2, problems: [problem] }] });
    const create = mockGridCreate();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      const form = await openForm(card);
      await mountForm(root, form);
      await act(async () => compare("value", "size", ["512x512", "768x768"]));
      const button = host.querySelector<HTMLButtonElement>("#launch")!;
      await act(async () => button.click());
      expect(create).not.toHaveBeenCalled();
      expect(button.getAttribute("aria-label")).toContain(en.grid.plan.asking);
      await planned();
      expect(useCreate.getState().plan).toMatchObject({ state: "ok", fit: "does_not_fit" });
      expect(gridPlan).toHaveBeenCalledTimes(1);
      expect(host.querySelector(".gr-body")?.textContent).toContain(problem.text);
      if (blocks) expect(button.getAttribute("aria-label")).toContain("Picture “768x768”: Cell needs more drawing memory");
      else expect(button.getAttribute("aria-label")).not.toContain(problem.text);

      await act(async () => {
        const draft = useGrid.getState().drafts[0];
        useGrid.getState().update(draft.id, { values: ["512x512", "640x640"] });
      });
      await act(async () => button.click());
      expect(create).not.toHaveBeenCalled();
      expect(button.getAttribute("aria-label")).toContain(en.grid.plan.asking);
      await planned();
      await act(async () => button.click());
      expect(create).toHaveBeenCalledTimes(blocks ? 0 : 1);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("keeps the newer plan after a stale launch refusal and can retry an active refusal", async () => {
    vi.useFakeTimers();
    const loraRefusal = "This LoRA has no effect";
    const refusal = { code: "lora_not_matching", asset: "lora-a" };
    const single = vi.spyOn(art, "create").mockRejectedValueOnce(new ArtError(refusal.code, loraRefusal, refusal));
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
      recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 12, strategy: "" },
      problems: [], time_source: "engine", time_stale: false,
    }));
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue(plan);
    const create = mockGridCreate();
    const markRefusal = "Could not save the favorite";
    vi.spyOn(art, "markWork").mockRejectedValueOnce(new Error(markRefusal));
    let rejectA!: (reason: Error) => void;
    create.mockReturnValueOnce(new Promise<GridView>((_, reject) => { rejectA = reject; }));
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      const form = await openForm(card, true);
      useLora.setState({ entries: [{
        asset: "lora-a", name: "Watercolor", family: card.family, base: null, triggers: [], weight: 1, enabled: true, autoOff: false,
      }] });
      await mountForm(root, form);
      const button = host.querySelector<HTMLButtonElement>(".cr-composer .cr-main")!;
      const composerError = () => host.querySelector(".cr-composer .cr-failure")?.textContent;
      const loraCard = host.querySelector(".lr-entry")!;
      await act(async () => button.click());
      expect(single).toHaveBeenCalledWith(expect.objectContaining({
        model: card.id, loras: [expect.objectContaining({ asset: "lora-a" })],
      }), { ahead: false, project: null });
      expect(composerError()).toBe(loraRefusal);
      expect(loraCard.querySelector('[role="alert"]')?.textContent).toBe(loraRefusal);

      await act(async () => compare("value", "seed", [1, 2]));
      await planned();
      await act(async () => button.click());
      expect(create).toHaveBeenCalledTimes(1);
      expect(useCreate.getState()).toMatchObject({ submitError: null, submitRefusal: {}, submitRefusalModel: null });
      expect(loraCard.querySelector('[role="alert"]')).toBeNull();
      const draft = useGrid.getState().drafts[0];
      await act(async () => useGrid.getState().update(draft.id, { values: ["3", "4"] }));
      await planned();
      const { plan: newer, planKey, drafts: newerDrafts } = useGrid.getState();
      expect(newer.state).toBe("ok");
      await act(async () => useCreate.getState().mark("work", "favorite"));
      expect(composerError()).toBe(markRefusal);
      await act(async () => rejectA(new Error("Stale refusal")));
      expect(useGrid.getState().plan).toBe(newer);
      expect(useGrid.getState()).toMatchObject({ on: true, planKey, drafts: newerDrafts });
      expect(useCreate.getState().submitError).toContain("Stale refusal");
      expect(composerError()).toContain("Stale refusal");
      expect(composerError()).toContain(markRefusal);
      expect(loraCard.querySelector('[role="alert"]')).toBeNull();
      expect(button.getAttribute("aria-label")).not.toContain("Stale refusal");

      create.mockRejectedValueOnce(new Error("Temporary refusal"));
      await act(async () => button.click());
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ axes: [{ kind: "value", field: "seed", values: [3, 4] }] }));
      expect(button.getAttribute("aria-label")).toContain("Temporary refusal");
      expect(useCreate.getState().submitError).toBeNull();
      expect(composerError()).toBeUndefined();
      const retry = [...host.querySelectorAll<HTMLButtonElement>(".gr-body button")].find((one) => one.textContent === en.create.prompt.retry)!;
      await act(async () => retry.click());
      expect(gridPlan).toHaveBeenCalledTimes(3);
      expect(useGrid.getState().plan.state).toBe("ok");
      await act(async () => button.click());
      expect(create).toHaveBeenCalledTimes(3);
      expect(useGrids.getState().shown).toBe("grid");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("keeps the current result when plan responses arrive in reverse order", async () => {
    let rejectOld!: (reason: Error) => void;
    vi.spyOn(art, "gridPlan").mockResolvedValue(plan)
      .mockReturnValueOnce(new Promise<GridPlan>((_, reject) => { rejectOld = reject; }));
    const { add, askPlan } = useGrid.getState();
    add("value", "seed", ["1", "2"]);
    const axes = [{ kind: "value" as const, field: "seed", values: [1, 2] }];
    const old = askPlan({ model: card.id, prompt: "Before" }, axes);
    await askPlan({ model: card.id, prompt: "After" }, axes);
    const current = useGrid.getState().plan;
    expect(current.state).toBe("ok");
    rejectOld(new Error("Older plan refused"));
    await old;
    expect(useGrid.getState().plan).toBe(current);
  });

  it("queues Four Lights while comparison is pending or blocked, but requires base references", async () => {
    vi.useFakeTimers();
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
      recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 12, strategy: "" },
      problems: [], time_source: "engine", time_stale: false,
    }));
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue({
      ...plan, blocked: [{ cell: 1, problems: [{
        code: "work_memory", memory: "card", when: "drawing", blocks: true, text: "Not enough memory",
        needed_bytes: 20, budget_bytes: 10, exits: [],
      }] }],
    });
    const queue = vi.fn(useCreate.getState().queueSameSeed);
    let task = 0;
    const create = vi.spyOn(art, "create").mockImplementation(async (recipe) => ({
      id: "lights-" + ++task, recipe, units: [],
    }));
    const gridCreate = mockGridCreate();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      const form = await openForm(card);
      useCreate.setState({ queueSameSeed: queue });
      await mountForm(root, form);
      await act(async () => compare("value", "size", ["512x512", "768x768"]));
      const lights = [...host.querySelectorAll<HTMLButtonElement>(".pf-frame button")].find((one) => one.textContent === en.create.frame.fourLights)!;
      expect(lights.disabled).toBe(false);
      await planned();
      expect(useCreate.getState().plan).toMatchObject({ state: "ok", fit: "fits" });
      expect(gridPlan).toHaveBeenCalledTimes(1);
      expect(host.querySelector("#launch")?.getAttribute("aria-label")).toContain("Not enough memory");
      await act(async () => lights.click());
      expect(queue).toHaveBeenCalledWith([expect.any(String), expect.any(String), expect.any(String), expect.any(String)]);
      const caps = { ...card.caps, references: 1, required_reference: "Reference" };
      await act(async () => useCreate.setState({ models: [{ ...card, caps }] }));
      expect(lights.disabled).toBe(true);
      expect(create).toHaveBeenCalledTimes(4);

      const ref = { input: "light-reference" };
      await act(async () => useReferences.setState({ slots: [{
        id: "ref", source: ref, width: 512, height: 512, enabled: true, meaning: "none",
        crop: null, pad: null, offer: false, sent: { state: "ready", ref },
      }] }));
      expect(lights.disabled).toBe(false);
      expect(host.querySelector("#launch")?.getAttribute("aria-label")).toContain(en.grid.plan.asking);
      await act(async () => lights.click());
      expect(create).toHaveBeenCalledTimes(8);
      await planned();
      expect(host.querySelector("#launch")?.getAttribute("aria-label")).toContain("Not enough memory");
      expect(lights.disabled).toBe(false);
      await act(async () => lights.click());
      expect(create).toHaveBeenCalledTimes(12);
      for (const [recipe] of create.mock.calls.slice(4)) {
        expect(recipe).toMatchObject({ model: card.id, count: 1, references: [ref] });
      }
      expect(gridCreate).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each([true, false])("plans caption values from the actual panel (required: %s)", async (required) => {
    vi.useFakeTimers();
    const reason = "caption: a value is required";
    const model: ModelCard = { ...card, params: [{ ...param, key: "caption", kind: "text", required }] };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => {
      if (required) throw new ArtError("bad_request", reason, {});
      return { recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 12, strategy: "" }, problems: [], time_source: "engine", time_stale: false };
    });
    const values = required ? ["first", " second "] : [...collisionValues, " second "];
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue({ ...plan, cells: values.length });
    const create = mockGridCreate(required ? [] : [values]);
    const single = vi.spyOn(art, "create");
    try {
      const form = await openForm(model);
      await mountForm(root, form);
      await openAdvanced(host);
      const current = host.querySelector<HTMLInputElement>('[aria-label="caption"]')!;
      const panel = host.querySelector("aside")!;
      expect(current.value).toBe("");
      await act(async () => { current.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      const menu = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
      expect(menu.textContent).toBe("Compare values: caption");
      await act(async () => menu.click());
      const input = panel.querySelector<HTMLInputElement>(".gr-type")!;
      expect(document.activeElement).toBe(input);
      expect(useGrid.getState().drafts[0].values).toEqual(required ? [] : [""]);
      if (required) {
        await act(async () => typeValue(input, "first"));
        await act(async () => { enter(input); });
      } else {
        await act(async () => panel.querySelector<HTMLButtonElement>(".gr-x")!.click());
        await act(async () => panel.querySelector<HTMLButtonElement>(".gr-chips .cr-small")!.click());
        await act(async () => typeValue(input, "漢"));
        await act(async () => { expect(enter(input, true)).toBe(true); });
        expect(useGrid.getState().drafts[0].values).toEqual([""]);
        await act(async () => typeValue(input, "   "));
        await act(async () => { enter(input); });
        expect(Array.from(panel.querySelectorAll(".gr-text-value"), (chip) => chip.textContent)).toEqual(['""', '"␠␠␠"']);
        for (const value of collisionValues.slice(2)) {
          await act(async () => typeValue(input, value));
          await act(async () => { enter(input); });
        }
      }
      await act(async () => typeValue(input, " second "));
      await act(async () => { enter(input); });
      await planned();
      const axes = [{ kind: "value", field: "raw.caption", values }];
      expect(gridPlan).toHaveBeenCalledWith({ base: expect.objectContaining({ model: "m", prompt: "a sea" }), axes });
      expect(panel.querySelector(".gr-plan")?.textContent).toContain("12");
      const button = host.querySelector<HTMLButtonElement>("#launch")!;
      if (required) expect(useCreate.getState().plan).toMatchObject({ state: "refused", text: reason });
      expect(panel.textContent).not.toContain(reason);
      expect(button.getAttribute("aria-label")).not.toContain(reason);
      await act(async () => button.click());
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ axes }));
      if (!required) {
        const shown = [...collisionLabels, "␠second␠"];
        expect(Array.from(host.querySelectorAll(".gs-col"), (header) => header.textContent)).toEqual(shown);
        expect(Array.from(host.querySelectorAll(".gs-tile"), (tile) => tile.getAttribute("aria-label")))
          .toEqual(shown.map((label, column) => `[${column + 1}] ${label}`));
      }
      if (required) {
        expect(panel.textContent).toContain(reason);
        expect(button.getAttribute("aria-label")).toContain(reason);
        await act(async () => button.click());
        expect(single).not.toHaveBeenCalled();
        await planned();
        expect(panel.textContent).toContain(reason);
      }
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("uses the same distinct raw labels in rows, page selectors and cell names", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    useGrids.getState().made({
      id: "labels", created_at: 0, project: null, base: { model: card.id }, reset: [], live: false, counts: {},
      axes: [
        { kind: "value", field: "seed", values: [7] },
        { kind: "value", field: "raw.row", values: collisionValues },
        { kind: "value", field: "raw.page", values: collisionValues },
      ],
      labels: [["7"], collisionValues, collisionValues],
      cells: collisionValues.flatMap((_, page) => collisionValues.map((_, row) => ({
        at: [0, row, page], task: null, status: "queued",
      }))),
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(GridStage, { id: "labels" }))));
      expect(Array.from(host.querySelectorAll(".gs-row"), (header) => header.textContent)).toEqual(collisionLabels);
      const pages = Array.from(host.querySelectorAll<HTMLButtonElement>(".gs-head .cr-seg button"));
      expect(pages.map((button) => button.textContent)).toEqual(collisionLabels);
      for (const [page, button] of pages.entries()) {
        await act(async () => button.click());
        expect(Array.from(host.querySelectorAll(".gs-tile"), (tile) => tile.getAttribute("aria-label")))
          .toEqual(collisionLabels.map((label, row) => `[1, ${row + 1}, ${page + 1}] 7 × ${label} × ${collisionLabels[page]}`));
      }
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("distinguishes focused cells when raw values on both axes contain coordinate separators", async () => {
    vi.useFakeTimers();
    const columns = ["a × b", "a", "‹a × b›"];
    const rows = ["c", "b × c", "‹b × c›"];
    const model: ModelCard = { ...card, params: [
      { ...param, key: "column", kind: "text", required: false },
      { ...param, key: "row", kind: "text", required: false },
    ] };
    const axes = [
      { kind: "value", field: "raw.column", values: columns },
      { kind: "value", field: "raw.row", values: rows },
    ];
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
      recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 12, strategy: "" },
      problems: [], time_source: "engine", time_stale: false,
    }));
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue({ ...plan, cells: 9 });
    const create = mockGridCreate([columns, rows]);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      const form = await openForm(model);
      await mountForm(root, form);
      await act(async () => {
        compare("value", "raw.column", columns);
        compare("value", "raw.row", rows);
      });
      await planned();
      await act(async () => host.querySelector<HTMLButtonElement>("#launch")!.click());
      expect(gridPlan).toHaveBeenCalledWith(expect.objectContaining({ axes }));
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ axes }));
      expect(Array.from(host.querySelectorAll(".gs-col"), (header) => header.textContent))
        .toEqual(["‹a × b›", "a", "‹‹‹a × b›››"]);
      expect(Array.from(host.querySelectorAll(".gs-row"), (header) => header.textContent))
        .toEqual(["c", "‹b × c›", "‹‹‹b × c›››"]);

      const tiles = Array.from(host.querySelectorAll<HTMLElement>(".gs-tile"));
      const names = tiles.map((tile) => tile.getAttribute("aria-label"));
      expect(new Set(names).size).toBe(9);
      await act(async () => tiles[0].focus());
      expect(document.activeElement?.getAttribute("aria-label")).toBe("[1, 1] ‹a × b› × c");
      expect(document.getElementById(tiles[0].getAttribute("aria-describedby")!)?.textContent).toBe(en.grid.cell.queued);
      for (const key of ["ArrowRight", "ArrowDown"]) {
        await act(async () => {
          document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        });
      }
      expect(document.activeElement).toBe(tiles[4]);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("[2, 2] a × ‹b × c›");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("keeps colliding failure text out of the coordinate names and in the descriptions", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    const coordinates = ["a", "a: failed. b"];
    const reasons = ["b: failed. c", "c"];
    useGrids.getState().made({
      id: "failures", created_at: 0, project: null, base: { model: card.id }, reset: [], live: false, counts: {},
      axes: [{ kind: "value", field: "raw.caption", values: coordinates }],
      labels: [coordinates],
      cells: reasons.map((reason, column) => ({
        at: [column], task: `task-${column}`, status: "failed", error_text: reason,
      })),
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(GridStage, { id: "failures" }))));
      const tiles = Array.from(host.querySelectorAll<HTMLButtonElement>("button.gs-tile"));
      expect(tiles.map((tile) => tile.getAttribute("aria-label"))).toEqual(["[1] a", "[2] a: failed. b"]);
      const descriptions = tiles.map((tile) => document.getElementById(tile.getAttribute("aria-describedby")!)?.textContent);
      expect(descriptions).toEqual(reasons.map((reason) => `${en.grid.cell.failed}. ${reason}`));
      expect(tiles.map((tile) => tile.querySelector(".gs-reason")?.textContent)).toEqual(reasons);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("names equal matrix labels by column, row and page position", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    const fragments = ["cat", "dog", "cat + dog"];
    const matrixLabels = ["-", "cat", "dog", "cat + dog", "cat + dog", "cat + cat + dog", "dog + cat + dog", "cat + dog + cat + dog"];
    const rowLabels = ["1", "1"];
    const pageLabels = ["20", "20"];
    useGrids.getState().made({
      id: "matrix", created_at: 0, project: null, base: { model: card.id, prompt: fragments.join(", ") }, reset: [], live: false, counts: {},
      axes: [
        { kind: "matrix", fragments },
        { kind: "value", field: "seed", values: [1, 1] },
        { kind: "value", field: "steps", values: [20, 20] },
      ],
      labels: [matrixLabels, rowLabels, pageLabels],
      cells: pageLabels.flatMap((_, page) => rowLabels.flatMap((_, row) => matrixLabels.map((_, column) => ({
        at: [column, row, page], task: `task-${column}-${row}-${page}`, status: "queued",
      })))),
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(GridStage, { id: "matrix" }))));
      expect(Array.from(host.querySelectorAll(".gs-col"), (header) => header.textContent)).toEqual(matrixLabels);
      expect(Array.from(host.querySelectorAll(".gs-row"), (header) => header.textContent)).toEqual(rowLabels);
      expect(Array.from(host.querySelectorAll(".gs-head .cr-seg button"), (button) => button.textContent)).toEqual(pageLabels);

      const tiles = Array.from(host.querySelectorAll<HTMLButtonElement>("button.gs-tile"));
      const descriptions = () => tiles.map((tile) => tile.getAttribute("aria-describedby"));
      const firstPageDescriptions = descriptions();
      expect(firstPageDescriptions.every((id) => id && document.getElementById(id)?.textContent === en.grid.cell.queued)).toBe(true);
      await act(async () => tiles[3].focus());
      expect(document.activeElement?.getAttribute("aria-label")).toBe("[4, 1, 1] cat + dog × 1 × 20");
      for (const [key, name] of [
        ["ArrowRight", "[5, 1, 1] cat + dog × 1 × 20"],
        ["ArrowDown", "[5, 2, 1] cat + dog × 1 × 20"],
        ["PageDown", "[5, 2, 2] cat + dog × 1 × 20"],
      ]) {
        await act(async () => {
          document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        });
        expect(document.activeElement?.getAttribute("aria-label")).toBe(name);
      }
      expect(descriptions().every((id) => id && document.getElementById(id)?.textContent === en.grid.cell.queued)).toBe(true);
      expect(new Set([...firstPageDescriptions, ...descriptions()]).size).toBe(tiles.length * 2);
      await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
      });
      expect(descriptions()).toEqual(firstPageDescriptions);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("[5, 2, 1] cat + dog × 1 × 20");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("replans boolean and rectangle axes after fixing invalid JSON", async () => {
    vi.useFakeTimers();
    const rect = { x: 0, y: 0, w: 1, h: 1 };
    const inset = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const model: ModelCard = {
      ...card,
      params: [{ ...param, key: "detail", kind: "bool", default: false }, { ...param, key: "region", kind: "rectangle", default: rect }],
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const gridPlan = vi.spyOn(art, "gridPlan").mockResolvedValue({ ...plan, cells: 4 });
    vi.spyOn(art, "plan").mockImplementation(async (recipe) => ({
      recipe, plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: 12, strategy: "" },
      problems: [], time_source: "engine", time_stale: false,
    }));
    try {
      const form = await openForm(model);
      await mountForm(root, form);
      await openAdvanced(host);
      for (const name of ["detail", "region"]) {
        const button = host.querySelector<HTMLButtonElement>(`button[aria-label="Compare values: ${name}"]`)!;
        await act(async () => { button.focus(); button.click(); });
      }
      expect(Array.from(host.querySelectorAll<HTMLInputElement>(".gr-check input"), (input) => input.checked)).toEqual([true, true]);
      expect(host.querySelector(`[aria-label="${en.grid.how}"]`)).toBeNull();
      const first = useGrid.getState().drafts[0];
      const box = host.querySelector<HTMLTextAreaElement>(".gr-json")!;
      expect(document.activeElement).toBe(box);
      const values = [rect, inset].map((value) => JSON.stringify(value)).join("\n");
      await act(async () => typeValue(box, values));
      await planned();
      const axes = [
        { kind: "value", field: "raw.detail", values: [true, false] },
        { kind: "value", field: "raw.region", values: [rect, inset] },
      ];
      expect(gridPlan).toHaveBeenCalledTimes(1);
      expect(gridPlan).toHaveBeenLastCalledWith({ base: expect.objectContaining({ model: "m" }), axes });

      const invalid = '{"x":0.25,';
      await act(async () => typeValue(box, `${JSON.stringify(rect)}\n${invalid}`));
      expect(box.getAttribute("aria-invalid")).toBe("true");
      expect(host.querySelector('.gr-axis [role="alert"]')?.textContent).toBe(`It cannot be made as set: ${invalid}`);
      expect(host.querySelector("#launch")?.getAttribute("aria-label")).toContain(invalid);
      expect(useGrid.getState().drafts[0]).toBe(first);
      expect(useGrid.getState().drafts).toHaveLength(2);
      await planned();
      expect(gridPlan).toHaveBeenCalledTimes(1);
      expect(useGrid.getState().plan).toEqual({ state: "idle" });

      await act(async () => typeValue(box, values));
      await planned();
      expect(box.getAttribute("aria-invalid")).toBe("false");
      expect(gridPlan).toHaveBeenCalledTimes(2);
      expect(gridPlan).toHaveBeenLastCalledWith({ base: expect.objectContaining({ model: "m" }), axes });
      expect(host.querySelector(".gr-plan")?.textContent).toContain("12");
    } finally {
      await act(async () => root.unmount());
    }
  });
});
