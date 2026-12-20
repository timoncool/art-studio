import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CreateScreen from "../src/components/create/CreateScreen";
import { thumbLayout } from "../src/components/create/thumbLayout";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { useGrids } from "../src/components/create/grid/gridsStore";
import { useReferences } from "../src/components/create/sections/references/store";
import HomeScreen from "../src/components/home/HomeScreen";
import { useProjects } from "../src/components/projects/projectStore";
import { art, type ModelCard, type Task } from "../src/lib/art";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

const previousCreate = useCreate.getState();
const previousFeed = useFeed.getState();
const previousGrids = useGrids.getState();
const previousReferences = useReferences.getState();
const previousProjects = useProjects.getState();
const previousShell = useStore.getState();
let host: HTMLDivElement;
let root: Root;
const observed = new Map<Element, Set<ResizeObserverCallback>>();

function Workspace() {
  const section = useStore((state) => state.section);
  return section === "home" ? <HomeScreen /> : <CreateScreen />;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  vi.stubGlobal("ResizeObserver", class {
    private elements = new Set<Element>();
    private callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    observe(target: Element) {
      this.elements.add(target);
      const callbacks = observed.get(target) ?? new Set<ResizeObserverCallback>();
      callbacks.add(this.callback);
      observed.set(target, callbacks);
    }

    unobserve(target: Element) {
      this.elements.delete(target);
      observed.get(target)?.delete(this.callback);
    }

    disconnect() {
      for (const target of this.elements) this.unobserve(target);
    }
  });
  useCreate.setState({
    models: [], modelId: null, prompt: "", mode: null, panelOpen: false, tasks: [],
    submitting: false, submitError: null, load: vi.fn().mockResolvedValue(undefined),
  });
  useFeed.setState({ flush: vi.fn().mockResolvedValue(undefined) });
  useGrids.setState({ load: vi.fn().mockResolvedValue(undefined) });
  useReferences.setState({
    slots: ["one", "two"].map((id) => ({
      id, source: { input: id }, width: 512, height: 512, enabled: true, meaning: "none",
      crop: null, pad: null, offer: false, sent: { state: "ready", ref: { input: id } },
    })),
  });
  useStore.setState({ stage: "ready", section: "create" });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<I18nextProvider i18n={i18n}><Workspace /></I18nextProvider>));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(previousCreate, true);
  useFeed.setState(previousFeed, true);
  useGrids.setState(previousGrids, true);
  useReferences.setState(previousReferences, true);
  useProjects.setState(previousProjects, true);
  useStore.setState(previousShell, true);
  observed.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function element<T extends HTMLElement>(selector: string): T {
  const found = host.querySelector<T>(selector);
  if (!found) throw new Error(`Missing Create control: ${selector}`);
  return found;
}

function activate(button: HTMLButtonElement) {
  act(() => {
    button.focus();
    button.click();
  });
}

function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

function resize(target: HTMLElement, width: number, height: number) {
  const callbacks = observed.get(target);
  if (!callbacks?.size) throw new Error(`No resize observer for ${target.className}`);
  const size = { inlineSize: width, blockSize: height };
  const entry: ResizeObserverEntry = {
    target, contentRect: new DOMRect(0, 0, width, height),
    borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size],
  };
  act(() => { for (const callback of callbacks) callback([entry], new ResizeObserver(callback)); });
}

const prompt = () => element<HTMLTextAreaElement>(".cr-composer textarea");
const main = () => element<HTMLButtonElement>(".cr-main");
const problems = () => host.querySelector(".cr-problems");
const mentions = () => host.querySelector(".cr-ref-mention");
const selectedMention = () => mentions()?.querySelector('[aria-selected="true"]')?.textContent;

