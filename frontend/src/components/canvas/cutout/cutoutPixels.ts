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
  const picture = await decode(composite);
  let coverage: ImageBitmap | undefined;
  try {
    requireSize(picture, size);
    coverage = await decode(mask);
    requireSize(coverage, size);
    const { width, height, x, y } = bounds;
    const source = drawing(width, height);
    source.drawImage(picture, -x, -y);
    const pixels = source.getImageData(0, 0, width, height);
    const shape = drawing(width, height);
    shape.drawImage(coverage, -x, -y);
    const alpha = shape.getImageData(0, 0, width, height).data;
    for (let index = 0; index < pixels.data.length; index += 4) {
      pixels.data[index + 3] = Math.round(pixels.data[index + 3] * alpha[index] * alpha[index + 3] / 65025);
    }
    source.putImageData(pixels, 0, 0);
    return await encodePng(source.canvas);
  } finally {
    picture.close();
    coverage?.close();
  }
}

type CarveColour = readonly [number, number, number];

export function colourOf(hex: string): CarveColour {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw canvasError("canvas_invalid_brush");
  const raw = match[1].length === 3 ? match[1].split("").map((part) => part + part).join("") : match[1];
  return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
}

/** The backing is cropped to the same extent as the movable cutout. With no fill its alpha erases the composite. */
export async function cutoutBacking(mask: Blob, bounds: CanvasBounds, doc: Size, colour: string | null): Promise<Blob> {
  const coverage = await decode(mask);
  try {
    requireSize(coverage, doc);
    const { width, height, x, y } = bounds;
    const context = drawing(width, height);
    context.drawImage(coverage, -x, -y);
    const shape = context.getImageData(0, 0, width, height);
    const [r, g, b] = colour === null ? [0, 0, 0] : colourOf(colour);
    const pixels = shape.data;
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i + 3] = Math.round(pixels[i] * pixels[i + 3] / 255);
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
    }
    context.putImageData(shape, 0, 0);
    return await encodePng(context.canvas);
  } finally {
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
