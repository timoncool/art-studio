import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import i18n from "../src/lib/i18n";
import type { ArtJobEvent, ModelCard, ParamSpec, Recipe } from "../src/lib/art";
import type { GridOrder, GridView } from "../src/lib/grids";
import { formRecipe, useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { useGrids } from "../src/components/create/grid/gridsStore";
import { useVariants } from "../src/components/create/prompt/variantsStore";
import { gridCellsNow } from "../src/components/create/sections/grid/fields";
import { useGrid } from "../src/components/create/sections/grid/store";
import { AdvancedRow, SeedRow } from "../src/components/create/form/Rows";
import { UndoNote } from "../src/components/create/form/Presets";
import SizeMenu from "../src/components/create/form/SizeMenu";
import {
  applyPreset, chooseAspect, chooseFamilySize, chooseQuality, chooseSeedMode, fixSize, followAllDefault, followDefault, followLaunches, makeAllDefault, makeDefault, resetSettings, resetSize,
  lockShownSeed, savePreset, setField, setLoop, stepCount, swapSides, takeSeed, toggleSizeLock,
} from "../src/components/create/form/actions";
import { examplesOf, MAX_EXAMPLES, useModelPick, viewOf } from "../src/components/create/modelPick";
import { formFrom, presetOf, useKept, withPreset } from "../src/components/create/form/kept";
import { fitting, SAMPLERS, SCHEDULERS } from "../src/components/create/form/sampling";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import { MAX_SEED, modeOf, nextSeeds, recentSeeds, seedAfter, seedPlus, SEED_SPACE, seedTyped } from "../src/components/create/form/seed";
import {
  changedFields, dropDefault, fieldsOf, guidanceWord, isChanged, isTuned, keepDefault, NO_SETTINGS, QUALITIES, qualityNow, qualityOf, qualitySteps, settingsFrom, settingsPart, typedNumber, valueOf, withField,
} from "../src/components/create/form/settings";
import {
  accepts, budgetsFor, canonicalSizes, choiceOf, familySizePresets, MAX_OWN_ASPECTS, megapixels, nearest, ratioOf, reduced, reproportioned, size2k, sizeAt, sizeNow, smallSizes, swapped, typedSide, withOwnAspect, type OwnAspect,
} from "../src/components/create/form/size";

const card = (id: string, change: Partial<ModelCard> = {}): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: 7, sampler: "euler", scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
  params: [{ key: "detail", kind: "int", min: 1, max: 6, step: 1, default: 4, choices: [] }],
  ...change,
});
const model = card("m");
const small = card("small", { size: { min_side: 256, max_side: 1536, multiple: 64, max_pixels: 1024 * 1024 } });
const plain = card("plain", { defaults: { width: 1024, height: 1024, steps: 8, guidance: null, sampler: null, scheduler: null }, params: [] });
const defaultsKey = "art-studio:model-defaults";