function typePrompt(field: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    if (document.activeElement !== field) field.focus();
    setValue.call(field, value);
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function typeMention() {
  const field = prompt();
  typePrompt(field, "Use @");
  expect(field.value).toBe("Use @");
  expect(selectedMention()).toContain("@1");
  return field;
}

it("edits the real Home prompt, inserts a reference, and keeps the draft on Create", () => {
  act(() => useStore.setState({ section: "home" }));
  const homeField = element<HTMLTextAreaElement>(".hm-ask textarea");
  typePrompt(homeField, "A Home draft");
  expect(useCreate.getState().prompt).toBe("A Home draft");
  expect(typeMention()).toBe(homeField);
  expect(press(homeField, "ArrowDown")).toBe(true);
  expect(selectedMention()).toContain("@2");
  expect(press(homeField, "Tab")).toBe(true);
  expect(homeField.value).toBe("Use @2 ");
  expect(mentions()).toBeNull();

  act(() => useStore.setState({ section: "create" }));
  expect(homeField.isConnected).toBe(false);
  expect(element<HTMLTextAreaElement>(".cr-composer-body textarea").value).toBe("Use @2 ");
  const createField = typeMention();
  expect(createField).not.toBe(homeField);
  expect(press(createField, "Enter")).toBe(true);
  expect(useCreate.getState().prompt).toBe("Use @1 ");
});

it("lets the focused references, launch menu, and inspector handle Escape before the refusal", () => {
  activate(main());
  expect(document.activeElement).toBe(prompt());
  expect(element(".cr-composer > [role='status']").textContent).toBe(en.create.launch.problem.emptyPrompt);
  const refusal = problems();
  expect(refusal).not.toBeNull();

  const field = typeMention();
  expect(press(field, "Escape")).toBe(true);
  expect(mentions()).toBeNull();
  expect(problems()).toBe(refusal);
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe(5);

  const caret = element<HTMLButtonElement>(".cr-caret");
  activate(caret);
  const menuItem = element<HTMLButtonElement>(".cr-split [role='menuitemradio']:not(:disabled)");
  act(() => { menuItem.focus(); });
  expect(press(menuItem, "Escape", { isComposing: true })).toBe(false);
  expect(caret.getAttribute("aria-expanded")).toBe("true");
  menuItem.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  expect(press(menuItem, "Escape")).toBe(true);
  expect(document.activeElement).toBe(menuItem);
  expect(caret.getAttribute("aria-expanded")).toBe("true");
  expect(press(menuItem, "Escape")).toBe(true);
  expect(document.activeElement).toBe(caret);
  expect(caret.getAttribute("aria-expanded")).toBe("false");
  expect(problems()).toBe(refusal);

  const settings = element<HTMLButtonElement>(".cr-rail-left .cr-icon");
  activate(settings);
  const chooseModel = element<HTMLButtonElement>(`.cr-panel button[aria-label="${en.create.chooseModel}"]`);
  activate(chooseModel);
  press(chooseModel, "Escape");
  expect(chooseModel.getAttribute("aria-expanded")).toBe("false");
  expect(useCreate.getState().panelOpen).toBe(true);
  press(chooseModel, "Escape");
  expect(useCreate.getState().panelOpen).toBe(false);
  expect(document.activeElement).toBe(settings);
  expect(problems()).toBe(refusal);

  const close = element<HTMLButtonElement>(".cr-problems-head button");
  act(() => { close.focus(); });
  expect(press(close, "Escape", { isComposing: true })).toBe(false);
  expect(problems()).toBe(refusal);
  close.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  press(close, "Escape");
  expect(problems()).toBe(refusal);
  expect(press(close, "Escape")).toBe(true);
  expect(problems()).toBeNull();
  expect(document.activeElement).toBe(main());
});

it.each(["Enter", "Tab"])("leaves composition to the textarea and inserts a reference with %s afterwards", (key) => {
  activate(main());
  const field = typeMention();
  const refusal = problems();
  for (const composingKey of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) {
    expect(press(field, composingKey, { isComposing: true })).toBe(false);
    expect(field.value).toBe("Use @");
    expect(selectedMention()).toContain("@1");
    expect(problems()).toBe(refusal);
    expect(document.activeElement).toBe(field);
  }
  expect(press(field, "ArrowDown")).toBe(true);
  expect(selectedMention()).toContain("@2");
  expect(press(field, "ArrowUp")).toBe(true);
  expect(selectedMention()).toContain("@1");
  press(field, "ArrowDown");
  expect(press(field, key)).toBe(true);
  expect(field.value).toBe("Use @2 ");
  expect(mentions()).toBeNull();
  expect(problems()).toBe(refusal);
});

it.each(["ctrlKey", "metaKey"] as const)("passes %s+Enter from the references to the launch shortcut", (modifier) => {
  const field = typeMention();
  expect(press(field, "Enter", { [modifier]: true, isComposing: true })).toBe(false);
  expect(problems()).toBeNull();
  expect(press(field, "Enter", { [modifier]: true })).toBe(true);
  expect(problems()?.textContent).toContain(en.create.launch.problem.noModel);
  expect(selectedMention()).toContain("@1");
  expect(field.value).toBe("Use @");
});

it("budgets the launch and Grid scrollports from the central width and compact styles", () => {
  const styles = resolve(process.cwd(), "src", "components", "create");
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(readFileSync(resolve(styles, "create.css"), "utf8"));
  const gridSheet = new CSSStyleSheet();
  gridSheet.replaceSync(readFileSync(resolve(styles, "grid", "grid.css"), "utf8"));
  const media = (condition: string) => {
    const rule = Array.from(sheet.cssRules).find((rule): rule is CSSMediaRule =>
      rule instanceof CSSMediaRule && rule.conditionText.replace(/\s+/g, "") === condition.replace(/\s+/g, ""));
    if (!rule) throw new Error(`Missing Create media rule: ${condition}`);
    return rule.cssRules;
  };
  const style = (rules: CSSRuleList, selector: string) => {
    const rule = Array.from(rules).find((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === selector);
    if (!rule) throw new Error(`Missing Create style: ${selector}`);
    return rule.style;
  };
  const narrow = style(media("(max-width: 600px)"), ".cr-center").getPropertyValue("padding-inline");
  const wide = style(media("(width > 600px) and (max-height: 800px)"), ".cr-center").getPropertyValue("padding-inline");
  expect(narrow).toBe("12px");
  expect(wide).toBe("24px");
  const center = element<HTMLElement>(".cr-center");
  resize(center, 440 - Number.parseFloat(narrow) * 2, 640);
  expect(center.hasAttribute("data-tight-launch")).toBe(false);

  resize(center, 441 - Number.parseFloat(wide) * 2, 640);
  expect(center.hasAttribute("data-tight-launch")).toBe(true);
  const compact = media("(max-height: 800px)");
  const tight = ".cr-center[data-tight-launch]";
  expect(element(".cr-composer").matches(`${tight} .cr-composer`)).toBe(true);
  const grid = style(sheet.cssRules, ".cr-screen .cr-composer");
  expect(grid.display).toBe("grid");
  expect(grid.getPropertyValue("grid-template-rows").replace(/\s+/g, "")).toContain("var(--cr-launch-options-track,)");
  expect(grid.getPropertyValue("grid-auto-rows")).toBe("max-content");
  expect(style(compact, `${tight} .cr-composer`).getPropertyValue("--cr-launch-options-track")).toBe("minmax(44px, max-content)");
  expect(style(compact, `${tight} .cr-launch-row`).display).toBe("contents");
  expect(style(compact, `${tight} .cr-launch-options`).overflow).toBe("auto");
  expect(style(sheet.cssRules, ".cr-launch-row .cr-main").minHeight).toBe("44px");
  const caret = style(sheet.cssRules, ".cr-launch-row .cr-caret");
  expect([caret.width, caret.minHeight]).toEqual(["44px", "44px"]);
  const options = element(".cr-launch-options");
  expect(options.contains(element(".cr-sum"))).toBe(true);
  expect(options.contains(main())).toBe(false);
  expect(options.contains(element(".cr-caret"))).toBe(false);
  expect(options.contains(element(".cr-route"))).toBe(false);

  act(() => useGrids.setState({
    shown: "comparison",
    views: { comparison: {
      id: "comparison", created_at: 0, project: null, base: { model: "mock" },
      axes: [{ kind: "matrix", fragments: ["cat", "dog"] }], labels: [["cat", "dog"]], reset: [],
      live: false, counts: { done: 1 }, cells: [{ at: [0], task: "grid-task", status: "done", work: "grid-work" }],
    } },
  }));
  resize(center, 416, 640);
  expect(center.hasAttribute("data-tight-launch")).toBe(true);
  const gridStage = ".cr-center > .gs-stage:has(> .gs-scroll)";
  const gridStageWithError = '.cr-center > .gs-stage:has(> .gs-head + [role="alert"])';
  const scrollport = element(".gs-scroll");
  const stage = element(".gs-stage");
  const head = element(".gs-head");
  expect(stage.parentElement).toBe(center);
  expect(head.parentElement).toBe(stage);
  expect(scrollport.parentElement).toBe(stage);
  expect(head.nextElementSibling).toBe(scrollport);
  expect(stage.querySelector('[role="alert"]')).toBeNull();
  const stageStyle = style(compact, gridStage);
  expect(stageStyle.minHeight).toBe("min-content");
  expect(stageStyle.getPropertyValue("--cr-grid-viewport")).toBe("minmax(min(96px, 14dvh), 1fr)");
  expect(stageStyle.getPropertyValue("grid-template-rows")).toBe("auto var(--cr-grid-viewport) auto");
  expect(style(gridSheet.cssRules, ".gs-scroll").overflow).toBe("auto");

  act(() => useGrids.setState({ failure: "Could not refresh the grid" }));
  const alert = element('.gs-stage > [role="alert"]');
  expect(head.nextElementSibling).toBe(alert);
  expect(alert.nextElementSibling).toBe(scrollport);
  expect(alert.textContent).toBe("Could not refresh the grid");
  expect(style(compact, gridStageWithError).getPropertyValue("grid-template-rows")).toBe("auto auto var(--cr-grid-viewport) auto");

  act(() => useGrids.setState({ shown: null, failure: null }));
  activate(element<HTMLButtonElement>(".cr-rail-left .cr-icon"));
  resize(center, 416, 480);
  expect(center.hasAttribute("data-tight-launch")).toBe(true);
  expect(element(".cr-sum").hasAttribute("inert")).toBe(true);
});

it("keeps the selected reference in the feedback viewport until the mention closes", async () => {
  const field = typeMention();
  press(field, "ArrowDown");
  await act(async () => {});
  expect(selectedMention()).toContain("@2");
  const feedback = element(".cr-composer-feedback");
  const choice = element(".cr-ref-mention [aria-selected='true']");
  const viewport = new DOMRect(0, 300, 358, 84);
  vi.spyOn(feedback, "getBoundingClientRect").mockReturnValue(viewport);
  vi.spyOn(feedback, "clientHeight", "get").mockReturnValue(84);
  vi.spyOn(feedback, "scrollHeight", "get").mockReturnValue(300);
  Object.defineProperty(feedback, "scrollTop", { value: 0, writable: true });
  vi.spyOn(choice, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 396 - feedback.scrollTop, 358, 36));
  const otherBounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("cr-problems")) return new DOMRect(0, 450 - feedback.scrollTop, 358, 100);
    return otherBounds.call(this);
  });

  expect(press(field, "Enter", { ctrlKey: true })).toBe(true);
  const selected = choice.getBoundingClientRect();
  expect(problems()).not.toBeNull();
  expect(document.activeElement).toBe(field);
  expect(selected.top).toBeGreaterThanOrEqual(viewport.top);
  expect(selected.bottom).toBeLessThanOrEqual(viewport.bottom);

  expect(press(field, "Escape")).toBe(true);
  await act(async () => {});
  expect(mentions()).toBeNull();
  expect(element(".cr-problems").getBoundingClientRect().top).toBe(viewport.top + 4);
  expect(document.activeElement).toBe(field);
});

