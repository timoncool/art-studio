import type { ParseKeys } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Actions from "../src/components/create/Actions";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { useReferences } from "../src/components/create/sections/references/store";
import { shownOf } from "../src/components/create/taskViews";
import { art, type ModelCard, type Work } from "../src/lib/art";
import i18n from "../src/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model: ModelCard = {
  id: "current-model", name: "Current model", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: true, mask: "none", edit_by_words: false, references: 1, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 768, height: 768, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 1024, multiple: 8, max_pixels: 1048576 }, params: [],
};
const selected: UnitView = {
  jobId: null, index: 5, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
  work: "work-selected", size: { width: 768, height: 768 }, error: null, refusal: {},
};
const batch: TaskView = {
  id: "batch", model: "original-model", prompt: "a lake", operation: "create",
  units: [{ ...selected, index: 0, work: "work-neighbor" }, selected],
};
const labels = ["create.launch.refine", "create.upscale", "viewer.steps.asReference"] as const;

let host: HTMLDivElement;
let root: Root;

function Panel() {
  const tasks = useCreate((s) => s.tasks);
  const activeTask = useCreate((s) => s.activeTask);
  const activeUnit = useCreate((s) => s.activeUnit);
  return <Actions {...shownOf({ tasks, activeTask, activeUnit })} />;
}

function button(label: ParseKeys) {
  const matches = [...host.querySelectorAll<HTMLButtonElement>(".cr-result-actions button")]
    .filter((candidate) => candidate.textContent === i18n.t(label));
  expect(matches).toHaveLength(1);
  return matches[0];
}

