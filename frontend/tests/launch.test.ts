import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import i18n from "../src/lib/i18n";
import { art, ArtError, type ModelCard, type Planned, type Recipe, type Work } from "../src/lib/art";
import Composer from "../src/components/create/Composer";
import { mainLabel } from "../src/components/create/createLogic";
import { useCreate, type PlanLine, type TaskView, type UnitView } from "../src/components/create/createStore";
import {
  blocking, buttonMenu, clock, exactRecipe, headerStatus, heldStrength, keptStrength, refineMax, launchProblems, leftOf, nearestRefineStrength, outcomeOf, paceAfter, progressLine, refineRecipe, refineStrengthPositions,
  remaining, repeatedSettings, requiredAction, routeOf, span, stageKey, startOnStage, typedStrength, withNewSeeds, wordsStops, type Fixes, type LaunchState,
} from "../src/components/create/launch";
import { fourVariants, repeatExactly } from "../src/components/create/launchActions";
import { RouteLine } from "../src/components/create/LaunchButton";
import { ModelNeeds, StrengthField } from "../src/components/create/LaunchParts";
import type { Problem } from "../src/components/create/sections";
import { useReferences } from "../src/components/create/sections/references/store";
import { applied } from "../src/components/create/taskViews";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";

const card = (id: string, change: Partial<ModelCard> = {}, caps: Partial<ModelCard["caps"]> = {}): ModelCard => ({
  id, name: id.toUpperCase(), engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true, ...caps },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
  ...change,
});
const m1 = card("m1");
const withInputs = { ...m1, caps: { ...m1.caps, references: 1, required_reference: "Composition reference", required_mask: "Subject mask" } };
const maskOnly = { ...m1, caps: { ...m1.caps, create: false, refine: false, required_mask: "Subject mask" } };
const square = { width: 1024, height: 1024 };
const none = { left: 0, right: 0, top: 0, bottom: 0 };
const fits: PlanLine = { state: "ok", fit: "fits", seconds: 24, otherStart: false, width: 1024, height: 1024, problems: [] };

const unit = (change: Partial<UnitView> = {}): UnitView => ({
  jobId: "j", index: 0, seed: 7, status: "running", position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0, work: null, size: square, error: null, refusal: {}, ...change,
});
const task = (units: UnitView[], change: Partial<TaskView> = {}): TaskView => ({ id: "t1", prompt: "a lake", model: "m1", operation: "create", units, ...change });

const calls: string[] = [];
const fixes: Fixes = {
  openPanel: () => calls.push("panel"), openModels: () => calls.push("models"), focusPrompt: () => calls.push("prompt"),
  useSize: (size) => calls.push(`size ${size.width}x${size.height}`), pickStart: () => calls.push("start"),
};
const form = (change: Partial<LaunchState> = {}): LaunchState => ({ mode: null, variation: "slight", model: m1, prompt: "a lake", plan: fits, sides: none, hasStart: true, sections: [], ...change });
const ids = (problems: Problem[]) => problems.map((problem) => problem.id);

describe("the main button's name", () => {
  it("names a variation and a refinement like the other modes, and queues while something is made", () => {
    expect(mainLabel({ mode: "vary", busy: false, again: true })).toBe("vary");
    expect(mainLabel({ mode: "refine", busy: false, again: false })).toBe("refine");
    expect(mainLabel({ mode: "refine", busy: true, again: false })).toBe("enqueue");
    expect(mainLabel({ mode: null, busy: false, again: false })).toBe("go");
    expect(mainLabel({ mode: null, busy: false, again: true })).toBe("again");
    expect(mainLabel({ mode: "upscale", busy: false, again: false })).toBe("upscale");
    expect(mainLabel({ mode: "extend", busy: false, again: false })).toBe("extend");
  });
});