function exampleSeries() {
  const model: ModelCard = {
    id: "m", name: "Model", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
    caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 2, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: true },
    defaults: { width: 768, height: 512, steps: 20, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 256, max_side: 2048, multiple: 8, max_pixels: 4194304 }, params: [],
  };
  const task: TaskView = {
    id: "task", model: model.id, prompt: "An earlier result", operation: "create",
    units: [{
      jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0,
      pct: 100, frame: 0, work: "selected-work", size: { width: 768, height: 512 }, error: null, refusal: {},
    }],
  };
  return { model, task };
}

it("keeps the same bundled cover and selected quant in quick and collapsed model controls", () => {
  const { model } = exampleSeries();
  const local = { ...model, family: "ideogram4", model_parts: { quant: "Q4_K_M", missing: [] } };
  act(() => useCreate.setState({ models: [local], modelId: local.id, panelOpen: false }));
  const quick = element(".cr-sum:not(.off) .cr-choice-model");
  const cover = quick.querySelector("img")?.getAttribute("src");
  expect(cover).toBeTruthy();
  expect(quick.querySelector(".cr-quant")?.textContent).toBe("Q4_K_M");
  expect(quick.querySelector("option")?.textContent).toBe("Model · Q4_K_M");
  act(() => useCreate.setState({ panelOpen: true }));
  const collapsed = element(".cr-model-card");
  expect(collapsed.querySelector("img")?.getAttribute("src")).toBe(cover);
  expect(collapsed.querySelector(".cr-quant")?.textContent).toBe("Q4_K_M");
});

