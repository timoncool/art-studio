import { describe, expect, it } from "vitest";
import {
  combineCoverage, featherCoverage, hueCoverage, invertCoverage, type SelectionMode,
} from "../src/components/canvas/region/selectionGeometry";

describe("selection coverage", () => {
  it("combines coverage without mutating the masks", () => {
    const previous = Uint8Array.of(255, 128, 0);
    const incoming = Uint8Array.of(64, 160, 255);

    const replaced = combineCoverage(3, 1, previous, incoming, "replace");
    expect(replaced).toEqual(incoming);
    expect(replaced).not.toBe(incoming);
    expect(combineCoverage(3, 1, previous, incoming, "add")).toEqual(Uint8Array.of(255, 160, 255));
    expect(combineCoverage(3, 1, previous, incoming, "subtract")).toEqual(Uint8Array.of(191, 0, 0));
    expect(combineCoverage(3, 1, previous, incoming, "intersect")).toEqual(Uint8Array.of(64, 128, 0));
    expect(previous).toEqual(Uint8Array.of(255, 128, 0));
    expect(incoming).toEqual(Uint8Array.of(64, 160, 255));
  });

  it("inverts partial and full coverage without changing the original", () => {
    const coverage = Uint8Array.of(255, 128, 0);
    expect(invertCoverage(3, 1, coverage)).toEqual(Uint8Array.of(0, 127, 255));
    expect(coverage).toEqual(Uint8Array.of(255, 128, 0));
  });

  it("matches sRGB red at its OKLab hue and retains alpha", () => {
    const rgba = Uint8ClampedArray.of(255, 0, 0, 137, 128, 128, 128, 255, 255, 0, 0, 0, 0, 0, 255, 255);
    expect(hueCoverage(4, 1, rgba, { hue: 29, tolerance: 1, minChroma: 0.05 })).toEqual(Uint8Array.of(137, 0, 0, 0));
    expect(rgba).toEqual(Uint8ClampedArray.of(255, 0, 0, 137, 128, 128, 128, 255, 255, 0, 0, 0, 0, 0, 255, 255));
  });

  it("wraps the hue distance and excludes low-chroma pixels", () => {
    const rgba = Uint8Array.of(
      255, 0, 130, 255, 255, 0, 140, 137,
      128, 128, 128, 255, 255, 0, 140, 0,
    );
    const options = { hue: 359.75, tolerance: 2.25, minChroma: 0.05 };
    expect(hueCoverage(2, 2, rgba, options)).toEqual(Uint8Array.of(255, 137, 0, 0));
    expect(hueCoverage(2, 2, rgba, { ...options, hue: -0.25, tolerance: 1.5 })).toEqual(Uint8Array.of(0, 137, 0, 0));
    expect(hueCoverage(2, 2, rgba, { ...options, minChroma: 0.262 })).toEqual(Uint8Array.of(0, 137, 0, 0));
  });

  it("returns a canvas-sized empty mask when nothing matches and accepts a full circle", () => {
    const rgba = Uint8Array.of(255, 0, 0, 255, 128, 127, 127, 255);
    const options = { hue: 0, tolerance: 0, minChroma: 0.05 };
    expect(hueCoverage(2, 1, rgba, options)).toEqual(new Uint8Array(2));
    expect(hueCoverage(2, 1, rgba, { ...options, tolerance: 180 })).toEqual(Uint8Array.of(255, 0));
  });

  it("copies coverage at radius zero and preserves a full mask at canvas edges", () => {
    const coverage = Uint8Array.of(0, 32, 128, 255);
    const copy = featherCoverage(2, 2, coverage, 0);
    expect(copy).toEqual(coverage);
    expect(copy).not.toBe(coverage);
    const full = new Uint8Array(9).fill(255);
    expect(featherCoverage(3, 3, full, 1)).toEqual(full);
  });

  it("spreads a corner pixel over the finite support and normalizes at each edge", () => {
    const corner = Uint8Array.of(255, 0, 0, 0, 0, 0, 0, 0, 0);
    expect(featherCoverage(3, 3, corner, 1)).toEqual(Uint8Array.of(64, 43, 0, 43, 28, 0, 0, 0, 0));
    expect(corner).toEqual(Uint8Array.of(255, 0, 0, 0, 0, 0, 0, 0, 0));
  });

  it.each([[0, 1], [1, -1], [1.5, 2], [1, Infinity], [32769, 1], [8192, 4097]])(
    "rejects invalid dimensions %s by %s",
    (width, height) => {
      expect(() => invertCoverage(width, height, new Uint8Array(0))).toThrow(/dimensions/);
      expect(() => hueCoverage(width, height, new Uint8Array(0), { hue: 0, tolerance: 0, minChroma: 0.05 }))
        .toThrow(/dimensions/);
    },
  );

  it("rejects mismatched buffers and invalid modes", () => {
    const coverage = Uint8Array.of(1);
    const empty = new Uint8Array();
    expect(() => combineCoverage(1, 1, empty, coverage, "replace")).toThrow(RangeError);
    expect(() => combineCoverage(1, 1, coverage, empty, "replace")).toThrow(RangeError);
    expect(() => combineCoverage(1, 1, coverage, coverage, "invalid" as SelectionMode)).toThrow(RangeError);
    expect(() => invertCoverage(1, 1, empty)).toThrow(RangeError);
    expect(() => featherCoverage(1, 1, empty, 0)).toThrow(RangeError);
    expect(() => hueCoverage(1, 1, coverage, { hue: 0, tolerance: 180, minChroma: 0.05 })).toThrow(RangeError);
  });

  it.each([-1, 0.5, Infinity, NaN])("rejects invalid feather radius %s", (radius) => {
    expect(() => featherCoverage(1, 1, Uint8Array.of(255), radius)).toThrow(RangeError);
  });

  it.each([
    [NaN, 1, 0.05], [Infinity, 1, 0.05], [0, NaN, 0.05], [0, Infinity, 0.05],
    [0, -1, 0.05], [0, 181, 0.05], [0, 1, 0], [0, 1, NaN], [0, 1, Infinity],
  ])(
    "rejects invalid hue options %s, %s, %s",
    (hue, tolerance, minChroma) => {
      expect(() => hueCoverage(1, 1, new Uint8Array(4), { hue, tolerance, minChroma })).toThrow(RangeError);
    },
  );
});
