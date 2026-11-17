import { optionsOf } from "./frame";

type Rgb = [number, number, number];

const BIN = 4;
const DOMINANT = 5;

const fromHex = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const distance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The colours that cover most of an RGBA picture, with their share: pixels are grouped into 16 steps per channel and the biggest groups win. */
export function dominantColours(pixels: Uint8ClampedArray): { rgb: Rgb; share: number }[] {
  const step = 256 >> BIN;
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
  let total = 0;
  for (let at = 0; at + 3 < pixels.length; at += 4) {
    if (pixels[at + 3] < 128) continue;
    const key = ((pixels[at] / step) | 0) * 256 + ((pixels[at + 1] / step) | 0) * 16 + ((pixels[at + 2] / step) | 0);
    const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bin.count += 1;
    bin.r += pixels[at];
    bin.g += pixels[at + 1];
    bin.b += pixels[at + 2];
    bins.set(key, bin);
    total += 1;
  }
  return [...bins.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, DOMINANT)
    .map((bin) => ({ rgb: [bin.r / bin.count, bin.g / bin.count, bin.b / bin.count] as Rgb, share: bin.count / total }));
}

/** The id of the palette option whose swatch lies closest to the colours of the picture; null for a picture with no visible pixel. */
export function nearestPalette(pixels: Uint8ClampedArray): string | null {
  const dominant = dominantColours(pixels);
  if (!dominant.length) return null;
  let best: { id: string; cost: number } | null = null;
  for (const option of optionsOf("palette")) {
    if (!option.swatch?.length) continue;
    const swatch = option.swatch.map(fromHex);
    const cost = dominant.reduce((sum, colour) => sum + colour.share * Math.min(...swatch.map((one) => distance(colour.rgb, one))), 0);
    if (!best || cost < best.cost) best = { id: option.id, cost };
  }
  return best?.id ?? null;
}