describe("launchProblems", () => {
  beforeEach(() => { calls.length = 0; });
  it("finds nothing in a form that can launch", () => {
    expect(launchProblems(form(), fixes)).toEqual([]);
  });
  it("names a missing model, an empty prompt and a model that is not installed, each with its fix", () => {
    const missing = launchProblems(form({ model: undefined, prompt: "  " }), fixes);
    expect(ids(missing)).toEqual(["no-model", "empty-prompt"]);
    missing.forEach((problem) => problem.fix?.run());
    expect(calls).toEqual(["panel", "prompt"]);
    const absent = launchProblems(form({ model: card("m2", { unavailable: { code: "not_installed", detail: "" } }) }), fixes);
    expect(ids(absent)).toEqual(["model-unavailable"]);
    expect(absent[0].words).toEqual({ key: "create.launch.problem.notInstalled", values: { name: "M2" } });
    absent[0].fix?.run();
    expect(calls).toEqual(["panel", "prompt", "models"]);
  });
  it("blocks a picture that does not fit and a refusal, and offers the size the model takes", () => {
    expect(ids(launchProblems(form({ plan: { ...fits, fit: "does_not_fit" } as PlanLine }), fixes))).toEqual(["does-not-fit"]);
    expect(launchProblems(form({ plan: { ...fits, fit: "with_offload" } as PlanLine }), fixes)).toEqual([]);
    expect(launchProblems(form({ plan: { ...fits, nativePlacement: true, fit: "does_not_fit" } as PlanLine }), fixes)).toEqual([]);
    const refused = launchProblems(form({ plan: { state: "refused", text: "too large", refusal: { alternative: { width: 1024, height: 768 } } } }), fixes);
    expect(refused[0].words.values).toEqual({ text: "too large" });
    refused[0].fix?.run();
    expect(calls).toEqual(["size 1024x768"]);
    expect(launchProblems(form({ plan: { state: "refused", text: "no", refusal: {} } }), fixes)[0].fix).toBeUndefined();
  });
  it("lets a missing-file refusal retry the same form without offering to launch it", () => {
    const retryPlan = vi.fn();
    const state = form({ plan: { state: "refused", text: "Missing model file", refusal: { code: "missing_file" } } });
    const [problem] = launchProblems(state, { ...fixes, retryPlan });
    expect(blocking([problem])).toEqual([problem]);
    expect(problem.fix?.words.key).toBe("create.prompt.retry");
    problem.fix?.run();
    expect(retryPlan).toHaveBeenCalledOnce();
    expect(state.prompt).toBe("a lake");
  });
  it("keeps the restored-file plan blocked until the same prompt is accepted by the service", async () => {
    const before = useCreate.getState();
    let finish!: (value: Planned) => void;
    const restored = new Promise<Planned>((resolve) => { finish = resolve; });
    const ask = vi.spyOn(art, "plan")
      .mockRejectedValueOnce(new ArtError("missing_file", "Restore the missing file", {}))
      .mockReturnValueOnce(restored);
    try {
      useCreate.setState({ loaded: true, models: [m1], modelId: m1.id, prompt: "a lake", mode: null });
      await useCreate.getState().askPlan();
      expect(useCreate.getState().plan).toMatchObject({ state: "refused", refusal: { code: "missing_file" } });
      const retry = useCreate.getState().askPlan({ keepRefusal: true });
      expect(useCreate.getState().plan.state).toBe("refused");
      expect(ask.mock.calls[1][0]).toEqual(ask.mock.calls[0][0]);
      finish({
        recipe: { model: m1.id, prompt: "a lake", width: 1024, height: 1024 },
        plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: null, strategy: "fixture" },
        problems: [], time_source: "unknown", time_stale: false,
      });
      await retry;
      expect(useCreate.getState().plan.state).toBe("ok");
      expect(useCreate.getState().prompt).toBe("a lake");
    } finally {
      ask.mockRestore();
      useCreate.setState(before);
    }
  });
  it("counts a model that cannot run once, though the plan refuses it too, and words a broken engine as what it is", () => {
    const refusal: PlanLine = { state: "refused", text: "the model is not installed", refusal: {} };
    expect(ids(launchProblems(form({ model: card("m2", { unavailable: { code: "not_installed", detail: "" } }), plan: refusal }), fixes))).toEqual(["model-unavailable"]);
    expect(ids(launchProblems(form({ model: undefined, plan: refusal }), fixes))).toEqual(["no-model"]);
    const broken = launchProblems(form({ model: card("m2", { unavailable: { code: "engine_library_missing", detail: "" } }) }), fixes);
    expect(broken.map((problem) => problem.words)).toEqual([{ key: "create.unavailable.engine_library_missing" }]);
    broken[0].fix?.run();
    expect(calls).toEqual(["panel"]);
  });
  it("adds the sections' problems after the form's own and counts only those that block", () => {
    const sections: Problem[] = [
      { id: "lora-family", words: { key: "create.off" }, blocks: true },
      { id: "lora-weight", words: { key: "create.changed" }, blocks: false },
    ];
    const found = launchProblems(form({ prompt: "", sections }), fixes);
    expect(ids(found)).toEqual(["empty-prompt", "lora-family", "lora-weight"]);
    expect(ids(blocking(found))).toEqual(["empty-prompt", "lora-family"]);
  });
  it("asks a refinement and a redrawn variation for a model that can refine, and not 'more like this'", () => {
    const cannot = card("m3", {}, { refine: false });
    expect(ids(launchProblems(form({ mode: "refine", model: cannot }), fixes))).toEqual(["cannot-refine"]);
    expect(ids(launchProblems(form({ mode: "vary", variation: "strong", model: cannot }), fixes))).toEqual(["cannot-refine"]);
    expect(launchProblems(form({ mode: "vary", variation: "alike", model: cannot }), fixes)).toEqual([]);
    expect(launchProblems(form({ mode: "vary", prompt: "" }), fixes)).toEqual([]);
  });
  it("needs a start picture for a refinement, sides for an extension, and a picture for a model that makes none from words", () => {
    expect(ids(launchProblems(form({ mode: "refine", hasStart: false }), fixes))).toEqual(["no-start"]);
    expect(ids(launchProblems(form({ mode: "extend" }), fixes))).toEqual(["no-sides"]);
    expect(launchProblems(form({ mode: "extend", sides: { ...none, left: 64 } }), fixes)).toEqual([]);
    const fromPicture = launchProblems(form({ model: card("m4", {}, { create: false }) }), fixes);
    expect(ids(fromPicture)).toEqual(["needs-picture"]);
    fromPicture[0].fix?.run();
    expect(calls).toEqual(["start"]);
  });
  it("judges 'more like this' by the picture's own model, not the form's", () => {
    const alike = { mode: "vary", variation: "alike" } as const;
    expect(launchProblems(form({ ...alike, model: undefined, picture: { id: "m1", card: m1 } }), fixes)).toEqual([]);
    const gone = launchProblems(form({ ...alike, picture: { id: "m9", card: undefined } }), fixes);
    expect(gone.map((problem) => problem.words)).toEqual([{ key: "create.launch.problem.notInstalled", values: { name: "m9" } }]);
    gone[0].fix?.run();
    expect(calls).toEqual(["models"]);
    const absent = card("m2", { unavailable: { code: "not_installed", detail: "" } });
    expect(ids(launchProblems(form({ ...alike, picture: { id: "m2", card: absent } }), fixes))).toEqual(["model-unavailable"]);
  });
  it("asks a refinement of a picture file for words when nothing is typed and the form has no prompt", () => {
    const found = launchProblems(form({ mode: "refine", noWords: true }), fixes);
    expect(ids(found)).toEqual(["empty-prompt"]);
    found[0].fix?.run();
    expect(calls).toEqual(["prompt"]);
  });
  it("leaves the sections out of an upscale and an extension", () => {
    const sections: Problem[] = [{ id: "lora-family", words: { key: "create.off" }, blocks: true }];
    expect(launchProblems(form({ mode: "upscale", sections }), fixes)).toEqual([]);
  });

  it("does not gate the upscale dialog on the chosen model's upscale flag", () => {
    expect(launchProblems(form({ mode: "upscale", model: card("m5", {}, { upscale: false }) }), fixes)).toEqual([]);
  });

  it("names the required reference without demanding a mask for Create or Refine", () => {
    const missing = launchProblems(form({ model: withInputs, inputs: {} }), fixes);
    expect(ids(missing)).toEqual(["needs-reference"]);
    expect(requiredAction(missing)?.words.values).toEqual({ list: "Composition reference" });
    const references = [{ input: "input-1" }];
    expect(launchProblems(form({ model: withInputs, inputs: { references } }), fixes)).toEqual([]);
    expect(launchProblems(form({ model: withInputs, mode: "refine", inputs: { references } }), fixes)).toEqual([]);
    const maskRequired = launchProblems(form({ model: maskOnly }), fixes);
    expect(ids(maskRequired)).toEqual(["needs-mask"]);
    expect(requiredAction(maskRequired)?.words.values).toEqual({ list: "Subject mask" });
    expect(maskRequired[0].fix).toBeUndefined();
  });

  it("does not offer an unusable reference picker for Extend", () => {
    const extend = form({ model: withInputs, mode: "extend", sides: { ...none, left: 64 } });
    const missing = launchProblems(extend, fixes);
    expect(ids(missing)).toEqual(["needs-reference"]);
    expect(requiredAction(missing)?.words.values).toEqual({ list: "Composition reference" });
    expect(missing[0].fix?.words.key).toBe("create.launch.fix.anotherModel");
    missing[0].fix?.run();
    expect(calls).toEqual(["panel"]);
    expect(ids(launchProblems({ ...extend, inputs: { references: [{ input: "input-1" }] } }, fixes))).toEqual(["needs-reference"]);
    expect(launchProblems({ ...extend, model: maskOnly }, fixes)).toEqual([]);
  });
});

