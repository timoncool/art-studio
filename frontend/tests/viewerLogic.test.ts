import { describe, expect, it } from "vitest";
import { appliedRows, differenceOf, dividerAt, moveDivider, pngText, recallOfWork } from "../src/components/viewer/viewerLogic";
import { isOriginalKey, keyAction } from "../src/components/viewer/lightboxLogic";
import type { ModelCard, Work } from "../src/lib/art";

const key = (code: string, extra: { shiftKey?: boolean; ctrlKey?: boolean } = {}) =>
  ({ key: code.replace("Key", ""), code, ctrlKey: false, metaKey: false, altKey: false, ...extra });

const work = (patch: Partial<Work> = {}, settings: Record<string, unknown> = {}): Work => ({
  id: "w1", created_at: 1, file: "a.png", width: 1024, height: 768, prompt: "a lake", operation: "create", favorite: false, disliked: false,
  recipe: { model: "m1", prompt: "a lake", negative: "blur", steps: 20 },
  origin: { engine: "sdcpp", engine_version: "1.2", model: "Krea", family: "krea", place: "local", seed: 7, settings },
  timings: { load_ms: 1000, steps_ms: 2000, decode_ms: 500 },
  ...patch,
});

describe("viewer keys", () => {
  it("opens the comparison on C and the strip on T", () => {
    expect(keyAction(key("KeyC"))).toBe("compare");
    expect(keyAction(key("KeyT"))).toBe("strip");
  });
  it("repeats settings only with Shift", () => {
    expect(keyAction(key("KeyA", { shiftKey: true }))).toBe("repeatAll");
    expect(keyAction(key("KeyR", { shiftKey: true }))).toBe("repeatNoSeed");
    expect(keyAction(key("KeyP", { shiftKey: true }))).toBe("repeatPrompt");
    expect(keyAction(key("KeyS", { shiftKey: true }))).toBe("repeatSeed");
    expect(keyAction(key("KeyD", { shiftKey: true }))).toBe("repeatSize");
    expect(keyAction(key("KeyA"))).toBeNull();
    expect(keyAction(key("KeyA", { shiftKey: true, ctrlKey: true }))).toBeNull();
  });
  it("knows the key held for the original", () => {
    expect(isOriginalKey({ key: "\\", code: "Backslash" })).toBe(true);
    expect(isOriginalKey({ key: "a", code: "KeyA" })).toBe(false);
  });
});

describe("curtain divider", () => {
  it("moves by arrows and jumps to the ends", () => {
    expect(moveDivider(50, "ArrowRight")).toBe(55);
    expect(moveDivider(50, "ArrowLeft")).toBe(45);
    expect(moveDivider(98, "ArrowRight")).toBe(100);
    expect(moveDivider(50, "Home")).toBe(0);
    expect(moveDivider(50, "End")).toBe(100);
    expect(moveDivider(50, "a")).toBeNull();
  });
  it("follows the pointer inside the box only", () => {
    expect(dividerAt(150, 100, 200)).toBe(25);
    expect(dividerAt(50, 100, 200)).toBe(0);
    expect(dividerAt(500, 100, 200)).toBe(100);
    expect(dividerAt(5, 0, 0)).toBe(50);
  });
});

describe("differenceOf", () => {
  it("is black for equal pictures and counts no changed pixel", () => {
    const a = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
    const { data, changed } = differenceOf(a, a.slice());
    expect(Array.from(data)).toEqual([0, 0, 0, 255, 0, 0, 0, 255]);
    expect(changed).toBe(0);
  });
  it("is the absolute difference per channel, amplified and clamped", () => {
    const a = new Uint8ClampedArray([10, 20, 30, 255, 0, 0, 0, 255]);
    const b = new Uint8ClampedArray([15, 10, 30, 255, 200, 0, 0, 255]);
    const { data, changed } = differenceOf(a, b, 2);
    expect(Array.from(data)).toEqual([10, 20, 0, 255, 255, 0, 0, 255]);
    expect(changed).toBe(2);
  });
  it("refuses pictures of different size", () => {
    expect(() => differenceOf(new Uint8ClampedArray(4), new Uint8ClampedArray(8))).toThrow();
  });
});

describe("appliedRows", () => {
  it("lists only what the engine reported", () => {
    const rows = appliedRows(work({}, { sample_params: { sample_method: "euler", sample_steps: 8 }, loras: [{ path: "style.safetensors", multiplier: 0.8 }] }));
    const by = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    expect(by.model).toBe("Krea");
    expect(by.sampler).toBe("euler");
    expect(by.steps).toBe("8");
    expect(by.loras).toBe("style.safetensors × 0.8");
    expect(by.seed).toBe("7");
    expect(by.time).toBe("3.5 s");
    expect(by.guidance).toBeUndefined();
    expect(by.scheduler).toBeUndefined();
    expect(by.hash).toBeUndefined();
  });
  it("does not take the requested steps for applied ones", () => {
    expect(appliedRows(work()).some((row) => row.key === "steps")).toBe(false);
  });
  it("carries the model hash when the record has one", () => {
    expect(appliedRows(work({}, { model_hash: "abc123" })).find((row) => row.key === "hash")?.value).toBe("abc123");
  });
});

describe("recallOfWork", () => {
  const models = [{ id: "m1" } as ModelCard];
  it("takes everything with the seed, or without it", () => {
    expect(recallOfWork(work(), "all", models)).toMatchObject({ modelId: "m1", prompt: "a lake", negative: "blur", steps: 20, seed: 7, size: { width: 1024, height: 768 } });
    expect(recallOfWork(work(), "noSeed", models)?.seed).toBeNull();
  });
  it("takes one part", () => {
    expect(recallOfWork(work(), "seed", models)).toEqual({ seed: 7 });
    expect(recallOfWork(work(), "size", models)).toEqual({ size: { width: 1024, height: 768 } });
    expect(recallOfWork(work(), "prompt", models)).toEqual({ prompt: "a lake", negative: "blur" });
  });
  it("has no model when the model is not installed here", () => {
    expect(recallOfWork(work(), "all", [])?.modelId).toBeNull();
  });
});

describe("pngText", () => {
  const chunk = (type: string, body: number[]) => {
    const out = [0, 0, 0, body.length, ...Array.from(type).map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
    return out;
  };
  const text = (value: string) => Array.from(new TextEncoder().encode(value));
  const itxt = (keyword: string, value: string) => chunk("iTXt", [...text(keyword), 0, 0, 0, 0, 0, ...text(value)]);
  const png = (...chunks: number[][]) => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunks.flat(), ...chunk("IDAT", [1])]);
  it("reads the A1111 text and the own record before the image data", () => {
    const found = pngText(png(itxt("parameters", "a lake\nSteps: 20"), itxt("art-studio", "{\"id\":\"w1\"}"), chunk("tEXt", [...text("Software"), 0, ...text("x")])));
    expect(found.parameters).toBe("a lake\nSteps: 20");
    expect(found["art-studio"]).toBe("{\"id\":\"w1\"}");
    expect(found.Software).toBe("x");
  });
  it("refuses what is not a PNG and a compressed text", () => {
    expect(() => pngText(new Uint8Array([1, 2, 3]))).toThrow("not a PNG");
    expect(() => pngText(png(chunk("iTXt", [...text("parameters"), 0, 1, 0, 0, 0, 9])))).toThrow("compressed");
  });
});
