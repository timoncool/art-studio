import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModelCard } from "../src/lib/art";
import type { FamilyView, Overview, PartFile } from "../src/lib/families";
import { launchProblems, type Fixes, type LaunchState } from "../src/components/create/launch";
import { problemsOf } from "../src/components/create/sections";
import { section } from "../src/components/create/sections/parts";
import Body from "../src/components/create/sections/parts/Body";
import en from "../src/locales/en.json";
import { useFamilies } from "../src/components/models/familiesStore";

const GIB = 1024 ** 3;
const vae: PartFile = { id: "vae", name: "ae.safetensors", role: "vae", slot: "vae", quant: null, bytes: 300, file: "ae.safetensors", presence: "missing", required: true };
const main: PartFile = { id: "m", name: "m.gguf", role: "diffusion", slot: "diffusion", quant: "Q4", bytes: 4000, file: "m.gguf", presence: "installed", required: true };

const family: FamilyView = {
  id: "fam", name: "Fam", engine: "e", compat: { state: "works", reason: "works", text: "ok" }, licence: { name: null, url: null }, access: "open", original_access: null,
  can: [], defaults: { steps: null, guidance: null, sampler: null, width: null, height: null, size_multiple: null }, lora_weight: 1, memory_min_bytes: 6 * GIB,
  variants: [], slots: [], pick: null, files: [main, vae], files_total: 2, files_on_disk: 1, complete: false, missing: [vae], missing_bytes: 300,
  blocking: [{ slot: "vae", text: "Fam needs a file: VAE." }],
};
const overview = { families: [family], sets: [], formats: [], free_bytes: 10_000, recommended_set: null } as unknown as Overview;

const card = (unavailable: ModelCard["unavailable"]): ModelCard => ({
  id: "m1", name: "M1", engine: "e", engine_name: "E", family: "fam", place: "local", unavailable, components: [], params: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
});
const notInstalled = card({ code: "not_installed", detail: "" });
const fixes: Fixes = { openPanel: () => undefined, openModels: () => undefined, focusPrompt: () => undefined, useSize: () => undefined, pickStart: () => undefined };
const state = (model: ModelCard, mode: LaunchState["mode"] = null): LaunchState => ({
  mode, variation: "slight", model, prompt: "a lake", plan: { state: "ok", fit: "fits", seconds: 1, otherStart: false, width: 1024, height: 1024, problems: [] }, sides: { left: 0, right: 0, top: 0, bottom: 0 },
  hasStart: true, sections: problemsOf(model, [section]),
});

beforeEach(() => { useFamilies.setState({ overview, phase: "ready", quants: {}, asking: null, cards: [], components: [] }); });

describe("a model that is not installed because a required part is missing", () => {
  it("is stopped by the problem that names the slot, with its one-click fix, not by the generic one", () => {
    const found = launchProblems(state(notInstalled), fixes);
    expect(found.map((one) => one.id)).toEqual(["parts.vae"]);
    expect(found[0].words).toMatchObject({ key: "create.parts.problem", values: { text: "Fam needs a file: VAE." } });
    found[0].fix?.run();
    expect(useFamilies.getState().asking).toMatchObject({ ask: { family: "fam", only: ["vae"] }, bytes: 300 });
  });

  it("keeps the generic problem where the form's sections are not asked", () => {
    expect(launchProblems(state(notInstalled, "upscale"), fixes).map((one) => one.id)).toEqual(["model-unavailable"]);
  });

  it("keeps the generic problem when the family names no slot", () => {
    useFamilies.setState({ overview: { ...overview, families: [{ ...family, blocking: [] }] } as Overview });
    expect(launchProblems(state(notInstalled), fixes).map((one) => one.id)).toEqual(["model-unavailable"]);
  });

  it("leaves a model that cannot run for another reason to the launch's own problem", () => {
    const broken = card({ code: "engine_library_missing", detail: "" });
    expect(problemsOf(broken, [section])).toEqual([]);
  });

  it("fixes at the program's pick even when the person chose another quantization", () => {
    useFamilies.setState({ quants: { fam: "Q8" } });
    problemsOf(notInstalled, [section])[0].fix?.run();
    expect(useFamilies.getState().asking?.ask).toEqual({ family: "fam", only: ["vae"] });
  });
});

describe("content-checked component candidates", () => {
  const encoder = { ...vae, id: "llm", role: "text_encoder", slot: "llm", name: "Pinned encoder" } as const;
  const local = { ...encoder, id: "local:models/image/match.safetensors", name: "match.safetensors", presence: "installed" } as const;
  const occupied = { ...encoder, presence: "unrecognised" } as const;
  const encoderFamily: FamilyView = {
    ...family,
    files: [main, local],
    slots: [{ slot: "llm", label: "Text encoder", role: "text_encoder", required: true, one_of: null, default: true, encoder: { kind: "qwen3vl", width: 2560 }, choices: [local, occupied, encoder] }],
    missing: [],
    missing_bytes: 0,
    blocking: [],
  };

  it("names the verified file and the known downloadable choice and omits the incompatible occupant", async () => {
    const slot = { ...encoderFamily.slots[0], choices: [local, { ...occupied, id: "bad", name: "wrong.safetensors" }, encoder] };
    useFamilies.setState({ overview: { ...overview, families: [{ ...encoderFamily, slots: [slot] }] } });
    const i18n = createInstance();
    await i18n.init({ resources: { en: { translation: en } }, lng: "en", fallbackLng: false });
    const host = document.createElement("div");
    const root = createRoot(host);
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prior = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      act(() => root.render(createElement(I18nextProvider, { i18n }, createElement(Body, { model: card(null) }))));
      expect(host.textContent).toContain(local.name);
      expect(host.textContent).toContain(encoder.name);
      expect(host.textContent).not.toContain("wrong.safetensors");
    } finally {
      act(() => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = prior;
    }
  });

  it("names an occupied incompatible slot, blocks Create and offers no write over the file", () => {
    const needs = "Fam needs a file: Text encoder.";
    const blocked = { ...encoderFamily, files: [main, occupied], blocking: [{ slot: "llm", text: needs }] };
    useFamilies.setState({ overview: { ...overview, families: [blocked] } });
    expect(launchProblems(state(notInstalled), fixes)).toEqual([expect.objectContaining({ id: "parts.llm", words: { key: "create.parts.problem", values: { text: needs } } })]);
    expect(problemsOf(notInstalled, [section])[0].fix).toBeUndefined();
    expect(section.summary?.(notInstalled)).toEqual({ key: "create.parts.summaryMissing", values: { done: 1, count: 2 } });
  });
});
