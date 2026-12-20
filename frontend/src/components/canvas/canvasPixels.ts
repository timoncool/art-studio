import { canvasError } from "./canvasApi";
import type { BrushSettings, CanvasBounds, EditorDescriptor, EditorMetadata, HashRef, LayerTag, Point } from "./canvasTypes";

export type CanvasView = { scale: number; x: number; y: number };
export const toViewport = (view: CanvasView, point: Point): Point => ({
  x: view.x + point.x * view.scale, y: view.y + point.y * view.scale,
});
export const toDocument = (view: CanvasView, point: Point, viewport: Pick<DOMRect, "left" | "top">): Point => ({
  x: (point.x - viewport.left - view.x) / view.scale, y: (point.y - viewport.top - view.y) / view.scale,
});
export const inBounds = (bounds: CanvasBounds, point: Point): boolean =>
  point.x >= bounds.x && point.y >= bounds.y && point.x < bounds.x + bounds.width && point.y < bounds.y + bounds.height;

export const coversBounds = (raster: CanvasBounds, bounds: CanvasBounds): boolean =>
  raster.x <= bounds.x && raster.y <= bounds.y
  && raster.x + raster.width >= bounds.x + bounds.width && raster.y + raster.height >= bounds.y + bounds.height;

export function intersectBounds(first: CanvasBounds, second: CanvasBounds): CanvasBounds | null {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  const right = Math.min(first.x + first.width, second.x + second.width);
  const bottom = Math.min(first.y + first.height, second.y + second.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

type StageRect = Pick<DOMRectReadOnly, "top" | "right" | "bottom" | "left" | "width">;
type InspectorRect = Omit<StageRect, "width">;

export function visibleStageWidth(stage: StageRect, clientWidth: number, inspector: InspectorRect): number {
  if (stage.width <= 0 || inspector.top >= stage.bottom || inspector.bottom <= stage.top
    || inspector.bottom <= inspector.top || inspector.right <= inspector.left
    || inspector.right <= stage.left || inspector.left >= stage.right) {
    return clientWidth;
  }
  return Math.max(0, inspector.left - stage.left) * clientWidth / stage.width;
}

export function centeredView(width: number, height: number, areaWidth: number, areaHeight: number, actual = false): CanvasView {
  const scale = actual ? 1 : Math.min(1, Math.max(1, areaWidth - 48) / width, Math.max(1, areaHeight - 48) / height);
  return { scale, x: (areaWidth - width * scale) / 2, y: (areaHeight - height * scale) / 2 };
}

/** Keep the frame and all grab targets inside the visible part of the editor.
 * Only the viewport changes: the document origin stays at the source's top left. */
export function frameView(
  doc: { width: number; height: number; frame: CanvasBounds | null },
  width: number, height: number, current?: CanvasView,
): CanvasView {
  const frame = doc.frame ?? { x: 0, y: 0, width: doc.width, height: doc.height };
  const padding = (size: number) => Math.min(size / 4, current ? 24 : Math.max(36, size * 0.12));
  const px = padding(width), py = padding(height);
  const scale = Math.min(current?.scale ?? 1, (width - px * 2) / frame.width, (height - py * 2) / frame.height);
  const origin = (value: number | undefined, start: number, extent: number, room: number, pad: number) => {
    const offset = start * scale;
    const spare = room - extent * scale;
    if (value === undefined) return spare / 2 - offset;
    return Math.max(pad - offset, Math.min(value, spare - pad - offset));
  };
  return {
    x: origin(current?.x, frame.x, frame.width, width, px),
    y: origin(current?.y, frame.y, frame.height, height, py),
    scale,
  };
}

export function zoomAt(view: CanvasView, at: Point, factor: number): CanvasView {
  const scale = Math.max(0.01, Math.min(32, view.scale * factor));
  return { scale, x: at.x - (at.x - view.x) * scale / view.scale, y: at.y - (at.y - view.y) * scale / view.scale };
}

export const deviceTransform = (view: CanvasView, dpr: number): [number, number, number, number, number, number] =>
  [view.scale * dpr, 0, 0, view.scale * dpr, view.x * dpr, view.y * dpr];

const blends = [
  ["svg:src-over", "source-over"], ["svg:multiply", "multiply"], ["svg:screen", "screen"], ["svg:overlay", "overlay"],
  ["svg:darken", "darken"], ["svg:lighten", "lighten"], ["svg:color-dodge", "color-dodge"],
  ["svg:color-burn", "color-burn"], ["svg:hard-light", "hard-light"], ["svg:soft-light", "soft-light"],
  ["svg:difference", "difference"], ["svg:color", "color"], ["svg:luminosity", "luminosity"],
  ["svg:hue", "hue"], ["svg:saturation", "saturation"], ["svg:plus", "lighter"], ["svg:dst-in", "destination-in"],
  ["svg:dst-out", "destination-out"], ["svg:src-atop", "source-atop"], ["svg:dst-atop", "destination-atop"],
] as const satisfies ReadonlyArray<readonly [string, GlobalCompositeOperation]>;
export const compositeOps = new Map<string, (typeof blends)[number][1]>(blends);

export const ordinaryBlend = "svg:src-over";

export const isAttachedFilter = (layer: Pick<LayerTag, "kind" | "meta">): boolean =>
  layer.kind === "filter" && typeof layer.meta?.parentId === "string";

export function pixelContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  // Keep pixel rounding independent of when Chromium would otherwise switch backends after readback.
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw canvasError("canvas_no_context");
  return context;
}

export function drawing(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return pixelContext(canvas);
}

export function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(canvasError("canvas_encode"));
  }, "image/png"));
}

