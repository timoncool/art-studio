import { act } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import type { ModelCard } from "../src/lib/art";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import { AdvancedRow } from "../src/components/create/form/Rows";
import { choiceName } from "../src/components/create/form/paramNames";
import { NO_SETTINGS, settingsFrom, settingsPart } from "../src/components/create/form/settings";
import { axesOf, blank, fieldsFor } from "../src/components/create/sections/grid/logic";
import ru from "../src/locales/ru.json";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model: ModelCard = {
  id: "extras", name: "Extras", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 8, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
  params: [
    { key: "attn_type", label: { ru: "Внимание CUDA", en: "CUDA attention" }, kind: "choice", min: null, max: null, step: null,
      default: "auto", choices: ["auto", "flash", "sage", "int8", "disabled"] },
    { key: "cache_mode", label: { en: "Step cache mode" }, kind: "choice", min: null, max: null, step: null,
      default: "disabled", choices: ["disabled", "easycache"] },
    { key: "cache_threshold", kind: "float", min: 0.05, max: 1, step: 0.05, default: 0.2, choices: [],
      enabled_if: { key: "cache_mode", equals: "easycache" } },
  ],
};

describe("manifest-driven attention and step cache", () => {
  it("shows localized choices only inside Advanced, sends exact IDs and omits inactive settings", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "ru", defaultNS: "t", resources: { ru: { t: ru }, en: { t: en } } });
    expect(choiceName(i18n.t, "vendor.option")).toBe("vendor.option");
    const original = useCreate.getState();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const raw = () => formRecipe(useCreate.getState(), model).raw;
    const choose = (select: HTMLSelectElement, value: string) => act(() => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    try {
      useCreate.setState({ models: [model], modelId: model.id, ...NO_SETTINGS });
      act(() => root.render(<I18nextProvider i18n={i18n}><AdvancedRow model={model} /></I18nextProvider>));
      expect(host.querySelector("select")).toBeNull();
      act(() => host.querySelector<HTMLButtonElement>(".cr-layer")!.click());
      expect(host.querySelectorAll("select")).toHaveLength(2);
      const attention = host.querySelector<HTMLSelectElement>('select[aria-label="Внимание CUDA"]')!;
      const cache = host.querySelector<HTMLSelectElement>('select[aria-label="Step cache mode"]')!;
      const threshold = host.querySelector<HTMLInputElement>('input[type="range"]')!;
      expect(attention.options[0].text).toContain("Авто");
      expect(Array.from(attention.options).slice(1).map(option => option.text)).toEqual(["FlashAttention", "SageAttention", "INT8", "Выкл."]);
      expect(cache.options[0].text).toContain("Выкл.");
      expect(cache.options[1].text).toBe("EasyCache");
      expect(threshold.closest("fieldset")!.disabled).toBe(true);
      expect(raw()).toBeUndefined();
      for (const id of ["flash", "sage", "int8", "disabled"]) {
        choose(attention, id);
        expect(raw()).toEqual({ attn_type: id });
      }
      choose(attention, "auto");
      expect(raw()).toBeUndefined();
      choose(cache, "easycache");
      expect(raw()).toEqual({ cache_mode: "easycache" });
      expect(threshold.closest("fieldset")!.disabled).toBe(false);
      expect([threshold.min, threshold.max, threshold.step, threshold.value]).toEqual(["0.05", "1", "0.05", "0.2"]);
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(threshold, "0.35");
        threshold.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(raw()).toEqual({ cache_mode: "easycache", cache_threshold: 0.35 });
      choose(cache, "disabled");
      expect(raw()).toBeUndefined();
      choose(cache, "easycache");
      expect(raw()).toEqual({ cache_mode: "easycache", cache_threshold: 0.35 });
      await act(async () => { await i18n.changeLanguage("en"); });
      expect(attention.getAttribute("aria-label")).toBe("CUDA attention");
      expect(cache.value).toBe("easycache");
    } finally {
      act(() => root.unmount());
      host.remove();
      useCreate.setState(original);
    }
  });

  it("replays exact overrides and keeps an unmodified recipe free of approximate personal defaults", () => {
    const kept = { "raw.attn_type": "int8", "raw.cache_mode": "easycache", "raw.cache_threshold": 0.5 };
    const raw = { attn_type: "sage", cache_mode: "easycache", cache_threshold: 0.3 };
    const typed = settingsFrom({ model: model.id, raw }, model, kept);
    expect(settingsPart(typed, model, kept)).toEqual({ raw });
    expect(settingsPart(settingsFrom({ model: model.id }, model, kept), model, kept)).toEqual({});
    expect(settingsPart(typed, { ...model, params: [] }, kept)).toEqual({});
  });

  it("compares raw IDs rather than translated labels", () => {
    const fields = fieldsFor(model, { samplers: [], schedulers: [] });
    const draft = { ...blank(1, "value", "raw.attn_type"), values: ["auto", "sage"] };
    expect(axesOf([draft], fields, "lake")).toMatchObject({ axes: [{ values: ["auto", "sage"] }] });
    expect(axesOf([{ ...draft, values: ["Авто", "SageAttention"] }], fields, "lake")).toHaveProperty("wrong");
  });
});