it("names missing inputs under the model and on the button, and Ctrl+Enter cannot launch", async () => {
  const previous = useCreate.getState();
  const references = useReferences.getState();
  const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
  reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  host.dataset.keyArea = "feed";
  document.body.append(host);
  const root = createRoot(host);
  const press = vi.fn(async () => true);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/prompts/styles")) return Response.json({ styles: [] });
    if (url.endsWith("/prompts/wildcards")) return Response.json({ wildcards: [], total: 0 });
    throw new Error(`Unexpected request: ${url}`);
  });
  try {
    useReferences.setState({ slots: [] });
    useCreate.setState({ models: [withInputs], modelId: withInputs.id, prompt: "a lake", mode: null, plan: fits, submitting: false, press });
    await act(async () => {
      root.render(createElement("div", null,
        createElement(ModelNeeds, { model: withInputs }),
        createElement(Composer, { model: withInputs, task: null, busy: false, busyPct: null }),
      ));
    });
    expect(host.querySelector("small")?.textContent).toContain("Composition reference");
    expect(host.querySelector("small")?.textContent).toContain("Subject mask");
    expect(host.querySelector(".cr-main")?.getAttribute("aria-label")).toContain("Composition reference");
    act(() => host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(press).not.toHaveBeenCalled();
    expect(host.querySelector(".cr-problems")?.textContent).toContain("Composition reference");
    expect(host.querySelector(".cr-problems")?.textContent).not.toContain("Subject mask");
    const ref = { input: "my-picture" };
    act(() => useReferences.setState({
      slots: [{ id: "my-picture", source: ref, width: 1024, height: 1024, enabled: true, meaning: "none",
        crop: null, pad: null, offer: false, sent: { state: "ready", ref } }],
    }));
    expect(host.querySelector("small")?.textContent).not.toContain("Composition reference");
    expect(host.querySelector("small")?.textContent).toContain("Subject mask");
    act(() => host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(press).toHaveBeenCalledOnce();
    press.mockClear();
    await act(async () => {
      useReferences.setState({ slots: [] });
      useCreate.setState({ models: [maskOnly] });
      root.render(createElement(Composer, { model: maskOnly, task: null, busy: false, busyPct: null }));
    });
    expect(host.querySelector(".cr-main")?.getAttribute("aria-label")).toContain("Subject mask");
    act(() => host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })));
    expect(press).not.toHaveBeenCalled();
    expect(host.querySelector(".cr-problems")?.textContent).toContain("Subject mask");
  } finally {
    act(() => root.unmount());
    host.remove();
    useCreate.setState(previous);
    useReferences.setState(references);
    fetch.mockRestore();
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

it("describes the Create button with the current formula and keeps launch priority and memory refusal", async () => {
  const previous = useCreate.getState();
  const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
  reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const press = vi.fn(async () => true);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/prompts/styles")) return Response.json({ styles: [] });
    if (url.endsWith("/prompts/wildcards")) return Response.json({ wildcards: [], total: 0 });
    throw new Error(`Unexpected request: ${url}`);
  });
  const estimate = () => host.querySelector('.cr-route [role="status"]')?.textContent;
  const tooltip = () => document.body.querySelector('[role="tooltip"]')?.textContent;
  const formula = "1 prompt × 4 → 4 pictures";
  try {
    useCreate.setState({ models: [m1], modelId: m1.id, prompt: "a lake", count: 4, mode: null, plan: fits, submitting: false, press });
    await act(async () => {
      root.render(createElement(Composer, { model: m1, task: null, busy: false, busyPct: null }));
    });
    expect(estimate()).toBe("~24 s");
    const button = host.querySelector<HTMLButtonElement>("button.cr-main")!;
    const route = host.querySelector(".cr-route")!;
    const descriptionId = button.getAttribute("aria-describedby")!;
    expect(descriptionId).toBeTruthy();
    const description = document.getElementById(descriptionId);
    expect(route.contains(description)).toBe(true);
    expect(description?.textContent).toBe(formula);
    expect(button.parentElement?.hasAttribute("tabindex")).toBe(false);
    expect(button.tabIndex).toBe(0);
    expect(tooltip()).toBeUndefined();

    act(() => button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(tooltip()).toBe(formula);
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(press).toHaveBeenCalledExactlyOnceWith({ ahead: true });
    press.mockClear();
    act(() => button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
    expect(tooltip()).toBeUndefined();

    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Create");
    expect(button.getAttribute("aria-describedby")).toBe(descriptionId);
    expect(tooltip()).toBe(formula);
    act(() => useCreate.setState({ count: 1 }));
    expect(description?.textContent).toBe("1 prompt → 1 picture");
    expect(tooltip()).toBe("1 prompt → 1 picture");
    act(() => button.blur());
    expect(tooltip()).toBeUndefined();

    act(() => useCreate.setState({ plan: { ...fits, otherStart: true } }));
    expect(estimate()).toBe("~24 s, measured on pictures that started otherwise (with or without loading the model)");

    act(() => useCreate.setState({ plan: { state: "asking" } }));
    expect(estimate()).toBe("Checking…");
    expect(host.querySelector(".cr-route")?.textContent).not.toContain("~24 s");

    for (const seconds of [null, 0, -1, NaN, Infinity]) {
      act(() => useCreate.setState({ plan: { ...fits, seconds, otherStart: true } }));
      expect(estimate()).toBe("time not known yet");
    }

    act(() => useCreate.setState({ plan: { ...fits, fit: "does_not_fit", seconds: null } }));
    expect(estimate()).toBe("time not known yet");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('.cr-problems[role="group"]')?.textContent).toContain("This picture does not fit the memory");
    expect(press).not.toHaveBeenCalled();

    act(() => useCreate.setState({ plan: { state: "idle" } }));
    expect(estimate()).toBeUndefined();

    act(() => {
      useCreate.setState({ count: 4, plan: fits });
      root.render(createElement(RouteLine, { model: m1, busy: true }));
    });
    expect(host.querySelector(".cr-route")?.textContent).toContain(formula);
    expect(host.querySelector(".cr-route")?.textContent).toContain(m1.name);
    expect(host.querySelector(".cr-route")?.textContent).toContain("Shift+click: first in the queue");
    expect(estimate()).toBe("~24 s");
  } finally {
    act(() => root.unmount());
    host.remove();
    useCreate.setState(previous);
    fetch.mockRestore();
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

describe("the menu beside the main button", () => {
  it("lists every mode with the current one marked, then the quick launch", () => {
    const menu = buttonMenu("refine", true);
    expect(menu.modes.map((entry) => entry.id)).toEqual(["create", "vary", "refine", "upscale", "extend"]);
    expect(menu.modes.filter((entry) => entry.on).map((entry) => entry.id)).toEqual(["refine"]);
    expect(menu.quick).toEqual([{ id: "four", on: false, ready: true }]);
    expect(buttonMenu(null, true).modes[0]).toEqual({ id: "create", on: true, ready: true });
  });
  it("keeps Create and Refine ready with no picture on screen, and nothing that works on one", () => {
    const menu = buttonMenu(null, false);
    expect([...menu.modes, ...menu.quick].filter((entry) => entry.ready).map((entry) => entry.id)).toEqual(["create", "refine"]);
  });
});

describe("the strength being typed", () => {
  it("is taken only when the text already names a whole percent inside the range", () => {
    expect(typedStrength("4")).toBeNull();
    expect(typedStrength("40")).toBe(40);
    expect(typedStrength("35")).toBe(35);
    expect(typedStrength("")).toBeNull();
    expect(typedStrength("400")).toBeNull();
    expect(typedStrength("4.5")).toBeNull();
  });
  it("is brought into the range when the field is left", () => {
    expect(keptStrength(3)).toBe(5);
    expect(keptStrength(400)).toBe(95);
    expect(keptStrength(44.6)).toBe(45);
  });
  it("stops at the strongest the model publishes, never above the window's own", () => {
    expect(refineMax(card("a", {}, { max_refine_strength: 0.95 }))).toBe(95);
    expect(refineMax(card("b", {}, { max_refine_strength: 0.8 }))).toBe(80);
    expect(refineMax(card("c", {}, { max_refine_strength: null }))).toBe(95);
    expect(refineMax(card("d"))).toBe(95);
    expect(refineMax(undefined)).toBe(95);
    expect(keptStrength(90, 80)).toBe(80);
    expect(typedStrength("90", 80)).toBeNull();
    expect(typedStrength("80", 80)).toBe(80);
    expect(heldStrength(95, card("e", {}, { max_refine_strength: 0.7 }))).toBe(70);
    expect(heldStrength(40, card("f", {}, { max_refine_strength: 0.7 }))).toBe(40);
  });
});

describe("the refinement strength slider", () => {
  it("snaps to a whole-schedule fraction, not past a cap between fractions", () => {
    const positions = refineStrengthPositions(4, 90);
    expect(positions.at(-1)).toBe(80);
    expect(nearestRefineStrength(positions, 72)).toBe(400 / 6);
    expect(nearestRefineStrength(positions, 95)).toBe(80);
    expect(nearestRefineStrength(refineStrengthPositions(1000, 95), 95)).toBeUndefined();
  });

  it("respects the schedule limit and excludes fractions that ceil to a different schedule in f32", () => {
    expect(refineStrengthPositions(60, 95)[0]).toBe(6);
    const positions = refineStrengthPositions(4, 80);
    expect(positions[0]).toBe(5);
    expect(positions).toContain(400 / 64);
    expect(positions).not.toContain(400 / 61);
    expect(positions.at(-1)).toBe(80);
  });
});

describe("routeOf", () => {
  const base = { model: m1, size: square, count: 4, plan: fits, shown: { width: 768, height: 512 }, factor: 2, sides: { left: 64, right: 64, top: 0, bottom: 0 } };
  it("gives a creation its model, size, count and the plan's time", () => {
    expect(routeOf({ ...base, mode: null })).toEqual({ model: "M1", size: square, pictures: 4, seconds: 24, otherStart: false, slower: false });
    expect(routeOf({ ...base, mode: null, plan: { ...fits, otherStart: true } })).toMatchObject({ seconds: 24, otherStart: true });
    expect(routeOf({ ...base, mode: null, plan: { ...fits, fit: "with_offload" } as PlanLine }).slower).toBe(true);
    expect(routeOf({ ...base, mode: null, plan: { ...fits, nativePlacement: true, fit: "with_offload" } as PlanLine }).slower).toBe(false);
    expect(routeOf({ ...base, mode: null, plan: { state: "asking" } }).seconds).toBeNull();
  });
  it("gives a mode the size of what it makes from the picture on screen", () => {
    expect(routeOf({ ...base, mode: "upscale" })).toMatchObject({ size: { width: 1536, height: 1024 }, pictures: 1, seconds: null });
    expect(routeOf({ ...base, mode: "extend" })).toMatchObject({ size: { width: 896, height: 512 }, pictures: 1 });
    expect(routeOf({ ...base, mode: "vary" })).toMatchObject({ size: { width: 768, height: 512 }, pictures: 4 });
    expect(routeOf({ ...base, mode: "refine", shown: null }).size).toBeNull();
  });
});

describe("times", () => {
  it("writes a countdown as a clock", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(40.4)).toBe("0:40");
    expect(clock(65)).toBe("1:05");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(-5)).toBe("0:00");
  });
  it("writes a plan in seconds below a minute and a half and in minutes above", () => {
    expect(span(0.2)).toEqual({ key: "create.launch.seconds", values: { value: 1 } });
    expect(span(24)).toEqual({ key: "create.launch.seconds", values: { value: 24 } });
    expect(span(89)).toEqual({ key: "create.launch.seconds", values: { value: 89 } });
    expect(span(150)).toEqual({ key: "create.launch.minutes", values: { value: 3 } });
  });
  it("rounds what is left: up to 5 s below a minute, whole minutes below an hour, hours with minutes above", () => {
    const seconds = (value: number) => ({ key: "create.launch.leftSeconds", values: { value } });
    const minutes = (value: number) => ({ key: "create.launch.leftMinutes", values: { value } });
    expect(remaining(0)).toEqual(seconds(5));
    expect(remaining(3)).toEqual(seconds(5));
    expect(remaining(38)).toEqual(seconds(40));
    expect(remaining(40)).toEqual(seconds(40));
    expect(remaining(41)).toEqual(seconds(45));
    expect(remaining(55)).toEqual(seconds(55));
    expect(remaining(56)).toEqual(minutes(1));
    expect(remaining(89)).toEqual(minutes(1));
    expect(remaining(95)).toEqual(minutes(2));
    expect(remaining(3569)).toEqual(minutes(59));
    expect(remaining(3600)).toEqual({ key: "create.launch.leftHours", values: { hours: 1, minutes: 0 } });
    expect(remaining(4500)).toEqual({ key: "create.launch.leftHours", values: { hours: 1, minutes: 15 } });
    expect(remaining(-4)).toEqual(seconds(5));
  });
});

