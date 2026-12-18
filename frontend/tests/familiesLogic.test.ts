import { describe, expect, it } from "vitest";
import type { FamilyView, Overview, PartFile, SetView, Variant } from "../src/lib/families";
import { absent, chosenVariant, compatMark, consentFor, consentOfFamily, consentOfSet, consentOfUpdate, countOf, criteriaOf, engineNeed, familyOf, fitMark, isEmpty, leastGb, mergeEngines, quantAsk, OWN_SETTINGS, quantMark, recommendedIn, slotChoices, stopsOf, usableCard, wantedOf } from "../src/components/models/familiesLogic";
import { categoryLabel, matchesCatalogue } from "../src/components/models/catalogueSearch";
import i18next from "i18next";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";

const GIB = 1024 ** 3;
const file = (id: string, presence: PartFile["presence"], bytes = 100, extra: Partial<PartFile> = {}): PartFile =>
  ({ id, name: id, role: "diffusion", slot: null, quant: null, bytes, file: id, presence, required: true, ...extra });
const variant = (quant: string, files: PartFile[], extra: Partial<Variant> = {}): Variant =>
  ({ quant, format: "q4", bytes: files.reduce((n, f) => n + f.bytes, 0), files, need: { resident_bytes: 0, swap_bytes: 0 }, fit: "fits", offload: null, installed: false, picked: false, ...extra });

const q4 = variant("Q4", [file("m-q4", "missing", 400, { quant: "Q4" })], { picked: true });
const q8 = variant("Q8", [file("m-q8", "installed", 800, { quant: "Q8" })], { installed: true });
const encoder = file("enc", "missing", 50, { role: "text_encoder", slot: "text_encoder" });
const vae = file("vae", "installed", 30, { role: "vae", slot: "vae" });

const family = (extra: Partial<FamilyView> = {}): FamilyView => ({
  id: "fam", name: "Fam", engine: "e", compat: { state: "works", reason: "works", text: "ok" }, licence: { name: "Apache-2.0", url: null }, access: "open", original_access: null,
  can: [], defaults: { steps: 8, guidance: null, sampler: null, width: null, height: null, size_multiple: null }, lora_weight: 1, memory_min_bytes: 6 * GIB,
  variants: [q4, q8], slots: [], pick: { quant: "Q4", reason: "largest_that_fits", text: "x", fit: "fits", need: { resident_bytes: 0, swap_bytes: 0 }, offload: null },
  files: [q4.files[0], encoder, vae], files_total: 3, files_on_disk: 1, complete: false, missing: [q4.files[0], encoder], missing_bytes: 450, blocking: [], ...extra,
});

const overview = (families: FamilyView[], sets: SetView[] = [], extra: Partial<Overview> = {}): Overview => ({
  schema_version: 1, revision: 1, updated: null, origin: "shipped", checked_at: null, refused: null, vram_bytes: 12 * GIB, recommended_set: null, formats: [], lora_any_format: "", families, sets,
  on_disk_bytes: 0, free_bytes: 10_000, url: "", offline: false, ...extra,
});

describe("fitness of a model on this card", () => {
  it("maps every fit state to a mark with a text of the window", () => {
    for (const fit of ["fits", "fits_with_swap", "fits_with_offload", "does_not_fit", "no_card"] as const) {
      const mark = fitMark(fit);
      const [, , name] = String(mark.key).split(".");
      expect(Object.keys(en.models.fit)).toContain(name);
    }
    expect(fitMark("does_not_fit").tone).toBe("bad");
    expect(fitMark("fits_with_offload").tone).toBe("warn");
    expect(fitMark("fits").tone).toBe("good");
  });

  it("names the three compatibility states with texts that exist", () => {
    for (const state of ["works", "installs_wont_run", "not_supported"] as const) {
      const [, , name] = String(compatMark(state).key).split(".");
      expect(Object.keys(en.models.compat)).toContain(name);
    }
    expect(compatMark("not_supported").tone).toBe("bad");
  });

  it("says at least N GB in the whole gigabytes cards are sold by", () => {
    expect(leastGb(6 * GIB)).toBe(6);
    expect(leastGb(6 * GIB - GIB / 2)).toBe(6);
    expect(leastGb(null)).toBeNull();
    expect(leastGb(0)).toBeNull();
  });
});