type Source = HTMLCanvasElement | ImageBitmap;
type Ink = { id: string | null; x: number; y: number; above?: string } & (
  { raster: HTMLCanvasElement } | { tiled: TiledStroke }
);
type PixelLookup = (media: HashRef | Blob, id: string, coverage: boolean) => Source | undefined;

export const strokeTileSize = 128;
export const strokeTilePadding = 2;
export type TiledStroke = {
  width: number; height: number; source?: Source;
  changed?: ReadonlyMap<number, HTMLCanvasElement>;
};

export function drawStrokeRegion(target: CanvasRenderingContext2D, stroke: TiledStroke, region: CanvasBounds): void {
  const { x, y, width, height } = region;
  target.clearRect(0, 0, width, height);
  if (stroke.source) target.drawImage(stroke.source, x, y, width, height, 0, 0, width, height);
  if (!stroke.changed?.size) return;
  const columns = Math.ceil(stroke.width / strokeTileSize);
  for (let row = Math.floor(y / strokeTileSize); row * strokeTileSize < y + height; row++) {
    for (let column = Math.floor(x / strokeTileSize); column * strokeTileSize < x + width; column++) {
      const result = stroke.changed.get(row * columns + column);
      if (!result) continue;
      const left = column * strokeTileSize;
      const top = row * strokeTileSize;
      const part = intersectBounds(region, { x: left, y: top, width: result.width, height: result.height })!;
      const destX = part.x - x;
      const destY = part.y - y;
      target.clearRect(destX, destY, part.width, part.height);
      target.drawImage(result, part.x - left, part.y - top, part.width, part.height, destX, destY, part.width, part.height);
    }
  }
}

function clearRegions(target: CanvasRenderingContext2D, regions: readonly CanvasBounds[]) {
  for (const { x, y, width, height } of regions) target.clearRect(x, y, width, height);
}