describe("the pace of the steps", () => {
  it("does not take the way to the first step as a sample", () => {
    expect(paceAfter({ step: 0, pace: null, stepAt: undefined }, 1, 9000)).toEqual({ pace: null, stepAt: 9000 });
  });
  it("measures the seconds of a step and smooths the next samples", () => {
    const first = paceAfter({ step: 1, pace: null, stepAt: 9000 }, 2, 10_000);
    expect(first).toEqual({ pace: 1, stepAt: 10_000 });
    const second = paceAfter({ step: 2, ...first }, 4, 14_000);
    expect(second.pace).toBeCloseTo(1 * 0.7 + 2 * 0.3);
    expect(paceAfter({ step: 4, ...second }, 4, 15_000)).toEqual(second);
  });
  it("is kept by the unit as its events come", () => {
    let one = applied(unit({ status: "queued" }), { type: "running" }, 1000);
    expect(one).toMatchObject({ status: "running", startedAt: 1000, stageAt: 1000 });
    one = applied(one, { type: "progress", stage: "loading" }, 2000);
    expect(one).toMatchObject({ stage: "loading", stageAt: 2000 });
    one = applied(one, { type: "progress", stage: "sampling", step: 1, steps: 20 }, 8000);
    one = applied(one, { type: "progress", stage: "sampling", step: 2, steps: 20, eta_s: 30 }, 9500);
    expect(one).toMatchObject({ step: 2, steps: 20, pace: 1.5, stepAt: 9500, stageAt: 8000, eta: 30, etaAt: 9500, startedAt: 1000 });
    one = applied(one, { type: "progress", preview: 4 }, 10500);
    expect(one).toMatchObject({ eta: 30, etaAt: 9500 });
    expect(leftOf(task([one]), 10500)).toBe(29);
    expect(applied(one, { type: "progress", stage: "decoding" }, 11000).eta).toBeNull();
  });
});

describe("leftOf", () => {
  it("counts down the service's own seconds when an event carried them", () => {
    expect(leftOf(task([unit({ eta: 40, etaAt: 1000, pace: 9, steps: 20, step: 2, stepAt: 1000 })]), 11_000)).toBe(30);
  });
  it("uses the pace measured here and adds the pictures still waiting", () => {
    const running = unit({ stage: "sampling", step: 5, steps: 20, pace: 2, stepAt: 10_000 });
    expect(leftOf(task([running]), 11_000)).toBe(29);
    expect(leftOf(task([running, unit({ index: 1, status: "queued" }), unit({ index: 2, status: "queued" })]), 11_000)).toBe(29 + 80);
  });
  it("falls on the plan the task was queued with before any step is measured", () => {
    expect(leftOf(task([unit({ startedAt: 1000 }), unit({ index: 1, status: "queued" })], { planned: 12 }), 5000)).toBe(8 + 12);
    expect(leftOf(task([unit({ status: "queued" }), unit({ index: 1, status: "queued" })], { planned: 12 }), 5000)).toBe(24);
  });
  it("does not add the time the window sat idle when its clock is behind the task's start", () => {
    const idle = 10 * 60_000;
    expect(leftOf(task([unit({ startedAt: idle + 500 })], { planned: 12 }), 1000)).toBe(12);
    expect(leftOf(task([unit({ eta: 40, etaAt: idle })]), 1000)).toBe(40);
    expect(leftOf(task([unit({ stage: "sampling", step: 5, steps: 20, pace: 2, stepAt: idle })]), 1000)).toBe(30);
  });
  it("says nothing without a measure, and never goes below zero", () => {
    expect(leftOf(task([unit({ startedAt: 1000 })]), 5000)).toBeNull();
    expect(leftOf(task([unit({ status: "done" })]), 5000)).toBeNull();
    expect(leftOf(task([unit({ eta: 3, etaAt: 1000 })]), 60_000)).toBe(0);
  });
});

describe("progressLine", () => {
  const decimal = (value: number) => value.toFixed(2);
  it("writes the picture, the step, the pace and what is left", () => {
    const second = unit({ index: 1, stage: "sampling", step: 7, steps: 20, pace: 1.234, stepAt: 10_000 });
    const batch = task([unit({ status: "done" }), second, unit({ index: 2, status: "queued" }), unit({ index: 3, status: "queued" })]);
    expect(progressLine(batch, second, 10_000, decimal)).toEqual([
      { key: "create.launch.picture", values: { index: 2, total: 4 } },
      { key: "create.launch.stepOf", values: { step: 7, steps: 20 } },
      { key: "create.launch.pace", values: { value: "1.23" } },
      { key: "create.launch.leftMinutes", values: { value: 1 } },
    ]);
    const last = unit({ stage: "sampling", step: 12, steps: 20, pace: 2, stepAt: 10_000 });
    expect(progressLine(task([last]), last, 13_000, decimal).at(-1)).toEqual({ key: "create.launch.leftSeconds", values: { value: 15 } });
  });
  it("names the phase from the first moment and how long it lasts", () => {
    const fresh = unit({ stageAt: 1000 });
    expect(progressLine(task([fresh]), fresh, 2000, decimal)).toEqual([{ key: "create.launch.starting" }]);
    const loading = unit({ stage: "loading", stageAt: 1000 });
    expect(progressLine(task([loading]), loading, 13_000, decimal)).toEqual([{ key: "create.stage.loading" }, { key: "create.launch.elapsed", values: { time: "0:12" } }]);
    expect(stageKey("decoding")).toBe("create.stage.decoding");
    expect(stageKey("something new")).toBe("create.launch.working");
  });
  it("gives a waiting picture its place in the queue", () => {
    const waiting = unit({ status: "queued", position: 3 });
    expect(progressLine(task([waiting]), waiting, 0, decimal)).toEqual([{ key: "create.queued", values: { position: 3 } }]);
    expect(progressLine(task([unit({ status: "queued" })]), unit({ status: "queued" }), 0, decimal)).toEqual([{ key: "create.waiting" }]);
  });
});

