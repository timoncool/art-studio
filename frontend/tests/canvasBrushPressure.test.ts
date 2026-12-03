import { describe, expect, it, vi } from "vitest";
import { brushPressure, drawBrush } from "../src/components/canvas/canvasPixels";

const brush = { size: 4, hardness: 1, opacity: 0.8, foreground: "#ffffff", background: "#000000" };
const bounds = { x: 0, y: 0, width: 12, height: 12 };
const point = { x: 4, y: 4 };

function canvas(initialCoverage = 0) {
  const dabs: { alpha: number; operation: GlobalCompositeOperation }[] = [];
  let coverage = initialCoverage;
  const context = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over" as GlobalCompositeOperation,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    fill() {
      const alpha = this.globalAlpha;
      const operation = this.globalCompositeOperation;
      dabs.push({ alpha, operation });
      coverage *= 1 - alpha;
      if (operation === "source-over") coverage += alpha;
    },
  };
  return { context: context as unknown as CanvasRenderingContext2D, dabs, arc: context.arc, coverage: () => coverage };
}

describe("canvas brush pressure", () => {
  it("interpolates pen pressure into ordered dab alphas without changing radius", () => {
    const raster = canvas();
    const light = brushPressure("pen", 0.25);
    const firm = brushPressure("pen", 0.75);
    drawBrush(raster.context, point, point, brush, false, bounds, light);
    drawBrush(raster.context, point, { x: 6, y: 4 }, brush, false, bounds, light, firm);
    const [first, middle, last] = raster.dabs.map(dab => dab.alpha);
    expect(raster.dabs).toHaveLength(3);
    expect(first).toBeCloseTo(0.2);
    expect(middle).toBeCloseTo(0.4);
    expect(last).toBeCloseTo(0.6);
    expect(raster.arc.mock.calls.map(call => call[2])).toEqual([2, 2, 2]);
  });

  it.each([false, true])("leaves coverage unchanged at zero pen pressure (eraser: %s)", eraser => {
    const raster = canvas(0.5);
    const zero = brushPressure("pen", 0);
    drawBrush(raster.context, point, point, brush, eraser, bounds, zero);
    drawBrush(raster.context, point, { x: 6, y: 4 }, brush, eraser, bounds, zero, zero);
    expect(raster.dabs).toHaveLength(0);
    expect(raster.coverage()).toBe(0.5);
  });

  it.each([["mouse", 0.5], ["touch", 0], ["pen", NaN], ["pen", Infinity], ["pen", 1]] as const)(
    "keeps full-strength painting and destination-out erasure for %s pressure %s",
    (pointerType, pressure) => {
      const raster = canvas();
      const strength = brushPressure(pointerType, pressure);
      drawBrush(raster.context, point, point, brush, false, bounds, strength);
      expect(raster.coverage()).toBeCloseTo(0.8);
      drawBrush(raster.context, point, point, brush, true, bounds, strength);
      expect(raster.dabs).toEqual([
        { alpha: brush.opacity, operation: "source-over" },
        { alpha: brush.opacity, operation: "destination-out" },
      ]);
      expect(raster.coverage()).toBeCloseTo(0.16);
    },
  );
});
