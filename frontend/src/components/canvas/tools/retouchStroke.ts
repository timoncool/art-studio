export type RetouchMode = "lighten" | "darken" | "saturate" | "desaturate" | "blur" | "sharpen";

export function retouchPixels(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  coverage: Uint8Array,
  mode: RetouchMode,
  strength: number,
): Uint8ClampedArray {
  const pixelCount = width * height;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      coverage.length !== pixelCount || source.length !== pixelCount * 4) {
    throw new RangeError("canvas_retouch_dimensions");
  }
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw new RangeError("canvas_retouch_strength");
  }

  const result = new Uint8ClampedArray(source);
  if (strength === 0) return result;

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const amount = strength * (coverage[pixel] / 255);
    if (amount === 0) continue;

    const offset = pixel * 4;
    if (mode === "blur" || mode === "sharpen") {
      const x = pixel % width;
      const y = Math.floor(pixel / width);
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
  return result;
}
