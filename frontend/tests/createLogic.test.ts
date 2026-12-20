import { describe, expect, it } from "vitest";
import { actionsFor, anchoredFrame, matchesPreset, dragSide, extended, mainLabel, sameAsTask, sidesFor } from "../src/components/create/createLogic";

const grid = { multiple: 16, max_side: 4096 };
const square = { width: 1024, height: 1024 };

describe("mainLabel", () => {
  it("is Create for a new prompt and Another batch for the task on screen", () => {
    expect(mainLabel({ mode: null, busy: false, again: false })).toBe("go");
    expect(mainLabel({ mode: null, busy: false, again: true })).toBe("again");
  });
  it("names the mode's action while a mode is on", () => {
    expect(mainLabel({ mode: "upscale", busy: false, again: true })).toBe("upscale");
    expect(mainLabel({ mode: "extend", busy: false, again: false })).toBe("extend");
  });
  it("queues while something is being made, in a mode too", () => {
    expect(mainLabel({ mode: null, busy: true, again: true })).toBe("enqueue");
    expect(mainLabel({ mode: "extend", busy: true, again: false })).toBe("enqueue");
  });
});

describe("sameAsTask", () => {
  const task = { prompt: "a lake", model: "m1", operation: "create", units: [{ size: square }, { size: square }] };
  it("holds when the prompt, model, count and size are those of the task", () => {
    expect(sameAsTask(task, { prompt: " a lake ", model: "m1", count: 2, size: square })).toBe(true);
  });
  it("fails on any difference, for a task not made from words, and without a task", () => {
    expect(sameAsTask(task, { prompt: "a sea", model: "m1", count: 2, size: square })).toBe(false);
    expect(sameAsTask(task, { prompt: "a lake", model: "m2", count: 2, size: square })).toBe(false);
    expect(sameAsTask(task, { prompt: "a lake", model: "m1", count: 3, size: square })).toBe(false);
    expect(sameAsTask(task, { prompt: "a lake", model: "m1", count: 2, size: { width: 1024, height: 768 } })).toBe(false);
    expect(sameAsTask({ ...task, operation: "upscale" }, { prompt: "a lake", model: "m1", count: 2, size: square })).toBe(false);
    expect(sameAsTask(null, { prompt: "a lake", model: "m1", count: 2, size: square })).toBe(false);
  });
});

describe("sidesFor", () => {
  it("gives each proportion its sides on the model's grid", () => {
    expect(sidesFor(square, "16:9", grid)).toEqual({ left: 400, right: 400, top: 0, bottom: 0 });
    expect(sidesFor(square, "3:2", grid)).toEqual({ left: 256, right: 256, top: 0, bottom: 0 });
    expect(sidesFor(square, "all", grid)).toEqual({ left: 256, right: 256, top: 256, bottom: 256 });
    expect(sidesFor(square, "9:16", grid)).toEqual({ left: 0, right: 0, top: 400, bottom: 400 });
    expect(extended(square, sidesFor(square, "16:9", grid))).toEqual({ width: 1824, height: 1024 });
  });
  it("adds height to a picture wider than the proportion", () => {
    expect(sidesFor({ width: 2048, height: 768 }, "16:9", grid)).toEqual({ left: 0, right: 0, top: 192, bottom: 192 });
  });
  it("stops at the model's longest side and splits an odd number of steps", () => {
    expect(sidesFor(square, "16:9", { multiple: 64, max_side: 1344 })).toEqual({ left: 128, right: 192, top: 0, bottom: 0 });
  });
  it("keeps every side a multiple of the step", () => {
    for (const aspect of ["16:9", "3:2", "all", "9:16"] as const) {
      const sides = sidesFor({ width: 832, height: 1216 }, aspect, { multiple: 64, max_side: 4096 });
      for (const value of Object.values(sides)) expect(value % 64).toBe(0);
    }
  });
});

describe("dragSide", () => {
  const sides = { left: 400, right: 400, top: 0, bottom: 0 };
  it("moves only the dragged side, snapped to the step", () => {
    expect(dragSide(sides, "right", 37, square, grid)).toEqual({ ...sides, right: 432 });
    expect(dragSide(sides, "top", 100, square, grid)).toEqual({ ...sides, top: 96 });
  });
  it("never goes below nothing", () => {
    expect(dragSide(sides, "left", -1000, square, grid)).toEqual({ ...sides, left: 0 });
  });
  it("never goes past the model's longest side", () => {
    expect(dragSide(sides, "top", 5000, square, grid).top).toBe(3072);
    expect(dragSide(sides, "left", 5000, square, grid).left).toBe(4096 - 1024 - 400);
  });
});

describe("actionsFor", () => {
  it("shows Stop while the picture is being made", () => {
    expect(actionsFor("queued", false, null)).toEqual(["stop"]);
    expect(actionsFor("running", false, "upscale")).toEqual(["stop"]);
  });
  it("shows the full row in the concept's order for a finished picture", () => {
    expect(actionsFor("done", true, null)).toEqual(["like", "dislike", "upscale", "extend", "scenario", "compare", "more"]);
  });
  it("shows nothing in a mode, after a failure or without a work", () => {
    expect(actionsFor("done", true, "extend")).toEqual([]);
    expect(actionsFor("error", false, null)).toEqual([]);
    expect(actionsFor("cancelled", false, null)).toEqual([]);
    expect(actionsFor("done", false, null)).toEqual([]);
  });
});

describe("extension frame", () => {
  const limited = { ...grid, max_pixels: 1280 * 1280 };
  it("applies the pixel limit to both dimensions and the opposite margin", () => {
    expect(extended(square, sidesFor(square, "all", limited))).toEqual({ width: 1280, height: 1280 });
    expect(extended(square, sidesFor(square, "16:9", limited))).toEqual({ width: 1600, height: 1024 });
    const sides = { left: 64, right: 16, top: 256, bottom: 0 };
    expect(dragSide(sides, "right", Infinity, square, limited).right).toBe(192);
    expect(dragSide(sides, "bottom", Infinity, square, limited).bottom).toBe(192);
    for (const side of ["left", "right", "top", "bottom"] as const) {
      expect(dragSide(sides, side, -Infinity, square, limited)[side]).toBe(0);
    }
  });

  it("clears the selected aspect for a custom frame, even after shifting a margin to the other side", () => {
    const preset = sidesFor(square, "16:9", grid);
    expect(matchesPreset(square, preset, "16:9", grid)).toBe(true);
    expect(matchesPreset(square, { ...preset, left: 0, right: 800 }, "16:9", grid)).toBe(false);
    expect(matchesPreset(square, { ...preset, top: 16 }, "16:9", grid)).toBe(false);
  });

  it("keeps the far edge fixed in a narrow viewport, zooming out beyond the gutter", () => {
    const box = new DOMRect(60, 70, 160, 160);
    const area = new DOMRect(20, 30, 240, 240);
    for (const side of ["left", "right", "top", "bottom"] as const) {
      for (const n of [128, 168, 800]) {
        const across = side === "left" || side === "right";
        const size = across ? { width: n, height: 160 } : { width: 160, height: n };
        const frame = anchoredFrame({ box, area, side, scale: 1 }, size);
        const center = parseFloat(across ? frame.left : frame.top) * 2.4;
        const length = parseFloat(frame.width) * 2.4 * (across ? 1 : n / 160);
        expect(length).toBeCloseTo(Math.min(n, 180));
        if (side === "left" || side === "top") expect(center + length / 2).toBeCloseTo(200);
        else expect(center - length / 2).toBeCloseTo(40);
      }
    }
  });
});
