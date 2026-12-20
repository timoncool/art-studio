import { recommendedEdit, recommendedWeight } from "../src/components/create/sections/lora/logic";
import { readFileSync } from "node:fs";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { art, type Asset, type ModelCard, type Recipe } from "../src/lib/art";
import type { Overview } from "../src/lib/families";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import { contributed, problemsOf, recallSections, SECTIONS } from "../src/components/create/sections";
import Body from "../src/components/create/sections/lora/Body";
import { entryOf, fitOf, folderOf, groupJump, hasWord, pickerGroups, pickerItems, reconcile, withoutWord, withTriggers } from "../src/components/create/sections/lora/logic";
import Picker from "../src/components/create/sections/lora/Picker";
import { useLora } from "../src/components/create/sections/lora/store";
import { profilesFor, installed, restriction, withSpeed } from "../src/components/create/sections/lora/speed";
import SpeedMode from "../src/components/create/sections/lora/SpeedMode";
import { api } from "../src/lib/api";
import { useStore } from "../src/store";
import { useModels } from "../src/components/models/modelsStore";
import { catalog } from "../src/lib/catalogClient";
import type { SourceInfo } from "../src/lib/catalog";
import { useFamilies } from "../src/components/models/familiesStore";
import en from "../src/locales/en.json";
import "../src/lib/i18n";

vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model = (id: string, family: string, lora = true): ModelCard => ({
  id, name: id, engine: "mock", engine_name: "Mock", family, place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
});
const krea = model("krea", "krea2");
const flux = model("flux", "flux3");
const plain = model("plain", "krea2", false);

const lora = (id: string, family: string | null, triggers: string[] = [], name = id): Asset => ({
  id, name, kind: "lora", sub_kind: null, family, base: family, bytes: 1000, verified: true, file: `models/lora/${family ?? "other"}/${id}.safetensors`,
  triggers: triggers.map((word) => ({ word, from: "site" })), description: null, cover: false, examples: [], problems: [],
});
const detail = lora("detail", "krea2", ["detail xl"], "Detail");
const style = lora("style", "krea2", ["inkwash"], "Style");
const other = lora("other", "flux3", [], "Other");
const unknown = lora("unknown", null, [], "Unknown");

const section = SECTIONS.find((one) => one.id === "lora");
if (!section) throw new Error("the LoRA section is not found in the sections folder");

beforeEach(() => {
  useLora.setState({ speed: null });
  useCreate.setState({ models: [], modelId: null });
  useFamilies.setState({ phase: "ready" });
  useLora.setState({ entries: [], assets: [detail, style, other, unknown], phase: "ready", error: null, notice: null, recent: [], picker: null, modelKey: null });
});

