import { canvasError } from "../canvasApi";
import { drawing, encodePng } from "../canvasPixels";
import type { CanvasBounds } from "../canvasTypes";

type Size = { width: number; height: number };

const decode = (blob: Blob) => createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });

function requireSize(actual: Size, expected: Size) {
  if (actual.width !== expected.width || actual.height !== expected.height) throw canvasError("canvas_mask_size_mismatch");
}

/** The selected part of the frozen composite as its own picture, transparent outside the selection. */
export async function cutoutPng(composite: Blob, mask: Blob, bounds: CanvasBounds, size: Size): Promise<Blob> {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) || bounds.width < 1 || bounds.height < 1
    || bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > size.width || bounds.y + bounds.height > size.height) {
    throw canvasError("canvas_mask_bounds");
  }
  const [picture, coverage] = await Promise.all([decode(composite), decode(mask)]);
  try {
    requireSize(picture, size);
    requireSize(coverage, size);
    const source = drawing(size.width, size.height);
    source.drawImage(picture, 0, 0);
    const pixels = source.getImageData(0, 0, size.width, size.height);
    const shape = drawing(size.width, size.height);
    shape.drawImage(coverage, 0, 0);
    const alpha = shape.getImageData(0, 0, size.width, size.height).data;
    for (let index = 0; index < pixels.data.length; index += 4) {
      pixels.data[index + 3] = Math.round(pixels.data[index + 3] * alpha[index] * alpha[index + 3] / 65025);
    }
    const cropped = drawing(bounds.width, bounds.height);
    cropped.putImageData(pixels, -bounds.x, -bounds.y);
    return await encodePng(cropped.canvas);
  } finally {
    picture.close();
    coverage.close();
  }
}

export type CarveColour = readonly [number, number, number];

function colourOf(hex: string): CarveColour {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw canvasError("canvas_invalid_brush");
  const raw = match[1].length === 3 ? match[1].split("").map((part) => part + part).join("") : match[1];
  return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
}

/** Removes the selected pixels from one layer; with a colour it paints the selection in that colour instead. */
export function carvePixels(
  data: Uint8ClampedArray, width: number, height: number, shape: Uint8ClampedArray,
  docWidth: number, docHeight: number, offset: { x: number; y: number }, fill: CarveColour | null,
): boolean {
  let changed = false;
  for (let y = 0; y < height; y++) {
    const docY = offset.y + y;
    if (docY < 0 || docY >= docHeight) continue;
    for (let x = 0; x < width; x++) {
      const docX = offset.x + x;
      if (docX < 0 || docX >= docWidth) continue;
      const at = (docY * docWidth + docX) * 4;
      const cover = shape[at] * shape[at + 3] / 65025;
      if (cover <= 0) continue;
      const index = (y * width + x) * 4;
      changed = true;
      if (fill === null) {
        data[index + 3] = Math.round(data[index + 3] * (1 - cover));
      } else {
        data[index] = Math.round(data[index] * (1 - cover) + fill[0] * cover);
        data[index + 1] = Math.round(data[index + 1] * (1 - cover) + fill[1] * cover);
        data[index + 2] = Math.round(data[index + 2] * (1 - cover) + fill[2] * cover);
        data[index + 3] = Math.round(data[index + 3] * (1 - cover) + 255 * cover);
      }
    }
  }
  return changed;
}

export async function carveLayerPng(layer: Blob, mask: Blob, doc: Size, offset: { x: number; y: number }, fill: string | null): Promise<Blob | null> {
  const [picture, coverage] = await Promise.all([decode(layer), decode(mask)]);
  try {
    requireSize(coverage, doc);
    const canvas = drawing(picture.width, picture.height);
    canvas.drawImage(picture, 0, 0);
    const pixels = canvas.getImageData(0, 0, picture.width, picture.height);
    const shape = drawing(doc.width, doc.height);
    shape.drawImage(coverage, 0, 0);
    const alpha = shape.getImageData(0, 0, doc.width, doc.height).data;
    if (!carvePixels(pixels.data, picture.width, picture.height, alpha, doc.width, doc.height, offset, fill === null ? null : colourOf(fill))) return null;
    canvas.putImageData(pixels, 0, 0);
    return await encodePng(canvas.canvas);
  } finally {
    picture.close();
    coverage.close();
  }
}

/** The picture resampled to the new size, the pixels of the source kept as they were. */
export async function resamplePng(png: Blob, width: number, height: number): Promise<Blob> {
  if (![width, height].every((value) => Number.isSafeInteger(value) && value >= 1 && value <= 32768)) {
    throw canvasError("canvas_invalid_layer");
  }
  const bitmap = await decode(png);
  try {
    const context = drawing(width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    return await encodePng(context.canvas);
  } finally {
    bitmap.close();
  }
}
