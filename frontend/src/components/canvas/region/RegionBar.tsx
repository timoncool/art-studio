import PromptVoice from "../../voice/PromptVoice";
import { useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";
import { pageZoom, UI_SCALE_EVENT } from "../../../lib/uiScale";
import { ChevronDown, ChevronUp, GripHorizontal, PanelBottom, PanelsTopLeft, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import type { Bounds, Host, Operation, Point } from "./regionApi";
import RegionSettings from "./RegionSettings";
import OperationSelector from "./OperationSelector";
import { inpaintChoice, inpaintReady, regionBarPosition, regionMethod, regionPreset, usesLocalPrompt, type Draft, type Reason } from "./regionState";

const EDGE = 6;
function floatingPosition(row: HTMLElement, offset: Point, viewport: HTMLElement) {
  const zoom = pageZoom();
  const rect = viewport.getBoundingClientRect();
  const anchor = rect.width && rect.height ? {
    x: rect.left / zoom - EDGE, y: rect.top / zoom - EDGE,
    width: rect.width / zoom, height: rect.height / zoom,
  } : undefined;
  return regionBarPosition({
    width: Math.max(0, Math.floor(window.innerWidth / zoom) - EDGE * 2),
    height: Math.max(0, Math.floor(window.innerHeight / zoom) - EDGE * 2),
  }, { width: row.offsetWidth, height: row.offsetHeight }, offset, anchor);
}

function InpaintModel({ cards, selected, value, set, busy }: {
  cards: ModelCard[]; selected: string | null; value: string; set: (id: string) => void; busy: boolean;
}) {
  const { t } = useTranslation();
  const auto = inpaintChoice(cards, selected);
  const actual = inpaintChoice(cards, selected, value);
  const method = (card: ModelCard) => {
    if (card.place === "cloud") return "OpenRouter · " + t("canvasRegion.inpaint.software");
    const route = regionMethod(card.caps);
    const key = route === "marked_reference" || route === "reference_only" ? route
      : card.inpaint ?? (route === "native_mask" ? "native" : "software");
    return t(`canvasRegion.inpaint.${key}`);
  };
  const reason = value ? "manual" : actual?.id === selected ? "current"
    : actual?.inpaint === "dedicated" ? "preferred" : "fallback";
  const title = actual && inpaintReady(actual)
    ? `${actual.name} · ${method(actual)}. ${t(`canvasRegion.inpaint.${reason}`)}`
    : t("canvasRegion.reason.modelUnavailable");
  return <select className="region-model" data-inpaint aria-label={t("canvasRegion.model")}
    value={value} title={title} aria-description={title} onChange={event => set(event.currentTarget.value)} disabled={busy}>
    <option value="">{t("canvasRegion.context.auto")} · {auto?.name ?? t("canvasRegion.reason.chooseModel")}</option>
    {value && (!actual || !inpaintReady(actual)) &&
      <option disabled value={value}>{actual?.name ?? value} · {t("canvasRegion.reason.modelUnavailable")}</option>}
    {cards.filter(inpaintReady).map(card => <option key={card.id} value={card.id}>{card.name} · {method(card)}</option>)}
  </select>;
}

export default function RegionBar({ box: forwardedBox, host, docked, toggleDock, savedPrompt, launching, reasonFor, anchor, draft, change, operation, reason, models, model, createModel, outside, run, busy, prompt, chooseWhole }: {
  createModel: string | null;
  box: RefObject<HTMLDivElement | null>; host: Host; docked: boolean; toggleDock: (() => void) | null; savedPrompt: boolean; launching: boolean; reasonFor: (op: Operation) => Reason | null; anchor: Bounds | null; draft: Draft; change: (patch: Partial<Draft>) => void;
  operation: Operation; reason: Reason | null; models: ModelCard[]; model: ModelCard | undefined; outside: boolean;
  run: () => void; busy: boolean; prompt: RefObject<HTMLInputElement | null>; chooseWhole: (() => void) | null;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(forwardedBox, () => box.current, []);
  const offsetWithinView = (offset: Point) => {
    const row = box.current;
    return row ? floatingPosition(row, offset, host.viewport).offset : offset;
  };
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ pointer: number; start: Point; offset: Point } | null>(null);
  const method = model && regionMethod(model.caps);
  const framing = host.tool === "frame";
  const grouped = usesLocalPrompt(model);
  const referenceOnly = !framing && !outside && method === "reference_only";
  useLayoutEffect(() => {
    const row = box.current;
    if (!row || docked) return;
    const tick = () => {
      const available = host.viewport.getBoundingClientRect().width / pageZoom();
      if (available > 0) row.style.setProperty("--region-start-width", Math.max(200, available - 2 * EDGE) + "px");
      const { left, top } = floatingPosition(row, draft.offset, host.viewport);
      row.style.transform = `translate(${left + EDGE}px, ${top + EDGE}px)`;
    };
    tick();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(tick) : null;
    observer?.observe(row);
    observer?.observe(host.viewport);
    window.addEventListener("resize", tick);
    window.addEventListener(UI_SCALE_EVENT, tick);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", tick);
      window.removeEventListener(UI_SCALE_EVENT, tick);
    };
  }, [draft.offset, docked, host.viewport]);
  useLayoutEffect(() => {
    if (!draft.collapsed) return;
    if (box.current?.contains(document.activeElement)) grip.current?.focus();
  }, [draft.collapsed]);

  return (
    <div ref={box} className="region-bar" data-frame={framing || undefined} data-docked={docked} data-region-ui data-key-area="canvas" role="group" aria-label={t("canvasRegion.bar")}>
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
        onPointerUp={event => { if (drag.current?.pointer === event.pointerId) drag.current = null; }}
        onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) drag.current = null; }}
        onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) drag.current = null; }}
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
        {framing ? (
          <span className="region-prompt-source">{t(draft.words.trim() ? "canvasRegion.mainPrompt" : "canvasRegion.noMainPrompt")}</span>
        ) : <>
          <input ref={prompt} readOnly={savedPrompt} className="region-words" value={draft.words} placeholder={t("canvasRegion.prompt")}
            aria-label={t("canvasRegion.prompt")} onChange={(event) => change({ words: event.currentTarget.value })} />
          {!savedPrompt && <PromptVoice value={draft.words} label={t("canvasRegion.prompt")} onChange={next => change({ words: next })}
            fieldKey={JSON.stringify(["region", host.doc.pid, host.doc.id, host.activeLayerId, draft.operation, anchor])} />}
          <OperationSelector key={model?.id} operation={operation} grouped={grouped} reasonFor={reasonFor}
            select={(value) => {
              change(regionPreset(value, draft.area));
              if (!savedPrompt && reasonFor(value) === "needPrompt") prompt.current?.focus();
            }} />
          <button type="button" className="region-primary" aria-label={t("canvasRegion.generate")}
            title={t("canvasRegion.generate")} disabled={busy || reason !== null} onClick={run} aria-busy={launching}>
            <Sparkles size={16} aria-hidden />
          </button>
        </>}
        {framing ? <select className="region-model" aria-label={t("canvasRegion.model")} value={model?.id ?? ""} onChange={(event) => change({ frameModel: event.currentTarget.value })}>
          <option value="" disabled>{t("canvasRegion.reason.chooseModel")}</option>
          {models.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select> : <InpaintModel cards={models} selected={createModel} value={draft.model} busy={busy}
          set={id => change({ model: id, frameModel: draft.frameModel ?? draft.model })} />}
        {framing && <button type="button" className="region-primary" title={t("canvasRegion.outcome.extend")} disabled={busy || reason !== null}
          onClick={run} aria-busy={launching}>
          <span>{t("canvasRegion.verb.extend")}</span>
        </button>}
        {!framing && !outside && model && <RegionSettings model={model} draft={draft} change={change} />}
        {referenceOnly && !reason && <span className="region-reason region-quiet" role="status">{t("canvasRegion.referenceOnly")}</span>}
        {framing && reason === "frameInvalid" && !outside
          ? <span className="region-reason region-quiet" role="status">{t("canvasRegion.dragEdge")}</span>
          : reason && <span className="region-reason" role="status">{t(`canvasRegion.reason.${reason}`)}</span>}
        {chooseWhole && <button type="button" disabled={busy} onClick={chooseWhole}>{t("canvasRegion.chooseWhole")}</button>}
      </>}
    </div>
  );
}
