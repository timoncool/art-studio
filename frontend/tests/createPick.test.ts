import { act, createElement, Fragment, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ModelFit from "../src/components/create/ModelFit";
import { useCreate } from "../src/components/create/createStore";
import { section } from "../src/components/create/sections/parts";
import Body from "../src/components/create/sections/parts/Body";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import { CatalogueState, InstallTrouble } from "../src/components/models/FamilyBits";
import { cardLacks, type Consent } from "../src/components/models/familiesLogic";
import { useFamilies } from "../src/components/models/familiesStore";
import { art, type ModelCard, type Planned } from "../src/lib/art";
import { useAllCommands, type Command } from "../src/lib/commands";
import type { FamilyView, Overview, PartFile, Variant } from "../src/lib/families";
import { ASSETS_CHANGED } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const need = { resident_bytes: 0, swap_bytes: 0 };
const q4File: PartFile = { id: "m-q4", name: "m-q4.gguf", role: "diffusion", slot: "diffusion", quant: "Q4", bytes: 4000, file: "m-q4.gguf", presence: "installed", required: true };
const q8File: PartFile = { id: "m-q8", name: "m-q8.gguf", role: "diffusion", slot: "diffusion", quant: "Q8", bytes: 8000, file: "m-q8.gguf", presence: "missing", required: true };
const vae: PartFile = { id: "vae", name: "ae.safetensors", role: "vae", slot: "vae", quant: null, bytes: 300, file: "ae.safetensors", presence: "missing", required: true };
const q4: Variant = { quant: "Q4", format: "q4", bytes: 4000, files: [q4File], need, fit: "fits", offload: null, installed: true, picked: true };
const q8: Variant = { quant: "Q8", format: "q8", bytes: 8000, files: [q8File], need, fit: "does_not_fit", offload: null, installed: false, picked: false };
const family: FamilyView = {
  id: "fam", name: "Fam", engine: "e", compat: { state: "works", reason: "works", text: "ok" }, licence: { name: null, url: null }, access: "open", original_access: null,
  can: [], defaults: { steps: null, guidance: null, sampler: null, width: null, height: null, size_multiple: null }, lora_weight: 1, memory_min_bytes: 6 * 1024 ** 3,
  variants: [q4, q8], slots: [], pick: { quant: "Q4", reason: "on_disk", text: "Q4 is on disk.", fit: "fits", need, offload: null },
  files: [q4File, vae], files_total: 2, files_on_disk: 1, complete: false, missing: [vae], missing_bytes: 300, blocking: [],
};
const overview = { families: [family], sets: [], formats: [], free_bytes: 100_000, recommended_set: null } as unknown as Overview;
const model = {
  id: "m1", name: "M1", engine: "e", engine_name: "E", family: "fam", place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
} as unknown as ModelCard;
const install = { view: () => null } as unknown as ModelInstall;

let host: HTMLDivElement;
let root: Root;
let commands: Command[] = [];
const loadFamilies = useFamilies.getState().load;
const loadCreate = useCreate.getState().load;

function Probe() {
  const all = useAllCommands();
  useEffect(() => { commands = all; });
  return null;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useFamilies.setState({ overview, phase: "ready", quants: { fam: "Q8" }, asking: null, cards: [], components: [], last: null, installProblem: null, failed: null });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useFamilies.setState({ load: loadFamilies, quants: {} });
  useCreate.setState({ load: loadCreate });
  vi.restoreAllMocks();
});

