import { describe, expect, it } from "vitest";
import { actionsFor, chainOf, dragSide, extended, mainLabel, sameAsTask, sidesFor } from "../src/components/create/createLogic";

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

describe("chainOf", () => {
  const lineage = {
    a: { parent: null, operation: "create" },
    b: { parent: "a", operation: "upscale" },
    c: { parent: "b", operation: "extend" },
  };
  it("follows the parent links back to the first step", () => {
    expect(chainOf("c", lineage, "extend")).toEqual(["create", "upscale", "extend"]);
    expect(chainOf("a", lineage, "create")).toEqual(["create"]);
  });
  it("is the work's own operation when the screen does not know it", () => {
    expect(chainOf("z", lineage, "upscale")).toEqual(["upscale"]);
  });
  it("stops where the links run out or loop", () => {
    expect(chainOf("d", { d: { parent: "gone", operation: "extend" } }, "extend")).toEqual(["extend"]);
    expect(chainOf("x", { x: { parent: "y", operation: "upscale" }, y: { parent: "x", operation: "create" } }, "upscale")).toEqual(["create", "upscale"]);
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
