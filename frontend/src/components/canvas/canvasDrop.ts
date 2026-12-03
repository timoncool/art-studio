import { WINDOW_ID } from "../../lib/api";
import { art } from "../../lib/art";
import { typingIn } from "../../lib/shortcuts";
import { WORK_DRAG } from "../create/feedLogic";
import { currentProjectId, currentProjectVersion } from "../projects/current";
import { canvasError } from "./canvasApi";
import { drawing, encodePng, inBounds } from "./canvasPixels";
import type { CanvasTab, useCanvas } from "./canvasStore";
import type { Point } from "./canvasTypes";

const pngType = "image/png";
const maxBytes = 64 * 1024 * 1024;
const maxPixels = 16 * 1024 * 1024;
const maxSide = 8192;
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];

type Target = { kind: "raster"; position: Point } | { kind: "mask"; parentId: string };
export type CanvasDropPreview = { layer: boolean; mask: boolean; active: Target["kind"] | null };
type Scope = Pick<CanvasTab, "key" | "incarnation"> & { pid: string };
type State = Pick<ReturnType<typeof useCanvas.getState>, "active" | "tabs" | "addLayer" | "report">;
export type CanvasDropTextKey = "canvas.kind.raster" | "canvas.kind.mask" | "canvas.drop.invalidImage" | "canvas.drop.layer" | "canvas.drop.mask";

class InvalidImage extends Error {}

function hasPngItem(data: DataTransfer): boolean {
  return Array.from(data.items).some((item) => item.kind === "file" && item.type === pngType);
}

function hasPng(data: DataTransfer): boolean {
  return hasPngItem(data) || Array.from(data.files).some((file) => file.type === pngType);
}

function maskParent(tab: CanvasTab, id: string | null): id is string {
  const layer = tab.layers.find((entry) => entry.id === id);
  return !!layer && layer.kind === "raster" && layer.node.kind === "layer"
    && layer.editable && !layer.inheritedLock && !layer.compositeParentId;
}

async function pngSize(png: Blob) {
  if (png.type !== pngType || png.size < 33 || png.size > maxBytes) throw new InvalidImage();
  const header = new DataView(await png.slice(0, 24).arrayBuffer());
  if (!pngHeader.every((byte, index) => header.getUint8(index) === byte)) throw new InvalidImage();
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (!width || !height || width > maxSide || height > maxSide || width * height > maxPixels) throw new InvalidImage();
  return { width, height };
}

function maskPng(image: ImageBitmap): Promise<Blob> {
  const context = drawing(image.width, image.height);
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height);
  const { data } = pixels;
  const useAlpha = data.some((channel, index) => index % 4 === 3 && channel !== 255);
  for (let i = 0; i < data.length; i += 4) {
    if (!useAlpha) {
      if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) throw new InvalidImage();
      data[i + 3] = data[i];
    }
    // The renderer multiplies PNG alpha by the red channel when reading mask coverage.
    data[i] = data[i + 1] = data[i + 2] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return encodePng(context.canvas);
}

