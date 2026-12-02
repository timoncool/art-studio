import { describe, expect, it } from "vitest";
import { centeredView, toViewport, visibleStageWidth, zoomAt } from "../src/components/canvas/canvasPixels";

describe("canvas viewport", () => {
  const stage = { left: 96, right: 1280, top: 180, bottom: 720, width: 1184 };
  const inspector = { left: 970, right: 1280, top: 160, bottom: 730 };

  it("fits the entire document with padding left of the overlay", () => {
    const width = visibleStageWidth(stage, stage.width, inspector);
    const view = centeredView(1800, 900, width, 540);
    const corner = toViewport(view, { x: 1800, y: 900 });

    expect(width).toBe(874);
    expect(view.scale).toBeCloseTo(826 / 1800);
    expect(view.x).toBeCloseTo(24);
    expect(corner.x + stage.left).toBeCloseTo(inspector.left - 24);
    expect(corner.y).toBeLessThan(540 - 24);
    expect(view.y).toBeCloseTo(540 - corner.y);
  });

  it("uses the entire viewport for a closed or docked inspector", () => {
    expect(visibleStageWidth(stage, stage.width, { left: 0, right: 0, top: 0, bottom: 0 }))
      .toBe(stage.width);
    expect(visibleStageWidth(stage, stage.width, { ...inspector, left: stage.right, right: 1590 }))
      .toBe(stage.width);
  });

  it("accounts for viewport transforms when measuring the overlay", () => {
    expect(visibleStageWidth(stage, stage.width * 2, inspector)).toBe(1748);
  });

  it("recenters at the actual scale and keeps wheel zoom anchored to the pointer", () => {
    const actual = centeredView(1800, 900, 874, 540, true);
    const pointer = toViewport(actual, { x: 900, y: 450 });
    const zoom = zoomAt(actual, pointer, 0.5);

    expect(actual.scale).toBe(1);
    expect(pointer).toEqual({ x: 437, y: 270 });
    expect(zoom.scale).toBe(0.5);
    expect(toViewport(zoom, { x: 900, y: 450 })).toEqual(pointer);
  });
});
