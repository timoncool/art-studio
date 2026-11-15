import { describe, expect, it } from "vitest";
import {
  centerOn, clampPan, factRows, fitScale, itemsOfTask, keyAction, MAX_ZOOM, neighbours, nextZoom, ROOM, toggleTarget, wheelZoom, zoomAround,
  type LightboxItem,
} from "../src/components/viewer/lightboxLogic";
import type { TaskView, UnitView } from "../src/components/create/createStore";

const date = (seconds: number) => `at ${seconds}`;
const item = (patch: Partial<LightboxItem> = {}): LightboxItem => ({ id: "w1", prompt: "a lake", width: 1024, height: 768, ...patch });

describe("neighbours", () => {
  it("has no previous at the first picture and no next at the last", () => {
    expect(neighbours(0, 3)).toEqual({ prev: null, next: 1 });
    expect(neighbours(2, 3)).toEqual({ prev: 1, next: null });
    expect(neighbours(1, 3)).toEqual({ prev: 0, next: 2 });
  });
  it("has neither for a single picture or an index that is not a picture", () => {
    expect(neighbours(0, 1)).toEqual({ prev: null, next: null });
    expect(neighbours(-1, 3)).toEqual({ prev: null, next: null });
    expect(neighbours(3, 3)).toEqual({ prev: null, next: null });
    expect(neighbours(0, 0)).toEqual({ prev: null, next: null });
  });
});

describe("fitScale", () => {
  it("shrinks a large picture to the area", () => {
    expect(fitScale(2000, 1000, 1000, 1000)).toBe(0.5);
    expect(fitScale(1000, 2000, 1000, 500)).toBe(0.25);
  });
  it("never goes above 1 for a small picture", () => {
    expect(fitScale(200, 100, 1000, 1000)).toBe(1);
  });
  it("fits the room left after the toolbar row and the margins", () => {
    expect(fitScale(8192, 8192, 1000, 900, ROOM)).toBeCloseTo((900 - 56 - 24) / 8192);
    expect(fitScale(8192, 8192, 1000, 900, ROOM) * 8192).toBeLessThanOrEqual(900 - ROOM.top - ROOM.bottom);
    expect(fitScale(4000, 1000, 1000, 900, ROOM)).toBeCloseTo((1000 - 48) / 4000);
    expect(fitScale(100, 100, 1000, 900, ROOM)).toBe(1);
  });
  it("is 1 when a size is unknown", () => {
    expect(fitScale(0, 100, 1000, 1000)).toBe(1);
    expect(fitScale(100, 100, 0, 0)).toBe(1);
  });
});

describe("zoom steps", () => {
  it("steps by 1.2 in and out", () => {
    expect(nextZoom(1, 1, 0.5)).toBeCloseTo(1.2);
    expect(nextZoom(1.2, -1, 0.5)).toBeCloseTo(1);
  });
  it("stays between the fitted scale and 8", () => {
    expect(nextZoom(0.55, -1, 0.5)).toBe(0.5);
    expect(nextZoom(7.5, 1, 0.5)).toBe(MAX_ZOOM);
    expect(nextZoom(MAX_ZOOM, 1, 0.5)).toBe(MAX_ZOOM);
    expect(nextZoom(0.5, -1, 0.5)).toBe(0.5);
  });
  it("takes a mouse notch as one step and clamps the wheel too", () => {
    expect(wheelZoom(1, -100, false, 0.5)).toBeCloseTo(1.2);
    expect(wheelZoom(1, 100, false, 0.5)).toBeCloseTo(1 / 1.2);
    expect(wheelZoom(0.5, 100, false, 0.5)).toBe(0.5);
    expect(wheelZoom(7, -1000, false, 0.5)).toBe(MAX_ZOOM);
    expect(wheelZoom(1, -10, true, 0.5)).toBeGreaterThan(1);
  });
  it("goes to real pixels from the fitted view and back to fitted from anywhere above", () => {
    expect(toggleTarget(0.5, 0.5)).toBe("actual");
    expect(toggleTarget(0.8, 0.5)).toBe("actual");
    expect(toggleTarget(1, 0.5)).toBe("fit");
    expect(toggleTarget(3, 0.5)).toBe("fit");
  });
});

