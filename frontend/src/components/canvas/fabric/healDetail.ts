import { ApiError, postCoded } from "../../../lib/api";
import { canvasError } from "../canvasApi";
import { drawing, encodePng, pixelContext } from "../canvasPixels";
import type { CanvasBounds } from "../canvasTypes";

const MAX_SIDE = 2048;

/** Shift the window inward near borders rather than losing context or scaling the brush. */
export function healWindow(area: CanvasBounds, width: number, height: number): CanvasBounds | null {
  const span = Math.max(area.width, area.height);
  if (span > MAX_SIDE || area.width < 1 || area.height < 1 || area.x < 0 || area.y < 0 ||
      area.x + area.width > width || area.y + area.height > height) return null;
  const side = Math.min(MAX_SIDE, Math.max(512, span * 2));
  const w = Math.min(width, side);
  const h = Math.min(height, side);
  return {
    x: Math.max(0, Math.min(width - w, area.x - Math.floor((w - area.width) / 2))),
    y: Math.max(0, Math.min(height - h, area.y - Math.floor((h - area.height) / 2))),
    width: w, height: h,
  };
}

/** The model expects opaque black/white. Keep the antialiased brush alpha for compositing. */
export function binaryStroke(rgba: Uint8ClampedArray): number {
  let painted = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const ink = rgba[i + 3] > 0;
    if (ink) painted++;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = ink ? 255 : 0;
    rgba[i + 3] = 255;
  }
  return painted;
}

async function rawPng(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await encodePng(canvas);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const prefix = "data:image/png;base64,";
    reader.onload = () => {
      const url = reader.result;
      if (typeof url === "string" && url.startsWith(prefix)) resolve(url.slice(prefix.length));
      else reject(canvasError("canvas_encode"));
    };
    reader.onerror = () => reject(canvasError("canvas_encode"));
    reader.readAsDataURL(blob);
  });
}

export async function eraseCrop(image: string, mask: string, width: number, height: number): Promise<ImageBitmap> {
  const result = await postCoded<{ image_png: string }>("/vision/erase", {
    image_png: image, mask_png: mask,
  }).catch((error: unknown) => {
    if (error instanceof ApiError) throw canvasError(error.code, error.detail || error.code);
    throw error;
  });
  try {
    if (typeof result?.image_png !== "string" || !result.image_png.startsWith("iVBORw0KGgo") ||
        result.image_png.length > 32 * 1024 * 1024) throw canvasError("canvas_invalid_png");
    const raw = atob(result.image_png);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const header = new DataView(bytes.buffer);
    if (header.getUint32(16) !== width || header.getUint32(20) !== height) throw canvasError("canvas_invalid_png");
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    if (bitmap.width === width && bitmap.height === height) return bitmap;
    bitmap.close();
    throw canvasError("canvas_invalid_png");
  } catch {
    throw canvasError("canvas_invalid_png");
  }
}

export async function eraseStroke(source: HTMLCanvasElement | ImageBitmap, stroke: HTMLCanvasElement, area: CanvasBounds,
                                  assertCurrent: () => void, boundsHint: string): Promise<Blob> {
  const crop = healWindow(area, source.width, source.height);
  if (!crop) throw canvasError("canvas_mask_bounds", boundsHint);
  const { x, y, width, height } = crop;
  const dx = area.x - x, dy = area.y - y;
  const patch = pixelContext(stroke);
  const pixels = patch.getImageData(0, 0, area.width, area.height);
  const painted = binaryStroke(pixels.data);
  if (!painted || painted === width * height) throw canvasError("canvas_mask_bounds", boundsHint);
  const mask = drawing(width, height);
  mask.fillStyle = "#000";
  mask.fillRect(0, 0, width, height);
  mask.putImageData(pixels, dx, dy);
  const image = drawing(width, height);
  image.drawImage(source, x, y, width, height, 0, 0, width, height);
  const [imagePng, maskPng] = await Promise.all([rawPng(image.canvas), rawPng(mask.canvas)]);
  assertCurrent();
  const restored = await eraseCrop(imagePng, maskPng, width, height);
  try {
    assertCurrent();
    // The original stroke is the destination; ignore every change outside it.
    patch.globalCompositeOperation = "source-in";
    patch.drawImage(restored, dx, dy, area.width, area.height, 0, 0, area.width, area.height);
  } finally {
    restored.close();
  }
  return encodePng(stroke);
}
