import { afterEach, describe, expect, it, vi } from "vitest";
import { resizedSelection } from "../src/components/canvas/fabric/resizedSelection";
import { tintPixels } from "../src/components/canvas/fabric/recolour";
import { scaleFromCorner, sameBounds, MIN_TRANSFORM_SIDE } from "../src/components/canvas/cutout/cutoutLogic";
import { cutoutBacking, cutoutPng, resamplePng } from "../src/components/canvas/cutout/cutoutPixels";

type Raster = { width: number; height: number; rgba: number[] };
const raster = (width: number, height: number, fill: (x: number, y: number) => number[]) =>
  new Blob([JSON.stringify({ width, height, rgba: Array.from({ length: width * height }, (_, i) => fill(i % width, Math.floor(i / width))).flat() })], { type: "image/png" });
const read = async (blob: Blob): Promise<Raster> => JSON.parse(await blob.text()) as Raster;

function mockCanvas() {
  const rasters = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({ ...await read(blob), close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const own = () => rasters.get(this) ?? new Uint8ClampedArray(this.width * this.height * 4);
    return {
      canvas: this,
      imageSmoothingQuality: "low",
      drawImage: (image: Raster, dx = 0, dy = 0, width = image.width, height = image.height) => {
        const data = new Uint8ClampedArray(this.width * this.height * 4);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (x + dx < 0 || y + dy < 0 || x + dx >= this.width || y + dy >= this.height) continue;
            const from = (Math.min(image.height - 1, Math.floor(y * image.height / height)) * image.width
              + Math.min(image.width - 1, Math.floor(x * image.width / width))) * 4;
            data.set(image.rgba.slice(from, from + 4), ((y + dy) * this.width + x + dx) * 4);
          }
        }
        rasters.set(this, data);
      },
      getImageData: (x: number, y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4);
        const source = own();
        for (let row = 0; row < height; row++) {
          for (let column = 0; column < width; column++) {
            const from = ((y + row) * this.width + x + column) * 4;
            data.set(source.subarray(from, from + 4), (row * width + column) * 4);
          }
        }
        return { width, height, data };
      },
      putImageData: (image: ImageData, dx: number, dy: number) => {
        const data = own();
        for (let row = 0; row < image.height; row++) {
          for (let column = 0; column < image.width; column++) {
            const x = column + dx;
            const y = row + dy;
            if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue;
            data.set(image.data.subarray((row * image.width + column) * 4, (row * image.width + column) * 4 + 4), (y * this.width + x) * 4);
          }
        }
        rasters.set(this, data);
      },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    callback(new Blob([JSON.stringify({ width: this.width, height: this.height, rgba: Array.from(rasters.get(this) ?? []) })], { type: "image/png" }));
  });
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("selection corners", () => {
  const box = { x: 10, y: 5, width: 20, height: 10 };
  const doc = { width: 40, height: 20 };
  it("anchors the fixed corner, preserves the ratio and limits expansion at the document edges", () => {
    expect(resizedSelection(box, doc, "se", 50, 25)).toEqual({ x: 10, y: 5, width: 30, height: 15 });
    expect(resizedSelection(box, doc, "nw", -50, -25)).toEqual({ x: 0, y: 0, width: 30, height: 15 });
    expect(resizedSelection(box, doc, "ne", -10, 5)).toEqual({ x: 10, y: 10, width: 10, height: 5 });
    expect(resizedSelection(box, doc, "sw", 10, -5)).toEqual({ x: 20, y: 5, width: 10, height: 5 });
  });
});

describe("selection color", () => {
  it("preserves luminance, alpha and texture inside the mask and never touches the backdrop outside", () => {
    const pixels = Uint8ClampedArray.from([64, 64, 64, 180, 160, 160, 160, 255, 32, 32, 32, 255, 255, 0, 0, 0]);
    const knockout = tintPixels(pixels, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 255, 255, 0, 255, 0]),
      { x: 1, y: 1, width: 4, height: 1 }, 6, "#ff0000");
    for (const [at, light] of [[0, 64], [4, 160]]) {
      expect(pixels[at]).toBeGreaterThan(pixels[at + 1]);
      expect(Math.abs(.3 * pixels[at] + .59 * pixels[at + 1] + .11 * pixels[at + 2] - light)).toBeLessThan(1);
    }
    expect([pixels[3], pixels[7], pixels[11], pixels[15]]).toEqual([180, 255, 0, 0]);
    expect([knockout[3], knockout[7], knockout[11], knockout[15]]).toEqual([255, 255, 0, 0]);
  });

  it("blends soft edges proportionally", () => {
    const pixels = Uint8ClampedArray.from([255, 0, 0, 255]);
    tintPixels(pixels, Uint8Array.from([128]), { x: 0, y: 0, width: 1, height: 1 }, 1, "#888888");
    expect(Array.from(pixels)).toEqual([165, 38, 38, 255]);
  });
});