function drawTiledStroke(
  target: CanvasRenderingContext2D, stroke: TiledStroke, offset: Point, matrix: ReturnType<typeof deviceTransform>,
  damage?: readonly CanvasBounds[],
) {
  const { width, height } = stroke;
  const [scale, , , , translateX, translateY] = matrix;
  const originX = offset.x * scale + translateX;
  const originY = offset.y * scale + translateY;
  // At aligned 1:1, an unmodified source already supplies exactly one texel per device pixel.
  if (stroke.source && !stroke.changed?.size && scale === 1 && Number.isInteger(originX) && Number.isInteger(originY)) {
    target.drawImage(stroke.source, offset.x, offset.y);
    return;
  }
  const left = Math.floor(originX);
  const top = Math.floor(originY);
  const right = Math.ceil(originX + width * scale);
  const bottom = Math.ceil(originY + height * scale);
  const viewport = { x: 0, y: 0, width: target.canvas.width, height: target.canvas.height };
  const visible = intersectBounds(viewport, { x: left, y: top, width: right - left, height: bottom - top });
  const operation = target.globalCompositeOperation;
  // These two operators also replace the backdrop outside the image, where the source is transparent.
  if (operation === "destination-in" || operation === "destination-atop") {
    target.save();
    try {
      target.resetTransform();
      if (visible) {
        target.beginPath();
        target.rect(0, 0, viewport.width, viewport.height);
        target.rect(visible.x, visible.y, visible.width, visible.height);
        target.clip("evenodd");
      }
      clearRegions(target, damage ?? [viewport]);
    } finally {
      target.restore();
    }
  }
  if (!visible) return;

  let scratch: CanvasRenderingContext2D | undefined;
  const visited = damage && new Set<number>();
  const columns = Math.ceil(width / strokeTileSize);
  for (const region of damage ?? [visible]) {
    const area = intersectBounds(region, visible);
    if (!area) continue;
    const firstX = Math.max(0, Math.floor((area.x - originX - 1) / (scale * strokeTileSize))) * strokeTileSize;
    const firstY = Math.max(0, Math.floor((area.y - originY - 1) / (scale * strokeTileSize))) * strokeTileSize;
    for (let y = firstY; y < height && originY + y * scale < area.y + area.height; y += strokeTileSize) {
      for (let x = firstX; x < width && originX + x * scale < area.x + area.width; x += strokeTileSize) {
        const endX = Math.min(x + strokeTileSize, width);
        const endY = Math.min(y + strokeTileSize, height);
        // Use the same sampling gutter for every cell, but blend each device pixel only once.
        const leftPx = x === 0 ? left : Math.round(originX + x * scale);
        const topPx = y === 0 ? top : Math.round(originY + y * scale);
        const rightPx = endX === width ? right : Math.round(originX + endX * scale);
        const bottomPx = endY === height ? bottom : Math.round(originY + endY * scale);
        const cell = { x: leftPx, y: topPx, width: rightPx - leftPx, height: bottomPx - topPx };
        const clip = intersectBounds(visible, cell);
        if (!clip || !intersectBounds(area, clip)) continue;
        const index = y / strokeTileSize * columns + x / strokeTileSize;
        if (visited?.has(index)) continue;
        visited?.add(index);
        const regionX = Math.max(0, x - strokeTilePadding);
        const regionY = Math.max(0, y - strokeTilePadding);
        const regionWidth = Math.min(width, endX + strokeTilePadding) - regionX;
        const regionHeight = Math.min(height, endY + strokeTilePadding) - regionY;
        scratch ??= drawing(regionWidth, regionHeight);
        if (scratch.canvas.width !== regionWidth) scratch.canvas.width = regionWidth;
        if (scratch.canvas.height !== regionHeight) scratch.canvas.height = regionHeight;
        drawStrokeRegion(scratch, stroke, { x: regionX, y: regionY, width: regionWidth, height: regionHeight });
        target.save();
        try {
          target.resetTransform();
          target.beginPath();
          target.rect(clip.x, clip.y, clip.width, clip.height);
          target.clip();
          target.imageSmoothingQuality = "low";
          target.setTransform(scale, 0, 0, scale, originX + regionX * scale, originY + regionY * scale);
          target.drawImage(scratch.canvas, 0, 0);
        } finally {
          target.restore();
        }
      }
    }
  }
}

export function coverageAlpha(pixels: Uint8ClampedArray): void {
  for (let i = 0; i < pixels.length; i += 4) pixels[i + 3] *= pixels[i] / 255;
}

export function maskCoverage(image: ImageBitmap): HTMLCanvasElement {
  const context = drawing(image.width, image.height);
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, image.width, image.height);
  coverageAlpha(data.data);
  context.putImageData(data, 0, 0);
  return context.canvas;
}

export function maskStrokeTile(
  target: CanvasRenderingContext2D, stroke: HTMLCanvasElement, mask: ImageBitmap,
  offset: Point, maskBounds: CanvasBounds, dirty: CanvasBounds,
): void {
  const { x, y, width, height } = dirty;
  target.clearRect(x, y, width, height);
  const sample = intersectBounds(maskBounds, { ...dirty, x: x + offset.x, y: y + offset.y });
  if (!sample) return;
  target.drawImage(mask, sample.x, sample.y, sample.width, sample.height,
    sample.x - offset.x, sample.y - offset.y, sample.width, sample.height);
  const coverage = target.getImageData(x, y, width, height);
  coverageAlpha(coverage.data);
  target.putImageData(coverage, x, y);
  // Apply selection coverage once to the accumulated stroke, not to each dab.
  target.save();
  try {
    target.beginPath();
    target.rect(x, y, width, height);
    target.clip();
    target.globalCompositeOperation = "source-in";
    target.drawImage(stroke, x, y, width, height, x, y, width, height);
  } finally {
    target.restore();
  }
}

