import type { CanvasBounds, Point } from "../canvasTypes";

export const MIN_TRANSFORM_SIDE = 8;
export type Corner = "nw" | "ne" | "sw" | "se";

/**
 * The box a corner handle drags to: the opposite corner stays, the aspect ratio of the start box is kept and
 * neither side goes below the minimum. The pointer is projected on the diagonal, so both axes follow it.
 */
export function scaleFromCorner(start: CanvasBounds, corner: Corner, at: Point, min = MIN_TRANSFORM_SIDE): CanvasBounds {
  const { width, height } = start;
  if (![width, height, at.x, at.y].every(Number.isFinite) || width < 1 || height < 1) return start;
  const left = corner === "nw" || corner === "sw";
  const top = corner === "nw" || corner === "ne";
  const anchorX = left ? start.x + width : start.x;
  const anchorY = top ? start.y + height : start.y;
  const projected = ((left ? anchorX - at.x : at.x - anchorX) * width + (top ? anchorY - at.y : at.y - anchorY) * height)
    / (width * width + height * height);
  const scale = Math.max(projected, min / width, min / height);
  const nextWidth = Math.max(min, Math.round(width * scale));
  const nextHeight = Math.max(min, Math.round(height * scale));
  return {
    x: Math.round(left ? anchorX - nextWidth : anchorX),
    y: Math.round(top ? anchorY - nextHeight : anchorY),
    width: nextWidth,
    height: nextHeight,
  };
}

export function sameBounds(first: CanvasBounds, second: CanvasBounds): boolean {
  return first.x === second.x && first.y === second.y && first.width === second.width && first.height === second.height;
}