beforeEach(() => {
  useCreate.setState({
    ...useCreate.getInitialState(), models: [model], modelId: model.id, loaded: true,
    tasks: [batch], activeTask: batch.id, activeUnit: selected.index,
    lineage: {
      "work-selected": { parent: null, operation: "create" },
      "work-neighbor": { parent: null, operation: "create" },
    },
  }, true);
  useFeed.setState(useFeed.getInitialState(), true);
  useReferences.setState(useReferences.getInitialState(), true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("next actions of the finished Create result", () => {
  it("does not retarget an open More menu when the selected picture changes", () => {
    act(() => root.render(<Panel />));
    act(() => host.querySelector<HTMLButtonElement>(".cr-more button")!.click());
    const menu = host.querySelector(".cr-more [role=menu]")!;
    act(() => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })); });
    expect(menu.isConnected).toBe(true);
    act(() => useCreate.getState().select(batch.id, 0));
    expect(host.querySelector(".cr-more [role=menu]")).toBeNull();
    expect(host.querySelector(".cr-more button")?.getAttribute("aria-expanded")).toBe("false");
    expect(shownOf(useCreate.getState()).unit?.work).toBe("work-neighbor");
  });

  it("offers only additional actions in More, keeping refine and hover tools out", () => {
    act(() => root.render(<Panel />));
    act(() => host.querySelector<HTMLButtonElement>(".cr-more button")!.click());
    const names = [...host.querySelectorAll("[role=menuitem]")].map(item => item.textContent);
    expect(names).toContain(i18n.t("create.launch.repeatExactly"));
    for (const label of ["create.launch.refine", "create.feed.menu.open", "create.feed.menu.download", "create.feed.menu.compare",
      "create.feed.menu.extend", "create.feed.menu.reference", "create.feed.menu.upscale"] as const) {
      expect(names).not.toContain(i18n.t(label));
    }
  });

  it.each([
    ["create.launch.refine", "refine"],
    ["create.upscale", "upscale"],
  ] as const)("opens %s on the exact selected work via its focusable native button", (label, mode) => {
    const create = vi.spyOn(art, "create");
    useCreate.setState({ start: { input: "previous-file", size: selected.size } });
    act(() => root.render(<Panel />));
    const action = button(label);
    expect(action.type).toBe("button");
    action.focus();
    expect(document.activeElement).toBe(action);
    act(() => {
      // Keyboard activation of a native button delivers a click with no pointer count.
      action.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(useCreate.getState()).toMatchObject({ mode, activeTask: batch.id, activeUnit: selected.index, start: null });
    expect(shownOf(useCreate.getState()).unit?.work).toBe("work-selected");
    expect(create).not.toHaveBeenCalled();
  });

  it("uses the selected work as a reference without changing the selected cell", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValue({ id: selected.work, ...selected.size } as Work);
    act(() => root.render(<Panel />));
    const reference = button("viewer.steps.asReference");
    expect(reference.disabled).toBe(false);
    await act(async () => { reference.click(); });
    expect(read).toHaveBeenCalledExactlyOnceWith("work-selected");
    expect(useReferences.getState().slots.map((slot) => slot.source)).toEqual([{ work: "work-selected" }]);
    expect(shownOf(useCreate.getState()).unit?.work).toBe("work-selected");
    expect(reference.disabled).toBe(true);
    expect(reference.closest("[data-tip]")?.getAttribute("data-tip")).toBe(i18n.t("create.refs.limit.full", { limit: 1 }));
  });

  it("explains why the current model cannot run each step and keeps upscaling model-independent", () => {
    const tipOf = (label: (typeof labels)[number]) => button(label).closest("[data-tip]")?.getAttribute("data-tip") ?? "";
    useCreate.setState({ models: [{ ...model, caps: { ...model.caps, refine: false, upscale: false, references: 0 } }] });
    act(() => root.render(<Panel />));
    expect(button("create.launch.refine").disabled).toBe(true);
    expect(tipOf("create.launch.refine")).toBe(i18n.t("create.launch.problem.cantRefine", { name: model.name }));
    expect(button("create.upscale").disabled).toBe(false);
    expect(tipOf("create.upscale")).not.toBe(i18n.t("create.launch.problem.cantUpscale", { name: model.name }));
    expect(button("viewer.steps.asReference").disabled).toBe(true);
    expect(tipOf("viewer.steps.asReference")).toBe(i18n.t("create.refs.limit.none"));

    act(() => { button("create.upscale").click(); });
    expect(useCreate.getState().mode).toBe("upscale");

    act(() => useCreate.setState({ mode: null, modelId: "missing" }));
    expect(labels.every((label) => button(label).disabled && tipOf(label) === i18n.t("create.launch.problem.noModel"))).toBe(true);
  });

  it("offers only compatible reference models and switches only on explicit selection", async () => {
    const read = vi.spyOn(art, "work").mockResolvedValue({ id: selected.work, ...selected.size } as Work);
    const create = vi.spyOn(art, "create");
    const fallback = { ...model, id: "ref-model", name: "Reference model" };
    useCreate.setState({ models: [{ ...model, caps: { ...model.caps, references: 0 } }, fallback,
      { ...fallback, id: "remote", place: "cloud" }], modelId: model.id });
    act(() => root.render(<Panel />));
    act(() => button("viewer.steps.asReference").click());
    expect(useCreate.getState().modelId).toBe(model.id);
    expect(read).not.toHaveBeenCalled();
    const choices = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(choices).toHaveLength(1);
    expect(choices[0].textContent).toContain(fallback.name);
    await act(async () => { choices[0].click(); });
    expect(useCreate.getState().modelId).toBe(fallback.id);
    expect(useReferences.getState().slots.map(slot => slot.source)).toEqual([{ work: "work-selected" }]);
    expect(create).not.toHaveBeenCalled();
  });

  it("offers an installed model that can run the step when the chosen one cannot", () => {
    const alt: ModelCard = { ...model, id: "alt-model", name: "Alt model", caps: { ...model.caps, refine: true, mask: "native", upscale: false, references: 0 } };
    useCreate.setState({
      models: [{ ...model, caps: { ...model.caps, refine: false, mask: "none", upscale: false, references: 0 } }, alt],
      modelId: model.id,
    });
    act(() => root.render(<Panel />));

    const refine = button("create.launch.refine");
    expect(refine.disabled).toBe(false);
    expect(refine.closest("[data-tip]")?.getAttribute("data-tip")).toContain(i18n.t("create.launch.problem.cantRefine", { name: model.name }));
    act(() => { refine.click(); });
    const menu = host.querySelector('[role="menu"]')!;
    expect(menu).not.toBeNull();
    const item = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((one) => one.textContent === alt.name)!;
    expect(item).toBeTruthy();
    act(() => { item.click(); });
    expect(useCreate.getState().modelId).toBe(alt.id);
    expect(useCreate.getState().mode).toBe("refine");

    act(() => useCreate.setState({ mode: null, modelId: model.id }));
    act(() => root.render(<Panel />));
    const extend = button("create.extend");
    expect(extend.disabled).toBe(false);
    act(() => { extend.click(); });
    const extendMenu = host.querySelector('[role="menu"]')!;
    const extendItem = [...extendMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((one) => one.textContent === alt.name)!;
    expect(extendItem).toBeTruthy();
    act(() => { extendItem.click(); });
    expect(useCreate.getState().modelId).toBe(alt.id);
    expect(useCreate.getState().mode).toBe("extend");
  });

  it("focuses compatible models and ignores a stale choice after switching pictures", () => {
    const first = { ...model, id: "first", name: "First" };
    const second = { ...model, id: "second", name: "Second" };
    useCreate.setState({ models: [{ ...model, caps: { ...model.caps, refine: false } }, first, second] });
    act(() => root.render(<Panel />));
    act(() => button("create.launch.refine").click());
    const items = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(document.activeElement).toBe(items[0]);
    act(() => { items[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(document.activeElement).toBe(items[1]);
    act(() => {
      useCreate.setState({ activeUnit: 0 });
      items[1].click();
      expect(useCreate.getState().modelId).toBe(model.id);
      expect(useCreate.getState().mode).toBeNull();
    });
  });

  it("does not trust a model card after the current list fails to load", () => {
    act(() => root.render(<Panel />));
    const actions = labels.map(button);
    expect(actions.every((action) => !action.disabled)).toBe(true);
    act(() => useCreate.setState({ loadError: "model list failed" }));
    expect(actions.every((action) => action.disabled && action.closest("[data-tip]")?.getAttribute("data-tip") === i18n.t("create.unavailable.other"))).toBe(true);
  });

  it.each([
    { status: "running", work: selected.work },
    { status: "done", work: null },
  ] satisfies Pick<UnitView, "status" | "work">[])("leaves unfinished or missing work inert ($status, $work)", (change) => {
    useCreate.setState({ tasks: [{ ...batch, units: [{ ...selected, ...change }] }] });
    act(() => root.render(<Panel />));
    expect(host.querySelector(".cr-result-actions")?.hasAttribute("inert")).toBe(true);
    expect(labels.every((label) => button(label).disabled)).toBe(true);
  });

  it("does not write through a result row whose selection has already changed", async () => {
    const read = vi.spyOn(art, "work");
    act(() => root.render(<Panel />));
    const actions = labels.map(button);
    expect(actions.every((action) => !action.disabled)).toBe(true);
    const referencesBefore = useReferences.getState();
    await act(async () => {
      useCreate.setState({ activeUnit: 0 });
      const afterSelection = useCreate.getState();
      // Invoke the old controls before React commits the newly selected work.
      actions.forEach((action) => action.click());
      expect(useCreate.getState()).toBe(afterSelection);
    });
    expect(read).not.toHaveBeenCalled();
    expect(useReferences.getState()).toBe(referencesBefore);
    expect(shownOf(useCreate.getState()).unit?.work).toBe("work-neighbor");
  });
});
