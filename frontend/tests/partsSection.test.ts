import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MissingModelPart, ModelCard } from "../src/lib/art";
import { SELECTION_CHANGED } from "../src/lib/api";
import type { FamilyView, Overview, PartFile } from "../src/lib/families";
import { launchProblems, type Fixes, type LaunchState } from "../src/components/create/launch";
import { problemsOf, useSections } from "../src/components/create/sections";
import { section } from "../src/components/create/sections/parts";
import Body from "../src/components/create/sections/parts/Body";
import en from "../src/locales/en.json";
import { useFamilies } from "../src/components/models/familiesStore";
import { ConsentDialog, InstallTrouble } from "../src/components/models/FamilyBits";
import { useCreate } from "../src/components/create/createStore";
import { useReplanOnSettings } from "../src/components/create/useReplan";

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

beforeEach(() => {
  useFamilies.setState({ overview, phase: "ready", quants: {}, asking: null, failed: null, installProblem: null, last: null, cards: [], components: [] });
});

it("rechecks consent when a signed catalogue changes while the install question is open", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/models")) return Response.json({ models: [] });
    if (url.endsWith("/families")) return Response.json({ ...overview, revision: 7 });
    if (url.endsWith("/setup/status")) return Response.json({ components: [] });
    throw new Error("Unexpected request: " + url);
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    useFamilies.setState({ overview: { ...overview, revision: 6 }, refreshing: false, starting: false });
    useFamilies.getState().askFamily("fam", ["vae"]);
    expect(useFamilies.getState().asking?.bytes).toBe(300);
    await useFamilies.getState().load();
    expect(useFamilies.getState().overview?.revision).toBe(7);
    expect(useFamilies.getState().asking).toBeNull();
    expect(useFamilies.getState().installProblem).not.toBeNull();
    expect(await useFamilies.getState().start()).toBe(false);
    expect(fetcher.mock.calls.some(([url]) => url.endsWith("/families/install"))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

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

describe("saved component choices", () => {
  const absentPreviewId = `part:${"a".repeat(64)}`;
  const savedEncoderId = `part:${"b".repeat(64)}`;
  const replacementId = `part:${"c".repeat(64)}`;
  const previewKey = "part.fam.preview";
  const encoderKey = "part.fam.llm";
  const quantKey = "quant.fam";
  const encoder = { ...main, id: "enc", selection_id: savedEncoderId, name: "Text encoder Q8", role: "text_encoder", slot: "llm", quant: null } as const;
  const replacement = { ...main, id: "replacement", selection_id: replacementId, name: "Suitable preview decoder", role: "preview_decoder", slot: "preview", quant: null, required: false } as const;
  const legacyPreview = { ...replacement, id: "old-catalogue-id", name: "Unverified preview decoder", selection_id: undefined };
  const selectable: FamilyView = {
    ...family,
    files: [main, encoder],
    missing: [],
    blocking: [],
    slots: [
      { slot: "preview", label: "Preview decoder", role: "preview_decoder", required: false, one_of: null, default: false, encoder: null, choices: [legacyPreview, replacement] },
      { slot: "llm", label: "Text encoder", role: "text_encoder", required: true, one_of: null, default: true, encoder: null, choices: [encoder] },
    ],
  };
  const savedPreview: MissingModelPart = {
    slot: "preview", label: "Preview decoder", role: "preview_decoder", requirement: "optional",
    reason: "saved_choice_unavailable", download: null,
  };
  const affected = { ...card({ code: "not_installed", detail: previewKey }), model_parts: { quant: "Q8", missing: [savedPreview] } };
  const healthy = card(null);

  async function mount(run: (host: HTMLDivElement, render: (model: ModelCard | undefined) => void) => Promise<void>) {
    const i18n = createInstance();
    await i18n.init({ resources: { en: { translation: en } }, lng: "en", fallbackLng: false });
    const host = document.createElement("div");
    const root = createRoot(host);
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prior = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    function Replan() {
      useReplanOnSettings();
      return null;
    }
    const render = (model: ModelCard | undefined) => root.render(createElement(I18nextProvider, { i18n },
      model && createElement(Body, { model }), createElement(Replan), createElement(ConsentDialog, { onStarted: () => undefined }),
      createElement(InstallTrouble)));
    try {
      await act(async () => { render(affected); });
      await run(host, render);
    } finally {
      act(() => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = prior;
      vi.unstubAllGlobals();
    }
  }

  function mockService(fail = false, waitForSave?: Promise<void>, install: { failFirst?: boolean; outdated?: string } = {}) {
    const selection: Record<string, string> = { [previewKey]: absentPreviewId, [encoderKey]: savedEncoderId, [quantKey]: "Q4" };
    const posts: unknown[] = [];
    const installPosts: unknown[] = [];
    const settings = vi.fn(() => Response.json({ selection }));
    const models = vi.fn(() => Response.json({ models: [healthy] }));
    const catalogue = { ...overview, offline: false, families: [selectable, { ...selectable, id: "other" }] };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/engine/settings")) return settings();
      if (url.endsWith("/models")) return models();
      if (url.endsWith("/families")) return Response.json(catalogue);
      if (url.endsWith("/setup/status")) return Response.json({ components: [] });
      if (url.endsWith("/families/install") && init?.method === "POST") {
        installPosts.push(JSON.parse(String(init.body)));
        if (install.failFirst && installPosts.length === 1) return Response.json({ code: "busy", detail: "Fixture busy" }, { status: 409 });
        return Response.json({ installed: true, outdated: { files: install.outdated ? [install.outdated] : [], text: null }, wont_run: [] });
      }
      if (url.endsWith("/engine/select") && init?.method === "POST") {
        const body: { key: string; value: string } = JSON.parse(String(init.body));
        posts.push(body);
        await waitForSave;
        if (fail) return Response.json({ code: "invalid_part_candidate" }, { status: 400 });
        if (body.value === "auto") delete selection[body.key];
        else selection[body.key] = body.value;
        return Response.json(selection);
      }
      throw new Error(`Unexpected request ${url}`);
    }));
    useFamilies.setState({ overview: catalogue });
    return { selection, posts, settings, models, installPosts };
  }

  it("shows a missing optional saved choice, and Auto recovers only that slot and rereads settings and the plan", async () => {
    const service = mockService();
    const before = useFamilies.getState().overview!;
    const staleChoice = { ...replacement, name: "Stale preview decoder", selection_id: absentPreviewId };
    const stalePreview = { ...selectable.slots[0], choices: [...selectable.slots[0].choices, staleChoice] };
    useFamilies.setState({ overview: { ...before, families: [{ ...selectable, slots: [stalePreview, selectable.slots[1]] }, before.families[1]] } });
    const initial = useCreate.getState();
    const askPlan = vi.fn(async () => undefined);
    useCreate.setState({ loaded: true, models: [affected], askPlan });
    try {
      await mount(async (host) => {
        const [preview, textEncoder] = host.querySelectorAll("select");
        expect(preview.value).toBe(absentPreviewId);
        expect(preview.selectedOptions[0]).toMatchObject({ disabled: true, textContent: en.create.parts.choiceMissingOption });
        expect(host.textContent).toContain(en.create.parts.choiceMissing);
        expect(host.textContent).not.toContain(absentPreviewId);
        expect(host.textContent).not.toContain(staleChoice.name);
        expect(Array.from(preview.options).map(({ value }) => value)).toEqual(["auto", absentPreviewId, replacementId]);
        expect(textEncoder.value).toBe(savedEncoderId);
        expect(section.summary?.(affected)).toEqual({ key: "create.parts.diagnosisSummary" });
        const previousSectionRequest = useSections.getState().asked;
        problemsOf(affected, [section])[0].fix?.run();
        expect(useSections.getState().asked).toMatchObject({ id: "parts" });
        useSections.setState({ asked: previousSectionRequest });

        await act(async () => {
          preview.value = "auto";
          preview.dispatchEvent(new Event("change", { bubbles: true }));
        });

        expect(service.posts).toEqual([{ key: previewKey, value: "auto" }]);
        expect(service.settings).toHaveBeenCalledTimes(2);
        expect(askPlan).toHaveBeenCalledOnce();
        expect(service.models).toHaveBeenCalledOnce();
        expect(useCreate.getState().models).toEqual([healthy]);
        expect(service.selection).toEqual({ [encoderKey]: savedEncoderId, [quantKey]: "Q4" });
        expect(preview.value).toBe("auto");
        expect(textEncoder.value).toBe(savedEncoderId);
        expect(host.textContent).not.toContain(en.create.parts.choiceMissing);
      });
    } finally {
      useCreate.setState(initial);
    }
  });

  it("keeps the previous choice and shows an inline error when a listed file is refused", async () => {
    const service = mockService(true);
    await mount(async (host) => {
      const [preview, textEncoder] = host.querySelectorAll("select");
      await act(async () => {
        preview.value = replacementId;
        preview.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(preview.value).toBe(absentPreviewId);
      expect(textEncoder.value).toBe(savedEncoderId);
      expect(service.selection[quantKey]).toBe("Q4");
      expect(service.posts).toEqual([{ key: previewKey, value: replacementId }]);
      expect(service.settings).toHaveBeenCalledOnce();
      expect(host.textContent).toContain(en.create.parts.choiceFailed);
      expect(host.textContent).not.toContain("invalid_part_candidate");
    });
  });

  it("keeps a confirmed replacement selectable while the previous card snapshot is displayed", async () => {
    const service = mockService();
    await mount(async (host) => {
      const preview = host.querySelector("select")!;
      await act(async () => {
        preview.value = replacementId;
        preview.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(service.posts).toEqual([{ key: previewKey, value: replacementId }]);
      expect(preview.selectedOptions[0]).toMatchObject({ disabled: false, textContent: replacement.name });
      expect(host.textContent).not.toContain(en.create.parts.choiceMissing);
    });
  });

  it("keeps siblings enabled while saving and ignores a rejection after the family changes", async () => {
    let finishSave!: () => void;
    const save = new Promise<void>((resolve) => { finishSave = resolve; });
    const service = mockService(true, save);
    await mount(async (host, render) => {
      const [preview, textEncoder] = host.querySelectorAll("select");
      await act(async () => {
        preview.value = replacementId;
        preview.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(preview.disabled).toBe(true);
      expect(textEncoder.disabled).toBe(false);
      expect(host.textContent).toContain(en.create.parts.choiceSaving);

      await act(async () => { render({ ...healthy, family: "other" }); });
      await act(async () => { finishSave(); });

      const [otherPreview] = host.querySelectorAll("select");
      expect(otherPreview.value).toBe("auto");
      expect(otherPreview.disabled).toBe(false);
      expect(host.textContent).not.toContain(en.create.parts.choiceFailed);
      expect(service.posts).toEqual([{ key: previewKey, value: replacementId }]);
    });
  });

  it("uses the active card's effective quant and groups missing parts without stale catalogue rows or download actions", async () => {
    const service = mockService();
    const file: MissingModelPart = { slot: "diffusion", label: "Diffusion weights", role: "diffusion", requirement: "required", reason: "missing_file", download: null };
    const group: MissingModelPart = { ...file, slot: "decoder", label: "Decoder", role: "vae", requirement: "one_of", reason: "no_catalogue_file" };
    const optional: MissingModelPart = { ...file, slot: "projector", label: "Projector", role: "projector", requirement: "optional", reason: "unrecognised" };
    const current: ModelCard = { ...affected, unavailable: { code: "not_installed", detail: "part.fam.llm, stale-engine-path" }, model_parts: { quant: "Q8_EFFECTIVE", missing: [file, group, optional] } };
    const other: ModelCard = { ...current, id: "other-model", family: "other", model_parts: { quant: "Q4_OTHER", missing: [{ ...file, label: "Other weights" }] } };
    const before = useFamilies.getState().overview!;
    useFamilies.setState({ overview: { ...before, families: [{ ...selectable, blocking: family.blocking, files: [vae], missing: [vae] }, before.families[1]] } });

    await mount(async (host, render) => {
      await act(async () => { render(other); });
      expect(host.textContent).toContain("Q4_OTHER");
      expect(host.textContent).toContain("Other weights");
      await act(async () => { render(current); });
      expect(host.textContent).toContain("Q8_EFFECTIVE");
      expect(host.textContent).not.toMatch(/Q4_OTHER|Other weights|ae\.safetensors|Fam needs a file|stale-engine-path/);
      const [required, extra] = host.querySelectorAll("section[aria-labelledby]");
      expect(required.querySelector("h4")?.textContent).toBe(en.create.parts.diagnosisRequired);
      expect(required.textContent).toContain(en.create.parts.diagnosisOneOf);
      expect(Array.from(required.querySelectorAll("li"), (row) => row.textContent)).toEqual([
        en.create.parts.diagnosisReason.missing_file.replace("{{name}}", file.label),
        en.create.parts.diagnosisReason.no_catalogue_file.replace("{{name}}", group.label),
      ]);
      expect(extra.querySelector("h4")?.textContent).toBe(en.create.parts.diagnosisOptional);
      expect(extra.querySelector("li")?.textContent).toBe(en.create.parts.diagnosisReason.unrecognised.replace("{{name}}", optional.label));
      expect(host.querySelector("button")).toBeNull();
      expect(host.querySelector("select option[value='auto']")).not.toBeNull();
      expect(problemsOf(current, [section]).map((problem) => problem.id)).toEqual(["parts.diffusion", "parts.decoder"]);
      expect(useFamilies.getState().asking).toBeNull();
      expect(service.posts).toEqual([]);
    });
  });

  it("shows an engine library reason outside part rows and does not recover stale catalogue blockers from an empty snapshot", async () => {
    mockService();
    useFamilies.setState({ overview });
    const engineOnly: ModelCard = {
      ...healthy,
      unavailable: { code: "engine_library_missing", detail: "plain engine error details" },
      model_parts: { quant: "Q8", missing: [] },
    };
    await mount(async (host, render) => {
      await act(async () => { render(engineOnly); });
      expect(host.textContent).toContain(en.create.unavailable.engine_library_missing);
      expect(host.textContent).not.toContain(engineOnly.unavailable?.detail);
      expect(host.querySelector("section[aria-labelledby]")).toBeNull();
      expect(problemsOf(engineOnly, [section])).toEqual([]);
      expect(section.summary?.(engineOnly)).toBeNull();
    });
  });

  const action = { family: "fam", quant: "Q8_EFFECTIVE", only: ["published-decoder-q8"] as [string], bytes: 512 };
  const missingWithAction: MissingModelPart = { ...savedPreview, reason: "missing_file", download: action };
  const withAction: ModelCard = { ...affected, model_parts: { quant: action.quant, missing: [missingWithAction] } };
  const offerButton = (host: HTMLDivElement) => host.querySelector<HTMLButtonElement>("section[aria-labelledby] li button");
  const confirmButton = (host: HTMLDivElement) => Array.from(host.querySelectorAll<HTMLButtonElement>("[role='alertdialog'] button"))
    .find((button) => button.textContent === en.setup.downloadOne);
  const retryButton = (host: HTMLDivElement) => Array.from(host.querySelectorAll<HTMLButtonElement>("[role='alert'] button"))
    .find((button) => button.textContent === en.models.error.retry);
  const exactAsk = { family: "fam", quant: "Q8_EFFECTIVE", only: ["published-decoder-q8"] };

  it("opens the standard confirmation and posts only the offered family, effective quant and file upon consent", async () => {
    const service = mockService();
    await mount(async (host, render) => {
      await act(async () => { render(withAction); });
      expect(service.installPosts).toEqual([]);
      expect(useFamilies.getState().asking).toBeNull();
      const button = offerButton(host);
      expect(button?.getAttribute("aria-label")).toContain(missingWithAction.label);
      await act(async () => { button!.click(); });
      expect(confirmButton(host)?.disabled).toBe(false);
      expect(service.installPosts).toEqual([]);
      expect(useFamilies.getState().asking).toMatchObject({
        ask: { family: "fam", quant: "Q8_EFFECTIVE", only: ["published-decoder-q8"] },
        bytes: 512, exact: true, files: [missingWithAction.label], modelTerms: [{ id: "fam" }],
      });

      await act(async () => { confirmButton(host)!.click(); });

      expect(service.installPosts).toEqual([{ family: "fam", quant: "Q8_EFFECTIVE", only: ["published-decoder-q8"] }]);
      expect(useFamilies.getState().asking).toBeNull();
    });
  });

  it("keeps missing, malformed, blocked and offline actions unavailable without a whole-family fallback", async () => {
    const service = mockService();
    await mount(async (host, render) => {
      const invalid: Array<MissingModelPart["download"] | { only: string[] }> = [
        null, { ...action, family: "other" }, { ...action, quant: "Q4" }, { ...action, only: [] },
        { ...action, only: [action.only[0], "second-file"] }, { ...action, only: ["models/private-file"] }, { ...action, bytes: -1 },
      ];
      for (const offer of invalid) {
        const part = { ...missingWithAction, download: offer as MissingModelPart["download"] };
        await act(async () => { render({ ...withAction, model_parts: { quant: action.quant, missing: [part] } }); });
        expect(offerButton(host)).toBeNull();
      }
      const blocked: MissingModelPart = { ...missingWithAction, reason: "unrecognised" };
      await act(async () => { render({ ...withAction, model_parts: { quant: action.quant, missing: [blocked] } }); });
      expect(offerButton(host)).toBeNull();
      await act(async () => {
        useFamilies.setState(({ overview }) => ({ overview: { ...overview!, offline: true } }));
        render(withAction);
      });
      expect(offerButton(host)).toBeNull();
      expect(host.querySelector("select option[value='auto']")).not.toBeNull();
      expect(useFamilies.getState().asking).toBeNull();
      expect(service.installPosts).toEqual([]);
    });
  });

  it("discards an open download question if the selected model or effective quant changes before consent", async () => {
    const service = mockService();
    const original = useCreate.getState();
    const other = { ...healthy, id: "other-model", family: "other" };
    const changed = { ...withAction, model_parts: { quant: "Q4", missing: [missingWithAction] } };
    useCreate.setState({ modelId: withAction.id, models: [withAction, other] });
    try {
      await mount(async (host, render) => {
        await act(async () => { render(withAction); });
        await act(async () => { offerButton(host)!.click(); });
        const first = confirmButton(host)!;
        await act(async () => {
          useCreate.setState({ models: [changed, other] });
          first.click();
          render(changed);
        });
        expect(confirmButton(host)).toBeUndefined();
        expect(offerButton(host)).toBeNull();

        await act(async () => {
          useCreate.setState({ models: [withAction, other] });
          render(withAction);
        });
        await act(async () => { offerButton(host)!.click(); });
        const second = confirmButton(host)!;
        await act(async () => {
          useCreate.setState({ modelId: other.id });
          second.click();
          render(other);
        });
        expect(confirmButton(host)).toBeUndefined();
        expect(useFamilies.getState().asking).toBeNull();
        expect(service.installPosts).toEqual([]);
      });
    } finally {
      useCreate.setState(original);
    }
  });

  it("withdraws old offers as soon as settings change, before updated model cards arrive", async () => {
    const service = mockService();
    await mount(async (host, render) => {
      await act(async () => { render(withAction); });
      await act(async () => { offerButton(host)!.click(); });
      const oldConfirm = confirmButton(host)!;
      await act(async () => {
        window.dispatchEvent(new Event(SELECTION_CHANGED));
        oldConfirm.click();
      });
      expect(confirmButton(host)).toBeUndefined();
      expect(offerButton(host)).toBeNull();
      expect(service.installPosts).toEqual([]);
      const refreshed = { ...withAction, model_parts: { quant: action.quant, missing: [missingWithAction] } };
      await act(async () => { render(refreshed); });
      expect(offerButton(host)).not.toBeNull();
    });
  });

  it.each([
    { change: "published file", download: { ...action, only: ["published-encoder-b"] as [string] } },
    { change: "byte count", download: { ...action, only: ["published-encoder-a"] as [string], bytes: 1024 } },
  ])("same label cannot confirm a different verified component ($change)", async ({ download }) => {
    const service = mockService();
    const original = useCreate.getState();
    const firstDownload = { ...action, only: ["published-encoder-a"] as [string] };
    const part: MissingModelPart = {
      ...missingWithAction, slot: "llm", label: "Text encoder", role: "text_encoder",
      requirement: "required", download: firstDownload,
    };
    const first = { ...withAction, model_parts: { quant: action.quant, missing: [part] } };
    const current = { ...first, model_parts: { quant: action.quant, missing: [{ ...part, download }] } };
    useCreate.setState({ modelId: first.id, models: [first] });
    try {
      await mount(async (host, render) => {
        await act(async () => { render(first); });
        await act(async () => { offerButton(host)!.click(); });
        const staleConfirm = confirmButton(host)!;
        expect(staleConfirm.disabled).toBe(false);
        expect(useFamilies.getState().asking).toMatchObject({ ask: { only: firstDownload.only }, bytes: firstDownload.bytes });

        await act(async () => {
          useCreate.setState({ models: [current] });
          render(current);
          staleConfirm.click();
        });
        expect(confirmButton(host)).toBeUndefined();
        expect(service.installPosts).toEqual([]);
        expect(useFamilies.getState()).toMatchObject({ asking: null, starting: false, last: null });

        await act(async () => { offerButton(host)!.click(); });
        const cancel = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='alertdialog'] button"))
          .find((button) => button.textContent === en.common.cancel);
        await act(async () => { cancel!.click(); });
        expect(confirmButton(host)).toBeUndefined();
        expect(service.installPosts).toEqual([]);
        expect(useFamilies.getState()).toMatchObject({ asking: null, starting: false, last: null });

        await act(async () => { offerButton(host)!.click(); });
        expect(useFamilies.getState().asking).toMatchObject({ bytes: download.bytes, exact: true, files: [part.label] });
        expect(service.installPosts).toEqual([]);
        await act(async () => { confirmButton(host)!.click(); });
        expect(service.installPosts).toEqual([{ family: download.family, quant: download.quant, only: download.only }]);
      });
    } finally {
      useCreate.setState(original);
    }
  });

  it("does not reopen a failed exact plan after a model switch, even if the original model is selected again", async () => {
    const service = mockService(false, undefined, { failFirst: true });
    const before = useCreate.getState();
    const other = { ...healthy, id: "other-model", family: "other" };
    useCreate.setState({ modelId: withAction.id, models: [withAction, other] });
    try {
      await mount(async (host, render) => {
        await act(async () => { render(withAction); });
        await act(async () => { offerButton(host)!.click(); });
        await act(async () => { confirmButton(host)!.click(); });
        expect(service.installPosts).toEqual([exactAsk]);
        expect(retryButton(host)).toBeDefined();

        await act(async () => {
          useCreate.setState({ modelId: other.id });
          render(other);
        });
        await act(async () => {
          useCreate.setState({ modelId: withAction.id });
          render(withAction);
          retryButton(host)!.click();
        });

        expect(confirmButton(host)).toBeUndefined();
        expect(useFamilies.getState()).toMatchObject({ asking: null, failed: null });
        expect(host.textContent).toContain(en.create.parts.downloadPlanChanged);
        expect(service.installPosts).toEqual([exactAsk]);
      });
    } finally {
      useCreate.setState(before);
    }
  });

  it("allows an explicit retry and confirmation after a transient failure on the same card", async () => {
    const service = mockService(false, undefined, { failFirst: true });
    await mount(async (host, render) => {
      await act(async () => { render(withAction); });
      await act(async () => { offerButton(host)!.click(); });
      await act(async () => { confirmButton(host)!.click(); });
      await act(async () => { retryButton(host)!.click(); });
      expect(confirmButton(host)?.disabled).toBe(false);
      expect(service.installPosts).toEqual([exactAsk]);

      let duplicate: Promise<boolean> | undefined;
      await act(async () => {
        confirmButton(host)!.click();
        duplicate = useFamilies.getState().start();
      });
      expect(await duplicate).toBe(false);
      expect(service.installPosts).toEqual([exactAsk, exactAsk]);
    });
  });

  it("invalidates a failed exact plan when its terms change, settings change, or the parts pane closes", async () => {
    for (const reason of ["terms", "settings", "closed", "offline"]) {
      const service = mockService(false, undefined, { failFirst: true });
      await mount(async (host, render) => {
        await act(async () => { render(withAction); });
        await act(async () => { offerButton(host)!.click(); });
        await act(async () => { confirmButton(host)!.click(); });
        await act(async () => {
          if (reason === "closed") render(undefined);
          else if (reason === "settings") window.dispatchEvent(new Event(SELECTION_CHANGED));
          else if (reason === "offline") {
            useFamilies.setState(({ overview }) => ({ overview: { ...overview!, offline: true } }));
          } else {
            useFamilies.setState(({ overview }) => ({
              overview: { ...overview!, families: [{ ...selectable, access: "on_request" }, overview!.families[1]] },
            }));
          }
        });
        await act(async () => { retryButton(host)!.click(); });
        expect(confirmButton(host)).toBeUndefined();
        expect(host.textContent).toContain(en.create.parts.downloadPlanChanged);
        expect(service.installPosts).toEqual([exactAsk]);
      });
    }
  });

  it("rechecks the singleton payload immediately before submitting the first confirmation", async () => {
    const service = mockService();
    await mount(async (host, render) => {
      await act(async () => { render(withAction); });
      await act(async () => { offerButton(host)!.click(); });
      // Tamper with the stored payload without replacing the displayed question.
      useFamilies.getState().asking!.ask.only!.push("another-file");
      await act(async () => { confirmButton(host)!.click(); });
      expect(confirmButton(host)).toBeUndefined();
      expect(host.textContent).toContain(en.create.parts.downloadPlanChanged);
      expect(service.installPosts).toEqual([]);
    });
  });

  it("preserves explicit retry for a legacy family download without a part guard", async () => {
    const service = mockService(false, undefined, { failFirst: true });
    useFamilies.setState({ overview });
    await mount(async (host, render) => {
      await act(async () => {
        render(notInstalled);
        useFamilies.getState().askFamily("fam", undefined, true);
      });
      expect(useFamilies.getState().asking?.canConfirm).toBeUndefined();
      await act(async () => { confirmButton(host)!.click(); });
      await act(async () => { retryButton(host)!.click(); });
      expect(service.installPosts).toEqual([{ family: "fam" }]);
      await act(async () => { confirmButton(host)!.click(); });
      expect(service.installPosts).toEqual([{ family: "fam" }, { family: "fam" }]);
    });
  });

  it("does not turn an exact missing file into a catalogue update if that file becomes outdated", async () => {
    const service = mockService(false, undefined, { outdated: "decoder.safetensors" });
    await mount(async (host, render) => {
      await act(async () => { render(withAction); });
      await act(async () => { offerButton(host)!.click(); });
      await act(async () => { confirmButton(host)!.click(); });
      const update = Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent === en.models.families.update);
      await act(async () => { update!.click(); });
      expect(confirmButton(host)).toBeUndefined();
      expect(host.textContent).toContain(en.create.parts.downloadPlanChanged);
      expect(service.installPosts).toEqual([exactAsk]);
    });
  });

  it("keeps the new family's catalogue and Auto target when the previous catalogue resolves last", async () => {
    const otherKey = "part.other.preview";
    const otherId = `part:${"d".repeat(64)}`;
    const otherDecoder = { ...replacement, name: "Other family's preview decoder", selection_id: otherId };
    const otherFamily: FamilyView = {
      ...selectable,
      id: "other",
      slots: [{ ...selectable.slots[0], choices: [otherDecoder] }],
    };
    const otherModel = { ...healthy, id: "m2", family: otherFamily.id };
    const selection: Record<string, string> = { [previewKey]: replacementId, [otherKey]: otherId };
    const posts: unknown[] = [];
    let releaseFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { releaseFirst = resolve; });
    const catalogues = vi.fn(() => Promise.resolve(Response.json({ ...overview, families: [otherFamily] })))
      .mockReturnValueOnce(first);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/families")) return catalogues();
      if (url.endsWith("/models")) return Response.json({ models: [healthy, otherModel] });
      if (url.endsWith("/setup/status")) return Response.json({ components: [] });
      if (url.endsWith("/engine/settings")) return Response.json({ selection });
      if (url.endsWith("/engine/select") && init?.method === "POST") {
        const body: { key: string; value: string } = JSON.parse(String(init.body));
        posts.push(body);
        if (body.value === "auto") delete selection[body.key];
        return Response.json(selection);
      }
      throw new Error(`Unexpected request ${url}`);
    }));
    useFamilies.setState({ overview: null, phase: "idle" });
    await mount(async (host, render) => {
      let loadingFirst!: Promise<void>;
      await act(async () => { loadingFirst = useFamilies.getState().load(); });
      expect(catalogues).toHaveBeenCalledOnce();
      expect(host.querySelector("select")).toBeNull();

      await act(async () => {
        render(otherModel);
        await useFamilies.getState().load();
      });
      function expectOtherOptions() {
        const select = host.querySelector("select")!;
        expect(Array.from(select.options, ({ value, textContent }) => [value, textContent])).toEqual([
          ["auto", en.create.parts.auto],
          [otherId, otherDecoder.name],
        ]);
        expect(select.value).toBe(otherId);
        expect(host.textContent).not.toContain(replacement.name);
        return select;
      }
      expectOtherOptions();

      await act(async () => {
        releaseFirst(Response.json({ ...overview, families: [selectable] }));
        await loadingFirst;
      });
      expect(posts).toEqual([]);
      const select = expectOtherOptions();
      await act(async () => {
        select.value = "auto";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(posts).toEqual([{ key: otherKey, value: "auto" }]);
      expect(select.value).toBe("auto");
      expect(selection).toEqual({ [previewKey]: replacementId });
    });
  });
});
