import { act, createElement, Fragment, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { resolveSnapshotDrag, SNAPSHOT_DRAG } from "../src/components/assistant/imageDrag";
import { WORK_DRAG } from "../src/components/create/feedLogic";
import Stage from "../src/components/create/Stage";
import Actions from "../src/components/create/Actions";
import Strip from "../src/components/create/Strip";
import { shownOf } from "../src/components/create/taskViews";
import { useReferences } from "../src/components/create/sections/references/store";
import { MainButton } from "../src/components/create/LaunchButton";
import { LaunchMenuItems, StrengthField } from "../src/components/create/LaunchParts";
import LaunchWatch from "../src/components/create/LaunchWatch";
import { useLaunch, useLaunchKeys, useNow, type Launch } from "../src/components/create/useLaunch";
import { useStore } from "../src/store";
import { art, type ArtJobEvent, type ModelCard, type Work } from "../src/lib/art";
import i18n from "../src/lib/i18n";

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
  it("moves the slider by whole percents up to the model's strongest", () => {
    const held = { id: "m", caps: { max_refine_strength: 0.95 } } as unknown as ModelCard;
    useCreate.setState({ models: [held], modelId: "m", strength: 60 });
    show(createElement(StrengthField));
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(slider.max).toBe("95");
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(slider) as object, "value")?.set;
    if (!setter) throw new Error("the slider has no value setter");
    act(() => {
      setter.call(slider, "95");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(useCreate.getState().strength).toBe(95);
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
  it("blocks rapid duplicate clicks and keyboard submission while an edited composite is being prepared", () => {
    const formula = { id: "formula", text: "2 pictures" };
    show(createElement(MainButton, { launch, formula }));
    const main = host.querySelector<HTMLButtonElement>(".cr-main")!;
    const repeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    act(() => { main.dispatchEvent(repeat); });
    expect(repeat.defaultPrevented).toBe(true);
    click(main, { detail: 1 });
    click(main, { detail: 2 });
    expect(presses).toHaveLength(1);
    act(() => useCreate.setState({ preparingCanvas: true }));
    try {
      click(main);
      expect(presses).toHaveLength(1);
      expect(main.getAttribute("aria-busy")).toBe("true");
      expect(host.querySelector(".cr-send-receipt")?.textContent).toBe(i18n.t("batching.sending"));
    } finally {
      act(() => useCreate.setState({ preparingCanvas: false }));
    }
    click(main);
    expect(presses).toHaveLength(2);
  });
  it("keeps keyboard focus and a stable accessible name while acknowledging a launch", () => {
    const formula = { id: "formula", text: "2 pictures" };
    show(createElement(MainButton, { launch, formula }));
    const main = host.querySelector<HTMLButtonElement>(".cr-main")!;
    act(() => main.focus());
    act(() => useCreate.setState({ submitting: true, submitError: null }));
    click(main);
    expect(presses).toHaveLength(0);
    expect(document.activeElement).toBe(main);
    act(() => useCreate.setState({ submitting: false }));
    show(createElement(MainButton, { launch: { ...launch, receipt: { task: null } }, formula }));
    expect(main.getAttribute("aria-label")).toBe("Create");
    expect(main.textContent).toBe("");
    expect(document.activeElement).toBe(main);
    expect(host.querySelector(".cr-send-receipt")?.textContent).toBe(i18n.t("batching.queued"));
    click(main, { shiftKey: true });
    expect(presses).toEqual([{ ahead: true }]);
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
  it("does not overwrite a later selection when the canvas upload is stale", async () => {
    const add = vi.spyOn(art, "addInput").mockResolvedValue({ id: "old", width: 1024, height: 1024 } as Awaited<ReturnType<typeof art.addInput>>);
    try {
      await useCreate.getState().startFrom(new Blob(), () => { throw new Error("stale selection"); });
      expect(useCreate.getState()).toMatchObject({ mode: null, start: null, submitError: "stale selection" });
    } finally {
      add.mockRestore();
      useCreate.setState({ submitError: null });
    }
  });
  it("shows receipts for direct queue submissions and keeps the newest receipt until its own timeout", async () => {
    vi.useFakeTimers();
    show(createElement(Probe));
    await act(async () => { await useCreate.getState().queue({ model: "m1", prompt: "a lake" }); });
    expect(launch.receipt).toEqual({ task: "t9" });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => useCreate.getState().acknowledgeLaunch("second"));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(launch.receipt).toEqual({ task: "second" });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(launch.receipt).toBeNull();
  });
  it("acknowledges the accepted task briefly, not until generation ends", async () => {
    vi.useFakeTimers();
    show(createElement(Probe));
    await fix();
    expect(launch.receipt).toEqual({ task: "t9" });
    act(() => { vi.advanceTimersByTime(2000); });
    expect(launch.receipt).toBeNull();
    expect(useCreate.getState().tasks[0].id).toBe("t9");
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

  it("keeps accessible progress without an overlay and preserves the shape of the picture being made", () => {
    stage(made(unit({})));
    expect(host.querySelector(".cr-glab span")!.textContent).toContain("7/20");
    expect(host.querySelector('.cr-bar, [role="timer"]')).toBeNull();
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
    expect(ratio()).toBe("2");
  });
  it("keeps a queued picture's view too", () => {
    stage(made(unit({ status: "queued", stage: null, step: 0, pct: 0 })));
    expect(host.querySelector('.cr-bar, [role="timer"]')).toBeNull();
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
  });
  it("does not swap the result for the start picture when the picture is finished", () => {
    stage(made(unit({ status: "done", work: "w1", pct: 100 })));
    expect(host.querySelector('.cr-picture-open img[src*="w1"]')).not.toBeNull();
    expect(host.querySelector('img[src*="in1"]')).toBeNull();
    expect(ratio()).toBe("2");
  });
  function startDrag() {
    const img = host.querySelector<HTMLImageElement>(".cr-picture")!;
    // happy-dom does not reflect the enumerated draggable attribute on HTMLElement.
    expect(img.getAttribute("draggable")).toBe("true");
    expect(img.closest("button:disabled")).toBeNull();
    const transfer = new Map<string, string>();
    const event = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { setData: (key: string, value: string) => transfer.set(key, value) } });
    act(() => { img.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    return { transfer, end: () => img.dispatchEvent(new Event("dragend", { bubbles: true })) };
  }
  it("drags the finished refinement, not its original input, without opening the viewer", () => {
    stage(made(unit({ status: "done", work: "w1", pct: 100 })));
    const before = useCreate.getState().viewing;
    const { transfer, end } = startDrag();
    expect(transfer.get(WORK_DRAG)).toBe("w1");
    expect(transfer.has(SNAPSHOT_DRAG)).toBe(false);
    end();
    expect(useCreate.getState().viewing).toBe(before);
  });
  it("redeems only the current input drag, once, and lets the read finish after dragend", async () => {
    stage(null);
    const png = new Blob(["input"], { type: "image/png" });
    const fetchInput = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => png } as Response);
    try {
      const cancelled = startDrag();
      const stale = cancelled.transfer.get(SNAPSHOT_DRAG)!;
      expect(stale).toBeTruthy();
      cancelled.end();
      await expect(resolveSnapshotDrag(stale)).rejects.toThrow();
      const { transfer, end } = startDrag();
      const token = transfer.get(SNAPSHOT_DRAG)!;
      expect(token).not.toBe(stale);
      expect(transfer.has(WORK_DRAG)).toBe(false);
      await expect(resolveSnapshotDrag("foreign")).rejects.toThrow();
      expect(fetchInput).not.toHaveBeenCalled();
      const pending = resolveSnapshotDrag(token);
      end();
      await expect(pending).resolves.toBe(png);
      expect(fetchInput).toHaveBeenCalledExactlyOnceWith(art.inputUrl("in1"));
      await expect(resolveSnapshotDrag(token)).rejects.toThrow();
    } finally { fetchInput.mockRestore(); }
  });
  it("shows the start picture in its own shape while the stage is empty", () => {
    stage(null);
    expect(host.querySelector('img.cr-picture[src*="in1"]')).not.toBeNull();
    expect(Number(ratio())).toBeCloseTo(640 / 480);
  });
});

describe("the stage and the action row while a new result is being made", () => {
  const recipe = { model: "m", prompt: "replacement", count: 2 };
  const saved: UnitView = {
    jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
    work: "original", size: { width: 768, height: 512 }, error: null, refusal: {},
  };
  const original: TaskView = { id: "a", model: "m", prompt: "original", operation: "create", units: [saved, { ...saved, index: 1, seed: 2, work: "neighbor" }] };
  const workFixture = (id: string, prompt: string, seed: number, settings: Work["recipe"]): Work => ({
    id, ...saved.size, prompt, recipe: { ...settings, prompt, seed }, operation: "create",
    created_at: 0, file: `${id}.png`, task: original.id, favorite: false, disliked: false,
    origin: { engine: "mock", engine_version: "1", model: settings.model, family: "f", place: "local", seed, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  });
  const originalWork = workFixture("original", "original", 1, { model: "m", steps: 20 });
  const neighbor = workFixture("neighbor", "neighbor prompt", 2, { model: "m", steps: 99, raw: { hires_scale: 1 } });
  const hiResModel: ModelCard = {
    id: "m", name: "M", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
    caps: { create: true, refine: true, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
    defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
    params: [
      { key: "hires_scale", kind: "float", min: 1, max: 2, step: 0.05, default: 1, choices: [] },
      { key: "hires_denoise", kind: "float", min: 0.05, max: 1, step: 0.05, default: 0.35, choices: [] },
      { key: "hires_steps", kind: "int", min: 0, max: 60, step: 1, default: 7, choices: [] },
    ],
  };
  const pickHiRes = async () => {
    const onPick = vi.fn();
    show(createElement(LaunchMenuItems, { work: neighbor.id, onPick }));
    const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent === i18n.t("upscale.mode.detail"));
    if (!item) throw new Error("Missing Hi-res menu item");
    await act(async () => { item.click(); });
    expect(onPick).toHaveBeenCalledTimes(1);
  };
  const answer = (id: string) => ({
    id, recipe,
    units: [{ job_id: `${id}-0`, index: 0, seed: 1 }, { job_id: `${id}-1`, index: 1, seed: 2 }],
  });
  const streams = new Map<string, Events>();
  class Events {
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    constructor(url: string) {
      streams.set(url.split("/").at(-2)!, this);
    }
    close() {}
  }
  const send = (job: string, event: ArtJobEvent) => act(() => streams.get(job)?.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) })));
  const picture = () => host.querySelector(".cr-picture-open img")?.getAttribute("src");
  const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
  const actions = ".cr-actions";
  let priorCreate: ReturnType<typeof useCreate.getState>;

  function Session() {
    const tasks = useCreate((s) => s.tasks);
    const activeTask = useCreate((s) => s.activeTask);
    const activeUnit = useCreate((s) => s.activeUnit);
    const { task, unit } = shownOf({ tasks, activeTask, activeUnit });
    return createElement(Fragment, null,
      createElement(Strip, { tasks, active: activeTask }),
      createElement(Stage, { task, unit }),
      createElement(Actions, { task, unit }),
    );
  }

  beforeEach(() => {
    priorCreate = useCreate.getState();
    streams.clear();
    vi.stubGlobal("EventSource", Events);
    useCreate.setState({
      groupByTask: true, tasks: [original], activeTask: "a", activeUnit: 0, held: null, mode: null, viewing: null, viewingCompare: false,
      marks: {}, lineage: { original: { parent: null, operation: "create" }, fresh: { parent: null, operation: "create" } },
    });
  });
  afterEach(() => {
    act(() => useCreate.setState(priorCreate));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reserves the result and lineage rows in the empty stage with no interactive placeholders", () => {
    useCreate.setState({ tasks: [], activeTask: null });
    show(createElement(Session));
    expect(host.querySelector(".cr-under .cr-steps[aria-hidden='true']")).not.toBeNull();
    expect(host.querySelector(`${actions} [inert]`)).not.toBeNull();
    expect(host.querySelectorAll(`${actions} button:not(:disabled)`)).toHaveLength(0);
  });

  it("sends the chosen batch cell to references without moving the current result", async () => {
    const model = {
      id: "m", caps: { references: 2 }, defaults: { width: 768, height: 512 },
      size: { min_side: 256, max_side: 1024, multiple: 8, max_pixels: 1048576 },
    } as ModelCard;
    const prior = useReferences.getState();
    useReferences.setState({ slots: [] });
    useCreate.setState({ modelId: "m", models: [model] });
    const read = vi.spyOn(art, "work").mockResolvedValue(neighbor);
    show(createElement(Session));
    try {
      await act(async () => { button(".cr-thumbs .cr-cell:nth-child(2) .cr-cell-acts button:last-child").click(); });
      expect(read).toHaveBeenCalledExactlyOnceWith("neighbor");
      expect(useReferences.getState().slots.map((slot) => slot.source)).toEqual([{ work: "neighbor" }]);
      expect(picture()).toBe(art.fileUrl("original"));
    } finally {
      act(() => useReferences.setState(prior));
    }
  });

  it("queues one Hi-res Refine for the menu's work without changing the original batch", async () => {
    useCreate.setState({
      models: [hiResModel, { ...hiResModel, id: "other", params: [] }], modelId: "other",
      count: 4, loopbackCount: 3, raw: { hires_scale: 2 }, submitting: false,
    });
    const before = structuredClone(original);
    const read = vi.spyOn(art, "work").mockImplementation(async (id) => {
      if (id === neighbor.id) return neighbor;
      if (id === originalWork.id) return originalWork;
      throw new Error(`Unknown fixture: ${id}`);
    });
    const create = vi.spyOn(art, "create").mockImplementation(async (recipe) => ({
      id: "hires", recipe, units: [{ job_id: "hires-0", index: 0, seed: 3 }],
    }));

    await pickHiRes();

    expect(read).toHaveBeenCalledExactlyOnceWith("neighbor");
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0][0];
    expect(request).toEqual({
      model: "m", operation: "refine", count: 1, prompt: "neighbor prompt", ...saved.size,
      source: { work: "neighbor", strength: 0.6 }, raw: { hires_scale: 1.5, hires_denoise: 0.35, hires_steps: 7 },
    });
    expect(request.raw?.hires_scale).toBeGreaterThan(1);
    const state = useCreate.getState();
    expect(state).toMatchObject({ modelId: "other", mode: null, submitError: null });
    expect(state.tasks.find((task) => task.id === before.id)).toEqual(before);
  });

  it.each([
    { reason: "missing profile", model: { ...hiResModel, params: [] }, message: () => i18n.t("canvasRegion.reason.unsupported") },
    { reason: "unavailable model", model: { ...hiResModel, unavailable: { code: "not_installed", detail: "Missing" } }, message: () => i18n.t("canvasRegion.reason.modelUnavailable") },
    { reason: "unsupported target size", model: { ...hiResModel, size: { ...hiResModel.size, max_side: 1024 } }, message: () => i18n.t("create.form.sizeRefused", { width: 1152, height: 768, multiple: 16 }) },
  ])("shows a Hi-res refusal without queuing another operation ($reason)", async ({ model, message }) => {
    useCreate.setState({ models: [model], modelId: model.id, submitting: false });
    vi.spyOn(art, "work").mockResolvedValue(neighbor);
    const create = vi.spyOn(art, "create");
    const upscale = vi.spyOn(art, "createUpscale");

    await pickHiRes();

    expect(useCreate.getState()).toMatchObject({ submitError: message(), mode: null, submitting: false, tasks: [original] });
    expect(create).not.toHaveBeenCalled();
    expect(upscale).not.toHaveBeenCalled();
  });

  it("keeps the stop local to one queued batch and never resets a cloud engine", async () => {
    useCreate.setState({ models: [{ ...hiResModel, id: "m", place: "cloud" }] });
    vi.spyOn(art, "create").mockResolvedValueOnce(answer("c"));
    const stop = vi.spyOn(art, "taskStop").mockResolvedValue({ id: "c", status: "running", count: 2, units: [] });
    const reset = vi.spyOn(art, "restartTaskRuntime");
    show(createElement(Session));
    await act(async () => { await useCreate.getState().enqueue(recipe); });
    const control = button(".cr-stop-action");
    await act(async () => { control.click(); control.click(); });
    expect(stop.mock.calls).toEqual([["c", "after_current"]]);
    send("c-0", { type: "running" });
    await act(async () => { control.click(); control.click(); });
    expect(stop.mock.calls).toEqual([["c", "after_current"], ["c", "now"]]);
    expect(control.disabled).toBe(true);
    expect(reset).not.toHaveBeenCalled();
  });

  it("keeps or flags a result without deleting the picture", async () => {
    const mark = vi.spyOn(art, "markWork").mockResolvedValueOnce({ favorite: false, disliked: false, kept: true })
      .mockResolvedValueOnce({ favorite: false, disliked: true, kept: false });
    const remove = vi.spyOn(art, "deleteWork");
    show(createElement(Session));
    await act(async () => button(".cr-keep").click());
    expect(button(".cr-keep").getAttribute("aria-pressed")).toBe("true");
    await act(async () => button(".cr-dislike").click());
    expect(button(".cr-keep").getAttribute("aria-pressed")).toBe("false");
    expect(mark.mock.calls).toEqual([["original", { kept: true }], ["original", { disliked: true }]]);
    expect(remove).not.toHaveBeenCalled();
    expect(button(".cr-dislike").getAttribute("aria-label")).toBe(i18n.t("libraryReview.restore"));
    mark.mockResolvedValueOnce({ favorite: false, disliked: false, kept: false });
    await act(async () => button(".cr-dislike").click());
    expect(mark).toHaveBeenLastCalledWith("original", { disliked: false });
    expect(button(".cr-dislike").getAttribute("aria-pressed")).toBe("false");
    expect(remove).not.toHaveBeenCalled();
  });

  it("serializes rapid presses during loading, retries a failed reset and clears escalation for another job", async () => {
    useCreate.setState({ models: [{ ...hiResModel, id: "m", place: "local" }] });
    vi.spyOn(art, "create").mockResolvedValueOnce(answer("b"));
    const stop = vi.spyOn(art, "taskStop").mockResolvedValue({ id: "b", status: "running", count: 2, units: [] });
    const reset = vi.spyOn(art, "restartTaskRuntime").mockRejectedValueOnce(new Error("busy")).mockResolvedValue({ reset: true });
    show(createElement(Session));
    await act(async () => { await useCreate.getState().enqueue(recipe); });
    send("b-0", { type: "running" });
    const control = button(".cr-stop-action");
    await act(async () => { control.click(); control.click(); control.click(); control.click(); });
    expect(stop.mock.calls).toEqual([["b", "after_current"], ["b", "now"]]);
    expect(reset).toHaveBeenCalledExactlyOnceWith("b", "b-0");
    expect(host.querySelector(".cr-actions [role=alert]")?.textContent).toBe("busy");
    expect(control.textContent).toBe(i18n.t("create.interrupt.reset"));
    await act(async () => control.click());
    expect(reset).toHaveBeenCalledTimes(2);
    expect(control.disabled).toBe(true);
    send("b-0", { type: "cancelled" });
    send("b-1", { type: "running" });
    expect(button(".cr-stop-action").textContent).toBe(i18n.t("create.interrupt.after"));
    await act(async () => useCreate.getState().stop("b", "b-0"));
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("holds the visible picture during loading and between successive GPU groups", async () => {
    const grouped = { ...recipe, batch_size: 4 };
    vi.spyOn(art, "create").mockResolvedValueOnce({ ...answer("b"), recipe: grouped });
    show(createElement(Session));
    await act(async () => { await useCreate.getState().enqueue(grouped); });
    const backdrop = () => host.querySelector(".cr-preview-backdrop")?.getAttribute("src");
    send("b-0", { type: "running" });
    expect(backdrop()).toBe(art.fileUrl("original"));
    send("b-0", { type: "done", result: {
      work: "fresh", works: ["fresh", "second", "third", "fourth"], seed: 1, seeds: [1,2,3,4], width: 512, height: 512,
    } });
    expect(picture()).toBe(art.fileUrl("fresh"));
    send("b-1", { type: "progress", pct: 2, stage: "loading" });
    expect(backdrop()).toBe(art.fileUrl("fresh"));
    expect(host.querySelectorAll(".cr-thumbs .cr-thumb")).toHaveLength(8);
  });

  it("shows live frames instead of stale actions and restores the result after cancellation", async () => {
    const create = vi.spyOn(art, "create").mockResolvedValueOnce(answer("b")).mockResolvedValueOnce(answer("retry"));
    const cancel = vi.spyOn(art, "taskStop").mockResolvedValue({ id: "b", status: "running", count: 2, units: [] });
    const mark = vi.spyOn(art, "markWork").mockResolvedValue({ favorite: true, disliked: false, kept: false });
    show(createElement(Session));
    const favorite = button(".cr-hero .cr-like");
    await act(async () => { await useCreate.getState().enqueue(recipe); });
    expect(picture()).toBe(art.fileUrl("original"));
    expect(button(".cr-hero .cr-like")).toBe(favorite);
    await act(async () => { favorite.click(); });
    expect(mark).toHaveBeenCalledExactlyOnceWith("original", { favorite: true });
    act(() => { button(".cr-picture-open").click(); });
    expect(useCreate.getState().viewing).toBe("original");
    act(() => { useCreate.getState().set({ viewing: null }); });
    send("b-0", { type: "progress", pct: 25, preview: 1 });
    expect(host.querySelector(".cr-frame")).not.toBeNull();
    expect(host.querySelector(".cr-picture-open")).toBeNull();
    expect(host.querySelector('.cr-bar, [role="timer"]')).toBeNull();
    await act(async () => { button(`${actions} > .cr-act`).click(); });
    expect(cancel).toHaveBeenCalledExactlyOnceWith("b", "after_current");
    send("b-0", { type: "cancelled" });
    send("b-1", { type: "error", error: "failed" });
    expect(picture()).toBe(art.fileUrl("original"));
    const restored = button(".cr-hero .cr-like");
    expect(restored.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { button(".cr-retry").click(); });
    expect(create).toHaveBeenCalledTimes(2);
    expect(picture()).toBe(art.fileUrl("original"));
    send("retry-0", { type: "done", result: { work: "fresh", seed: 2, width: 512, height: 512 } });
    expect(picture()).toBe(art.fileUrl("fresh"));
    expect(restored.getAttribute("aria-pressed")).toBe("false");
    await act(async () => { restored.click(); });
    expect(mark).toHaveBeenLastCalledWith("fresh", { favorite: true });
    expect(useCreate.getState().tasks.find((task) => task.id === "a")?.units).toEqual(original.units);
  });
});

describe("the header's line of a task being made", () => {
  const unit = (status: UnitView["status"]): UnitView => ({
    jobId: "j1", index: 0, seed: 1, status, position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0, work: status === "done" ? "w1" : null,
    size: { width: 64, height: 64 }, error: null, refusal: {},
  });
  const made = (status: UnitView["status"]): TaskView => ({ id: "t1", prompt: "a lake", model: "m1", operation: "create", units: [unit(status)] });
  afterEach(() => {
    useCreate.setState({ tasks: [] });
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
    useStore.setState({ section: "create" });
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
    dialog.className = "lx-overlay";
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
