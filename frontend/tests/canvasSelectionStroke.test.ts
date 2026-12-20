import { describe, expect, it } from "vitest";
import { outlinePixels } from "../src/components/canvas/fabric/selectionStroke";

describe("inside outline in document pixels", () => {
  it.each([1, 2, 5, 32])("matches the nearest edge for a cropped irregular shape with holes at %ipx", thickness => {
    const width = 15, height = 12, stride = 23;
    const bounds = { x: 5, y: 4, width, height };
    const mask = new Uint8Array(stride * 20);
    const index = (x: number, y: number) => (y + bounds.y) * stride + bounds.x + x;
    const outside: [number, number][] = [];
    for (let y = -1; y <= height; y++) {
      for (let x = -1; x <= width; x++) {
        if (y < 0 || y >= height || x < 0 || x >= width || x + y < 4 || (x === 8 && y === 5) || x === 12) {
          outside.push([x, y]);
        } else mask[index(x, y)] = 255;
      }
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    expect(outlinePixels(mask, stride, bounds, thickness, "#b03f11", rgba)).toBe(true);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.min(...outside.map(([cx, cy]) => Math.hypot(cx - x, cy - y)));
        const expected = mask[index(x, y)] * Math.min(1, Math.max(0, thickness + 1 - d));
        const i = (y * width + x) * 4;
        expect(rgba[i + 3]).toBe(Math.round(expected));
        if (expected > 0) expect([...rgba.slice(i, i + 3)]).toEqual([176, 63, 17]);
      }
    }
  });

  it("does not invent a rectangle for an empty mask and preserves a one-pixel soft edge", () => {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    const rgba = new Uint8ClampedArray(4);
    expect(outlinePixels(Uint8Array.of(0), 1, bounds, 3, "#fff", rgba)).toBe(false);
    expect(outlinePixels(Uint8Array.of(85), 1, bounds, 3, "#fff", rgba)).toBe(true);
    expect([...rgba]).toEqual([255, 255, 255, 85]);
  });
});