it("puts measured seconds only in the still-pressable launch button, not a plan", async () => {
  const { createElement, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: Stage } = await import("../src/components/create/Stage");
  const { MainButton } = await import("../src/components/create/LaunchButton");
  const { useQueue } = await import("../src/components/queue/queueStore");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
  const original = useCreate.getState();
  const live = useQueue.getState().live;
  const go = vi.fn();
  const launch = { label: "Queue", name: "Queue", stops: [], problems: [], listOpen: false, closeList: vi.fn(), go };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (made: TaskView, active: UnitView) => act(() => {
    useCreate.setState({ tasks: [made], activeTask: made.id, activeUnit: active.index, submitting: false });
    root.render(createElement("div", null, createElement(Stage, { task: made, unit: active }), createElement(MainButton, { launch })));
  });
  const timers = () => [...host.querySelectorAll('[role="timer"]')];
  try {
    const loading = unit({ stage: "loading", jobId: "measured-job" });
    show(task([loading], { planned: 30 }), loading);
    expect(timers()).toHaveLength(0);
    expect(host.querySelector(".cr-glab")?.textContent).not.toContain("MB/s");
    act(() => useQueue.setState({ live: { jobId: "measured-job", stage: "loading", step: 0, steps: 0, eta: null, etaAt: 1_000, stageAt: 1_000, loadingBps: 2_000_000 } }));
    expect(host.querySelector(".cr-glab")?.textContent).toContain("2 MB/s");
    const sampling = applied(loading, { type: "progress", stage: "sampling", step: 2, steps: 20, eta_s: 3 }, Date.now());
    show(task([sampling]), sampling);
    expect(host.querySelector(".cr-glab")?.textContent).not.toContain("MB/s");
    expect(timers()).toHaveLength(1);
    expect(host.querySelector('.cr-hero [role="timer"]')).toBeNull();
    expect(timers()[0].textContent).toBe("~3 s left");
    expect(timers()[0].closest("button")).toBeNull();
    expect(host.querySelector<HTMLButtonElement>(".cr-main")?.disabled).toBe(false);
    act(() => { host.querySelector<HTMLButtonElement>(".cr-main")!.click(); });
    expect(go).toHaveBeenCalledWith({ ahead: false });
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(timers()[0].textContent).toBe("~1 s left");
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(timers()).toHaveLength(0);
    const longRun = applied(sampling, { type: "progress", stage: "sampling", step: 3, steps: 20, eta_s: 3_780 }, Date.now());
    show(task([longRun]), longRun);
    expect(timers().map((timer) => timer.textContent)).toEqual(["~1 h 3 min left"]);
    const shorter = applied(longRun, { type: "progress", stage: "sampling", step: 4, steps: 20, eta_s: 120 }, Date.now());
    show(task([shorter]), shorter);
    expect(timers().map((timer) => timer.textContent)).toEqual(["~2 min left"]);
    const failed = applied(sampling, { type: "error", error: "Engine process exited", details: { code: "engine_process_exited" } });
    const previous = unit({ index: 1, status: "done", work: "previous" });
    show(task([failed, previous]), failed);
    expect(host.querySelector('img.cr-held[src*="previous"]')).not.toBeNull();
    expect(host.querySelector(".cr-failure")?.textContent).toBe("Engine process exited");
    expect(host.querySelector(".cr-failure")?.closest(".bg-surface")).not.toBeNull();
    expect(timers()).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    host.remove();
    useCreate.setState(original, true);
    useQueue.setState({ live });
    vi.useRealTimers();
  }
});

describe("headerStatus", () => {
  it("is nothing while nothing is made", () => {
    expect(headerStatus([task([unit({ status: "done" })])], 0)).toBeNull();
    expect(headerStatus([], 0)).toBeNull();
  });
  it("says what is made, which picture and which step", () => {
    const batch = task([unit({ status: "done", pct: 100 }), unit({ index: 1, stage: "sampling", step: 7, steps: 20, pct: 40 }), unit({ index: 2, status: "queued" }), unit({ index: 3, status: "queued" })]);
    expect(headerStatus([task([unit({ status: "done" })], { id: "old" }), batch], 0)).toEqual({
      words: [
        { key: "create.launch.busy.create" },
        { key: "create.launch.pictureOf", values: { index: 2, total: 4 } },
        { key: "create.launch.stepOfLong", values: { step: 7, steps: 20 } },
      ],
      left: null,
      pct: 35,
    });
  });
  it("gives no estimate once the task outlives it, instead of a number that stands still", () => {
    const late = task([unit({ eta: 3, etaAt: 1000 })]);
    expect(headerStatus([late], 60_000)?.left).toBeNull();
    expect(progressLine(late, late.units[0], 60_000, String)).toEqual([{ key: "create.launch.starting" }]);
  });
  it("gives the estimate of what is left apart from the words, rounded", () => {
    const running = unit({ stage: "sampling", step: 5, steps: 20, pace: 2.2, stepAt: 1000 });
    const status = headerStatus([task([running])], 1000);
    expect(status?.left).toEqual({ key: "create.launch.leftSeconds", values: { value: 35 } });
    expect(status?.words).toEqual([{ key: "create.launch.busy.create" }, { key: "create.launch.stepOfLong", values: { step: 5, steps: 20 } }]);
  });
  it("names the operation and the phase of a single picture", () => {
    const one = task([unit({ stage: "loading" })], { operation: "upscale" });
    expect(headerStatus([one], 0)?.words).toEqual([{ key: "create.launch.busy.upscale" }, { key: "create.stage.loading" }]);
  });
});

describe("the end of a task", () => {
  it("is a success with one picture made, a failure with none, and neither after a stop", () => {
    expect(outcomeOf(task([unit({ status: "done" }), unit({ status: "error" })]))).toBe("done");
    expect(outcomeOf(task([unit({ status: "error" }), unit({ status: "error" })]))).toBe("failed");
    expect(outcomeOf(task([unit({ status: "error" }), unit({ status: "cancelled" })]))).toBe("stopped");
    expect(outcomeOf(task([unit({ status: "done" }), unit({ status: "cancelled" })]))).toBe("stopped");
    expect(outcomeOf(task([unit({ status: "cancelled" })]))).toBe("stopped");
    expect(outcomeOf(task([unit({ status: "done" }), unit({ status: "queued" })]))).toBeNull();
  });
});

