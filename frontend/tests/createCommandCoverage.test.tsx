import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import Composer from "../src/components/create/Composer";
import Panel from "../src/components/create/Panel";
import { useCreate } from "../src/components/create/createStore";
import { useModelInstall, type ModelInstall } from "../src/components/create/useModelInstall";
import { useFamilies } from "../src/components/models/familiesStore";
import Hotkeys from "../src/components/shell/Hotkeys";
import type { ModelCard } from "../src/lib/art";
import en from "../src/locales/en.json";
import { useStore } from "../src/store";

vi.mock("../src/components/create/useModelInstall", () => ({
  useModelInstall: (): ModelInstall => ({
    status: null, downloading: false, asking: null, error: null, statusError: null,
    clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(),
    view: () => ({
      need: { ids: [], bytes: 0 }, job: null, running: false, paused: false, failed: false,
      pct: 0, line: "", cause: undefined,
    }),
  }),
}));

const model: ModelCard = {
  id: "fixture", name: "Fixture model", family: "fixture", engine: "mock", engine_name: "Mock",
  place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};
const draft = { modelId: model.id, prompt: "Lighthouse at dawn", negative: "fog", count: 3, aspect: "3:2", steps: "32", seed: "17" } as const;

function CreateFixture() {
  const open = useCreate((s) => s.panelOpen);
  const install = useModelInstall(() => undefined);
  return <main className="cr-screen">
    <Composer model={model} task={null} busy={false} busyPct={null} />
    <Panel model={model} open={open} install={install} />
  </main>;
}