it("distinguishes engine routes without changing ids, drafts or the running route", () => {
  const { model, task } = exampleSeries();
  const candle = { ...model, id: "m-candle", engine: "candle", engine_name: "Candle" };
  const missing = { ...model, id: "m-off", engine: "alt", engine_name: "Alt", unavailable: { code: "offline", detail: "offline" } };
  const fineTune = { ...model, id: "m-tuned", name: "Tuned" };
  task.units[0] = { ...task.units[0], status: "running", jobId: "job", work: null };
  act(() => useCreate.setState({ models: [model, candle, missing, fineTune], modelId: model.id,
    tasks: [task], activeTask: task.id, activeUnit: 0, prompt: "next idea" }));
  const select = element<HTMLSelectElement>(".cr-sum:not(.off) .cr-choice-model select");
  expect(Array.from(select.options, option => [option.value, option.text, option.disabled])).toEqual([
    ["m", "Model · Mock", false], ["m-candle", "Model · Candle", false], ["m-off", "Model · Alt", true], ["m-tuned", "Tuned", false],
  ]);
  act(() => { select.value = candle.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(useCreate.getState()).toMatchObject({ panelOpen: false, modelId: candle.id, prompt: "next idea", tasks: [{ model: "m" }] });
  act(() => useCreate.setState({ panelOpen: true }));
  expect(element(".cr-model-card b").textContent).toBe("Model · Candle");
  expect(element(".cr-route").textContent).toContain("Model · Candle");
});

it("uses engine ids for ambiguous display names and drops qualifiers on catalogue refresh", () => {
  const { model } = exampleSeries();
  const other = { ...model, id: "other", engine: "alt" };
  act(() => useCreate.setState({ models: [model, other], modelId: other.id }));
  const names = () => Array.from(element<HTMLSelectElement>(".cr-sum:not(.off) .cr-choice-model select").options, option => option.text);
  expect(names()).toEqual(["Model · mock", "Model · alt"]);
  act(() => useCreate.setState({ models: [other] }));
  expect(names()).toEqual(["Model"]);
});

it.each([
  [1520, 1296, 1, false, 1296],
  [1100, 800, 1520 / 1296, false, 924],
  [900, 800, 1520 / 1296, true, 717 * 1520 / 1296],
  [1100, 1000, 1, false, 924],
  [900, 1000, 1, true, 900],
  [900, 750, 1, false, 734],
  [900, 800, 0.5, false, 400],
  [900, 800, 1.5, true, 900],
  [350, 420, 1, true, 344],
  [350, 104, 1, false, 104],
] as const)("keeps the result centred in %i by %i with ratio %s", (width, height, ratio, below, expected) => {
  const { bottom, tile, gutter } = thumbLayout(width, height, ratio);
  expect(bottom).toBe(below);
  const pictureWidth = Math.min(bottom ? width : width - 2 * gutter, (bottom ? height - gutter : height) * ratio);
  expect(pictureWidth).toBeCloseTo(expected);
  if (bottom) expect(pictureWidth / ratio + tile + 16).toBeLessThanOrEqual(height);
  else expect(width / 2 + pictureWidth / 2 + tile + 16).toBeLessThanOrEqual(width);
});

it("keeps the rail out of flex centering, scrolls a bottom row and restores the entire stage for one result", () => {
  const { model, task } = exampleSeries();
  const units = Array.from({ length: 16 }, (_, index) => ({
    ...task.units[0], index, work: "picture-" + index, size: { width: 1024, height: 1024 },
  }));
  act(() => useCreate.setState({ models: [model], modelId: model.id, tasks: [{ ...task, units }],
    activeTask: task.id, activeUnit: 0, prompt: "next", groupByTask: true }));
  const stage = element(".cr-stage");
  const rail = element(".cr-thumbs");
  const hero = element(".cr-hero");
  const editor = prompt();
  const css = readFileSync(resolve(process.cwd(), "src", "components", "create", "create.css"), "utf8");
  expect(css).toMatch(/\.cr-thumbs\s*\{\s*position:\s*absolute/);
  expect(css).toContain("100cqw - 2 * var(--cr-gutter, 0px)");
  expect(css).not.toContain(".cr-screen:has(.cr-gallery) .cr-stage");
  resize(stage, 1100, 1000);
  expect(stage.hasAttribute("data-thumbs-below")).toBe(false);
  expect(stage.style.getPropertyValue("--cr-gutter")).toBe("88px");
  expect(rail.querySelectorAll(".cr-thumb")).toHaveLength(16);
  resize(stage, 900, 1000);
  expect(stage.hasAttribute("data-thumbs-below")).toBe(true);
  vi.spyOn(rail, "clientWidth", "get").mockReturnValue(900);
  vi.spyOn(rail, "scrollWidth", "get").mockReturnValue(1500);
  Object.defineProperty(rail, "scrollLeft", { value: 0, writable: true });
  const wheel = new WheelEvent("wheel", { deltaY: 90, cancelable: true });
  rail.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(rail.scrollLeft).toBe(90);
  act(() => useCreate.setState({ activeUnit: 1 }));
  expect(element(".cr-hero")).toBe(hero);
  expect(element(".cr-thumbs")).toBe(rail);
  expect(prompt()).toBe(editor);
  expect(editor.value).toBe("next");
  act(() => useCreate.setState({ activeUnit: 0, tasks: [task] }));
  expect(host.querySelector(".cr-thumbs")).toBeNull();
  expect(stage.style.getPropertyValue("--cr-gutter")).toBe("");
  expect(stage.hasAttribute("data-thumbs-below")).toBe(false);
});

function enterQuantity(field: HTMLInputElement, text: string) {
  act(() => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("edits four compact choices without reopening settings or mutating a running series", () => {
  const { model, task } = exampleSeries();
  task.units[0] = { ...task.units[0], status: "running", jobId: "job", work: null };
  act(() => useCreate.setState({ models: [model, { ...model, id: "new", name: "New" }], modelId: model.id,
    tasks: [task], activeTask: task.id, activeUnit: 0, prompt: "next idea" }));
  expect(element(".cr-stage-actions").compareDocumentPosition(element(".cr-stage")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const send = element(".cr-main .cr-send.lucide-sparkles").closest("button")!;
  expect(send.textContent).toBe("");
  expect(send.disabled).toBe(false);
  const fields = () => host.querySelectorAll<HTMLSelectElement>(".cr-sum:not(.off) select");
  expect(fields()).toHaveLength(3);
  function select(index: number, value: string) {
    const field = fields()[index];
    act(() => { field.value = value; field.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(fields()[index].value).toBe(value);
  }
  select(0, "new");
  select(1, "16:9");
  const px = fields()[2];
  select(2, Array.from(px.options).find(opt => opt.value !== px.value)!.value);
  enterQuantity(element(".cr-sum:not(.off) .cr-quantity input"), "7");
  expect(useCreate.getState()).toMatchObject({ panelOpen: false, prompt: "next idea", modelId: "new", aspect: "16:9", count: 7,
    tasks: [{ prompt: "An earlier result", model: "m", units: [{ status: "running", jobId: "job" }] }] });
});

it("keeps model selection and draft through compact layout changes and IME Escape", () => {
  const { model } = exampleSeries();
  act(() => useCreate.setState({ models: [model], modelId: model.id, panelOpen: true, prompt: "fox" }));
  const field = prompt();
  const chooser = element<HTMLButtonElement>(".cr-panel .cr-model-card");
  activate(chooser);
  const center = element(".cr-center");
  for (const width of [360, 980, 390]) {
    resize(center, width, 550);
    expect(prompt()).toBe(field);
    expect(field.value).toBe("fox");
    expect(chooser.getAttribute("aria-expanded")).toBe("true");
  }
  press(chooser, "Escape", { isComposing: true });
  expect(chooser.getAttribute("aria-expanded")).toBe("true");
  expect(press(chooser, "Escape")).toBe(true);
  expect(chooser.getAttribute("aria-expanded")).toBe("false");
  expect(useCreate.getState().panelOpen).toBe(true);
});

it("accepts a distinct series between groups and locks only until the new POST returns", async () => {
  const { model, task } = exampleSeries();
  task.units.push({ ...task.units[0], index: 1, jobId: "second", status: "queued", work: null });
  act(() => {
    useReferences.setState({ slots: [] });
    useCreate.setState({ models: [model], modelId: model.id, prompt: "next prompt", tasks: [task],
      activeTask: task.id, activeUnit: 1, plan: { state: "asking" }, count: 1, batchSize: 1 });
  });
  let resolve!: (task: Task) => void;
  const post = vi.spyOn(art, "create").mockImplementation(() => new Promise<Task>(done => { resolve = done; }));
  vi.stubGlobal("EventSource", class { close() {} });
  expect(main().disabled).toBe(false);
  act(() => main().click());
  expect(post).toHaveBeenCalledTimes(1);
  expect(main().getAttribute("aria-busy")).toBe("true");
  expect(main().getAttribute("aria-disabled")).toBe("true");
  expect(main().querySelector(".cr-send.lucide-loader-2, .cr-send.lucide-loader-circle")).not.toBeNull();
  expect(main().textContent).toBe("");
  expect(element(".cr-send-receipt").textContent).toBe(en.batching.sending);
  act(() => main().click());
  expect(post).toHaveBeenCalledTimes(1);
  const editor = prompt();
  typePrompt(editor, "third prompt");
  enterQuantity(element(".cr-sum:not(.off) .cr-quantity input"), "5");
  expect(post.mock.calls[0][0]).toMatchObject({ prompt: "next prompt", count: 1 });
  await act(async () => resolve({ id: "new-task", recipe: post.mock.calls[0][0], units: [{ index: 0, seed: 1, job_id: "new-job" }] }));
  expect(prompt()).toBe(editor);
  expect(useCreate.getState()).toMatchObject({ prompt: "third prompt", count: 5 });
  expect(main().disabled).toBe(false);
  expect(useCreate.getState().tasks.map(one => one.prompt)).toEqual(["next prompt", "An earlier result"]);
  expect(main().querySelector(".cr-send.lucide-check")).not.toBeNull();
  expect(main().textContent).toBe("");
  const confirmation = element('.cr-send-receipt[role="status"]');
  expect(confirmation.textContent).toBe(en.batching.queued);
  act(() => useCreate.setState(({ tasks }) => ({
    tasks: tasks.map(task => task.id === "new-task"
      ? { ...task, units: task.units.map(unit => ({ ...unit, status: "running" as const })) } : task),
  })));
  expect(confirmation.textContent).toBe(en.batching.started);
  post.mockRejectedValueOnce(new Error("submission refused"));
  await act(async () => { main().click(); });
  expect(post).toHaveBeenCalledTimes(2);
  expect(confirmation.textContent).toBe("");
  expect(main().querySelector(".lucide-check")).toBeNull();
  expect(element('.cr-composer-feedback [role="alert"]').textContent).toContain("submission refused");
  expect(main().getAttribute("aria-disabled")).toBe("false");
});

it("keeps separate batch inputs, shows their product and disables parallel runs for an unsupported model", () => {
  const { model } = exampleSeries();
  act(() => useReferences.setState({ slots: [] }));
  const gpu = { ...model, id: "gpu", caps: { ...model.caps, batch_size: 16 } };
  act(() => useCreate.setState({ models: [model, gpu], modelId: gpu.id, panelOpen: true, count: 1, batchSize: 1 }));
  expect(host.querySelector(".cr-parallel")).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>(".cr-adv-toggle")!.click());
  expect(element(".cr-parallel .cr-note").textContent).toContain("1");
  const count = element<HTMLInputElement>(".cr-size-block .cr-quantity input");
  const size = element<HTMLInputElement>(".cr-parallel .cr-quantity input");
  expect([size.min, size.max, size.step]).toEqual(["1", "16", "1"]);
  expect(size.getAttribute("aria-description")).toContain("16");
  expect(size.getAttribute("aria-label")).toBe(en.batching.parallel);
  enterQuantity(size, "16");
  expect(count.max).toBe("4");
  const quick = element<HTMLInputElement>(".cr-sum .cr-quantity input");
  expect(quick.max).toBe("4");
  expect(element(".cr-sum .cr-quantity").textContent).toContain("×16");
  expect(count.getAttribute("aria-label")).toBe(en.batching.count);
  enterQuantity(count, "4");
  expect(element(".cr-batch-total").textContent).toContain("64");
  expect(useCreate.getState()).toMatchObject({ count: 4, batchSize: 16, loop: false });
  enterQuantity(size, "4");
  enterQuantity(count, "16");
  expect(count.max).toBe("16");
  expect(size.max).toBe("4");
  expect(press(size, "ArrowUp")).toBe(true);
  expect(size.value).toBe("4");
  expect(element(".cr-batch-total").textContent).toContain("64");
  expect(useCreate.getState()).toMatchObject({ count: 16, batchSize: 4, loop: false });
  act(() => useCreate.setState({ modelId: model.id }));
  expect(host.querySelector(".cr-parallel")).toBeNull();
  expect(host.querySelector(".cr-batch-total")).toBeNull();
  act(() => useCreate.setState({ modelId: gpu.id }));
  const restored = element<HTMLInputElement>(".cr-parallel input");
  expect(restored.value).toBe("4");
  const auto = element<HTMLButtonElement>(".cr-parallel [role=switch]");
  activate(auto);
  expect(auto.getAttribute("aria-checked")).toBe("true");
  expect(restored.disabled).toBe(true);
  expect(quick.max).toBe("64");
  expect(element(".cr-sum .cr-quantity").textContent).not.toContain("×");
  expect(count.max).toBe("64");
  expect(element(".cr-batch-total").textContent).toContain("16");
  expect(useCreate.getState().batchSize).toBe("auto");
  act(() => useCreate.setState({ plan: { state: "ok", fit: "fits", seconds: 4, otherStart: false,
    width: 768, height: 512, problems: [], autoBatch: { reason: "selected", batch_count: 4, batch_size: 4 } } }));
  expect(auto.textContent).toContain("4×4");
  expect(restored.value).toBe("4");
  activate(auto);
  expect(restored.disabled).toBe(false);
  expect(useCreate.getState().batchSize).toBe(1);
});

it("keeps quantity edits bounded, focusable and independent of panel shortcuts", () => {
  const { model } = exampleSeries();
  act(() => useCreate.setState({ models: [model], modelId: model.id, panelOpen: true, count: 1, batchSize: 1 }));
  const number = element<HTMLInputElement>(".cr-size-block .cr-quantity input");
  const [minus, plus] = host.querySelectorAll<HTMLButtonElement>(".cr-size-block .cr-quantity button");
  expect([minus.tabIndex, plus.tabIndex]).toEqual([-1, -1]);
  expect([minus.disabled, plus.disabled]).toEqual([true, false]);
  expect(number.getAttribute("aria-label")).toBe(en.batching.pictures);
  expect([number.type, number.min, number.max, number.step]).toEqual(["number", "1", "64", "1"]);
  activate(plus);
  expect(number.value).toBe("2");
  expect(document.activeElement).toBe(number);
  expect(press(number, "ArrowDown")).toBe(true);
  expect(number.value).toBe("1");
  expect(press(number, "ArrowUp")).toBe(true);
  expect(number.value).toBe("2");
  expect(press(number, "ArrowUp", { ctrlKey: true })).toBe(false);
  expect(press(number, "ArrowDown", { isComposing: true })).toBe(false);
  expect(press(number, "End")).toBe(true);
  expect(plus.disabled).toBe(true);
  activate(minus);
  expect(number.value).toBe("63");
  expect(press(number, "Home")).toBe(true);
  expect(number.value).toBe("1");
  enterQuantity(number, "17");
  enterQuantity(number, "");
  expect(useCreate.getState().count).toBe(17);
  expect(press(number, "Escape")).toBe(true);
  expect(number.value).toBe("17");
  expect(useCreate.getState().panelOpen).toBe(true);
  enterQuantity(number, "99");
  expect(number.getAttribute("aria-invalid")).toBe("true");
  expect(useCreate.getState().count).toBe(17);
  expect(press(number, "Enter")).toBe(true);
  expect(useCreate.getState().count).toBe(64);
  enterQuantity(number, "0");
  act(() => number.blur());
  expect(useCreate.getState().count).toBe(1);
  expect(number.getAttribute("aria-invalid")).toBe("false");
  expect(press(number, "Escape")).toBe(true);
  expect(useCreate.getState().panelOpen).toBe(false);
  expect(element<HTMLInputElement>(".cr-sum:not(.off) .cr-quantity input").value).toBe("1");
});

it("shows exact pixels in one row, with small sizes, grid validation and no second pair in the ratio menu", () => {
  const { model } = exampleSeries();
  act(() => useCreate.setState({ models: [model], modelId: model.id, panelOpen: true, aspect: "1:1", sizeLock: true, exactSize: null }));
  const [width, height] = host.querySelectorAll<HTMLInputElement>(".cr-exact input");
  expect([width.min, width.max, width.step]).toEqual(["256", "2048", "8"]);
  const picker = element<HTMLSelectElement>(".cr-exact select");
  const compact = element<HTMLSelectElement>(".cr-sum .cr-choice:nth-child(3) select");
  for (const list of [picker, compact]) {
    expect(Array.from(list.options, option => option.value)).toEqual(expect.arrayContaining(["256×256", "512×512"]));
  }
  act(() => { picker.value = "512×512"; picker.dispatchEvent(new Event("change", { bubbles: true })); });
  expect([width.value, height.value]).toEqual(["512", "512"]);
  function enter(value: string) {
    act(() => {
      width.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(width, value);
      width.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press(width, "Enter");
  }
  enter("256");
  expect(useCreate.getState().exactSize).toEqual({ width: 256, height: 256 });
  enter("255");
  expect(width.getAttribute("aria-invalid")).toBe("true");
  activate(element(".cr-size-block .warn button"));
  expect([width.value, height.value]).toEqual(["256", "256"]);
  activate(element(".cr-ratio-toggle"));
  expect(host.querySelectorAll(".cr-exact input")).toHaveLength(2);
  expect(element(".cr-exact input")).toBe(width);
});

it("keeps three quality buttons without a slider between model and size and swaps both exact pixel fields", () => {
  const { model } = exampleSeries();
  act(() => useCreate.setState({ models: [model], modelId: model.id, panelOpen: true, aspect: "3:2" }));
  const order = () => Array.from(host.querySelectorAll(".cr-panel .cr-model-card,.cr-panel .cr-quality,.cr-panel .cr-size-block"));
  const controls = order();
  expect(controls.map(item => item.classList[0])).toEqual(["cr-chip", "cr-quality", "cr-size-block"]);
  const labels = host.querySelectorAll<HTMLButtonElement>(".cr-quality-presets button");
  const details = element<HTMLButtonElement>(".cr-quality > .cr-layer");
  const names = en.create.form.quality;
  expect([...labels].map(button => button.textContent)).toEqual([names.fast, names.balanced, names.quality]);
  expect(host.querySelector(".cr-quality-presets input")).toBeNull();
  expect(element(".cr-quality-presets").getAttribute("role")).toBe("group");
  const qualityGroup = element(".cr-quality-presets");
  const originalCount = useCreate.getState().count;
  for (const index of [0, 1, 2, 0]) {
    labels[index].focus();
    activate(labels[index]);
    expect(document.activeElement).toBe(labels[index]);
    expect([...labels].filter(b => b.getAttribute("aria-pressed") === "true")).toEqual([labels[index]]);
    expect(labels[index].title).toMatch(/\d/);
    expect(element(".cr-quality-presets")).toBe(qualityGroup);
    expect(useCreate.getState().count).toBe(originalCount);
    expect(details.querySelector(".cr-lv")?.textContent).toMatch(/\d/);
    expect(details.querySelector("svg")).not.toBeNull();
    expect(details.getAttribute("aria-expanded")).toBe("false");
  }
  activate(details);
  expect(details.getAttribute("aria-expanded")).toBe("true");
  activate(details);
  expect(element(".cr-aspect-track input[type=range]").getAttribute("aria-valuetext")).toContain("3:2");
  activate(element(".cr-ratio-toggle"));
  const pixels = () => Array.from(host.querySelectorAll<HTMLInputElement>(".cr-exact input"), item => item.value);
  const before = pixels();
  expect(before).toHaveLength(2);
  expect(before[0]).not.toBe(before[1]);
  activate(element(".cr-exact button:last-child"));
  expect(pixels()).toEqual(before.reverse());
  expect(useCreate.getState().aspect).toBe("2:3");
  order().forEach((item, i) => expect(item).toBe(controls[i]));
});

it("removes only the clicked @ chip and renumbers the remaining reference", () => {
  activate(element('[data-reference-slot="one"].cr-ref-chip'));
  expect(host.querySelector(".cr-ref-chip[data-reference-slot=one]")).toBeNull();
  expect(element(".cr-ref-chip[data-reference-slot=two] b").textContent).toBe("@1");
  expect(useReferences.getState().slots.map(slot => slot.id)).toEqual(["two"]);
});

it("restores the focused draft and rebinds caret and reference handlers after repeated Extend cancellations", () => {
  const { model, task } = exampleSeries();
  const draftRow = "Keep this original draft\n";
  const draft = draftRow.repeat(8) + "Last main line";
  const selection = [4 * draftRow.length + 2, draft.length, "backward"] as const;
  act(() => useCreate.setState({ groupByTask: true, models: [model], modelId: model.id, tasks: [task], activeTask: task.id, activeUnit: 0 }));
  const body = element(".cr-composer-body");
  const value = "A long prompt\n".repeat(8) + "Last line";
  const viewport = new DOMRect(0, 200, 384, 76);
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(viewport);
  vi.spyOn(body, "clientHeight", "get").mockReturnValue(76);
  vi.spyOn(body, "scrollHeight", "get").mockReturnValue(330);
  Object.defineProperty(body, "scrollTop", { value: 0, writable: true });

  const bounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (body.contains(this) && this.matches(".pf textarea, .pf-back > div")) {
      return new DOMRect(0, 220 - body.scrollTop, 384, 240);
    }
    return bounds.call(this);
  });
  vi.spyOn(HTMLTextAreaElement.prototype, "clientHeight", "get").mockReturnValue(240);
  const range = document.createRange();
  const lastLine = new DOMRect(0, 400, 8, 22);
  const backwardLine = new DOMRect(0, 312, 8, 22);
  Object.defineProperty(range, "getBoundingClientRect", {
    value: () => {
      const mirror = element(".cr-composer-body .pf-back > div");
      const text = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
      let offset = range.startOffset;
      let node = text.nextNode();
      while (node && node !== range.startContainer) {
        offset += (node as Text).length;
        node = text.nextNode();
      }
      if (!node) throw new Error("Caret Range is outside the current prompt mirror");
      const lineIndex = prompt().value.slice(0, offset).split("\n").length - 1;
      return new DOMRect(0, 224 + lineIndex * 22 - body.scrollTop, 8, 22);
    },
  });
  vi.spyOn(document, "createRange").mockReturnValue(range);

  const extend = Array.from(host.querySelectorAll<HTMLButtonElement>(".cr-result-actions button"))
    .find((button) => button.textContent === en.create.extend);
  if (!extend) throw new Error("Missing Extend action");
  const cell = element<HTMLButtonElement>('[data-cell="task"] .cr-cell-main');

  for (const key of ["Enter", "Tab"]) {
    const original = prompt();
    typePrompt(original, draft);
    act(() => original.setSelectionRange(...selection));
    expect(problems()).toBeNull();

    activate(extend);
    const field = prompt();
    expect(useCreate.getState().mode).toBe("extend");
    expect(document.activeElement).toBe(field);
    expect(original.isConnected).toBe(false);
    expect(observed.get(original)?.size).toBe(0);
    typePrompt(field, value);
    expect(useCreate.getState()).toMatchObject({ prompt: draft, modePrompt: value });

    body.scrollTop = 0;
    resize(field, 384, 240);
    expect(body.scrollTop).toBe(150);
    expect(lastLine.top - body.scrollTop).toBeGreaterThanOrEqual(viewport.top);
    expect(lastLine.bottom - body.scrollTop).toBeLessThanOrEqual(viewport.bottom);
    expect(field.selectionStart).toBe(value.length);
    expect(document.activeElement).toBe(field);

    body.scrollTop = 0;
    act(() => { field.dispatchEvent(new Event("selectionchange")); });
    expect(body.scrollTop).toBe(150);

    expect(press(field, "Escape", { isComposing: true })).toBe(false);
    expect(useCreate.getState().mode).toBe("extend");
    act(() => { cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })); });
    const context = element('.cr-context[role="menu"]');
    expect(context.querySelector('[role="menuitem"]')).not.toBeNull();
    expect(document.activeElement).toBe(field);
    expect(press(field, "Escape", { isComposing: true })).toBe(false);
    expect(context.isConnected).toBe(true);
    expect(press(field, "Escape")).toBe(true);
    expect(context.isConnected).toBe(false);
    expect(useCreate.getState()).toMatchObject({ mode: "extend", prompt: draft, modePrompt: value });
    expect(document.activeElement).toBe(field);

    const selectionAtFocus = vi.fn();
    body.addEventListener("focusin", (event) => {
      const target = event.target;
      if (target instanceof HTMLTextAreaElement) {
        selectionAtFocus(target.selectionStart, target.selectionEnd, target.selectionDirection);
      }
    }, { once: true });
    body.scrollTop = 0;
    expect(press(field, "Escape")).toBe(true);
    expect(useCreate.getState().mode).toBeNull();
    expect(field.isConnected).toBe(false);
    expect(observed.get(field)?.size).toBe(0);
    const restored = prompt();
    expect(document.activeElement).toBe(restored);
    expect(restored.value).toBe(draft);
    expect([restored.selectionStart, restored.selectionEnd, restored.selectionDirection]).toEqual(selection);
    expect(selectionAtFocus).toHaveBeenCalledExactlyOnceWith(...selection);
    expect(body.scrollTop).toBe(62);
    expect(backwardLine.top - body.scrollTop).toBeGreaterThanOrEqual(viewport.top);
    expect(backwardLine.bottom - body.scrollTop).toBeLessThanOrEqual(viewport.bottom);
    expect(lastLine.top - body.scrollTop).toBeGreaterThan(viewport.bottom);
    expect(typeMention()).toBe(restored);
    expect(press(restored, "ArrowDown", { isComposing: true })).toBe(false);
    expect(press(restored, "Enter", { isComposing: true })).toBe(false);
    expect(press(restored, "Escape", { isComposing: true })).toBe(false);
    host.addEventListener("keydown", (event) => event.preventDefault(), { capture: true, once: true });
    expect(press(restored, "ArrowDown")).toBe(true);
    expect(selectedMention()).toContain("@1");
    expect(press(restored, "ArrowDown")).toBe(true);
    expect(selectedMention()).toContain("@2");
    expect(press(restored, key)).toBe(true);
    expect(restored.value).toBe("Use @2 ");
    expect(mentions()).toBeNull();
  }

  activate(extend);
  const caret = element<HTMLButtonElement>(".cr-caret");
  const extendField = prompt();
  act(() => { caret.click(); });
  expect(document.activeElement).toBe(extendField);
  expect(caret.getAttribute("aria-expanded")).toBe("true");
  press(extendField, "Escape");
  expect(caret.getAttribute("aria-expanded")).toBe("false");
  expect(useCreate.getState().mode).toBe("extend");
  expect(document.activeElement).toBe(extendField);

  activate(caret);
  const menuItem = element<HTMLButtonElement>(".cr-split [role='menuitemradio']:not(:disabled)");
  act(() => { menuItem.focus(); });
  expect(press(menuItem, "Escape")).toBe(true);
  expect(useCreate.getState().mode).toBe("extend");
  expect(document.activeElement).toBe(caret);
  expect(press(caret, "Escape")).toBe(true);
  expect(useCreate.getState().mode).toBeNull();
  expect(document.activeElement).toBe(caret);

  activate(extend);
  const finishingField = prompt();
  const settings = element<HTMLButtonElement>(".cr-rail-left .cr-icon");
  window.addEventListener("keydown", () => {
    expect(finishingField.isConnected).toBe(true);
    expect(useCreate.getState().mode).toBeNull();
    settings.focus();
  }, { once: true });
  expect(press(finishingField, "Escape")).toBe(true);
  expect(finishingField.isConnected).toBe(false);
  expect(document.activeElement).toBe(settings);
});