describe("the Create side speaks of the quantization the program runs", () => {
  const staleReason = "Q8 needs more card memory.";
  const pickedQ8 = { ...q8, picked: true };
  const staleFamily: FamilyView = {
    ...family,
    variants: [{ ...q4, picked: false }, pickedQ8],
    pick: { quant: q8.quant, reason: "memory", text: staleReason, fit: q8.fit, need, offload: null },
  };
  const resolved: ModelCard = { ...model, model_parts: { quant: q4.quant, missing: [] } };

  it("uses the resolved card quant while the overview pick is stale", async () => {
    useFamilies.setState({ overview: { ...overview, families: [staleFamily] } });
    await act(async () => { root.render(createElement(Fragment, null, createElement(ModelFit, { model: resolved, install }), createElement(Body, { model: resolved }))); });

    const summaries = [...host.querySelectorAll(".fm-fit-line .fm-status-line")].map((line) => line.textContent);
    expect(summaries).toEqual([en.models.fitShort.fits, en.models.fitShort.fits]);
    expect(host.textContent).not.toContain(staleReason);
  });

  it("omits fit for a missing resolved variant without hiding card or download reasons", async () => {
    useFamilies.setState({ overview: { ...overview, families: [{ ...staleFamily, variants: [pickedQ8] }] } });
    const unavailable: ModelCard = { ...resolved, unavailable: { code: "not_installed", detail: vae.file } };
    const download = {
      need: { ids: [vae.id], bytes: vae.bytes }, job: null, running: false, paused: true, failed: false, pct: 0,
      line: "The download paused.", cause: "The connection was interrupted.",
    };
    const paused = { ...install, view: () => download };
    await act(async () => { root.render(createElement(Fragment, null, createElement(ModelFit, { model: unavailable, install: paused }), createElement(Body, { model: unavailable }))); });

    expect(host.querySelector(".fm-status-line")).toBeNull();
    expect(host.textContent).not.toContain(staleReason);
    expect(host.textContent).toContain(en.models.families.lacks.replace("{{names}}", vae.file));
    expect(host.textContent).toContain(download.cause);
  });

  it("ignores the quantization last clicked on the Models screen", async () => {
    await act(async () => { root.render(createElement(Fragment, null, createElement(Probe), createElement(ModelFit, { model, install }), createElement(Body, { model }))); });

    const summaries = [...host.querySelectorAll(".fm-fit-line .fm-status-line")].map((line) => line.textContent);
    expect(summaries).toEqual([en.models.fitShort.fits, en.models.fitShort.fits]);
    expect(host.textContent).not.toContain(en.models.fitShort.no);
    expect(section.summary(model)).toEqual({ key: "create.parts.summaryMissing", values: { done: 1, count: 2 } });
    expect(host.textContent).not.toContain(en.models.families.partsPending);

    const getAll = [...host.querySelectorAll("button")].find((one) => one.textContent?.includes("300 B"));
    expect(getAll).toBeDefined();
    act(() => { getAll!.click(); });
    const asked = useFamilies.getState().asking;
    expect(asked?.ask).toEqual({ family: "fam" });
    expect(asked?.bytes).toBe(300);
    expect(asked?.exact).toBe(true);
    expect(asked?.files).toEqual([vae.name]);

    act(() => { useFamilies.setState({ asking: null }); });
    const command = commands.find((one) => one.id === "parts-install-missing");
    expect(command?.disabled).toBe(false);
    act(() => { command!.run(); });
    expect(useFamilies.getState().asking?.ask).toEqual({ family: "fam" });
    expect(useFamilies.getState().asking?.files).toEqual([vae.name]);
  });
});

