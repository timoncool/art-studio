import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Hint, { Tip } from "../src/components/Hint";
import Composer from "../src/components/create/Composer";
import Panel from "../src/components/create/Panel";
import { useCreate } from "../src/components/create/createStore";
import { useKept } from "../src/components/create/form/kept";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import { useFamilies } from "../src/components/models/familiesStore";
import type { ModelCard } from "../src/lib/art";
import { useFrame } from "../src/lib/frame";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model: ModelCard = {
  id: "m", name: "Mock model", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: "euler", scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
  params: [
    { key: "advanced", label: { en: "Extra detail" }, kind: "bool", min: null, max: null, step: null, default: false, choices: [] },
    { key: "detail", label: { en: "Detail radius" }, hint: { en: "Measured in pixels." }, kind: "int", min: 1, max: 6, step: 1, default: 4, choices: [], enabled_if: { key: "advanced", equals: true } },
    { key: "effects", kind: "multi_select", min: null, max: null, step: null, choices: ["soft", "bright"], default: ["soft"], visible_if: { key: "advanced", equals: true } },
  ],
};
const install = { view: () => null } as unknown as ModelInstall;
const i18n = createInstance();
await i18n.init({
  lng: "en", interpolation: { escapeValue: false },
  resources: { en: { translation: {
    ...en, a11y: { ...en.a11y, fieldHelp: "Field help" },
    create: { ...en.create, form: { ...en.create.form, help: {
      defaultValue: "Default: {{value}}.", range: "Range: {{min}} to {{max}}.", enabledWhen: "Available when {{name}} is set to {{value}}.",
      requiredField: en.create.form.help.requiredField,
    } } },
  } } },
});

let host: HTMLDivElement;
let root: Root;
const originalCreate = useCreate.getState();
const originalKept = useKept.getState();
const originalFamilies = useFamilies.getState();
const originalFrame = useFrame.getState();

beforeEach(() => {
  vi.stubGlobal("innerWidth", 240);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  useFamilies.setState({ phase: "ready" });
  useKept.setState({ defaults: { [model.id]: { "raw.detail": 3 } } });
  useCreate.setState({ models: [model], modelId: model.id, panelOpen: true, prompt: "A tree", raw: {},
    plan: { state: "refused", text: "The requested size is unavailable.", refusal: {} } });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(originalCreate);
  useKept.setState(originalKept);
  useFamilies.setState(originalFamilies);
  useFrame.setState(originalFrame);
  vi.unstubAllGlobals();
});

function mountCreate(onSubmit = vi.fn(), onKeyDown = vi.fn(), selectedModel = model) {
  act(() => root.render(createElement(I18nextProvider, { i18n },
    createElement("form", { className: "cr-screen panel-open", onSubmit, onKeyDown },
      createElement(Composer, { model: selectedModel, busy: false, busyPct: null, task: null }),
      createElement(Panel, { model: selectedModel, install, open: true }),
    ),
  )));
}

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return event;
}

