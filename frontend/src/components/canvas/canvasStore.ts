import { useEffect } from "react";
import { create } from "zustand";
import { ArtError } from "../../lib/art";
import { useStore } from "../../store";
import { currentProjectId } from "../projects/current";
import { useProjects } from "../projects/projectStore";
import { canOpenCanvas, canvasError, documentApi } from "./canvasApi";
import { drawing, encodePng, isAttachedFilter, maskCoverage, ordinaryBlend, renderDocument } from "./canvasPixels";
import type {
  BrushSettings, CanvasBounds, CanvasDoc, CanvasInputKind, CanvasInputView, CanvasLayer, CanvasLayerKind, CanvasLayerView,
  CanvasNode, CanvasSelection, EditorDescriptor, EditorMetadata, HashRef,
  LayerPatch, LayerPlacement, LayerTag, MediaRef, NewCanvasLayer, StoredDocument, StoredHead,
} from "./canvasTypes";

type Port = typeof documentApi;
type Problem = { code: string; detail: string };
type PendingHistory = { head: string; descriptor: EditorDescriptor };
type ReleasedStroke = {
  id: string | null; above?: string; x: number; y: number; raster: HTMLCanvasElement; generation: number; name: string;
};
// The result and its backdrop-clearing mask share order and visibility.
type CanvasTabLayer = CanvasLayer & { compositeParentId?: string };

export type CanvasCutout = {
  /** The frozen source for background reconstruction, never stored as a layer. */
  source?: Blob;
  selection: CanvasSelection; generation: number; name: string; backingName: string;
  png: Blob; backing: Blob | null; fill: boolean; destination?: CanvasBounds;
};

export type CanvasTab = {
  recoverCutout?: boolean;
  key: string; incarnation: string; doc: CanvasDoc; descriptor: EditorDescriptor; tags: EditorMetadata; layers: CanvasTabLayer[];
  persistedDescriptor?: StoredDocument["document"];
  activeLayerId: string | null; selection: CanvasSelection | null; tool: string; settings: BrushSettings; temporaryPan: boolean;
  head: string; revision: number; history: Pick<StoredDocument, "steps" | "points">; pendingHistory: PendingHistory | null;
  generation: number; saved: number; pixelGeneration: number; lastEdit: { generation: number; parent: string } | null;
  busy: boolean; painting: boolean; transitioning: boolean; saving: boolean; problem: Problem | null; notice: Problem | null;
  pendingStroke: ReleasedStroke | null; strokeProblem: Problem | null;
  previews: ReadonlyMap<string, Blob>;
  acknowledgedMedia: WeakMap<HashRef, WeakRef<Blob>>;
};

type EditPatch = LayerPatch & { locked?: boolean; op?: string };
export type CompositeResultDraft = Pick<NewCanvasLayer, "name" | "png" | "visible" | "workId" | "meta">
  & Pick<CanvasTab, "incarnation" | "generation"> & Pick<CanvasDoc, "width" | "height"> & { knockoutName: string; selection?: CanvasSelection };
export type LayerInsertion = "before" | "after";
type RestoreSource = { png: Blob; x: number; y: number; hash: string; step: string };
type State = {
  tabs: Record<string, CanvasTab>; order: string[]; active: string | null;
  tools: ReadonlySet<string> | null; discoveryProblem: Problem | null; openProblem: Problem | null;
  discovering: boolean; opening: boolean; openTarget: { work: string; pid: string | null } | null;
  discover(): Promise<ReadonlySet<string>>;
  openWork(work: string, pid: string | null): Promise<void>;
  openOra(file: Blob, pid: string | null, name: string): Promise<void>;
  openProject(pid: string, id: string): Promise<void>;
  retryOpen(): void;
  report(key: string, error: unknown): void;
  clearNotice(key: string): void;
  focus(key: string): void;
  deactivate(): void;
  close(key: string, discard?: boolean): Promise<void>;
  reloadConflict(key: string): Promise<void>;
  changeView(key: string, change: Partial<Pick<CanvasTab, "activeLayerId" | "selection" | "tool" | "settings" | "temporaryPan" | "busy" | "painting" | "recoverCutout">>): void;
  releaseStroke(key: string, incarnation: string, stroke: ReleasedStroke): void;
  frame(key: string, frame: CanvasBounds | null): void;
  preview(key: string, id: string, png: Blob | null): void;
  layerPixels(key: string, id: string): Promise<Blob>;
  readRestoreSource(key: string, incarnation: string, step: string, id: string): Promise<RestoreSource>;
  compositePixels(key: string, omitTop?: string): Promise<Blob>;
  addCutout(key: string, cut: CanvasCutout): string;
  addLayer(key: string, draft: NewCanvasLayer, placement?: LayerPlacement): { id: string; generation: number };
  addCompositeResult(key: string, draft: CompositeResultDraft, knockoutPng: Blob, resize?: LayerPlacement["resize"]): { id: string; generation: number };
  patchLayer(key: string, id: string, patch: EditPatch): number;
  moveLayer(key: string, id: string, target: string, insertion?: LayerInsertion): void;
  ungroupLayer(key: string, id: string): void;
  deleteLayer(key: string, id: string): void;
  flush(key: string, retry?: boolean): Promise<boolean>;
  checkout(key: string, step: string): Promise<void>;
  undoEdit(key: string, generation: number): Promise<void>;
  exportOra(key: string, path: string): Promise<void>;
};

const metadataKey = "art_studio_canvas";
const kinds = new Set<CanvasLayerKind>(["raster", "edit", "stroke", "mask", "region", "text", "filter", "group", "regionInput", "control"]);
const isInput = (kind: CanvasLayerKind): kind is CanvasInputKind => kind === "regionInput" || kind === "control";

function validInput(kind: CanvasLayerKind, meta: LayerTag["meta"]) {
  return typeof meta?.enabled === "boolean" && meta.parentId === undefined && (kind !== "regionInput" || (
    typeof meta.prompt === "string" && typeof meta.width === "number" && typeof meta.height === "number" &&
    Number.isSafeInteger(meta.width) && Number.isSafeInteger(meta.height) && meta.width > 0 && meta.height > 0
  ));
}
const brush: BrushSettings = { size: 40, hardness: 0.8, opacity: 1, foreground: "#171717", background: "#ffffff" };
const tabKey = (pid: string, id: string) => JSON.stringify([pid, id]);
const conflict = (code?: string) => code === "document_superseded" || code === "project_changed" || code === "canvas_unconfirmed_save";
export const isCanvasConflict = (tab: CanvasTab) => conflict(tab.problem?.code);
const problemOf = (error: unknown): Problem => ({
  code: error instanceof ArtError ? error.code : "canvas_operation_failed",
  detail: error instanceof Error ? error.message : String(error),
});

