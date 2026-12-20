import { canvasError } from "../canvasApi";
import { drawing, encodePng } from "../canvasPixels";
import type { CanvasBounds, CanvasSelection } from "../canvasTypes";
import { colourOf } from "../cutout/cutoutPixels";
import { maskCoverage } from "../region/regionState";

/** Inside stroke in document pixels. Distance to the nearest unselected pixel
 * includes interior holes and a one-pixel exterior around a cropped selection.
 * Two separable passes keep the cost linear even for a thick stroke. */
export function outlinePixels(mask: Uint8Array, stride: number, area: CanvasBounds, thickness: number,
                              hex: string, rgba: Uint8ClampedArray): boolean {
  const { x, y, width, height } = area;
  const [r, g, b] = colourOf(hex);
  const horizontal = new Uint16Array(width * height);
  for (let row = 0; row < height; row++) {
    const input = (row + y) * stride + x;
    const offset = row * width;
    let distance = 0;
    for (let col = 0; col < width; col++) {
      distance = mask[input + col] >= 128 ? distance + 1 : 0;
      horizontal[offset + col] = distance;
    }
    distance = 0;
    for (let col = width - 1; col >= 0; col--) {
      distance = horizontal[offset + col] ? distance + 1 : 0;
      horizontal[offset + col] = Math.min(distance, horizontal[offset + col]);
    }
  }

  // Lower envelope of squared distances dx² + (row - sourceRow)².
  const sources = new Int32Array(height);
  const starts = new Float64Array(height);
  const costs = new Float64Array(height);
  let painted = false;
  for (let col = 0; col < width; col++) {
    let end = -1;
    for (let row = 0; row < height; row++) {
      const dx = horizontal[row * width + col];
      costs[row] = dx * dx + row * row;
      let start = -Infinity;
      while (end >= 0) {
        const prev = sources[end];
        start = (costs[row] - costs[prev]) / (2 * (row - prev));
        if (start > starts[end]) break;
        end--;
      }
      sources[++end] = row;
      starts[end] = start;
    }
    let active = 0;
    for (let row = 0; row < height; row++) {
      while (active < end && starts[active + 1] <= row) active++;
      const coverage = mask[(row + y) * stride + x + col];
      if (!coverage) continue;
      const nearest = sources[active];
      const dx = horizontal[nearest * width + col];
      const dy = row - nearest;
      const distance = Math.min(row + 1, height - row, Math.sqrt(dx * dx + dy * dy));
      if (distance >= thickness + 1) continue;
      const index = (row * width + col) * 4;
      rgba[index] = r;
      rgba[index + 1] = g;
      rgba[index + 2] = b;
      rgba[index + 3] = coverage * Math.min(1, thickness + 1 - distance);
      painted ||= rgba[index + 3] > 0;
    }
  }
  return painted;
}

export async function strokePng(selection: CanvasSelection, doc: { width: number; height: number },
                                thickness: number, colour: string, empty: string) {
  const { x, y, width, height } = selection.bounds;
  if (![x, y, width, height, thickness].every(Number.isSafeInteger) || thickness < 1 ||
      width < 1 || height < 1 || x < 0 || y < 0 || x + width > doc.width || y + height > doc.height) {
    throw canvasError("canvas_mask_bounds", empty);
  }
  const mask = await maskCoverage(selection.mask, doc);
  const ctx = drawing(width, height);
  const pixels = ctx.createImageData(width, height);
  if (!outlinePixels(mask, doc.width, selection.bounds, thickness, colour, pixels.data)) {
    throw canvasError("canvas_mask_bounds", empty);
  }
  ctx.putImageData(pixels, 0, 0);
  return encodePng(ctx.canvas);
}
