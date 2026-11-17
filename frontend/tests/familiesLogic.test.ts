import { describe, expect, it } from "vitest";
import type { FamilyView, Overview, PartFile, SetView, Variant } from "../src/lib/families";
import { absent, chosenVariant, compatMark, consentFor, consentOfFamily, countOf, criteriaOf, familyOf, filesWith, fitMark, leastGb, quantAsk, quantMark, recommendedIn, slotChoices, stopsOf } from "../src/components/models/familiesLogic";
import en from "../src/locales/en.json";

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

  it("offers the files of a slot that has more than one to take from", () => {
    const other = file("enc2", "missing", 70, { slot: "text_encoder", role: "text_encoder" });
    const found = slotChoices(family({ slots: [{ slot: "text_encoder", role: "text_encoder", label: "Text encoder", required: true, one_of: null, default: true, encoder: null, choices: [encoder, other] }] }));
    expect(found).toHaveLength(1);
    expect(found[0].taken?.id).toBe("enc");
    expect(found[0].others.map((one) => one.id)).toEqual(["enc2"]);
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

  it("swaps the files of the pick for the files of the chosen quantization and keeps the shared parts", () => {
    expect(filesWith(family(), q8).map((one) => one.id)).toEqual(["enc", "vae", "m-q8"]);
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
    expect(consentFor({ free_bytes: null }, { family: "fam" }, "Fam", [file("a", "missing", 500)]).fits).toBe(true);
  });

  it("narrows to the named parts and asks for the other quantization by name", () => {
    const one = consentOfFamily(overview([family()]), family(), null, ["enc"]);
    expect(one.ask).toEqual({ family: "fam", only: ["enc"] });
    expect(one.bytes).toBe(50);
    const other = consentOfFamily(overview([family()]), family(), "Q8");
    expect(other.ask).toEqual({ family: "fam", quant: "Q8" });
    expect(other.bytes).toBe(50);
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
