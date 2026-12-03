import type { CanvasBounds } from "../canvasTypes";

type Size = Pick<CanvasBounds, "width" | "height">;
export type LayerCoverageInput = CanvasBounds & { rgba: Uint8Array | Uint8ClampedArray };
export type LayerCoverageErrorCode = "invalid_document_geometry" | "invalid_layer_geometry" | "invalid_rgba_length";

export class LayerCoverageError extends Error {
  readonly code: LayerCoverageErrorCode;

  constructor(code: LayerCoverageErrorCode) {
    super(code);
    this.name = "LayerCoverageError";
    this.code = code;
  }
}

const MAX_CANVAS_SIDE = 32768;
// A Canvas image can occupy at most 128 MiB in RGBA.
const MAX_CANVAS_PIXELS = 32 * 1024 * 1024;

function validSize({ width, height }: Size): boolean {
  return Number.isSafeInteger(width) && width > 0 && width <= MAX_CANVAS_SIDE
    && Number.isSafeInteger(height) && height > 0 && height <= MAX_CANVAS_SIDE
    && width * height <= MAX_CANVAS_PIXELS;
}

const validOrigin = (value: number) =>
  Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;

/** Samples the supplied layer's current alpha in row-major document coordinates. */
export function layerCoverage(layer: LayerCoverageInput, document: Size): Uint8Array {
  if (!validSize(document)) throw new LayerCoverageError("invalid_document_geometry");
  const { x, y, width, height, rgba } = layer;
  if (!validSize(layer) || !validOrigin(x) || !validOrigin(y)) throw new LayerCoverageError("invalid_layer_geometry");
  if (rgba.length !== width * height * 4) throw new LayerCoverageError("invalid_rgba_length");

  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(document.width, x + width);
  const bottom = Math.min(document.height, y + height);
  const mask = new Uint8Array(document.width * document.height);
  if (left >= right || top >= bottom) return mask;

  for (let row = top; row < bottom; row++) {
    let source = ((row - y) * width + (left - x)) * 4 + 3;
    let target = row * document.width + left;
    const end = target + right - left;
    for (; target < end; target++, source += 4) {
      mask[target] = rgba[source];
    }
  }
  return mask;
}