describe("launches from a finished picture", () => {
  const recipe: Recipe = { model: "m1", prompt: "a lake", width: 1360, height: 768, steps: 24, seed: 100, count: 4, guidance: 3.5, loras: [{ asset: "a1", weight: 0.8 }] };
  const work: Pick<Work, "recipe" | "origin" | "prompt"> = {
    recipe, prompt: "a lake",
    origin: { engine: "mock", engine_version: "1", model: "M1", family: "f", place: "local", seed: 102, settings: {} },
  };
  it("repeats exactly the one picture: its own seed, not the first of its batch, and once", () => {
    expect(exactRecipe(work)).toEqual({ ...recipe, seed: 102, count: 1 });
  });
  it.each([
    { negative: "{blur}, color", negative_template: "{\\{blur\\}|grain}" },
    { negative: "color", negative_template: "" },
  ])("preserves both templates and both effective texts in an exact recipe ($negative)", (avoid) => {
    const kept: Recipe = {
      ...recipe, prompt: "ink drawing of a red kite", template: "a {red|blue} kite", styles: ["ink"], ...avoid,
    };
    expect(exactRecipe({ ...work, recipe: kept })).toEqual({ ...kept, seed: 102, count: 1 });
  });
  it("makes more like it with new seeds and the asked count", () => {
    const more = withNewSeeds(work, 4);
    expect(more).toEqual({ model: "m1", prompt: "a lake", width: 1360, height: 768, steps: 24, guidance: 3.5, loras: [{ asset: "a1", weight: 0.8 }], seed_mode: "random", count: 4 });
    expect("seed" in more).toBe(false);
    expect(recipe.seed).toBe(100);
    expect(withNewSeeds(work, 2, "a lake at dusk").prompt).toBe("a lake at dusk");
  });
  it("drops the template and the launch mode when typed words replace the prompt, so the new words are written out and styled again", () => {
    const kept: Pick<Work, "recipe"> = { recipe: { ...recipe, prompt: "a red kite", template: "a {red|blue} kite", styles: ["ink"], variants: "all" } };
    const typed = withNewSeeds(kept, 2, "a {cat|dog}");
    expect(typed).toMatchObject({ prompt: "a {cat|dog}", styles: ["ink"], count: 2 });
    expect("template" in typed).toBe(false);
    expect("variants" in typed).toBe(false);
    const same = withNewSeeds(kept, 2);
    expect(same).toMatchObject({ prompt: "a red kite", template: "a {red|blue} kite" });
    expect("variants" in same).toBe(false);
  });
  it("refines from the picture at its own size with the given strength", () => {
    const refined = refineRecipe({ model: "m1", prompt: "x", width: 1024, height: 1024, count: 2, steps: 30 }, { work: "w1" }, 0.3, "a lake at dusk");
    expect(refined).toEqual({ model: "m1", operation: "refine", prompt: "a lake at dusk", count: 2, steps: 30, source: { work: "w1", strength: 0.3 } });
  });
  it("repeats the settings without a size and takes the model only when it can run", () => {
    const taken = repeatedSettings(work, [m1]);
    expect(taken).toEqual({ patch: { prompt: "a lake", negative: "", steps: "24", guidance: "", sampler: "", scheduler: "", raw: {}, seed: "102", modelId: "m1" }, missingModel: null });
    expect(Object.keys(taken.patch)).not.toContain("aspect");
    expect(Object.keys(taken.patch)).not.toContain("exactSize");
    expect(Object.keys(taken.patch)).not.toContain("count");
  });
  it("brings back guidance, sampler, scheduler and the engine's own settings of the picture", () => {
    const tuned = card("m2", {
      defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: "euler", scheduler: null },
      params: [{ key: "detail", kind: "int", min: 1, max: 6, step: 1, default: 4, choices: [] }],
    });
    const own = { ...work, recipe: { ...recipe, model: "m2", guidance: 4.5, sampler: "heun", scheduler: "karras", raw: { detail: 6 } } };
    expect(repeatedSettings(own, [tuned]).patch).toMatchObject({ steps: "24", guidance: "4.5", sampler: "heun", scheduler: "karras", raw: { detail: 6 }, modelId: "m2" });
    expect(repeatedSettings({ ...own, recipe: { model: "m2", prompt: "x" } }, [tuned], { kept: { m2: { steps: 12 } } }).patch).toMatchObject({ steps: "20", guidance: "", sampler: "", raw: {} });
  });
  it("does not put the numbers of a picture whose model is missing on the form's own model", () => {
    const own = { ...work, recipe: { ...recipe, model: "gone", steps: 30, sampler: "heun" } };
    const taken = repeatedSettings(own, [card("m3")]);
    expect(taken.patch).toEqual({ prompt: "a lake", negative: "", seed: "102" });
    expect(taken.missingModel).toBe("M1");
  });
  it("keeps the form's model when the picture's is not installed or unknown, and says which", () => {
    const absent = repeatedSettings(work, [card("m1", { unavailable: { code: "not_installed", detail: "" } })]);
    expect(absent.patch.modelId).toBeUndefined();
    expect(absent.missingModel).toBe("M1");
    expect(repeatedSettings(work, []).missingModel).toBe("M1");
    expect(repeatedSettings({ ...work, recipe: { ...recipe, steps: 20 } }, [m1]).patch.steps).toBe("");
  });
});

