import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import Stage from "../src/components/create/Stage";
import { MainButton } from "../src/components/create/LaunchButton";
import { StrengthField } from "../src/components/create/LaunchParts";
import LaunchWatch from "../src/components/create/LaunchWatch";
import { useLaunch, useLaunchKeys, useNow, type Launch } from "../src/components/create/useLaunch";
import { useStore } from "../src/store";
import type { ModelCard } from "../src/lib/art";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const show = (element: ReactElement) => act(() => root.render(element));

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Types into a controlled input as a keyboard does: the whole new text, then the input event. */
function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")?.set;
  if (!setter) throw new Error("the input has no value setter");
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the strength field", () => {
  const field = () => host.querySelector<HTMLInputElement>('input[type="number"]')!;
  beforeEach(() => useCreate.setState({ strength: 60 }));

  it("takes a two-digit value typed digit by digit", () => {
    show(createElement(StrengthField));
    type(field(), "");
    type(field(), "4");
    expect(field().value).toBe("4");
    expect(useCreate.getState().strength).toBe(60);
    type(field(), "40");
    expect(field().value).toBe("40");
    expect(useCreate.getState().strength).toBe(40);
    type(field(), "3");
    type(field(), "35");
    expect(useCreate.getState().strength).toBe(35);
  });
  it("brings a value outside the range into it when the field is left or Enter is pressed", () => {
    show(createElement(StrengthField));
    type(field(), "3");
    act(() => { field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(useCreate.getState().strength).toBe(5);
    expect(field().value).toBe("5");
    type(field(), "400");
    act(() => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(useCreate.getState().strength).toBe(95);
    expect(field().value).toBe("95");
  });
  it("stops at the strongest the chosen model publishes", () => {
    const held = { id: "m", caps: { max_refine_strength: 0.8 } } as unknown as ModelCard;
    useCreate.setState({ models: [held], modelId: "m", strength: 95 });
    show(createElement(StrengthField));
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(field().max).toBe("80");
    expect(slider.max).toBe("80");
    expect(field().value).toBe("80");
    type(field(), "90");
    expect(useCreate.getState().strength).toBe(95);
    act(() => { field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(useCreate.getState().strength).toBe(80);
    useCreate.setState({ models: [], modelId: null, strength: 60 });
  });
  it("returns to the kept value when the field is left empty", () => {
    show(createElement(StrengthField));
    type(field(), "");
    act(() => { field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(field().value).toBe("60");
    expect(useCreate.getState().strength).toBe(60);
  });
});

describe("the clock of a countdown", () => {
  function Clock({ active }: { active: boolean }) {
    return createElement("output", null, String(useNow(active)));
  }
  const shown = () => Number(host.querySelector("output")!.textContent);

  it("is set to the present the moment something starts, however long the window sat idle", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    show(createElement(Clock, { active: false }));
    expect(shown()).toBe(1_000_000);
    vi.setSystemTime(1_000_000 + 10 * 60_000);
    show(createElement(Clock, { active: false }));
    expect(shown()).toBe(1_000_000);
    show(createElement(Clock, { active: true }));
    expect(shown()).toBe(1_000_000 + 10 * 60_000);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(shown()).toBe(1_000_000 + 10 * 60_000 + 1000);
  });
});

describe("the main button", () => {
  const presses: { ahead?: boolean }[] = [];
  const launch: Launch = { label: "Create", name: "Create", problems: [], stops: [], listOpen: false, closeList: () => {}, go: (options = {}) => { presses.push(options); } };
  const done: TaskView = {
    id: "t1", prompt: "a lake", model: "m1", operation: "create",
    units: [{ jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w1", size: { width: 64, height: 64 }, error: null, refusal: {} }],
  };
  const click = (element: Element, init: MouseEventInit = {}) => act(() => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })); });
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
  beforeEach(() => {
    presses.length = 0;
    useCreate.setState({ submitting: false, mode: null, start: null, tasks: [], activeTask: null, activeUnit: 0 });
  });

  it("asks for the first place in the queue when Shift is held", () => {
    show(createElement(MainButton, { launch }));
    const main = host.querySelector(".cr-main")!;
    click(main);
    click(main, { shiftKey: true });
    expect(presses).toEqual([{ ahead: false }, { ahead: true }]);
  });
  it("has a menu beside it that sets the mode by hand", () => {
    show(createElement(MainButton, { launch }));
    const caret = host.querySelector<HTMLButtonElement>(".cr-caret")!;
    expect(caret.getAttribute("aria-expanded")).toBe("false");
    click(caret);
    expect(items()).toHaveLength(6);
    expect(items().filter((item) => !item.disabled)).toHaveLength(2);
    expect(items()[0].getAttribute("aria-checked")).toBe("true");
    click(items()[2]);
    expect(useCreate.getState().mode).toBe("refine");
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(presses).toEqual([]);
  });
  it("offers every mode and the four variants once a picture is on screen", () => {
    useCreate.setState({ tasks: [done], activeTask: "t1" });
    show(createElement(MainButton, { launch }));
    click(host.querySelector(".cr-caret")!);
    expect(items().every((item) => !item.disabled)).toBe(true);
    click(items()[1]);
    expect(useCreate.getState().mode).toBe("vary");
    click(host.querySelector(".cr-caret")!);
    expect(items()[1].getAttribute("aria-checked")).toBe("true");
    click(items()[0]);
    expect(useCreate.getState().mode).toBeNull();
  });
});

describe("the fix 'Create at W × H' of a refused plan", () => {
  const model: ModelCard = {
    id: "m1", name: "M1", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [], params: [],
    caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
    defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
  };
  const sent: Record<string, unknown>[] = [];
  let launch: Launch;
  function Probe() {
    launch = useLaunch({ model, task: null, busy: false, focusPrompt: () => {}, shake: () => {} });
    return null;
  }
  const fix = async () => { await act(async () => { launch.problems.find((problem) => problem.id === "refused")!.fix!.run(); }); };
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("EventSource", class { onmessage: unknown = null; close() {} });
    vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => {
      const recipe = JSON.parse(init.body as string) as Record<string, unknown>;
      sent.push(recipe);
      return Promise.resolve(new Response(JSON.stringify({ id: "t9", recipe, units: [{ index: 0, job_id: "j9", seed: 1 }] }), { status: 200 }));
    });
    useCreate.setState({
      models: [model], modelId: "m1", prompt: "a lake", count: 1, aspect: "1:1", steps: "", seed: "", exactSize: null, tasks: [], activeTask: null,
      mode: null, start: null, submitting: false, plan: { state: "refused", text: "too large", refusal: { alternative: { width: 768, height: 768 } } },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useCreate.setState({ tasks: [], activeTask: null, exactSize: null, plan: { state: "idle" }, prompt: "" });
  });

  it("gives the form that size and launches when nothing else stops the launch", async () => {
    show(createElement(Probe));
    await fix();
    expect(useCreate.getState().exactSize).toEqual({ width: 768, height: 768 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ width: 768, height: 768 });
  });
  it("gives the form that size and launches nothing while another reason stops the launch", async () => {
    useCreate.setState({ prompt: "" });
    show(createElement(Probe));
    expect(launch.stops.map((problem) => problem.id)).toEqual(["empty-prompt", "refused"]);
    await fix();
    expect(useCreate.getState().exactSize).toEqual({ width: 768, height: 768 });
    expect(sent).toEqual([]);
  });
});

describe("the stage while a refinement of a picture file is set up", () => {
  const start = { input: "in1", size: { width: 640, height: 480 } };
  const unit = (change: Partial<UnitView>): UnitView => ({
    jobId: "j1", index: 0, seed: 1, status: "running", position: null, stage: "sampling", step: 7, steps: 20, pct: 35, frame: 0, work: null,
    size: { width: 1024, height: 512 }, error: null, refusal: {}, ...change,
  });
  const made = (one: UnitView): TaskView => ({ id: "t1", prompt: "a lake", model: "m1", operation: "create", units: [one] });
  const ratio = () => host.querySelector<HTMLElement>(".cr-stage")!.style.getPropertyValue("--cr-ratio");
  const stage = (task: TaskView | null) => {
    useCreate.setState({ tasks: task ? [task] : [], activeTask: task?.id ?? null, activeUnit: 0, mode: "refine", start, held: null });
    show(createElement(Stage, { task, unit: task?.units[0] ?? null }));
  };
  afterEach(() => useCreate.setState({ mode: null, start: null, tasks: [], activeTask: null }));

  it("keeps the progress line, the bar and the shape of the picture being made", () => {
    stage(made(unit({})));
    expect(host.querySelector(".cr-glab span")!.textContent).toContain("7/20");
    expect(host.querySelector<HTMLElement>(".cr-bar i")!.style.width).toBe("35%");
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
    expect(ratio()).toBe("2");
  });
  it("keeps a queued picture's view too", () => {
    stage(made(unit({ status: "queued", stage: null, step: 0, pct: 0 })));
    expect(host.querySelector(".cr-bar")).not.toBeNull();
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
  });
  it("does not swap the result for the start picture when the picture is finished", () => {
    stage(made(unit({ status: "done", work: "w1", pct: 100 })));
    expect(host.querySelector('.cr-picture-open img[src*="w1"]')).not.toBeNull();
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
    expect(ratio()).toBe("2");
  });
  it("shows the start picture in its own shape while the stage is empty", () => {
    stage(null);
    expect(host.querySelector('img.cr-picture[src*="in1"]')).not.toBeNull();
    expect(Number(ratio())).toBeCloseTo(640 / 480);
  });
});

describe("the end of a task, told to the person", () => {
  const shown: { title: string; options?: NotificationOptions }[] = [];
  class FakeNotification {
    static permission: NotificationPermission = "granted";
    constructor(title: string, options?: NotificationOptions) { shown.push({ title, options }); }
  }
  const unit = (status: UnitView["status"]): UnitView => ({
    jobId: "j1", index: 0, seed: 1, status, position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0, work: status === "done" ? "w1" : null,
    size: { width: 64, height: 64 }, error: null, refusal: {},
  });
  const made = (status: UnitView["status"]): TaskView => ({ id: "t1", prompt: "a lake", model: "m1", operation: "create", units: [unit(status)] });
  const end = (status: UnitView["status"]) => {
    useCreate.setState({ tasks: [made("running")] });
    show(createElement(LaunchWatch));
    act(() => useCreate.setState({ tasks: [made(status)] }));
  };
  beforeEach(() => {
    shown.length = 0;
    FakeNotification.permission = "granted";
    vi.stubGlobal("Notification", FakeNotification);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.removeItem("art-sfx");
    useCreate.setState({ tasks: [] });
  });

  it("is a system notification with the sounds switched off as well as on", () => {
    localStorage.setItem("art-sfx", "0");
    end("done");
    expect(shown).toHaveLength(1);
    expect(shown[0].options).toEqual({ body: "a lake", tag: "t1" });
    act(() => root.unmount());
    root = createRoot(host);
    localStorage.setItem("art-sfx", "1");
    end("error");
    expect(shown).toHaveLength(2);
  });
  it("is no notification while the window has the focus, after a stop, or without the permission", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    end("done");
    expect(shown).toHaveLength(0);
    act(() => root.unmount());
    root = createRoot(host);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    end("cancelled");
    expect(shown).toHaveLength(0);
    act(() => root.unmount());
    root = createRoot(host);
    FakeNotification.permission = "denied";
    end("done");
    expect(shown).toHaveLength(0);
  });
  it("puts the rounded estimate of what is left beside the header's words, not inside them", () => {
    const running: UnitView = { ...unit("running"), stage: "sampling", step: 5, steps: 20, pace: 2.2, stepAt: Date.now() };
    useCreate.setState({ tasks: [{ ...made("running"), units: [running] }] });
    show(createElement(LaunchWatch));
    const live = useStore.getState().live;
    expect(live?.left).toBe("~35 s left");
    expect(live?.text).toBe("Creating · step 5 of 20");
  });
});

