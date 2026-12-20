export type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };
export type CanvasSelection = { mask: Blob; bounds: Bounds; areas: number };

type ImageSize = { width: number; height: number };

export class SelectionMaskSizeError extends Error {
  readonly code = "canvas_mask_size_mismatch";
  readonly actual: ImageSize;
  readonly expected: ImageSize;

  constructor(actual: ImageSize, expected: ImageSize) {
    super(`canvas_mask_size_mismatch: ${actual.width} × ${actual.height}, expected ${expected.width} × ${expected.height}`);
    this.actual = actual;
    this.expected = expected;
  }
}

export type BrushSettings = {
  size: number;
  hardness: number;
  opacity: number;
  foreground: string;
  background: string;
};

export const brushRange = {
  size: { min: 1, max: 512, step: 1 },
  hardness: { min: 0, max: 1, step: 0.01 },
  opacity: { min: 0, max: 1, step: 0.01 },
} as const;

export function brushValue(field: keyof typeof brushRange, value: number): number | null {
  const { min, max } = brushRange[field];
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : null;
}

function drawing(width: number, height: number): CanvasRenderingContext2D {
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error(`canvas_mask_dimensions: ${width} × ${height}`);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas_2d_unavailable");
  return context;
}

function blackMask(width: number, height: number): CanvasRenderingContext2D {
  const context = drawing(width, height);
  context.fillStyle = "black";
  context.fillRect(0, 0, width, height);
  return context;
}

async function encode(context: CanvasRenderingContext2D, bounds: Bounds, areas: number): Promise<CanvasSelection> {
  const mask = await new Promise<Blob>((resolve, reject) => {
    context.canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas_mask_encode_failed"));
    }, "image/png");
  });
  return { mask, bounds, areas };
}

// A pixel belongs to a span if its center is in [start, end).
const edge = (coordinate: number, extent: number) => Math.max(0, Math.min(extent, Math.ceil(coordinate - 0.5)));
const finitePoint = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);

export async function rectSelection(from: Point, to: Point, width: number, height: number): Promise<CanvasSelection | null> {
  if (!finitePoint(from) || !finitePoint(to)) return null;
  const x = edge(Math.min(from.x, to.x), width);
  const y = edge(Math.min(from.y, to.y), height);
  const right = edge(Math.max(from.x, to.x), width);
  const bottom = edge(Math.max(from.y, to.y), height);
  if (x >= right || y >= bottom) return null;
  const bounds = { x, y, width: right - x, height: bottom - y };
  const context = blackMask(width, height);
  context.fillStyle = "white";
  context.fillRect(x, y, bounds.width, bounds.height);
  return encode(context, bounds, 1);
}

export async function lassoSelection(points: readonly Point[], width: number, height: number): Promise<CanvasSelection | null> {
  if (points.length < 3 || !points.every(finitePoint)) return null;
  type ScanEdge = { start: Point; end: Point; pastLastRow: number };
  const starts = new Map<number, ScanEdge[]>();
  let firstRow = height;
  let pastLastRow = 0;
  for (const [index, point] of points.entries()) {
    const next = points[(index + 1) % points.length];
    const [start, end] = point.y < next.y ? [point, next] : [next, point];
    const first = edge(start.y, height);
    const pastLast = edge(end.y, height);
    if (first >= pastLast) continue;
    const segment = { start, end, pastLastRow: pastLast };
    const bucket = starts.get(first);
    if (bucket) bucket.push(segment);
    else starts.set(first, [segment]);
    firstRow = Math.min(firstRow, first);
    pastLastRow = Math.max(pastLastRow, pastLast);
  }
  if (firstRow >= pastLastRow) return null;
  const context = blackMask(width, height);
  context.fillStyle = "white";
  const active: ScanEdge[] = [];
  const crossings: number[] = [];
  for (let y = firstRow; y < pastLastRow; y++) {
    const bucket = starts.get(y);
    if (bucket) for (const segment of bucket) active.push(segment);
    const center = y + 0.5;
    let count = 0;
    for (const segment of active) {
      if (y >= segment.pastLastRow) continue;
      const { start, end } = segment;
      active[count] = segment;
      crossings[count] = start.x + (center - start.y) / (end.y - start.y) * (end.x - start.x);
      count++;
    }
    active.length = count;
    crossings.length = count;
    crossings.sort((left, right) => left - right);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const left = edge(crossings[index], width);
      const right = edge(crossings[index + 1], width);
      if (left < right) context.fillRect(left, y, right - left, 1);
    }
  }
  return measureMask(context, false, firstRow, pastLastRow);
}