describe("the press", () => {
  const bodies: { url: string; body: Record<string, unknown> }[] = [];
  let workBody: string;
  let previousProject: string | null;
  const upscale = (originSeed: string, savedSeed: string) => `{
    "id":"w1","recipe":{
      "kind":"image_upscale","source_work":"original-image","mode":"detail","scale":{"kind":"factor","factor":4},
      "options":{"model":"recorded-refiner","strength":0.5,"seed":${savedSeed}}
    },"origin":{"seed":${originSeed}}
  }`;
  beforeEach(() => {
    bodies.length = 0;
    previousProject = currentProjectId();
    setCurrentProjectId(null);
    workBody = JSON.stringify({
      id: "w1", recipe: { model: "m1", prompt: "a lake", width: 1024, height: 1024, steps: 20, seed: 50, count: 2 },
      origin: { seed: 51 }, prompt: "a lake",
    });
    vi.stubGlobal("EventSource", class { onmessage: unknown = null; close() {} });
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") bodies.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      const recipe = init.body ? (JSON.parse(init.body as string) as Recipe) : { model: "m1" };
      const answer = url.endsWith("/tasks")
        ? JSON.stringify({ id: `t${bodies.length}`, recipe, units: [{ index: 0, job_id: `j${bodies.length}`, seed: 1 }] })
        : workBody;
      return Promise.resolve(new Response(answer, { status: 200 }));
    });
    const shown: TaskView = task([unit({ jobId: null, status: "done", work: "w1" })], { id: "shown" });
    useCreate.setState({
      models: [m1], modelId: "m1", prompt: "a lake", count: 2, aspect: "1:1", steps: "", seed: "", tasks: [shown], activeTask: "shown", activeUnit: 0,
      mode: null, modePrompt: "", plan: fits, start: null, held: null, variation: "slight", strength: 60, submitError: null,
    });
  });
  afterEach(() => {
    setCurrentProjectId(previousProject);
    vi.unstubAllGlobals();
  });

  it("sends a plain creation without the queue option and keeps the plan's time for one picture", async () => {
    expect(await useCreate.getState().press()).toBe(true);
    expect(bodies[0].body).toEqual({ model: "m1", prompt: "a lake", width: 1024, height: 1024, seed_mode: "random", count: 2 });
    const made = useCreate.getState().tasks[0];
    expect(made.planned).toBe(12);
    expect(useCreate.getState().held).toEqual({ task: made.id, work: "w1", size: square });
  });
  it("asks for the first place in the queue on a Shift press", async () => {
    await useCreate.getState().press({ ahead: true });
    expect(bodies[0].body.first).toBe(true);
  });
  it("makes a slight variation as a refinement of the picture on screen at 0.3 and a strong one at 0.6", async () => {
    useCreate.getState().setMode("vary");
    await useCreate.getState().press();
    expect(bodies[0].body).toEqual({ model: "m1", operation: "refine", prompt: "a lake", seed_mode: "random", count: 2, source: { work: "w1", strength: 0.3 } });
    useCreate.setState({ activeTask: "shown", variation: "strong" });
    useCreate.getState().setMode("vary");
    await useCreate.getState().press();
    expect((bodies[1].body.source as { strength: number }).strength).toBe(0.6);
    expect(useCreate.getState().mode).toBeNull();
  });
  it("makes 'more like this' from the picture's own recipe with new seeds", async () => {
    useCreate.setState({ variation: "alike" });
    useCreate.getState().setMode("vary");
    await useCreate.getState().press();
    expect(bodies[0].body).toEqual({ model: "m1", prompt: "a lake", width: 1024, height: 1024, steps: 20, seed_mode: "random", count: 2 });
  });
  it("gives 'more like this' the typed words as the prompt, and needs no model in the form", async () => {
    useCreate.setState({ variation: "alike", modelId: null });
    useCreate.getState().setMode("vary");
    useCreate.setState({ modePrompt: " a lake at dusk " });
    expect(await useCreate.getState().press()).toBe(true);
    expect(bodies[0].body).toEqual({ model: "m1", prompt: "a lake at dusk", width: 1024, height: 1024, steps: 20, seed_mode: "random", count: 2 });
    expect(useCreate.getState().mode).toBeNull();
  });
  it.each([
    { name: "typed Avoid", stored: { negative: "grain, color", negative_template: "{\\{blur\\}|grain}" }, sent: { negative: "{\\{blur\\}|grain}" } },
    { name: "empty Avoid", stored: { negative: "color", negative_template: "" }, sent: {} },
    { name: "legacy recipe", stored: { negative: "color" }, sent: { negative: "color" } },
  ])("launches Alike with a new template and $name through Create", async ({ stored, sent }) => {
    workBody = JSON.stringify({
      id: "w1", origin: { seed: 51 }, prompt: "ink drawing of a lake",
      recipe: {
        model: "m1", prompt: "ink drawing of a lake", template: "a {lake|pond}",
        ...stored, styles: ["ink"], width: 1024, height: 1024, steps: 20, seed: 50, count: 2,
      },
    });
    useCreate.setState({ variation: "alike", modelId: null });
    useCreate.getState().setMode("vary");
    useCreate.setState({ modePrompt: " a {red|blue} kite " });
    expect(await useCreate.getState().press()).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toMatch(/\/tasks$/);
    expect(bodies[0].body).toEqual({
      model: "m1", prompt: "a {red|blue} kite", ...sent, styles: ["ink"],
      width: 1024, height: 1024, steps: 20, seed_mode: "random", count: 2,
    });
    expect(useCreate.getState().mode).toBeNull();
  });
  it("keeps the mode, the typed words and the start picture when the service refuses the launch", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ error: { code: "bad_recipe", message: "unknown field" } }), { status: 400 })));
    useCreate.setState({ start: { input: "in1", size: { width: 640, height: 480 } }, mode: "refine", modePrompt: "at dusk", strength: 45 });
    await useCreate.getState().press({ ahead: true });
    expect(useCreate.getState()).toMatchObject({ mode: "refine", modePrompt: "at dusk", start: { input: "in1" }, strength: 45 });
    expect(useCreate.getState().submitError).toBeTruthy();
  });
  it("opens a refinement with no picture on screen, and starts nothing until one is chosen", async () => {
    useCreate.setState({ tasks: [], activeTask: null });
    useCreate.getState().setMode("refine");
    expect(useCreate.getState().mode).toBe("refine");
    expect(await useCreate.getState().press()).toBe(false);
    expect(bodies).toEqual([]);
  });
  it("refines a model that publishes a lower strongest at that strongest, the same the control shows", async () => {
    const held = card("m1", {}, { max_refine_strength: 0.8 });
    useCreate.setState({ models: [held], strength: 95 });
    useCreate.getState().setMode("refine");
    await useCreate.getState().press();
    expect(bodies[0].body.source).toEqual({ work: "w1", strength: 0.8 });
    useCreate.setState({ activeTask: "shown", variation: "strong", models: [card("m1", {}, { max_refine_strength: 0.5 })] });
    useCreate.getState().setMode("vary");
    await useCreate.getState().press();
    expect((bodies[1].body.source as { strength: number }).strength).toBe(0.5);
  });
  it("refines with the chosen strength and the typed words", async () => {
    useCreate.getState().setMode("refine");
    useCreate.setState({ strength: 45, modePrompt: " at dusk " });
    await useCreate.getState().press();
    expect(bodies[0].body).toEqual({ model: "m1", operation: "refine", prompt: "at dusk", seed_mode: "random", count: 2, source: { work: "w1", strength: 0.45 } });
  });
  it("sends exact slider fractions, steps from a saved f32 strength, and keeps a 64-step schedule on repeat", async () => {
    const before = useCreate.getState();
    const capped = card("capped", {}, { max_refine_strength: 0.9 });
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const input = (field: HTMLInputElement, value: string) => act(() => {
      setInputValue.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = async () => {
      const sent = bodies.length;
      await act(async () => {
        if (!useCreate.getState().mode) useCreate.getState().setMode("refine");
        expect(await useCreate.getState().press()).toBe(true);
      });
      expect(bodies).toHaveLength(sent + 1);
      return bodies[sent].body as Recipe;
    };
    try {
      useCreate.setState({ models: [m1, capped], steps: "4", strength: 93, loopbackCount: 1 });
      act(() => root.render(createElement(StrengthField)));
      const range = host.querySelector<HTMLInputElement>('input[type="range"]')!;
      const number = host.querySelector<HTMLInputElement>('input[type="number"]')!;
      const key = (key: string) => act(() => {
        range.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
      expect(useCreate.getState().strength).toBe(93);
      input(number, "4");
      act(() => useCreate.setState({ modelId: capped.id, steps: "5" }));
      expect(number.value).toBe("4");
      expect(useCreate.getState().strength).toBe(93);
      act(() => useCreate.setState({ steps: "4" }));

      input(range, "89");
      input(range, "90");
      expect((await send()).source?.strength).toBe(0.8);
      input(number, "90");
      expect(useCreate.getState().strength).toBe(90);
      expect((await send()).source?.strength).toBe(0.9);
      key("End");
      expect((await send()).source?.strength).toBe(0.8);

      key("ArrowDown");
      expect(number.value).toBe("66.67");
      expect(host.querySelector(".cr-strength-value")?.textContent).toBe((66.67).toLocaleString(i18n.resolvedLanguage));
      expect(number.validity.valid).toBe(true);
      const selected = await send();
      expect(selected).toMatchObject({ operation: "refine", steps: 4, source: { work: "w1", strength: (400 / 6) / 100 } });

      const saved = { ...selected, source: { work: "w1", strength: 0.6666667 } };
      act(() => { expect(useCreate.getState().recallRecipe(saved)).toBeNull(); });
      expect(useCreate.getState()).toMatchObject({ mode: "refine", strength: 0.6666667 * 100 });
      key("ArrowDown");
      expect(useCreate.getState().strength).toBe(400 / 7);
      expect((await send()).source?.strength).toBe((400 / 7) / 100);

      input(range, "6.25");
      const recipe = await send();
      expect(recipe).toMatchObject({ operation: "refine", steps: 4, source: { work: "w1", strength: 0.0625 } });
      act(() => { expect(useCreate.getState().recallRecipe(recipe)).toBeNull(); });
      expect(useCreate.getState()).toMatchObject({ mode: "refine", strength: 6.25 });
      const repeated = await send();
      expect(repeated).toMatchObject({ steps: 4, source: { work: "w1", strength: 0.0625 } });
      expect(Math.ceil(Math.fround(repeated.steps! / Math.fround(repeated.source!.strength!)))).toBe(64);
    } finally {
      act(() => root.unmount());
      host.remove();
      useCreate.setState(before);
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  });
  it("refines a picture handed in as a file from that file", async () => {
    useCreate.setState({ start: { input: "in1", size: { width: 640, height: 480 } }, mode: "refine", tasks: [], activeTask: null });
    await useCreate.getState().press();
    expect(bodies[0].body.source).toEqual({ input: "in1", strength: 0.6 });
    expect(useCreate.getState().start).toBeNull();
    expect(useCreate.getState().tasks[0].units[0].size).toEqual({ width: 640, height: 480 });
  });
  it("starts one task when 'more like this' is pressed twice before the picture's recipe arrives", async () => {
    useCreate.setState({ variation: "alike" });
    useCreate.getState().setMode("vary");
    const first = useCreate.getState().press();
    expect(useCreate.getState().submitting).toBe(true);
    const second = useCreate.getState().press();
    await Promise.all([first, second]);
    expect(bodies).toHaveLength(1);
    expect(useCreate.getState().submitting).toBe(false);
  });
  it("starts one task when the four variants or the exact repeat are asked twice at once", async () => {
    await Promise.all([fourVariants("w1"), fourVariants("w1"), repeatExactly("w1")]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].body.count).toBe(4);
  });
  it("frees the button and says why when the picture's recipe cannot be read", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ error: { code: "not_found", message: "no such work" } }), { status: 404 })));
    await repeatExactly("w1");
    expect(useCreate.getState().submitting).toBe(false);
    expect(useCreate.getState().submitError).toBeTruthy();
  });
  it.each([
    ["unsafe origin", "18446744073709551615", "42"],
    ["unsafe saved option", "42", "18446744073709551615"],
    ["negative origin", "-1", "42"],
    ["fractional saved option", "42", "0.5"],
  ])("rejects %s seed when converting a tagged Upscale into a browser recipe", (_kind, originSeed, savedSeed) => {
    expect(exactRecipe(JSON.parse(upscale(originSeed, savedSeed)) as Work)).toBeNull();
  });

  it("queues a saved Upscale by result ID once and keeps the project from the click", async () => {
    const seed = "18446744073709551615";
    workBody = upscale(seed, seed);
    expect(Number.isSafeInteger((JSON.parse(workBody) as Work).origin.seed)).toBe(false);
    let answerWork!: (response: Response) => void;
    const lookup = new Promise<Response>((resolve) => { answerWork = resolve; });
    const requests = vi.fn((url: string, init: RequestInit = {}) => {
      if (url.endsWith("/works/w1") && !init.method) return lookup;
      if (new URL(url).pathname === "/prompts/history" && init.method === "GET") {
        return Promise.resolve(Response.json({ history: [], kept: 100 }));
      }
      if (url.endsWith("/tasks") && init.method === "POST") {
        bodies.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
        return Promise.resolve(Response.json({
          id: "replay", recipe: { operation: "upscale", source: { work: "original-image" }, options: { model: "recorded-refiner" } },
          units: [{ index: 0, job_id: "replayed-job", seed: Number(seed) }],
        }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", requests);
    setCurrentProjectId("on-click");
    const first = repeatExactly("w1", { ahead: true });
    expect(useCreate.getState().submitting).toBe(true);
    setCurrentProjectId("after-click");
    await repeatExactly("w1");
    answerWork(new Response(workBody));
    await first;
    expect(requests.mock.calls.map(([url, init]) => [new URL(url).pathname, init?.method ?? "GET"])).toEqual([
      ["/works/w1", "GET"], ["/tasks", "POST"], ["/prompts/history", "GET"],
    ]);
    expect(bodies.map(({ body }) => body)).toEqual([
      { kind: "image_upscale_replay", work_id: "w1", project: "on-click", first: true },
    ]);
    expect(useCreate.getState().tasks[0]).toMatchObject({
      id: "replay", operation: "upscale", model: "recorded-refiner", source: "original-image", project: "on-click",
    });
    expect(useCreate.getState()).toMatchObject({ activeTask: "shown", prompt: "a lake", submitError: null });
  });

  it("refuses a tagged Upscale whose lookup returned a different result ID", async () => {
    workBody = upscale("42", "42").replace('"id":"w1"', '"id":"other-result"');
    await repeatExactly("w1");
    expect(bodies).toHaveLength(0);
    expect(useCreate.getState()).toMatchObject({ submitting: false, submitError: i18n.t("viewer.steps.cannotRepeat") });
  });

  it("uses the supplied Upscale for an ID-only request without reading it again", async () => {
    const saved = { ...(JSON.parse(upscale("18446744073709551615", "42")) as Work), width: 4096, height: 2048 };
    let answer!: (response: Response) => void;
    const reply = new Promise<Response>((resolve) => { answer = resolve; });
    const requests = vi.fn(() => reply);
    vi.stubGlobal("fetch", requests);
    setCurrentProjectId("at-click");

    const submission = repeatExactly("w1", { upscale: saved });
    setCurrentProjectId("later");
    expect(await repeatExactly("w1", { upscale: saved })).toBe(false);
    await vi.waitFor(() => expect(requests).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/\/tasks$/),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ kind: "image_upscale_replay", work_id: "w1", project: "at-click" }) }),
    ));
    answer(Response.json({
      id: "replay", recipe: { operation: "upscale", source: { work: "original-image" } },
      units: [{ index: 0, job_id: "replay-job", seed: 42 }],
    }));
    expect(await submission).toBe(true);
    expect(useCreate.getState().tasks[0]).toMatchObject({
      project: "at-click", units: [{ size: { width: 4096, height: 2048 } }],
    });
  });

  it.each(["wrong ID", "without a tag"])("refuses a supplied work with %s without fetching", async (problem) => {
    const saved = JSON.parse(problem === "wrong ID"
      ? upscale("42", "42").replace('"id":"w1"', '"id":"other-result"')
      : workBody) as Work;
    const requests = vi.fn();
    vi.stubGlobal("fetch", requests);

    expect(await repeatExactly("w1", { upscale: saved })).toBe(false);
    expect(requests).not.toHaveBeenCalled();
  });

  it("reports unsupported ID-only replay without retrying with a browser recipe", async () => {
    workBody = upscale("42", "42");
    const requests = vi.fn((_url: string, init: RequestInit = {}) => {
      if (init.method !== "POST") return Promise.resolve(new Response(workBody));
      return Promise.resolve(Response.json({ error: "bad_recipe", detail: "missing field model" }, { status: 400 }));
    });
    vi.stubGlobal("fetch", requests);
    await repeatExactly("w1");
    expect(requests.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(useCreate.getState()).toMatchObject({ submitting: false, submitError: i18n.t("viewer.steps.cannotRepeat") });
  });

  it("posts a saved Fill with its recipe seed when repeating exactly", async () => {
    workBody = JSON.stringify({
      id: "w1", operation: "fill", origin: { seed: 108 },
      recipe: {
        kind: "region_edit", operation: "fill", model: "m1", source_work: "source", mask_input: "mask",
        options: { model: "m1", prompt: "a lake", seed: 7 },
      },
    });

    expect(await repeatExactly("w1")).toBe(true);

    const posts = bodies.filter(({ url }) => url.endsWith("/tasks"));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ kind: "region_edit", count: 1, options: { seed: 7 } });
    expect(Object.hasOwn(posts[0].body, "seed")).toBe(false);
  });

  it("sends the whole recipe with the result seed for a legacy Create repeat", async () => {
    await repeatExactly("w1");
    expect(bodies.map(({ body }) => body)).toEqual([
      { model: "m1", prompt: "a lake", width: 1024, height: 1024, steps: 20, seed: 51, count: 1 },
    ]);
  });
});

