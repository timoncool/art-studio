import type { GeneratedSource } from "./generatedLayer";

export type Point = { x: number; y: number };
export type CanvasBounds = Point & { width: number; height: number };
export type CanvasSelection = { mask: Blob; bounds: CanvasBounds; areas: number };
export type BrushSettings = { size: number; hardness: number; opacity: number; foreground: string; background: string };
type PictureLayerKind = "raster" | "edit" | "stroke" | "mask" | "region" | "text" | "filter" | "group";
export type CanvasInputKind = "regionInput" | "control";
export type CanvasLayerKind = PictureLayerKind | CanvasInputKind;
export type CanvasLayerView<Kind extends CanvasLayerKind = PictureLayerKind> = Point & {
  id: string; name: string; kind: Kind; opacity: number; visible: boolean; locked: boolean;
  meta: Readonly<Record<string, unknown>>;
};
export type CanvasInputView = { inputVisible?: boolean } & (
  | (CanvasLayerView<"regionInput"> & { meta: Readonly<{ prompt: string; width: number; height: number; enabled: boolean }> })
  | CanvasLayerView<"control">
);
export type CanvasDoc = {
  pid: string; id: string; name: string; sourceWork: string | null; width: number; height: number;
  frame: CanvasBounds | null; layers: ReadonlyArray<CanvasLayerView>;
  inputs?: ReadonlyArray<CanvasInputView>;
};
export type NewCanvasLayer = {
  name: string; kind: Exclude<CanvasLayerKind, "group">; png: Blob; x?: number; y?: number; opacity?: number;
  visible?: boolean; meta?: Record<string, unknown>; workId?: string; parentId?: string;
};
export type LayerPlacement = { above?: string; hideOnAccept?: boolean; resize?: { width: number; height: number; offsetX: number; offsetY: number } };
export type LayerPatch = {
  name?: string; x?: number; y?: number; opacity?: number; visible?: boolean; meta?: Record<string, unknown>; png?: Blob;
};
export type CompositeStamp = Readonly<{ incarnation: string; generation: number; width: number; height: number }>;
type CompositeLayerInput = Readonly<{
  id: string; kind: CanvasLayerKind; depth: number; visible: boolean; opacity: number; op: string; attachedTo?: string;
} & ({ mediaSha256: string; x: number; y: number } | { isolated: boolean })>;
export type CompositeSourceHead = Readonly<{
  pid: string; docId: string; head: string; width: number; height: number;
  layerIds: readonly string[]; layers: readonly CompositeLayerInput[]; compositeSha256: string;
}>;
export type CompositeCapture = {
  png: Blob; stamp: CompositeStamp; sourceHead: CompositeSourceHead; checkCurrent(): void;
};
type CompositeResult = {
  name: string; png: Blob; workId?: string; visible?: boolean;
  meta?: Record<string, unknown> & { generatedSource?: GeneratedSource };
};
export type CanvasHost = {
  doc: CanvasDoc; viewport: HTMLElement; selection: CanvasSelection | null; tool: string; settings: BrushSettings;
  activeLayerId: string | null; temporaryPan: boolean; tools: ReadonlySet<string>;
  layerPixels(id: string): Promise<Blob>;
  readCompositeStamp(): CompositeStamp | null;
  captureComposite(): Promise<CompositeCapture>;
  acceptComposite(stamp: CompositeStamp, draft: CompositeResult, signal?: AbortSignal, options?: Pick<LayerPlacement, "resize">): Promise<string>;
  setLayerPreview(id: string, png: Blob | null): void;
  setTool(id: string): void;
  setBrush(patch: Partial<BrushSettings>): void;
  setTemporaryPan(on: boolean): void;
  setSelection(value: CanvasSelection | null): void;
  fit(): void;
  actual(): void;
  toDocument(clientX: number, clientY: number): Point;
  toViewport(point: Point): Point;
  sample(point: Point): Promise<string>;
  addLayer(draft: NewCanvasLayer, placement?: LayerPlacement): Promise<string>;
  patchLayer(id: string, patch: LayerPatch): Promise<void>;
  undoLastEdit(): Promise<void>;
  setBusy(active: boolean): void;
  setFrame(bounds: CanvasBounds | null): void;
};
export type CanvasAddonProps = {
  host: CanvasHost;
  slots: { rail: HTMLElement; options: HTMLElement; viewport: HTMLElement; properties: HTMLElement; results: HTMLElement; finishing: HTMLElement };
};

export type HashRef = { hash: string };
export type MediaRef = HashRef | { input_id: string };
type Style = { name: string; opacity: number; visible: boolean; op: string };
export type CanvasNode<Media = HashRef> =
  | (Style & Point & { kind: "layer"; png: Media })
  | (Style & { kind: "stack"; isolated: boolean; children: CanvasNode<Media>[] });
export type Descriptor<Media = HashRef> = {
  width: number; height: number; resolution?: [number, number] | null; merged: Media;
  stack: CanvasNode<Media>[]; work_ids: string[]; edit_metadata?: Record<string, unknown> | null;
};
export type StoredHead = { pid: string; id: string; head: string; revision: number };
export type HistoryStep = {
  id: string; parent: string | null; timestamp: number; reason: string; thumbnail?: HashRef | null;
  name?: "clear" | "discard";
};
export type StoredDocument = StoredHead & { active: string; steps: HistoryStep[]; points: HistoryStep[]; document: Descriptor };
export type LayerTag = {
  id: string; kind: CanvasLayerKind; locked: boolean; meta?: Record<string, unknown>; children?: LayerTag[];
};
export type EditorMetadata = {
  version: 1; source_work?: string; layers: LayerTag[];
};
export type EditorDescriptor = Descriptor<HashRef | Blob> & { merged: HashRef };
export type CanvasLayer = CanvasLayerView<CanvasLayerKind> & {
  node: CanvasNode<HashRef | Blob>; siblings: string[]; depth: number; editable: boolean; inheritedLock: boolean; rendered: boolean;
  inputVisible?: boolean;
};
