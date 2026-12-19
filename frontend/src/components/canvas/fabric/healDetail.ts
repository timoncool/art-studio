import type { CanvasBounds } from "../canvasTypes";

// Compare the unpainted ring, not the object itself. A single donor translation
// preserves texture and straight lines across the entire stroke.
export function healDetail(source: Uint8ClampedArray, stride: number, area: CanvasBounds, mask: Uint8ClampedArray) {
  const { width, height, x, y } = area;
  const rows = source.length / (4 * stride);
  const start = y * stride + x;
  const ring: number[] = [];
  const covered = (col: number, row: number) => col >= 0 && col < width && row >= 0 && row < height &&
    mask[(row * width + col) * 4 + 3] !== 0;
  for (let row = -1; row <= height; row++) {
    for (let col = -1; col <= width; col++) {
      if (x + col < 0 || x + col >= stride || y + row < 0 || y + row >= rows || covered(col, row)) continue;
      if (covered(col - 1, row) || covered(col + 1, row) || covered(col, row - 1) || covered(col, row + 1)) {
        ring.push(start + row * stride + col);
      }
    }
  }
  if (!ring.length) return null;
  let score = Infinity;
  let donor = 0;
  const step = Math.ceil(ring.length / 192);
  const compare = (dx: number, dy: number) => {
    if (x + dx < 1 || y + dy < 1 || x + dx + width >= stride || y + dy + height >= rows) return;
    const delta = dy * stride + dx;
    let error = 0;
    for (let i = 0; i < ring.length; i += step) {
      const at = ring[i] * 4;
      const other = at + delta * 4;
      if (source[other + 3] !== 255) return;
      for (let c = 0; c < 3; c++) error += (source[at + c] - source[other + c]) ** 2;
      if (error >= score) return;
    }
    score = error;
    donor = delta;
  };
  for (let gap = 2; gap <= 24 && score !== 0; gap++) {
    for (let shift = -16; shift <= 16; shift++) {
      compare(width + gap, shift);
      compare(-width - gap, shift);
      compare(shift, height + gap);
      compare(shift, -height - gap);
    }
  }
  const result = new Uint8ClampedArray(mask.length);
  // Interpolate the colour correction between opposite boundaries. On very
  // small images there may be no complete donor; interpolate the colours directly.
  const weights = new Float32Array(width * height);
  const blend = (horizontal: boolean) => {
    const lines = horizontal ? height : width;
    const length = horizontal ? width : height;
    const inc = horizontal ? 1 : stride;
    const inner = horizontal ? 1 : width;
    for (let line = 0; line < lines; line++) {
      const base = start + line * (horizontal ? stride : 1);
      const out = line * (horizontal ? width : 1);
      const painted = (pos: number) => mask[(out + pos * inner) * 4 + 3] > 0;
      for (let pos = 0; pos < length;) {
        if (!painted(pos)) { pos++; continue; }
        const first = pos;
        while (pos < length && painted(pos)) pos++;
        const left = (base + (first - 1) * inc) * 4;
        const right = (base + pos * inc) * 4;
        const before = (horizontal ? x : y) + first > 0 && source[left + 3] === 255;
        const after = (horizontal ? x + pos < stride : y + pos < rows) && source[right + 3] === 255;
        if (!before && !after) continue;
        const a = before ? left : right;
        const b = after ? right : left;
        let contrast = 24;
        for (let c = 0; c < 3; c++) contrast += Math.abs(source[a + c] - source[b + c]);
        const weight = (before && after ? 1 : 0.1) / ((pos - first) * contrast);
        for (let k = first; k < pos; k++) {
          const pixel = out + k * inner;
          const d = (base + k * inc + donor) * 4;
          const useDonor = donor !== 0 && source[d + 3] === 255;
          const t = (k - first + 1) / (pos - first + 1);
          for (let c = 0; c < 3; c++) {
            const target = pixel * 4 + c;
            const original = (1 - t) * source[a + c] + t * source[b + c];
            const texture = useDonor ? source[d + c] - ((1 - t) * source[a + donor * 4 + c] + t * source[b + donor * 4 + c]) : 0;
            result[target] = (result[target] * weights[pixel] + (original + texture) * weight) / (weights[pixel] + weight);
          }
          result[pixel * 4 + 3] = mask[pixel * 4 + 3];
          weights[pixel] += weight;
        }
      }
    }
  };
  blend(true);
  blend(false);
  if (weights.some((weight, i) => !weight && mask[i * 4 + 3])) return null;
  return result;
}
