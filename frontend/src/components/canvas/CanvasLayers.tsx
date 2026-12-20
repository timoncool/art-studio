import { LayerTitle } from "./LayerControls";
import PromptVoice from "../voice/PromptVoice";
import { useId, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Redo2, Trash2, Unlock } from "lucide-react";
import { named } from "../../lib/a11y";
import { documentApi } from "./canvasApi";
import { canDeleteLayer, canMoveLayer, layerStack, useCanvas, type CanvasTab, type LayerInsertion } from "./canvasStore";
import type { HistoryStep } from "./canvasTypes";
import { canCheckoutHistory, checkoutHistory, historyRows, historyTarget } from "./historyRows";
import CanvasAdjustment from "./adjustments/CanvasAdjustment";
import TextLayers, { type TextLayerEdit } from "./adjust/TextLayers";

const LAYER_DRAG = "application/x-art-canvas-layer";
const REASONS = ["open", "import", "edit", "clear", "discard", "recovery"] as const;
const STACKS = {
  raster: "canvas.kind.raster",
  mask: "canvas.kind.mask",
  regionInput: "canvas.kind.region",
  control: "create.layer.control",
} as const;

function insertionAt(event: DragEvent<HTMLLIElement>): LayerInsertion {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? "before" : "after";
}

export default function CanvasLayers({ tab, properties, historyHost, historyActions }: {
  tab: CanvasTab; properties: (element: HTMLElement | null) => void;
  historyHost?: HTMLElement; historyActions?: HTMLElement;
}) {
  const { t, i18n } = useTranslation();
  const promptId = useId();
  const editText = useRef<TextLayerEdit>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<{ id: string; incarnation: CanvasTab["incarnation"] } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; insertion: LayerInsertion } | null>(null);
  const store = useCanvas.getState();
  const editingLocked = tab.transitioning || !!tab.pendingStroke || tab.busy || tab.painting;
  const active = tab.layers.find((one) => one.id === tab.activeLayerId);
  const selectionToSave = editingLocked || active?.kind === "regionInput" || tab.tool === "frame"
    ? null : tab.selection;
  const run = (edit: () => void) => {
    try { edit(); store.clearNotice(tab.key); }
    catch (error) { store.report(tab.key, error); }
  };
  const move = (id: string, to: string, insertion: LayerInsertion) => run(() => store.moveLayer(tab.key, id, to, insertion));
  const dragSource = dragged?.incarnation === tab.incarnation ? dragged.id : null;
  const endDrag = () => {
    setDragged(null);
    setDropTarget(null);
  };
  const patch = (id: string, change: Parameters<typeof store.patchLayer>[2]) => run(() => store.patchLayer(tab.key, id, change));
  const saveRegion = () => run(() => {
    if (!selectionToSave) return;
    const { width, height } = tab.doc;
    store.addLayer(tab.key, { name: t("canvas.kind.region"), kind: "regionInput", png: selectionToSave.mask,
      meta: { width, height, prompt: "" } });
  });
  const history = historyRows(tab);
  const historyBlocked = !canCheckoutHistory(tab);
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "medium" });
  const historyItem = (step: HistoryStep, state?: "current" | "ancestor" | "undone") => {
    const reason = step.name ?? REASONS.find((one) => one === step.reason);
    return (
      <li key={step.id} data-step-id={step.id} data-history-state={state}>
        <button type="button" className="cv-step" aria-current={tab.head === step.id ? "step" : undefined} disabled={historyBlocked}
          onClick={() => checkoutHistory(tab, { step: step.id })}>
          {step.thumbnail && <img key={step.thumbnail.hash} src={documentApi.mediaUrl(tab.doc.pid, tab.doc.id, step.thumbnail.hash)}
            alt="" loading="lazy" onError={() => {
              const live = useCanvas.getState();
              if (live.active === tab.key && live.tabs[tab.key]?.incarnation === tab.incarnation) store.report(tab.key, new Error(t("canvas.thumbnailFailed")));
            }} />}
          <span className={state === "undone" ? "italic" : undefined}>
            {t("canvas.historyStep", { reason: reason ? t(`canvas.reason.${reason}`) : step.reason,
              date: date.format(new Date(step.timestamp * 1000)) })}
            {(state === "ancestor" || state === "undone") &&
              <small className="cv-step-state">{t(`canvas.historyState.${state}`)}</small>}
          </span>
        </button>
      </li>
    );
  };
  const redo = (
    <button type="button" className="cr-chip cr-small" {...named(t("canvas.redo"))} disabled={historyBlocked || !historyTarget(tab, "redo")}
            onClick={() => checkoutHistory(tab, { direction: "redo" })}><Redo2 size={14} /></button>
  );
  const timeline = (
      <section className="cv-pane cv-timeline" aria-label={t("canvas.history")} data-key-area="canvas">
        {!historyActions && <div className="cv-pane-heading"><h2>{t("canvas.history")}</h2>{redo}</div>}
        {history.children.length > 1 && <div className="cv-history-subset"><b>{t("canvas.branches")}</b><ul>{history.children.map((step) => historyItem(step, "undone"))}</ul></div>}
        {history.points.length > 0 && <div className="cv-history-subset"><b>{t("canvas.recovery")}</b><ul>{history.points.map((step) => historyItem(step))}</ul></div>}
        <ul>{history.steps.map(({ step, state }) => historyItem(step, state))}</ul>
      </section>
  );
  let hiddenDepth: number | null = null;
  const rows: CanvasTab["layers"] = [];
  for (const layer of tab.layers) {
    if (hiddenDepth !== null && layer.depth > hiddenDepth) continue;
    hiddenDepth = collapsed.has(layer.id) ? layer.depth : null;
    rows.push(layer);
  }
  const hasSections = rows.some(row => layerStack(row.kind) !== "raster");
  const siblings = active ? rows.filter((row) =>
    row.siblings === active.siblings && layerStack(row.kind) === layerStack(active.kind)) : [];
  const position = siblings.findIndex((row) => row.id === active?.id);
  const previous = position > 0 ? siblings[position - 1] : undefined;
  const next = position >= 0 ? siblings[position + 1] : undefined;
  const up = active && previous && canMoveLayer(tab, active.id, previous.id, "before") ? previous : undefined;
  const down = active && next && canMoveLayer(tab, active.id, next.id, "after") ? next : undefined;
  const canDrop = (id: string, target: string, insertion: LayerInsertion) =>
    rows.some((row) => row.id === id) && canMoveLayer(tab, id, target, insertion);
  let marker: string | undefined;
  let markerDepth = 0;
  if (dragSource && dropTarget && canDrop(dragSource, dropTarget.id, dropTarget.insertion)) {
    const targetIndex = rows.findIndex((layer) => layer.id === dropTarget.id);
    if (targetIndex !== -1) {
      const target = rows[targetIndex];
      marker = target.id;
      markerDepth = target.depth;
      if (dropTarget.insertion === "after") {
        // A group occupies one sibling position, including its visible descendants.
        for (let index = targetIndex + 1; index < rows.length && rows[index].depth > markerDepth; index++) {
          if (layerStack(rows[index].kind) === layerStack(target.kind)) marker = rows[index].id;
        }
      }
    }
  }
  return (
    <aside className={historyHost ? "cv-inspector cv-compact" : "cv-inspector"} aria-label={t("canvas.inspector")}>
      <section className="cv-pane cv-stack" aria-label={t("canvas.layers")}>
        <div className="cv-pane-heading">
          {!historyHost && <h2>{t("canvas.layers")}</h2>}
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.up"))}
            disabled={editingLocked || !up}
            onClick={() => { if (active && up) move(active.id, up.id, "before"); }}><ArrowUp size={14} /></button>
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.down"))}
            disabled={editingLocked || !down}
            onClick={() => { if (active && down) move(active.id, down.id, "after"); }}><ArrowDown size={14} /></button>
        </div>
        <div className="cv-new-layers">
        <CanvasAdjustment key={tab.incarnation} tab={tab} />
        <TextLayers key={`text-${tab.incarnation}`} tab={tab} editRef={editText} />
        </div>
        {(Object.keys(STACKS) as (keyof typeof STACKS)[]).map((stack) => {
          const members = rows.filter((layer) => layerStack(layer.kind) === stack);
          if (members.length === 0) return null;
          return (<section key={stack} aria-label={t(STACKS[stack])}>
          <div className={hasSections ? "flex items-center justify-between px-2" : "sr-only"}>
            <h3>{t(STACKS[stack])}</h3>
            {stack === "regionInput" && <button type="button" className="cr-chip cr-small"
              disabled={!selectionToSave}
              onClick={saveRegion}>{t("prompts.style.save")}</button>}
          </div>
          <ul className="cv-layer-list" data-layer-stack={stack}>
            {members.map((layer) => {
              const kind = layer.kind;
              const enabled = kind === "regionInput" || kind === "control" ? layer.meta.enabled === true : layer.visible;
              const label = kind === "regionInput" || kind === "control" ? t(STACKS[kind]) : t(`canvas.kind.${kind}`);
              return (
                <li key={layer.id} className="cv-layer" data-visible={enabled} data-current={tab.activeLayerId === layer.id}
                  style={{ paddingInlineStart: `${layer.depth * 12}px` }}
                  draggable={!layer.locked && !layer.inheritedLock && !layer.compositeParentId && !editingLocked}
                  onDragStart={(event) => {
                    if (event.currentTarget.querySelector(".cv-layer-rename")) { event.preventDefault(); return; }
                    setDragged({ id: layer.id, incarnation: tab.incarnation });
                    setDropTarget(null);
                    event.dataTransfer.setData(LAYER_DRAG, layer.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={endDrag}
                  onDragOver={(event) => {
                    const insertion = insertionAt(event);
                    if (!dragSource || !event.dataTransfer.types.includes(LAYER_DRAG) || !canDrop(dragSource, layer.id, insertion)) {
                      setDropTarget(null);
                      return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTarget((previous) => previous?.id === layer.id && previous.insertion === insertion
                      ? previous : { id: layer.id, insertion });
                  }}
                  onDragLeave={(event) => {
                    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                    setDropTarget((previous) => previous?.id === layer.id ? null : previous);
                  }}
                  onDrop={(event) => {
                    const source = event.dataTransfer.getData(LAYER_DRAG);
                    const insertion = insertionAt(event);
                    endDrag();
                    if (dragSource !== source || !canDrop(source, layer.id, insertion)) return;
                    event.preventDefault();
                    move(source, layer.id, insertion);
                  }}>
                  {layer.id === marker && dropTarget && <span aria-hidden="true" className="cv-layer-insertion"
                    data-edge={dropTarget.insertion} style={{ insetInlineStart: `${markerDepth * 12}px` }} />}
                  <button type="button" className="cv-icon" {...named(t(enabled ? "canvas.hide" : "canvas.show", { name: layer.name }))}
                    disabled={layer.inheritedLock || !!layer.compositeParentId || editingLocked} onClick={() => patch(layer.id, { visible: !enabled })}>
                    {enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <button type="button" className="cv-icon cv-lock" {...named(t(layer.locked ? "canvas.unlock" : "canvas.lock", { name: layer.name }))}
                    disabled={layer.inheritedLock || (layer.kind === "mask" && !!layer.compositeParentId) || editingLocked}
                    onClick={() => patch(layer.id, { locked: !layer.locked })}>
                    {layer.locked ? <Lock size={14} /> : <Unlock size={14} />}
                  </button>
                  <LayerTitle layer={layer} key={tab.incarnation} pid={tab.doc.pid} doc={tab.doc.id}
                    name={/^[0-9a-f]{16,}$/i.test(layer.name) ? label : layer.name || label}
                    selected={tab.activeLayerId === layer.id}
                    locked={layer.locked || layer.inheritedLock || editingLocked}
                    choose={() => store.changeView(tab.key, { activeLayerId: layer.id })}
                    rename={name => patch(layer.id, { name })}
                    editText={button => {
                      if (layer.kind !== "text" || editingLocked) return;
                      store.changeView(tab.key, { activeLayerId: layer.id });
                      const live = useCanvas.getState().tabs[tab.key];
                      if (live?.activeLayerId === layer.id) editText.current?.(live, button);
                    }} />
                  <button type="button" className="cv-icon cv-layer-delete" {...named(t("canvas.deleteLayer", { name: layer.name }))}
                    disabled={!canDeleteLayer(tab, layer)}
                    onClick={() => run(() => store.deleteLayer(tab.key, layer.id))}><Trash2 size={14} /></button>
                  {layer.kind === "group" && <button type="button" className="cv-icon" aria-expanded={!collapsed.has(layer.id)}
                    {...named(t(collapsed.has(layer.id) ? "canvas.expandGroup" : "canvas.collapseGroup", { name: layer.name }))}
                    onClick={() => setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(layer.id)) next.delete(layer.id); else next.add(layer.id);
                      return next;
                    })}><span aria-hidden="true">{collapsed.has(layer.id) ? "▸" : "▾"}</span></button>}
                </li>
              );
            })}
          </ul>
        </section>);
        })}
      </section>
      <section className="cv-pane cv-layer-properties" aria-label={t("canvas.properties")}>
        {!historyHost && <div className="cv-pane-heading"><h2>{t("canvas.properties")}</h2></div>}
        {active?.kind === "regionInput" && typeof active.meta.prompt === "string" && <div className="grid min-w-0 gap-1">
          <div className="flex items-center justify-between gap-1">
            <label htmlFor={promptId}>{t("canvasRegion.prompt")}</label>
            <PromptVoice value={active.meta.prompt} label={t("canvasRegion.prompt")}
              fieldKey={JSON.stringify(["layer", tab.incarnation, active.id])}
              disabled={active.locked || active.inheritedLock || editingLocked}
              onChange={next => patch(active.id, { meta: { prompt: next } })} />
          </div>
          <input id={promptId} className="cr-input" value={active.meta.prompt}
            disabled={active.locked || active.inheritedLock || editingLocked}
            onChange={(event) => patch(active.id, { meta: { prompt: event.currentTarget.value } })} />
        </div>}
        <div ref={properties} data-canvas-slot="properties" />
      </section>
      {historyHost ? createPortal(timeline, historyHost) : timeline}
      {historyActions && createPortal(redo, historyActions)}
    </aside>
  );
}