describe("an incomplete set names the missing file on the Create side", () => {
  const lacksText = en.models.families.lacks.replace("{{names}}", vae.file);
  const grey = { ...model, unavailable: { code: "not_installed", detail: vae.file } } as unknown as ModelCard;
  const tae: PartFile = { id: "tae", name: "taef.safetensors", role: "vae", slot: "tae", quant: null, bytes: 20, file: "taef.safetensors", presence: "missing", required: false };
  const projector: PartFile = { id: "proj", name: "projector.gguf", role: "text_encoder", slot: null, quant: null, bytes: 90, file: "projector.gguf", presence: "missing", required: false };
  const onDiskVae: PartFile = { ...vae, presence: "installed" };
  const runnable: FamilyView = {
    ...family, files: [q4File, onDiskVae, tae, projector], files_total: 4, files_on_disk: 2, missing: [tae, projector], missing_bytes: 110, blocking: [],
  };

  it("names the file under the chosen model card", async () => {
    await act(async () => { root.render(createElement(ModelFit, { model: grey, install })); });
    expect(host.textContent).toContain(lacksText);
  });

  it("names the file when the catalogue gives no fitness", async () => {
    const unfit = { ...family, variants: [], pick: null };
    useFamilies.setState({ overview: { ...overview, families: [unfit] } as Overview });
    await act(async () => { root.render(createElement(ModelFit, { model: grey, install })); });
    expect(host.querySelector(".fm-status-line")).toBeNull();
    expect(host.textContent).toContain(lacksText);
  });

  it("gives the picker the service's names for a local card it calls not installed only", () => {
    expect(cardLacks(grey)).toBe(vae.file);
    expect(cardLacks({ ...grey, place: "cloud" } as ModelCard)).toBeNull();
    expect(cardLacks(model)).toBeNull();
    expect(cardLacks({ ...grey, unavailable: { code: "engine_library_failed", detail: "x" } } as ModelCard)).toBeNull();
  });

  it("keeps a missing optional part and an extra out of the blocking reason under a model that runs", async () => {
    useFamilies.setState({ overview: { ...overview, families: [runnable] } as Overview });
    await act(async () => { root.render(createElement(ModelFit, { model, install })); });
    expect(host.querySelector(".fm-fit-line .md-status-text .tone-bad")).toBeNull();
    expect(host.textContent).not.toContain(tae.name);
    expect(host.textContent).not.toContain(projector.name);
    expect(host.textContent).not.toContain("files on disk");
    expect(section.summary(model)).toEqual({ key: "create.parts.summaryDone", values: { count: 2 } });
    expect(cardLacks(model)).toBeNull();
  });

  it("shows only required progress for the effective card while the catalogue bundles extras", async () => {
    const selected: ModelCard = { ...grey, model_parts: {
      quant: q4.quant, missing: [
        { slot: "vae", label: "VAE", role: "vae", requirement: "required", reason: "missing_file", download: null },
        { slot: "tae", label: "TAE", role: "preview_decoder", requirement: "optional", reason: "missing_file", download: null },
      ],
    } };
    const incomplete = { ...runnable, files: [q4File, vae, tae, projector], files_on_disk: 1, blocking: [{ slot: "vae", text: "VAE" }] };
    useFamilies.setState({ overview: { ...overview, families: [incomplete] } });
    await act(async () => { root.render(createElement(ModelFit, { model: selected, install })); });
    expect(host.textContent).toContain(lacksText);
    expect(host.textContent).toContain("1 of 2 files on disk");
    expect(host.textContent).not.toContain("1 of 4");
    await act(async () => { root.render(createElement(ModelFit, { model: { ...selected, unavailable: null, model_parts: {
      quant: q4.quant, missing: selected.model_parts!.missing.slice(1),
    } }, install })); });
    expect(host.textContent).not.toContain("files on disk");
    expect(host.querySelector(".tone-bad")).toBeNull();
  });

  it.each(["missing", "installed"] as const)("names only the unavailable engine library when optional parts are %s", async (presence) => {
    const library = "C:/Art/engines/sdcpp/stable-diffusion.dll";
    const noLibrary = { ...model, unavailable: { code: "not_installed", detail: library } } as unknown as ModelCard;
    const value = presence === "missing" ? runnable : {
      ...runnable, files: [q4File, onDiskVae, { ...tae, presence }, { ...projector, presence }],
      files_on_disk: 4, complete: true, missing: [], missing_bytes: 0,
    };
    useFamilies.setState({ overview: { ...overview, families: [value] } as Overview });
    await act(async () => { root.render(createElement(ModelFit, { model: noLibrary, install })); });
    const reason = host.querySelector(".fm-fit-line .md-status-text:has(svg.tone-bad)");
    expect(reason?.textContent).toBe(en.models.families.lacks.replace("{{names}}", library));
    expect(host.textContent).not.toContain(projector.name);
    expect(host.textContent).not.toContain(tae.name);
    expect(cardLacks(noLibrary)).toBe(library);
  });
});