describe("N of M files and the missing parts", () => {
  it("counts the files on disk against the files the model needs", () => {
    expect(countOf(family())).toEqual({ done: 1, total: 3, complete: false });
  });

  it("lists as missing only a file that is not at its place at all", () => {
    expect(absent([file("a", "missing"), file("b", "outdated"), file("c", "installed"), file("d", "unrecognised")]).map((one) => one.id)).toEqual(["a"]);
  });

  it("stops a launch on a missing required part, naming the slot and the download that fetches it", () => {
    const stops = stopsOf(family({ blocking: [{ slot: "text_encoder", text: "Fam needs a file: Text encoder" }] }));
    expect(stops).toEqual([{ slot: "text_encoder", text: "Fam needs a file: Text encoder", ids: ["enc"] }]);
    expect(stopsOf(family())).toEqual([]);
    expect(stopsOf(null)).toEqual([]);
  });

  it("fetches the first file of a one-of group that stops the launch, though no file of the group is required", () => {
    const tae = file("tae", "missing", 10, { role: "vae", slot: "tae", required: false });
    const looseVae = file("vae", "missing", 30, { role: "vae", slot: "vae", required: false });
    const stops = stopsOf(family({ files: [q4.files[0], looseVae, tae], missing: [q4.files[0], looseVae, tae], blocking: [{ slot: "vae", text: "Fam needs a file: VAE" }] }));
    expect(stops).toEqual([{ slot: "vae", text: "Fam needs a file: VAE", ids: ["vae"] }]);
  });

  it("offers the files of a slot that has more than one to take from", () => {
    const other = file("enc2", "missing", 70, { slot: "text_encoder", role: "text_encoder" });
    const found = slotChoices(family({ slots: [{ slot: "text_encoder", role: "text_encoder", label: "Text encoder", required: true, one_of: null, default: true, encoder: null, choices: [encoder, other] }] }));
    expect(found).toHaveLength(1);
    expect(found[0].taken?.id).toBe("enc");
    expect(found[0].others.map((one) => one.id)).toEqual(["enc2"]);
    const unused = slotChoices(family({ files: [q4.files[0]], slots: [{ slot: "text_encoder", role: "text_encoder", label: "Text encoder", required: false, one_of: null, default: false, encoder: null, choices: [encoder, other] }] }));
    expect(unused[0].taken).toBeNull();
    expect(unused[0].others.map((one) => one.id)).toEqual(["enc", "enc2"]);
    expect(slotChoices(family({ slots: [{ slot: "vae", role: "vae", label: "VAE", required: true, one_of: null, default: true, encoder: null, choices: [vae] }] }))).toEqual([]);
  });
});

describe("the choice of a quantization", () => {
  it("marks the one for this card and the one on disk", () => {
    expect(quantMark(q4)).toBe("picked");
    expect(quantMark(q8)).toBe("installed");
    expect(quantMark(variant("Q5", []))).toBeNull();
  });

  it("takes the person's choice when it is a variant of the family and the program's pick otherwise", () => {
    expect(chosenVariant(family(), "Q8")?.quant).toBe("Q8");
    expect(chosenVariant(family(), "Q2")?.quant).toBe("Q4");
    expect(chosenVariant(family(), null)?.quant).toBe("Q4");
  });

  it("asks for a quantization only when it is not the program's own pick", () => {
    expect(quantAsk(family(), "Q8")).toBe("Q8");
    expect(quantAsk(family(), "Q4")).toBeUndefined();
    expect(quantAsk(family(), null)).toBeUndefined();
  });

  it("states what the card shows as criteria for the chosen quantization", () => {
    expect(criteriaOf(family(), "Q8")).toEqual({ bytes: 800, quant: "Q8", licence: "Apache-2.0", onRequest: false, steps: 8 });
  });
});