export function renderDocument(
  context: CanvasRenderingContext2D, doc: EditorDescriptor, tags: EditorMetadata, pixels: PixelLookup,
  transform: CanvasView, dpr = 1, ink?: Ink, damage?: readonly CanvasBounds[],
): void {
  if (damage?.length === 0) return;
  const { width, height } = context.canvas;
  const matrix = deviceTransform(transform, dpr);
  const prepare = (target: CanvasRenderingContext2D) => {
    target.setTransform(...matrix);
    target.beginPath();
    target.rect(0, 0, doc.width, doc.height);
    target.clip();
  };
  const blend = (target: CanvasRenderingContext2D, op: string, opacity: number) => {
    const operation = compositeOps.get(op);
    if (!operation) throw canvasError("canvas_unsupported_blend", op);
    target.globalAlpha = opacity;
    target.globalCompositeOperation = operation;
  };
  const deviceDraw = (target: CanvasRenderingContext2D, source: Source) => {
    target.save();
    try {
      target.resetTransform();
      target.drawImage(source, 0, 0);
    } finally {
      target.restore();
    }
  };
  const drawStroke = (target: CanvasRenderingContext2D, offset: Point, stroke: TiledStroke) => {
    drawTiledStroke(target, stroke, offset, matrix, target === context ? damage : undefined);
  };
  const drawStrokeSource = (target: CanvasRenderingContext2D, offset: Point, source: Source) => {
    drawStroke(target, offset, { source, width: source.width, height: source.height });
  };
  const render = (target: CanvasRenderingContext2D, nodes: EditorDescriptor["stack"], metadata: LayerTag[], root = false) => {
    const filters = new Map<string, number>();
    const masks = new Map<string, number[]>();
    metadata.forEach((tag, index) => {
      const parent = tag.meta?.parentId;
      if (!nodes[index].visible || typeof parent !== "string") return;
      if (isAttachedFilter(tag) && !filters.has(parent)) filters.set(parent, index);
      if (tag.kind === "mask" && nodes[index].op !== "svg:dst-in" && nodes[index].op !== "svg:dst-out") {
        const siblings = masks.get(parent);
        if (siblings) siblings.push(index);
        else masks.set(parent, [index]);
      }
    });
    const newInk = () => {
      if (!ink) return;
      target.save();
      try {
        blend(target, ordinaryBlend, 1);
        if ("tiled" in ink) drawStroke(target, ink, ink.tiled);
        else drawStrokeSource(target, ink, ink.raster);
      } finally {
        target.restore();
      }
    };
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      const tag = metadata[i];
      if (node.visible && !isAttachedFilter(tag) && !(tag.kind === "mask" && node.op !== "svg:dst-in" && node.op !== "svg:dst-out"
        && typeof tag.meta?.parentId === "string")) {
        target.save();
        try {
          if (node.kind === "stack") {
            if (!node.isolated && node.op === ordinaryBlend && node.opacity === 1) {
              render(target, node.children, tag.children!);
            } else {
              const group = drawing(width, height);
              prepare(group);
              const backdrop = !node.isolated && node.op === ordinaryBlend;
              if (backdrop) deviceDraw(group, target.canvas);
              render(group, node.children, tag.children!);
              if (backdrop) {
                target.globalAlpha = 1 - node.opacity;
                target.globalCompositeOperation = "destination-in";
                target.fillRect(0, 0, doc.width, doc.height);
                blend(target, "svg:plus", node.opacity);
              } else blend(target, node.op, node.opacity);
              deviceDraw(target, group.canvas);
            }
          } else if (!(tag.kind === "mask" && node.op !== "svg:dst-in" && node.op !== "svg:dst-out")) {
            const replacement = filters.get(tag.id);
            const rendition = replacement === undefined ? node : nodes[replacement];
            const renditionId = replacement === undefined ? tag.id : metadata[replacement].id;
            if (rendition.kind !== "layer") throw canvasError("canvas_invalid_layer", renditionId);
            const replacementInk = ink?.id === renditionId ? ink : undefined;
            const tiled = replacementInk && "tiled" in replacementInk ? replacementInk.tiled : undefined;
            const source = replacementInk && "raster" in replacementInk
              ? replacementInk.raster : tiled ? undefined : pixels(rendition.png, renditionId, false);
            const drawRendition = (destination: CanvasRenderingContext2D) => {
              if (tiled) drawStroke(destination, rendition, tiled);
              else if (!source) throw canvasError("canvas_missing_pixels", renditionId);
              else if (replacement === undefined && tag.kind === "stroke") drawStrokeSource(destination, rendition, source);
              else destination.drawImage(source, rendition.x, rendition.y);
            };
            const attached = masks.get(tag.id);
            blend(target, node.op, node.opacity);
            if (attached) {
              const masked = drawing(width, height);
              prepare(masked);
              drawRendition(masked);
              for (const index of attached) {
                const mask = nodes[index];
                if (mask.kind !== "layer") throw canvasError("canvas_invalid_layer", metadata[index].id);
                if (mask.opacity === 0) continue;
                const image = pixels(mask.png, metadata[index].id, true);
                if (!image) throw canvasError("canvas_missing_pixels", metadata[index].id);
                blend(masked, "svg:dst-in", 1);
                if (mask.opacity === 1) masked.drawImage(image, mask.x, mask.y);
                else {
                  const coverage = drawing(width, height);
                  prepare(coverage);
                  coverage.globalAlpha = 1 - mask.opacity;
                  coverage.fillRect(0, 0, doc.width, doc.height);
                  blend(coverage, "svg:plus", mask.opacity);
                  coverage.drawImage(image, mask.x, mask.y);
                  deviceDraw(masked, coverage.canvas);
                }
              }
              deviceDraw(target, masked.canvas);
            } else drawRendition(target);
          }
        } finally {
          target.restore();
        }
      }
      if (ink?.id === null && ink.above === tag.id) newInk();
    }
    if (root && ink?.id === null && !ink.above) newInk();
  };
  context.save();
  try {
    context.resetTransform();
    if (damage) {
      clearRegions(context, damage);
      // One union clip keeps separated rectangles sparse and overlapping pixels single-composited.
      context.beginPath();
      for (const region of damage) context.rect(region.x, region.y, region.width, region.height);
      context.clip();
    } else context.clearRect(0, 0, width, height);
    prepare(context);
    render(context, doc.stack, tags.layers, true);
  } finally {
    context.restore();
  }
}

