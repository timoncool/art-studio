import { useLayoutEffect, useRef, type RefObject } from "react";
import { ChevronDown, ChevronUp, GripHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import type { Bounds, Host, Operation, Point } from "./regionApi";
import { operations } from "./regionApi";
import { operationReason, type Draft, type Reason } from "./regionState";

export default function RegionBar({ host, anchor, draft, change, operation, reason, models, model, outside, run, busy, prompt, chooseWhole }: {
  host: Host; anchor: Bounds | null; draft: Draft; change: (patch: Partial<Draft>) => void;
  operation: Operation; reason: Reason | null; models: ModelCard[]; model: ModelCard | undefined; outside: boolean;
  run: () => void; busy: boolean; prompt: RefObject<HTMLInputElement | null>; chooseWhole: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ pointer: number; start: Point; offset: Point } | null>(null);
  const refineBacked = operation === "refine" || (operation !== "extend" && model !== undefined && model.caps.mask !== "native");
  const max = refineBacked ? model?.caps.max_refine_strength ?? 1 : 1;
  const strength = Math.min(draft.strength, max);
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  useLayoutEffect(() => {
    const row = box.current;
    if (!row) return;
    let animation = 0;
    const tick = () => {
      const { viewport } = host;
      const size = viewport.getBoundingClientRect();
      const height = row.offsetHeight;
      const width = row.offsetWidth;
      let x = (size.width - width) / 2;
      let y = size.height - height - 12;
      if (anchor) {
        const top = host.toViewport(anchor);
        const bottom = host.toViewport({ x: anchor.x, y: anchor.y + anchor.height });
        x = top.x;
        y = bottom.y + 12;
        if (y + height > size.height) y = top.y - height - 12;
        x += draft.offset.x;
        y += draft.offset.y;
      }
      const left = Math.max(0, Math.min(x, size.width - width));
      const top = Math.max(0, Math.min(y, size.height - height));
      row.style.transform = `translate(${left}px, ${top}px)`;
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, [host, anchor, draft.offset]);
  useLayoutEffect(() => {
    if (!draft.collapsed) return;
    if (box.current?.contains(document.activeElement)) grip.current?.focus();
  }, [draft.collapsed]);

  return (
    <div ref={box} className="region-bar" data-region-ui data-key-area="canvas" role="group" aria-label={t("canvasRegion.bar")}>
      {anchor && <button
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
      ><GripHorizontal size={16} aria-hidden /></button>}
      <button ref={grip} type="button" className="region-icon" aria-expanded={!draft.collapsed}
        aria-label={t(draft.collapsed ? "canvasRegion.expand" : "canvasRegion.collapse")}
        onClick={() => change({ collapsed: !draft.collapsed })}>
        {draft.collapsed ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
      </button>
      {!draft.collapsed && <>
        <input ref={prompt} className="region-words" value={draft.words} placeholder={t("canvasRegion.prompt")}
          aria-label={t("canvasRegion.prompt")} onChange={(event) => change({ words: event.currentTarget.value })} />
        <select aria-label={t("canvasRegion.model")} value={model?.id ?? ""} onChange={(event) => change({ model: event.currentTarget.value })}>
          <option value="" disabled>{t("canvasRegion.reason.chooseModel")}</option>
          {models.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select>
        {!outside && <div className="region-strength">
          <label>{t("canvasRegion.strength")}<input type="range" min={0.01} max={max} step={0.01} value={strength}
            onChange={(event) => change({ strength: event.currentTarget.valueAsNumber })} /></label>
          <input type="number" min={0.01} max={max} step={0.01} value={strength} aria-label={t("canvasRegion.strength")}
            onChange={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) change({ strength: event.currentTarget.valueAsNumber }); }} />
          <output>{number.format(strength)}</output>
        </div>}
        <select aria-label={t("canvasRegion.operation")} value={operation}
          onChange={(event) => change({ operation: event.currentTarget.value as Operation })}>
          {operations.map((candidate) => {
            const problem = operationReason(candidate, model, draft.words, outside, anchor);
            return <option key={candidate} value={candidate} disabled={problem !== null && candidate !== operation}>
              {t(`canvasRegion.verb.${candidate}`)}{problem && ` — ${t(`canvasRegion.reason.${problem}`)}`}
            </option>;
          })}
        </select>
        <button type="button" className="region-primary" disabled={busy || reason !== null} onClick={run}>{t(`canvasRegion.verb.${operation}`)}</button>
        {reason && <span className="region-reason" role="status">{t(`canvasRegion.reason.${reason}`)}</span>}
        {chooseWhole && <button type="button" disabled={busy} onClick={chooseWhole}>{t("canvasRegion.chooseWhole")}</button>}
      </>}
    </div>
  );
}
