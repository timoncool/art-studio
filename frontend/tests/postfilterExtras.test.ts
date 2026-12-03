import { expect, it, vi } from "vitest";
import { renderDocument } from "../src/components/canvas/canvasPixels";
import type { EditorDescriptor, LayerTag } from "../src/components/canvas/canvasTypes";

it("attached replacement composites its parent exactly once", () => {
  const insideMask = 0;
  const outsideMask = 1;
  // Premultiplied RGBA; a prepared neutral replacement preserves both samples.
  const original = [[0.5, 0, 0, 0.5], [0, 0, 0.25, 0.25]];
  const replacement = original.map(pixel => [...pixel]);
  const parent = {
    kind: "layer", name: "Parent", png: { hash: "parent" },
    x: 0, y: 0, opacity: 0.5, visible: true, op: "svg:src-over",
  } as const;
  const filter = { ...parent, name: "Filter", png: { hash: "filter" }, opacity: 1 };
  const parentTag = { id: "parent", kind: "raster", locked: false } as const;
  const filterTag = { id: "filter", kind: "filter", locked: false } as const;
  const attached = { ...filterTag, meta: { parentId: parentTag.id } };
  const render = (stack: EditorDescriptor["stack"], layers: LayerTag[]) => {
    const result = original.map(pixel => pixel.map(() => 0));
    const context = {
      canvas: { width: 2, height: 1 },
      save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), setTransform: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), clip: vi.fn(), rect: vi.fn(),
      globalAlpha: 1, globalCompositeOperation: "source-over",
      drawImage(source: number[][], x: number, y: number) {
        expect([x, y, this.globalCompositeOperation]).toEqual([0, 0, "source-over"]);
        source.forEach((pixel, index) => {
          const alpha = pixel[3] * this.globalAlpha;
          result[index] = pixel.map((channel, component) =>
            channel * this.globalAlpha + result[index][component] * (1 - alpha));
        });
      },
    };
    const pixels = vi.fn((_ref, id: string) => {
      if (id === parentTag.id) return original as unknown as ImageBitmap;
      if (id === filterTag.id) return replacement as unknown as ImageBitmap;
      throw new Error(`Unexpected raster: ${id}`);
    });
    renderDocument(context as unknown as CanvasRenderingContext2D,
      { width: 2, height: 1, stack, merged: { hash: "merged" }, work_ids: [] },
      { version: 1, layers }, pixels, { x: 0, y: 0, scale: 1 });
    return { result, pixels };
  };

  const baseline = render([parent], [parentTag]).result;
  expect(baseline[insideMask]).toEqual([0.25, 0, 0, 0.25]);
  expect(baseline[outsideMask]).toEqual([0, 0, 0.125, 0.125]);
  const filtered = render([filter, parent], [attached, parentTag]);
  expect(filtered.result).toEqual(baseline);
  expect(filtered.pixels).toHaveBeenCalledExactlyOnceWith(filter.png, filterTag.id, false);

  const standalone = render([filter, parent], [filterTag, parentTag]);
  expect(standalone.result).toEqual([[0.625, 0, 0, 0.625], [0, 0, 0.34375, 0.34375]]);
  expect(standalone.pixels).toHaveBeenNthCalledWith(1, parent.png, parentTag.id, false);
  expect(standalone.pixels).toHaveBeenNthCalledWith(2, filter.png, filterTag.id, false);

  const hidden = render([filter, { ...parent, visible: false }], [attached, parentTag]);
  expect(hidden.result).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]);
  expect(hidden.pixels).not.toHaveBeenCalled();
});
