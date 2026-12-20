import i18n from "../../../lib/i18n";
import { canvasError, documentApi } from "../canvasApi";
import { drawing, encodePng } from "../canvasPixels";
import { mergeCanvas, type CanvasTab } from "../canvasStore";
import type { CanvasBounds, EditorDescriptor } from "../canvasTypes";
import { eraseStroke, healWindow } from "../fabric/healDetail";

// Tiny isolated rounding defects do not justify a model run.
const MIN_GAP = 16;

function withoutCutouts(tab: CanvasTab): EditorDescriptor | null {
  const masks = new Set(tab.layers.filter(layer => layer.rendered && layer.kind === "mask" &&
    !layer.compositeParentId && !layer.meta.parentId && layer.node.op === "svg:dst-out" && layer.opacity > 0)
    .map(layer => layer.node));
  if (!masks.size) return null;
  const hide = (stack: EditorDescriptor["stack"]): EditorDescriptor["stack"] => stack.map(node => {
    if (masks.has(node)) return { ...node, visible: false };
    if (node.kind === "stack") return { ...node, children: hide(node.children) };
    return node;
  });
  return { ...tab.descriptor, stack: hide(tab.descriptor.stack) };
}

/** Difference against the same stack without cutout masks. The moved subject,
 * soft edges and original transparent background are never part of the repair. */
export function gapBounds(rgba: Uint8ClampedArray, original: Uint8ClampedArray, width: number): CanvasBounds | null {
  let left = width, top = Infinity, right = -1, bottom = -1, count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0 || original[i] === 0) continue;
    const pixel = (i - 3) / 4;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = y;
    count++;
  }
  return count < MIN_GAP ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

async function decode(blob: Blob, width: number, height: number, validate: () => void) {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  try {
    validate();
    if (bitmap.width !== width || bitmap.height !== height) throw canvasError("canvas_mask_size_mismatch");
    const ctx = drawing(width, height);
    ctx.drawImage(bitmap, 0, 0);
    return ctx;
  } finally {
    bitmap.close();
  }
}

/** Repair only a temporary img2img input. Never save it back to the layered document. */
export async function recoverSnapshot(png: Blob, tab: CanvasTab, validate: () => void): Promise<Blob> {
  validate();
  const original = withoutCutouts(tab);
  if (!original) return png;
  const { pid, id, width, height } = tab.doc;
  try {
    const image = await decode(png, width, height, validate);
    const rgba = image.getImageData(0, 0, width, height).data;
    let empty = 0;
    for (let i = 3; i < rgba.length; i += 4) if (!rgba[i]) empty++;
    if (empty < MIN_GAP || empty === width * height) return png;
    const baseline = await mergeCanvas(original, tab.tags, hash => documentApi.media(pid, id, hash), tab.previews);
    validate();
    const before = (await decode(baseline, width, height, validate)).getImageData(0, 0, width, height).data;
    const area = gapBounds(rgba, before, width);
    if (!area) return png;
    if (!healWindow(area, width, height)) throw canvasError("canvas_mask_bounds");
    const mask = drawing(area.width, area.height);
    const pixels = mask.createImageData(area.width, area.height);
    for (let y = 0; y < area.height; y++) {
      for (let x = 0; x < area.width; x++) {
        const i = ((area.y + y) * width + area.x + x) * 4 + 3;
        if (rgba[i] === 0 && before[i] !== 0) pixels.data[(y * area.width + x) * 4 + 3] = 255;
      }
    }
    mask.putImageData(pixels, 0, 0);
    const restored = await eraseStroke(image.canvas, mask.canvas, area, validate, "canvas_mask_bounds");
    validate();
    const patch = await decode(restored, area.width, area.height, validate);
    image.globalCompositeOperation = "destination-over";
    image.drawImage(patch.canvas, area.x, area.y);
    const repaired = await encodePng(image.canvas);
    validate();
    return repaired;
  } catch (reason) {
    validate();
    if (reason instanceof Error && reason.name === "AbortError") throw reason;
    throw new Error(i18n.t("canvas.cutout.snapshotFailed"), { cause: reason });
  }
}