function openRow(name: string) {
  const advGroup = host.querySelector<HTMLButtonElement>("button.cr-adv-toggle");
  if (advGroup && advGroup.getAttribute("aria-expanded") !== "true" && ![en.create.layer.references, en.create.layer.style, en.create.layer.lora, en.create.layer.quality].includes(name)) {
    act(() => advGroup.click());
  }
  const row = [...host.querySelectorAll<HTMLButtonElement>("button.cr-layer")].find((button) => button.textContent?.startsWith(name))!;
  act(() => row.focus());
  // Happy DOM does not synthesize the native button click for Enter.
  if (!press("Enter").defaultPrevented) act(() => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("true");
}

const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');

describe("Create field help", () => {
  it("opens the empty-prompt reason by keyboard instead of launching, then launches a valid draft", () => {
    const submit = vi.fn();
    const launch = vi.fn(async () => false);
    useCreate.setState({ prompt: "", plan: { state: "idle" }, press: launch });
    mountCreate(submit);

    const reason = en.create.launch.problem.emptyPrompt;
    const blockedLabel = i18n.t("create.launch.problems", { label: en.create.go, count: 1 });
    const blocked = host.querySelector<HTMLButtonElement>(`button[aria-label="${blockedLabel}: ${reason}"]`)!;
    const problems = () => host.querySelector<HTMLElement>(`[role="group"][aria-label="${en.create.launch.problemList}"]`);
    expect(blocked.getAttribute("aria-expanded")).toBe("false");
    expect(problems()).toBeNull();
    act(() => blocked.focus());
    expect(document.activeElement).toBe(blocked);
    // Happy DOM does not synthesize the native button click for Enter.
    if (!press("Enter").defaultPrevented) act(() => blocked.click());
    expect(blocked.getAttribute("aria-expanded")).toBe("true");
    expect(problems()?.querySelector("li")?.textContent).toContain(reason);
    expect(document.activeElement).toBe(host.querySelector(`textarea[placeholder="${en.create.placeholder}"]`));
    expect(submit).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();

    act(() => useCreate.setState({ prompt: "A tree" }));
    expect(problems()).toBeNull();
    const ready = host.querySelector<HTMLButtonElement>(`button[aria-label="${en.create.go}"]`)!;
    act(() => ready.focus());
    expect(document.activeElement).toBe(ready);
    if (!press("Enter").defaultPrevented) act(() => ready.click());
    expect(launch).toHaveBeenCalledExactlyOnceWith({ ahead: false });
    expect(submit).not.toHaveBeenCalled();
  });

  it("reads guidance and disabled fields by keyboard at narrow width without submitting", () => {
    const submit = vi.fn();
    const formKey = vi.fn();
    const launch = vi.fn(async () => false);
    useCreate.setState({ press: launch });
    mountCreate(submit, formKey);
    openRow(en.create.layer.quality);
    const guidance = host.querySelector('input[type="range"][aria-label*="Prompt adherence"]')!;
    const cfg = guidance.closest(".cr-field")!.querySelector<HTMLElement>(".hint-mark")!;
    act(() => cfg.focus());
    const cfgText = tooltip()?.textContent;
    expect(cfgText).toContain("The model's own is 7.");
    expect(cfgText).toContain("Range: 1 to 20.");
    expect(tooltip()?.style.maxWidth).toBe("224px");
    expect(cfg.getAttribute("aria-label")).toBe(`Field help: ${guidance.getAttribute("aria-label")}`);
    expect(cfg.getAttribute("aria-describedby")).toBe(tooltip()?.id);
    formKey.mockClear();
    expect(press("Enter").defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(cfgText);
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(tooltip()).toBeNull();
    expect(document.getElementById(cfg.getAttribute("aria-describedby")!)?.textContent).toBe(cfgText);
    expect(document.activeElement).toBe(cfg);
    expect(press(" ").defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(cfgText);
    expect(formKey).not.toHaveBeenCalled();

    openRow(en.create.form.advanced);
    const disabled = host.querySelector('fieldset[disabled] input[aria-label="Detail radius"]')!;
    const detail = disabled.closest("fieldset")!.querySelector<HTMLElement>("legend .hint-mark")!;
    act(() => detail.focus());
    expect(document.activeElement).toBe(detail);
    expect(detail.getAttribute("aria-label")).toBe("Field help: Detail radius");
    expect(detail.getAttribute("aria-describedby")).toBe(tooltip()?.id);
    const detailText = "Measured in pixels. Range: 1 to 6. Default: 3. Available when Extra detail is set to On.";
    expect(tooltip()?.textContent).toBe(detailText);
    expect(press(" ").defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(detailText);
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(tooltip()).toBeNull();
    expect(document.activeElement).toBe(detail);
    expect(press("Enter").defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(detailText);
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it("keeps the same explanation on a touch tap after focus without activating the label's field", () => {
    act(() => root.render(createElement(I18nextProvider, { i18n }, createElement("div", null,
      createElement("label", null, createElement("input", { type: "checkbox" }), createElement(Hint, { text: "Checkbox explanation." })),
      createElement(Tip, { text: "Button explanation.", children: createElement("button", { type: "button" }, "Existing button") }),
    ))));
    const hint = host.querySelector<HTMLElement>(".hint-mark")!;
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => hint.focus());
    const explanation = tooltip();
    act(() => hint.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true })));
    act(() => hint.click());
    expect(tooltip()).toBe(explanation);
    expect(tooltip()?.textContent).toBe("Checkbox explanation.");
    expect(checkbox.checked).toBe(false);
    const existing = host.querySelector("button")!;
    expect(existing.parentElement!.tabIndex).toBe(-1);
    act(() => existing.focus());
    expect(tooltip()?.textContent).toBe("Button explanation.");
  });

  it("names the missing required setting before Advanced is opened", () => {
    const requiredModel: ModelCard = {
      ...model, id: "required", params: [
        { ...model.params[0], required: true },
        { ...model.params[1], key: "offset", required: true, default: 0, min: 0, enabled_if: undefined },
        { ...model.params[1], required: true, default: null },
        { ...model.params[2], required: true, default: [] },
      ],
    };
    const submit = vi.fn();
    const launch = vi.fn(async () => false);
    const openHelp = vi.fn();
    useFrame.setState({ openHelp });
    useCreate.setState({ models: [requiredModel, model], modelId: requiredModel.id, press: launch });
    mountCreate(submit, vi.fn(), requiredModel);
    const advGroup = host.querySelector<HTMLButtonElement>("button.cr-adv-toggle");
    if (advGroup && advGroup.getAttribute("aria-expanded") !== "true") act(() => advGroup.click());
    const row = [...host.querySelectorAll<HTMLButtonElement>("button.cr-layer")]
      .find((button) => button.textContent?.startsWith(en.create.form.advanced))!;
    const summary = row.querySelector(".cr-lv")!;
    const setRaw = (raw: Record<string, unknown>) => act(() => useCreate.setState({ raw }));
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(summary.textContent).toBe(en.create.form.asModel);
    setRaw({ advanced: true });
    expect(summary.textContent).toBe("Required: Detail radius");
    expect(host.querySelector(".cr-fields")).toBeNull();

    openRow(en.create.form.advanced);
    const missing = host.querySelector('fieldset[aria-invalid="true"] input[aria-label="Detail radius"]')!;
    expect(missing.closest("fieldset")?.querySelector('[role="alert"]')?.textContent).toBe(en.setup.required);
    const fieldHelp = missing.closest("fieldset")!.querySelector<HTMLElement>("legend .hint-mark")!;
    act(() => fieldHelp.focus());
    expect(tooltip()?.textContent).toContain("Measured in pixels.");
    expect(press(" ").defaultPrevented).toBe(true);
    expect(press("Enter").defaultPrevented).toBe(true);
    act(() => row.focus());
    // Happy DOM does not synthesize the native click for Space.
    if (!press(" ").defaultPrevented) act(() => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("false");

    setRaw({ advanced: true, detail: 2 });
    expect(summary.textContent).toBe("Required: effects");
    setRaw({ advanced: true, detail: 2, effects: ["bright"] });
    expect(summary.textContent).toBe(i18n.t("create.form.changedN", { n: 3 }));
    setRaw({ advanced: true });
    expect(summary.textContent).toBe("Required: Detail radius");
    act(() => useKept.setState({ defaults: { [requiredModel.id]: { "raw.detail": 3 } } }));
    expect(summary.textContent).toBe("Required: effects");
    setRaw({ advanced: false });
    expect(summary.textContent).toBe(en.create.form.asModel);
    setRaw({ advanced: true });
    act(() => useCreate.setState({ modelId: model.id, raw: {} }));
    mountCreate(submit);
    expect(summary.textContent).toBe(en.create.form.asModel);

    const panelHelp = host.querySelector<HTMLButtonElement>(`.cr-panel button[aria-label="${en.frame.hints.panel}"]`)!;
    act(() => panelHelp.focus());
    expect(press("F1").defaultPrevented).toBe(true);
    expect(openHelp).toHaveBeenCalledWith("settings");
    expect(host.textContent).toContain("It cannot be made as set: The requested size is unavailable.");
    expect(host.querySelectorAll("button.cr-main")).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it("keeps changed settings inside each section without adding a principal action", () => {
    mountCreate();
    const panel = host.querySelector(".cr-panel")!;
    expect(panel.querySelector(".cr-model-card")?.textContent).toContain(model.name);
    expect(panel.textContent).toContain("It cannot be made as set: The requested size is unavailable.");
    expect(panel.querySelector(".cr-fields")).toBeNull();
    expect(panel.textContent).not.toContain("changed:");
    act(() => useCreate.setState({ guidance: "9", raw: { effects: ["bright"] } }));
    expect(panel.querySelector(".cr-fields")).toBeNull();
    expect(panel.textContent).not.toContain("changed: 2");
    expect(panel.querySelector(".cr-quality .cr-dot")).not.toBeNull();
    expect(host.querySelectorAll("button.cr-main")).toHaveLength(1);
  });
});
