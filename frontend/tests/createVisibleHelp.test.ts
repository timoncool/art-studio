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
    } } },
  } } },
});

let host: HTMLDivElement;
let root: Root;
const originalCreate = useCreate.getState();
const originalKept = useKept.getState();
const originalFamilies = useFamilies.getState();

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
  vi.unstubAllGlobals();
});

function mountCreate(onSubmit = vi.fn(), onKeyDown = vi.fn()) {
  act(() => root.render(createElement(I18nextProvider, { i18n },
    createElement("form", { className: "cr-screen panel-open", onSubmit, onKeyDown },
      createElement(Composer, { model, busy: false, busyPct: null, task: null }),
      createElement(Panel, { model, install, open: true }),
    ),
  )));
}

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { document.activeElement!.dispatchEvent(event); });
  return event;
}

function openRow(name: string) {
  const row = [...host.querySelectorAll<HTMLButtonElement>("button.cr-layer")].find((button) => button.textContent?.startsWith(name))!;
  act(() => row.focus());
  // Happy DOM does not synthesize the native button click for Enter.
  if (!press("Enter").defaultPrevented) act(() => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("true");
}

const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');

describe("Create field help", () => {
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
    expect(tooltip()?.style.width).toBe("224px");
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

  it("refreshes the outside-fold summary without adding a principal action", () => {
    mountCreate();
    const panel = host.querySelector(".cr-panel")!;
    const summary = panel.querySelector('[role="status"]')!;
    expect(panel.querySelector(".cr-model-card")?.textContent).toContain(model.name);
    expect(panel.textContent).toContain("It cannot be made as set: The requested size is unavailable.");
    expect(panel.querySelector(".cr-fields")).toBeNull();
    expect(summary.textContent).toBe("");
    act(() => useCreate.setState({ guidance: "9", raw: { effects: ["bright"] } }));
    expect(panel.querySelector(".cr-fields")).toBeNull();
    expect(summary.textContent).toBe("changed: 2");
    expect(host.querySelectorAll("button.cr-main")).toHaveLength(1);
  });
});
