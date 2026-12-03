import { describe, expect, it } from "vitest";
import { layerCoverage, LayerCoverageError, type LayerCoverageInput } from "../src/components/canvas/region/layerCoverage";

function raster(x: number, y: number, width: number, height: number, alpha: number[]): LayerCoverageInput {
  return { x, y, width, height, rgba: Uint8ClampedArray.from(alpha.flatMap((opacity, index) => [
    index % 2 ? 0 : 255, 127, 241, opacity,
  ])) };
}

describe("layer alpha in document coordinates", () => {
  it("copies partial and full alpha at a positive offset, clipping the right and bottom", () => {
    const layer = raster(2, 1, 3, 3, [1, 127, 254, 255, 64, 25, 31, 23, 7]);
    expect([...layerCoverage(layer, { width: 4, height: 3 })]).toEqual([
      0, 0, 0, 0,
      0, 0, 1, 127,
      0, 0, 255, 64,
    ]);
  });

  it("clips the left and top of a layer at negative coordinates without changing the row stride", () => {
    const layer = raster(-1, -1, 3, 3, [3, 4, 5, 6, 1, 64, 8, 127, 255]);
    expect([...layerCoverage(layer, { width: 4, height: 3 })]).toEqual([
      1, 64, 0, 0,
      127, 255, 0, 0,
      0, 0, 0, 0,
    ]);
  });

  it.each([[4, 0], [0, 3], [-2, 0], [0, -2], [-2147483648, 0], [0, 2147483647]])(
    "returns a document-sized zero mask for a layer outside the frame at (%d, %d)", (x, y) => {
      const layer = raster(x, y, 2, 2, [255, 100, 100, 255]);
      expect(layerCoverage(layer, { width: 4, height: 3 })).toEqual(new Uint8Array(12));
    },
  );

  it("takes coverage only from alpha and leaves RGB under fully transparent pixels intact", () => {
    const layer = {
      x: 0, y: 0, width: 4, height: 1,
      rgba: Uint8Array.of(255, 255, 255, 0, 0, 0, 0, 128, 255, 255, 255, 128, 0, 0, 0, 255),
    };
    const source = layer.rgba.slice();
    expect([...layerCoverage(layer, { width: 4, height: 1 })]).toEqual([0, 128, 128, 255]);
    expect(layer.rgba).toEqual(source);
    const empty = raster(1, 0, 2, 1, [0, 0]);
    const emptySource = empty.rgba.slice();
    expect(layerCoverage(empty, { width: 4, height: 2 })).toEqual(new Uint8Array(8));
    expect(empty.rgba).toEqual(emptySource);
  });

  it("uses the supplied live pixels and origin on every call", () => {
    const layer = raster(0, 0, 1, 1, [63]);
    const size = { width: 3, height: 1 };
    const preview = layerCoverage(layer, size);
    layer.rgba[3] = 221;
    expect([...layerCoverage({ ...layer, x: 2 }, size)]).toEqual([0, 0, 221]);
    expect([...preview]).toEqual([63, 0, 0]);
  });
});

describe("layer coverage geometry", () => {
  const layer = raster(0, 0, 1, 1, [255]);
  const size = { width: 2, height: 2 };

  it.each([
    { width: 0, height: 1 }, { width: 1, height: -1 }, { width: 0.5, height: 1 },
    { width: Infinity, height: 1 }, { width: Number.NaN, height: 1 },
    { width: 32769, height: 1 }, { width: 32768, height: 1025 },
    { width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER },
  ])("refuses invalid or over-budget document sizes %o", document => {
    expect(() => layerCoverage(layer, document)).toThrowError(new LayerCoverageError("invalid_document_geometry"));
  });

  it.each([
    { x: -2147483649 }, { y: 2147483648 }, { x: 0.5 }, { y: Infinity }, { x: Number.MAX_SAFE_INTEGER },
    { width: 0 }, { height: -2 }, { width: 32769 }, { width: 32768, height: 1025 },
  ])("refuses invalid or over-budget layer geometry %o", patch => {
    expect(() => layerCoverage({ ...layer, ...patch }, size)).toThrowError(new LayerCoverageError("invalid_layer_geometry"));
  });

  it.each([0, 3, 5, 8])("rejects an RGBA length of %d even for a layer outside the document", length => {
    expect(() => layerCoverage({ ...layer, x: -10, rgba: new Uint8Array(length) }, size))
      .toThrowError(expect.objectContaining({ name: "LayerCoverageError", code: "invalid_rgba_length" }));
  });

  it("admits a document on the Canvas allocation boundary independently of later transport limits", () => {
    const document = { width: 32768, height: 1024 };
    const mask = layerCoverage({ ...layer, x: document.width - 1, y: document.height - 1 }, document);
    expect(mask.length).toBe(32 * 1024 * 1024);
    expect(mask[0]).toBe(0);
    expect(mask[mask.length - 1]).toBe(255);
  });
});
