import { describe, expect, it } from "vitest";
import { retouchPixels, type RetouchMode } from "../src/components/canvas/tools/retouchStroke";

describe("retouchPixels", () => {
  it.each<[RetouchMode, number[]]>([
    ["lighten", [255, 255, 255]],
    ["darken", [0, 0, 0]],
    ["saturate", [134, 54, 0]],
    ["desaturate", [66, 66, 66]],
  ])("%s changes only covered RGB bytes", (mode, expected) => {
    const source = new Uint8ClampedArray([100, 60, 20, 0, 9, 8, 7, 136]);
    const coverage = new Uint8Array([255, 0]);
    const result = retouchPixels(source, 2, 1, coverage, mode, 1);

    expect(result).toEqual(new Uint8ClampedArray([...expected, 0, 9, 8, 7, 136]));
    expect(result.buffer).not.toBe(source.buffer);
    expect(source).toEqual(new Uint8ClampedArray([100, 60, 20, 0, 9, 8, 7, 136]));
    expect(coverage).toEqual(new Uint8Array([255, 0]));
  });

  it.each<[RetouchMode, number[], number[]]>([
    ["blur", [27, 16, 5], [12, 7, 2]],
    ["sharpen", [9, 4, 0], [168, 101, 34]],
  ])("%s samples the original clipped neighborhoods at a corner and the center", (mode, corner, center) => {
    const snapshot = [
      18, 10, 2, 0, 0, 0, 0, 255, 0, 0, 0, 255,
      0, 0, 0, 255, 90, 54, 18, 120, 0, 0, 0, 255,
      0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
    ];
    const source = new Uint8ClampedArray(snapshot);
    const coverage = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 0]);
    const expected = new Uint8ClampedArray([
      ...corner, 0, 0, 0, 0, 255, 0, 0, 0, 255,
      0, 0, 0, 255, ...center, 120, 0, 0, 0, 255,
      0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
    ]);

    const first = retouchPixels(source, 3, 3, coverage, mode, 1);
    const second = retouchPixels(source, 3, 3, coverage, mode, 1);
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    expect(second.buffer).not.toBe(first.buffer);
    expect(source).toEqual(new Uint8ClampedArray(snapshot));
  });

  it("multiplies fractional coverage by strength before rounding", () => {
    const source = new Uint8ClampedArray([200, 100, 40, 10]);
    const result = retouchPixels(source, 1, 1, new Uint8Array([128]), "darken", 0.5);
    expect(result).toEqual(new Uint8ClampedArray([150, 75, 30, 10]));
  });

  it("returns a fresh copy at zero strength", () => {
    const source = new Uint8ClampedArray([20, 40, 60, 80]);
    const result = retouchPixels(source, 1, 1, new Uint8Array([255]), "lighten", 0);
    expect(result).toEqual(source);
    expect(result.buffer).not.toBe(source.buffer);
  });

  it.each([NaN, Infinity, -Infinity, -0.01, 1.01])("rejects strength %s", (strength) => {
    expect(() => retouchPixels(new Uint8ClampedArray(4), 1, 1, new Uint8Array(1), "blur", strength))
      .toThrow(RangeError);
  });

  it.each([
    [0, 1, 0, 0],
    [1, -1, 0, 0],
    [0.5, 2, 4, 1],
    [1, Infinity, 4, 1],
    [2, 1, 4, 2],
    [1, 2, 8, 1],
  ])("rejects dimensions %s × %s with RGBA length %s and coverage length %s",
    (width, height, sourceLength, coverageLength) => {
      expect(() => retouchPixels(new Uint8ClampedArray(sourceLength), width, height, new Uint8Array(coverageLength), "blur", 1))
        .toThrow(RangeError);
    });
});
