import { canvasError } from "../canvasApi";
import { drawing, encodePng } from "../canvasPixels";
import { colourOf } from "../cutout/cutoutPixels";
import { maskCoverage } from "../region/regionState";
import type { CanvasBounds, CanvasSelection } from "../canvasTypes";

type Size = { width: number; height: number };

/** Color blend: transfer chroma, retain source luminance, and reduce saturation only at the gamut boundary. */
export function tintPixels(pixels: Uint8ClampedArray, mask: Uint8Array, bounds: CanvasBounds, stride: number, hex: string) {
  const [r, g, b] = colourOf(hex);
  const luma = 0.3 * r + 0.59 * g + 0.11 * b;
  const low = luma - Math.min(r, g, b);
  const high = Math.max(r, g, b) - luma;
  const knockout = new Uint8ClampedArray(pixels.length);
  for (let y = 0; y < bounds.height; y++) {
    const start = (y + bounds.y) * stride + bounds.x;
    for (let x = 0; x < bounds.width; x++) {
      const i = (y * bounds.width + x) * 4;
      const amount = mask[start + x] / 255;
      if (!amount || !pixels[i + 3]) {
        pixels[i + 3] = 0;
        continue;
      }
      const light = 0.3 * pixels[i] + 0.59 * pixels[i + 1] + 0.11 * pixels[i + 2];
      const scale = Math.min(1, low > 0 ? light / low : 1, high > 0 ? (255 - light) / high : 1);
      pixels[i] += amount * (light + scale * (r - luma) - pixels[i]);
      pixels[i + 1] += amount * (light + scale * (g - luma) - pixels[i + 1]);
      pixels[i + 2] += amount * (light + scale * (b - luma) - pixels[i + 2]);
      knockout[i + 3] = 255;
    }
  }
  return knockout;
}

export async function recolourPng(source: Blob, selection: CanvasSelection, doc: Size, colour: string) {
  const { x, y, width, height } = selection.bounds;
  if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 ||
      x < 0 || y < 0 || x + width > doc.width || y + height > doc.height) throw canvasError("canvas_mask_bounds");
  const mask = await maskCoverage(selection.mask, doc);
  const bitmap = await createImageBitmap(source);
  const context = drawing(width, height);
  try {
    if (bitmap.width !== doc.width || bitmap.height !== doc.height) throw canvasError("canvas_stale_action");
    context.drawImage(bitmap, -x, -y);
  } finally {
    bitmap.close();
  }
  const image = context.getImageData(0, 0, width, height);
  const knockout = tintPixels(image.data, mask, selection.bounds, doc.width, colour);
  if (!knockout.some(value => value !== 0)) throw canvasError("canvas_mask_bounds");
  context.putImageData(image, 0, 0);
  const png = await encodePng(context.canvas);
  image.data.set(knockout);
  context.putImageData(image, 0, 0);
  return { png, knockout: await encodePng(context.canvas) };
}
