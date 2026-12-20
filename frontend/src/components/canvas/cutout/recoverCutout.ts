import { canvasError } from "../canvasApi";
import { drawing } from "../canvasPixels";
import type { CanvasCutout, CanvasTab } from "../canvasStore";
import { eraseStroke, healWindow } from "../fabric/healDetail";

/** Keep the foreground, patch and prior stack in one history entry. Never heal the moved destination. */
export async function recoverCutout(cut: CanvasCutout, current: () => CanvasTab, name: string): Promise<CanvasCutout> {
  const tab = current();
  if (!cut.backing || cut.fill || tab.recoverCutout === false) return cut;
  const check = () => {
    const live = current();
    if (live.incarnation !== tab.incarnation || live.selection !== cut.selection || live.generation !== cut.generation ||
        live.painting || live.pendingStroke || live.transitioning || live.previews.size || live.recoverCutout === false) {
      throw canvasError("canvas_stale_action");
    }
  };
  check();
  const area = cut.selection.bounds;
  if (!cut.source || !healWindow(area, tab.doc.width, tab.doc.height)) throw canvasError("canvas_cutout_recovery");
  let source: ImageBitmap | undefined;
  let stencil: ImageBitmap | undefined;
  try {
    // Fabric captured the composite before extracting the object. Its backing is the exact
    // selection alpha cropped at the source, not an opaque crop or a bounding-box fill.
    source = await createImageBitmap(cut.source, { colorSpaceConversion: "none" });
    if (source.width !== tab.doc.width || source.height !== tab.doc.height) throw canvasError("canvas_mask_size_mismatch");
    stencil = await createImageBitmap(cut.backing, { colorSpaceConversion: "none" });
    check();
    const patch = drawing(area.width, area.height);
    patch.drawImage(stencil, 0, 0);
    const backing = await eraseStroke(source, patch.canvas, area, check, "canvas_mask_bounds");
    check();
    return { ...cut, backing, backingName: name, fill: true };
  } catch {
    check();
    throw canvasError("canvas_cutout_recovery");
  } finally {
    stencil?.close();
    source?.close();
  }
}
