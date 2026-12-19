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
