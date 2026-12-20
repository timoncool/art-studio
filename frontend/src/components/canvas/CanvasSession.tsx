import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Download, FolderOpen, Loader2, PanelRight, Scan, Undo2, X } from "lucide-react";
import { LayerOpacity } from "./LayerControls";
import { named } from "../../lib/a11y";
import { useCommands } from "../../lib/commands";
import { isPaletteOpen, isRecording, pressed, useKeymap, withKey } from "../../lib/keyStore";
import { modalOpen } from "../../lib/modal";
import { typingIn } from "../../lib/shortcuts";
import { Tip } from "../Hint";
import { useCreate, type TaskView } from "../create/createStore";
import { currentProjectId } from "../projects/current";
import CanvasLayers from "./CanvasLayers";
import BrushCursor from "./BrushCursor";
import CanvasSurface, { type SurfaceApi } from "./CanvasSurface";
import FabricSurface, { type FabricSurfaceHost } from "./fabric/FabricSurface";
import { canvasError } from "./canvasApi";
import { recoverCutout } from "./cutout/recoverCutout";
import { compositeOps, drawing, encodePng, isAttachedFilter } from "./canvasPixels";
import { isCanvasConflict, useCanvas, useCanvasAvailability, type CanvasTab } from "./canvasStore";
import { useCanvasHost } from "./canvasSessionHost";
import type { CanvasAnchors } from "./canvasAnchors";
import { canCheckoutHistory, checkoutHistory, historyTarget } from "./historyRows";
import type { CanvasAddonProps, CanvasHost, CompositeSourceHead } from "./canvasTypes";
import { pngSha256 } from "./generatedLayer";
import "./canvas.css";

const isRawHash = (value: string) => /^[0-9a-f]{16,}$/i.test(value.trim());

function displayCanvasName(name: string, sourceWork: string | null, tasks: TaskView[], fallback: string): string {
  if (!isRawHash(name)) return name;
  if (sourceWork) {
    const owner = tasks.find((task) => task.units.some((unit) => unit.work === sourceWork));
    const prompt = owner?.prompt.trim();
    if (prompt) return prompt.length > 28 ? `${prompt.slice(0, 27)}…` : prompt;
  }
  return fallback;
}

const addons = Object.entries(import.meta.glob<ComponentType<CanvasAddonProps>>(
  ["./tools/ToolsRail.tsx", "./region/RegionTools.tsx", "./cutout/CutoutTools.tsx", "./text/CanvasText.tsx",
    "./adjust/AdjustTools.tsx", "../upscale/CanvasDetail.tsx"],
  { eager: true, import: "default" },
));

type Slots = CanvasAddonProps["slots"];
type SamplingHost = { sampleNeighborhood: SurfaceApi["sample"] };
type ToolSlots = Slots & { inspector: Element | null };
type Problem = NonNullable<CanvasTab["problem"]>;
function CanvasProblem({ problem }: { problem: Problem }) {
  const { t } = useTranslation();
  switch (problem.code) {
    case "canvas_service_unavailable": return t("canvas.unavailable");
    case "canvas_cutout_recovery": return t("canvas.cutout.recoveryFailed");
    case "canvas_eraser_layer": return t("canvas.eraserLayer");
    case "canvas_mask_loading": return t("canvas.working");
    case "canvas_mask_decode": return t("canvas.tool.selectionFailed");
    case "canvas_mask_bounds": case "canvas_mask_size_mismatch": return problem.detail;
    case "canvas_unsupported_blend": return t("canvas.unsupportedBlend", { op: problem.detail });
    case "canvas_stale_action": return t("canvas.stale");
    case "document_superseded": case "project_changed": case "canvas_unconfirmed_save": return t("canvas.conflict", { code: problem.code });
    default: return t("canvas.error", { detail: problem.detail, code: problem.code });
  }
}

