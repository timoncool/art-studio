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

export function drawing(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw canvasError("canvas_no_context");
  return context;
}

export function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(canvasError("canvas_encode"));
  }, "image/png"));
}

type Source = HTMLCanvasElement | ImageBitmap;
type Ink = { id: string | null; raster: HTMLCanvasElement; x: number; y: number; above?: string };
type PixelLookup = (media: HashRef | Blob, id: string, coverage: boolean) => Source | undefined;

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

export function renderDocument(
  context: CanvasRenderingContext2D, doc: EditorDescriptor, tags: EditorMetadata, pixels: PixelLookup,
  transform: CanvasView, dpr = 1, ink?: Ink,
): void {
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
    target.resetTransform();
    target.drawImage(source, 0, 0);
    target.restore();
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
      blend(target, ordinaryBlend, 1);
      target.drawImage(ink.raster, ink.x, ink.y);
      target.restore();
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
            const source = ink?.id === renditionId ? ink.raster : pixels(rendition.png, renditionId, false);
            const attached = masks.get(tag.id);
            blend(target, node.op, node.opacity);
            if (source && attached) {
              const masked = drawing(width, height);
              prepare(masked);
              masked.drawImage(source, rendition.x, rendition.y);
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
            } else if (source) target.drawImage(source, rendition.x, rendition.y);
            else throw canvasError("canvas_missing_pixels", renditionId);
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
    context.clearRect(0, 0, width, height);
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
  const radius = brush.size / 2;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(distance / Math.max(1, radius / 4)));
  context.save();
  context.beginPath();
  context.rect(bounds.x, bounds.y, bounds.width, bounds.height);
  context.clip();
  context.globalCompositeOperation = eraser ? "destination-out" : "source-over";
  for (let step = distance === 0 ? 0 : 1; step <= (distance === 0 ? 0 : steps); step++) {
    const fraction = step / steps;
    const pressure = distance === 0 ? toPressure : fromPressure + (toPressure - fromPressure) * fraction;
    if (pressure === 0) continue;
    const x = from.x + (to.x - from.x) * step / steps;
    const y = from.y + (to.y - from.y) * step / steps;
    context.globalAlpha = brush.opacity * pressure;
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
  context.restore();
}