function Fixture() {
  const section = useStore((s) => s.section);
  return <>
    {section === "create" ? <CreateFixture /> : <main className="lb-screen"><button type="button">Library fixture</button></main>}
    <Hotkeys />
  </>;
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  return target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

describe("Create Settings commands", () => {
  let host: HTMLDivElement;
  let root: Root;
  const previousCreate = useCreate.getState();
  let set: Mock<typeof previousCreate.set>;
  const previousShell = useStore.getState();
  const previousFamilies = useFamilies.getState();
  const panel = () => host.querySelector<HTMLElement>(".cr-panel")!;
  const panelButton = (name: string) => panel().querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const options = () => host.querySelectorAll<HTMLElement>('[role="option"]');

  function searchPalette(target: HTMLElement, query = en.create.closeSettings) {
    act(() => {
      target.focus();
      press(target, "k", { code: "KeyK", ctrlKey: true });
    });
    const search = host.querySelector<HTMLInputElement>('[data-command-palette] input')!;
    expect(document.activeElement).toBe(search);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return search;
  }

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    set = vi.fn(previousCreate.set);
    useCreate.setState({ ...draft, models: [model], panelOpen: true, set });
    useStore.setState({ stage: "ready", section: "create" });
    useFamilies.setState({ phase: "ready" });
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root.render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    useCreate.setState(previousCreate, true);
    useStore.setState(previousShell, true);
    useFamilies.setState(previousFamilies, true);
    vi.unstubAllGlobals();
  });

  it("changes any batch count and aspect directly without opening the panel", () => {
    act(() => useCreate.setState({ panelOpen: false }));
    const controls = host.querySelectorAll<HTMLSelectElement>(".cr-sum select");
    expect(controls).toHaveLength(3);
    const count = host.querySelector<HTMLInputElement>(".cr-sum .cr-quantity input")!;
    expect([count.min, count.max]).toEqual(["1", "64"]);
    act(() => {
      controls[1].value = "16:9";
      controls[1].dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      count.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(count, "3");
      count.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(useCreate.getState()).toMatchObject({ panelOpen: false, aspect: "16:9", count: 3, prompt: draft.prompt });
    expect(controls[2].value).toMatch(/^\d+×\d+$/);
  });

  it.each(["pointer", "focused button with Enter", "palette"])("closes once via %s and preserves the draft and summaries", (path) => {
    const close = panelButton(en.create.closeSettings);
    const summary = host.querySelector<HTMLSelectElement>(".cr-sum select")!;
    const prompt = host.querySelector<HTMLTextAreaElement>(".cr-composer textarea")!;
    const layerSummaries = Array.from(panel().querySelectorAll(".cr-layer .cr-lv"), (summary) => summary.textContent);
    expect(summary.closest(".cr-sum")?.hasAttribute("inert")).toBe(true);
    expect(panel().hasAttribute("inert")).toBe(false);

    if (path === "pointer") {
      act(() => { close.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "mouse", detail: 1 })); });
    } else if (path === "focused button with Enter") {
      act(() => close.focus());
      expect(document.activeElement).toBe(close);
      act(() => {
        // Happy DOM does not synthesize a button click for the unprevented Enter default action.
        if (press(close, "Enter", { code: "Enter" })) close.click();
      });
    } else {
      const search = searchPalette(prompt);
      expect(options()).toHaveLength(1);
      expect(options()[0].textContent).toContain(en.create.closeSettings);
      expect(options()[0].querySelector("kbd")).toBeNull();
      act(() => { press(search, "Enter"); });
      expect(host.querySelector("[data-command-palette]")).toBeNull();
      expect(document.activeElement).toBe(prompt);
    }

    expect(set.mock.calls).toEqual([[{ panelOpen: false }]]);
    expect(useCreate.getState()).toMatchObject({ ...draft, panelOpen: false });
    expect(panel().hasAttribute("inert")).toBe(true);
    expect(panel().getAttribute("aria-hidden")).toBe("true");
    expect(summary.closest(".cr-sum")?.hasAttribute("inert")).toBe(false);
    expect(summary.value).toBe(model.id);
    expect(summary.textContent).toContain(model.name);
    expect(host.querySelectorAll<HTMLSelectElement>(".cr-sum select")[1].value).toBe("3:2");
    expect(prompt.value).toBe(draft.prompt);
    expect(Array.from(panel().querySelectorAll(".cr-layer .cr-lv"), (summary) => summary.textContent)).toEqual(layerSummaries);

    const search = searchPalette(prompt);
    expect(options()).toHaveLength(0);
    act(() => { press(search, "Escape"); });
    expect(document.activeElement).toBe(prompt);
  });

  it("dismisses the top popup on Escape without closing Settings", () => {
    const popups = [en.create.chooseModel, en.create.chooseSize, en.create.form.presets].map(panelButton);
    for (const popup of popups) act(() => popup.click());
    act(() => popups[2].focus());

    expect(popups.map((popup) => popup.getAttribute("aria-expanded"))).toEqual(["true", "true", "true"]);
    for (let top = popups.length - 1; top >= 0; top -= 1) {
      act(() => { press(document.activeElement!, "Escape"); });
      expect(popups.map((popup) => popup.getAttribute("aria-expanded"))).toEqual(popups.map((_, index) => String(index < top)));
      expect(panel().hasAttribute("inert")).toBe(false);
    }
    expect(set).not.toHaveBeenCalled();
  });

  it("does not offer the command outside the mounted Create screen", () => {
    act(() => useStore.setState({ section: "library" }));
    expect(panel()).toBeNull();
    expect(useCreate.getState().panelOpen).toBe(true);
    searchPalette(host.querySelector<HTMLButtonElement>(".lb-screen button")!);
    expect(options()).toHaveLength(0);
  });

  it("fixed seed mode uses the same change through Settings and the palette", () => {
    const launch = vi.fn<typeof previousCreate.press>();
    const setForm = vi.fn(previousCreate.setForm);
    const initialSeed = { seed: draft.seed, seedMode: "up" } as const;
    act(() => useCreate.setState({ ...initialSeed, setForm, press: launch, tasks: [] }));
    const prompt = host.querySelector<HTMLTextAreaElement>(".cr-composer textarea")!;
    const advGroup = panel().querySelector<HTMLButtonElement>("button.cr-adv-toggle");
    if (advGroup && advGroup.getAttribute("aria-expanded") !== "true") act(() => advGroup.click());
    const seedRow = Array.from(panel().querySelectorAll<HTMLButtonElement>("button.cr-layer"))
      .find((row) => row.querySelector(".cr-l")?.textContent === en.create.seed)!;
    act(() => seedRow.click());

    const fixedLabel = en.create.form.seedMode.locked;
    const fixedButton = panelButton(fixedLabel);
    expect(fixedButton.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      fixedButton.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "mouse", detail: 1 }));
    });
    const fixedSeed = { seed: draft.seed, seedMode: "locked" };
    expect(setForm.mock.calls).toEqual([[fixedSeed]]);
    expect(useCreate.getState()).toMatchObject({ ...draft, ...fixedSeed, panelOpen: true, tasks: [] });
    expect(fixedButton.getAttribute("aria-pressed")).toBe("true");
    expect(prompt.value).toBe(draft.prompt);

    act(() => useCreate.setState(initialSeed));
    setForm.mockClear();
    expect(fixedButton.getAttribute("aria-pressed")).toBe("false");
    const seedCommand = en.create.form.command.seed;
    const search = searchPalette(prompt, seedCommand.replace("{{name}}", "").trim());
    const fixedCommand = seedCommand.replace("{{name}}", fixedLabel);
    const paletteOptions = Array.from(options());
    const fixedIndex = paletteOptions.findIndex((option) => option.firstElementChild?.textContent === fixedCommand);
    expect(fixedIndex).toBeGreaterThan(0);
    expect(paletteOptions[fixedIndex].querySelector("kbd")).toBeNull();
    for (let index = 0; index < fixedIndex; index += 1) {
      act(() => { press(search, "ArrowDown"); });
    }
    expect(paletteOptions[fixedIndex].getAttribute("aria-selected")).toBe("true");
    act(() => { press(search, "Enter"); });

    expect(host.querySelector("[data-command-palette]")).toBeNull();
    expect(setForm.mock.calls).toEqual([[fixedSeed]]);
    expect(useCreate.getState()).toMatchObject({ ...draft, ...fixedSeed, panelOpen: true, tasks: [] });
    expect(fixedButton.getAttribute("aria-pressed")).toBe("true");
    expect(prompt.value).toBe(draft.prompt);
    expect(launch).not.toHaveBeenCalled();

    act(() => useStore.setState({ section: "library" }));
    expect(panel()).toBeNull();
    searchPalette(host.querySelector<HTMLButtonElement>(".lb-screen button")!, fixedCommand);
    expect(options()).toHaveLength(0);
  });
});
