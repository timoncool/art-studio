import { describe, expect, it } from "vitest";
import type { ModelCard } from "../src/lib/art";
import { CatalogFailure, type Example, type SourceInfo } from "../src/lib/catalog";
import {
  baseWord, blurRadius, clampTile, coverWork, dateWord, exampleRecipe, failureView, familiesFor, fileInstalled, filtersFor, matchesWord, PAGE_SIZE,
  programFamilies, recognise, searchQuery, setFor, sizeAccepted, stepIndex, TILE_DEFAULT, TILE_MAX, TILE_MIN, toggleFamily, versionMarks, wantsKey, withTriggers,
} from "../src/components/models/modelsLogic";

const civitai = { id: "civitai", many_families: true, sorts: ["downloads", "newest", "rating"], periods: true, adult_toggle: true } as SourceInfo;
const hf = { id: "hf", many_families: false, sorts: ["downloads", "newest"], periods: false, adult_toggle: false } as SourceInfo;
const rule = { min_side: 512, max_side: 2048, multiple: 16, max_pixels: 2048 * 1024 };
const model = (patch: Partial<ModelCard> = {}) => ({ id: "krea", family: "krea2-turbo", unavailable: null, size: rule, caps: { negative_prompt: true }, ...patch }) as ModelCard;
const example = (patch: Partial<Example>): Example => ({ media: { url: "u", width: 1, height: 1, kind: "image", preview_url: null, adult_level: 0 }, prompt: "a cat", negative: null, params: {}, ...patch });

describe("the find-or-add field", () => {
  it("reads a link to a Civitai model page as that model", () => {
    expect(recognise("https://civitai.com/models/12345/some-name?modelVersionId=9")).toEqual({ kind: "entry", source: "civitai", id: "12345" });
    expect(recognise(" civitai.red/models/77 ")).toEqual({ kind: "entry", source: "civitai", id: "77" });
    expect(recognise("https://www.civitai.com/models/5")).toEqual({ kind: "entry", source: "civitai", id: "5" });
  });

  it("reads a link to a Hugging Face repository as that repository", () => {
    expect(recognise("https://huggingface.co/krea/Krea-2-Turbo")).toEqual({ kind: "entry", source: "hf", id: "krea/Krea-2-Turbo" });
    expect(recognise("https://huggingface.co/owner/name/tree/main/sub")).toEqual({ kind: "entry", source: "hf", id: "owner/name" });
    expect(recognise("hf.co/owner/name.gguf")).toEqual({ kind: "entry", source: "hf", id: "owner/name.gguf" });
  });

  it("reads owner/name as a Hugging Face id", () => {
    expect(recognise("Qwen/Qwen-Image-2.1")).toEqual({ kind: "entry", source: "hf", id: "Qwen/Qwen-Image-2.1" });
  });

  it("leaves everything else a word", () => {
    for (const word of ["cat", "anime style", "a/b/c", "/name", "owner/", "https://huggingface.co/datasets/owner/name", "https://civitai.com/user/someone", "https://example.com/models/5", "1/2 cup"]) {
      expect(recognise(word), word).toEqual({ kind: "text", text: word.trim() });
    }
  });
});

