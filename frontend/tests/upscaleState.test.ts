import { describe, expect, it } from "vitest";
import { planUpscale, restoreUpscaleRecipe, type UpscaleDraft } from "../src/components/upscale/upscaleState";

const source = { id: "work-one", width: 101, height: 51 };
const draft: UpscaleDraft = {
  mode: "fast",
  scale: { kind: "factor", factor: 1.5 },
  model: "",
  strength: 0.5,
  tile: 512,
  overlap: 64,
};

describe("planUpscale", () => {
  it("uses only the exact bounded reference for a restored source_size", () => {
    const child = { id: source.id, width: 80, height: 50 };
    const reference = { width: 160, height: 104 };
    const request = {
      kind: "image_upscale", source_work: child.id, mode: "fast",
      scale: { kind: "source_size", ...reference },
    };
    const restore = restoreUpscaleRecipe(request);
    expect(restore?.draft.scale).toEqual(request.scale);
    expect(planUpscale(child, restore!.draft, reference)).toEqual({ request, size: reference });
    expect(planUpscale(child, restore!.draft, child)).toEqual({ error: "size" });
    expect(planUpscale(child, restore!.draft)).toEqual({ error: "size" });
    const oversized = { width: 8193, height: 8192 };
    expect(planUpscale(child, { ...draft, scale: { kind: "source_size", ...oversized } }, oversized)).toEqual({ error: "size" });
  });

  it("allows an unchanged standalone size only for source_size", () => {
    const size = { width: source.width, height: source.height };
    const scale = { kind: "source_size", ...size } as const;
    expect(planUpscale(source, { ...draft, scale }, size)).toMatchObject({ request: { scale }, size });
    expect(planUpscale(source, { ...draft, scale: { kind: "size", ...size } })).toEqual({ error: "size" });
  });

  it("rounds positive halves up and omits inactive Fast fields", () => {
    expect(planUpscale(source, { ...draft, strength: NaN, tile: 0, overlap: -1 })).toEqual({
      request: { kind: "image_upscale", source_work: source.id, mode: "fast", scale: draft.scale },
      size: { width: 152, height: 77 },
    });
  });

  it("keeps the wire scale and fits the aspect ratio against either edge of a bounding box", () => {
    for (const [scale, size] of [
      [{ kind: "width", width: 200 }, { width: 200, height: 101 }],
      [{ kind: "size", width: 200, height: 150 }, { width: 200, height: 101 }],
      [{ kind: "size", width: 500, height: 100 }, { width: 198, height: 100 }],
      [{ kind: "size", width: 0xffff_ffff, height: 100 }, { width: 198, height: 100 }],
    ] as const) {
      expect(planUpscale(source, { ...draft, scale })).toMatchObject({ request: { scale }, size });
    }
  });

  it("rejects invalid, non-enlarging and oversized dimensions", () => {
    expect(planUpscale({ ...source, width: 0 }, draft)).toEqual({ error: "size" });
    expect(planUpscale({ ...source, height: Infinity }, draft)).toEqual({ error: "size" });
    expect(planUpscale({ ...source, width: 8193, height: 8192 }, draft)).toEqual({ error: "size" });
    expect(planUpscale(source, { ...draft, scale: { kind: "width", width: 101 } })).toEqual({ error: "size" });
    expect(planUpscale(source, { ...draft, scale: { kind: "width", width: 100.5 } })).toEqual({ error: "size" });
    expect(planUpscale(source, { ...draft, scale: { kind: "size", width: 500, height: 50 } })).toEqual({ error: "size" });
    expect(planUpscale(source, { ...draft, scale: { kind: "size", width: 0x1_0000_0000, height: 100 } })).toEqual({ error: "size" });
    expect(planUpscale(source, { ...draft, scale: { kind: "factor", factor: NaN as 1.5 } })).toEqual({ error: "size" });
    expect(planUpscale({ ...source, width: 8193, height: 100 }, { ...draft, scale: { kind: "factor", factor: 2 } })).toEqual({ error: "size" });
    expect(planUpscale({ ...source, width: 4097, height: 4096 }, { ...draft, scale: { kind: "factor", factor: 2 } })).toEqual({ error: "size" });
  });

  it("requires a model and positive strength for refinements and omits inactive Detail tile fields", () => {
    const detail: UpscaleDraft = { ...draft, mode: "detail", model: "model-a", strength: 1, tile: 0, overlap: -1 };
    expect(planUpscale(source, detail)).toEqual({
      request: {
        kind: "image_upscale", source_work: source.id, mode: "detail", scale: draft.scale,
        options: { model: "model-a", strength: 1 },
      },
      size: { width: 152, height: 77 },
    });
    expect(planUpscale(source, { ...detail, model: "  " })).toEqual({ error: "model" });
    for (const strength of [0, -1, 1.01, NaN, Infinity]) {
      expect(planUpscale(source, { ...detail, strength })).toEqual({ error: "strength" });
    }
  });

  it("applies the Huge tile-count and total tile-pixel bounds independently", () => {
    const huge: UpscaleDraft = { ...draft, mode: "huge", model: "model-a", scale: { kind: "factor", factor: 2 }, tile: 32, overlap: 0 };
    const square = { ...source, width: 256, height: 256 };
    expect(planUpscale(square, huge)).toMatchObject({
      request: { mode: "huge", tile: 32, overlap: 0, options: { model: "model-a", strength: 0.5 } },
      size: { width: 512, height: 512 },
    });
    expect(planUpscale(square, { ...huge, overlap: 1 })).toEqual({ error: "tiles" });
    expect(planUpscale(square, { ...huge, tile: 2049 })).toEqual({ error: "tiles" });
    expect(planUpscale(square, { ...huge, tile: 32.5 })).toEqual({ error: "tiles" });
    expect(planUpscale(square, { ...huge, overlap: 32 })).toEqual({ error: "tiles" });
    expect(planUpscale(square, { ...huge, overlap: -1 })).toEqual({ error: "tiles" });

    const maximumArea = { ...source, width: 4096, height: 4096 };
    expect(planUpscale(maximumArea, { ...huge, tile: 2048 })).toMatchObject({ size: { width: 8192, height: 8192 } });
    expect(planUpscale(maximumArea, { ...huge, tile: 2048, overlap: 1536 })).toEqual({ error: "tiles" });
  });
});