async function readMask(blob: Blob, width: number, height: number) {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  let context: CanvasRenderingContext2D;
  try {
    if (bitmap.width !== width || bitmap.height !== height) {
      throw new SelectionMaskSizeError({ width: bitmap.width, height: bitmap.height }, { width, height });
    }
    context = blackMask(width, height);
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  return { context };
}

export async function selectionMask(blob: Blob, width: number, height: number, invert = false): Promise<CanvasSelection | null> {
  return measureMask((await readMask(blob, width, height)).context, invert);
}

export type MaskStroke = { points: Point[]; size: number; subtract: boolean };

/** Single taps paint a disk. Canvas clips segments crossing a document edge. */
export function maskSegment(ctx: CanvasRenderingContext2D, start: Point, end: Point, size: number) {
  ctx.beginPath();
  if (start.x === end.x && start.y === end.y) {
    ctx.arc(start.x, start.y, size / 2, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    ctx.lineCap = "round";
    ctx.lineWidth = size;
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  }
}

/** Operate on the original grayscale coverage, not the tinted display overlay. */
export async function brushSelection(selection: CanvasSelection | null, { width, height }: ImageSize,
  { points, size, subtract }: MaskStroke): Promise<CanvasSelection | null> {
  if (!points.length || !points.every(finitePoint) || !Number.isFinite(size) || size <= 0 ||
    (!selection && subtract)) return selection;
  const ctx = selection ? (await readMask(selection.mask, width, height)).context : blackMask(width, height);
  ctx.fillStyle = ctx.strokeStyle = subtract ? "#000000" : "#ffffff";
  points.forEach((point, i) => maskSegment(ctx, points[i ? i - 1 : i], point, size));
  return measureMask(ctx, false);
}

type Span = { left: number; right: number; component: Span | null };

function rootOf(span: Span): Span {
  while (span.component) {
    if (span.component.component) span.component = span.component.component;
    span = span.component;
  }
  return span;
}

function measureMask(context: CanvasRenderingContext2D, invert: boolean, firstRow = 0, pastLastRow = context.canvas.height): Promise<CanvasSelection> | null {
  const { width } = context.canvas;
  const pixels = context.getImageData(0, firstRow, width, pastLastRow - firstRow);
  const { data } = pixels;
  let left = width;
  let top = pastLastRow;
  let right = 0;
  let bottom = 0;
  let areas = 0;
  let previous: Span[] = [];
  for (let y = firstRow; y < pastLastRow; y++) {
    const row: Span[] = [];
    let start = -1;
    let above = 0;
    for (let x = 0; x <= width; x++) {
      let coverage = 0;
      if (x < width) {
        const offset = ((y - firstRow) * width + x) * 4;
        coverage = invert ? 255 - data[offset] : data[offset];
        if (invert) data[offset] = data[offset + 1] = data[offset + 2] = coverage;
      }
      if (coverage > 0) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        const span: Span = { left: start, right: x, component: null };
        row.push(span);
        left = Math.min(left, start);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y + 1;
        areas++;
        // Only overlapping runs in adjacent rows share a four-connected component.
        while (above < previous.length && previous[above].right <= start) above++;
        for (let index = above; index < previous.length && previous[index].left < x; index++) {
          const root = rootOf(previous[index]);
          if (root !== span) {
            root.component = span;
            areas--;
          }
        }
        start = -1;
      }
    }
    previous = row;
  }
  if (areas === 0) return null;
  if (invert) context.putImageData(pixels, 0, firstRow);
  return encode(context, { x: left, y: top, width: right - left, height: bottom - top }, areas);
}

export function sampleTransparency(color: string): boolean {
  if (!CSS.supports("color", color)) throw new Error("canvas_sample_color_invalid");
  const context = drawing(1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return context.getImageData(0, 0, 1, 1).data[3] === 0;
}