describe("the Create side reads the sets again after the service comes back", () => {
  it("reloads on the reconnect notice and on file changes, not on queue notices", async () => {
    const families = vi.fn(async () => {});
    const create = vi.fn(async () => {});
    useFamilies.setState({ load: families });
    useCreate.setState({ load: create });
    await act(async () => { root.render(createElement(ModelFit, { model, install })); });

    act(() => { window.dispatchEvent(new CustomEvent(ASSETS_CHANGED, { detail: { changed: "queue" } })); });
    expect(families).not.toHaveBeenCalled();

    act(() => { window.dispatchEvent(new CustomEvent(ASSETS_CHANGED, { detail: { changed: "everything" } })); });
    expect(families).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new CustomEvent(ASSETS_CHANGED, { detail: { changed: "families" } })); });
    expect(families).toHaveBeenCalledTimes(2);
  });
});

describe("the selected recipe and calibrated memory", () => {
  const current: ModelCard = { ...model, engine: "sdcpp", model_parts: { quant: "Q4", missing: [] } };
  const original = useCreate.getState();
  afterEach(() => { useCreate.setState(original); });
  const budget = 22854033408;
  const required = 21692802550;
  const planned: Planned = {
    recipe: { model: current.id, width: 1680, height: 944 },
    plan: { fit: "with_offload", vram_bytes: budget, ram_bytes: required, seconds: 16, strategy: "the whole model on the card" },
    memory: { native_placement: false, card_budget_bytes: budget },
    weights_layout: { card_bytes: budget, ram_bytes: 0, disk_bytes: 0 },
    problems: [], time_source: "measured", time_stale: false,
  };
  async function show(reply: Planned) {
    useCreate.setState({ models: [current], modelId: current.id, prompt: "A hill", plan: { state: "idle" } });
    vi.spyOn(art, "plan").mockResolvedValueOnce(reply);
    await useCreate.getState().askPlan();
    await act(async () => { root.render(createElement(ModelFit, { model: current, install })); });
  }

  it("does not announce offload with a zero RAM placement and a complete model even when older servers set with_offload", async () => {
    await show(planned);
    expect(useCreate.getState().plan).toMatchObject({ state: "ok", fit: "fits", modelId: current.id });
    expect(host.textContent).toContain("20.2 GiB");
    expect(host.textContent).toContain("21.3 GiB");
    expect(host.textContent).not.toContain(en.create.parts.planOffload);
    expect(host.textContent).not.toContain("files on disk");
    expect(host.querySelector(".tone-warn")).toBeNull();
  });

  it("reports a genuine spill when the same card has a smaller budget", async () => {
    await show({ ...planned, memory: { card_budget_bytes: required - 1024 ** 3 },
      weights_layout: { card_bytes: required - 1024 ** 3, ram_bytes: 1024 ** 3, disk_bytes: 0 } });
    expect(useCreate.getState().plan).toMatchObject({ fit: "with_offload" });
    expect(host.textContent).toContain(en.create.parts.planOffload);
    expect(host.querySelector(".tone-warn")).not.toBeNull();
  });

  it("keeps a blocking refusal and the peak warning distinct from weight placement", async () => {
    await show({ ...planned, peak_estimate_bytes: 23 * 1024 ** 3, problems: [
      { code: "work_memory", memory: "card", when: "drawing", blocks: true, text: "Budget exceeded", needed_bytes: budget + 1, budget_bytes: budget, exits: [] },
    ] });
    expect(host.textContent).toContain("Budget exceeded");
    expect(host.textContent).toContain("23.0 GiB");
    expect(host.textContent).not.toContain(en.create.parts.planOffload);
    expect(host.querySelector(".tone-bad")).not.toBeNull();
  });

  it("does not borrow another model's plan while the next estimate is pending", async () => {
    useFamilies.setState({ overview: { ...overview, vram_bytes: 25757220864, families: [
      { ...family, variants: [{ ...q4, need: { ...need, resident_bytes: 20240180726 } }] },
    ] } });
    useCreate.setState({ modelId: current.id, plan: {
      state: "ok", modelId: "previous", fit: "with_offload", seconds: 3, otherStart: false, width: 1024, height: 1024, problems: [],
    } });
    await act(async () => { root.render(createElement(ModelFit, { model: current, install })); });
    expect(host.textContent).toContain("18.9 GiB");
    expect(host.textContent).toContain("24.0 GiB");
    expect(host.textContent).not.toContain(en.create.parts.planOffload);
  });
});