describe("the start picture on the stage", () => {
  const start = { input: "in1", size: { width: 640, height: 480 } };
  it("takes the stage only while no task is on it", () => {
    expect(startOnStage(start, null)).toBe(start);
    expect(startOnStage(start, unit({ status: "running" }))).toBeNull();
    expect(startOnStage(start, unit({ status: "queued" }))).toBeNull();
    expect(startOnStage(start, unit({ status: "done", work: "w1" }))).toBeNull();
    expect(startOnStage(null, null)).toBeNull();
  });
});

describe("the four lights share the main button's gate", () => {
  const section: Problem = { id: "refs-at-zero", words: { key: "create.refs.cut" }, blocks: true };
  const note: Problem = { id: "lora-note", words: { key: "lora.notice.off" }, blocks: false };
  const words = (change: Partial<Parameters<typeof wordsStops>[0]> = {}) => ({ model: m1, prompt: "a lake", plan: fits, sections: [] as Problem[], ...change });

  it("lets a form through that the main button lets through", () => {
    expect(wordsStops(words())).toEqual([]);
    expect(ids(blocking(launchProblems(form(), fixes)))).toEqual([]);
  });

  it("is stopped by every reason that stops the main button, a blocking section problem included", () => {
    const cases: Partial<Parameters<typeof wordsStops>[0]>[] = [
      { model: undefined }, { model: card("gone", { unavailable: { code: "no_vram", detail: "x" } as ModelCard["unavailable"] }) }, { prompt: "  " },
      { plan: { state: "refused", text: "no", refusal: {} } }, { plan: { ...fits, fit: "does_not_fit" } }, { sections: [section] },
    ];
    for (const change of cases) {
      const gate = ids(blocking(launchProblems(form({ mode: null, ...change }), fixes)));
      expect(ids(wordsStops(words(change))), JSON.stringify(change)).toEqual(gate);
      expect(gate.length, JSON.stringify(change)).toBeGreaterThan(0);
    }
  });

  it("is not stopped by a section's note that does not block", () => {
    expect(wordsStops(words({ sections: [note] }))).toEqual([]);
  });
});
