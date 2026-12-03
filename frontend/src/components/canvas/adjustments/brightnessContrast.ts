import { canvasError } from "../canvasApi";
import { ordinaryBlend } from "../canvasPixels";
import type { CanvasHost, CanvasLayer } from "../canvasTypes";

export type BrightnessContrast = { brightness: number; contrast: number };

export const adjustmentLimit = (value: number) =>
  Number.isFinite(value) ? Math.min(100, Math.max(-100, value)) : 0;

type Rgba8 = Uint8ClampedArray<ArrayBuffer>;
type Rgba16 = Uint16Array<ArrayBuffer>;

function channelAdjustment(settings: BrightnessContrast, maximum: number) {
  const midpoint = maximum / 2;
  const contrast = 1 + adjustmentLimit(settings.contrast) / 100;
  const offset = midpoint + maximum * adjustmentLimit(settings.brightness) / 100;
  return (channel: number) => Math.max(0, Math.min(maximum, Math.round((channel - midpoint) * contrast + offset)));
}

export function adjustBrightnessContrast(
  source: Uint8ClampedArray, settings: BrightnessContrast,
): Rgba8 {
  const boost = channelAdjustment(settings, 255);
  const channels = Uint8ClampedArray.from({ length: 256 }, (_, channel) => boost(channel));
  return applyChannels(source, new Uint8ClampedArray(source.length), channels);
}

function applyChannels<T extends Rgba8 | Rgba16>(source: ArrayLike<number>, result: T, channels: ArrayLike<number>): T {
  for (let i = 0; i < source.length; i++) {
    result[i] = i % 4 === 3 ? source[i] : channels[source[i]];
  }
  return result;
}

function adjustRgba16(source: Rgba16, settings: BrightnessContrast): Rgba16 {
  const boost = channelAdjustment(settings, 65535);
  const channels = Uint16Array.from({ length: 65536 }, (_, channel) => boost(channel));
  return applyChannels(source, new Uint16Array(source.length), channels);
}

export function adjustmentPreview(
  pixels: AdjustmentPixels, settings: BrightnessContrast, width: number, height: number,
): Rgba8 {
  const wide = pixels.rgba instanceof Uint16Array;
  const result = new Uint8ClampedArray(width * height * 4);
  const boost = channelAdjustment(settings, wide ? 65535 : 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (Math.floor(y * pixels.height / height) * pixels.width + Math.floor(x * pixels.width / width)) * 4;
      const to = (y * width + x) * 4;
      for (let channel = 0; channel < 4; channel++) {
        const source = pixels.rgba[from + channel];
        const adjusted = channel === 3 ? source : boost(source);
        result[to + channel] = wide ? Math.round(adjusted / 257) : adjusted;
      }
    }
  }
  return result;
}

export const adjustmentKind = "brightness-contrast";
const neutral: BrightnessContrast = { brightness: 0, contrast: 0 };

export type AdjustmentTarget = { parent: CanvasLayer; filter?: CanvasLayer; settings: BrightnessContrast };
export type AdjustmentRefusal = "chooseRaster" | "locked" | "hidden" | "conflict";

function savedSettings(layer: CanvasLayer): BrightnessContrast | undefined {
  const saved = layer.meta.adjustment as Partial<BrightnessContrast & { version: number; kind: string }> | undefined;
  if (saved?.kind !== adjustmentKind || saved.version !== 1
    || typeof saved.brightness !== "number" || typeof saved.contrast !== "number") return;
  return { brightness: adjustmentLimit(saved.brightness), contrast: adjustmentLimit(saved.contrast) };
}

export function resolveAdjustmentTarget(
  layers: readonly CanvasLayer[], selected: string | null,
): AdjustmentTarget | AdjustmentRefusal {
  const active = layers.find(layer => layer.id === selected);
  const parentId = active?.kind === "filter" && savedSettings(active) ? active.meta.parentId : selected;
  const parent = layers.find(layer => layer.id === parentId);
  if (parent?.kind !== "raster" || parent.node.kind !== "layer") return "chooseRaster";
  if (parent.locked || parent.inheritedLock) return "locked";
  if (!parent.editable) return "hidden";
  let filter: CanvasLayer | undefined;
  for (const layer of layers) {
    if (layer.kind !== "filter" || layer.meta.parentId !== parent.id || !parent.siblings.includes(layer.id)) continue;
    if (savedSettings(layer)) {
      if (filter) return "conflict";
      filter = layer;
    } else if (layer.visible) {
      return "conflict";
    }
  }
  if (filter?.locked || filter?.inheritedLock) return "locked";
  return { parent, filter, settings: filter && savedSettings(filter) || neutral };
}

type AdjustmentWritePort = Pick<CanvasHost, "addLayer" | "patchLayer"> & {
  check(): void;
  prepare(): Promise<void>;
};

