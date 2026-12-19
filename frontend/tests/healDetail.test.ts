import { describe, expect, it } from "vitest";
import { healDetail } from "../src/components/canvas/fabric/healDetail";

describe("local spot repair", () => {
  it("reconstructs a textured gradient without sampling the spot or touching its surroundings", () => {
    const size = 80;
    const source = new Uint8ClampedArray(size * size * 4);
    const area = { x: 36, y: 36, width: 8, height: 8 };
    const mask = new Uint8ClampedArray(8 * 8 * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) source.set([x, y, (x % 2) * 200, 255], (y * size + x) * 4);
    }
    for (let i = 1; i < 7; i++) {
      source.set([255, 0, 0, 255], ((36 + i) * size + 40) * 4);
      mask[(8 * i + 4) * 4 + 3] = 255;
    }
    const original = source.slice();
    const patch = healDetail(source, size, area, mask)!;
    expect(source).toEqual(original);
    expect(patch.slice(0, 4)).toEqual(new Uint8ClampedArray(4));
    for (let i = 1; i < 7; i++) {
      const start = (8 * i + 4) * 4;
      expect([...patch.slice(start, start + 4)]).toEqual([40, 36 + i, 0, 255]);
    }
  });
  it("repairs at a corner and rejects missing context", () => {
    const area = { x: 0, y: 0, width: 1, height: 1 };
    const mask = new Uint8ClampedArray([0, 0, 0, 255]);
    const source = new Uint8ClampedArray([255, 0, 0, 255, 0, 50, 0, 255, 0, 50, 0, 255, 0, 50, 0, 255]);
    expect([...healDetail(source, 2, area, mask)!]).toEqual([0, 50, 0, 255]);
    expect(healDetail(source.slice(0, 4), 1, area, mask)).toBeNull();
  });
});
