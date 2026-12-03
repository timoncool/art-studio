import { useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Redo2, Undo2, Unlock } from "lucide-react";
import { named } from "../../lib/a11y";
import { documentApi } from "./canvasApi";
import { compositeOps, isAttachedFilter } from "./canvasPixels";
import { canMoveLayer, useCanvas, type CanvasTab, type LayerInsertion } from "./canvasStore";
import type { HistoryStep } from "./canvasTypes";
import { canCheckoutHistory, checkoutHistory, historyRows, historyTarget } from "./historyRows";
import CanvasAdjustment from "./adjustments/CanvasAdjustment";
import TextLayers from "./adjust/TextLayers";

const LAYER_DRAG = "application/x-art-canvas-layer";
const REASONS = ["open", "import", "edit", "clear", "discard", "recovery"] as const;

function insertionAt(event: DragEvent<HTMLLIElement>): LayerInsertion {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? "before" : "after";
}

export default function CanvasLayers({ tab, properties }: { tab: CanvasTab; properties: (element: HTMLElement | null) => void }) {
  const { t, i18n } = useTranslation();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<{ id: string; incarnation: CanvasTab["incarnation"] } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; insertion: LayerInsertion } | null>(null);
  const store = useCanvas.getState();
  const editingLocked = tab.transitioning || !!tab.pendingStroke;
  const active = tab.layers.find((one) => one.id === tab.activeLayerId);
  const siblings = active?.siblings;
  const position = active && siblings ? siblings.indexOf(active.id) : -1;
  const moveBlocked = !active || active.locked || active.inheritedLock || !!active.compositeParentId || editingLocked;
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
  const history = historyRows(tab);
  const historyBlocked = !canCheckoutHistory(tab);
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "medium" });
  const historyItem = (step: HistoryStep, state?: "current" | "ancestor" | "undone") => {
    const reason = REASONS.find((one) => one === step.reason);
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
  let hiddenDepth: number | null = null;
  const rows: CanvasTab["layers"] = [];
  for (const layer of tab.layers) {
    if (hiddenDepth !== null && layer.depth > hiddenDepth) continue;
    hiddenDepth = collapsed.has(layer.id) ? layer.depth : null;
    rows.push(layer);
  }
  let markerIndex = -1;
  let markerDepth = 0;
  if (dragSource && dropTarget && canMoveLayer(tab, dragSource, dropTarget.id, dropTarget.insertion)) {
    markerIndex = rows.findIndex((layer) => layer.id === dropTarget.id);
    if (markerIndex !== -1) {
      markerDepth = rows[markerIndex].depth;
      if (dropTarget.insertion === "after") {
        // A group occupies one sibling position, including its visible descendants.
        while (markerIndex + 1 < rows.length && rows[markerIndex + 1].depth > markerDepth) markerIndex++;
      }
    }
  }
  return (
    <aside className="cv-inspector" aria-label={t("canvas.inspector")}>
      <section className="cv-pane" aria-label={t("canvas.layers")}>
        <div className="cv-pane-heading">
          <h2>{t("canvas.layers")}</h2>
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.up"))}
            disabled={moveBlocked || position < 1}
            onClick={() => { if (active && siblings) move(active.id, siblings[position - 1], "before"); }}><ArrowUp size={14} /></button>
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.down"))}
            disabled={moveBlocked || !siblings || position >= siblings.length - 1}
            onClick={() => { if (active && siblings) move(active.id, siblings[position + 1], "after"); }}><ArrowDown size={14} /></button>
        </div>
        <CanvasAdjustment key={tab.incarnation} tab={tab} />
        <TextLayers key={`text-${tab.incarnation}`} tab={tab} />
        <ul className="cv-layer-list">
          {rows.map((layer, index) => (
            <li key={layer.id} className="cv-layer" data-current={tab.activeLayerId === layer.id}
              style={{ paddingInlineStart: `${layer.depth * 12}px` }}
              draggable={!layer.locked && !layer.inheritedLock && !layer.compositeParentId && !editingLocked}
              onDragStart={(event) => {
                setDragged({ id: layer.id, incarnation: tab.incarnation });
                setDropTarget(null);
                event.dataTransfer.setData(LAYER_DRAG, layer.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={endDrag}
              onDragOver={(event) => {
                const insertion = insertionAt(event);
                if (!dragSource || !event.dataTransfer.types.includes(LAYER_DRAG) || !canMoveLayer(tab, dragSource, layer.id, insertion)) {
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
                if (dragSource !== source || !canMoveLayer(tab, source, layer.id, insertion)) return;
                event.preventDefault();
                move(source, layer.id, insertion);
              }}>
              {index === markerIndex && dropTarget && <span aria-hidden="true" className="cv-layer-insertion"
                data-edge={dropTarget.insertion} style={{ insetInlineStart: `${markerDepth * 12}px` }} />}
              <button type="button" className="cv-icon" {...named(t(layer.visible ? "canvas.hide" : "canvas.show", { name: layer.name }))}
                disabled={layer.inheritedLock || !!layer.compositeParentId || editingLocked} onClick={() => patch(layer.id, { visible: !layer.visible })}>
                {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <button type="button" className="cv-icon" {...named(t(layer.locked ? "canvas.unlock" : "canvas.lock", { name: layer.name }))}
                disabled={layer.inheritedLock || (layer.kind === "mask" && !!layer.compositeParentId) || editingLocked}
                onClick={() => patch(layer.id, { locked: !layer.locked })}>
                {layer.locked ? <Lock size={14} /> : <Unlock size={14} />}
              </button>
              <button type="button" className="cv-layer-name" aria-pressed={tab.activeLayerId === layer.id}
                onClick={() => store.changeView(tab.key, { activeLayerId: layer.id })}>
                {layer.kind === "filter" && <span aria-hidden="true">↳ </span>}
                {layer.name || t(`canvas.kind.${layer.kind}`)}
              </button>
              {layer.kind === "group" && <button type="button" className="cv-icon" aria-expanded={!collapsed.has(layer.id)}
                {...named(t(collapsed.has(layer.id) ? "canvas.expandGroup" : "canvas.collapseGroup", { name: layer.name }))}
                onClick={() => setCollapsed((previous) => {
                  const next = new Set(previous);
                  if (next.has(layer.id)) next.delete(layer.id); else next.add(layer.id);
                  return next;
                })}><span aria-hidden="true">{collapsed.has(layer.id) ? "▸" : "▾"}</span></button>}
            </li>
          ))}
        </ul>
      </section>
      <section className="cv-pane" aria-label={t("canvas.properties")}>
        <div className="cv-pane-heading"><h2>{t("canvas.properties")}</h2></div>
        {active && (
          <div className="cv-property-fields" key={active.id}>
            <label>{t("canvas.name")}
              <input key={active.name} className="cr-input" defaultValue={active.name} disabled={active.locked || active.inheritedLock || editingLocked}
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  if (name && name !== active.name) patch(active.id, { name });
                  else event.currentTarget.value = active.name;
                }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
            </label>
            {isAttachedFilter(active) ? <small>{t("canvas.filterCompositing")}</small> : <>
              <label>{t("canvas.opacity")}
                <input key={active.opacity} className="cr-input" type="number" min={0} max={100} step={1} defaultValue={Math.round(100 * active.opacity)}
                  disabled={active.locked || active.inheritedLock || !!active.compositeParentId || editingLocked} onBlur={(event) => {
                    const field = event.currentTarget;
                    const value = field.valueAsNumber;
                    if (field.validity.valid && Number.isFinite(value) && value !== Math.round(active.opacity * 100)) patch(active.id, { opacity: value / 100 });
                    else field.value = String(Math.round(active.opacity * 100));
                  }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
              </label>
              <label>{t("canvas.blend")}
                <select className="cr-input" value={active.node.op}
                  disabled={active.locked || active.inheritedLock || !!active.compositeParentId || active.meta.compositeResult === true || editingLocked}
                  onChange={(event) => patch(active.id, { op: event.target.value })}>
                  {!compositeOps.has(active.node.op) && <option value={active.node.op}>{active.node.op}</option>}
                  {[...compositeOps].map(([op, name]) => <option key={op} value={op}>{t(`canvas.blends.${name}`)}</option>)}
                </select>
              </label>
            </>}
          </div>
        )}
        <div ref={properties} data-canvas-slot="properties" />
      </section>
      <section className="cv-pane" aria-label={t("canvas.history")}>
        <div className="cv-pane-heading">
          <h2>{t("canvas.history")}</h2>
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.undo"))} disabled={historyBlocked || !historyTarget(tab, "undo")}
            onClick={() => checkoutHistory(tab, { direction: "undo" })}><Undo2 size={14} /></button>
          <button type="button" className="cr-chip cr-small" {...named(t("canvas.redo"))} disabled={historyBlocked || !historyTarget(tab, "redo")}
            onClick={() => checkoutHistory(tab, { direction: "redo" })}><Redo2 size={14} /></button>
        </div>
        {history.children.length > 1 && <div className="cv-history-subset"><b>{t("canvas.branches")}</b><ul>{history.children.map((step) => historyItem(step, "undone"))}</ul></div>}
        {history.points.length > 0 && <div className="cv-history-subset"><b>{t("canvas.recovery")}</b><ul>{history.points.map((step) => historyItem(step))}</ul></div>}
        <ul>{history.steps.map(({ step, state }) => historyItem(step, state))}</ul>
      </section>
    </aside>
  );
}