async function prepareAdjustmentPng(
  port: Pick<AdjustmentWritePort, "check" | "prepare">, source: Blob, pixels: AdjustmentPixels,
  settings: BrightnessContrast, encode: typeof writeAdjustmentPng,
) {
  const brightness = adjustmentLimit(settings.brightness), contrast = adjustmentLimit(settings.contrast);
  const png = brightness === 0 && contrast === 0 ? source
    : await encode({ ...pixels, rgba: pixels.rgba instanceof Uint16Array
      ? adjustRgba16(pixels.rgba, { brightness, contrast })
      : adjustBrightnessContrast(pixels.rgba, { brightness, contrast }) });
  port.check();
  await port.prepare();
  return { png, brightness, contrast };
}

export async function commitBrightnessContrast(
  port: AdjustmentWritePort, target: AdjustmentTarget, source: Blob, pixels: AdjustmentPixels,
  settings: BrightnessContrast, name: string, encode = writeAdjustmentPng,
): Promise<void> {
  port.check();
  const { png, brightness, contrast } = await prepareAdjustmentPng(port, source, pixels, settings, encode);
  port.check();
  const { parent, filter } = target;
  const meta = { adjustment: { version: 1, kind: adjustmentKind, brightness, contrast } };
  const patch = { png, x: parent.x, y: parent.y, meta };
  if (filter) await port.patchLayer(filter.id, patch);
  else await port.addLayer({ ...patch, name, kind: "filter", parentId: parent.id });
}

export function canApplyAdjustmentAsLayer(parent: CanvasLayer, layers: readonly CanvasLayer[]): boolean {
  return parent.kind === "raster" && parent.node.kind === "layer" && parent.visible && parent.editable
    && parent.node.op === ordinaryBlend
    && !layers.some(layer => layer.kind === "mask" && layer.meta.parentId === parent.id && parent.siblings.includes(layer.id));
}

export async function applyBrightnessContrastAsLayer(
  port: Pick<AdjustmentWritePort, "check" | "prepare" | "addLayer">, parent: CanvasLayer, layers: readonly CanvasLayer[],
  source: Blob, pixels: AdjustmentPixels, settings: BrightnessContrast, name: string, encode = writeAdjustmentPng,
): Promise<void> {
  port.check();
  if (!canApplyAdjustmentAsLayer(parent, layers)) throw canvasError("canvas_adjustment_apply_as_layer_unsupported");
  const { png } = await prepareAdjustmentPng(port, source, pixels, settings, encode);
  port.check();
  await port.addLayer({ kind: "raster", name, png, x: parent.x, y: parent.y, opacity: parent.opacity },
    { above: parent.id, hideOnAccept: true });
}

// Canvas 2D premultiplies RGB before exposing pixels. Read and write PNG scanlines
// directly so even RGB hidden behind very low alpha survives an adjustment.
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const componentCounts: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const plainPass = [[0, 0, 1, 1]];
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const colorChunks = new Set(["cHRM", "gAMA", "iCCP", "sRGB", "cICP"]);
type Bytes = Uint8Array<ArrayBuffer>;
export type AdjustmentPixels = {
  width: number; height: number; rgba: Rgba8 | Rgba16; colorProfile: Bytes[];
  grayscale?: boolean; opaque?: boolean;
};

function invalidPng(): never {
  throw canvasError("canvas_invalid_png");
}

