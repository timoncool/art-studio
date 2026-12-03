import type { CanvasBounds } from "../canvasTypes";

export type RetouchMode = "lighten" | "darken" | "saturate" | "desaturate" | "blur" | "sharpen";
export type RetouchStroke = { mode: RetouchMode; radius: number; strength: number };

export function retouchPixels(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  coverage: Uint8Array,
  mode: RetouchMode,
  strength: number,
  bounds: CanvasBounds = { x: 0, y: 0, width, height },
): Uint8ClampedArray {
  const pixelCount = width * height;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      source.length !== pixelCount * 4) {
    throw new RangeError("canvas_retouch_dimensions");
  }
  const { x: maskX, y: maskY, width: maskWidth, height: maskHeight } = bounds;
  if (![maskX, maskY, maskWidth, maskHeight, maskX + maskWidth, maskY + maskHeight].every(Number.isSafeInteger) ||
      maskWidth < 0 || maskHeight < 0 || coverage.length !== maskWidth * maskHeight) {
    throw new RangeError("canvas_retouch_bounds");
  }
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw new RangeError("canvas_retouch_strength");
  }

  const result = new Uint8ClampedArray(source);
  if (strength === 0) return result;

  const firstX = Math.max(0, maskX);
  const firstY = Math.max(0, maskY);
  const endX = Math.min(width, maskX + maskWidth);
  const endY = Math.min(height, maskY + maskHeight);
  if (firstX >= endX || firstY >= endY) return result;

  for (let y = firstY; y < endY; y++) {
    for (let x = firstX; x < endX; x++) {
      const maskOffset = (y - maskY) * maskWidth + x - maskX;
      const amount = strength * (coverage[maskOffset] / 255);
      if (amount === 0) continue;
      const offset = (y * width + x) * 4;
      if (mode === "blur" || mode === "sharpen") {
        const left = Math.max(0, x - 1);
        const right = Math.min(width - 1, x + 1);
        const top = Math.max(0, y - 1);
        const bottom = Math.min(height - 1, y + 1);
        const count = (right - left + 1) * (bottom - top + 1);
        const direction = mode === "blur" ? 1 : -1;
        for (let channel = 0; channel < 3; channel++) {
          let sum = 0;
          for (let row = top; row <= bottom; row++) {
            for (let column = left; column <= right; column++) {
              sum += source[(row * width + column) * 4 + channel];
            }
          }
          const value = source[offset + channel];
          result[offset + channel] = value + (sum / count - value) * direction * amount;
        }
      } else {
        const luminance = 0.2126 * source[offset] + 0.7152 * source[offset + 1] + 0.0722 * source[offset + 2];
        for (let channel = 0; channel < 3; channel++) {
          const value = source[offset + channel];
          let delta: number;
          switch (mode) {
            case "lighten": delta = 255 - value; break;
            case "darken": delta = -value; break;
            case "saturate": delta = value - luminance; break;
            case "desaturate": delta = luminance - value; break;
            default: throw new RangeError("canvas_retouch_mode");
          }
          result[offset + channel] = value + delta * amount;
        }
      }
    }
  }
  return result;
}

export function retouchPatchPixels(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  rect: { x: number; y: number; width: number; height: number },
  localCoverage: Uint8Array,
  mode: RetouchMode,
  strength: number,
): Uint8ClampedArray {
  const { x, y, width: patchWidth, height: patchHeight } = rect;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      !Number.isSafeInteger(x) || x < 0 || !Number.isSafeInteger(y) || y < 0 ||
      !Number.isSafeInteger(patchWidth) || patchWidth < 1 || patchWidth > width - x ||
      !Number.isSafeInteger(patchHeight) || patchHeight < 1 || patchHeight > height - y ||
      source.byteLength !== width * height * 4 || localCoverage.byteLength !== patchWidth * patchHeight) {
    throw new RangeError("canvas_retouch_dimensions");
  }
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw new RangeError("canvas_retouch_strength");
  }

  const result = new Uint8ClampedArray(patchWidth * patchHeight * 4);
  for (let localY = 0; localY < patchHeight; localY++) {
    const row = y + localY;
    const sourceRowOffset = (row * width + x) * 4;
    const localRowOffset = localY * patchWidth * 4;
    result.set(source.subarray(sourceRowOffset, sourceRowOffset + patchWidth * 4), localRowOffset);
    if (strength === 0) continue;

    for (let localX = 0; localX < patchWidth; localX++) {
      const localPixel = localY * patchWidth + localX;
      const amount = strength * (localCoverage[localPixel] / 255);
      if (amount === 0) continue;

      const offset = sourceRowOffset + localX * 4;
      const resultOffset = localPixel * 4;
      if (mode === "blur" || mode === "sharpen") {
        const column = x + localX;
        const left = Math.max(0, column - 1);
        const right = Math.min(width - 1, column + 1);
        const top = Math.max(0, row - 1);
        const bottom = Math.min(height - 1, row + 1);
        const count = (right - left + 1) * (bottom - top + 1);
        const direction = mode === "blur" ? 1 : -1;
        for (let channel = 0; channel < 3; channel++) {
          let sum = 0;
          for (let sampleY = top; sampleY <= bottom; sampleY++) {
            for (let sampleX = left; sampleX <= right; sampleX++) {
              sum += source[(sampleY * width + sampleX) * 4 + channel];
            }
          }
          const value = source[offset + channel];
          result[resultOffset + channel] = value + (sum / count - value) * direction * amount;
        }
      } else {
        const luminance = 0.2126 * source[offset] + 0.7152 * source[offset + 1] + 0.0722 * source[offset + 2];
        for (let channel = 0; channel < 3; channel++) {
          const value = source[offset + channel];
          let delta: number;
          switch (mode) {
            case "lighten": delta = 255 - value; break;
            case "darken": delta = -value; break;
            case "saturate": delta = value - luminance; break;
            case "desaturate": delta = luminance - value; break;
            default: throw new RangeError("canvas_retouch_mode");
          }
          result[resultOffset + channel] = value + delta * amount;
        }
      }
    }
  }
  return result;
}
