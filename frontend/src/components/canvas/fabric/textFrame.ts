import type { Textbox } from "fabric";
import type { CanvasBounds, Point } from "../canvasTypes";

export function textFrame(start: Point, end: Point, doc: { width: number; height: number }, scale: number): CanvasBounds | null {
  const x = Math.max(0, Math.floor(Math.min(start.x, end.x)));
  const y = Math.max(0, Math.floor(Math.min(start.y, end.y)));
  const right = Math.min(doc.width, Math.ceil(Math.max(start.x, end.x)));
  const bottom = Math.min(doc.height, Math.ceil(Math.max(start.y, end.y)));
  if (Math.min(Math.abs(start.x - end.x), Math.abs(start.y - end.y)) * scale < 4 ||
      right - x < 3 || bottom - y < 3) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/** Fabric measures the actual wrapped lines with the chosen family, weight and tracking.
 * Reapply width each time: Textbox widens itself when a word does not fit.
 * Only fontSize changes, never a horizontal/vertical object transform. */
export function fitTextFrame(text: Textbox, frame: CanvasBounds, tracking: number) {
  const width = Math.max(1, frame.width - text.strokeWidth);
  const height = Math.max(1, frame.height - text.strokeWidth);
  const measure = (size: number, splitByGrapheme: boolean) => {
    text.set({ width, fontSize: size, splitByGrapheme, charSpacing: tracking * 1000 / size });
    return text.height <= height && text.width <= width;
  };
  const max = Math.min(512, Math.ceil(height));
  if (!text.text) {
    measure(Math.min(16, max / 1.13), false);
    return;
  }
  // Prefer whole words. Only fall back to grapheme breaks for very long tokens.
  const split = !measure(Math.min(6, max / 1.13), false) && text.width > width;
  let low = 0, high = max * 8;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(middle / 8, split)) low = middle;
    else high = middle - 1;
  }
  measure(Math.max(1, low) / 8, split);
}