describe("pan", () => {
  it("centres a picture smaller than the area and keeps a larger one inside it", () => {
    expect(clampPan(0, 400, 1000)).toBe(300);
    expect(clampPan(50, 2000, 1000)).toBe(0);
    expect(clampPan(-5000, 2000, 1000)).toBe(-1000);
    expect(clampPan(-300, 2000, 1000)).toBe(-300);
  });
  it("centres a fitted picture in the room under the toolbar, not in the whole area", () => {
    expect(clampPan(0, 400, 1000, 56, 24)).toBe(56 + (920 - 400) / 2);
    expect(clampPan(0, 920, 1000, 56, 24)).toBe(56);
  });
  it("moves smoothly to the centre of the whole area as the picture grows, and lets a zoomed one reach the edges", () => {
    expect(clampPan(0, 1000, 1000, 56, 24)).toBe(0);
    const mid = clampPan(0, 960, 1000, 56, 24);
    expect(mid).toBeGreaterThan(20);
    expect(mid).toBeLessThan(56);
    expect(clampPan(10, 2000, 1000, 56, 24)).toBe(0);
  });
  it("keeps the point under the cursor when zooming", () => {
    expect(zoomAround(0, 500, 1, 2, 2000, 1000)).toBe(-500);
  });
  it("puts a point in the middle of the area", () => {
    expect(centerOn(1000, 1, 2000, 1000)).toBe(-500);
    expect(centerOn(0, 1, 2000, 1000)).toBe(0);
  });
});

describe("keyAction", () => {
  const press = (key: string, code = "", extra: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {}) =>
    keyAction({ key, code, ctrlKey: false, metaKey: false, altKey: false, ...extra });
  it("maps the arrows", () => {
    expect(press("ArrowLeft", "ArrowLeft")).toBe("prev");
    expect(press("ArrowRight", "ArrowRight")).toBe("next");
  });
  it("zooms in on plus and equals by key or by code, with or without Shift", () => {
    expect(press("+")).toBe("zoomIn");
    expect(press("=")).toBe("zoomIn");
    expect(press("", "Equal")).toBe("zoomIn");
    expect(press("+", "Equal")).toBe("zoomIn");
    expect(press("+", "NumpadAdd")).toBe("zoomIn");
    expect(press("", "NumpadAdd")).toBe("zoomIn");
  });
  it("zooms out on minus and underscore by key or by code", () => {
    expect(press("-")).toBe("zoomOut");
    expect(press("_")).toBe("zoomOut");
    expect(press("", "Minus")).toBe("zoomOut");
    expect(press("-", "NumpadSubtract")).toBe("zoomOut");
    expect(press("", "NumpadSubtract")).toBe("zoomOut");
  });
  it("maps fit, real pixels, full screen and the panel, in any keyboard layout", () => {
    expect(press("0", "Digit0")).toBe("fit");
    expect(press("0", "Numpad0")).toBe("fit");
    expect(press("1", "Digit1")).toBe("actual");
    expect(press("1", "Numpad1")).toBe("actual");
    expect(press("f", "KeyF")).toBe("fullscreen");
    expect(press("а", "KeyF")).toBe("fullscreen");
    expect(press("F")).toBe("fullscreen");
    expect(press("i", "KeyI")).toBe("panel");
    expect(press("ш", "KeyI")).toBe("panel");
    expect(press("I")).toBe("panel");
  });
  it("ignores other keys and any key with Ctrl, Meta or Alt held", () => {
    expect(press("a", "KeyA")).toBeNull();
    expect(press("Enter", "Enter")).toBeNull();
    expect(press("+", "Equal", { ctrlKey: true })).toBeNull();
    expect(press("-", "Minus", { metaKey: true })).toBeNull();
    expect(press("ArrowLeft", "ArrowLeft", { altKey: true })).toBeNull();
  });
});

describe("factRows", () => {
  it("lists what a library work has, in order", () => {
    const rows = factRows(item({ model: "flux", seed: 7, created: 100 }), date);
    expect(rows.map((row) => row.key)).toEqual(["model", "size", "seed", "made"]);
    expect(rows[1].value).toBe("1024 × 768");
    expect(rows[3].value).toBe("at 100");
  });
  it("lists steps, guidance, sampler and scheduler when present", () => {
    const rows = factRows(item({ model: "m", steps: 20, seed: 0, guidance: 3.5, sampler: "euler", scheduler: "simple" }), date);
    expect(rows.map((row) => row.key)).toEqual(["model", "size", "steps", "seed", "guidance", "sampler", "scheduler"]);
  });
  it("has no row for what is absent", () => {
    const rows = factRows(item({ width: 0, height: 0, steps: 0 }), date);
    expect(rows).toEqual([]);
  });
});

describe("itemsOfTask", () => {
  const unit = (index: number, work: string | null, steps = 0): UnitView => ({
    jobId: null, index, seed: index, status: work ? "done" : "running", position: null, stage: null, step: 0, steps, pct: 0, frame: 0,
    work, size: { width: 512, height: 512 }, error: null, refusal: {},
  });
  it("takes the units that have a work, in order", () => {
    const task: TaskView = { id: "t", prompt: "p", model: "m", operation: "create", units: [unit(0, "a", 20), unit(1, null), unit(2, "c")] };
    const items = itemsOfTask(task);
    expect(items.map((one) => one.id)).toEqual(["a", "c"]);
    expect(items[0].steps).toBe(20);
    expect(items[1].steps).toBeUndefined();
    expect(items[0].prompt).toBe("p");
  });
});