export function brushPressure(pointerType: string, pressure: number): number {
  return pointerType === "pen" && Number.isFinite(pressure) ? Math.max(0, Math.min(1, pressure)) : 1;
}

export function drawBrush(
  context: CanvasRenderingContext2D, from: Point, to: Point, brush: BrushSettings, eraser: boolean, bounds: CanvasBounds,
  fromPressure = 1, toPressure = fromPressure,
): void {
  context.save();
  try {
    context.beginPath();
    context.rect(bounds.x, bounds.y, bounds.width, bounds.height);
    context.clip();
    context.globalCompositeOperation = eraser ? "destination-out" : "source-over";
    brushDabs(from, to, brush, fromPressure, toPressure, (point, alpha) => paintDab(context, brush, point, alpha));
  } finally {
    context.restore();
  }
}

export function brushDabs(
  from: Point, to: Point, brush: BrushSettings, fromPressure: number, toPressure: number,
  paint: (point: Point, alpha: number) => void,
): void {
  const radius = brush.size / 2;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(distance / Math.max(1, radius / 4)));
  for (let step = distance === 0 ? 0 : 1; step <= (distance === 0 ? 0 : steps); step++) {
    const fraction = step / steps;
    const pressure = distance === 0 ? toPressure : fromPressure + (toPressure - fromPressure) * fraction;
    if (pressure === 0) continue;
    const x = from.x + (to.x - from.x) * step / steps;
    const y = from.y + (to.y - from.y) * step / steps;
    paint({ x, y }, brush.opacity * pressure);
  }
}

export function paintDab(context: CanvasRenderingContext2D, brush: BrushSettings, { x, y }: Point, alpha: number): void {
  const radius = brush.size / 2;
  context.globalAlpha = alpha;
  if (brush.hardness === 1) {
    context.fillStyle = brush.foreground;
  } else {
    const edge = context.createRadialGradient(x, y, radius * brush.hardness, x, y, radius);
    edge.addColorStop(0, brush.foreground);
    edge.addColorStop(1, "transparent");
    context.fillStyle = edge;
  }
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
}