function paeth(left: number, up: number, corner: number) {
  const prediction = left + up - corner;
  const a = Math.abs(prediction - left), b = Math.abs(prediction - up), c = Math.abs(prediction - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

export async function readAdjustmentPng(png: Blob): Promise<AdjustmentPixels> {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const view = new DataView(bytes.buffer);
  if (bytes.length < 33 || !signature.every((value, i) => value === bytes[i])
    || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalidPng();
  const width = view.getUint32(16), height = view.getUint32(20);
  const depth = bytes[24], color = bytes[25], components = componentCounts[color];
  const depths = color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16];
  if (!width || !height || width > 32768 || height > 32768 || width * height * 4 > 128 * 1024 * 1024
    || !components || !depths.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) invalidPng();
  const compressed: Bytes[] = [], colorProfile: Bytes[] = [];
  let palette: Bytes | undefined, transparency: Bytes | undefined;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const end = offset + length + 12;
    if (end > bytes.length) invalidPng();
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, end - 4);
    if (name === "IDAT") compressed.push(data);
    if (name === "PLTE") palette = data;
    if (name === "tRNS") transparency = data;
    if (colorChunks.has(name)) colorProfile.push(bytes.slice(offset, end));
    if (name === "IEND") break;
    offset = end;
  }
  if (!compressed.length || (color === 3 && (!palette?.length || palette.length % 3 !== 0))) invalidPng();
  const transparent = transparency && (color === 0 || color === 2) && transparency.length >= components * 2
    ? new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength) : null;
  const passes = (bytes[28] ? adam7 : plainPass).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy);
    return { x, y, dx, dy, columns, rows, stride: Math.ceil(columns * depth * components / 8) };
  }).filter(pass => pass.columns > 0 && pass.rows > 0);
  const expected = passes.reduce((sum, pass) => sum + (pass.stride + 1) * pass.rows, 0);
  const raw = new Uint8Array(expected);
  const reader = new Blob(compressed).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > expected) {
      await reader.cancel();
      invalidPng();
    }
    raw.set(value, received);
    received += value.length;
  }
  if (received !== expected) invalidPng();
  const rgba = depth === 16 ? new Uint16Array(width * height * 4) : new Uint8ClampedArray(width * height * 4);
  const pixelBytes = Math.ceil(depth * components / 8);
  const maxSample = (1 << depth) - 1;
  const opaqueAlpha = depth === 16 ? 65535 : 255;
  const channel = (sample: number) => maxSample < 255 ? Math.round(sample * 255 / maxSample) : sample;
  let offset = 0;
  for (const { x, y, dx, dy, columns, rows, stride } of passes) {
    for (let row = 0; row < rows; row++) {
      const filter = raw[offset++];
      if (filter > 4) invalidPng();
      for (let i = 0; filter !== 0 && i < stride; i++) {
        const left = i >= pixelBytes ? raw[offset + i - pixelBytes] : 0;
        const up = row > 0 ? raw[offset + i - stride - 1] : 0;
        const corner = i >= pixelBytes && row > 0 ? raw[offset + i - stride - 1 - pixelBytes] : 0;
        const prediction = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
        raw[offset + i] += prediction;
      }
      const sample = (index: number) => {
        const bit = index * depth;
        const start = offset + (bit >> 3);
        return depth === 16 ? (raw[start] << 8) | raw[start + 1]
          : (raw[start] >> (8 - depth - (bit & 7))) & maxSample;
      };
      for (let column = 0; column < columns; column++) {
        const to = ((y + row * dy) * width + x + column * dx) * 4;
        const from = column * components;
        const red = sample(from);
        if (color === 3 && palette) {
          const rgb = red * 3;
          if (rgb + 2 >= palette.length) invalidPng();
          rgba[to] = palette[rgb];
          rgba[to + 1] = palette[rgb + 1];
          rgba[to + 2] = palette[rgb + 2];
          rgba[to + 3] = transparency?.[red] ?? 255;
        } else if (color === 0 || color === 4) {
          rgba[to] = rgba[to + 1] = rgba[to + 2] = channel(red);
          rgba[to + 3] = color === 4 ? sample(from + 1) : (red === transparent?.getUint16(0) ? 0 : opaqueAlpha);
        } else {
          const green = sample(from + 1), blue = sample(from + 2);
          rgba[to] = red;
          rgba[to + 1] = green;
          rgba[to + 2] = blue;
          const matchesKey = transparent && red === transparent.getUint16(0)
            && green === transparent.getUint16(2) && blue === transparent.getUint16(4);
          rgba[to + 3] = color === 6 ? sample(from + 3) : (matchesKey ? 0 : opaqueAlpha);
        }
      }
      offset += stride;
    }
  }
  return { width, height, rgba, colorProfile, grayscale: color === 0 || color === 4, opaque: (color === 0 || color === 2) && !transparent };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function chunk(name: string, data: Bytes) {
  const result = new Uint8Array(data.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(new TextEncoder().encode(name), 4);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < result.length - 4; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ result[i]) & 255];
  view.setUint32(result.length - 4, crc ^ 0xffffffff);
  return result;
}

export async function writeAdjustmentPng({
  width, height, rgba, colorProfile, grayscale, opaque,
}: AdjustmentPixels): Promise<Blob> {
  const wide = rgba instanceof Uint16Array;
  const channels = grayscale ? (opaque ? [0] : [0, 3]) : (opaque ? [0, 1, 2] : [0, 1, 2, 3]);
  const pixelBytes = channels.length * (wide ? 2 : 1);
  const stride = width * pixelBytes;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const target = y * (stride + 1);
    let pos = target + 1;
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 4;
      for (const channel of channels) {
        const sample = rgba[source + channel];
        if (wide) raw[pos++] = sample >> 8;
        raw[pos++] = sample & 255;
      }
    }
    raw[target] = 1;
    for (let i = pos - 1; i >= target + 1 + pixelBytes; i--) raw[i] -= raw[i - pixelBytes];
  }
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([wide ? 16 : 8, (grayscale ? 0 : 2) + (opaque ? 0 : 4)], 8);
  return new Blob([signature, chunk("IHDR", header), ...colorProfile, chunk("IDAT", compressed), chunk("IEND", new Uint8Array())],
    { type: "image/png" });
}
