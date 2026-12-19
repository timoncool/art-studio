import { useLayoutEffect, useRef, type RefObject } from "react";
import { ChevronDown, ChevronUp, GripHorizontal, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import type { Bounds, Host, Operation, Point } from "./regionApi";
import { operations } from "./regionApi";
import { operationReason, regionMethod, type Draft, type Reason } from "./regionState";

export default function RegionBar({ host, savedPrompt, launching, points, anchor, draft, change, operation, reason, models, model, outside, run, busy, prompt, chooseWhole }: {
  host: Host; savedPrompt: boolean; launching: boolean; points: boolean; anchor: Bounds | null; draft: Draft; change: (patch: Partial<Draft>) => void;
  operation: Operation; reason: Reason | null; models: ModelCard[]; model: ModelCard | undefined; outside: boolean;
  run: () => void; busy: boolean; prompt: RefObject<HTMLInputElement | null>; chooseWhole: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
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
    if (!row) return;
    const { viewport } = host;
    const tick = () => {
      const size = viewport.getBoundingClientRect();
      const height = row.offsetHeight;
      const width = row.offsetWidth;
      const x = (size.width - width) / 2 + draft.offset.x;
      const y = size.height - height - 12 + draft.offset.y;
      const left = Math.max(0, Math.min(x, size.width - width));
      const top = Math.max(0, Math.min(y, size.height - height));
      row.style.transform = `translate(${left}px, ${top}px)`;
    };
    tick();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(tick);
    observer.observe(viewport);
    observer.observe(row);
    return () => observer.disconnect();
  }, [host, draft.offset]);
  useLayoutEffect(() => {
    if (!draft.collapsed) return;
    if (box.current?.contains(document.activeElement)) grip.current?.focus();
  }, [draft.collapsed]);

  return (
    <div ref={box} className="region-bar" data-region-ui data-key-area="canvas" role="group" aria-label={t("canvasRegion.bar")}>
      <button
        type="button" className="region-icon region-grip" aria-label={t("canvasRegion.drag")} title={t("canvasRegion.drag")}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: draft.offset };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointer !== event.pointerId) return;
          change({ offset: { x: current.offset.x + event.clientX - current.start.x, y: current.offset.y + event.clientY - current.start.y } });
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onClick={(event) => { if (event.detail === 0) change({ offset: { x: 0, y: 0 } }); }}
        onKeyDown={(event) => {
          const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key];
          if (!delta) return;
          event.preventDefault();
          change({ offset: { x: draft.offset.x + delta[0], y: draft.offset.y + delta[1] } });
        }}
      ><GripHorizontal size={16} aria-hidden /></button>
      <button ref={grip} type="button" className="region-icon" aria-expanded={!draft.collapsed}
        aria-label={t(draft.collapsed ? "canvasRegion.expand" : "canvasRegion.collapse")}
        onClick={() => change({ collapsed: !draft.collapsed })}>
        {draft.collapsed ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
      </button>
      {!draft.collapsed && <>
        <input ref={prompt} readOnly={savedPrompt} className="region-words" value={draft.words} placeholder={t("canvasRegion.prompt")}
          aria-label={t("canvasRegion.prompt")} onChange={(event) => change({ words: event.currentTarget.value })} />
        <select aria-label={t("canvasRegion.model")} value={model?.id ?? ""} onChange={(event) => change({ model: event.currentTarget.value })}>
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
        <select aria-label={t("canvasRegion.operation")} value={operation}
          onChange={(event) => change({ operation: event.currentTarget.value as Operation })}>
          {operations.map((candidate) => {
            const problem = operationReason(candidate, model, draft.words, outside, anchor, points);
            return <option key={candidate} value={candidate} disabled={problem !== null && candidate !== operation} title={problem ? t(`canvasRegion.reason.${problem}`) : undefined}>
              {t(`canvasRegion.verb.${candidate}`)}
            </option>;
          })}
        </select>
        <button type="button" className="region-primary" disabled={busy || reason !== null} onClick={run} aria-busy={launching}>
          <span>{t(`canvasRegion.verb.${operation}`)}</span>
          {launching && <LoaderCircle size={16} aria-hidden />}
        </button>
        {referenceOnly && !reason && <span className="region-reason region-quiet" role="status">{t("canvasRegion.referenceOnly")}</span>}
        {reason && <span className="region-reason" role="status">{t(`canvasRegion.reason.${reason}`)}</span>}
        {chooseWhole && <button type="button" disabled={busy} onClick={chooseWhole}>{t("canvasRegion.chooseWhole")}</button>}
      </>}
    </div>
  );
}
