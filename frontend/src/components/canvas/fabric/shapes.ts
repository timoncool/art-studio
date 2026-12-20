import { Ellipse, Polyline, Rect, Triangle, type FabricObject } from "fabric";
import type { CanvasLayer, Point } from "../canvasTypes";

export type ShapeKind = "line" | "arrow" | "rectangle" | "ellipse" | "triangle";
export type ShapeStyle = {
  kind: ShapeKind; stroke: string; width: number; fill: string; filled: boolean;
};
export const initialShape: ShapeStyle = {
  kind: "rectangle", stroke: "#ff5252", width: 5, fill: "#ffd166", filled: false,
};
export const openShape = (kind: ShapeKind) => kind === "line" || kind === "arrow";

export function shapeEnd(start: Point, end: Point, kind: ShapeKind, shift: boolean) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (!shift) return end;
  if (openShape(kind)) {
    const step = Math.PI / 4;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    const length = Math.hypot(dx, dy);
    return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: start.x + (dx < 0 ? -side : side), y: start.y + (dy < 0 ? -side : side) };
}

// Fabric's scene coordinates are document pixels even at non-unit zoom.
// The transient object is the raster source, so preview and committed bounds agree.
export function shapeObject(start: Point, raw: Point, style: ShapeStyle, shift: boolean): FabricObject | null {
  const end = shapeEnd(start, raw, style.kind, shift);
  const dx = end.x - start.x, dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 1) return null;
  const paint = {
    stroke: style.stroke, strokeWidth: style.width, strokeLineCap: "round", strokeLineJoin: "round",
    selectable: false, evented: false, objectCaching: false,
  } as const;
  if (openShape(style.kind)) {
    const points = [start, end];
    if (style.kind === "arrow") {
      const head = Math.min(length * 0.45, Math.max(10, style.width * 4));
      const x = dx / length * head, y = dy / length * head;
      points.push({ x: end.x - x + y / 2, y: end.y - y - x / 2 }, end,
        { x: end.x - x - y / 2, y: end.y - y + x / 2 });
    }
    return new Polyline(points, { ...paint, fill: null });
  }
  if (Math.min(Math.abs(dx), Math.abs(dy)) < 1) return null;
  const box = {
    ...paint, fill: style.filled ? style.fill : null, originX: "center", originY: "center",
    left: start.x + dx / 2, top: start.y + dy / 2,
  } as const;
  const width = Math.abs(dx), height = Math.abs(dy);
  if (style.kind === "ellipse") return new Ellipse({ ...box, rx: width / 2, ry: height / 2 });
  if (style.kind === "triangle") return new Triangle({ ...box, width, height });
  return new Rect({ ...box, width, height });
}

export function shapeBox(layer: CanvasLayer) {
  if (layer.kind !== "raster" || !layer.editable || !layer.opacity || !layer.rendered) return null;
  const { shape, width, height } = layer.meta;
  if (typeof shape !== "string" || !["rectangle", "ellipse", "line", "arrow", "triangle"].includes(shape) ||
    typeof width !== "number" || typeof height !== "number" || !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) || width < 1 || height < 1) return null;
  return { x: layer.x, y: layer.y, width, height };
}
