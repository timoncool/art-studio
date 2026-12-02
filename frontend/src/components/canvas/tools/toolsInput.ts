export type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };
export type CanvasSelection = { mask: Blob; bounds: Bounds; areas: number };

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
  let firstRow = height;
  let pastLastRow = 0;
  const edges = points.flatMap((start, index) => {
    const end = points[(index + 1) % points.length];
    if (start.y === end.y) return [];
    firstRow = Math.min(firstRow, edge(Math.min(start.y, end.y), height));
    pastLastRow = Math.max(pastLastRow, edge(Math.max(start.y, end.y), height));
    return start.y < end.y ? [{ start, end }] : [{ start: end, end: start }];
  });
  if (firstRow >= pastLastRow) return null;
  const context = blackMask(width, height);
  context.fillStyle = "white";
  for (let y = firstRow; y < pastLastRow; y++) {
    const center = y + 0.5;
    const crossings = edges.flatMap(({ start, end }) => {
      if (center < start.y || center >= end.y) return [];
      return [start.x + (center - start.y) / (end.y - start.y) * (end.x - start.x)];
    }).sort((left, right) => left - right);
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      const left = edge(crossings[index], width);
      const right = edge(crossings[index + 1], width);
      if (left < right) context.fillRect(left, y, right - left, 1);
    }
  }
  return measureMask(context, false, firstRow, pastLastRow);
}

export async function selectionMask(blob: Blob, width: number, height: number, invert = false): Promise<CanvasSelection | null> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  let context: CanvasRenderingContext2D;
  try {
    if (bitmap.width !== width || bitmap.height !== height) {
      throw new Error(`canvas_mask_size_mismatch: ${bitmap.width} × ${bitmap.height}, expected ${width} × ${height}`);
    }
    context = blackMask(width, height);
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  return measureMask(context, invert);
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
