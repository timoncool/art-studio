import { expect, it } from "vitest";
import { unpackFrame } from "../src/components/create/unpackFrame";

const header = (channels: number) => `application/octet-stream; width=2; height=1; channels=${channels}`;
it("renders grayscale, RGB and RGBA steps in the same buffer", () => {
  const image = { width: 2, height: 1, data: new Uint8ClampedArray(8) } as ImageData;
  for (const [input, output] of [
    [[2, 3], [2, 2, 2, 255, 3, 3, 3, 255]],
    [[1, 2, 3, 0, 4, 5, 6, 128], [1, 2, 3, 0, 4, 5, 6, 128]],
    [[1, 2, 3, 4, 5, 6], [1, 2, 3, 255, 4, 5, 6, 255]],
  ]) {
    expect(unpackFrame(header(input.length / 2), Uint8Array.from(input), image)).toBe(image);
    expect([...image.data]).toEqual(output);
  }
  expect(() => unpackFrame(header(4), new Uint8Array(7), image)).toThrow("preview_size");
  expect(() => unpackFrame(header(2), new Uint8Array(4), image)).toThrow("preview_header");
});