function tagsOf(descriptor: EditorDescriptor, source?: string): EditorMetadata {
  const kept = descriptor.edit_metadata?.[metadataKey] as EditorMetadata | undefined;
  const ids = new Set<string>();
  const visit = (nodes: EditorDescriptor["stack"], path: string, saved?: LayerTag[]): LayerTag[] => {
    if (kept !== undefined && (!Array.isArray(saved) || saved.length !== nodes.length)) throw canvasError("canvas_invalid_metadata");
    return nodes.map((node, index) => {
      const position = `${path}.${index}`;
      const tag: LayerTag = saved ? saved[index] : {
        id: position, kind: node.kind === "stack" ? "group" : "raster", locked: false,
      };
      if (!tag || typeof tag.id !== "string" || !tag.id || ids.has(tag.id) || !kinds.has(tag.kind)
        || typeof tag.locked !== "boolean" || (tag.kind === "group") !== (node.kind === "stack")
        || (isInput(tag.kind) && (node.visible || !validInput(tag.kind, tag.meta)))) {
        throw canvasError("canvas_invalid_metadata", position);
      }
      ids.add(tag.id);
      return node.kind === "stack" ? { ...tag, children: visit(node.children, position, tag.children) } : tag;
    });
  };
  if (kept !== undefined && (kept?.version !== 1 || (kept.source_work !== undefined && typeof kept.source_work !== "string"))) {
    throw canvasError("canvas_invalid_metadata");
  }
  return { ...kept, version: 1, source_work: kept?.source_work ?? source ?? descriptor.work_ids[0], layers: visit(descriptor.stack, "layer", kept?.layers) };
}

function layersOf(descriptor: EditorDescriptor, tags: EditorMetadata): CanvasTabLayer[] {
  const visit = (
    nodes: EditorDescriptor["stack"], entries: LayerTag[], depth: number, locked: boolean, visible: boolean, compositeParentId?: string,
  ): CanvasTabLayer[] => {
    const siblings = entries.map((entry) => entry.id);
    return nodes.flatMap((node, i) => {
      const { id, kind, meta } = entries[i];
      const localLock = entries[i].locked || (kind === "mask" && compositeParentId !== undefined);
      const layer: CanvasTabLayer = {
        id, kind, meta: meta ?? {}, name: node.name, opacity: node.opacity, visible: node.visible, locked: localLock,
        x: node.kind === "layer" ? node.x : 0, y: node.kind === "layer" ? node.y : 0, node, depth, siblings, compositeParentId,
        editable: !locked && !localLock && visible && node.visible, inheritedLock: locked, rendered: visible && node.visible,
        ...(isInput(kind) ? { inputVisible: visible && meta?.enabled === true } : {}),
      };
      return node.kind === "stack"
        ? [layer, ...visit(node.children, entries[i].children!, depth + 1, locked || localLock, visible && node.visible, meta?.compositeResult === true ? id : undefined)]
        : [layer];
    });
  };
  return visit(descriptor.stack, tags.layers, 0, false, true);
}

export function isPictureLayer(layer: CanvasLayer): layer is CanvasLayer & CanvasLayerView {
  return !isInput(layer.kind);
}

function documentLayers(layers: CanvasTabLayer[]): Pick<CanvasDoc, "layers" | "inputs"> {
  return {
    layers: layers.filter(isPictureLayer),
    inputs: layers.filter((layer): layer is CanvasTabLayer & CanvasInputView => isInput(layer.kind)),
  };
}

function readTab(stored: StoredDocument, existing?: CanvasTab, source?: string, name?: string): CanvasTab {
  const descriptor = stored.document;
  const tags = tagsOf(descriptor, source);
  const layers = layersOf(descriptor, tags);
  const doc = {
    pid: stored.pid, id: stored.id, name: name ?? existing?.doc.name ?? (layers.at(-1)?.name || tags.source_work || stored.id),
    sourceWork: tags.source_work ?? null, width: descriptor.width, height: descriptor.height, ...documentLayers(layers), frame: null,
  };
  return {
    key: tabKey(stored.pid, stored.id), incarnation: crypto.randomUUID(), doc, descriptor, tags, layers,
    persistedDescriptor: descriptor,
    activeLayerId: layers.find((layer) => layer.id === existing?.activeLayerId)?.id ?? layers[0]?.id ?? null,
    recoverCutout: existing?.recoverCutout ?? true,
    selection: null, tool: existing?.tool ?? "brush", settings: existing?.settings ?? brush, temporaryPan: false,
    head: stored.head, revision: stored.revision, history: { steps: stored.steps, points: stored.points }, pendingHistory: null,
    generation: 0, saved: 0, pixelGeneration: 0, lastEdit: null, busy: false, painting: false, transitioning: false, saving: false,
    problem: null, notice: null, pendingStroke: null, strokeProblem: null, previews: new Map(), acknowledgedMedia: new WeakMap(),
  };
}

function locate(tab: CanvasTab, id: string): CanvasTabLayer {
  const layer = tab.layers.find((one) => one.id === id);
  if (!layer) throw canvasError("canvas_invalid_layer", id);
  return layer;
}

function persistedRaster(descriptor: StoredDocument["document"] | undefined, id: string) {
  if (!descriptor || descriptor.edit_metadata?.[metadataKey] === undefined) throw canvasError("canvas_invalid_metadata");
  const layer = layersOf(descriptor, tagsOf(descriptor)).find((one) => one.id === id);
  if (layer?.kind !== "raster" || layer.node.kind !== "layer" || layer.node.png instanceof Blob || !layer.node.png.hash) {
    throw canvasError("canvas_invalid_layer", id);
  }
  return { x: layer.x, y: layer.y, hash: layer.node.png.hash };
}

export function layerStack(kind: CanvasLayerKind) {
  return isInput(kind) || kind === "mask" ? kind : "raster";
}

function layerInsertionIndex(siblings: string[], id: string, targetId: string, insertion?: LayerInsertion): number {
  const from = siblings.indexOf(id);
  const to = siblings.indexOf(targetId);
  if (!insertion) return to;
  return to + Number(insertion === "after") - Number(from < to);
}

function changesStackOrder(tab: CanvasTab, layer: CanvasTabLayer, target: CanvasTabLayer, insertion?: LayerInsertion) {
  const stack = layerStack(layer.kind);
  const siblings = tab.layers.filter((row) => row.siblings === layer.siblings && layerStack(row.kind) === stack).map((row) => row.id);
  return layerInsertionIndex(siblings, layer.id, target.id, insertion) !== siblings.indexOf(layer.id);
}

function deletionSet(tab: CanvasTab, layer: CanvasTabLayer): Set<string> | null {
  if (layer.locked || layer.inheritedLock || layer.compositeParentId) return null;
  const ids = new Set([layer.id]);
  for (let i = tab.layers.indexOf(layer) + 1; i < tab.layers.length && tab.layers[i].depth > layer.depth; i++) {
    const child = tab.layers[i];
    const ownedMask = child.kind === "mask" && child.compositeParentId && ids.has(child.compositeParentId);
    if ((child.locked && !ownedMask) || child.inheritedLock) return null;
    ids.add(child.id);
  }
  if (ids.size === tab.layers.length || tab.layers.some(other => !ids.has(other.id) &&
      typeof other.meta.parentId === "string" && ids.has(other.meta.parentId))) return null;
  return ids;
}