describe("explicit short-step LoRA profiles", () => {
  const turbo = { ...model("turbo", "krea2-turbo"), engine: "sdcpp" };
  const moss = { ...model("moss", "moss-image-sft"), engine: "sdcpp" };
  const [p, otherP] = profilesFor(turbo);
  const adapter = { ...lora(p.asset, p.family), sha256: p.sha256, bytes: p.bytes };
  const user = lora("user", turbo.family);
  const base: Recipe = { model: turbo.id, prompt: "scene", steps: 11, guidance: 2, sampler: "heun", scheduler: "discrete", raw: { attention: "auto" } };

  it("only advertises optional accelerators with matching exact content in the source catalogue", () => {
    const catalog = JSON.parse(readFileSync("../distribution/components-src/models.json", "utf8")) as {
      files: { id: string; bytes: number; sha256: string; role: string }[];
      families: { id: string; extras?: { file: string; default: boolean }[] }[];
    };
    for (const family of catalog.families) {
      for (const item of profilesFor({ ...turbo, family: family.id })) {
        const files = catalog.files.filter(file => file.id === item.component);
        expect(files).toHaveLength(1);
        expect(files[0]).toMatchObject({ bytes: item.bytes, sha256: item.sha256, role: "lora" });
        expect(family.extras).toContainEqual({ file: item.component, default: false });
      }
    }
    const ph = { ...turbo, id: "ph", family: "p-h3-image" };
    const [profile] = profilesFor(ph);
    expect(profile.steps).toBe(2);
    const asset = { ...lora(profile.asset, ph.family), bytes: profile.bytes, sha256: profile.sha256 };
    const recipe = { ...base, model: ph.id };
    expect(withSpeed(recipe, ph, { model: ph.id, profile }, [asset])).toMatchObject({ steps: 2, guidance: 1, scheduler: "simple", sampler: "euler" });
    expect(restriction(ph.family, ph.defaults, "refine", false)).toBeTruthy();
    expect(restriction("qwen-image-21-uncensored", ph.defaults, "refine", false)).toBeNull();
    expect(restriction("qwen-image-21-uncensored", ph.defaults, "upscale", false)).toBeTruthy();
  });

  it("recalls a custom recipe with an accelerator as-is, without applying a second preset", () => {
    const custom = { ...base, loras: [{ asset: adapter.id, weight: 0.75 }] };
    useLora.getState().recall(custom, [adapter]);
    expect(useLora.getState().speed).toBeNull();
    expect(problemsOf(turbo, [section]).some(issue => issue.blocks)).toBe(false);
    expect(contributed(base, turbo, [section])).toEqual(custom);
    useLora.setState({ speed: { model: turbo.id, profile: p } });
    expect(problemsOf(turbo, [section]).some(issue => issue.blocks)).toBe(true);
  });

  it("uses the tested Fine Manga weight only on Krea Turbo for the exact file", () => {
    const family = "krea2-turbo";
    const sketch = { ...lora("sketch", family), sha256: "142c40804923d419003de9eea0b7e2fd8a8ca69e0e85011f582cb454255e8301" };
    expect(recommendedWeight(sketch, 1.5, family)).toBe(0.4);
    expect(recommendedWeight({ ...sketch, sha256: "different" }, 1.5, family)).toBe(1.5);
    expect(recommendedWeight(sketch, 1.5, "krea2")).toBe(1.5);
  });

  it("offers the two-step IDM edit recipe only for the matching Fibo adapter", () => {
    const fibo = model("fibo", "fibo2-edit-turbo");
    const idm = { ...lora("idm", fibo.family), bytes: 538811072, sha256: "115e574e040a9cd61a5646c84678010ae4142f4929bfbc51314bb2b652d61a45" };
    expect(recommendedEdit(idm, fibo)).toEqual({ steps: "2", guidance: "1" });
    expect(recommendedEdit(idm, turbo)).toBeNull();
    expect(recommendedEdit({ ...idm, sha256: "other" }, fibo)).toBeNull();
    expect(recommendedEdit(undefined, fibo)).toBeNull();
  });

  it("keeps dataset tags out of prompts, even on recall, and respects per-file compatibility", () => {
    const ph = model("ph", "p-h3-image");
    const h3 = { ...lora("style-h3", "minimax-h3-image"), sha256: "1ff65dc8e810abfc282c7dcbfb60906645e7ce5756c7af62ed2998ba21f87186", also_fits: [ph.family],
      triggers: [{ from: "header", word: "unrelated caption" }, { from: "sidecar", word: "activate" }] };
    useCreate.setState({ models: [ph], modelId: ph.id });
    useLora.setState({ assets: [h3] });
    expect(useLora.getState().add({ ...h3, also_fits: [] })?.key).toBe("lora.reason.wrongFamily");
    expect(useLora.getState().add(h3)).toBeNull();
    const message = { model: ph.id, prompt: "lighthouse" };
    const sent = contributed(message, ph, [section]);
    expect(sent.prompt).toBe("lighthouse, activate");
    expect(sent.loras?.[0].weight).toBe(0.9);
    useLora.getState().recall(sent, [h3]);
    expect(problemsOf(ph, [section]).some(issue => issue.blocks)).toBe(false);
    expect(contributed(sent, ph, [section])).toEqual(sent);
    expect(problemsOf(turbo, [section]).some(issue => issue.blocks)).toBe(true);
  });

  it("uses Omni Turbo at four or eight steps for creation and editing, without changing the base model", () => {
    const omni = { ...turbo, id: "omni", family: "qwen-image-21-uncensored" };
    const options = profilesFor(omni);
    expect(options.map(item => item.steps)).toEqual([4, 8]);
    for (const profile of options) {
      const adapter = { ...lora(profile.asset, profile.family), sha256: profile.sha256, bytes: profile.bytes };
      const speed = { model: omni.id, profile };
      const recipe = { ...base, model: omni.id, steps: 35, guidance: 5 };
      for (const operation of ["create", "edit", "refine"] as const) {
        expect(withSpeed({ ...recipe, operation }, omni, speed, [adapter])).toMatchObject({
          operation, steps: profile.steps, guidance: 1, sampler: "euler", scheduler: "simple",
          loras: [{ asset: profile.asset, weight: 1 }],
        });
      }
      expect(withSpeed(recipe, omni, null, [adapter])).toBe(recipe);
      expect(withSpeed(recipe, omni, speed, [{ ...adapter, family: "qwen-image-21" }])).toBe(recipe);
      expect(withSpeed({ ...recipe, operation: "upscale" }, omni, speed, [adapter]).loras).toBeUndefined();
    }
    expect(profilesFor({ ...omni, family: "qwen-image-21" })).toEqual([]);
  });

  it("matches the pinned bytes and SHA, not names, family hints, or a truncated digest", () => {
    expect(profilesFor(turbo).map((one) => one.component)).toEqual(["image-lora-krea2-turbo-3step", "image-lora-krea2-turbo-4step"]);
    expect(profilesFor(moss).map((one) => one.component)).toEqual(["image-lora-moss-sft-3step", "image-lora-moss-sft-4step"]);
    expect(profilesFor({ ...turbo, family: "krea2-raw" })).toEqual([]);
    expect(profilesFor({ ...turbo, place: "cloud" })).toEqual([]);
    expect(profilesFor({ ...turbo, engine: "other" })).toEqual([]);
    expect(installed(p, [adapter])).toBe(true);
    expect(installed(p, [{ ...adapter, sha256: p.asset }])).toBe(false);
    expect(installed(p, [{ ...adapter, bytes: 1 }])).toBe(false);
    expect(installed(otherP, [adapter])).toBe(false);
    expect(useLora.getState().add(adapter)?.key).toBe("lora.speed.managed");
  });

  it("overlays settings without losing a user adapter, supports recall, switch, undo and normal", () => {
    useLora.setState({ assets: [adapter, user], speed: { model: turbo.id, profile: p } });
    useLora.getState().add(user);
    useLora.getState().setWeight(user.id, 0.65);
    const sent = contributed(base, turbo, [section]);
    expect(sent).toEqual({ ...base, steps: 3, guidance: 1, sampler: "euler", scheduler: "simple",
      loras: [{ asset: user.id, weight: 0.65 }, { asset: adapter.id, weight: 1 }] });
    useLora.getState().recall(sent);
    expect(useLora.getState().entries.map((entry) => entry.asset)).toEqual([user.id]);
    const change = useLora.getState().applyModel(moss);
    expect(useLora.getState().speed).toBeNull();
    change?.undo();
    expect(contributed(base, turbo, [section])).toEqual(sent);
    useLora.setState({ assets: [user] });
    expect(problemsOf(turbo, [section]).some((problem) => problem.id === "lora.speed" && problem.blocks)).toBe(true);
    useLora.setState({ speed: null });
    expect(contributed(base, turbo, [section])).toEqual({ ...base, loras: [{ asset: user.id, weight: 0.65 }] });
  });

  it("keeps editing, comparison and larger MOSS canvases out of these recipes", () => {
    const large = { width: 1536, height: 1024 };
    expect(restriction(moss.family, large, null, false)).toBe("lora.speed.size");
    expect(restriction(turbo.family, large, null, false)).toBeNull();
    expect(restriction(turbo.family, large, "refine", false)).toBeTruthy();
    expect(restriction(turbo.family, large, null, true)).toBeTruthy();
    const editing = { ...base, operation: "fill" as const };
    expect(withSpeed(editing, turbo, { model: turbo.id, profile: p }, [adapter])).toBe(editing);
  });

  it("downloads only the selected public profile in one click without enabling it", async () => {
    const status = vi.spyOn(api, "setupStatus").mockResolvedValue({
      ready: true, updates: [], downloadPending: 0, driverOk: true, llamaBuild: "", llamaNote: null,
      modelsDir: "models", freeBytes: 2_000_000_000, active: null,
      gpu: { nvidia: true, cuda13Ok: true, minDriver: 580, minCompute: "7.5", cards: [] },
      firstRun: { passed: true, how: "installed", lowMemory: false, waitsForExit: false },
      components: [p, otherP].map((one) => ({
        id: one.component, name: one.component, delivery: "download" as const, size: one.bytes, bytesOnDisk: 0, spaceNeeded: one.bytes, installed: false,
        purpose: "LoRA", missing: [], requirement: "optional" as const,
      })),
    });
    const download = vi.spyOn(api, "setupDownload").mockImplementation(() => new Promise(() => {}));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(SpeedMode, { model: turbo })));
      expect(download).not.toHaveBeenCalled();
      await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="group"] button')[2].click());
      expect(document.querySelector('[aria-modal="true"]')).toBeNull();
      expect(download).toHaveBeenCalledTimes(1);
      expect(download).toHaveBeenCalledWith([otherP.component]);
      expect(useLora.getState().speed).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      download.mockRestore();
      status.mockRestore();
    }
  });
});