describe("cutout transform", () => {
  const start = { x: 10, y: 20, width: 40, height: 20 };

  it("keeps the opposite corner and the aspect ratio for every corner", () => {
    const right = start.x + start.width;
    const bottom = start.y + start.height;
    const grown = { nw: { x: -20, y: -10 }, ne: { x: 90, y: -20 }, sw: { x: -50, y: 80 }, se: { x: 70, y: 50 } } as const;
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      const next = scaleFromCorner(start, corner, grown[corner]);
      expect(next.width / next.height).toBeCloseTo(start.width / start.height, 1);
      expect(next.width).toBeGreaterThan(start.width);
      expect(corner === "nw" || corner === "sw" ? next.x + next.width : next.x).toBe(corner === "nw" || corner === "sw" ? right : start.x);
      expect(corner === "nw" || corner === "ne" ? next.y + next.height : next.y).toBe(corner === "nw" || corner === "ne" ? bottom : start.y);
    }
  });

  it("follows the pointer along the diagonal and never goes below the minimum side", () => {
    const dragged = scaleFromCorner(start, "se", { x: 30, y: 60 });
    expect(dragged.width / dragged.height).toBeCloseTo(2, 1);
    const tiny = scaleFromCorner(start, "se", { x: 10, y: 20 });
    expect(tiny.width).toBeGreaterThanOrEqual(MIN_TRANSFORM_SIDE);
    expect(tiny.height).toBeGreaterThanOrEqual(MIN_TRANSFORM_SIDE);
    expect(tiny.x).toBe(10);
    expect(tiny.y).toBe(20);
  });

  it("returns the start box for a broken pointer and compares boxes by value", () => {
    expect(scaleFromCorner(start, "se", { x: Number.NaN, y: 0 })).toBe(start);
    expect(sameBounds(start, { ...start })).toBe(true);
    expect(sameBounds(start, { ...start, width: 41 })).toBe(false);
  });
});

describe("cutout pixels", () => {
  it("keeps the selected pixels of the composite, transparent outside the selection", async () => {
    mockCanvas();
    const composite = raster(4, 3, (x, y) => [10 + x, 20 + y, 30, 255]);
    const mask = raster(4, 3, (x, y) => {
      const inside = x >= 1 && x <= 2 && y === 1;
      return [inside ? 255 : 0, inside ? 255 : 0, inside ? 255 : 0, 255];
    });
    const png = await cutoutPng(composite, mask, { x: 1, y: 1, width: 2, height: 1 }, { width: 4, height: 3 });
    const cut = await read(png);
    expect([cut.width, cut.height]).toEqual([2, 1]);
    expect(Array.from(cut.rgba)).toEqual([11, 21, 30, 255, 12, 21, 30, 255]);
  });

  it("refuses a box outside the document and resamples to the new size", async () => {
    mockCanvas();
    const picture = raster(2, 2, () => [1, 2, 3, 255]);
    const mask = raster(2, 2, () => [255, 255, 255, 255]);
    await expect(cutoutPng(picture, mask, { x: 1, y: 0, width: 2, height: 2 }, { width: 2, height: 2 })).rejects.toThrow();
    const bigger = await read(await resamplePng(picture, 4, 4));
    expect([bigger.width, bigger.height]).toEqual([4, 4]);
    expect(Array.from(bigger.rgba.slice(0, 4))).toEqual([1, 2, 3, 255]);
    await expect(resamplePng(picture, 0, 4)).rejects.toThrow();
  });

  it("creates a cropped knockout or fill, preserving soft and transparent mask edges", async () => {
    mockCanvas();
    const mask = raster(4, 4, (x, y) => [x === 1 ? 255 : 128, 0, 0, y === 1 ? 255 : 0]);
    const doc = { width: 4, height: 4 };
    const bounds = { x: 1, y: 1, width: 2, height: 2 };
    const hole = await read(await cutoutBacking(mask, bounds, doc, null));
    expect(hole.rgba).toEqual([0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 0]);
    const filled = await read(await cutoutBacking(mask, bounds, doc, "#ff8000"));
    expect(filled.rgba.slice(0, 8)).toEqual([255, 128, 0, 255, 255, 128, 0, 128]);
    await expect(cutoutBacking(mask, bounds, doc, "invalid")).rejects.toThrow();
    await expect(cutoutBacking(mask, bounds, { width: 2, height: 2 }, null)).rejects.toThrow();
  });
});
