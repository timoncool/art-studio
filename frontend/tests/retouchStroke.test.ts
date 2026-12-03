import { describe, expect, it } from "vitest";
import { retouchPatchPixels, retouchPixels, type RetouchMode } from "../src/components/canvas/tools/retouchStroke";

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

  it("clips a negative mask origin without shifting coverage or clipping the source kernel", () => {
    const source = new Uint8ClampedArray([30, 60, 90, 17, 90, 120, 150, 0]);
    const coverage = new Uint8Array([0, 0, 0, 255]);
    const bounds = { x: -1, y: -1, width: 2, height: 2 };
    const expected = new Uint8ClampedArray([60, 90, 120, 17, 90, 120, 150, 0]);

    expect(retouchPixels(source, 2, 1, coverage, "blur", 1, bounds)).toEqual(expected);
    expect(retouchPixels(source, 2, 1, coverage, "blur", 1, bounds)).toEqual(expected);
    expect(source).toEqual(new Uint8ClampedArray([30, 60, 90, 17, 90, 120, 150, 0]));
    expect(coverage).toEqual(new Uint8Array([0, 0, 0, 255]));
  });

  it.each([
    { x: 0, y: 0, width: 0, height: 1 },
    { x: 0, y: 0, width: 1, height: 0 },
    { x: -2, y: 0, width: 1, height: 1 },
    { x: 1, y: 0, width: 1, height: 1 },
  ])("preserves every byte for a nonintersecting mask %#", (bounds) => {
    const source = new Uint8ClampedArray([20, 40, 60, 80]);
    const coverage = new Uint8Array(bounds.width * bounds.height).fill(255);
    expect(retouchPixels(source, 1, 1, coverage, "darken", 1, bounds)).toEqual(source);
  });

  it("rejects negative mask dimensions", () => {
    const bounds = { x: 0, y: 0, width: -1, height: 0 };
    expect(() => retouchPixels(new Uint8ClampedArray(4), 1, 1, new Uint8Array(), "blur", 1, bounds))
      .toThrow("canvas_retouch_bounds");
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

describe("retouchPatchPixels", () => {
  const imageWidth = 6;
  const imageHeight = 5;
  const modes: RetouchMode[] = ["lighten", "darken", "saturate", "desaturate", "blur", "sharpen"];

  describe.each([
    { x: 3, y: 3, width: 3, height: 2 },
    { x: 1, y: 1, width: 3, height: 2 },
  ])("patch at ($x, $y)", (rect) => {
    it.each(modes)("matches the cropped %s reference at soft and zero strength", (mode) => {
      const snapshot = Uint8ClampedArray.from(
        { length: imageWidth * imageHeight * 4 },
        (_, index) => (index * index * 11 + index * 17) % 256,
      );
      const source = new Uint8ClampedArray(snapshot);
      const mask = [255, 0, 37, 128, 192, 64];
      const localCoverage = new Uint8Array(mask);
      const fullCoverage = new Uint8Array(imageWidth * imageHeight);
      for (let row = 0; row < rect.height; row++) {
        const start = row * rect.width;
        fullCoverage.set(localCoverage.subarray(start, start + rect.width), (rect.y + row) * imageWidth + rect.x);
      }

      for (const strength of [0.65, 0]) {
        const fullResult = retouchPixels(source, imageWidth, imageHeight, fullCoverage, mode, strength);
        const expected = new Uint8ClampedArray(rect.width * rect.height * 4);
        for (let row = 0; row < rect.height; row++) {
          const start = ((rect.y + row) * imageWidth + rect.x) * 4;
          expected.set(fullResult.subarray(start, start + rect.width * 4), row * rect.width * 4);
        }

        const patch = retouchPatchPixels(source, imageWidth, imageHeight, rect, localCoverage, mode, strength);
        expect(patch.byteLength).toBe(rect.width * rect.height * 4);
        expect(patch).toEqual(expected);
        expect(patch.buffer).not.toBe(source.buffer);
        expect(source).toEqual(snapshot);
        expect(localCoverage).toEqual(new Uint8Array(mask));
      }
    });
  });

  it.each([
    { x: -1, y: 0, width: 1, height: 1 },
    { x: 0, y: 0.5, width: 1, height: 1 },
    { x: 0, y: 0, width: 0, height: 1 },
    { x: 2, y: 0, width: 1, height: 1 },
    { x: 0, y: 2, width: 1, height: 1 },
  ])("rejects an invalid patch %j", (rect) => {
    const source = new Uint8ClampedArray(16);
    expect(() => retouchPatchPixels(source, 2, 2, rect, new Uint8Array(1), "blur", 0))
      .toThrow("canvas_retouch_dimensions");
  });

  it.each([[15, 1], [17, 1], [16, 0], [16, 2]])("rejects %s source bytes and %s coverage bytes",
    (sourceLength, coverageLength) => {
      const rect = { x: 0, y: 0, width: 1, height: 1 };
      const source = new Uint8ClampedArray(sourceLength);
      const coverage = new Uint8Array(coverageLength);
      expect(() => retouchPatchPixels(source, 2, 2, rect, coverage, "blur", 0))
        .toThrow("canvas_retouch_dimensions");
    });
});
