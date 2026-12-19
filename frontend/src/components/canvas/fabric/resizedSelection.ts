import type { CanvasBounds } from "../canvasTypes";

type Size = { width: number; height: number };
export type Corner = "nw" | "ne" | "sw" | "se";

// Project the pointer movement onto the diagonal. Preserve proportions, stay inside the document,
// and leave the opposite corner (and the original knockout mask) anchored.
export function resizedSelection(box: CanvasBounds, doc: Size, corner: Corner, dx: number, dy: number): CanvasBounds {
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const { x, y, width: w, height: h } = box;
  const delta = ((west ? -dx : dx) * w + (north ? -dy : dy) * h) / (w * w + h * h);
  const scale = Math.max(0, Math.min(1 + delta, (west ? x + w : doc.width - x) / w, (north ? y + h : doc.height - y) / h));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  return { x: west ? x + w - width : x, y: north ? y + h - height : y, width, height };
}