export function canDeleteLayer(tab: CanvasTab, layer: CanvasTabLayer): boolean {
  return !tab.transitioning && !tab.pendingStroke && !tab.busy && !tab.painting && !!deletionSet(tab, layer);
}

export function canMoveLayer(tab: CanvasTab, id: string, targetId: string, insertion: LayerInsertion): boolean {
  if (id === targetId || tab.transitioning || tab.pendingStroke || tab.busy || tab.painting) return false;
  const layer = tab.layers.find((one) => one.id === id);
  const target = tab.layers.find((one) => one.id === targetId);
  return !!layer && !!target && !layer.locked && !layer.inheritedLock && !layer.compositeParentId && layer.siblings === target.siblings
    && layerStack(layer.kind) === layerStack(target.kind) && changesStackOrder(tab, layer, target, insertion);
}

type Siblings = (nodes: EditorDescriptor["stack"], tags: LayerTag[], index: number) => void;
function changeSiblings(descriptor: EditorDescriptor, tags: EditorMetadata, id: string | undefined, edit: Siblings) {
  const walk = (nodes: EditorDescriptor["stack"], entries: LayerTag[]): [EditorDescriptor["stack"], LayerTag[]] => {
    const index = id === undefined ? 0 : entries.findIndex((tag) => tag.id === id);
    if (index !== -1) {
      const nextNodes = [...nodes];
      const nextEntries = [...entries];
      edit(nextNodes, nextEntries, index);
      return [nextNodes, nextEntries];
    }
    const nextEntries = [...entries];
    const nextNodes = nodes.map((node, at) => {
      if (node.kind === "layer") return node;
      const [children, childTags] = walk(node.children, entries[at].children!);
      nextEntries[at] = { ...entries[at], children: childTags };
      return { ...node, children };
    });
    return [nextNodes, nextEntries];
  };
  return walk(descriptor.stack, tags.layers);
}

function shiftNodes(nodes: EditorDescriptor["stack"], x: number, y: number): EditorDescriptor["stack"] {
  return nodes.map((node) => node.kind === "stack" ? { ...node, children: shiftNodes(node.children, x, y) } : { ...node, x: node.x + x, y: node.y + y });
}

function validatePng(png: Blob) {
  if (!(png instanceof Blob) || png.type !== "image/png" || !png.size) throw canvasError("canvas_invalid_png");
}

