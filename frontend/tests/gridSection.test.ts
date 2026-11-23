import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import type { ModelCard } from "../src/lib/art";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { default: Body } = await import("../src/components/create/sections/grid/Body");
const { useGrid } = await import("../src/components/create/sections/grid/store");
const { useLora } = await import("../src/components/create/sections/lora/store");
const { compareLora } = await import("../src/components/create/sections/grid/entry");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = {
  id: "m", name: "m", engine: "mock", engine_name: "Mock", family: "krea2", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
} as ModelCard;

afterEach(() => {
  useGrid.setState({ on: false, drafts: [], plan: { state: "idle" }, focus: null });
  useLora.setState({ entries: [] });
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
});
