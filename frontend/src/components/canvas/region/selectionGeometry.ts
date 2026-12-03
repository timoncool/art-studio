export type SelectionMode = "replace" | "add" | "subtract" | "intersect";

const MAX_CANVAS_SIDE = 32768;
const MAX_CANVAS_PIXELS = 32 * 1024 * 1024;

function pixelCount(width: number, height: number): number {
  if (!Number.isSafeInteger(width) || width < 1 || width > MAX_CANVAS_SIDE ||
      !Number.isSafeInteger(height) || height < 1 || height > MAX_CANVAS_SIDE ||
      width * height > MAX_CANVAS_PIXELS) {
    throw new RangeError("selection_dimensions");
  }
  return width * height;
}

function requireCoverage(coverage: Uint8Array, length: number): void {
  if (!(coverage instanceof Uint8Array) || coverage.length !== length) {
    throw new RangeError("selection_coverage_buffer");
  }
}

export function combineCoverage(
  width: number, height: number, previous: Uint8Array, incoming: Uint8Array, mode: SelectionMode,
): Uint8Array {
  const length = pixelCount(width, height);
  requireCoverage(previous, length);
  requireCoverage(incoming, length);

  switch (mode) {
    case "replace": return new Uint8Array(incoming);
    case "add": return previous.map((value, index) => Math.max(value, incoming[index]));
    case "subtract": return previous.map((value, index) => Math.max(0, value - incoming[index]));
    case "intersect": return previous.map((value, index) => Math.min(value, incoming[index]));
    default: throw new RangeError("selection_mode");
  }
}

export function invertCoverage(width: number, height: number, coverage: Uint8Array): Uint8Array {
  requireCoverage(coverage, pixelCount(width, height));
  return coverage.map((value) => 255 - value);
}

const linearSrgb = Float64Array.from({ length: 256 }, (_, byte) => {
  const channel = byte / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

// Straight sRGB RGBA in, alpha-weighted L8 out. Hue ± tolerance is inclusive and wraps in degrees;
// 0° tolerance matches only the target, and 180° spans the circle. Minimum OKLab chroma is inclusive.
export function hueCoverage(
  width: number, height: number, rgba: Uint8Array | Uint8ClampedArray,
  options: { hue: number; tolerance: number; minChroma: number },
): Uint8Array {
  const length = pixelCount(width, height);
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== 4 * length) {
    throw new RangeError("selection_rgba_buffer");
  }
  if (!options) throw new RangeError("selection_hue_options_missing");
  const { hue, tolerance, minChroma } = options;
  if (!Number.isFinite(hue) || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 180 ||
      !Number.isFinite(minChroma) || minChroma <= 0) {
    throw new RangeError("selection_hue_options");
  }

  const target = hue % 360;
  const result = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const offset = 4 * index;
    const alpha = rgba[offset + 3];
    if (alpha === 0) continue;
    const red = linearSrgb[rgba[offset]];
    const green = linearSrgb[rgba[offset + 1]];
    const blue = linearSrgb[rgba[offset + 2]];
    if (red === green && green === blue) continue;

    const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    if (Math.hypot(a, b) < minChroma) continue;

    const angle = Math.atan2(b, a) * (180 / Math.PI);
    const difference = Math.abs(angle - target) % 360;
    if (Math.min(difference, 360 - difference) <= tolerance) result[index] = alpha;
  }
  return result;
}

export function featherCoverage(width: number, height: number, coverage: Uint8Array, radius: number): Uint8Array {
  const length = pixelCount(width, height);
  requireCoverage(coverage, length);
  if (!Number.isSafeInteger(radius) || radius < 0) throw new RangeError("selection_feather_radius");
  if (radius === 0) return new Uint8Array(coverage);

  const horizontalRadius = Math.min(radius, width - 1);
  const verticalRadius = Math.min(radius, height - 1);
  const horizontal = new Uint32Array(length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= horizontalRadius; x++) sum += coverage[row + x];
    for (let x = 0; x < width; x++) {
      horizontal[row + x] = sum;
      if (x >= horizontalRadius) sum -= coverage[row + x - horizontalRadius];
      if (x + horizontalRadius + 1 < width) sum += coverage[row + x + horizontalRadius + 1];
    }
  }

  // Keep both box passes as integer sums and round only after normalizing by the in-bounds area.
  const result = new Uint8Array(length);
  for (let x = 0; x < width; x++) {
    const columns = Math.min(width - 1, x + horizontalRadius) - Math.max(0, x - horizontalRadius) + 1;
    let sum = 0;
    for (let y = 0; y <= verticalRadius; y++) sum += horizontal[y * width + x];
    for (let y = 0; y < height; y++) {
      const rows = Math.min(height - 1, y + verticalRadius) - Math.max(0, y - verticalRadius) + 1;
      result[y * width + x] = Math.round(sum / (columns * rows));
      if (y >= verticalRadius) sum -= horizontal[(y - verticalRadius) * width + x];
      if (y + verticalRadius + 1 < height) sum += horizontal[(y + verticalRadius + 1) * width + x];
    }
  }
  return result;
}
