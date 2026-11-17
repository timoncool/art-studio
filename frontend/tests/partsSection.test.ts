import { beforeEach, describe, expect, it } from "vitest";
import type { ModelCard } from "../src/lib/art";
import type { FamilyView, Overview, PartFile } from "../src/lib/families";
import { launchProblems, type Fixes, type LaunchState } from "../src/components/create/launch";
import { problemsOf } from "../src/components/create/sections";
import { section } from "../src/components/create/sections/parts";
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
