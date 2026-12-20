import { canvasError } from "./canvasApi";
import type { useCanvas } from "./canvasStore";
import type { CompositeCapture, CompositeSourceHead } from "./canvasTypes";
import { pngSha256 } from "./generatedLayer";

/** Both launchers must bind the uploaded PNG to the very same saved head and layer stack. */
export async function captureComposite(key: string, check: () => ReturnType<typeof useCanvas.getState>): Promise<CompositeCapture> {
  const store = check();
  const start = store.tabs[key];
  if (start.previews.size || start.transitioning || start.painting || start.pendingStroke) throw canvasError("canvas_stale_action");
  const { incarnation, generation, doc: { width, height } } = start;
  const checkCapture = () => {
    const current = check().tabs[key];
    if (current.incarnation !== incarnation || current.generation !== generation || current.previews !== start.previews ||
        current.transitioning || current.painting || current.pendingStroke) throw canvasError("canvas_stale_action");
    return current;
  };
  if (!await store.flush(key)) throw canvasError("canvas_unsaved");
  const saved = checkCapture();
  const layers = Object.freeze(saved.layers.filter((layer) => layer.rendered).map((layer) => {
    const { id, kind, depth, node, meta } = layer;
    const { visible, opacity, op } = node;
    const attachedTo = (kind === "mask" || kind === "filter") && typeof meta.parentId === "string" ? meta.parentId : undefined;
    const state = { id, kind, depth, visible, opacity, op, ...(attachedTo === undefined ? {} : { attachedTo }) };
    if (node.kind === "stack") return Object.freeze({ ...state, isolated: node.isolated });
    if (node.png instanceof Blob) throw canvasError("canvas_unsaved");
    return Object.freeze({ ...state, x: node.x, y: node.y, mediaSha256: node.png.hash });
  }));
  const checkCurrent = () => {
    if (checkCapture().head !== saved.head) throw canvasError("canvas_stale_action");
  };
  const png = await store.compositePixels(key);
  checkCurrent();
  const compositeSha256 = await pngSha256(png);
  checkCurrent();
  const sourceHead: CompositeSourceHead = Object.freeze({
    pid: saved.doc.pid, docId: saved.doc.id, head: saved.head, width, height,
    layerIds: Object.freeze(layers.map(({ id }) => id)), layers, compositeSha256,
  });
  return { png, stamp: Object.freeze({ incarnation, generation, width, height }), sourceHead, checkCurrent };
}