export function canvasDrop(
  scope: Scope, getState: () => State, text: (key: CanvasDropTextKey) => string,
  showTarget: (preview: CanvasDropPreview | null) => void, pointAt: (x: number, y: number) => Point,
) {
  let controller = new AbortController();
  let previewing = false;
  let active: Target["kind"] | null = null;
  const scopedTab = (state: State) => {
    const tab = state.tabs[scope.key];
    return state.active === scope.key && tab?.incarnation === scope.incarnation && tab.doc.pid === scope.pid ? tab : null;
  };
  const writable = (tab: CanvasTab | null): tab is CanvasTab =>
    !!tab && !tab.transitioning && !tab.pendingStroke && !tab.painting && !tab.busy;

  function refresh() {
    const tab = scopedTab(getState());
    if (!writable(tab)) {
      active = null;
      showTarget(null);
      return;
    }
    const eligibleMask = maskParent(tab, tab.activeLayerId);
    if (active === "mask" && !eligibleMask) active = null;
    showTarget(previewing || active ? {
      layer: previewing || active === "raster",
      mask: eligibleMask && (previewing || active === "mask"),
      active,
    } : null);
  }

  function clear() {
    previewing = false;
    active = null;
    showTarget(null);
  }

  function hit(event: DragEvent): Target | null {
    const data = event.dataTransfer;
    if (event.defaultPrevented || !data
      || (!data.types.includes(WORK_DRAG) && !(event.type === "drop" ? hasPng(data) : hasPngItem(data)))) return null;
    const tab = scopedTab(getState());
    if (!writable(tab)) return null;
    const point = pointAt(event.clientX, event.clientY);
    const bounds = tab.doc.frame ?? { x: 0, y: 0, width: tab.doc.width, height: tab.doc.height };
    if (!inBounds(bounds, point)) return null;
    if (event.altKey) {
      return maskParent(tab, tab.activeLayerId) ? { kind: "mask", parentId: tab.activeLayerId } : null;
    }
    return { kind: "raster", position: { x: Math.floor(point.x), y: Math.floor(point.y) } };
  }

  async function claim(event: Event, data: DataTransfer, target: Target, isWork: boolean) {
    event.preventDefault();
    event.stopPropagation();
    const { signal } = controller;
    const project = currentProjectId();
    const projectVersion = currentProjectVersion();
    const current = (state: State) => {
      if (signal.aborted || currentProjectId() !== project || currentProjectVersion() !== projectVersion) return null;
      const tab = scopedTab(state);
      return writable(tab) && (target.kind !== "mask" || maskParent(tab, target.parentId)) ? tab : null;
    };
    try {
      if (!current(getState())) return;
      let source: Blob;
      let workId: string | undefined;
      if (isWork) {
        workId = data.getData(WORK_DRAG);
        if (!/^[a-z0-9_-]{1,128}$/i.test(workId)) throw new InvalidImage();
        const response = await fetch(art.fileUrl(workId), { signal, redirect: "error", headers: { "x-art-window": WINDOW_ID } });
        if (!response.ok) throw new InvalidImage();
        if (!current(getState())) return;
        source = await response.blob();
      } else {
        if (data.files.length !== 1) throw new InvalidImage();
        source = data.files[0];
      }
      if (!current(getState())) return;
      const { width, height } = await pngSize(source);
      const tab = current(getState());
      if (!tab) return;
      if (target.kind === "mask" && (width !== tab.doc.width || height !== tab.doc.height)) throw new InvalidImage();
      const image = await createImageBitmap(source).catch(() => { throw new InvalidImage(); });
      let png: Blob;
      try {
        if (!current(getState())) return;
        if (image.width !== width || image.height !== height) throw new InvalidImage();
        png = target.kind === "mask" ? await maskPng(image) : source;
      } finally {
        image.close();
      }
      const name = text(target.kind === "mask" ? "canvas.kind.mask" : "canvas.kind.raster");
      const state = getState();
      const live = current(state);
      if (!live || (target.kind === "mask" && (width !== live.doc.width || height !== live.doc.height))) return;
      state.addLayer(scope.key, target.kind === "mask"
        ? { name, kind: "mask", parentId: target.parentId, png, x: 0, y: 0, workId }
        : { name, kind: "raster", ...target.position, png, workId });
    } catch (error) {
      const state = getState();
      if (!current(state)) return;
      state.report(scope.key, error instanceof InvalidImage
        ? canvasError("canvas_invalid_png", text("canvas.drop.invalidImage"))
        : error);
    }
  }

  return {
    dragstart(event: DragEvent) {
      if (!event.isTrusted || event.defaultPrevented || !event.dataTransfer?.types.includes(WORK_DRAG)) return;
      previewing = true;
      refresh();
    },
    dragenter(event: DragEvent) {
      const data = event.dataTransfer;
      // Dragenter can inspect item types but cannot read files or work IDs.
      if (previewing || event.defaultPrevented || !data || data.types.includes(WORK_DRAG) || !hasPngItem(data)) return;
      previewing = true;
      refresh();
    },
    dragover(event: DragEvent) {
      const target = hit(event);
      active = target?.kind ?? null;
      refresh();
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = "copy";
    },
    drop(event: DragEvent) {
      clear();
      const target = hit(event);
      const data = event.dataTransfer;
      if (target && data) return claim(event, data, target, data.types.includes(WORK_DRAG));
    },
    paste(event: ClipboardEvent) {
      const data = event.clipboardData;
      if (event.defaultPrevented || typingIn(event.target) || !data || !hasPng(data) || !writable(scopedTab(getState()))) return;
      return claim(event, data, { kind: "raster", position: { x: 0, y: 0 } }, false);
    },
    leave() {
      active = null;
      refresh();
    },
    clear,
    refresh,
    abort() {
      controller.abort();
      controller = new AbortController();
      clear();
    },
  };
}