describe("the question before a download", () => {
  it("sums only what is missing and says whether the free space holds it", () => {
    const small = consentFor({ free_bytes: 400 }, { family: "fam" }, "Fam", [file("a", "missing", 300), file("b", "installed", 900), file("c", "missing", 200)]);
    expect(small).toMatchObject({ bytes: 500, free: 400, fits: false, files: ["a", "c"] });
    expect(consentFor({ free_bytes: 500 }, { family: "fam" }, "Fam", [file("a", "missing", 500)]).fits).toBe(true);
    expect(consentFor({ free_bytes: null }, { family: "fam" }, "Fam", [file("a", "missing", 500)])).toMatchObject({ free: null, fits: null });
  });

  it("reports terms for the families whose files are selected for download", () => {
    const starter = family({ original_access: "on_request" });
    const installed = family({ id: "installed", files: [vae] });
    const noDownload = family({ id: "other", files: [file("elsewhere", "missing")] });
    const set = { id: "s", name: "Set", families: [starter.id, installed.id, noDownload.id], missing: [encoder] } as SetView;
    const catalogue = overview([starter, installed, noDownload], [set]);
    expect(consentOfSet(catalogue, set).modelTerms).toEqual([
      { id: starter.id, name: starter.name, licence: starter.licence, access: "open", original_access: "on_request" },
    ]);
    expect(consentOfFamily(catalogue, starter, null, [encoder.id]).modelTerms.map(({ id }) => id)).toEqual([starter.id]);
    expect(consentOfFamily(catalogue, starter, null, [vae.id]).modelTerms).toEqual([]);
  });

  it("words one file in the singular in English and Russian, from the real locale files", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en }, ru: { translation: ru } }, interpolation: { escapeValue: false } });
    expect(i18n.t("models.families.consentSize", { count: 1, size: "300 B" })).toBe("1 file, 300 B to download.");
    expect(i18n.t("models.families.filesOf", { done: 2, count: 3 })).toBe("2 of 3 files on disk");
    expect(i18n.t("create.parts.summaryDone", { count: 1 })).toBe("1 file on disk");
    expect(i18n.t("models.families.steps", { count: 1 })).toBe("1 step by default");
    expect(i18n.t("models.families.consentAtLeast", { count: 1, lng: "ru", size: "1 B" })).toMatch(/^Не меньше 1 файла,/);
    expect(i18n.t("models.families.consentAtLeast", { count: 5, lng: "ru", size: "1 B" })).toMatch(/^Не меньше 5 файлов,/);
  });

  it("narrows to the named parts and asks for the other quantization by name", () => {
    const one = consentOfFamily(overview([family()]), family(), null, ["enc"]);
    expect(one.ask).toEqual({ family: "fam", only: ["enc"] });
    expect(one.bytes).toBe(50);
    expect(one.exact).toBe(true);
    const other = consentOfFamily(overview([family()]), family(), "Q8");
    expect(other.ask).toEqual({ family: "fam", quant: "Q8" });
    expect(other).toMatchObject({ exact: false, bytes: 0 });
  });
});

describe("a family at the quantization the person chose", () => {
  it("is exact at the program's pick: the service's own file list", () => {
    const pick = wantedOf(family(), null);
    expect(pick.exact).toBe(true);
    expect(pick.missing.map((one) => one.id)).toEqual(["m-q4", "enc"]);
    expect(pick).toMatchObject({ done: 1, total: 3, complete: false, missingBytes: 450 });
    expect(wantedOf(family(), "Q4").exact).toBe(true);
  });

  it("knows only the variant's own files at another quantization, because the service chooses the shared parts again", () => {
    const other = wantedOf(family(), "Q8");
    expect(other.exact).toBe(false);
    expect(other.files.map((one) => one.id)).toEqual(["m-q8"]);
    expect(other.files.some((one) => one.id === "enc")).toBe(false);
  });

  it("never sends per-part ids for another quantization, which the service would refuse as unknown_file", () => {
    const asked = consentOfFamily(overview([family()]), family(), "Q8", ["enc"]);
    expect(asked.ask).toEqual({ family: "fam", quant: "Q8" });
    expect(asked.exact).toBe(false);
    expect(isEmpty(asked)).toBe(true);
  });

  it("asks the lower bound of the variant's own missing files at another quantization", () => {
    const own = variant("Q6", [file("m-q6", "missing", 600, { quant: "Q6" })]);
    const asked = consentOfFamily(overview([family({ variants: [q4, own] })]), family({ variants: [q4, own] }), "Q6");
    expect(asked).toMatchObject({ bytes: 600, files: ["m-q6"], exact: false });
  });
});