describe("the LoRA section's part of the recipe", () => {
  it("sends the LoRAs that are on, in the stack's order, and keeps the ones that are off out", () => {
    const { add, setWeight, toggle } = useLora.getState();
    add(style);
    add(unknown);
    add(detail);
    setWeight(style.id, 1.25);
    setWeight(unknown.id, 0.5);
    setWeight(detail.id, 0.8);
    toggle(unknown.id);

    const made = formRecipe({ ...useCreate.getState(), prompt: "a cat" }, krea);
    expect(made.loras).toEqual([
      { asset: style.id, weight: 1.25 },
      { asset: detail.id, weight: 0.8 },
    ]);
  });

  it("leaves the recipe as it came while the stack is empty or all off", () => {
    const recipe: Recipe = { model: "krea", prompt: "a cat" };
    expect(contributed(recipe, krea)).toBe(recipe);
    useLora.getState().add(detail);
    useLora.getState().toggle("detail");
    expect(contributed(recipe, krea)).toBe(recipe);
  });

  it("adds the trigger words of the LoRAs that are on, once, and never twice", () => {
    useLora.getState().add(detail);
    useLora.getState().add(style);
    const first = contributed({ model: "krea", prompt: "a cat" }, krea);
    expect(first.prompt).toBe("a cat, detail xl, inkwash");
    const again = contributed({ model: "krea", prompt: first.prompt }, krea);
    expect(again.prompt).toBe("a cat, detail xl, inkwash");
    useLora.getState().toggle("style");
    expect(contributed({ model: "krea", prompt: "a cat" }, krea).prompt).toBe("a cat, detail xl");
  });

  it("names the stack in the closed row and marks a change", () => {
    expect(section.summary(krea)).toBeNull();
    expect(section.changed()).toBe(false);
    useLora.getState().add(detail);
    useLora.getState().add(style);
    useLora.getState().setWeight("detail", 0.8);
    expect(section.summary(krea)).toEqual({ key: "lora.summary", values: { number: 2, list: "Detail 0.8, Style 0.75" } });
    expect(section.changed()).toBe(true);
  });

  it("takes the LoRAs of a past recipe back and switches the section off for a recipe without them", () => {
    recallSections({ model: "krea", loras: [{ asset: "style", weight: 1.25 }, { asset: "gone" }] });
    const { entries } = useLora.getState();
    expect(entries.map((entry) => [entry.asset, entry.name, entry.weight, entry.enabled])).toEqual([["style", "Style", 1.25, true], ["gone", "gone", 0.75, true]]);
    recallSections({ model: "krea" });
    expect(useLora.getState().entries).toEqual([]);
  });
});

