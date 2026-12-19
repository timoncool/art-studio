import { useLayoutEffect, useRef, type RefObject } from "react";
import { pageZoom } from "../../../lib/uiScale";
import { ChevronDown, ChevronUp, GripHorizontal, LoaderCircle, PanelBottom, PanelsTopLeft, ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import type { Bounds, Host, Operation, Point } from "./regionApi";
import { operations } from "./regionApi";
import { operationReason, regionBarPosition, regionMethod, type Draft, type Reason } from "./regionState";

export default function RegionBar({ host, docked, toggleDock, savedPrompt, launching, points, anchor, draft, change, operation, reason, models, model, outside, run, busy, prompt, chooseWhole }: {
  host: Host; docked: boolean; toggleDock: (() => void) | null; savedPrompt: boolean; launching: boolean; points: boolean; anchor: Bounds | null; draft: Draft; change: (patch: Partial<Draft>) => void;
  operation: Operation; reason: Reason | null; models: ModelCard[]; model: ModelCard | undefined; outside: boolean;
  run: () => void; busy: boolean; prompt: RefObject<HTMLInputElement | null>; chooseWhole: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const offsetWithinView = (offset: Point) => {
    const row = box.current;
    return row ? regionBarPosition({ width: host.viewport.clientWidth, height: host.viewport.clientHeight },
      { width: row.offsetWidth, height: row.offsetHeight }, offset).offset : offset;
  };
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ pointer: number; start: Point; offset: Point } | null>(null);
  const method = model && regionMethod(model.caps);
  const referenceOnly = !outside && method === "reference_only";
  const strengthLabel = referenceOnly ? t("canvasRegion.opacity") : t("canvasRegion.strength");
  const max = method === "img2img" ? model?.caps.max_refine_strength ?? 1 : 1;
  const strength = Math.min(draft.strength, max);
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  useLayoutEffect(() => {
    const row = box.current;
    if (!row || docked) return;
    const { viewport } = host;
    const tick = () => {
      const size = { width: viewport.clientWidth, height: viewport.clientHeight };
      const height = row.offsetHeight;
      const width = row.offsetWidth;
      const { left, top } = regionBarPosition(size, { width, height }, draft.offset);
      row.style.transform = `translate(${left}px, ${top}px)`;
    };
    tick();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(tick);
    observer.observe(viewport);
    observer.observe(row);
    return () => observer.disconnect();
  }, [host, draft.offset, docked]);
  useLayoutEffect(() => {
    if (!draft.collapsed) return;
    if (box.current?.contains(document.activeElement)) grip.current?.focus();
  }, [draft.collapsed]);

  return (
    <div ref={box} className="region-bar" data-docked={docked} data-region-ui data-key-area="canvas" role="group" aria-label={t("canvasRegion.bar")}>
      {toggleDock && <button type="button" className="region-icon" data-region-dock onClick={toggleDock}
        aria-label={t(docked ? "frame.panel.detach" : "canvasRegion.dockBar")}
        title={t(docked ? "frame.panel.detach" : "canvasRegion.dockBar")}>
        {docked ? <PanelsTopLeft size={16} aria-hidden /> : <PanelBottom size={16} aria-hidden />}
      </button>}
      {!docked && <button
        type="button" className="region-icon region-grip" aria-label={t("canvasRegion.drag")} title={t("canvasRegion.drag")}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: offsetWithinView(draft.offset) };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointer !== event.pointerId) return;
          const offset = offsetWithinView({ x: current.offset.x + (event.clientX - current.start.x) / pageZoom(), y: current.offset.y + (event.clientY - current.start.y) / pageZoom() });
          drag.current = { pointer: current.pointer, start: { x: event.clientX, y: event.clientY }, offset };
          change({ offset });
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onClick={(event) => { if (event.detail === 0) change({ offset: { x: 0, y: 0 } }); }}
        onKeyDown={(event) => {
          const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key];
          if (!delta) return;
          event.preventDefault();
          const current = offsetWithinView(draft.offset);
          change({ offset: offsetWithinView({ x: current.x + delta[0], y: current.y + delta[1] }) });
        }}
      ><GripHorizontal size={16} aria-hidden /></button>}
      <button ref={grip} type="button" className="region-icon" aria-expanded={!draft.collapsed}
        aria-label={t(draft.collapsed ? "canvasRegion.expand" : "canvasRegion.collapse")}
        onClick={() => change({ collapsed: !draft.collapsed })}>
        {draft.collapsed ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
      </button>
      {!draft.collapsed && <>
        <input ref={prompt} readOnly={savedPrompt} className="region-words" value={draft.words} placeholder={t("canvasRegion.prompt")}
          aria-label={t("canvasRegion.prompt")} onChange={(event) => change({ words: event.currentTarget.value })} />
        <select className="region-operation" aria-label={t("canvasRegion.operation")} value={operation}
          onChange={(event) => change({ operation: event.currentTarget.value as Operation })}>
          {operations.map((candidate) => {
            const problem = operationReason(candidate, model, draft.words, outside, anchor, points);
            return <option key={candidate} value={candidate} disabled={problem !== null && candidate !== operation} title={problem ? t(`canvasRegion.reason.${problem}`) : undefined}>
              {t(`canvasRegion.verb.${candidate}`)}
            </option>;
          })}
        </select>
        <button type="button" className="region-primary" aria-label={t(`canvasRegion.verb.${operation}`)}
          title={t(`canvasRegion.verb.${operation}`)} disabled={busy || reason !== null} onClick={run} aria-busy={launching}>
          {launching ? <LoaderCircle size={16} aria-hidden /> : <ArrowUp size={16} aria-hidden />}
        </button>
        <select className="region-model" aria-label={t("canvasRegion.model")} value={model?.id ?? ""} onChange={(event) => change({ model: event.currentTarget.value })}>
          <option value="" disabled>{t("canvasRegion.reason.chooseModel")}</option>
          {models.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select>
        {!outside && <div className="region-strength">
          <label>{strengthLabel}<input type="range" min={0.01} max={max} step={0.01} value={strength}
            onChange={(event) => change({ strength: event.currentTarget.valueAsNumber })} /></label>
          <input type="number" min={0.01} max={max} step={0.01} value={strength} aria-label={strengthLabel}
            onChange={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) change({ strength: event.currentTarget.valueAsNumber }); }} />
          <output>{number.format(strength)}</output>
        </div>}
        {referenceOnly && !reason && <span className="region-reason region-quiet" role="status">{t("canvasRegion.referenceOnly")}</span>}
        {reason && <span className="region-reason" role="status">{t(`canvasRegion.reason.${reason}`)}</span>}
        {chooseWhole && <button type="button" disabled={busy} onClick={chooseWhole}>{t("canvasRegion.chooseWhole")}</button>}
      </>}
    </div>
  );
}