describe("the search query", () => {
  const filters = { text: " cat ", kind: "lora" as const, families: ["krea2-turbo", "qwen-image-21"], sort: "newest" as const, period: "week" as const };

  it("sends every field the source has", () => {
    const query = new URLSearchParams(searchQuery(civitai, filters, true, "next-1"));
    expect(Object.fromEntries(query)).toEqual({
      source: "civitai", text: "cat", kind: "lora", family: "krea2-turbo,qwen-image-21", sort: "newest", period: "week", adult: "1", cursor: "next-1", limit: String(PAGE_SIZE),
    });
  });

  it("does not send a period or the adult switch to a source without them, nor empty fields", () => {
    const query = new URLSearchParams(searchQuery(hf, { ...filters, text: "", kind: null, families: [] }, true, null));
    expect(Object.fromEntries(query)).toEqual({ source: "hf", sort: "newest", limit: String(PAGE_SIZE) });
    expect(new URLSearchParams(searchQuery(civitai, filters, false, null)).has("adult")).toBe(false);
  });

  it("starts with the program's families, one where the source takes one", () => {
    expect(filtersFor(civitai, ["a", "b"])).toEqual({ text: "", kind: null, families: ["a", "b"], sort: "downloads", period: "all_time" });
    expect(filtersFor(hf, ["a", "b"]).families).toEqual(["a"]);
    expect(familiesFor(hf, [])).toEqual([]);
  });

  it("toggles a family among several, or replaces the only one", () => {
    expect(toggleFamily(civitai, ["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFamily(civitai, ["a", "b"], "a")).toEqual(["b"]);
    expect(toggleFamily(hf, ["a"], "b")).toEqual(["b"]);
    expect(toggleFamily(hf, ["a"], "a")).toEqual([]);
  });
});

describe("tiles", () => {
  it("blurs by the level and the tile size until 18+ is on", () => {
    expect(blurRadius(0, 300, false)).toBe(0);
    expect(blurRadius(3, 300, true)).toBe(0);
    expect(blurRadius(2, 200, false)).toBe(16);
    expect(blurRadius(2, 300, false)).toBeGreaterThan(blurRadius(2, 200, false));
    expect(blurRadius(4, 200, false)).toBeGreaterThan(blurRadius(1, 200, false));
    expect(blurRadius(9, 200, false)).toBe(blurRadius(4, 200, false));
  });

  it("keeps the tile size inside its range", () => {
    expect(clampTile(10)).toBe(TILE_MIN);
    expect(clampTile(9999)).toBe(TILE_MAX);
    expect(clampTile(Number.NaN)).toBe(TILE_DEFAULT);
    expect(clampTile(241.4)).toBe(241);
  });

  it("names a base by the program's family when it is one", () => {
    const families = programFamilies([{ family: "krea2-turbo", name: "Krea 2 Turbo" }, { family: "krea2-turbo", name: "Krea 2 Turbo Q8" }, { family: "qwen-image-21", name: "Qwen-Image 2.1" }]);
    expect(families).toEqual([{ id: "krea2-turbo", name: "Krea 2 Turbo" }, { id: "qwen-image-21", name: "Qwen-Image 2.1" }]);
    expect(baseWord({ base: "Krea 2 Turbo (site)", family: "krea2-turbo" }, families)).toBe("Krea 2 Turbo");
    expect(baseWord({ base: "SDXL 1.0", family: null }, families)).toBe("SDXL 1.0");
    expect(baseWord({ base: null, family: null }, families)).toBeNull();
  });

  it("filters the sets by a word of the name", () => {
    expect(matchesWord("Krea 2 Turbo", " krea ")).toBe(true);
    expect(matchesWord("Krea 2 Turbo", "qwen")).toBe(false);
  });

  it("takes the newest finished work of a set as its cover", () => {
    const tasks = [
      { model: "other", units: [{ work: "w0" }] },
      { model: "krea", units: [{ work: null }] },
      { model: "krea", units: [{ work: null }, { work: "w2" }] },
      { model: "krea", units: [{ work: "w3" }] },
    ];
    expect(coverWork("krea", tasks)).toBe("w2");
    expect(coverWork("none", tasks)).toBeNull();
  });

  it("moves the focus by arrows and stays at the edges", () => {
    expect(stepIndex(0, "ArrowRight", 4, 10)).toBe(1);
    expect(stepIndex(1, "ArrowDown", 4, 10)).toBe(5);
    expect(stepIndex(5, "ArrowUp", 4, 10)).toBe(1);
    expect(stepIndex(0, "ArrowLeft", 4, 10)).toBe(0);
    expect(stepIndex(8, "ArrowDown", 4, 10)).toBe(8);
    expect(stepIndex(3, "Enter", 4, 10)).toBeNull();
    expect(stepIndex(0, "ArrowRight", 4, 0)).toBeNull();
  });

  it("writes a site's date in the window's language", () => {
    expect(dateWord("2026-03-05T10:00:00Z", "en")).toContain("2026");
    expect(dateWord("not a date", "en")).toBeNull();
    expect(dateWord(null, "en")).toBeNull();
  });
});

describe("what is installed", () => {
  const file = { sha256: "ABCDEF", name: "model.gguf", bytes: 100 };

  it("matches a file by its hash, whatever the case", () => {
    expect(fileInstalled(file, [{ sha256: "abcdef", name: "renamed.gguf", bytes: 100 }])).toBe(true);
    expect(fileInstalled(file, [{ sha256: "000000", name: "model.gguf", bytes: 100 }])).toBe(false);
  });

  it("matches by name and size when a side has no hash", () => {
    expect(fileInstalled(file, [{ sha256: null, name: "model.gguf", bytes: 100 }])).toBe(true);
    expect(fileInstalled({ ...file, sha256: null }, [{ sha256: "abcdef", name: "model.gguf", bytes: 101 }])).toBe(false);
    expect(fileInstalled(file, [])).toBe(false);
  });

  it("marks the versions in the library and the ones newer than them", () => {
    const versions = [{ files: [{ ...file, sha256: "v3" }] }, { files: [{ ...file, sha256: "v2" }] }, { files: [{ ...file, sha256: "v1" }] }];
    expect(versionMarks(versions, [{ sha256: "v2", name: "x", bytes: 1 }])).toEqual([
      { inLibrary: false, newer: true }, { inLibrary: true, newer: false }, { inLibrary: false, newer: false },
    ]);
    expect(versionMarks(versions, [])).toEqual([{ inLibrary: false, newer: false }, { inLibrary: false, newer: false }, { inLibrary: false, newer: false }]);
  });
});

describe("an example into the generator", () => {
  it("carries the prompt, the negative, the size, the steps and the seed", () => {
    const recipe = exampleRecipe(example({ prompt: " a cat ", negative: " blurry ", params: { size: "1024x1536", steps: 30, seed: "12345", cfg: 3.5 } }), model());
    expect(recipe).toEqual({ prompt: "a cat", negative: "blurry", size: { width: 1024, height: 1536 }, steps: 30, seed: 12345, loras: [] });
  });

  it("drops the negative for a model that takes none and a size the model refuses", () => {
    const quiet = model({ caps: { negative_prompt: false } as ModelCard["caps"] });
    expect(exampleRecipe(example({ negative: "blurry" }), quiet)?.negative).toBe("");
    expect(exampleRecipe(example({ params: { size: "1000x1000" } }), model())?.size).toBeNull();
    expect(exampleRecipe(example({ params: { size: "4096x4096" } }), model())?.size).toBeNull();
    expect(exampleRecipe(example({ params: { size: "1024x1024" } }), null)?.size).toBeNull();
  });

  it("drops steps and a seed that are not whole numbers in range", () => {
    const recipe = exampleRecipe(example({ params: { steps: 0, seed: -1 } }), model());
    expect(recipe?.steps).toBeNull();
    expect(recipe?.seed).toBeNull();
    expect(exampleRecipe(example({ params: { steps: 5000, seed: 1e16 } }), model())).toMatchObject({ steps: null, seed: null });
    expect(exampleRecipe(example({ params: { steps: "x", seed: 1.5 } }), model())).toMatchObject({ steps: null, seed: null });
  });

  it("lists the LoRAs the example names", () => {
    const recipe = exampleRecipe(example({ params: { loras: [{ name: "Detail", weight: 0.8 }, { name: null, weight: 1 }, { name: " Style " }] } }), model());
    expect(recipe?.loras).toEqual(["Detail", "Style"]);
  });

  it("gives nothing for an example without a prompt", () => {
    expect(exampleRecipe(example({ prompt: null }), model())).toBeNull();
    expect(exampleRecipe(example({ prompt: "  " }), model())).toBeNull();
  });

  it("checks a size against the model's rule", () => {
    expect(sizeAccepted({ width: 1024, height: 1024 }, rule)).toBe(true);
    expect(sizeAccepted({ width: 2048, height: 2048 }, rule)).toBe(false);
    expect(sizeAccepted({ width: 500, height: 1024 }, rule)).toBe(false);
    expect(sizeAccepted({ width: 1030, height: 1024 }, rule)).toBe(false);
  });

  it("switches to a usable set of the example's family, else keeps the chosen one", () => {
    const sets = [model({ id: "qwen", family: "qwen-image-21" }), model({ id: "krea-off", unavailable: { code: "not_installed", detail: "" } }), model({ id: "krea" })];
    expect(setFor("krea2-turbo", sets, "qwen")?.id).toBe("krea");
    expect(setFor("krea2-turbo", sets, "krea-off")?.id).toBe("krea-off");
    expect(setFor("flux3-klein", sets, "qwen")?.id).toBe("qwen");
    expect(setFor(null, sets, "qwen")?.id).toBe("qwen");
    expect(setFor("krea2-turbo", [], null)).toBeNull();
  });

  it("adds trigger words to the prompt once", () => {
    expect(withTriggers("a cat", ["ohwx", " style "])).toBe("a cat, ohwx, style");
    expect(withTriggers("a cat, OHWX", ["ohwx", "style", "style"])).toBe("a cat, OHWX, style");
    expect(withTriggers("  ", ["ohwx"])).toBe("ohwx");
  });
});

describe("failures", () => {
  it("reads the wait of a rate limit and never a negative one", () => {
    const view = failureView(new CatalogFailure("rate_limited", "Wait a little.", { host: "civitai.com", retry_after_seconds: 41.2 }));
    expect(view).toEqual({ code: "rate_limited", text: "Wait a little.", seconds: 42, keyOf: null, url: null });
    expect(failureView(new CatalogFailure("rate_limited", "x", { retry_after_seconds: -3 })).seconds).toBe(0);
  });

  it("names the source whose key a failure is about, and the page of a gated repository", () => {
    expect(failureView(new CatalogFailure("key_required", "Add a key.", { source: "civitai" })).keyOf).toBe("civitai");
    expect(failureView(new CatalogFailure("key_refused", "Bad key.", { source: "hf" })).keyOf).toBe("hf");
    expect(failureView(new CatalogFailure("gated", "Accept the terms.", { url: "https://huggingface.co/a/b" }))).toMatchObject({ keyOf: "hf", url: "https://huggingface.co/a/b" });
    expect(failureView(new CatalogFailure("not_found", "No such model.", { source: "hf" })).keyOf).toBeNull();
  });

  it("has no words of its own for a service that did not answer", () => {
    expect(failureView(new TypeError("Failed to fetch"))).toEqual({ code: null, text: null, seconds: null, keyOf: null, url: null });
    expect(failureView(new CatalogFailure("bad_response", "  ", {})).text).toBeNull();
  });

  it("marks a tab whose site keeps something behind a key", () => {
    expect(wantsKey({ needs_key_for: ["download"] })).toBe(true);
    expect(wantsKey({ needs_key_for: [] })).toBe(false);
  });
});
