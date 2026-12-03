import { describe, expect, it } from "vitest";
import { objectsToLayers } from "../src/components/canvas/region/objectsToLayers";

const size = { width: 2, height: 2 };
const sourceBytes = [10, 20, 30, 255, 40, 50, 60, 201, 70, 80, 90, 127, 100, 110, 120, 0];
const source = { ...size, data: Uint8ClampedArray.from(sourceBytes) };
const first = { ...size, input_id: "mask-z", data: Uint8Array.of(255, 128, 0, 255) };
const second = { ...size, input_id: "mask-a", data: Uint8Array.of(0, 255, 128, 0) };

describe("objectsToLayers", () => {
  it("projects overlapping masks independently in first-seen ID order", () => {
    const duplicate = { ...first, data: first.data.slice() };
    const layers = objectsToLayers(source, [first, second, duplicate]);

    expect(layers).toEqual([
      { ...size, input_id: "mask-z", data: Uint8ClampedArray.of(10, 20, 30, 255, 40, 50, 60, 101, 70, 80, 90, 0, 100, 110, 120, 0) },
      { ...size, input_id: "mask-a", data: Uint8ClampedArray.of(10, 20, 30, 0, 40, 50, 60, 201, 70, 80, 90, 64, 100, 110, 120, 0) },
    ]);
    expect(source.data).toEqual(Uint8ClampedArray.from(sourceBytes));
  });

  it.each([
    { mask: { ...second, data: new Uint8Array(4) }, code: "result_invalid" },
    { mask: { ...second, data: new Uint8Array(0) }, code: "region_size_mismatch" },
    { mask: { ...second, width: 4, height: 1 }, code: "region_size_mismatch" },
    { mask: { ...second, input_id: "" }, code: "result_invalid" },
    { mask: { ...second, input_id: first.input_id }, code: "result_invalid" },
  ])("rejects a batch ending with an invalid mask ($code)", ({ mask, code }) => {
    expect(() => objectsToLayers(source, [first, mask])).toThrow(expect.objectContaining({ code }));
    expect(source.data).toEqual(Uint8ClampedArray.from(sourceBytes));
  });

  it("rejects malformed source bytes and an empty mask list", () => {
    expect(() => objectsToLayers({ ...source, data: source.data.slice(1) }, [first]))
      .toThrow(expect.objectContaining({ code: "region_size_mismatch" }));
    expect(() => objectsToLayers(source, [])).toThrow(expect.objectContaining({ code: "result_invalid" }));
  });
});