describe("the engine builds of an install", () => {
  const cards = [{ family: "fam", components: ["sd-engine-cuda12", "cuda12-runtime", "m-q4", "enc"] }, { family: "other", components: ["x"] }];
  const components = [
    { id: "sd-engine-cuda12", name: "Engine", size: 700, installed: false },
    { id: "cuda12-runtime", name: "Runtime", size: 300, installed: true },
    { id: "m-q4", name: "m-q4", size: 400, installed: false },
  ];

  it("takes the family's cards' downloads that are not its files and are not on disk", () => {
    expect(engineNeed(family(), cards, components)).toEqual([{ id: "sd-engine-cuda12", name: "Engine", size: 700 }]);
  });

  it("adds them to the size and the free-space check, except for a single named part", () => {
    const need = engineNeed(family(), cards, components);
    const all = consentOfFamily(overview([family()], [], { free_bytes: 1000 }), family(), null, undefined, need);
    expect(all).toMatchObject({ bytes: 1150, fits: false });
    expect(all.files[0]).toBe("Engine");
    const part = consentOfFamily(overview([family()], [], { free_bytes: 1000 }), family(), null, ["enc"], need);
    expect(part).toMatchObject({ bytes: 50, fits: true });
  });

  it("counts a build shared by two families of a set once", () => {
    const merged = mergeEngines([[{ id: "a", name: "A", size: 5 }], [{ id: "a", name: "A", size: 5 }, { id: "b", name: "B", size: 7 }]]);
    expect(merged.map((one) => one.id)).toEqual(["a", "b"]);
  });
});

describe("the update of earlier revisions", () => {
  it("asks again for the same target with update on and counts the outdated files", () => {
    const old = family({ files: [file("o", "outdated", 70), vae], variants: [variant("Q4", [], { picked: true })] });
    const first = consentOfFamily(overview([old]), old, null);
    const again = consentOfUpdate(overview([old]), first, []);
    expect(again?.ask).toEqual({ family: "fam", update: true });
    expect(again).toMatchObject({ bytes: 70, files: ["o"] });
  });
});

describe("applying the settings of a family", () => {
  it("asks the form for the model's own values and finds a model that can run", () => {
    expect(OWN_SETTINGS).toEqual({ steps: "", guidance: "", sampler: "" });
    const cards = [{ family: "fam", unavailable: { code: "not_installed", detail: "" } }, { family: "fam", unavailable: null }];
    expect(usableCard(family(), cards)).toBe(cards[1]);
    expect(usableCard(family(), [cards[0]])).toBeNull();
  });
});

describe("families and sets of the overview", () => {
  const set = { id: "s", families: ["fam"] } as SetView;
  it("finds a family of a model by id and tells a recommended one", () => {
    const view = overview([family()], [set], { recommended_set: "s" });
    expect(familyOf(view, "fam")?.name).toBe("Fam");
    expect(familyOf(view, "other")).toBeNull();
    expect(familyOf(null, "fam")).toBeNull();
    expect(recommendedIn(view, family())).toBe(true);
    expect(recommendedIn(overview([family()], [set]), family())).toBe(false);
  });
});

describe("components delivered by the catalogue only", () => {
  const accessory = file("Aurora", "missing", 231, { role: "lora", required: false });
  const item = family({ optional_files: [accessory], presets: [{ name: "Draft", steps: 4 }], search_names: ["demo/future"] });

  it("indexes category translations, aliases, presets and optional LoRAs", () => {
    const set = { name: "Ocean", id: "sea", role: "marine", category_labels: { ru: "Вода", en: "Water" } };
    expect(categoryLabel(set, "ru-RU")).toBe("Вода");
    expect(categoryLabel(set, "fr")).toBe("Water");
    expect(matchesCatalogue(set, [item], "ВОДА draft aurora LoRA demo/future", "Water")).toBe(true);
    expect(matchesCatalogue(set, [item], "unlisted", "Water")).toBe(false);
  });

  it("finds engine, sampler, schedule and quantization supplied by a refreshed catalogue", () => {
    const set = { name: "Ocean", id: "sea", role: "marine" };
    const refreshed = { ...item, engine: "future-engine", presets: [{ name: "Été", sampler: "euler", scheduler: "simple" }],
      optional_files: [{ ...accessory, quant: "Q8_0" }] };
    expect(matchesCatalogue(set, [refreshed], "FUTURE-ENGINE e\u0301te\u0301 Euler simple Aurora q8_0", "")).toBe(true);
    expect(matchesCatalogue(set, [item], "future-engine", "")).toBe(false);
  });

  it("asks only for the selected extra, even with a different quantization selected", () => {
    const consent = consentOfFamily(overview([item]), item, "Q8", ["Aurora"]);
    expect(consent.ask).toEqual({ family: item.id, only: ["Aurora"] });
    expect(consent.files).toEqual(["Aurora"]);
    expect(consent.bytes).toBe(231);
    expect(consentOfFamily(overview([item]), item, null).files).not.toContain("Aurora");
  });
});