describe("the problems of the LoRA section", () => {
  it("blocks on a LoRA of another base and offers to switch it off", () => {
    useLora.getState().add(other);
    const found = problemsOf(krea).filter((one) => one.id.startsWith("lora."));
    expect(found.map((one) => [one.id, one.blocks])).toEqual([["lora.other.family", true]]);
    found[0].fix?.run();
    expect(useLora.getState().entries[0].enabled).toBe(false);
    expect(problemsOf(krea).filter((one) => one.id.startsWith("lora."))).toEqual([]);
  });

  it("blocks on a LoRA that is not installed once the list is read, and not before", () => {
    useLora.getState().recall({ model: "krea", loras: [{ asset: "gone" }] });
    const missing = problemsOf(krea).filter((one) => one.id === "lora.gone.missing");
    expect(missing).toHaveLength(1);
    missing[0].fix?.run();
    expect(useLora.getState().entries).toEqual([]);
    useLora.getState().recall({ model: "krea", loras: [{ asset: "gone" }] });
    useLora.setState({ phase: "loading" });
    expect(problemsOf(krea).filter((one) => one.id === "lora.gone.missing")).toEqual([]);
  });

  it("blocks when the model cannot take LoRAs, and only warns about a LoRA with no base", () => {
    useLora.getState().add(detail);
    expect(problemsOf(plain).filter((one) => one.id.startsWith("lora.")).map((one) => [one.id, one.blocks])).toEqual([["lora.unsupported", true]]);
    useLora.getState().clear();
    useLora.getState().add(unknown);
    expect(problemsOf(krea).filter((one) => one.id.startsWith("lora.")).map((one) => [one.id, one.blocks])).toEqual([["lora.unknown.unknown", false]]);
  });
});

describe("switching the model", () => {
  const states = () => useLora.getState().entries.map((entry) => [entry.asset, entry.enabled, entry.autoOff]);

  it("switches off what the new model cannot take, returns the lines for the form's notice, and its undo puts it back", () => {
    useLora.getState().add(detail);
    useLora.getState().add(other);
    const change = useLora.getState().applyModel(flux);
    expect(states()).toEqual([["detail", false, true], ["other", true, false]]);
    expect(change?.lines).toEqual([{ key: "lora.notice.off", values: { names: "Detail" } }]);
    expect(useLora.getState().notice).toBeNull();
    change?.undo();
    expect(states()).toEqual([["detail", true, false], ["other", true, false]]);
    expect(useLora.getState().modelKey).toBeNull();
  });

  it("does not switch a LoRA off again when the same model is announced after an undo", () => {
    useLora.getState().add(detail);
    useLora.getState().applyModel(flux)?.undo();
    expect(useLora.getState().applyModel(krea)).toBeNull();
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: true, autoOff: false });
  });

  it("brings back by itself only what the model switch turned off, not what the person did", () => {
    useLora.getState().add(detail);
    useLora.getState().add(style);
    useLora.getState().toggle("style");
    useLora.getState().applyModel(flux);
    expect(useLora.getState().entries.map((entry) => entry.enabled)).toEqual([false, false]);
    const change = useLora.getState().applyModel(krea);
    expect(useLora.getState().entries.map((entry) => [entry.asset, entry.enabled])).toEqual([["detail", true], ["style", false]]);
    expect(change?.lines).toEqual([{ key: "lora.notice.back", values: { names: "Detail" } }]);
  });

  it("switches everything off for a model without LoRA support and says nothing when nothing changes", () => {
    expect(useLora.getState().applyModel(krea)).toBeNull();
    useLora.getState().add(detail);
    expect(useLora.getState().applyModel(krea)).toBeNull();
    useLora.getState().applyModel(plain);
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
  });

  it("lets the person undo the coming back too, and the LoRA stays switched off by the model", () => {
    useLora.getState().add(detail);
    useLora.getState().applyModel(flux);
    const change = useLora.getState().applyModel(krea);
    expect(change?.lines).toEqual([{ key: "lora.notice.back", values: { names: "Detail" } }]);
    change?.undo();
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
  });

  it("does nothing while the model is not in the list", () => {
    useLora.getState().add(detail);
    useLora.getState().applyModel(flux);
    expect(useLora.getState().applyModel(undefined)).toBeNull();
    expect(useLora.getState().entries[0]).toMatchObject({ enabled: false, autoOff: true });
    expect(useLora.getState().modelKey).toBe("flux|flux3|true");
  });

  it("leaves a LoRA with no known base on", () => {
    const { entries, off } = reconcile([entryOf(unknown)], flux);
    expect(off).toEqual([]);
    expect(entries[0].enabled).toBe(true);
  });
});

describe("reading the installed LoRAs", () => {
  it("runs once more a load asked while one is in flight, so the later answer wins", async () => {
    let release: (assets: Asset[]) => void = () => undefined;
    const spy = vi.spyOn(art, "assets")
      .mockImplementationOnce(() => new Promise<Asset[]>((resolve) => { release = resolve; }))
      .mockResolvedValueOnce([detail]);
    useLora.setState({ assets: [], phase: "idle" });
    useLora.getState().add(style);
    const first = useLora.getState().load();
    void useLora.getState().load();
    release([detail, style]);
    await first;
    expect(spy).toHaveBeenCalledTimes(2);
    expect(useLora.getState().assets.map((one) => one.id)).toEqual(["detail"]);
    expect(problemsOf(krea).map((one) => one.id)).toContain("lora.style.missing");
    spy.mockRestore();
  });
});

