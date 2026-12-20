import { describe, expect, it } from "vitest";
import type { ModelCard } from "../src/lib/art";
import type { Example } from "../src/lib/catalog";
import { exampleGeneration } from "../src/components/models/exampleGeneration";

function model(id: string, patch: Partial<ModelCard> = {}): ModelCard {
  return {
    id, family: "qwen", place: "local", engine: "sdcpp", engine_name: "SDCPP", name: id,
    size: { multiple: 32, min_side: 256, max_side: 2048, max_pixels: 1024 * 1024 },
    prediction: "flow", components: [], unavailable: null, params: [],
    defaults: { width: 1024, height: 1024, steps: 20, guidance: 5, sampler: "euler", scheduler: "simple" },
    caps: {
      create: true, negative_prompt: true, references: 0, refine: false, edit_by_words: false,
      mask: "none", lora: true, upscale: false, cancel: true, preview: true,
    }, ...patch,
  };
}
function sample(params: Example["params"] = {}): Example {
  return {
    media: { url: "https://example.invalid/pic", preview_url: null, width: 768, height: 1024, kind: "image", adult_level: 0 },
    prompt: "moonlit mountains", negative: "noise", params,
  };
}

describe("local Civitai replay", () => {
  it("resolves the installed checkpoint and quant without copying raw fields or editor layers", () => {
    const example = sample({ model: "Foo_Bar-Q8_0.gguf", quant: "Q8_0", seed: "0", steps: "27", cfg: "4.5",
      size: "1024 × 768", sampler: "DPM++ 2M", scheduler: "Simple",
      raw: { cmd: "external" }, source: { work: "old" }, loras: [{ name: "skip" }], cloud_approval: {},
      references: ["url"], styles: ["unused"], count: 28, project: "foreign" });
    example.prompt = "moonlit mountains <lora:skip:0.5> https://example.invalid/evil --steps=500";
    const cards = [
      model("other"), model("low", { name: "Foo Bar", model_parts: { quant: "Q4_K", missing: [] } }),
      model("high", { name: "Foo Bar", model_parts: { quant: "Q8_0", missing: [] } }),
    ];
    expect(exampleGeneration(example, "qwen", cards, "low", "other")).toEqual({
      useDefaults: false, size: { width: 1024, height: 768 },
      recipe: {
        model: "high", count: 1, operation: "create", prompt: "moonlit mountains", template: "moonlit mountains",
        negative: "noise", seed: 0, steps: 27, guidance: 4.5, sampler: "dpm++2m", scheduler: "simple", width: 1024, height: 768,
      },
    });
  });

  it("prefers the known family, then falls back to the selected local card", () => {
    const cards = [model("a"), model("b"), model("local", { family: "other" })];
    const example = sample();
    expect(exampleGeneration(example, "qwen", cards, "b")).toMatchObject({ recipe: { model: "b" } });
    expect(exampleGeneration(example, "qwen", cards, "local")).toMatchObject({ recipe: { model: "a" } });
    expect(exampleGeneration(example, null, cards, "local")).toMatchObject({ recipe: { model: "local" } });
    expect(exampleGeneration(example, null, cards, "local", "b")).toMatchObject({ recipe: { model: "b" } });
  });

  it("rejects unavailable, cloud and edit-only routes even when named", () => {
    const noCreate = model("edit");
    noCreate.caps.create = false;
    const cards = [model("cloud:route"), model("remote", { place: "cloud" }),
      model("hidden", { family: "cloud:openrouter:route" }), model("missing", { unavailable: { code: "missing", detail: "" } }), noCreate];
    for (const card of cards) {
      expect(exampleGeneration(sample({ model: card.name }), card.family, cards, card.id)).toEqual({ reason: "model" });
    }
  });

  it("keeps flow defaults for incompatible sampling, rejects impossible numbers and fits pixel limits", () => {
    const result = exampleGeneration(sample({ model: "local", steps: 100000, seed: -1, cfg: 25, sampler: "Euler a Karras",
      scheduler: "shell", size: "4096x4096" }), null, [model("local")], "local");
    expect(result).toEqual({
      useDefaults: false, size: { width: 1024, height: 1024 }, recipe: {
        model: "local", operation: "create", count: 1, prompt: "moonlit mountains", template: "moonlit mountains",
        negative: "noise", width: 1024, height: 1024,
      },
    });
  });

  it("splits compound sampler labels; does not send a negative at CFG 1", () => {
    const result = exampleGeneration(sample({ model: "local", sampler: "DPM++ 2M Karras", cfg: 1 }), null,
      [model("local", { prediction: "eps" })], "local");
    expect(result).toMatchObject({ recipe: { sampler: "dpm++2m", scheduler: "karras", width: 768, height: 1024 } });
    expect(result).not.toHaveProperty("recipe.negative");
  });

  it.each([
    [null, {}, null],
    ["qwen", {}, null],
    ["qwen", { model: "qwen-omni" }, "turbo"],
    ["other", { model: "turbo" }, null],
    ["qwen", { model: "turbo", quant: "Q4_K" }, null],
  ] as const)("preserves the local Turbo defaults when the source cannot be matched (%j, %j)", (family, metadata, page) => {
    const turbo = model("turbo", {
      model_parts: { quant: "Q8_0", missing: [] },
      defaults: { width: 1024, height: 1024, steps: 8, guidance: 1, sampler: "euler", scheduler: "simple" },
    });
    const example = sample({ ...metadata, cfg: 7.5, steps: 50, seed: 98, sampler: "heun", scheduler: "beta" });
    const result = exampleGeneration(example, family, [turbo], "turbo", page);
    expect(result).toEqual({
      useDefaults: true, size: { width: 768, height: 1024 },
      recipe: {
        operation: "create", model: "turbo", count: 1, prompt: example.prompt, template: example.prompt,
        seed: 98, width: 768, height: 1024,
      },
    });
  });

  it("never substitutes an editor prompt or generates a video as an image", () => {
    const example = sample();
    expect(exampleGeneration({ ...example, prompt: "<lora:no:1>" }, "qwen", [model("one")], null)).toEqual({ reason: "prompt" });
    example.media.kind = "video";
    expect(exampleGeneration(example, "qwen", [model("one")], null)).toEqual({ reason: "unsupported" });
  });
});