function validateGeometry(x: number, y: number, opacity: number) {
  if (![x, y].every((value) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)
    || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw canvasError("canvas_invalid_layer");
}

export async function mergeCanvas(
  descriptor: EditorDescriptor, tags: EditorMetadata, media: (hash: string) => Promise<Blob>,
  previews?: ReadonlyMap<string, Blob>, area?: CanvasBounds,
): Promise<Blob> {
  const images = new Map<HashRef | Blob, ImageBitmap>();
  const masks = new Map<HashRef | Blob, HTMLCanvasElement>();
  const load = async (nodes: EditorDescriptor["stack"], entries: LayerTag[]) => {
    for (const [i, node] of nodes.entries()) {
      const tag = entries[i];
      if (!node.visible) continue;
      if (node.kind === "stack") { await load(node.children, tag.children!); continue; }
      const ref = previews?.get(tag.id) ?? node.png;
      let image = images.get(ref);
      if (!image) {
        image = await createImageBitmap(ref instanceof Blob ? ref : await media(ref.hash));
        images.set(ref, image);
      }
      if (tag.kind === "mask" && typeof tag.meta?.parentId === "string" && !masks.has(ref)) masks.set(ref, maskCoverage(image));
    }
  };
  try {
    await load(descriptor.stack, tags.layers);
    const context = drawing(area?.width ?? descriptor.width, area?.height ?? descriptor.height);
    renderDocument(context, descriptor, tags, (ref, id, coverage) => {
      const source = previews?.get(id) ?? ref;
      return coverage ? masks.get(source) : images.get(source);
    }, { scale: 1, x: -(area?.x ?? 0), y: -(area?.y ?? 0) });
    return await encodePng(context.canvas);
  } finally {
    images.forEach((bitmap) => bitmap.close());
  }
}

export function createCanvasStore(port: Port = documentApi, merge = mergeCanvas) {
  return create<State>((set, get) => {
    let openSequence = 0;
    let discoverRequest: Promise<ReadonlySet<string>> | null = null;
    let tryOpen: (() => Promise<StoredDocument | CanvasTab>) | null = null;
    let tryName: string | undefined;
    let trySource: string | undefined;
    let tryProject: string | null = null;
    const saves = new Map<string, Promise<boolean>>();
    const encoders = new Map<string, Promise<boolean>>();
    const writes = new Map<string, Promise<unknown>>();

    const update = (key: string, change: Partial<CanvasTab>) => {
      const state = get();
      if (state.tabs[key]) set({ tabs: { ...state.tabs, [key]: { ...state.tabs[key], ...change } } });
    };
    const tabOf = (key: string) => {
      const tab = get().tabs[key];
      if (!tab) throw canvasError("canvas_stale_action");
      return tab;
    };
    const writable = (key: string, stroke?: ReleasedStroke) => {
      const tab = tabOf(key);
      if (tab.transitioning) throw canvasError("canvas_stale_action");
      if (tab.pendingStroke && tab.pendingStroke !== stroke) throw canvasError("canvas_busy");
      return tab;
    };
    const accept = (result: StoredHead, tab: CanvasTab) => {
      if (result.pid !== tab.doc.pid || result.id !== tab.doc.id || result.revision < tab.revision) throw canvasError("canvas_bad_response", "head_identity_or_revision");
      const tabs = { ...get().tabs };
      Object.values(tabs).forEach((other) => {
        if (other.doc.pid === result.pid && other.revision === tab.revision) tabs[other.key] = { ...other, revision: result.revision };
      });
      set({ tabs });
      if (port === documentApi) {
        const projects = useProjects.getState();
        const project = projects.current;
        if (project?.id === result.pid && project.revision === tab.revision) {
          useProjects.setState({ current: { ...project, revision: result.revision } });
        }
      }
    };
    const write = <T,>(pid: string, run: () => Promise<T>): Promise<T> => {
      const previous = writes.get(pid);
      const request = previous ? previous.then(run, run) : run();
      writes.set(pid, request);
      const release = () => { if (writes.get(pid) === request) writes.delete(pid); };
      void request.then(release, release);
      return request;
    };
    const writeAtHead = async (tab: CanvasTab, send: (revision: number) => Promise<StoredHead>) => {
      try {
        return { result: await send(tab.revision), base: tab };
      } catch (error) {
        if (!(error instanceof ArtError) || error.code !== "project_changed") throw error;
        const stored = await port.get(tab.doc.pid, tab.doc.id);
        if (stored.head !== tab.head || stored.revision <= tab.revision) throw error;
        return { result: await send(stored.revision), base: { ...tab, revision: stored.revision } };
      }
    };
    const requireService = async () => {
      const tools = get().tools ?? await get().discover();
      if (!canOpenCanvas(tools)) throw canvasError("canvas_service_unavailable");
    };
    const open = async (run: () => Promise<StoredDocument | CanvasTab>, source?: string, name?: string, pid: string | null = null) => {
      tryOpen = run;
      tryName = name;
      trySource = source;
      tryProject = pid;
      const request = ++openSequence;
      set({ opening: true, openProblem: null, openTarget: source ? { work: source, pid } : null });
      try {
        await requireService();
        if (request !== openSequence) return;
        const result = await run();
        if (request !== openSequence) return;
        const tab = "key" in result ? result : readTab(result, undefined, source, name);
        const state = get();
        const existing = state.tabs[tab.key];
        const doc = (existing ?? tab).doc;
        if (source && (doc.sourceWork !== source || (pid !== null && doc.pid !== pid))) {
          throw canvasError("canvas_bad_response", "source_identity");
        }
        set({
          openTarget: null,
          tabs: existing ? state.tabs : { ...state.tabs, [tab.key]: tab },
          order: existing ? state.order : [...state.order, tab.key], active: tab.key,
        });
      } catch (error) {
        if (request === openSequence) set({ openProblem: problemOf(error) });
      } finally {
        if (request === openSequence) set({ opening: false });
      }
    };
    const fromInput = async (body: Parameters<Port["open"]>[0]) => {
      const { pid, id } = await port.open(body);
      if (body.pid && pid !== body.pid) throw canvasError("canvas_bad_response", "project_identity");
      const existing = get().tabs[tabKey(pid, id)];
      if (existing) return existing;
      const stored = await port.get(pid, id);
      if (stored.pid !== pid || stored.id !== id) throw canvasError("canvas_bad_response", "document_identity");
      return stored;
    };
    const applyEdit = (tab: CanvasTab, descriptor: EditorDescriptor, tags: EditorMetadata, selected: string | null, changesPixels: boolean) => {
      const generation = tab.generation + 1;
      const layers = layersOf(descriptor, tags);
      const resized = tab.doc.width !== descriptor.width || tab.doc.height !== descriptor.height;
      update(tab.key, {
        descriptor, tags, generation, layers, activeLayerId: selected,
        pixelGeneration: changesPixels ? generation : tab.pixelGeneration,
        doc: { ...tab.doc, ...documentLayers(layers), width: descriptor.width, height: descriptor.height, frame: resized ? null : tab.doc.frame },
        selection: resized ? null : tab.selection,
      });
      if (!tab.problem && !tab.pendingStroke) void get().flush(tab.key);
      return generation;
    };
    const readHistory = async (key: string, pending: PendingHistory) => {
      const { doc, incarnation } = tabOf(key);
      const history = await port.get(doc.pid, doc.id, pending.head);
      const tab = tabOf(key);
      if (tab.incarnation !== incarnation || tab.pendingHistory !== pending) throw canvasError("canvas_stale_action");
      const hashes = new Map<Blob, HashRef>();
      const reconcile = (draft: EditorDescriptor["stack"], saved: StoredDocument["document"]["stack"]) => {
        if (draft.length !== saved.length) throw canvasError("canvas_bad_response", "stack_length");
        draft.forEach((node, i) => {
          const stored = saved[i];
          if (node.kind === "stack" && stored.kind === "stack") reconcile(node.children, stored.children);
          else if (node.kind === "layer" && stored.kind === "layer") {
            if (node.png instanceof Blob) {
              hashes.set(node.png, stored.png);
              tab.acknowledgedMedia.set(stored.png, new WeakRef(node.png));
            }
          } else throw canvasError("canvas_bad_response", "stack_node_kind");
        });
      };
      reconcile(pending.descriptor.stack, history.document.stack);
      const replace = (nodes: EditorDescriptor["stack"]): EditorDescriptor["stack"] => nodes.map((node) => node.kind === "stack"
        ? { ...node, children: replace(node.children) }
        : { ...node, png: node.png instanceof Blob ? hashes.get(node.png) ?? node.png : node.png });
      const descriptor = { ...tab.descriptor, merged: history.document.merged, stack: replace(tab.descriptor.stack) };
      const layers = layersOf(descriptor, tab.tags);
      update(key, { descriptor, layers, doc: { ...tab.doc, ...documentLayers(layers) }, persistedDescriptor: history.document,
        pendingHistory: null, history: { steps: history.steps, points: history.points } });
    };
    const save = async (key: string, retry: boolean) => {
      const start = tabOf(key);
      if (start.problem && (conflict(start.problem.code) || !retry)) return false;
      if (start.generation === start.saved && !start.pendingHistory) return true;
      update(key, { saving: true, problem: null });
      try {
        let tab = tabOf(key);
        if (tab.pendingHistory) await readHistory(key, tab.pendingHistory);
        while ((tab = tabOf(key)).generation !== tab.saved) {
          const snapshot = tab;
          const descriptor = snapshot.descriptor;
          const uploads = new Map<Blob, Promise<MediaRef>>();
          const upload = (ref: HashRef | Blob): Promise<MediaRef> => {
            if (!(ref instanceof Blob)) return Promise.resolve(ref);
            const kept = uploads.get(ref);
            if (kept) return kept;
            const sent = port.upload(ref);
            uploads.set(ref, sent);
            return sent;
          };
          const tree = async (nodes: EditorDescriptor["stack"]): Promise<CanvasNode<MediaRef>[]> =>
            Promise.all(nodes.map(async (node) => node.kind === "stack"
              ? { ...node, children: await tree(node.children) }
              : { ...node, png: await upload(node.png) }));
          const merged = snapshot.pixelGeneration > snapshot.saved
            ? await merge(descriptor, snapshot.tags, (hash) => port.media(snapshot.doc.pid, snapshot.doc.id, hash))
            : descriptor.merged;
          const body = {
            ...descriptor, stack: await tree(descriptor.stack), merged: await upload(merged),
            edit_metadata: { ...descriptor.edit_metadata, [metadataKey]: snapshot.tags },
          };
          const pending = await write(snapshot.doc.pid, async () => {
            const live = tabOf(key);
            if (live.incarnation !== snapshot.incarnation || live.head !== snapshot.head) throw canvasError("canvas_stale_action");
            const { result, base } = await writeAtHead(live, (revision) => port.save(live.doc.pid, live.doc.id, {
              baseStep: live.head, document: body, reason: "edit",
            }, revision));
            accept(result, base);
            const saved = { head: result.head, descriptor };
            update(key, { head: result.head, revision: result.revision, saved: snapshot.generation, pendingHistory: saved,
              lastEdit: snapshot.generation === snapshot.saved + 1 ? { generation: snapshot.generation, parent: live.head } : null });
            return saved;
          });
          await readHistory(key, pending);
        }
        return true;
      } catch (error) {
        update(key, { problem: problemOf(error) });
        return false;
      } finally {
        update(key, { saving: false });
      }
    };
    const checkout = async (key: string, pick: (tab: CanvasTab) => string) => {
      const tab = writable(key);
      if (tab.painting) throw canvasError("canvas_busy");
      update(key, { transitioning: true });
      try {
        if (!await get().flush(key)) throw canvasError("canvas_unsaved");
        const step = pick(tabOf(key));
        if (step === tabOf(key).head && !tabOf(key).pendingHistory) return;
        await write(tab.doc.pid, async () => {
          const live = tabOf(key);
          const { pid, id } = live.doc;
          const { result: restored, base } = await writeAtHead(live, (revision) => port.checkout(pid, id, step, revision));
          accept(restored, base);
          update(key, { head: restored.head, revision: restored.revision, problem: { code: "canvas_unconfirmed_save", detail: restored.head } });
          const stored = await port.get(pid, id, restored.head);
          if (stored.head !== restored.head) throw canvasError("document_superseded");
          const next = readTab(stored, live);
          set({ tabs: { ...get().tabs, [key]: next } });
        });
      } catch (error) {
        const before = tabOf(key).problem;
        if (before?.code !== "canvas_unconfirmed_save" && error instanceof ArtError && conflict(error.code)) {
          update(key, { problem: problemOf(error) });
        }
        throw error;
      } finally {
        update(key, { transitioning: false });
      }
    };
    const finishStroke = (key: string, stroke: ReleasedStroke, retry: boolean): Promise<boolean> => {
      const inFlight = encoders.get(key);
      if (inFlight) return inFlight;
      if (tabOf(key).strokeProblem && !retry) return Promise.resolve(false);
      const encode = async () => {
        try {
          const png = await encodePng(stroke.raster);
          const live = tabOf(key);
          if (live.pendingStroke !== stroke || live.generation !== stroke.generation) throw canvasError("canvas_stale_action");
          if (stroke.id) actions.patchLayer(key, stroke.id, { png }, stroke);
          else actions.addLayer(key, { name: stroke.name, kind: "stroke", png }, { above: stroke.above }, stroke);
          update(key, { pendingStroke: null, strokeProblem: null, notice: null });
          return true;
        } catch (error) {
          update(key, { strokeProblem: problemOf(error) });
          return false;
        } finally {
          encoders.delete(key);
          update(key, { painting: false });
        }
      };
      const attempt = Promise.resolve().then(encode);
      encoders.set(key, attempt);
      if (!tabOf(key).painting) update(key, { painting: true });
      return attempt;
    };
    const actions = {
      tabs: {}, order: [], active: null, openTarget: null, tools: null, discoveryProblem: null, openProblem: null, discovering: false, opening: false,
      discover: () => {
        if (discoverRequest) return discoverRequest;
        set({ discovering: true });
        discoverRequest = port.discover().then((tools) => {
          set({ tools, discoveryProblem: canOpenCanvas(tools) ? null : problemOf(canvasError("canvas_service_unavailable")) });
          return tools;
        }, (error: unknown) => {
          set({ tools: null, discoveryProblem: problemOf(error) });
          throw error;
        }).finally(() => { discoverRequest = null; set({ discovering: false }); });
        return discoverRequest;
      },
      openWork: (work, pid) => open(async () => {
        const existing = Object.values(get().tabs).find((tab) => tab.doc.sourceWork === work && (pid === null || tab.doc.pid === pid));
        return existing ?? fromInput({ pid: pid ?? undefined, workId: work });
      }, work, undefined, pid),
      openOra: (file, pid, name) => {
        let imported: Promise<StoredHead> | undefined;
        const readOra = () => new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(reader.error ?? canvasError("canvas_operation_failed"));
          reader.onload = () => {
            const result = reader.result;
            if (typeof result !== "string" || !result.includes(",")) reject(canvasError("canvas_bad_response", "ora_base64"));
            else resolve(result.slice(result.indexOf(",") + 1));
          };
          reader.readAsDataURL(file);
        });
        return open(async () => {
          imported ??= readOra().then((oraBase64) => port.open({ pid: pid ?? undefined, oraBase64 })).catch((error: unknown) => {
            imported = undefined;
            throw error;
          });
          const { pid: importedPid, id } = await imported;
          return get().tabs[tabKey(importedPid, id)] ?? port.get(importedPid, id);
        }, undefined, name);
      },
      openProject: (pid, id) => open(async () => get().tabs[tabKey(pid, id)] ?? port.get(pid, id)),
      retryOpen: () => {
        if (tryOpen && get().openProblem) void open(tryOpen, trySource, tryName, tryProject);
      },
      report: (key, error) => update(key, { notice: problemOf(error) }),
      clearNotice: (key) => update(key, { notice: null }),
      focus: (key) => {
        if (!get().tabs[key]) return;
        openSequence++;
        set({ active: key, opening: false, openProblem: null, openTarget: null });
      },
      deactivate: () => {
        const state = get();
        if (state.active === null && !state.opening && !state.openProblem) return;
        openSequence++;
        set({ active: null, opening: false, openProblem: null, openTarget: null });
      },
      close: async (key, discard = false) => {
        const tab = tabOf(key);
        if (tab.busy || tab.painting || tab.transitioning) return;
        if (discard && (saves.has(key) || (!tab.problem && !tab.strokeProblem))) return;
        if (get().active === key) { openSequence++; set({ opening: false }); }
        update(key, { transitioning: true });
        try {
          if (!discard && !await get().flush(key)) return;
          const state = get();
          const tabs = { ...state.tabs };
          delete tabs[key];
          const order = state.order.filter((one) => one !== key);
          set({ tabs, order, active: state.active !== key ? state.active : order[Math.min(state.order.indexOf(key), order.length - 1)] ?? null });
        } finally {
          update(key, { transitioning: false });
        }
      },
      reloadConflict: async (key) => {
        const tab = writable(key);
        if (!isCanvasConflict(tab) || tab.busy || tab.painting) throw canvasError("canvas_stale_action");
        update(key, { transitioning: true });
        try {
          const stored = await port.get(tab.doc.pid, tab.doc.id);
          const next = readTab(stored, tab);
          set({ tabs: { ...get().tabs, [key]: next } });
        } finally {
          update(key, { transitioning: false });
        }
      },
      changeView: (key, change) => {
        const tab = get().tabs[key];
        const activeLayerId = change.activeLayerId === undefined ? tab?.activeLayerId : change.activeLayerId;
        if (change.selection && change.selection !== tab?.selection &&
          tab?.doc.inputs?.some((input) => input.id === activeLayerId && input.kind === "regionInput")) {
          update(key, { ...change, activeLayerId: null });
        } else update(key, change);
      },
      releaseStroke: (key, incarnation, stroke) => {
        const tab = get().tabs[key];
        if (!tab || tab.incarnation !== incarnation || tab.pendingStroke) return;
        update(key, { painting: true, pendingStroke: stroke });
        void get().flush(key);
      },
      frame: (key, frame) => {
        const tab = tabOf(key);
        update(key, { doc: { ...tab.doc, frame } });
      },
      preview: (key, id, png) => {
        const tab = tabOf(key);
        if (locate(tab, id).node.kind !== "layer") throw canvasError("canvas_invalid_layer", id);
        const previews = new Map(tab.previews);
        if (png) { validatePng(png); previews.set(id, png); }
        else previews.delete(id);
        update(key, { previews });
      },
      layerPixels: async (key, id) => {
        const tab = tabOf(key);
        const layer = locate(tab, id);
        if (layer.node.kind !== "layer") throw canvasError("canvas_invalid_layer", id);
        return layer.node.png instanceof Blob ? layer.node.png : port.media(tab.doc.pid, tab.doc.id, layer.node.png.hash);
      },
      readRestoreSource: async (key, incarnation, step, id) => {
        const start = tabOf(key);
        const { pid, id: documentId } = start.doc;
        if (start.incarnation !== incarnation || start.transitioning
          || ![...start.history.steps, ...start.history.points].some((one) => one.id === step)) {
          throw canvasError("canvas_stale_action", step);
        }
        const destination = locate(start, id);
        if (destination.kind !== "raster" || destination.node.kind !== "layer" || !destination.editable) {
          throw canvasError("canvas_invalid_layer", id);
        }
        persistedRaster(start.persistedDescriptor, id);
        const checkCurrent = () => {
          const live = tabOf(key);
          const layer = live.layers.find((one) => one.id === id);
          if (live.incarnation !== incarnation || live.doc.pid !== pid || live.doc.id !== documentId
            || live.head !== start.head || live.revision !== start.revision || live.generation !== start.generation || live.transitioning
            || ![...live.history.steps, ...live.history.points].some((one) => one.id === step)
            || layer?.node !== destination.node || layer.kind !== "raster" || !layer.editable) {
            throw canvasError("canvas_stale_action");
          }
        };
        const historical = await port.get(pid, documentId, step);
        checkCurrent();
        if (historical.pid !== pid || historical.id !== documentId || historical.active !== step) {
          throw canvasError("canvas_bad_response", "document");
        }
        if (historical.head !== start.head || historical.revision !== start.revision) {
          throw canvasError("canvas_stale_action");
        }
        const source = persistedRaster(historical.document, id);
        const png = await port.media(pid, documentId, source.hash);
        checkCurrent();
        return { ...source, png, step };
      },
      compositePixels: async (key, omitTop) => {
        const start = writable(key);
        if (get().active !== key) throw canvasError("canvas_stale_action");
        if (start.painting) throw canvasError("canvas_busy");
        let descriptor = start.descriptor;
        let tags = start.tags;
        if (omitTop) {
          const omitted = start.layers.find(layer => layer.id === omitTop);
          const movable = omitted?.editable && (omitted.kind === "text" ||
            (omitted.kind === "raster" && typeof omitted.meta.shape === "string"));
          if (start.tags.layers[0]?.id !== omitTop && !movable)
            throw canvasError("canvas_stale_action");
          // The transient editor / Move preview replaces only its own raster, even inside a group.
          const [stack, layers] = changeSiblings(descriptor, tags, omitTop, (nodes, entries, at) => {
            nodes.splice(at, 1);
            entries.splice(at, 1);
          });
          descriptor = { ...descriptor, stack };
          tags = { ...tags, layers };
        }
        const png = await merge(descriptor, tags,
          (hash) => port.media(start.doc.pid, start.doc.id, hash), start.previews);
        const current = tabOf(key);
        if (get().active !== key || start.incarnation !== current.incarnation || start.generation !== current.generation ||
          current.transitioning || current.painting || current.pendingStroke || start.previews !== current.previews) {
          throw canvasError("canvas_stale_action");
        }
        validatePng(png);
        return png;
      },
      addCutout: (key, cut) => {
        const tab = writable(key);
        if (tab.generation !== cut.generation || tab.selection !== cut.selection || tab.painting || tab.previews.size) {
          throw canvasError("canvas_stale_action");
        }
        validatePng(cut.png);
        if (cut.backing) validatePng(cut.backing);
        else if (cut.fill) throw canvasError("canvas_mask_bounds");
        const id = crypto.randomUUID();
        const { x, y } = cut.selection.bounds;
        const dest = cut.destination ?? cut.selection.bounds;
        validateGeometry(x, y, 1);
        validateGeometry(dest.x, dest.y, 1);
        if (![dest.width, dest.height].every(v => Number.isSafeInteger(v) && v > 0)
            || dest.x < 0 || dest.y < 0 || dest.x + dest.width > tab.doc.width || dest.y + dest.height > tab.doc.height) {
          throw canvasError("canvas_mask_bounds");
        }
        // A single history step. The mask knocks out the composite, not the source pixels of each layer.
        const style = { kind: "layer" as const, x, y, opacity: 1, visible: true };
        const stack = [
          { ...style, x: dest.x, y: dest.y, name: cut.name, op: ordinaryBlend, png: cut.png },
          ...(cut.backing ? [{ ...style, name: cut.backingName, op: cut.fill ? ordinaryBlend : "svg:dst-out", png: cut.backing }] : []),
          ...tab.descriptor.stack,
        ];
        const layers: LayerTag[] = [
          { id, kind: "raster", locked: false },
          ...(cut.backing ? [{ id: crypto.randomUUID(), kind: cut.fill ? "raster" as const : "mask" as const, locked: false }] : []),
          ...tab.tags.layers,
        ];
        applyEdit(tab, { ...tab.descriptor, stack }, { ...tab.tags, layers }, id, true);
        return id;
      },
      addLayer: (key, draft, placement = {}, stroke?: ReleasedStroke) => {
        const tab = writable(key, stroke);
        const { resize, hideOnAccept } = placement;
        const parentId = draft.parentId ?? draft.meta?.parentId;
        if (parentId !== undefined && typeof parentId !== "string") throw canvasError("canvas_invalid_layer");
        const parent = parentId === undefined ? undefined : locate(tab, parentId);
        const above = placement.above === undefined ? parent : locate(tab, placement.above);
        if ((parent && above?.siblings !== parent.siblings) || above?.inheritedLock || above?.compositeParentId || (hideOnAccept && !above)
          || ((draft.kind === "filter" || draft.kind === "mask") && parent?.node.kind === "stack")
          || (draft.kind === "filter" && !parent)) throw canvasError("canvas_invalid_layer");
        validatePng(draft.png);
        const { x = 0, y = 0, opacity = 1, visible = true } = draft;
        const input = isInput(draft.kind);
        const meta = { ...draft.meta, ...(parentId === undefined ? {} : { parentId }), ...(input ? { enabled: visible } : {}) };
        if (input && !validInput(draft.kind, meta)) throw canvasError("canvas_invalid_layer");
        validateGeometry(x, y, opacity);
        if (resize && (![resize.width, resize.height].every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 32768)
          || !Number.isSafeInteger(resize.offsetX) || !Number.isSafeInteger(resize.offsetY)
          || tab.layers.some((layer) => layer.node.kind === "layer" &&
            [layer.x + resize.offsetX, layer.y + resize.offsetY].some((n) => n < -2147483648 || n > 2147483647)))) {
          throw canvasError("canvas_invalid_resize");
        }
        const id = crypto.randomUUID();
        const descriptor = resize ? { ...tab.descriptor, width: resize.width, height: resize.height,
          stack: shiftNodes(tab.descriptor.stack, resize.offsetX, resize.offsetY) } : tab.descriptor;
        const [stack, layers] = changeSiblings(descriptor, tab.tags, above?.id, (nodes, entries, index) => {
          if (hideOnAccept) {
            if (isInput(entries[index].kind)) throw canvasError("canvas_invalid_layer");
            nodes[index] = { ...nodes[index], visible: false };
          }
          // ORA readers that ignore editor metadata must never composite input media.
          nodes.splice(index, 0, { kind: "layer", name: draft.name, x, y, opacity, visible: !input && visible, op: ordinaryBlend, png: draft.png });
          entries.splice(index, 0, { id, kind: draft.kind, locked: false, meta });
        });
        const workIds = draft.workId && !descriptor.work_ids.includes(draft.workId) ? [...descriptor.work_ids, draft.workId] : descriptor.work_ids;
        const generation = applyEdit(tab, { ...descriptor, stack, work_ids: workIds }, { ...tab.tags, layers }, id, !input || !!resize || !!hideOnAccept);
        return { id, generation };
      },
      addCompositeResult: (key, draft, knockoutPng, resize) => {
        const tab = writable(key);
        const descriptor = tab.descriptor;
        if (get().active !== key || tab.incarnation !== draft.incarnation || tab.generation !== draft.generation
          || descriptor.width !== draft.width || descriptor.height !== draft.height) {
          throw canvasError("canvas_stale_action");
        }
        if (tab.painting) throw canvasError("canvas_busy");
        if (tab.problem || tab.generation !== tab.saved || tab.pendingHistory || tab.saving) {
          throw canvasError("canvas_unsaved");
        }
        validatePng(draft.png);
        validatePng(knockoutPng);
        if (resize && (
          ![resize.width, resize.height].every((value) => Number.isSafeInteger(value) && value >= 1 && value <= 32768)
          || ![resize.offsetX, resize.offsetY].every((value) => Number.isSafeInteger(value) && value >= 0)
          || resize.offsetX + descriptor.width > resize.width || resize.offsetY + descriptor.height > resize.height
          || (resize.width === descriptor.width && resize.height === descriptor.height)
          || tab.layers.some((layer) => layer.kind !== "group" &&
            [layer.x + resize.offsetX, layer.y + resize.offsetY].some((value) => value > 2147483647))
        )) {
          throw canvasError("canvas_invalid_resize");
        }
        if (draft.selection && (resize || draft.selection !== tab.selection || tab.previews.size)) {
          throw canvasError("canvas_stale_action");
        }
        const { x, y } = draft.selection?.bounds ?? { x: 0, y: 0 };
        validateGeometry(x, y, 1);
        const bounds = resize ? { width: resize.width, height: resize.height } : descriptor;
        const backdrop = resize ? shiftNodes(descriptor.stack, resize.offsetX, resize.offsetY) : descriptor.stack;

        const id = crypto.randomUUID();
        const { name, visible = true, workId } = draft;
        const style = { opacity: 1, op: ordinaryBlend };
        // ORA stacks are top-first. The pass-through group clears the old backdrop before drawing the full result.
        const group: CanvasNode<HashRef | Blob> = {
          ...style, kind: "stack", name, visible, isolated: false, children: [
            { ...style, kind: "layer", name, visible: true, x, y, png: draft.png },
            { ...style, kind: "layer", name: draft.knockoutName, visible: true, x, y, op: "svg:dst-out", png: knockoutPng },
          ],
        };
        const tag: LayerTag = {
          id, kind: "group", locked: false, meta: { ...draft.meta, compositeResult: true }, children: [
            { id: crypto.randomUUID(), kind: "region", locked: false },
            { id: crypto.randomUUID(), kind: "mask", locked: true },
          ],
        };
        const workIds = workId && !descriptor.work_ids.includes(workId) ? [...descriptor.work_ids, workId] : descriptor.work_ids;
        const generation = applyEdit(tab, { ...descriptor, width: bounds.width, height: bounds.height, stack: [group, ...backdrop], work_ids: workIds },
          { ...tab.tags, layers: [tag, ...tab.tags.layers] }, id, true);
        return { id, generation };
      },
      patchLayer: (key, id, patch, stroke?: ReleasedStroke) => {
        const tab = writable(key, stroke);
        const layer = locate(tab, id);
        const { locked, png, meta, x, y, visible, ...style } = patch;
        const input = isInput(layer.kind);
        const nextMeta = meta || (input && visible !== undefined)
          ? { ...layer.meta, ...meta, ...(input && visible !== undefined ? { enabled: visible } : {}) } : undefined;
        const replacesRaster = png !== undefined || x !== undefined || y !== undefined;
        const adjustsHiddenFilter = replacesRaster && !layer.visible && !layer.locked && !layer.inheritedLock
          && isAttachedFilter(layer) && typeof layer.meta.parentId === "string" && meta?.parentId === undefined
          && tab.layers.some((parent) => parent.id === layer.meta.parentId && parent.siblings === layer.siblings && parent.editable);
        const altersPixels = replacesRaster || style.opacity !== undefined
          || visible !== undefined || style.op !== undefined || meta?.parentId !== undefined;
        if (((layer.locked || layer.inheritedLock) && (meta !== undefined || style.name !== undefined || style.opacity !== undefined || style.op !== undefined))
          || (isAttachedFilter({ kind: layer.kind, meta: nextMeta ?? layer.meta }) && (style.opacity !== undefined || style.op !== undefined))
          || (layer.inheritedLock && (locked !== undefined || visible !== undefined))
          || (layer.compositeParentId && (visible !== undefined || style.opacity !== undefined || style.op !== undefined
            || meta?.parentId !== undefined || (layer.kind === "mask" && locked !== undefined)))
          || (layer.kind === "group" && layer.meta.compositeResult === true && style.op !== undefined)
          || (layer.kind === "group" && meta && "compositeResult" in meta && meta.compositeResult !== layer.meta.compositeResult)
          || (layer.node.kind === "stack" && replacesRaster)
          || (input && !validInput(layer.kind, nextMeta ?? layer.meta))
          || (replacesRaster && !layer.editable && !adjustsHiddenFilter)) throw canvasError("canvas_invalid_layer", id);
        if (meta?.parentId !== undefined) {
          if (typeof meta.parentId !== "string" || meta.parentId === id || locate(tab, meta.parentId).siblings !== layer.siblings) {
            throw canvasError("canvas_invalid_layer", id);
          }
        }
        if (png) validatePng(png);
        validateGeometry(x ?? layer.x, y ?? layer.y, style.opacity ?? layer.opacity);
        const [stack, layers] = changeSiblings(tab.descriptor, tab.tags, id, (nodes, entries, at) => {
          const node = nodes[at];
          const nextStyle = { ...style, visible: input ? false : visible ?? node.visible };
          nodes[at] = node.kind === "layer" ? { ...node, ...nextStyle, x: x ?? node.x, y: y ?? node.y, png: png ?? node.png } : { ...node, ...nextStyle };
          entries[at] = { ...entries[at], locked: locked ?? entries[at].locked, meta: nextMeta ?? entries[at].meta };
        });
        return applyEdit(tab, { ...tab.descriptor, stack }, { ...tab.tags, layers }, tab.activeLayerId, !input && altersPixels);
      },
      moveLayer: (key, id, targetId, insertion) => {
        const tab = writable(key);
        const layer = locate(tab, id);
        const target = locate(tab, targetId);
        if (layer.siblings !== target.siblings || layer.locked || layer.inheritedLock || layer.compositeParentId
          || layerStack(layer.kind) !== layerStack(target.kind)) {
          throw canvasError("canvas_invalid_layer", id);
        }
        if (id === targetId || !changesStackOrder(tab, layer, target, insertion)) return;
        const to = layerInsertionIndex(layer.siblings, id, targetId, insertion);
        const [stack, layers] = changeSiblings(tab.descriptor, tab.tags, id, (nodes, entries, at) => {
          const [node] = nodes.splice(at, 1);
          const [entry] = entries.splice(at, 1);
          nodes.splice(to, 0, node);
          entries.splice(to, 0, entry);
        });
        applyEdit(tab, { ...tab.descriptor, stack }, { ...tab.tags, layers }, tab.activeLayerId, !isInput(layer.kind));
      },
      ungroupLayer: (key, id) => {
        const tab = writable(key);
        const layer = locate(tab, id);
        const { node } = layer;
        if (node.kind !== "stack" || node.children.length === 0 || !layer.rendered || node.isolated
          || node.op !== ordinaryBlend || node.opacity !== 1 || layer.locked || layer.inheritedLock
          || Object.keys(layer.meta).length !== 0) {
          throw canvasError("canvas_invalid_layer", id);
        }
        const position = tab.layers.indexOf(layer);
        let depth = layer.depth;
        for (let index = position - 1; index >= 0 && depth > 0; index--) {
          const ancestor = tab.layers[index];
          if (ancestor.depth !== depth - 1) continue;
          if (ancestor.meta.compositeResult === true) throw canvasError("canvas_invalid_layer", id);
          depth = ancestor.depth;
        }
        for (let index = position + 1; index < tab.layers.length && tab.layers[index].depth > layer.depth; index++) {
          const child = tab.layers[index];
          if (child.locked || child.compositeParentId || child.meta.compositeResult === true) {
            throw canvasError("canvas_invalid_layer", id);
          }
        }
        let selected = tab.activeLayerId;
        const [stack, layers] = changeSiblings(tab.descriptor, tab.tags, id, (nodes, entries, at) => {
          const children = entries[at].children!;
          const childIds = new Set(children.map((child) => child.id));
          if (tab.layers.some((other) => {
            const parent = other.meta.parentId;
            if (typeof parent !== "string") return false;
            // Joining sibling lists must not activate a previously out-of-scope attachment.
            return parent === id || (childIds.has(other.id) && layer.siblings.includes(parent))
              || (other.siblings === layer.siblings && childIds.has(parent));
          })) throw canvasError("canvas_invalid_layer", id);
          nodes.splice(at, 1, ...node.children);
          entries.splice(at, 1, ...children);
          if (selected === id) selected = children[0].id;
        });
        applyEdit(tab, { ...tab.descriptor, stack }, { ...tab.tags, layers }, selected, false);
      },
      deleteLayer: (key, id) => {
        const tab = writable(key);
        const layer = locate(tab, id);
        const doomed = deletionSet(tab, layer);
        if (!doomed || tab.busy || tab.painting) throw canvasError("canvas_invalid_layer", id);
        const position = tab.layers.indexOf(layer);
        const remaining = tab.layers.filter((other) => !doomed.has(other.id));
        let selected = tab.activeLayerId;
        if (selected === null || doomed.has(selected)) {
          const sibling = tab.layers.slice(position + 1).find((other) => !doomed.has(other.id) && other.depth === layer.depth)
            ?? tab.layers.slice(0, position).reverse().find((other) => !doomed.has(other.id) && other.depth === layer.depth)
            ?? remaining[0];
          selected = sibling ? sibling.id : null;
        }
        const [stack, layers] = changeSiblings(tab.descriptor, tab.tags, id, (nodes, entries, at) => {
          nodes.splice(at, 1);
          entries.splice(at, 1);
        });
        applyEdit(tab, { ...tab.descriptor, stack }, { ...tab.tags, layers }, selected, true);
      },
      flush: async (key, retry = false) => {
        for (;;) {
          const { pendingStroke } = tabOf(key);
          if (pendingStroke && !await finishStroke(key, pendingStroke, retry)) return false;
          let request = saves.get(key);
          if (!request) {
            request = Promise.resolve().then(() => save(key, retry)).finally(() => { saves.delete(key); });
            saves.set(key, request);
          }
          if (!await request) return false;
          const live = tabOf(key);
          if (!live.pendingStroke && live.generation === live.saved && !live.pendingHistory) return true;
        }
      },
      checkout: (key, step) => checkout(key, (tab) => {
        if (![...tab.history.steps, ...tab.history.points].some((one) => one.id === step)) throw canvasError("canvas_stale_action", step);
        return step;
      }),
      undoEdit: (key, generation) => checkout(key, (tab) => {
        if (tab.generation !== generation || tab.lastEdit?.generation !== generation) throw canvasError("canvas_stale_action");
        return tab.lastEdit.parent;
      }),
      exportOra: async (key, path) => {
        if (!get().tools?.has("document_export")) throw canvasError("canvas_service_unavailable");
        const start = tabOf(key);
        if (start.transitioning || (start.painting && !start.pendingStroke)) throw canvasError("canvas_busy");
        if (!await get().flush(key)) throw canvasError("canvas_unsaved");
        const tab = tabOf(key);
        if (tab.painting || tab.transitioning || tab.pendingStroke || tab.generation !== tab.saved) throw canvasError("canvas_busy");
        await port.exportOra(tab.doc.pid, tab.doc.id, path, tab.head);
      },
    } satisfies State;
    return actions;
  });
}

export const useCanvas = createCanvasStore();
useProjects.subscribe((next, previous) => {
  if (next.current?.id !== previous.current?.id) useCanvas.getState().deactivate();
});

export const canvasOpenAvailable = () => canOpenCanvas(useCanvas.getState().tools);
export function useCanvasAvailability(enabled = true): boolean {
  const available = useCanvas((state) => canOpenCanvas(state.tools));
  useEffect(() => {
    const store = useCanvas.getState();
    if (enabled && !store.tools && !store.discoveryProblem) void store.discover().catch(() => useCanvas.getState().discoveryProblem);
  }, [enabled]);
  return enabled && available;
}

export function openCanvasWork(workId: string): void {
  if (!canvasOpenAvailable()) return;
  useProjects.getState().set({ page: false });
  useStore.getState().setSection("create");
  void useCanvas.getState().openWork(workId, currentProjectId());
}

export function openProjectCanvas(pid: string, id: string): void {
  if (!canvasOpenAvailable()) return;
  useProjects.getState().set({ page: false });
  useStore.getState().setSection("create");
  void useCanvas.getState().openProject(pid, id);
}