describe("trigger words", () => {
  it("matches a whole phrase in any case and never a part of a longer word", () => {
    expect(hasWord("a cat, Detail XL, sunny", "detail xl")).toBe(true);
    expect(hasWord("a cat, detail xlarge", "detail xl")).toBe(false);
    expect(hasWord("a cat in ink", "ink")).toBe(true);
    expect(hasWord("a cat in inkwell", "ink")).toBe(false);
    expect(hasWord("cat (ink)", "ink")).toBe(true);
  });

  it("appends only the missing words, each once, whatever the case", () => {
    expect(withTriggers("a cat, INK", ["ink", "wash", "Wash"])).toEqual({ prompt: "a cat, INK, wash", added: ["wash"] });
    expect(withTriggers("a cat,", ["ink"])).toEqual({ prompt: "a cat, ink", added: ["ink"] });
    expect(withTriggers("a cat, ink", ["ink"])).toEqual({ prompt: "a cat, ink", added: [] });
    expect(withTriggers("", ["ink"]).prompt).toBe("ink");
  });

  it("takes a word out with the comma it leaves", () => {
    expect(withoutWord("a cat, ink, sunny", "ink")).toBe("a cat, sunny");
    expect(withoutWord("ink, a cat", "ink")).toBe("a cat");
    expect(withoutWord("a cat, ink", "ink")).toBe("a cat");
    expect(withoutWord("a cat", "ink")).toBe("a cat");
    expect(withoutWord("ink", "ink")).toBe("");
    expect(withoutWord("a ink b", "ink")).toBe("a b");
  });

  it("leaves blank lines and runs of spaces of the rest of the prompt as written", () => {
    expect(withoutWord("a portrait of a fox\n\nlighting:  soft rim light, inkwash", "inkwash")).toBe("a portrait of a fox\n\nlighting:  soft rim light");
    expect(withoutWord("a  fox\n\nink,\nsunny  day", "ink")).toBe("a  fox\n\n\nsunny  day");
  });
});

describe("what is removed can be taken back", () => {
  it("puts a removed LoRA back at its place with its weight and switch", () => {
    useLora.getState().add(detail);
    useLora.getState().add(style);
    useLora.getState().add(other);
    useLora.getState().setWeight("style", 1.5);
    useLora.getState().toggle("style");
    useLora.getState().remove("style");
    expect(useLora.getState().entries.map((entry) => entry.asset)).toEqual(["detail", "other"]);
    expect(useLora.getState().notice).toMatchObject({ names: ["Style"] });
    useLora.getState().undo();
    expect(useLora.getState().entries.map((entry) => [entry.asset, entry.weight, entry.enabled])).toEqual([["detail", 0.75, true], ["style", 1.5, false], ["other", 0.75, true]]);
    expect(useLora.getState().notice).toBeNull();
  });

  it("puts the whole stack back after Clear, without doubling one added since", () => {
    useLora.getState().add(detail);
    useLora.getState().add(style);
    useLora.getState().clear();
    expect(useLora.getState().entries).toEqual([]);
    useLora.getState().add(style);
    useLora.getState().undo();
    expect(useLora.getState().entries.map((entry) => entry.asset)).toEqual(["detail", "style"]);
  });

  it("says nothing when there is nothing to clear", () => {
    useLora.getState().clear();
    expect(useLora.getState().notice).toBeNull();
  });

  it("names both sides of a switch that turns some off and others on, and undo reverses both", () => {
    useLora.getState().add(detail);
    useLora.getState().applyModel(flux);
    useLora.getState().add(other);
    const change = useLora.getState().applyModel(krea);
    expect(useLora.getState().entries.map((entry) => [entry.asset, entry.enabled])).toEqual([["detail", true], ["other", false]]);
    expect(change?.lines).toEqual([{ key: "lora.notice.off", values: { names: "Other" } }, { key: "lora.notice.back", values: { names: "Detail" } }]);
    change?.undo();
    expect(useLora.getState().entries.map((entry) => [entry.asset, entry.enabled])).toEqual([["detail", false], ["other", true]]);
  });
});