function Addon({ Component, base, slots, tab, setBusy }: {
  Component: ComponentType<CanvasAddonProps>;
  base: SamplingHost & Omit<CanvasHost, "addLayer" | "patchLayer" | "undoLastEdit" | "setBusy" | "readCompositeStamp" | "captureComposite" | "acceptComposite">;
  slots: ToolSlots; tab: CanvasTab; setBusy(active: boolean): void;
}) {
  const { t } = useTranslation();
  const receipt = useRef<number | null>(null);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const { key, incarnation } = tab;
  const methods = useMemo(() => {
    const isCurrent = (store: ReturnType<typeof useCanvas.getState>) =>
      live.current && store.active === key && store.tabs[key]?.incarnation === incarnation;
    const check = () => {
      const store = useCanvas.getState();
      if (!isCurrent(store)) throw canvasError("canvas_stale_action");
      return store;
    };
    return {
      readCompositeStamp: (() => {
        const store = useCanvas.getState();
        if (!isCurrent(store)) return null;
        const { generation, doc: { width, height }, previews, transitioning, painting, pendingStroke } = store.tabs[key];
        if (previews.size || transitioning || painting || pendingStroke) return null;
        return { incarnation, generation, width, height };
      }) satisfies CanvasHost["readCompositeStamp"],
      captureComposite: (async () => {
        const store = check();
        const start = store.tabs[key];
        if (start.previews.size || start.transitioning || start.painting || start.pendingStroke) throw canvasError("canvas_stale_action");
        const { generation, doc: { width, height } } = start;
        const checkCapture = () => {
          const current = check().tabs[key];
          if (current.generation !== generation || current.previews !== start.previews ||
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
      }) satisfies CanvasHost["captureComposite"],
      acceptComposite: (async (stamp, draft, signal, options) => {
        signal?.throwIfAborted();
        const checkStamp = () => {
          const store = check();
          const current = store.tabs[key];
          const generated = draft.meta?.generatedSource;
          const source = generated?.sourceHeads[0];
          if (stamp.incarnation !== incarnation || stamp.generation !== current.generation || current.previews.size ||
            current.transitioning || current.painting || current.pendingStroke ||
            stamp.width !== current.doc.width || stamp.height !== current.doc.height) throw canvasError("canvas_stale_action");
          if (!generated || generated.workId !== draft.workId || !source || source.head !== current.head ||
              source.docId !== current.doc.id || source.pid !== current.doc.pid) throw canvasError("canvas_stale_action");
          if (current.doc.layers.some((layer) => layer.meta.regionWork === draft.workId)) throw canvasError("canvas_stale_action");
          return store;
        };
        const store = checkStamp();
        const { resize } = options ?? {};
        const bounds = resize ?? stamp;
        const mask = drawing(bounds.width, bounds.height);
        mask.fillRect(0, 0, bounds.width, bounds.height);
        const png = await encodePng(mask.canvas);
        signal?.throwIfAborted();
        if (!await store.flush(key)) throw canvasError("canvas_unsaved");
        signal?.throwIfAborted();
        const result = checkStamp().addCompositeResult(key,
          { ...draft, ...stamp, knockoutName: t("canvasRegion.compositeKnockout") }, png, resize);
        receipt.current = result.generation;
        return result.id;
      }) satisfies CanvasHost["acceptComposite"],
      addLayer: (async (draft, placement) => {
        const store = check();
        if (!await store.flush(key)) throw canvasError("canvas_unsaved");
        const result = check().addLayer(key, draft, placement);
        receipt.current = result.generation;
        return result.id;
      }) satisfies CanvasHost["addLayer"],
      patchLayer: (async (id, patch) => {
        const store = check();
        if (!await store.flush(key)) throw canvasError("canvas_unsaved");
        receipt.current = check().patchLayer(key, id, patch);
      }) satisfies CanvasHost["patchLayer"],
      undoLastEdit: async () => {
        if (receipt.current === null) throw canvasError("canvas_stale_action");
        await check().undoEdit(key, receipt.current);
      },
    };
  }, [key, incarnation, t]);
  useEffect(() => () => setBusy(false), [setBusy]);
  return <Component host={{ ...base, ...methods, setBusy }} slots={slots} />;
}

function CanvasEditor({ tab, tools, panelId, surface, editor, workspace, anchors }: {
  tab: CanvasTab; tools: ReadonlySet<string>; panelId: string; surface: RefObject<SurfaceApi | null>;
  editor: RefObject<HTMLDivElement | null>; workspace: RefObject<HTMLElement | null>; anchors?: CanvasAnchors;
}) {
  const { t, i18n } = useTranslation();
  const { overrides } = useKeymap();
  const [slots, setSlots] = useState<Partial<Slots>>({});
  const [regionRail, setRegionRail] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [addonView, setAddonView] = useState({ generation: tab.generation, doc: tab.doc });
  // Persistence swaps Blob refs for hashes without changing the document the addons act on.
  if (addonView.generation !== tab.generation || addonView.doc.frame !== tab.doc.frame) {
    setAddonView({ generation: tab.generation, doc: tab.doc });
  }
  const { key, incarnation } = tab;
  useLayoutEffect(() => {
    const element = editor.current;
    const host = workspace.current;
    return () => {
      const state = useCanvas.getState();
      const next = state.tabs[key];
      if (state.active === key && next && next.incarnation !== incarnation &&
          element?.contains(element.ownerDocument.activeElement)) {
        host?.focus({ preventScroll: true });
      }
    };
  }, [editor, key, incarnation, workspace]);
  const slotRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const name = element.dataset.canvasSlot as keyof Slots;
    setSlots((previous) => previous[name] === element ? previous : { ...previous, [name]: element });
  }, []);
  const busy = useMemo(() => {
    const pending = new Set<string>();
    return new Map([...addons.map(([path]) => path), "fabric"].map((path) => [path, (active: boolean) => {
      const store = useCanvas.getState();
      const live = store.tabs[key];
      if (live?.incarnation !== incarnation) return;
      if (active) {
        if (store.active !== key) return;
        pending.add(path);
      } else pending.delete(path);
      const occupied = pending.size > 0;
      if (live.busy !== occupied) store.changeView(key, { busy: occupied });
    }]));
  }, [key, incarnation]);
  const methods = useMemo(() => {
    const current = (allowInactive = false) => {
      const state = useCanvas.getState();
      if (state.tabs[key]?.incarnation !== incarnation || (!allowInactive && state.active !== key)) throw canvasError("canvas_stale_action");
      return state;
    };
    const getSurface = () => {
      current();
      if (!surface.current) throw canvasError("canvas_missing_pixels");
      return surface.current;
    };
    return {
      layerPixels: (id: string) => current().layerPixels(key, id),
      setLayerPreview: (id, png) => {
        const state = useCanvas.getState();
        if (png === null && state.tabs[key]?.incarnation !== incarnation) return;
        current(png === null).preview(key, id, png);
      },
      setTool: (tool) => current().changeView(key, { tool }),
      setBrush: (patch) => {
        const state = current();
        const settings = { ...state.tabs[key].settings, ...patch };
        if (!Number.isFinite(settings.size) || settings.size <= 0 || settings.size > 32768
          || ![settings.hardness, settings.opacity].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
          || !CSS.supports("color", settings.foreground) || !CSS.supports("color", settings.background)) throw canvasError("canvas_invalid_brush");
        state.changeView(key, { settings });
      },
      setTemporaryPan: (on) => {
        const state = useCanvas.getState();
        if (!on && state.tabs[key]?.incarnation !== incarnation) return;
        current(!on).changeView(key, { temporaryPan: on });
      },
      setSelection: (selection) => current().changeView(key, { selection }),
      setFrame: (frame) => {
        const state = useCanvas.getState();
        if (frame === null && state.tabs[key]?.incarnation !== incarnation) return;
        current(frame === null).frame(key, frame);
      },
      fit: () => getSurface().fit(),
      actual: () => getSurface().actual(),
      toDocument: (x, y) => getSurface().toDocument(x, y),
      toViewport: (point) => getSurface().toViewport(point),
      sample: async (point) => (await getSurface().sample(point)).color,
      sampleNeighborhood: (point) => getSurface().sample(point),
    } satisfies SamplingHost & Omit<CanvasHost, "doc" | "viewport" | "selection" | "tool" | "settings" | "activeLayerId" | "temporaryPan" | "tools"
      | "addLayer" | "patchLayer" | "undoLastEdit" | "setBusy" | "readCompositeStamp" | "captureComposite" | "acceptComposite">;
  }, [key, incarnation, surface]);
  const attached = useRef(false);
  useLayoutEffect(() => {
    attached.current = true;
    return () => { attached.current = false; };
  }, []);
  const fabricHost = useMemo<FabricSurfaceHost>(() => {
    const live = () => {
      const state = useCanvas.getState();
      if (state.active !== key || state.tabs[key]?.incarnation !== incarnation) throw canvasError("canvas_stale_action");
      return state;
    };
    return {
      setBusy: busy.get("fabric")!,
      compositePixels: (omitTop) => live().compositePixels(key, omitTop),
      addRecolour: async (draft, knockout) => {
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        live().addCompositeResult(key, draft, knockout);
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
      },
      addCutout: async (cut) => {
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        const current = () => {
          if (!attached.current) throw canvasError("canvas_stale_action");
          return live().tabs[key];
        };
        const prepared = await recoverCutout(cut, current, t("canvas.cutout.recovered"));
        if (current().notice?.code === "canvas_cutout_recovery") live().clearNotice(key);
        const id = live().addCutout(key, prepared);
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        return id;
      },
      addLayer: async (draft, placement, validate) => {
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        validate?.();
        const result = live().addLayer(key, draft, placement);
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        return result.id;
      },
      patchLayer: async (id, patch, expectedGeneration) => {
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
        // A transform can finish encoding after another edit to the same layer.
        const tab = live().tabs[key];
        if (!attached.current || tab.generation !== expectedGeneration || tab.painting || tab.previews.size) {
          throw canvasError("canvas_stale_action");
        }
        live().patchLayer(key, id, patch);
        if (!await live().flush(key)) throw canvasError("canvas_unsaved");
      },
      setSelection: methods.setSelection,
      setTool: methods.setTool,
      setBrush: methods.setBrush,
    };
  }, [key, incarnation, methods, busy, t]);

  const { rail, options, viewport, properties, results, finishing } = slots;
  const active = tab.layers.find((layer) => layer.id === tab.activeLayerId);
  const activeLabel = active
    ? (/^[0-9a-f]{16,}$/i.test(active.name)
      ? t(active.kind === "regionInput" ? "canvas.kind.region" : active.kind === "control" ? "create.layer.control" : `canvas.kind.${active.kind}`)
      : active.name)
    : "";
  const editingLocked = tab.transitioning || !!tab.pendingStroke;
  const { head, revision } = tab;
  const patch = (id: string, change: Parameters<ReturnType<typeof useCanvas.getState>["patchLayer"]>[2]) => {
    const store = useCanvas.getState();
    const live = store.tabs[key];
    if (store.active !== key || live?.incarnation !== incarnation) return;
    try {
      if (live.head !== head || live.revision !== revision) throw canvasError("canvas_stale_action");
      store.patchLayer(key, id, change);
      store.clearNotice(key);
    } catch (error) {
      store.report(key, error);
    }
  };
  const inspector = properties?.closest(".cv-inspector") ?? null;
  const zoomLabel = new Intl.NumberFormat(i18n.language, {
    style: "percent", maximumFractionDigits: zoom < 0.01 ? 3 : 1,
  }).format(zoom);
  const complete = rail && options && viewport && properties && results && finishing
    ? { rail, options, viewport, properties, results, finishing, inspector } : null;
  const layerFields = active && (
    <div className="cv-property-fields" key={active.id}>
      {!anchors && <label>{t("canvas.name")}
        <input key={active.id} className="cr-input" defaultValue={activeLabel} disabled={active.locked || active.inheritedLock || editingLocked}
          onBlur={(event) => {
            const name = event.currentTarget.value.trim();
            if (name && name !== activeLabel) patch(active.id, { name });
            else event.currentTarget.value = activeLabel;
          }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>}
      {isAttachedFilter(active) ? <small>{t("canvas.filterCompositing")}</small> : <>
        {anchors ? <LayerOpacity key={active.opacity} value={Math.round(active.opacity * 100)}
          disabled={active.locked || active.inheritedLock || !!active.compositeParentId || editingLocked}
          commit={percent => patch(active.id, { opacity: percent / 100 })} /> : <label>{t("canvas.opacity")}
          <input key={active.opacity} className="cr-input" type="number" min={0} max={100} step={1} defaultValue={Math.round(100 * active.opacity)}
            disabled={active.locked || active.inheritedLock || !!active.compositeParentId || editingLocked} onBlur={(event) => {
              const field = event.currentTarget;
              const value = field.valueAsNumber;
              if (field.validity.valid && Number.isFinite(value) && value !== Math.round(active.opacity * 100)) patch(active.id, { opacity: value / 100 });
              else field.value = String(Math.round(active.opacity * 100));
            }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        </label>}
        <label className="cv-blend" title={t("canvas.blend")}><span className={anchors ? "sr-only" : undefined}>{t("canvas.blend")}</span>
          <select className="cr-input" value={active.node.op}
            disabled={active.locked || active.inheritedLock || !!active.compositeParentId || active.meta.compositeResult === true || editingLocked}
            onChange={(event) => patch(active.id, { op: event.target.value })}>
            {!compositeOps.has(active.node.op) && <option value={active.node.op}>{active.node.op}</option>}
            {[...compositeOps].map(([op, name]) => <option key={op} value={op}>{t(`canvas.blends.${name}`)}</option>)}
          </select>
        </label>
      </>}
    </div>
  );
  const parts = {
    options: (
      <div className={anchors ? "cv-options cv-options-docked" : "cv-options"} data-key-area="canvas">
        {!anchors && layerFields}
        <div className="cv-addon-options" ref={slotRef} data-canvas-slot="options" />
        <div className="cv-options-row">
          <button type="button" className="cr-chip cr-small" aria-label={t("canvas.undo")} title={withKey(t("canvas.undo"), "undo", overrides)}
            disabled={!canCheckoutHistory(tab) || !historyTarget(tab, "undo")}
            onClick={() => checkoutHistory(tab, { direction: "undo" })}><Undo2 size={14} /></button>
          <button type="button" className="cr-chip cr-small" {...named(withKey(t("keys.action.canvas-fit"), "canvas-fit", overrides))}
            onClick={() => surface.current?.fit()}><Scan size={14} /></button>
          <button type="button" className="cr-chip cr-small" title={withKey(t("keys.action.canvas-actual"), "canvas-actual", overrides)} onClick={() => surface.current?.actual()}>
            {zoomLabel}
          </button>
          <div ref={slotRef} data-canvas-slot="finishing" />
          {!anchors && <button type="button" className="cr-chip cr-small cv-panel-toggle" {...named(t("canvas.inspector"))} aria-expanded={panel}
            onClick={() => setPanel(!panel)}><PanelRight size={14} /></button>}
        </div>
      </div>
    ),
    rail: <div className={anchors ? "cv-rail cv-rail-docked" : "cv-rail"} data-key-area="canvas" ref={slotRef} data-canvas-slot="rail" />,
    viewport: (
      <div className={anchors ? "cv-viewport cv-viewport-docked" : "cv-viewport"} data-key-area="canvas" ref={slotRef} data-canvas-slot="viewport" tabIndex={0} role="group" aria-label={t("canvas.title")}
        aria-description={anchors && tab.tool === "text" ? t("canvas.tool.textKeys") : undefined}
        onPointerDown={(event) => {
          if (event.currentTarget.ownerDocument.activeElement?.matches("textarea[data-fabric]")) return;
          if (event.target === event.currentTarget || event.target instanceof HTMLCanvasElement) event.currentTarget.focus({ preventScroll: true });
        }}>
        {viewport && (anchors || inspector) && (anchors
          ? <FabricSurface tab={tab} viewport={viewport} inspector={inspector} slots={{ rail, options, regionRail: setRegionRail }} onZoom={setZoom} ref={surface} host={fabricHost} />
          : <CanvasSurface tab={tab} viewport={viewport} inspector={inspector} onZoom={setZoom} ref={surface} />)}
        {viewport && !tab.temporaryPan && (tab.tool === "brush" || tab.tool === "eraser" || tab.tool === "heal" || tab.tool === "maskBrush") &&
          <BrushCursor key={tab.incarnation} viewport={viewport} diameter={tab.settings.size * zoom} />}
      </div>
    ),
    results: <div className={anchors ? "cv-results cv-results-docked" : "cv-results"} data-key-area="canvas" ref={slotRef} data-canvas-slot="results" />,
    layers: <CanvasLayers tab={tab} properties={slotRef} historyHost={anchors?.history} historyActions={anchors?.historyActions} />,
  };
  // The docked stage gives the quick-edit core to FabricSurface; the other addons (region, adjust, detail) stay.
  const stageReplaced = (path: string) =>
    path.endsWith("ToolsRail.tsx") || path.endsWith("CutoutTools.tsx") || path.endsWith("CanvasText.tsx");
  const host = complete && addons
    .filter(([path]) => !anchors || !stageReplaced(path))
    .map(([path, Component]) => (
      <Addon key={path} Component={Component} tab={tab}
        slots={anchors && regionRail && path.endsWith("RegionTools.tsx") ? { ...complete, rail: regionRail } : complete}
        setBusy={busy.get(path)!} base={{
        ...methods, doc: addonView.doc, viewport: complete.viewport, selection: tab.selection,
        tool: tab.tool, settings: tab.settings, activeLayerId: tab.activeLayerId, temporaryPan: tab.temporaryPan, tools,
      }} />
    ));
  if (anchors) {
    return <>
      {createPortal(parts.options, anchors.options)}
      {createPortal(parts.rail, anchors.rail)}
      {createPortal(parts.viewport, anchors.viewport)}
      {createPortal(parts.results, anchors.results)}
      {createPortal(parts.layers, anchors.panel)}
      {complete && layerFields && createPortal(layerFields, complete.properties)}
      {host}
    </>;
  }
  return (
    <div ref={editor} id={panelId} className="cv-editor" role="tabpanel" aria-label={tab.doc.name} data-inspector={panel}>
      <div className="cv-view">
        {parts.options}
        <div className="cv-stage">
          {parts.rail}
          {parts.viewport}
        </div>
        {parts.results}
      </div>
      {parts.layers}
      {host}
    </div>
  );
}

/**
 * The editor of the active document. Without `anchors` it is the standalone workspace with its document strip;
 * with them it fills the boxes of the place that shows the picture and draws no screen of its own.
 */
export default function CanvasSession({ anchors, owner = "stage" }: {
  anchors?: CanvasAnchors; owner?: "stage" | "viewer";
}) {
  const { t } = useTranslation();
  const state = useCanvas();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const surface = useRef<SurfaceApi>(null);
  const workspace = useRef<HTMLElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const tab = state.active ? state.tabs[state.active] : null;
  const incarnation = tab?.incarnation;
  const viewerOwns = useCanvasHost((host) => host.viewer);
  const setViewer = useCanvasHost((host) => host.setViewer);
  useEffect(() => {
    if (owner !== "viewer") return;
    setViewer(true);
    return () => setViewer(false);
  }, [owner, setViewer]);
  const noticeDismiss = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button.ownerDocument.activeElement !== button) return;
      const live = useCanvas.getState();
      if (!live.active || live.tabs[live.active]?.incarnation !== incarnation) return;
      editor.current?.querySelector<HTMLElement>(".cv-viewport")?.focus({ preventScroll: true });
    };
  }, [incarnation]);
  const [exportFor, setExportFor] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [exporting, setExporting] = useState(false);
  const [confirmation, setConfirmation] = useState<{ incarnation: string; action: "reload" | "discard" } | null>(null);
  const ready = useCanvasAvailability();
  const pickTab = (key: string) => {
    setConfirmation(null);
    state.focus(key);
    const button = document.getElementById(`${id}-tab-${state.order.indexOf(key)}`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const preserveCheckoutFocus = (target: EventTarget | null, fromKeyboard = false) => {
    if (anchors || !tab || tab.transitioning || !(target instanceof Element)) return;
    const button = target.closest("button");
    if (!button || button.ownerDocument.activeElement !== button || button.closest(".cv-workspace") !== workspace.current ||
        !(editor.current?.contains(button) || (fromKeyboard && button.hasAttribute("data-checkout-disables")))) return;
    const live = useCanvas.getState();
    const next = live.tabs[tab.key];
    // Checkout sets transitioning synchronously, before React disables the focused control.
    if (live.active === tab.key && next?.incarnation === tab.incarnation && next.transitioning) {
      workspace.current?.focus({ preventScroll: true });
    }
  };
  const keys = (event: KeyboardEvent, inWorkspace: (target: Element) => boolean): boolean => {
    if (event.defaultPrevented || event.isComposing || typingIn(event.target) || event.target instanceof HTMLSelectElement || isPaletteOpen() || isRecording()) return false;
    if (!tab) return false;
    const direction = pressed(event, "undo") ? "undo" : pressed(event, "redo") ? "redo" : null;
    if (direction) {
      const target = event.target;
      if (modalOpen() || !(target instanceof Element) || !inWorkspace(target) ||
          !target.closest("[data-key-area]")?.matches('[data-key-area="canvas"]')) return false;
      // Canvas owns this chord even when its history cannot move.
      event.stopPropagation();
      if (!event.repeat && checkoutHistory(tab, { direction })) {
        event.preventDefault();
        preserveCheckoutFocus(target, true);
      }
      return true;
    }
    const fit = pressed(event, "canvas-fit");
    if (fit || pressed(event, "canvas-actual")) {
      event.stopPropagation();
      if (event.repeat) return true;
      event.preventDefault();
      if (fit) surface.current?.fit(); else surface.current?.actual();
      return true;
    }
    if (event.repeat || anchors) return false;
    const forward = pressed(event, "canvas-tab-next");
    if (!forward && !pressed(event, "canvas-tab-prev")) return false;
    if (state.order.length < 2) return false;
    event.preventDefault();
    event.stopPropagation();
    const index = state.order.indexOf(tab.key);
    pickTab(state.order[(index + (forward ? 1 : -1) + state.order.length) % state.order.length]);
    return true;
  };
  useEffect(() => {
    if (!anchors) return;
    const docked = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('[data-key-area="canvas"]') ||
          !Object.values(anchors).some(node => node.contains(target))) return;
      if (keys(event, () => true)) event.stopImmediatePropagation();
    };
    document.addEventListener("keydown", docked, true);
    return () => document.removeEventListener("keydown", docked, true);
  });
  const showExport = tab && tab.key === exportFor;
  const confirming = confirmation && tab?.incarnation === confirmation.incarnation ? confirmation.action : null;
  const tabOccupied = tab && (tab.saving || tab.transitioning || tab.painting || tab.busy);
  const saveProblem = tab?.strokeProblem ?? tab?.problem;
  const exportBlocked = !!tab && (tab.painting || tab.transitioning || !!tab.pendingStroke);
  const discoveryFailure = !state.tools && !state.openProblem ? state.discoveryProblem : null;
  const tasks = useCreate((s) => s.tasks);
  useCommands("canvas-open", ready ? [{
    id: "canvas.openOra",
    label: t("canvas.tabs.openOra"),
    group: t("canvas.title"),
    run: () => input.current?.click(),
  }] : []);
  const fileInput = ready ? (
    <input hidden ref={input} type="file" accept=".ora,image/openraster" onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) void state.openOra(file, currentProjectId(), file.name);
    }} />
  ) : null;
  if (owner !== "viewer" && viewerOwns) return null;
  if (anchors) {
    const status = <>
      {state.opening && <p className="cv-status" role="status">{t("canvas.opening")}</p>}
      {discoveryFailure && <div className="cv-status" role="alert"><CanvasProblem problem={discoveryFailure} />
        <button type="button" className="cr-chip cr-small" disabled={state.discovering} onClick={() => {
          void state.discover().catch(() => useCanvas.getState().discoveryProblem);
        }}>{t("projects.save.retry")}</button></div>}
      {state.openProblem && <div className="cv-status" role="alert"><CanvasProblem problem={state.openProblem} />
        <button type="button" className="cr-chip cr-small" onClick={() => {
          void state.discover().then(() => state.retryOpen(), () => state.retryOpen());
        }}>{t("projects.save.retry")}</button></div>}
      {tab && saveProblem && <div className="cv-status" role="alert">
        {(tab.generation !== tab.saved || tab.pendingStroke) && <strong>{t("canvas.unsaved")}</strong>}
        <CanvasProblem problem={saveProblem} />
        {!confirming && <>
          {!tab.strokeProblem && isCanvasConflict(tab) ? <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied}
            onClick={() => setConfirmation({ incarnation: tab.incarnation, action: "reload" })}>{t("canvas.reloadSaved")}</button>
            : <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied} onClick={() => void state.flush(tab.key, true)}>{t("projects.save.retry")}</button>}
          <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied}
            onClick={() => setConfirmation({ incarnation: tab.incarnation, action: "discard" })}>{t("canvas.discardClose")}</button>
        </>}
      </div>}
      {tab && saveProblem && confirming && <div className="cv-status" role="group" aria-label={t(confirming === "reload" ? "canvas.reloadConfirm" : "canvas.discardConfirm")}>
        <span>{t(confirming === "reload" ? "canvas.reloadConfirm" : "canvas.discardConfirm")}</span>
        <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied} onClick={() => {
          setConfirmation(null);
          const finish = confirming === "reload" ? state.reloadConflict(tab.key) : state.close(tab.key, true);
          void finish.catch((error: unknown) => state.report(tab.key, error));
        }}>{t(confirming === "reload" ? "canvas.reloadSaved" : "canvas.discardClose")}</button>
        <button type="button" className="cv-icon" {...named(t("canvas.dismiss"))} onClick={() => setConfirmation(null)}><X size={13} /></button>
      </div>}
      {tab?.notice && <div className="cv-status" role={tab.notice.code === "canvas_mask_loading" ? "status" : "alert"}>
        <CanvasProblem problem={tab.notice} />
        <button ref={noticeDismiss} type="button" className="cv-icon" {...named(t("canvas.dismiss"))}
          onClick={() => state.clearNotice(tab.key)}><X size={13} /></button>
      </div>}
    </>;
    return <>
      {fileInput}
      {createPortal(<div className="cv-dock-status" data-key-area="canvas">{status}</div>, anchors.panel)}
      {state.tools && tab && <CanvasEditor key={tab.incarnation} tab={tab} tools={state.tools} surface={surface}
        editor={editor} workspace={workspace} panelId={`${id}-panel`} anchors={anchors} />}
    </>;
  }
  if (!tab && !state.order.length && !state.opening && !state.openProblem && !discoveryFailure) return fileInput;
  return (
    <section ref={workspace} tabIndex={tab ? -1 : undefined} className={tab || state.opening ? "cv-workspace" : "cv-entry"}
      data-key-area="canvas" aria-label={t("canvas.title")}
      onKeyDown={(event) => { keys(event.nativeEvent, (target) => target.closest(".cv-workspace") === event.currentTarget); }}
      onClick={(event) => preserveCheckoutFocus(event.target)}>
      {fileInput}
      <div className="cv-tabs-bar">
        {state.order.length > 0 && <button type="button" className="cr-chip cr-small" aria-pressed={!tab && !state.opening}
          onClick={() => { setConfirmation(null); state.deactivate(); }}>{t("canvas.returnToPreview")}</button>}
        {state.order.length > 0 && <div className="cv-tabs" role="tablist" aria-label={t("canvas.tabs.label")}>
          {state.order.map((key, index) => {
            const item = state.tabs[key];
            const tabTitle = displayCanvasName(item.doc.name, item.doc.sourceWork, tasks, t("canvas.untitled"));
            return (
              <div key={key} className="cv-tab-item" data-current={key === state.active} role="presentation">
                <button type="button" role="tab" id={`${id}-tab-${index}`} aria-controls={key === state.active ? `${id}-panel` : undefined}
                  aria-selected={key === state.active} className="cv-tab" onClick={() => pickTab(key)}>
                  <span>{tabTitle}</span>
                  {(item.busy || item.saving) && <Loader2 size={13} className="cv-spinner" role="img" aria-label={t("canvas.working")} />}
                  {(item.generation !== item.saved || item.pendingStroke) && <span className="cv-dirty" role="img" aria-label={t("canvas.unsaved")} />}
                </button>
                <button type="button" className="cv-icon" disabled={item.busy || item.painting || item.transitioning}
                  data-checkout-disables={key === state.active ? "" : undefined}
                  {...named(t("canvas.tabs.close", { name: tabTitle }))} onClick={() => {
                    void state.close(key).then(() => {
                      const live = useCanvas.getState();
                      const blocked = live.tabs[key];
                      if (!live.opening && live.active === state.active && (blocked?.problem || blocked?.strokeProblem)) pickTab(key);
                    });
                  }}><X size={13} /></button>
              </div>
            );
          })}
        </div>}
        {ready && (
          <Tip text={t("canvas.tabs.openOraHint")}>
            <button type="button" className="cr-chip cr-small" onClick={() => input.current?.click()}>
              <FolderOpen size={14} />{t("canvas.tabs.openOra")}
            </button>
          </Tip>
        )}
        {tab && state.tools?.has("document_export") && (
          <Tip text={t("canvas.tabs.openOraHint")}>
            <button type="button" className="cr-chip cr-small" aria-expanded={!!showExport}
              disabled={exportBlocked} data-checkout-disables=""
              onClick={() => { setPath(""); setExportFor(showExport ? null : tab.key); }}><Download size={14} />{t("canvas.exportOra")}</button>
          </Tip>
        )}
      </div>
      {state.opening && <p className="cv-status" role="status">{t("canvas.opening")}</p>}
      {discoveryFailure && <div className="cv-status" role="alert"><CanvasProblem problem={discoveryFailure} />
        <button type="button" className="cr-chip cr-small" disabled={state.discovering} onClick={() => {
          void state.discover().catch(() => useCanvas.getState().discoveryProblem);
        }}>{t("projects.save.retry")}</button></div>}
      {state.openProblem && <div className="cv-status" role="alert"><CanvasProblem problem={state.openProblem} />
        <button type="button" className="cr-chip cr-small" onClick={() => {
          void state.discover().then(() => state.retryOpen(), () => state.retryOpen());
        }}>{t("projects.save.retry")}</button></div>}
      {showExport && <form className="cv-export" onSubmit={(event) => {
        event.preventDefault();
        if (exportBlocked || exporting || !path.trim()) return;
        setExporting(true);
        void state.exportOra(tab.key, path.trim()).then(() => { setExportFor(null); state.clearNotice(tab.key); })
          .catch((error: unknown) => state.report(tab.key, error)).finally(() => setExporting(false));
      }}>
        <label>{t("canvas.exportPath")}<input className="cr-input" value={path} onChange={(event) => setPath(event.target.value)} /></label>
        <button type="submit" className="cr-chip cr-small" data-checkout-disables=""
          disabled={!path.trim() || exporting || exportBlocked}>{t("canvas.exportOra")}</button>
      </form>}
      {tab && <>
        {saveProblem && <div className="cv-status" role="alert">
          {(tab.generation !== tab.saved || tab.pendingStroke) && <strong>{t("canvas.unsaved")}</strong>}
          <CanvasProblem problem={saveProblem} />
          {!confirming && <>
            {!tab.strokeProblem && isCanvasConflict(tab) ? <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied}
              onClick={() => setConfirmation({ incarnation: tab.incarnation, action: "reload" })}>{t("canvas.reloadSaved")}</button>
              : <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied} onClick={() => void state.flush(tab.key, true)}>{t("projects.save.retry")}</button>}
            <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied}
              onClick={() => setConfirmation({ incarnation: tab.incarnation, action: "discard" })}>{t("canvas.discardClose")}</button>
          </>}
        </div>}
        {saveProblem && confirming && <div className="cv-status" role="group" aria-label={t(confirming === "reload" ? "canvas.reloadConfirm" : "canvas.discardConfirm")}>
          <span>{t(confirming === "reload" ? "canvas.reloadConfirm" : "canvas.discardConfirm")}</span>
          <button type="button" className="cr-chip cr-small" disabled={!!tabOccupied} onClick={() => {
            setConfirmation(null);
            const finish = confirming === "reload" ? state.reloadConflict(tab.key) : state.close(tab.key, true);
            void finish.catch((error: unknown) => state.report(tab.key, error));
          }}>{t(confirming === "reload" ? "canvas.reloadSaved" : "canvas.discardClose")}</button>
          <button type="button" className="cv-icon" {...named(t("canvas.dismiss"))} onClick={() => setConfirmation(null)}><X size={13} /></button>
        </div>}
        {tab.notice && <div className="cv-status" role={tab.notice.code === "canvas_mask_loading" ? "status" : "alert"}>
          <CanvasProblem problem={tab.notice} />
          <button ref={noticeDismiss} type="button" className="cv-icon" {...named(t("canvas.dismiss"))}
            onClick={() => state.clearNotice(tab.key)}><X size={13} /></button>
        </div>}
        {state.tools && <CanvasEditor key={tab.incarnation} tab={tab} tools={state.tools} surface={surface}
          editor={editor} workspace={workspace} panelId={`${id}-panel`} />}
      </>}
    </section>
  );
}