describe("the manifest-driven Advanced form", () => {
  const rect = { x: 0, y: 0, w: 1, h: 1 };
  const specs: ParamSpec[] = [
    { ...model.params[0], key: "advanced", kind: "bool", default: false },
    { ...model.params[0], key: "effects", kind: "multi_select", choices: ["soft", "bright"], default: ["soft"], visible_if: { key: "advanced", equals: true } },
    { ...model.params[0], key: "ink", kind: "color", default: "#123456", enabled_if: { key: "advanced", equals: true } },
    { ...model.params[0], key: "palette", kind: "palette", default: [{ color: "#abcdef", weight: 0.5 }] },
    { ...model.params[0], key: "frame", kind: "rectangle", default: rect },
    { ...model.params[0], key: "areas", kind: "area", default: [rect] },
  ];
  const fixture = card("typed", { params: specs });

  it("draws typed controls, ignores a hidden draft in the renderer, and updates when the controller changes", () => {
    const previous = useCreate.getState();
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    document.body.append(host);
    try {
      useCreate.setState({ models: [fixture], modelId: fixture.id, raw: { effects: ["bright"] } });
      act(() => root.render(createElement(AdvancedRow, { model: fixture })));
      act(() => host.querySelector<HTMLButtonElement>(".cr-layer")!.click());
      expect(host.querySelector('select[aria-label="effects"]')).toBeNull();
      expect(host.querySelector('fieldset[disabled] input[aria-label="ink"]')).not.toBeNull();
      expect(formRecipe(useCreate.getState(), fixture).raw).toBeUndefined();
      expect(host.querySelectorAll('input[type="color"]')).toHaveLength(2);
      expect(host.querySelectorAll('input[type="number"]')).toHaveLength(9);
      act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      expect(host.querySelector('fieldset[disabled]')).toBeNull();
      const multi = host.querySelector<HTMLSelectElement>('select[aria-label="effects"]')!;
      expect(multi.multiple).toBe(true);
      expect(Array.from(multi.selectedOptions, (option) => option.value)).toEqual(["bright"]);
      expect(formRecipe(useCreate.getState(), fixture).raw).toEqual({ advanced: true, effects: ["bright"] });
      act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      expect(useCreate.getState().raw.effects).toEqual(["bright"]);
      expect(formRecipe(useCreate.getState(), fixture).raw).toBeUndefined();
      act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      expect(formRecipe(useCreate.getState(), fixture).raw).toEqual({ advanced: true, effects: ["bright"] });

      act(() => useCreate.setState({ raw: { advanced: true, palette: "legacy text", areas: [null] } }));
      const errors = [...host.querySelectorAll('[role="alert"]')];
      expect(errors.map((error) => error.closest(".cr-field")?.querySelector(".cr-label")?.textContent)).toEqual(["palette", "areas"]);
      for (const error of errors) {
        act(() => error.parentElement!.querySelector<HTMLButtonElement>("button.cr-chip")!.click());
      }
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(formRecipe(useCreate.getState(), fixture).raw).toEqual({ advanced: true });

      act(() => root.render(createElement(AdvancedRow, { model: plain })));
      expect(host.childElementCount).toBe(0);
    } finally {
      act(() => root.unmount());
      host.remove();
      useCreate.setState(previous);
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  });
});

describe("size", () => {
  it("reads a proportion and refuses what is not one", () => {
    expect(ratioOf("16:9")).toEqual([16, 9]);
    expect(ratioOf(" 2.39 : 1 ")).toEqual([2.39, 1]);
    for (const bad of ["", "16", "16:0", "a:b", "1:2:3", "-1:2"]) expect(ratioOf(bad), bad).toBeNull();
    expect(swapped("16:9")).toBe("9:16");
    expect(reduced({ width: 1920, height: 1080 })).toBe("16:9");
  });

  it("corrects a size as the service does: on the grid, within the sides and the pixels", () => {
    const unusual = { ...model.size, min_side: 270, max_side: 1023, multiple: 32 };
    expect(smallSizes(unusual, "1:1").map(item => item.width)).toEqual([288, 384, 512]);
    expect(smallSizes(unusual, "16:9")[0]).toEqual({ width: 512, height: 288 });
    expect(nearest(unusual, { width: 10, height: 1800 })).toEqual({ width: 288, height: 992 });
    expect(nearest(model.size, { width: 1024, height: 1024 })).toEqual({ width: 1024, height: 1024 });
    expect(nearest(model.size, { width: 1921, height: 1081 })).toEqual({ width: 1920, height: 1088 });
    for (const size of [{ width: 1000, height: 700 }, { width: 5000, height: 3000 }, { width: 10, height: 10 }, { width: 4000, height: 2000 }]) {
      for (const rule of [model.size, small.size]) expect(accepts(rule, nearest(rule, size)), `${size.width}x${size.height}`).toBe(true);
    }
    const wide = nearest(small.size, { width: 4000, height: 2000 });
    expect(wide.width).toBeGreaterThan(wide.height);
  });

  it("keeps the number of pixels when the proportion changes", () => {
    expect(sizeAt(model, "1:1", null)).toEqual({ width: 1024, height: 1024 });
    expect(sizeAt(model, "16:9", null)).toEqual({ width: 1360, height: 768 });
    expect(sizeAt(model, "9:16", null)).toEqual({ width: 768, height: 1360 });
    expect(sizeAt(model, "21:9", 2)).toEqual({ width: 2048, height: 944 });
    for (const aspect of ["4:3", "3:2", "16:9", "2:3"]) {
      for (const budget of [null, 0.5, 2]) {
        const size = sizeAt(model, aspect, budget);
        expect(accepts(model.size, size)).toBe(true);
        expect(Math.abs(megapixels(size) - (budget ?? 1)) / (budget ?? 1), `${aspect} ${budget}`).toBeLessThan(0.06);
      }
    }
  });

  it("keeps the pixels of an exact size too", () => {
    const exact = { aspect: "16:9", budget: null, exactSize: { width: 1280, height: 720 } };
    expect(reproportioned(model, exact, "1:1")).toEqual({ aspect: "1:1", budget: null, exactSize: { width: 960, height: 960 } });
    expect(reproportioned(model, { aspect: "1:1", budget: 2, exactSize: null }, "3:2")).toEqual({ aspect: "3:2", budget: 2, exactSize: null });
    expect(sizeNow(model, exact)).toEqual({ width: 1280, height: 720 });
  });

  it("rounds to the model's multiple and stays within its limits", () => {
    const size = sizeAt(small, "16:9", null);
    expect(size.width % 64).toBe(0);
    expect(size.height % 64).toBe(0);
    expect(size.width * size.height).toBeLessThanOrEqual(small.size.max_pixels);
    expect(sizeAt(small, "1:1", 4)).toEqual({ width: 1024, height: 1024 });
    expect(budgetsFor(model)).toEqual([0.5, 1, 1.5, 2, 4]);
    expect(budgetsFor(small)).toEqual([0.5, 1]);
  });

  it("offers 2K only to a model whose rule holds a 2048 side", () => {
    expect(size2k(model.size, "16:9")).toEqual({ width: 2048, height: 1152 });
    expect(size2k(model.size, "9:16")).toEqual({ width: 1152, height: 2048 });
    expect(size2k(model.size, "1:1")).toEqual({ width: 2048, height: 2048 });
    expect(size2k(small.size, "16:9")).toBeNull();
    expect(size2k(card("x", { size: { min_side: 256, max_side: 4096, multiple: 16, max_pixels: 1024 * 1024 } }).size, "1:1")).toBeNull();
    expect(sizeAt(model, "16:9", "2k")).toEqual({ width: 2048, height: 1152 });
    expect(accepts(small.size, sizeAt(small, "16:9", "2k"))).toBe(true);
  });

  it("moves the other side with a typed one while the proportion is locked", () => {
    expect(typedSide(model.size, { width: 1024, height: 1024 }, "width", 1536, true)).toEqual({ width: 1536, height: 1536 });
    expect(typedSide(model.size, { width: 1360, height: 768 }, "width", 1024, true)).toEqual({ width: 1024, height: 576 });
    expect(typedSide(model.size, { width: 1360, height: 768 }, "height", 1000, false)).toEqual({ width: 1360, height: 1000 });
  });

  it("keeps the published order and exact sizes of each family's presets", () => {
    const pairsFor = (family: string) => familySizePresets(card("catalogued", { family }))
      .map(({ size }) => [size.width, size.height]);
    expect(pairsFor("krea2-turbo")).toEqual([[1024, 1024], [832, 1216], [1216, 832], [2048, 2048]]);
    expect(pairsFor("flux3-klein")).toEqual([[1024, 1024], [1184, 880], [880, 1184], [1248, 832], [832, 1248], [1360, 768], [768, 1360]]);
    expect(familySizePresets({ ...small, family: "krea2-turbo" }).some(({ size }) => size.width === 2048)).toBe(false);
  });

  it("falls back to the default and computed aspects for an unknown family", () => {
    expect(familySizePresets(model)).toEqual([]);
    const sizes = canonicalSizes(model);
    expect(sizes[0]).toEqual({ aspect: "1:1", size: { width: 1024, height: 1024 } });
    expect(sizes.map((one) => one.aspect)).toEqual(["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"]);
    expect(canonicalSizes(card("wide", { defaults: { ...model.defaults, width: 1360, height: 768 } }))[0].aspect).toBe("85:48");
    expect(choiceOf(model, { width: 1360, height: 768 })).toEqual({ aspect: "16:9", budget: null });
    expect(choiceOf(model, { width: 2048, height: 1152 })).toEqual({ aspect: "16:9", budget: "2k" });
    expect(choiceOf(model, { width: 1000, height: 1000 })).toBeNull();
    const own: OwnAspect[] = [{ name: "Cinema", ratio: "21:9" }];
    expect(choiceOf(model, sizeAt(model, "21:9", null), own)).toEqual({ aspect: "21:9", budget: null });
  });

  it("keeps up to fifty named proportions and says why one cannot be added", () => {
    expect(withOwnAspect([], "Cinema", "21:9")).toEqual({ list: [{ name: "Cinema", ratio: "21:9" }] });
    expect(withOwnAspect([], " ", "21:9")).toEqual({ problem: "name" });
    expect(withOwnAspect([], "Cinema", "wide")).toEqual({ problem: "ratio" });
    expect(withOwnAspect([], "Square", "1:1")).toEqual({ problem: "taken" });
    expect(withOwnAspect([{ name: "Cinema", ratio: "21:9" }], "Cinema", "5:2")).toEqual({ problem: "taken" });
    const full = Array.from({ length: MAX_OWN_ASPECTS }, (_, at) => ({ name: `n${at}`, ratio: `${at + 100}:7` }));
    expect(withOwnAspect(full, "One more", "5:2")).toEqual({ problem: "limit" });
  });
});

describe("seed", () => {
  it("renders all 16 seeds in order, keeps the forecast on refusal, and shows no numbers in random mode", () => {
    const previous = useCreate.getState();
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    document.body.append(host);
    try {
      const seed = String(MAX_SEED);
      const tooLarge = String(MAX_SEED + 1);
      const seeds = [MAX_SEED, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].join(", ");
      const forecast = i18n.t("create.form.seedNext", { seeds });
      useCreate.setState({ seed, seedMode: "up", count: 16, tasks: [] });
      act(() => root.render(createElement(SeedRow, { onResize: vi.fn() })));
      const row = host.querySelector<HTMLButtonElement>(".cr-layer")!;
      expect(host.querySelector(".cr-section")).toBeNull();
      act(() => row.click());
      const notes = () => Array.from(host.querySelectorAll(".cr-note"), (note) => note.textContent);
      expect(notes()).toEqual([forecast]);

      const input = host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
      const summary = row.textContent;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, tooLarge);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const warning = i18n.t("create.form.seedTooLarge", { seed: tooLarge, max: MAX_SEED });
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(warning);
      expect(input.value).toBe(seed);
      expect(row.textContent).toBe(summary);
      expect(notes()).toEqual([warning, forecast]);

      const random = host.querySelector<HTMLButtonElement>(".cr-seg button")!;
      expect(random.getAttribute("aria-label")).toBe(i18n.t("create.form.seedMode.random"));
      act(() => random.click());
      expect(input.value).toBe("");
      expect(notes()).toEqual([i18n.t("create.form.seedNextNew")]);
    } finally {
      act(() => root.unmount());
      host.remove();
      useCreate.setState(previous);
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  });

  it("shows the seeds of the next batch as the service gives them", () => {
    expect(nextSeeds("locked", "7", 3)).toEqual([7, 7, 7]);
    expect(nextSeeds("up", "7", 2)).toEqual([7, 8]);
    expect(nextSeeds("random", "", 3)).toBeNull();
    expect(nextSeeds("locked", "", 3)).toBeNull();
    expect(nextSeeds("up", String(SEED_SPACE - 1), 2)).toEqual([SEED_SPACE - 1, 0]);
  });

  it("counts seeds past the end of the seed space exactly, as the service's whole numbers do", () => {
    const service = (first: bigint, index: bigint) => Number((first % BigInt(SEED_SPACE) + index) % BigInt(SEED_SPACE));
    expect(nextSeeds("up", String(MAX_SEED), 4)).toEqual([MAX_SEED, 0, 1, 2]);
    expect(nextSeeds("up", String(MAX_SEED - 1), 5)).toEqual([MAX_SEED - 1, MAX_SEED, 0, 1, 2]);
    for (const first of [0, 1, 7, MAX_SEED - 5, MAX_SEED - 1, MAX_SEED]) {
      expect(nextSeeds("up", String(first), 16), String(first)).toEqual(Array.from({ length: 16 }, (_, index) => service(BigInt(first), BigInt(index))));
    }
    expect(seedAfter("up", String(MAX_SEED), 2)).toBe("1");
    expect(seedAfter("up", String(MAX_SEED), 1)).toBe("0");
    expect(seedAfter("up", String(MAX_SEED - 1), 16)).toBe("14");
    expect(seedAfter("up", String(MAX_SEED - 3), 3)).toBe(String(MAX_SEED));
    expect(seedAfter("down", "0", 1)).toBe(String(MAX_SEED));
    expect(seedAfter("down", "1", 3)).toBe(String(MAX_SEED - 1));
    expect(seedAfter("down", "3", 3)).toBe("0");
    expect(seedAfter("down", String(MAX_SEED), 16)).toBe(String(MAX_SEED - 16));
    expect(seedPlus(5, 0)).toBe(5);
    expect(seedPlus(MAX_SEED, -MAX_SEED)).toBe(0);
  });

  it("does not repeat a seed of the last batch when the walk passes the end of the seed space", () => {
    const first = String(MAX_SEED);
    const batch = nextSeeds("up", first, 2);
    const after = nextSeeds("up", seedAfter("up", first, 2), 2);
    expect(batch).toEqual([MAX_SEED, 0]);
    expect(after).toEqual([1, 2]);
  });

  it("walks the seed after a batch in the up and down modes only", () => {
    expect(seedAfter("up", "7", 4)).toBe("11");
    expect(seedAfter("down", "7", 4)).toBe("3");
    expect(seedAfter("down", "2", 4)).toBe(String(SEED_SPACE - 2));
    expect(seedAfter("locked", "7", 4)).toBe("7");
    expect(seedAfter("random", "", 4)).toBe("");
  });

  it("treats an empty seed as random and a seed without a walk as locked", () => {
    expect(modeOf("up", "")).toBe("random");
    expect(modeOf("random", "5")).toBe("locked");
    expect(modeOf("down", "5")).toBe("down");
  });

  it("lists the seeds of the newest pictures once each", () => {
    const tasks = [{ units: [{ seed: 5, work: "a" }, { seed: 6, work: null }] }, { units: [{ seed: 5, work: "b" }, { seed: 9, work: "c" }] }];
    expect(recentSeeds(tasks)).toEqual([{ seed: 5, work: "a" }, { seed: 9, work: "c" }]);
    expect(recentSeeds(tasks, 1)).toEqual([{ seed: 5, work: "a" }]);
  });
});

describe("settings against the defaults", () => {
  it("sends nothing while the form follows the model", () => {
    expect(settingsPart(NO_SETTINGS, model, undefined)).toEqual({});
    expect(settingsPart({ ...NO_SETTINGS, steps: "20", guidance: "7", sampler: "euler" }, model, undefined)).toEqual({});
    expect(changedFields(NO_SETTINGS, model, undefined)).toEqual([]);
  });

  it("sends only what differs from the model's own", () => {
    const typed = withField(withField({ ...NO_SETTINGS, steps: "30", guidance: "4,5", scheduler: "karras" }, "raw.detail", 6), "sampler", "heun");
    expect(settingsPart(typed, model, undefined)).toEqual({ steps: 30, guidance: 4.5, sampler: "heun", scheduler: "karras", raw: { detail: 6 } });
    expect(changedFields(typed, model, undefined)).toEqual(["steps", "guidance", "sampler", "scheduler", "raw.detail"]);
    expect(settingsPart(withField(NO_SETTINGS, "raw.detail", 4), model, undefined)).toEqual({});
  });

  it("gives a model only the fields it has", () => {
    expect(fieldsOf(plain)).toEqual(["steps"]);
    expect(fieldsOf(model)).toEqual(["steps", "guidance", "sampler", "scheduler", "raw.detail"]);
    const typed = { ...NO_SETTINGS, guidance: "5", sampler: "heun", raw: { detail: 6 } };
    expect(settingsPart(typed, plain, undefined)).toEqual({});
  });

  it("keeps the person's default as a difference and marks the model tuned", () => {
    expect(keepDefault(undefined, model, "steps", 20)).toEqual({});
    const kept = keepDefault(undefined, model, "steps", 12);
    expect(kept).toEqual({ steps: 12 });
    expect(isTuned(kept)).toBe(true);
    expect(isTuned(keepDefault(kept, model, "steps", 20))).toBe(false);
    expect(isTuned(dropDefault(kept, "steps"))).toBe(false);
    expect(valueOf(NO_SETTINGS, model, kept, "steps")).toBe(12);
    expect(settingsPart(NO_SETTINGS, model, kept)).toEqual({ steps: 12 });
    expect(isChanged({ ...NO_SETTINGS, steps: "12" }, model, kept, "steps")).toBe(false);
    expect(isChanged({ ...NO_SETTINGS, steps: "20" }, model, kept, "steps")).toBe(true);
    expect(settingsPart({ ...NO_SETTINGS, steps: "20" }, model, kept)).toEqual({});
  });

  it("reads the settings of a past recipe back as differences", () => {
    expect(settingsFrom({ model: "m", steps: 30, sampler: "euler", raw: { detail: 2 } }, model, undefined)).toEqual({ ...NO_SETTINGS, steps: "30", raw: { detail: 2 } });
    expect(settingsFrom({ model: "m" }, model, { steps: 12 })).toEqual({ ...NO_SETTINGS, steps: "20" });
    expect(settingsFrom({ model: "m", steps: 12 }, model, { steps: 12 })).toEqual(NO_SETTINGS);
  });

  it("has three quality presets with the steps and the size inside", () => {
    expect(qualityOf(model, undefined, "fast")).toEqual({ steps: "10", budget: 0.5 });
    expect(qualityOf(model, undefined, "balanced")).toEqual({ steps: "", budget: null });
    expect(qualityOf(model, undefined, "quality")).toEqual({ steps: "30", budget: 1.5 });
    expect(qualityOf(small, undefined, "quality").budget).toBe(1);
    expect(qualityNow(model, undefined, "", null, false)).toBe("balanced");
    expect(qualityNow(model, undefined, "20", null, false)).toBe("balanced");
    expect(qualityNow(model, undefined, "10", 0.5, false)).toBe("fast");
    expect(qualityNow(model, undefined, "30", 1.5, false)).toBe("quality");
    expect(qualityNow(model, undefined, "25", null, false)).toBeNull();
    expect(qualityNow(model, undefined, "", null, true)).toBeNull();
  });

  it("counts the quality presets from the person's default, so the numbers shown are the ones sent", () => {
    const kept = { steps: 6 };
    expect(QUALITIES.map((quality) => qualitySteps(model, kept, quality))).toEqual([3, 6, 9]);
    expect(QUALITIES.map((quality) => qualitySteps(model, undefined, quality))).toEqual([10, 20, 30]);
    expect(qualityOf(model, kept, "balanced")).toEqual({ steps: "", budget: null });
    expect(qualityNow(model, kept, "", null, false)).toBe("balanced");
    expect(qualityNow(model, kept, "6", null, false)).toBe("balanced");
    expect(qualityNow(model, kept, "20", null, false)).toBeNull();
    expect(qualityNow(model, kept, "3", 0.5, false)).toBe("fast");
    expect(qualityNow(model, kept, "10", 0.5, false)).toBeNull();
    for (const quality of QUALITIES) {
      const preset = qualityOf(model, kept, quality);
      expect(settingsPart({ ...NO_SETTINGS, steps: preset.steps }, model, kept).steps, quality).toBe(qualitySteps(model, kept, quality));
    }
  });

  it("reads a typed or pasted seed whole, and refuses one the service would count round instead of cutting it", () => {
    expect(seedTyped("4821937465019283")).toEqual({ seed: "4821937465019283" });
    expect(seedTyped(" 48 219-37 ")).toEqual({ seed: "4821937" });
    expect(seedTyped("007")).toEqual({ seed: "7" });
    expect(seedTyped("0")).toEqual({ seed: "0" });
    expect(seedTyped("")).toEqual({ seed: "" });
    expect(seedTyped("abc")).toEqual({ seed: "" });
    expect(seedTyped(String(MAX_SEED))).toEqual({ seed: "9007199254740991" });
    expect(seedTyped("9007199254740992")).toEqual({ refused: "9007199254740992" });
    expect(seedTyped("9007199254740993")).toEqual({ refused: "9007199254740993" });
    expect(seedTyped("48219374650192831")).toEqual({ refused: "48219374650192831" });
    expect(modeOf("locked", "9007199254740993")).toBe("random");
    expect(nextSeeds("locked", "4821937465019283", 2)).toEqual([4821937465019283, 4821937465019283]);
  });

  it("names a prompt adherence value by the nearest point of the scale", () => {
    expect([3, 7, 10, 14, 20].map(guidanceWord)).toEqual(["low", "normal", "strict", "veryStrict", "hard"]);
    expect(guidanceWord(1)).toBe("low");
    expect(guidanceWord(8)).toBe("normal");
    expect(guidanceWord(18)).toBe("hard");
  });
});

describe("samplers and schedules by prediction type", () => {
  it("leaves out what does not suit the type and keeps the engine's order", () => {
    const flow = fitting(SAMPLERS, "flow");
    expect(flow).toContain("euler");
    expect(flow).not.toContain("euler_a");
    expect(flow).not.toContain("dpm++2s_a");
    expect(flow.indexOf("euler")).toBeLessThan(flow.indexOf("heun"));
    expect(fitting(SAMPLERS, "eps")).toContain("euler_a");
    expect(fitting(SCHEDULERS, "flow")).not.toContain("karras");
    expect(fitting(SCHEDULERS, "v")).toContain("karras");
    expect(fitting(SCHEDULERS, "eps")).not.toContain("flux2");
  });

  it("keeps the model's own and the chosen name whatever the type, and gives the whole list to a model that names no type", () => {
    expect(fitting(SAMPLERS, "flow", ["euler_a", null])).toContain("euler_a");
    expect(fitting(SCHEDULERS, "eps", ["ltx2"])).toContain("ltx2");
    expect(fitting(SAMPLERS, undefined)).toHaveLength(SAMPLERS.length);
    expect(new Set(SAMPLERS.map((one) => one.name)).size).toBe(SAMPLERS.length);
    for (const one of [...SAMPLERS, ...SCHEDULERS]) expect(one.name).toMatch(/^[a-z0-9_+]+$/);
  });
});

const unit = (status: UnitView["status"], seed = 7, work: string | null = null): UnitView => ({
  jobId: null, index: 0, seed, status, position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0, work, size: { width: 1024, height: 1024 }, error: null, refusal: {},
});
const task = (id: string, units: UnitView[]): TaskView => ({ id, prompt: "p", model: "m", operation: "create", units });
const form = () => {
  const { modelId, prompt, aspect, budget, exactSize, count, steps, guidance, sampler, scheduler, raw, seed, seedMode } = useCreate.getState();
  return { modelId, prompt, aspect, budget, exactSize, count, steps, guidance, sampler, scheduler, raw, seed, seedMode };
};

function mockLoopService() {
  const orders: (Recipe & { count: number; first?: boolean })[] = [];
  const streams = new Map<string, JobStream>();
  class JobStream {
    onmessage!: (message: { data: string }) => void;
    readonly path: string;

    constructor(url: string) {
      this.path = new URL(url, location.href).pathname;
      streams.set(this.path, this);
    }

    close() {
      streams.delete(this.path);
    }
  }
  const emit = (jobId: string, event: ArtJobEvent) => {
    const stream = streams.get(`/jobs/${jobId}/events`);
    if (!stream) throw new Error(`No event stream for ${jobId}`);
    stream.onmessage({ data: JSON.stringify(event) });
  };
  const waitForJob = (jobId: string) =>
    vi.waitFor(() => expect(streams.has(`/jobs/${jobId}/events`)).toBe(true));
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url, location.href).pathname;
    if (path !== "/tasks" || init.method !== "POST") throw new Error(`Unexpected service request: ${init.method} ${path}`);
    const order: (typeof orders)[number] = JSON.parse(String(init.body));
    const id = `task-${orders.push(order)}`;
    return Response.json({
      id, recipe: order,
      units: Array.from({ length: order.count }, (_, index) => ({ index, job_id: `${id}-${index}`, seed: 7 + index })),
    });
  });
  vi.stubGlobal("EventSource", JobStream);
  vi.stubGlobal("fetch", fetch);
  return { orders, fetch, emit, waitForJob };
}