describe("the keys V and U of a finished picture", () => {
  function Keys() {
    useLaunchKeys();
    return null;
  }
  const unit = (index: number, work: string): UnitView => ({
    jobId: null, index, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work, size: { width: 64, height: 64 }, error: null, refusal: {},
  });
  const done: TaskView = { id: "t1", prompt: "a lake", model: "m1", operation: "create", units: [unit(0, "w1"), unit(1, "w2")] };
  const key = (code: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key: code.slice(3).toLowerCase(), code, bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  beforeEach(() => {
    useCreate.setState({ tasks: [done], activeTask: "t1", activeUnit: 0, mode: null, start: null, viewing: null });
    show(createElement(Keys));
  });
  afterEach(() => useCreate.setState({ tasks: [], activeTask: null, mode: null, viewing: null }));

  it("opens the variations by V and the enlargement by U without launching", () => {
    expect(key("KeyV").defaultPrevented).toBe(true);
    expect(useCreate.getState().mode).toBe("vary");
    key("KeyU");
    expect(useCreate.getState().mode).toBe("upscale");
    expect(useCreate.getState().submitting).toBe(false);
  });
  it("is silent in a text field, with a modifier and while no finished picture is on screen", () => {
    const field = document.createElement("textarea");
    host.append(field);
    expect(key("KeyV", field).defaultPrevented).toBe(false);
    key("KeyV", document.body, { ctrlKey: true });
    expect(useCreate.getState().mode).toBeNull();
    act(() => useCreate.setState({ tasks: [], activeTask: null }));
    expect(key("KeyU").defaultPrevented).toBe(false);
    expect(useCreate.getState().mode).toBeNull();
  });
  it("works on the picture open in the viewer and leaves the viewer, and keeps out of another dialog", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    host.append(dialog);
    key("KeyV");
    expect(useCreate.getState().mode).toBeNull();
    act(() => useCreate.setState({ viewing: "w2" }));
    key("KeyV");
    expect(useCreate.getState()).toMatchObject({ mode: "vary", viewing: null, activeUnit: 1 });
    const above = document.createElement("div");
    above.setAttribute("aria-modal", "true");
    host.append(above);
    act(() => useCreate.setState({ viewing: "w1", mode: null }));
    key("KeyU");
    expect(useCreate.getState()).toMatchObject({ mode: null, viewing: "w1" });
  });
});