describe("an install that failed", () => {
  it("puts the download's own cause under the failure text on Create", async () => {
    const failure = {
      need: { ids: [vae.id], bytes: vae.bytes }, job: null, running: false, paused: false, failed: true, pct: 0,
      line: "The download stopped.", cause: "The downloaded file failed verification.",
    };
    const stopped = { ...install, view: () => failure };
    await act(async () => { root.render(createElement(ModelFit, { model, install: stopped })); });
    const summary = host.querySelector(".fm-fit-line .md-status-text:has(svg.tone-bad)");
    expect(summary?.textContent).toBe(failure.line);
    expect(summary?.closest(".fm-fit-line")?.nextElementSibling?.textContent).toBe(failure.cause);
    expect(host.querySelector("[title]")).toBeNull();
  });

  it("says the service refused when it answered with a code and no words, and asks the same question again", async () => {
    const consent: Consent = { modelTerms: [], ask: { family: "fam" }, name: "Fam", files: [vae.name], bytes: 300, free: 100_000, fits: true, exact: true };
    await act(async () => { root.render(createElement(InstallTrouble)); });
    act(() => { useFamilies.setState({ installProblem: { code: "engine_busy", text: null, seconds: null, keyOf: null, url: null }, failed: consent }); });
    const note = host.querySelector("[role='alert']");
    expect(note?.textContent).toContain(en.models.error.noReason);
    expect(note?.textContent).toContain("(engine_busy)");
    expect(note?.textContent).not.toContain(en.models.error.offline);
    expect(note?.textContent).toContain(en.models.error.next);

    const retry = [...note!.querySelectorAll("button")].find((one) => one.textContent === en.models.error.retry);
    act(() => { retry!.click(); });
    expect(useFamilies.getState().asking).toBe(consent);
    expect(useFamilies.getState().installProblem).toBeNull();
  });

  it("adds what to do under the service's own words", async () => {
    await act(async () => { root.render(createElement(InstallTrouble)); });
    act(() => { useFamilies.setState({ installProblem: { code: "disk_full", text: "The disk is full.", seconds: null, keyOf: null, url: null }, failed: null }); });
    const note = host.querySelector("[role='alert']");
    expect(note?.textContent).toContain("The disk is full.");
    expect(note?.textContent).toContain(en.models.error.next);
  });

  it("puts the code of a failed catalogue in brackets once, with what to do and Retry", async () => {
    await act(async () => { root.render(createElement(CatalogueState)); });
    act(() => { useFamilies.setState({ phase: "failed", problem: { code: "catalog_broken", text: "The catalogue is damaged.", seconds: null, keyOf: null, url: null } }); });
    const note = host.querySelector("[role='alert']");
    expect(note?.textContent?.split("(catalog_broken)").length).toBe(2);
    expect(note?.textContent).toContain(en.models.error.next);
    expect([...note!.querySelectorAll("button")].some((one) => one.textContent === en.models.error.retry)).toBe(true);
  });
});