const firstPicture = { type: "done", result: { work: "first-picture", seed: 7, width: 1024, height: 1024 } } satisfies ArtJobEvent;

describe("the form in the store", () => {
  beforeEach(() => {
    localStorage.removeItem(defaultsKey);
    useCreate.setState({
      models: [model, small, plain], modelId: "m", prompt: "a cat", negative: "", aspect: "1:1", budget: null, exactSize: null, count: 1,
      steps: "", guidance: "", sampler: "", scheduler: "", raw: {}, seed: "", seedMode: "random", loop: false, tasks: [], submitting: false, submitError: null, mode: null, panelOpen: false,
      press: useCreate.getInitialState().press,
    });
    useKept.setState({ defaults: {}, presets: [], aspects: [], undo: null, notice: null });
  });
  afterEach(() => localStorage.removeItem(defaultsKey));

  it("builds the recipe from the size choice and the differences of the settings", () => {
    chooseAspect("16:9");
    setField("steps", 30);
    setField("raw.detail", 6);
    expect(formRecipe(useCreate.getState(), model)).toEqual({ model: "m", prompt: "a cat", negative: undefined, width: 1360, height: 768, count: 1, seed: undefined, steps: 30, raw: { detail: 6 } });
    useKept.getState().keepDefault(model, "guidance", 4);
    expect(formRecipe(useCreate.getState(), model).guidance).toBe(4);
  });

  it("sends a selected family preset exactly and keeps the current lock and swap behavior", () => {
    const krea = card("krea", { family: "krea2-turbo" });
    const [, portrait] = familySizePresets(krea);
    useCreate.setState({ models: [krea], modelId: krea.id, sizeLock: true });
    chooseFamilySize(portrait.aspect, portrait.size);
    expect(formRecipe(useCreate.getState(), krea)).toMatchObject({ width: 832, height: 1216 });
    swapSides();
    expect(formRecipe(useCreate.getState(), krea)).toMatchObject({ width: 1216, height: 832 });
    chooseFamilySize("1:1", { width: 4097, height: 4097 });
    expect(formRecipe(useCreate.getState(), krea)).toMatchObject({ width: 1216, height: 832 });
    expect(useCreate.getState().sizeLock).toBe(true);
  });

  it.each([
    ...[{ key: "Enter", label: "Enter" }, { key: " ", label: "Space" }].map(({ key, label }) => ({
      name: `0.5 MP with ${label}, a hovered neighbor, and a return from mouse to keyboard`,
      fixture: card("wide", { defaults: { ...model.defaults, width: 1024, height: 576 } }),
      budget: 0.5, exactSize: null, draftWidth: undefined, from: "1:1", to: "16:9", width: 960, height: 544, key,
    })),
    {
      name: "960 × 640 with a mouse-focused proportion",
      fixture: model, budget: null, exactSize: { width: 960, height: 640 }, draftWidth: undefined,
      from: "3:2", to: "16:9", width: 1040, height: 592, key: undefined,
    },
    {
      name: "960 × 640 with a pending width of 1280",
      fixture: model, budget: null, exactSize: { width: 960, height: 640 }, draftWidth: 1280,
      from: "3:2", to: "16:9", width: 1200, height: 672, key: undefined,
    },
    {
      name: "2K with an unsupported target proportion",
      fixture: card("limited", { size: { ...model.size, max_pixels: 2048 * 1152 } }),
      budget: "2k" as const, exactSize: null, draftWidth: undefined, from: "16:9", to: "1:1", width: 1024, height: 1024, key: undefined,
    },
  ])("shows the pixels the aspect button applies from $name", ({ fixture, budget, exactSize, draftWidth, from, to, width, height, key }) => {
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    document.body.append(host);
    try {
      useCreate.setState({ models: [fixture], modelId: fixture.id, aspect: from, budget, exactSize, sizeLock: false });
      act(() => root.render(createElement(SizeMenu, { model: fixture })));
      const buttons = [...host.querySelectorAll<HTMLButtonElement>(".cr-aspect-grid button[aria-labelledby]")];
      const button = buttons.find((option) => option.querySelector("b")?.textContent === to)!;
      const inputs = [...host.querySelectorAll<HTMLInputElement>(".cr-exact input")];
      const [widthInput] = inputs;
      const hint = `${width} × ${height}`;
      const visiblePreviews = () => [...host.querySelectorAll(".cr-aspect-grid button span[aria-hidden='false']:not(.invisible)")];
      const label = document.getElementById(button.getAttribute("aria-labelledby")!)!;
      const name = label.textContent;
      const preview = label.nextElementSibling!;
      const matches = button.matches.bind(button);
      vi.spyOn(button, "matches").mockImplementation((selector) => selector === ":focus-visible" ? key !== undefined : matches(selector));
      const press = (activationKey: string) => {
        const event = new KeyboardEvent("keydown", { key: activationKey, bubbles: true, cancelable: true });
        act(() => { button.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(false);
      };

      if (draftWidth !== undefined) {
        act(() => {
          widthInput.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(widthInput, String(draftWidth));
          widthInput.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }

      expect(visiblePreviews()).toHaveLength(0);
      expect(button.textContent).toContain(hint);
      for (const option of buttons) {
        const optionLabel = document.getElementById(option.getAttribute("aria-labelledby")!)!;
        expect(optionLabel.textContent).not.toContain("×");
        expect(optionLabel.nextElementSibling?.getAttribute("aria-hidden")).toBe("true");
        expect(option.hasAttribute("aria-describedby")).toBe(false);
      }
      const neighbor = buttons.find((option) => option.querySelector("b")?.textContent === "1:1")!;
      if (key !== undefined) {
        act(() => { neighbor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
        expect(visiblePreviews().map((item) => item.textContent)).toEqual(["720 × 720"]);
        expect(visiblePreviews()[0].closest("button")).toBe(neighbor);
        act(() => button.focus());
        expect(document.activeElement).toBe(button);
      } else {
        act(() => { button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
      }
      expect(visiblePreviews()).toEqual([preview]);
      expect(preview.textContent).toBe(hint);
      expect(host.querySelectorAll(".cr-aspect-grid button[aria-describedby]")).toHaveLength(1);
      expect(button.getAttribute("aria-describedby")).toBe(preview.id);
      expect(button.getAttribute("aria-labelledby")).toBe(label.id);
      expect(label.textContent).toBe(name);

      if (key !== undefined) {
        press(key);
      } else {
        if (draftWidth !== undefined) {
          expect(document.activeElement).toBe(widthInput);
          expect(useCreate.getState().exactSize).toEqual(exactSize);
        }
        act(() => {
          button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          button.focus();
        });
        if (draftWidth !== undefined) {
          expect(useCreate.getState().exactSize).toEqual({ width: draftWidth, height: 640 });
          expect(visiblePreviews().map((item) => item.textContent)).toEqual([hint]);
        }
      }

      act(() => button.click());
      expect(inputs.map((input) => input.value)).toEqual([String(width), String(height)]);
      expect(formRecipe(useCreate.getState(), fixture)).toMatchObject({ width, height });
      expect(useCreate.getState().budget).toBe(budget === "2k" ? null : budget);
      expect(useKept.getState().notice).toEqual(budget === "2k" ? { key: "create.form.no2kAt", values: { name: to } } : null);

      if (key !== undefined) {
        act(() => {
          neighbor.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: button }));
          button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          button.click();
        });
      }
      expect(visiblePreviews().map((item) => item.textContent)).toEqual([hint]);
      act(() => { button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })); });
      expect(document.activeElement).toBe(button);
      expect(visiblePreviews()).toHaveLength(0);
      expect(button.hasAttribute("aria-describedby")).toBe(false);
      expect(preview.getAttribute("aria-hidden")).toBe("true");
      expect(button.getAttribute("aria-labelledby")).toBe(label.id);
      expect(label.textContent).toBe(name);

      if (key !== undefined) {
        press(key);
        expect(document.activeElement).toBe(button);
        expect(visiblePreviews()).toEqual([preview]);
        expect(preview.textContent).toBe(hint);
        expect(button.getAttribute("aria-describedby")).toBe(preview.id);
        act(() => button.click());
        expect(visiblePreviews().map((item) => item.textContent)).toEqual([hint]);
        expect(formRecipe(useCreate.getState(), fixture)).toMatchObject({ width, height });
      }
    } finally {
      act(() => root.unmount());
      host.remove();
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  });

  it("restores the selected named aspect without a stale hover preview or a recipe change", () => {
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    document.body.append(host);
    try {
      const own = { ratio: "21:9", name: "Wide panorama with a long format name" };
      useKept.setState({ aspects: [own] });
      act(() => root.render(createElement(Fragment, null, createElement(SizeMenu, { model }), createElement(UndoNote))));
      const choose = host.querySelector<HTMLButtonElement>(".cr-own-aspect button[aria-pressed]")!;
      const remove = host.querySelector<HTMLButtonElement>(".cr-own-aspect .cr-own-x")!;
      const label = document.getElementById(choose.getAttribute("aria-labelledby")!)!;
      const preview = label.nextElementSibling!;
      const matches = choose.matches.bind(choose);
      vi.spyOn(choose, "matches").mockImplementation((selector) => selector === ":focus-visible" || matches(selector));

      expect(label.textContent).toBe(`${own.ratio} ${own.name}`);
      expect(remove.getAttribute("aria-label")).toBe(i18n.t("create.form.ownRemove", { name: own.name }));
      expect(choose.hasAttribute("aria-describedby")).toBe(false);
      act(() => choose.focus());
      expect(document.activeElement).toBe(choose);
      expect(choose.getAttribute("aria-describedby")).toBe(preview.id);
      expect(preview.textContent).toBe("1568 × 672");
      act(() => choose.blur());
      expect(choose.hasAttribute("aria-describedby")).toBe(false);
      act(() => { choose.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
      expect(choose.getAttribute("aria-describedby")).toBe(preview.id);
      expect(preview.getAttribute("aria-hidden")).toBe("false");
      act(() => choose.click());
      expect(choose.getAttribute("aria-pressed")).toBe("true");
      expect(useCreate.getState().aspect).toBe(own.ratio);
      const recipe = formRecipe(useCreate.getState(), model);
      expect(recipe).toMatchObject({ width: 1568, height: 672 });

      act(() => remove.focus());
      expect(document.activeElement).toBe(remove);
      expect(choose.getAttribute("aria-describedby")).toBe(preview.id);
      act(() => remove.click());
      expect(host.querySelector(".cr-own-aspect")).toBeNull();
      expect(useKept.getState().aspects).toEqual([]);
      expect(useCreate.getState().aspect).toBe(own.ratio);
      expect(formRecipe(useCreate.getState(), model)).toEqual(recipe);

      act(() => host.querySelector<HTMLButtonElement>(".cr-undo button")!.click());
      expect(useKept.getState().undo).toBeNull();
      expect(useKept.getState().aspects).toEqual([own]);
      const restored = host.querySelector<HTMLButtonElement>(".cr-own-aspect button[aria-pressed='true']")!;
      expect(restored.querySelector("small")?.textContent).toBe(own.name);
      expect(restored.hasAttribute("aria-describedby")).toBe(false);
      expect(restored.querySelector("span.invisible[aria-hidden='true']")?.textContent).toBe("1568 × 672");
      expect(host.querySelector(".cr-aspect-grid button span[aria-hidden='false']:not(.invisible)")).toBeNull();
      expect(useCreate.getState().aspect).toBe(own.ratio);
      expect(formRecipe(useCreate.getState(), model)).toEqual(recipe);
    } finally {
      act(() => root.unmount());
      host.remove();
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
  });

  it("swaps the sides, resets the size three ways and applies a quality preset", () => {
    useCreate.getState().setForm({ aspect: "16:9", exactSize: { width: 1280, height: 720 } });
    swapSides();
    expect(form()).toMatchObject({ aspect: "9:16", exactSize: { width: 720, height: 1280 } });
    resetSize("optimal");
    expect(form()).toMatchObject({ aspect: "9:16", budget: null, exactSize: null });
    useCreate.getState().setForm({ budget: 2 });
    resetSize("square");
    expect(form()).toMatchObject({ aspect: "1:1", budget: null });
    chooseAspect("3:2");
    resetSize("model");
    expect(form()).toMatchObject({ aspect: "1:1", budget: null, exactSize: null });
    chooseQuality("fast");
    expect(form()).toMatchObject({ steps: "10", budget: 0.5 });
  });

  it("resets every setting to the model's defaults and takes the reset back", () => {
    setField("steps", 30);
    setField("sampler", "heun");
    resetSettings();
    expect(form()).toMatchObject({ steps: "", sampler: "" });
    useKept.getState().takeBack();
    expect(form()).toMatchObject({ steps: "30", sampler: "heun" });
    expect(useKept.getState().undo).toBeNull();
  });

  it("resets the size with the settings and gives both back", () => {
    chooseAspect("16:9");
    useCreate.getState().setForm({ budget: 2 });
    setField("steps", 30);
    resetSettings();
    expect(form()).toMatchObject({ steps: "", aspect: "1:1", budget: null, exactSize: null });
    useKept.getState().takeBack();
    expect(form()).toMatchObject({ steps: "30", aspect: "16:9", budget: 2 });
  });

  it("sends a 16-digit seed as it was pasted", () => {
    const got = seedTyped("4821937465019283");
    if ("refused" in got) throw new Error("refused");
    useCreate.getState().setForm({ seed: got.seed, seedMode: "locked" });
    expect(formRecipe(useCreate.getState(), model).seed).toBe(4821937465019283);
  });

  it("makes a field or every changed field the person's default, and follows the model again", () => {
    setField("steps", 6);
    setField("guidance", 9);
    makeDefault("steps");
    expect(useKept.getState().defaults.m).toEqual({ steps: 6 });
    expect(form()).toMatchObject({ steps: "", guidance: "9" });
    expect(formRecipe(useCreate.getState(), model)).toMatchObject({ steps: 6, guidance: 9 });
    makeAllDefault();
    expect(useKept.getState().defaults.m).toEqual({ steps: 6, guidance: 9 });
    expect(form()).toMatchObject({ steps: "", guidance: "" });
    chooseQuality("fast");
    expect(form()).toMatchObject({ steps: "3", budget: 0.5 });
    followDefault("steps");
    expect(useKept.getState().defaults.m).toEqual({ guidance: 9 });
    followAllDefault();
    expect(useKept.getState().defaults.m).toBeUndefined();
  });

  it("saves and resets groups in one write, retaining the old record and drafts on refusal", () => {
    useKept.getState().keepDefault(model, "steps", 12);
    useKept.getState().keepDefault(small, "steps", 14);
    const before = localStorage.getItem(defaultsKey);
    setField("steps", 18);
    setField("guidance", 9);

    const setItem = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    try {
      makeAllDefault();
      expect(write).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(defaultsKey)).toBe(before);
      expect(useKept.getState().defaults.m).toEqual({ steps: 12 });
      expect(useKept.getState().notice?.key).toBe("library.savedViews.writeFailed");
      expect(form()).toMatchObject({ steps: "18", guidance: "9" });

      write.mockClear().mockImplementationOnce(setItem);
      makeAllDefault();
      expect(write).toHaveBeenCalledTimes(1);
      expect(useKept.getState().defaults.m).toEqual({ steps: 18, guidance: 9 });
      expect(useKept.getState().notice).toBeNull();
      expect(form()).toMatchObject({ steps: "", guidance: "" });
      const saved = localStorage.getItem(defaultsKey);
      expect(JSON.parse(saved!)).toEqual({ version: 1, defaults: { m: { steps: 18, guidance: 9 }, small: { steps: 14 } } });

      setField("guidance", 10);
      write.mockClear();
      followAllDefault();
      expect(write).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(defaultsKey)).toBe(saved);
      expect(useKept.getState().defaults.m).toEqual({ steps: 18, guidance: 9 });
      expect(useKept.getState().notice?.key).toBe("library.savedViews.writeFailed");
      expect(form().guidance).toBe("10");

      write.mockClear().mockImplementationOnce(setItem);
      followAllDefault();
      expect(write).toHaveBeenCalledTimes(1);
      expect(JSON.parse(localStorage.getItem(defaultsKey)!)).toEqual({ version: 1, defaults: { small: { steps: 14 } } });
      expect(useKept.getState().defaults.m).toBeUndefined();
      expect(useKept.getState().notice).toBeNull();
      expect(form().guidance).toBe("10");
    } finally {
      write.mockRestore();
    }
  });

  it("locks and unlocks the proportion, and fixes an exact size the model does not take", () => {
    const locked = useCreate.getState().sizeLock;
    toggleSizeLock();
    expect(useCreate.getState().sizeLock).toBe(!locked);
    toggleSizeLock();
    useCreate.getState().setForm({ exactSize: { width: 1000, height: 700 } });
    fixSize();
    expect(useCreate.getState().exactSize).toEqual(nearest(model.size, { width: 1000, height: 700 }));
    const fixed = useCreate.getState().exactSize;
    fixSize();
    expect(useCreate.getState().exactSize).toBe(fixed);
  });

  it("steps the count within its limits and locks the seed of the shown picture only when there is one", () => {
    stepCount(-1);
    expect(useCreate.getState().count).toBe(1);
    stepCount(1);
    stepCount(1);
    expect(useCreate.getState().count).toBe(3);
    expect(lockShownSeed()).toBe(false);
    expect(form()).toMatchObject({ seed: "", seedMode: "random" });
  });

  it("gives a deleted preset back where it stood", () => {
    const made = ["a", "b", "c"].map((name) => presetOf(name, name, { model: "m" }, false, "random"));
    for (const one of made) useKept.getState().savePreset(one);
    useKept.getState().deletePreset("b");
    expect(useKept.getState().presets.map((one) => one.id)).toEqual(["a", "c"]);
    useKept.getState().takeBack();
    expect(useKept.getState().presets.map((one) => one.id)).toEqual(["a", "b", "c"]);
  });

  it("locks a seed, takes a picture's seed and goes back to random", () => {
    chooseSeedMode("locked", 42);
    expect(form()).toMatchObject({ seed: "42", seedMode: "locked" });
    chooseSeedMode("up");
    expect(form()).toMatchObject({ seed: "42", seedMode: "up" });
    takeSeed(9);
    expect(form()).toMatchObject({ seed: "9", seedMode: "up" });
    chooseSeedMode("random");
    expect(form()).toMatchObject({ seed: "", seedMode: "random" });
    takeSeed(9);
    expect(form()).toMatchObject({ seed: "9", seedMode: "locked" });
  });

  it("applies a preset without touching the prompt and takes it back", () => {
    chooseAspect("16:9");
    useCreate.getState().setForm({ budget: 2 });
    setField("steps", 30);
    useCreate.getState().set({ count: 4 });
    chooseSeedMode("locked", 5);
    expect(savePreset("Wide", false)).toBeNull();
    const kept = form();
    useCreate.getState().set({ modelId: "small", prompt: "a dog", count: 1 });
    useCreate.getState().setForm({ aspect: "1:1", seed: "", seedMode: "random" });
    useCreate.setState({ negative: "blur" });
    const changed = form();
    expect(applyPreset(useKept.getState().presets[0])).toBe(true);
    expect(form()).toEqual({ ...kept, prompt: "a dog" });
    expect(useCreate.getState().negative).toBe("blur");
    useKept.getState().takeBack();
    expect(form()).toEqual(changed);
  });

  it("keeps the prompt in a preset only when asked, and refuses a preset whose model is gone", () => {
    expect(savePreset("  ", false)).toBe("name");
    expect(useKept.getState().notice).toEqual({ key: "create.form.presetNeedsName", values: undefined });
    savePreset("With words", true);
    expect(useKept.getState().notice).toBeNull();
    savePreset("Bare", false);
    const [withWords, bare] = useKept.getState().presets;
    expect(withWords.recipe.prompt).toBe("a cat");
    expect(bare.recipe.prompt).toBeUndefined();
    useCreate.getState().set({ prompt: "a dog" });
    applyPreset(withWords);
    expect(form().prompt).toBe("a cat");
    expect(applyPreset({ ...bare, recipe: { ...bare.recipe, model: "gone" } })).toBe(false);
  });

  it("says why a preset was not applied or saved, and opens the panel to show it", () => {
    savePreset("Bare", false);
    const [bare] = useKept.getState().presets;
    expect(useCreate.getState().panelOpen).toBe(false);
    expect(applyPreset({ ...bare, recipe: { ...bare.recipe, model: "gone" } })).toBe(false);
    expect(useKept.getState().notice).toEqual({ key: "create.form.presetNoModel", values: { name: "Bare" } });
    expect(useCreate.getState().panelOpen).toBe(true);
    expect(form().modelId).toBe("m");
    expect(applyPreset(bare)).toBe(true);
    expect(useKept.getState().notice).toBeNull();
    useCreate.setState({ modelId: null });
    expect(savePreset("No model", false)).toBe("model");
    expect(useKept.getState().notice).toEqual({ key: "create.form.presetNeedsModel", values: undefined });
    expect(useKept.getState().presets.map((one) => one.name)).toEqual(["Bare"]);
    useKept.getState().say(null);
    expect(useKept.getState().notice).toBeNull();
  });

  it("starts another model from its own defaults: nothing typed for the last one is sent to it", () => {
    const turbo = card("turbo", { defaults: { width: 1024, height: 1024, steps: 8, guidance: 1, sampler: "euler", scheduler: null } });
    useCreate.setState({ models: [model, turbo] });
    setField("guidance", 9);
    setField("sampler", "heun");
    setField("scheduler", "karras");
    setField("raw.detail", 6);
    chooseQuality("quality");
    expect(form()).toMatchObject({ steps: "30", guidance: "9", budget: 1.5 });
    useKept.getState().keepDefault(turbo, "steps", 6);
    useCreate.getState().set({ modelId: "turbo" });
    expect(form()).toMatchObject({ modelId: "turbo", steps: "", guidance: "", sampler: "", scheduler: "", raw: {}, budget: 1.5 });
    const recipe = formRecipe(useCreate.getState(), turbo);
    expect(recipe).toMatchObject({ model: "turbo", ...sizeNow(turbo, useCreate.getState()), steps: 6 });
    for (const field of ["guidance", "sampler", "scheduler", "raw"] as const) expect(recipe[field], field).toBeUndefined();
    setField("steps", 12);
    useCreate.getState().set({ modelId: "turbo" });
    expect(form().steps).toBe("12");
    useCreate.getState().set({ aspect: "16:9" });
    expect(form().steps).toBe("12");
    useCreate.getState().set({ modelId: "m" });
    expect(form()).toMatchObject({ modelId: "m", steps: "30", guidance: "9", sampler: "heun", scheduler: "karras", raw: { detail: 6 } });
  });

  it("fills the form from a model's example without the settings typed for another model", () => {
    setField("guidance", 9);
    setField("raw.detail", 6);
    useCreate.getState().setForm({ budget: 2 });
    useCreate.getState().fill({ modelId: "small", prompt: "an owl", negative: "", size: null, steps: 12, seed: null });
    expect(form()).toMatchObject({ modelId: "small", prompt: "an owl", steps: "12", guidance: "", raw: {}, budget: null });
    setField("guidance", 5);
    useCreate.getState().fill({ modelId: null, prompt: "a fox", negative: "", size: null, steps: null, seed: null });
    expect(form()).toMatchObject({ modelId: "small", guidance: "5" });
  });

  it("replaces a preset of the same name, deletes one and gives it back", () => {
    const first = presetOf("1", "Look", { model: "m", prompt: "x", seed: 3 }, false, "random");
    expect(first.recipe).toEqual({ model: "m" });
    expect(withPreset([first], presetOf("2", "Look", { model: "m", steps: 9 }, false, "locked")).map((one) => one.id)).toEqual(["2"]);
    useKept.getState().savePreset(first);
    useKept.getState().deletePreset("1");
    expect(useKept.getState().presets).toEqual([]);
    useKept.getState().takeBack();
    expect(useKept.getState().presets).toEqual([first]);
  });

  it("reads the size of a past recipe as a choice where one gives it, else as exact pixels", () => {
    expect(formFrom({ model: "m", width: 1360, height: 768 }, model, useKept.getState())).toMatchObject({ aspect: "16:9", budget: null, exactSize: null });
    expect(formFrom({ model: "m", width: 1000, height: 600 }, model, useKept.getState())).toMatchObject({ aspect: "5:3", exactSize: { width: 1000, height: 600 } });
  });

  it.each(["seed", "model", "series"])("keeps a new %s while the previous launch is awaiting its receipt", change => {
    const stop = followLaunches();
    try {
      chooseSeedMode("up", 10);
      useCreate.setState({ submitting: true });
      if (change === "seed") useCreate.getState().setForm({ seed: "0" });
      if (change === "model") {
        useCreate.getState().set({ modelId: "small" });
        useCreate.getState().set({ modelId: "m" });
      }
      if (change === "series") useCreate.setState({ activeTask: "other" });
      useCreate.setState({ submitting: false, tasks: [task("old", [unit("queued"), unit("queued")])] });
      expect(form().seed).toBe(change === "seed" ? "0" : "10");
    } finally {
      stop();
    }
  });

  it("walks the seed on after a batch is started", () => {
    const stop = followLaunches();
    chooseSeedMode("up", 10);
    useCreate.setState({ submitting: true });
    useCreate.setState({ submitting: false, tasks: [task("t1", [unit("queued"), unit("queued"), unit("queued")])] });
    expect(form().seed).toBe("13");
    chooseSeedMode("locked");
    useCreate.setState({ submitting: true });
    useCreate.setState({ submitting: false, tasks: [task("t2", [unit("queued")]), ...useCreate.getState().tasks] });
    expect(form().seed).toBe("13");
    stop();
  });

  it.each(["error", "cancelled"] as const)("queues single loop pictures behind manual work and stops on %s", async (status) => {
    const { orders, fetch, emit, waitForJob } = mockLoopService();
    useCreate.getState().set({ count: 4 });
    const stop = followLaunches();
    try {
      setLoop(true);
      await waitForJob("task-1-0");
      emit("task-1-0", { type: "running" });
      useCreate.getState().set({ prompt: "a dog" });
      expect(fetch).toHaveBeenCalledTimes(1);

      expect(await useCreate.getState().press()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
      emit("task-1-0", firstPicture);
      await vi.waitFor(() => expect(orders).toHaveLength(3));
      expect(orders.map(({ count, prompt }) => ({ count, prompt }))).toEqual([
        { count: 1, prompt: "a cat" },
        { count: 4, prompt: "a dog" },
        { count: 1, prompt: "a dog" },
      ]);
      expect(orders[0]).not.toHaveProperty("first");
      expect(orders[2]).not.toHaveProperty("first");
      expect(form().count).toBe(4);

      for (let index = 0; index < 4; index += 1) {
        emit(`task-2-${index}`, { type: "done", result: { ...firstPicture.result, work: `manual-picture-${index}`, seed: 7 + index } });
      }
      await waitForJob("task-3-0");
      emit("task-3-0", status === "error" ? { type: "error", error: "Picture failed" } : { type: "cancelled" });
      expect(useCreate.getState().loop).toBe(false);
      expect(useKept.getState().notice).toEqual({ key: "create.form.loopStopped", values: undefined });
      expect(useCreate.getState().panelOpen).toBe(true);
      useCreate.getState().set({ prompt: "a fox" });
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("leaves an active grid for the manual button after a loop picture completes", async () => {
    const { fetch, emit, waitForJob } = mockLoopService();
    const gridBefore = useGrid.getState();
    const gridsBefore = useGrids.getState();
    const stop = followLaunches();
    try {
      setLoop(true);
      await waitForJob("task-1-0");
      emit("task-1-0", { type: "running" });
      useGrid.getState().add("value", "seed", ["7", "8"]);
      const drafts = useGrid.getState().drafts;
      expect(gridCellsNow(model)).toBe(2);

      emit("task-1-0", firstPicture);
      await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(useKept.getState().notice).toEqual({
        key: "create.form.loopRefused",
        values: { reason: i18n.t("grid.on") },
      });
      expect(useGrid.getState()).toMatchObject({ on: true, drafts });

      fetch.mockImplementationOnce(async (url, init) => {
        expect(new URL(url, location.href).pathname).toBe("/grids");
        expect(init.method).toBe("POST");
        const { base, axes }: GridOrder = JSON.parse(String(init.body));
        expect(axes).toEqual([{ kind: "value", field: "seed", values: [7, 8] }]);
        return Response.json({
          id: "grid-1", created_at: 0, project: null, base, axes, reset: [], labels: [["7", "8"]],
          live: true, counts: { queued: 2 },
          cells: [
            { at: [0], status: "queued", task: "cell-1" },
            { at: [1], status: "queued", task: "cell-2" },
          ],
        } satisfies GridView);
      });
      expect(await useCreate.getState().press()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(useGrids.getState().shown).toBe("grid-1");
      expect(useGrid.getState()).toMatchObject({ on: false, drafts });
    } finally {
      stop();
      vi.unstubAllGlobals();
      useGrid.setState(gridBefore);
      useGrids.setState(gridsBefore);
    }
  });

  it("refuses all combinations before a loop launch but sends them all manually", async () => {
    const { orders, fetch } = mockLoopService();
    const variantsBefore = useVariants.getState();
    const prompt = "a {cat|dog}";
    useCreate.getState().set({ prompt });
    useVariants.setState({ launch: "all", asked: { prompt, model: model.id }, phase: "ready", total: 2, fault: null });
    const stop = followLaunches();
    try {
      setLoop(true);
      await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
      expect(fetch).not.toHaveBeenCalled();
      expect(useKept.getState().notice).toEqual({
        key: "create.form.loopRefused",
        values: { reason: `${i18n.t("prompts.variants.launchAll")}: ${i18n.t("models.compatShort.notSupported")}` },
      });
      expect(useCreate.getState().panelOpen).toBe(true);
      expect(useVariants.getState().launch).toBe("all");

      expect(await useCreate.getState().press()).toBe(true);
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({ prompt, variants: "all", count: 2 });
    } finally {
      stop();
      vi.unstubAllGlobals();
      useVariants.setState(variantsBefore);
    }
  });

  it.each(["loading", "stale"] as const)("stops a loop when the all-combinations count is %s", async (countState) => {
    const { orders, fetch, emit, waitForJob } = mockLoopService();
    const variantsBefore = useVariants.getState();
    const firstPrompt = "a cat";
    const prompt = "a {cat|dog}";
    useVariants.setState({ launch: "all", asked: { prompt: firstPrompt, model: model.id }, phase: "ready", total: 1, fault: null });
    const stop = followLaunches();
    try {
      setLoop(true);
      await waitForJob("task-1-0");
      emit("task-1-0", { type: "running" });
      useCreate.getState().set({ prompt });
      if (countState === "loading") {
        useVariants.setState({ asked: { prompt, model: model.id }, phase: "loading" });
      }

      emit("task-1-0", firstPicture);
      await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(useKept.getState().notice).toEqual({
        key: "create.form.loopRefused",
        values: { reason: i18n.t("prompts.variants.loading") },
      });

      useVariants.setState({ asked: { prompt, model: model.id }, phase: "ready", total: 2 });
      expect(await useCreate.getState().press()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(orders[1]).toMatchObject({ prompt, variants: "all", count: 2 });
    } finally {
      stop();
      vi.unstubAllGlobals();
      useVariants.setState(variantsBefore);
    }
  });

  it("does not turn the loop on without a prompt or a model, and says what is missing", () => {
    const press = vi.fn(async () => true);
    useCreate.setState({ press, prompt: "  " });
    const stop = followLaunches();
    setLoop(true);
    expect(useCreate.getState().loop).toBe(false);
    expect(useKept.getState().notice).toEqual({ key: "create.form.loopNeedsPrompt", values: undefined });
    expect(useCreate.getState().panelOpen).toBe(true);
    useCreate.setState({ prompt: "a cat", modelId: null });
    setLoop(true);
    expect(useCreate.getState().loop).toBe(false);
    expect(useKept.getState().notice).toEqual({ key: "create.form.loopNeedsModel", values: undefined });
    expect(press).not.toHaveBeenCalled();
    setLoop(false);
    expect(useKept.getState().notice).toBeNull();
    stop();
  });

  it("ends the loop when a launch does not start or is refused, with the reason", async () => {
    useCreate.setState({ press: vi.fn(async () => false) });
    const stop = followLaunches();
    setLoop(true);
    await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
    expect(useKept.getState().notice).toEqual({ key: "create.form.loopNotStarted", values: undefined });
    useCreate.setState({ press: vi.fn(async () => { useCreate.setState({ submitError: "The model is not installed" }); return true; }) });
    setLoop(true);
    await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
    expect(useKept.getState().notice).toEqual({ key: "create.form.loopRefused", values: { reason: "The model is not installed" } });
    useCreate.setState({ submitError: null, press: vi.fn(async () => { useCreate.setState({ prompt: "" }); return false; }) });
    setLoop(true);
    await vi.waitFor(() => expect(useCreate.getState().loop).toBe(false));
    expect(useKept.getState().notice).toEqual({ key: "create.form.loopNeedsPrompt", values: undefined });
    stop();
  });

  it("turns 2K off, and says so, when the new proportion cannot be drawn at 2K", () => {
    useCreate.getState().setForm({ budget: "2k" });
    chooseAspect("16:9");
    expect(form()).toMatchObject({ aspect: "16:9", budget: "2k" });
    expect(sizeNow(model, useCreate.getState())).toEqual({ width: 2048, height: 1152 });
    expect(useKept.getState().notice).toBeNull();
    expect(size2k(model.size, "9:1")).toBeNull();
    chooseAspect("9:1");
    expect(form()).toMatchObject({ aspect: "9:1", budget: null, exactSize: null });
    expect(useKept.getState().notice).toEqual({ key: "create.form.no2kAt", values: { name: "9:1" } });
    expect(useCreate.getState().panelOpen).toBe(true);
    expect(sizeNow(model, useCreate.getState())).toEqual(sizeAt(model, "9:1", null));
  });

  it("says nothing about 2K when the size is an exact one: only the stale 2K choice goes", () => {
    useCreate.getState().setForm({ aspect: "16:9", budget: "2k", exactSize: { width: 1280, height: 720 } });
    chooseAspect("9:1");
    expect(form()).toMatchObject({ aspect: "9:1", budget: null });
    expect(form().exactSize).not.toBeNull();
    expect(useKept.getState().notice).toBeNull();
  });
});

describe("saved model defaults", () => {
  beforeEach(() => {
    localStorage.removeItem(defaultsKey);
    vi.resetModules();
  });
  afterEach(() => localStorage.removeItem(defaultsKey));

  it("reloads only differences by model id and keeps the removal of the last difference", async () => {
    const { useKept: first } = await import("../src/components/create/form/kept");
    first.getState().keepTyped(model.id, { ...NO_SETTINGS, guidance: "4" });
    first.getState().savePreset(presetOf("1", "Look", { model: model.id }, false, "random"));
    first.getState().addAspect("Cinema", "21:9");
    expect(first.getState().keepDefault(model, "steps", 12)).toBe(true);
    first.getState().keepDefault(model, "guidance", model.defaults.guidance);
    expect(JSON.parse(localStorage.getItem(defaultsKey)!)).toEqual({ version: 1, defaults: { m: { steps: 12 } } });

    vi.resetModules();
    const { useKept: reopened } = await import("../src/components/create/form/kept");
    const { formRecipe: recipe, useCreate: create } = await import("../src/components/create/createStore");
    expect(reopened.getState()).toMatchObject({ typed: {}, presets: [], aspects: [], undo: null, notice: null });
    expect(isTuned(reopened.getState().defaults[model.id])).toBe(true);
    expect(isTuned(reopened.getState().defaults[small.id])).toBe(false);
    expect(recipe(create.getState(), model).steps).toBe(12);
    expect(recipe(create.getState(), small).steps).toBeUndefined();
    reopened.getState().keepDefault(model, "steps", model.defaults.steps);
    expect(localStorage.getItem(defaultsKey)).toBeNull();

    vi.resetModules();
    const { useKept: afterRemoval } = await import("../src/components/create/form/kept");
    expect(afterRemoval.getState().defaults[model.id]).toBeUndefined();
  });

  it.each([
    "{",
    JSON.stringify({ version: 2, defaults: { m: { steps: 12 } } }),
    JSON.stringify({ version: 1, defaults: { m: { steps: "12" } } }),
  ])("reports unreadable defaults without replacing the stored record (%s)", async (raw) => {
    localStorage.setItem(defaultsKey, raw);
    const { useKept: reopened } = await import("../src/components/create/form/kept");
    const { useCreate: create } = await import("../src/components/create/createStore");
    const { makeDefault: keepField, setField: typeField } = await import("../src/components/create/form/actions");
    expect(reopened.getState().notice?.key).toBe("secrets.loadFailed");
    expect(reopened.getState().defaults).toEqual({});
    create.setState({ models: [small], modelId: small.id });
    typeField("steps", 12);
    keepField("steps");
    expect(reopened.getState().notice?.key).toBe("secrets.loadFailed");
    expect(reopened.getState().defaults).toEqual({});
    expect(create.getState().steps).toBe("12");
    expect(localStorage.getItem(defaultsKey)).toBe(raw);
  });

  it("opens the normal panel on startup failure and lets a denied field save be retried without retyping", async () => {
    localStorage.setItem(defaultsKey, JSON.stringify({ version: 1, defaults: { m: { steps: 12 } } }));
    const getItem = localStorage.getItem.bind(localStorage);
    const read = vi.spyOn(localStorage, "getItem").mockImplementation((key) => {
      if (key === defaultsKey) throw new DOMException("Storage refused", "SecurityError");
      return getItem(key);
    });
    const setItem = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem");
    const host = document.createElement("div");
    const root = createRoot(host);
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      const { useKept: reopened } = await import("../src/components/create/form/kept");
      const { useCreate: create } = await import("../src/components/create/createStore");
      const { default: Panel } = await import("../src/components/create/Panel");
      const { useFamilies } = await import("../src/components/models/familiesStore");
      const { makeDefault: keepField, setField: typeField } = await import("../src/components/create/form/actions");
      useFamilies.setState({ phase: "ready" });
      const install: ModelInstall = {
        status: null, downloading: false, asking: null, error: null, statusError: null,
        clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(),
        view: () => ({
          need: { ids: [], bytes: 0 }, job: null, running: false, paused: false, failed: false, pct: 0, line: "", cause: undefined,
        }),
      };
      function SettingsPanel() {
        const open = create((state) => state.panelOpen);
        return createElement(Panel, { model, open, install });
      }

      create.setState({ panelOpen: false, models: [model], modelId: model.id });
      expect(reopened.getState().defaults[model.id]).toBeUndefined();
      expect(create.getState().panelOpen).toBe(false);
      act(() => root.render(createElement(SettingsPanel)));
      expect(host.querySelector("aside")?.getAttribute("aria-hidden")).toBe("false");
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not load settings: [model_defaults_unreadable]");

      read.mockRestore();
      act(() => {
        typeField("guidance", 9);
        keepField("guidance");
      });
      expect(reopened.getState().defaults[model.id]).toEqual({ steps: 12, guidance: 9 });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      const stored = localStorage.getItem(defaultsKey);
      write.mockImplementation((key, value) => {
        if (key === defaultsKey) throw new DOMException("Storage full", "QuotaExceededError");
        setItem(key, value);
      });
      act(() => typeField("steps", 18));
      const quality = [...host.querySelectorAll<HTMLButtonElement>("button.cr-layer")]
        .find((button) => button.querySelector(".cr-l")?.textContent === "Quality");
      expect(quality).toBeDefined();
      act(() => quality!.click());
      const steps = host.querySelector<HTMLInputElement>('input[type="number"][aria-label="Steps"]');
      expect(steps?.value).toBe("18");
      const dot = steps!.closest(".cr-field")!.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
      const saveSteps = () => {
        act(() => dot!.click());
        const save = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          .find((button) => button.textContent === "Make my default");
        expect(save).toBeDefined();
        act(() => save!.click());
      };
      saveSteps();
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("The change could not be saved.");
      expect(steps?.value).toBe("18");
      expect(create.getState().steps).toBe("18");
      expect(reopened.getState().defaults[model.id]).toEqual({ steps: 12, guidance: 9 });
      expect(localStorage.getItem(defaultsKey)).toBe(stored);

      write.mockRestore();
      saveSteps();
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(create.getState().steps).toBe("");
      expect(steps?.value).toBe("18");
      expect(JSON.parse(localStorage.getItem(defaultsKey)!)).toEqual({ version: 1, defaults: { m: { steps: 18, guidance: 9 } } });
    } finally {
      act(() => root.unmount());
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousAct;
      read.mockRestore();
      write.mockRestore();
    }
  });
});

describe("a number box", () => {
  it("takes a number of the range, waits while the box is empty and refuses the rest", () => {
    expect(typedNumber("", 1, 60, 1)).toBe("empty");
    expect(typedNumber("  ", 1, 60, 1)).toBe("empty");
    expect(typedNumber("30", 1, 60, 1)).toBe(30);
    expect(typedNumber("60", 1, 60, 1)).toBe(60);
    expect(typedNumber("61", 1, 60, 1)).toBe("outside");
    expect(typedNumber("0", 1, 60, 1)).toBe("outside");
    expect(typedNumber("12.6", 1, 60, 1)).toBe(13);
    expect(typedNumber("7.5", 1, 20, 0.5)).toBe(7.5);
    expect(typedNumber("1e", 1, 20, 0.5)).toBe("outside");
    expect(typedNumber("-3", null, null, null)).toBe(-3);
    expect(typedNumber("9", null, 6, 1)).toBe("outside");
  });
});

describe("the choice of a model", () => {
  const made = (id: string, modelId: string, prompt: string, works: (string | null)[]) => ({ id, model: modelId, prompt, units: works.map((work) => ({ work })) });
  const tasks = [
    made("t5", "m", " a fox ", [null, "w5b"]),
    made("t4", "small", "a ship", ["w4"]),
    made("t3", "m", "still running", [null, null]),
    made("t2", "m", "", ["w2"]),
    made("t1", "m", "a tree", ["w1a", "w1b"]),
  ];

  it("shows what was made with a model: the newest first, one picture a task, with the prompt it was asked with", () => {
    expect(examplesOf("m", tasks)).toEqual([
      { work: "w5b", prompt: "a fox", task: "t5" },
      { work: "w2", prompt: "", task: "t2" },
      { work: "w1a", prompt: "a tree", task: "t1" },
    ]);
    expect(examplesOf("small", tasks)).toEqual([{ work: "w4", prompt: "a ship", task: "t4" }]);
    expect(examplesOf("plain", tasks)).toEqual([]);
    expect(examplesOf("m", tasks, 2).map((one) => one.task)).toEqual(["t5", "t2"]);
    const many = Array.from({ length: 20 }, (_, index) => made(`t${index}`, "m", "p", [`w${index}`]));
    expect(examplesOf("m", many)).toHaveLength(MAX_EXAMPLES);
  });

  it("opens as cards unless the list of names was the view kept", () => {
    expect(viewOf(null)).toBe("grid");
    expect(viewOf("list")).toBe("list");
    expect(viewOf("grid")).toBe("grid");
    expect(viewOf("table")).toBe("grid");
  });

  it("keeps the examples of one model open and changes the view", () => {
    useModelPick.getState().pin("m");
    expect(useModelPick.getState().pinned).toBe("m");
    useModelPick.getState().pin(null);
    expect(useModelPick.getState().pinned).toBeNull();
    useModelPick.getState().setView("list");
    expect(useModelPick.getState().view).toBe("list");
    useModelPick.getState().setView("grid");
    expect(useModelPick.getState().view).toBe("grid");
  });
});