describe("the picker's list", () => {
  it("opens compatible downloads from an empty section only for the still-selected model", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const studio = useStore.getState();
    const models = useModels.getState();
    let release!: (sources: SourceInfo[]) => void;
    const sources = vi.spyOn(catalog, "sources").mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const search = vi.spyOn(catalog, "search").mockResolvedValue({ items: [], next: null });
    useStore.setState({ section: "create", setSection: section => useStore.setState({ section }) });
    useModels.setState({ sources: [] });
    useCreate.setState({ models: [krea, flux], modelId: krea.id });
    useLora.setState({ assets: [] });
    try {
      act(() => root.render(createElement(Picker, { quick: false, inline: true })));
      const browse = host.querySelector<HTMLButtonElement>(".lr-state button")!;
      act(() => browse.click());
      act(() => useCreate.setState({ modelId: flux.id }));
      await act(async () => { release([{ id: "civitai", many_families: true, sorts: ["downloads"], periods: true, adult_toggle: true } as SourceInfo]); });
      expect(search).not.toHaveBeenCalled();
      expect(useStore.getState().section).toBe("create");
      await act(async () => browse.click());
      expect(search).toHaveBeenCalledTimes(1);
      const query = new URLSearchParams(search.mock.calls[0][0]);
      expect(query.get("family")).toBe(flux.family);
      expect(query.get("kind")).toBe("lora");
      expect(useStore.getState().section).toBe("models");
    } finally {
      act(() => root.unmount());
      useModels.setState(models, true);
      useStore.setState(studio, true);
      search.mockRestore();
      sources.mockRestore();
    }
  });

  it("updates the compatible category on a model switch and filters by the installed folder", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    useCreate.setState({ models: [krea, flux], modelId: krea.id });
    try {
      act(() => root.render(createElement(Picker, { quick: false, inline: true })));
      const filter = host.querySelector<HTMLSelectElement>(".cr-category")!;
      const choose = (value: string) => act(() => { filter.value = value; filter.dispatchEvent(new Event("change", { bubbles: true })); });
      choose("compatible");
      expect(host.querySelectorAll(".lr-card")).toHaveLength(2);
      act(() => useCreate.setState({ modelId: flux.id }));
      expect(host.querySelectorAll(".lr-card")).toHaveLength(1);
      expect(host.querySelector(".lr-card")?.textContent).toContain("Other");
      choose("folder:krea2");
      expect(host.querySelectorAll(".lr-card")).toHaveLength(2);
      expect(host.querySelectorAll(".lr-card.grey")).toHaveLength(2);
      const incompatible = host.querySelector<HTMLButtonElement>(".lr-card.grey")!;
      expect(incompatible.getAttribute("aria-disabled")).toBe("true");
      act(() => incompatible.click());
      expect(useLora.getState().entries).toEqual([]);
      expect(host.querySelector(".lr-reason[role=status]")).not.toBeNull();
      act(() => useCreate.setState({ modelId: null }));
      expect(host.querySelector(".lr-reason[role=status]")).toBeNull();
      choose("compatible");
      expect(host.querySelectorAll(".lr-card")).toHaveLength(0);
      act(() => useCreate.setState({ modelId: krea.id }));
      expect(host.querySelectorAll(".lr-card")).toHaveLength(2);
    } finally {
      act(() => root.unmount());
    }
  });

  it("filters inline favorites without editing the stack and remembers them after reopening", () => {
    useLora.setState({ favorites: [] });
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(createElement(Picker, { quick: false, inline: true })));
      const favorite = host.querySelector<HTMLButtonElement>(".lr-favorite-tile > .cr-icon")!;
      act(() => favorite.click());
      expect(useLora.getState().entries).toEqual([]);
      const first = useLora.getState().favorites;
      expect(first).toHaveLength(1);
      act(() => { useLora.setState({ favorites: [] }); useLora.getState().loadRecent(); });
      expect(useLora.getState().favorites).toEqual(first);
      act(() => host.querySelector<HTMLButtonElement>(".lr-favorites")!.click());
      expect(host.querySelectorAll(".lr-card")).toHaveLength(1);
      act(() => useLora.getState().toggleFavorite(first[0]));
      expect(host.querySelectorAll(".lr-card")).toHaveLength(0);
    } finally {
      act(() => root.unmount());
      localStorage.removeItem("art-studio:lora-favorites");
    }
  });
  it("moves option focus with the cursor and applies the highlighted LoRA, never the previous row", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    useCreate.setState({ models: [krea], modelId: krea.id });
    useLora.setState({ picker: { quick: true } });
    try {
      await act(async () => root.render(createElement(Picker, { quick: true })));
      const rows = host.querySelectorAll<HTMLButtonElement>('[role="option"]');
      act(() => rows[0].focus());
      const press = (key: string, isComposing = false) => act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true }));
      });
      press("ArrowDown");
      expect(document.activeElement).toBe(rows[1]);
      expect(rows[1].getAttribute("aria-selected")).toBe("true");
      press("Enter", true);
      expect(useLora.getState().entries).toEqual([]);
      press("Enter");
      expect(useLora.getState().entries.map(entry => entry.asset)).toEqual([style.id]);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("applies the first result from the search field after ArrowDown during loading", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let resolveAssets!: (assets: Asset[]) => void;
    const response = new Promise<Asset[]>((resolve) => { resolveAssets = resolve; });
    const assets = vi.spyOn(art, "assets").mockReturnValueOnce(response);
    try {
      useCreate.setState({ models: [krea], modelId: krea.id });
      useLora.setState({ assets: [], phase: "idle", picker: { quick: true } });
      const loading = useLora.getState().load();
      await act(async () => root.render(createElement(Picker, { quick: true })));
      const search = host.querySelector("input");
      if (!search) throw new Error("LoRA picker did not render its search field");
      expect(document.activeElement).toBe(search);
      expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();

      act(() => {
        search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(useLora.getState().entries).toEqual([]);
      expect(useLora.getState().picker).toEqual({ quick: true });

      await act(async () => {
        resolveAssets([detail, style]);
        await loading;
      });
      expect(document.activeElement).toBe(search);
      expect(host.querySelector('[role="option"][aria-selected="true"] b')?.textContent).toBe(detail.name);
      act(() => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(useLora.getState().entries.map((entry) => entry.asset)).toEqual([detail.id]);
      expect(useLora.getState().picker).toBeNull();
    } finally {
      act(() => root.unmount());
      assets.mockRestore();
      host.remove();
    }
  });

  it("keeps the picker open and explains a refusal after the active model changed", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const add = useLora.getState().add;
    try {
      useCreate.setState({ models: [krea, flux], modelId: krea.id });
      useLora.setState({ picker: { quick: true } });
      await act(async () => root.render(createElement(Picker, { quick: true })));
      const staleChoice = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((row) => row.querySelector("b")?.textContent === "Detail");
      if (!staleChoice) throw new Error("LoRA fixture did not show the compatible option");
      useLora.setState({ add: (asset) => {
        useCreate.setState({ modelId: flux.id });
        return add(asset);
      } });
      act(() => staleChoice.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(useLora.getState().picker).toEqual({ quick: true });
      expect(useLora.getState().entries).toEqual([]);
      expect(useLora.getState().recent).toEqual([]);
      expect(host.querySelector('[aria-live="polite"] .bad')?.textContent).toBe(
        en.lora.reason.wrongFamily.replace("{{base}}", "krea2").replace("{{model}}", "flux"),
      );
    } finally {
      act(() => root.unmount());
      useLora.setState({ add });
      host.remove();
    }
  });

  it("rechecks the active model before toggling an existing entry from a stale option", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      useCreate.setState({ models: [krea, flux], modelId: krea.id });
      useLora.getState().add(detail);
      useLora.getState().toggle(detail.id);
      const { entries } = useLora.getState();
      useLora.setState({ picker: { quick: true } });
      await act(async () => root.render(createElement(Picker, { quick: true })));
      const option = host.querySelector('[role="option"][aria-selected="true"]');
      expect(option?.querySelector("b")?.textContent).toBe("Detail");
      act(() => {
        useCreate.setState({ modelId: flux.id });
        option?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(useLora.getState().entries).toBe(entries);
      expect(useLora.getState().picker).toEqual({ quick: true });
      expect(host.querySelector('[aria-live="polite"] .bad')?.textContent).toBe(
        en.lora.reason.wrongFamily.replace("{{base}}", "krea2").replace("{{model}}", "flux"),
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("lets keyboard and mouse users inspect an incompatible row without applying it", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      useCreate.setState({ models: [krea, flux], modelId: krea.id });
      useLora.setState({ picker: { quick: true } });
      await act(async () => root.render(createElement(Picker, { quick: true })));
      const search = host.querySelector("input");
      const press = (key: string) => act(() => search?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
      const selected = () => host.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]');
      const apply = () => host.querySelector<HTMLButtonElement>(".lr-apply");

      expect(selected()?.querySelector("b")?.textContent).toBe("Detail");
      press("ArrowRight");
      const grey = selected();
      const reason = en.lora.reason.wrongFamily.replace("{{base}}", "flux3").replace("{{model}}", "krea");
      expect(grey?.querySelector("b")?.textContent).toBe("Other");
      expect(grey?.classList.contains("grey")).toBe(true);
      expect(grey?.querySelector("small")?.textContent).toBe(reason);
      expect(apply()?.disabled).toBe(true);
      press("Enter");
      expect(host.querySelector('[aria-live="polite"] .bad')?.textContent).toBe(reason);
      expect(useLora.getState().entries).toEqual([]);
      expect(useLora.getState().picker).toEqual({ quick: true });

      press("ArrowDown");
      expect(selected()?.querySelector("b")?.textContent).toBe("Unknown");
      expect(selected()?.classList.contains("grey")).toBe(false);
      expect(host.querySelector(".lr-detail .lr-reason:not(.bad)")?.textContent).toBe(en.lora.reason.unknown);
      expect(apply()?.disabled).toBe(false);

      act(() => grey?.click());
      expect(host.querySelector(".lr-detail .lr-reason.bad")?.textContent).toBe(reason);
      act(() => apply()?.click());
      expect(useLora.getState().entries).toEqual([]);
      expect(useLora.getState().picker).toEqual({ quick: true });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("refusing an incompatible LoRA leaves the selected stack untouched", () => {
    useCreate.setState({ models: [krea, plain, flux], modelId: krea.id });
    const { add, setWeight, toggle } = useLora.getState();
    expect(add(detail)).toBeNull();
    expect(add(style)).toBeNull();
    setWeight(detail.id, 0.64);
    setWeight(style.id, 1.25);
    toggle(style.id);
    const { entries, recent } = useLora.getState();
    expect(entries.map(({ asset, weight, triggers, enabled }) => [asset, weight, triggers, enabled])).toEqual([
      [detail.id, 0.64, ["detail xl"], true],
      [style.id, 1.25, ["inkwash"], false],
    ]);

    expect(add(other)).toEqual({ key: "lora.reason.wrongFamily", values: { base: other.base, model: krea.name } });
    expect(useLora.getState().entries).toBe(entries);
    // Change only the selection to isolate admission from model-switch reconciliation.
    useCreate.setState({ modelId: plain.id });
    expect(add(lora("extra", krea.family))).toEqual({ key: "lora.reason.unsupported", values: { model: plain.name } });
    expect(useLora.getState().entries).toBe(entries);
    expect(useLora.getState().recent).toBe(recent);

    useCreate.setState({ modelId: krea.id });
    expect(add(unknown)).toBeNull();
    useCreate.getState().set({ modelId: flux.id });
    expect(useLora.getState().entries.map(({ asset, weight, triggers, enabled }) => [asset, weight, triggers, enabled])).toEqual([
      [detail.id, 0.64, ["detail xl"], false],
      [style.id, 1.25, ["inkwash"], false],
      [unknown.id, 0.75, [], true],
    ]);
    expect(add(other)).toBeNull();
    expect(useLora.getState().entries.at(-1)).toMatchObject({ asset: other.id, enabled: true });
  });

  it("lists the model's family first, with compatible recent ones ahead and the other fits preserved", () => {
    const names = (recent: string[], text = "") => pickerItems([other, detail, style, unknown], krea, text, recent).map((pick) => [pick.asset.id, pick.fit]);
    expect(names([])).toEqual([["detail", "ok"], ["style", "ok"], ["other", "wrong_family"], ["unknown", "unknown"]]);
    expect(names(["other", "unknown", "style"])).toEqual([["style", "ok"], ["detail", "ok"], ["other", "wrong_family"], ["unknown", "unknown"]]);
    expect(names([], "inkwash")).toEqual([["style", "ok"]]);
    expect(names([], "flux3")).toEqual([["other", "wrong_family"]]);
    expect(pickerItems([detail], plain, "", [detail.id])).toEqual([{ asset: detail, fit: "unsupported" }]);
  });

  it("groups by folder under a labelled recent group and walks the groups", () => {
    const loose: Asset = { ...lora("loose", "krea2", [], "Loose"), file: "models/lora/loose.safetensors" };
    expect(folderOf(detail)).toBe("krea2");
    expect(folderOf(loose)).toBe("");
    expect(folderOf({ ...detail, file: "models/lora/krea2/deep/one.safetensors" })).toBe("krea2/deep");
    const groups = pickerGroups([other, detail, style, unknown, loose], krea, "", ["style", "gone"]);
    expect(groups.map((group) => [group.id, group.recent, group.picks.map((pick) => pick.asset.id)])).toEqual([
      ["recent", true, ["style"]],
      ["folder:", false, ["loose"]],
      ["folder:krea2", false, ["detail"]],
      ["other:flux3", false, ["other"]],
      ["other:other", false, ["unknown"]],
    ]);
    expect(groupJump(groups, 0, 1)).toBe(1);
    expect(groupJump(groups, 1, 1)).toBe(2);
    expect(groupJump(groups, 2, -1)).toBe(1);
    expect(groupJump(groups, 0, -1)).toBe(0);
    expect(groupJump(groups, 2, 1)).toBe(3);
    expect(groupJump(groups, 3, 1)).toBe(4);
    expect(groupJump(groups, 4, 1)).toBe(4);
  });

  it("keeps a saved stack row visible after a base switch and after its file disappears", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    function Form() {
      const picked = useCreate((s) => s.models.find((card) => card.id === s.modelId));
      return createElement(Fragment, null, createElement(Body, { model: picked }), createElement(Picker, { quick: true }));
    }
    const choices = () => [...host.querySelectorAll('[role="option"] b')].map((one) => one.textContent);
    const stack = () => host.querySelector(".lr-stack")?.textContent;
    try {
      useCreate.setState({ models: [krea, flux], modelId: krea.id });
      useLora.getState().recall({ model: krea.id, loras: [{ asset: detail.id, weight: 0.64 }] });
      await act(async () => root.render(createElement(Form)));
      expect(choices()).toEqual(["Detail", "Style", "Other", "Unknown"]);
      act(() => useCreate.getState().set({ modelId: flux.id }));
      expect(choices()).toEqual(["Other", "Detail", "Style", "Unknown"]);
      expect(host.querySelector('[role="option"].grey small')?.textContent).toBe(
        en.lora.reason.wrongFamily.replace("{{base}}", "krea2").replace("{{model}}", "flux"),
      );
      expect(stack()).toContain(en.lora.badge.incompatible);
      expect(useLora.getState().entries[0]).toMatchObject({ asset: detail.id, weight: 0.64, enabled: false });
      act(() => useCreate.getState().set({ modelId: krea.id }));
      expect(choices()).toEqual(["Detail", "Style", "Other", "Unknown"]);
      expect(useLora.getState().entries[0].enabled).toBe(true);
      act(() => useLora.setState({ assets: [style, other] }));
      expect(choices()).toEqual(["Style", "Other"]);
      expect(stack()).toContain(en.lora.badge.missing);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("starts new rows at the item, family, or fallback weight in that order", () => {
    const overview = useFamilies.getState().overview;
    const own: Asset = { ...detail, examples: [{
      n: 0, url: "https://example.test/example.png", prompt: null, negative: null, width: null, height: null, adult_level: 0,
      params: { loras: [{ name: "Style", weight: 2 }, { name: "Detail", weight: 0.52 }] },
    }] };
    try {
      useFamilies.setState({ overview: { families: [{ id: krea.family, lora_weight: 1.5 }] } as Overview });
      useLora.getState().add(own);
      useLora.getState().add(style);
      useLora.getState().add(other);
      expect(useLora.getState().entries.map((one) => one.weight)).toEqual([0.52, 1.5, 0.75]);
    } finally {
      useFamilies.setState({ overview });
    }
  });

  it("reads the stand of a LoRA to a model as the service does", () => {
    expect(fitOf(krea, "krea2")).toBe("ok");
    expect(fitOf(krea, "flux3")).toBe("wrong_family");
    expect(fitOf(krea, null)).toBe("unknown");
    expect(fitOf(plain, "krea2")).toBe("unsupported");
    expect(fitOf(undefined, "flux3")).toBe("ok");
  });
});
