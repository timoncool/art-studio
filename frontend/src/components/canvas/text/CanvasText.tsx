import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Type } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCanvas, type CanvasTab } from "../canvasStore";
import type { CanvasAddonProps } from "../canvasTypes";
import { applyText, fontFamilies, stageText } from "../adjust/adjustApi";
import { DEFAULT_TEXT, readText, startTextSession, type TextDraft, type TextSession, type TextStyle } from "../adjust/adjustState";
import { scaledTextStyle, TEXT_SIZE_RANGE } from "./textOverlay";
import "./text.css";

const DEBOUNCE_MS = 350;

export default function CanvasText({ host, slots }: CanvasAddonProps) {
  const { t } = useTranslation();
  const tab = useCanvas((state) => (state.active ? state.tabs[state.active] : undefined));
  const [draft, setDraft] = useState<TextDraft | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [families, setFamilies] = useState<string[] | null>(null);
  const session = useRef<TextSession | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const current = useRef<TextDraft | null>(null);
  const latest = useRef(host);
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const scaleDrag = useRef<{ pointer: number; startX: number; boxWidth: number; size: number } | null>(null);
  const opened = draft !== null;
  useLayoutEffect(() => { latest.current = host; });

  useLayoutEffect(() => {
    if (opened && host.tool === "text") area.current?.focus({ preventScroll: true });
  }, [opened, host.tool]);

  const update = useCallback((next: TextDraft | null) => {
    current.current = next;
    setDraft(next);
  }, []);

  const close = useCallback(() => {
    session.current?.cancel();
    session.current = null;
    update(null);
    setProblem(null);
  }, [update]);

  const open = useCallback((live: CanvasTab, layerId: string | null, next: TextDraft) => {
    try {
      session.current?.cancel();
      session.current = startTextSession(live, layerId);
      update(next);
      setProblem(null);
    } catch (error) {
      setProblem(error);
    }
  }, [update]);

  const activate = () => {
    if (host.tool === "text") return;
    host.setTool("text");
    session.current?.cancel();
    session.current = null;
    update(null);
    const layer = tab?.layers.find((one) => one.id === tab.activeLayerId && one.kind === "text");
    const saved = layer ? readText(layer) : null;
    if (tab && layer && saved) open(tab, layer.id, saved);
  };

  useEffect(() => {
    const active = session.current;
    if (!opened || !active) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([active.signal, controller.signal]);
    void fontFamilies(signal).then(
      (names) => { if (!signal.aborted) setFamilies(names.length ? names : null); },
      () => { if (!signal.aborted) setFamilies(null); },
    );
    return () => controller.abort();
  }, [opened]);

  useEffect(() => {
    if (!draft || !draft.text.trim()) return;
    const { setBusy: markBusy } = latest.current;
    markBusy(true);
    let cancelled = false;
    const timer = setTimeout(() => {
      queue.current = queue.current.then(async () => {
        const next = current.current;
        const active = session.current;
        if (cancelled || !next || !active || !next.text.trim()) {
          if (!cancelled) markBusy(false);
          return;
        }
        setBusy(true);
        setProblem(null);
        try {
          const snapshot = await stageText(active, next);
          if (cancelled || active !== session.current) return;
          const key = active.tab.key;
          const before = new Set(useCanvas.getState().tabs[key].layers.map((layer) => layer.id));
          await applyText(active, snapshot);
          if (active !== session.current) return;
          const live = useCanvas.getState().tabs[key];
          const id = active.layerId ?? live.layers.find((layer) => !before.has(layer.id))?.id ?? null;
          session.current = id ? startTextSession(live, id) : null;
        } catch (error) {
          if (!active.signal.aborted) setProblem(error);
        } finally {
          if (!cancelled) markBusy(false);
          setBusy(false);
        }
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      markBusy(false);
    };
  }, [draft]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let animation = 0;
    const tick = () => {
      const next = current.current;
      if (!next) return;
      const start = latest.current.toViewport(next.anchor);
      const end = latest.current.toViewport({ x: next.anchor.x + next.boxWidth, y: next.anchor.y });
      const scale = (end.x - start.x) / next.boxWidth;
      element.style.transform = `translate(${start.x}px, ${start.y}px)`;
      element.style.width = `${next.boxWidth * scale}px`;
      element.style.fontSize = `${next.style.size * scale}px`;
      element.style.letterSpacing = `${next.style.tracking * scale}px`;
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, [opened]);

  useLayoutEffect(() => {
    const viewport = host.viewport;
    const down = (event: PointerEvent) => {
      if (host.tool !== "text" || session.current || event.button !== 0 || event.defaultPrevented || !tab) return;
      if (event.target instanceof Element && event.target.closest("[data-canvas-text-ui]")) return;
      const at = latest.current.toDocument(event.clientX, event.clientY);
      event.preventDefault();
      open(tab, null, {
        text: "", boxWidth: Math.min(480, tab.doc.width), style: { ...DEFAULT_TEXT },
        anchor: { x: Math.round(at.x), y: Math.round(at.y) },
      });
    };
    viewport.addEventListener("pointerdown", down);
    return () => viewport.removeEventListener("pointerdown", down);
  }, [host.viewport, host.tool, tab, open]);

  useEffect(() => () => { session.current?.cancel(); }, []);

  const style = (values: Partial<TextStyle>) => {
    const next = current.current;
    if (next) update({ ...next, style: { ...next.style, ...values } });
  };
  const scale = () => {
    const origin = latest.current.toViewport({ x: 0, y: 0 });
    return latest.current.toViewport({ x: 1, y: 0 }).x - origin.x;
  };

  return <>
    {createPortal(<div className="cv-text-rail" data-key-area="canvas" role="group" aria-label={t("canvas.tool.text")}>
      <button type="button" aria-label={t("canvas.tool.text")} aria-pressed={host.tool === "text"} onClick={activate}>
        <Type size={17} aria-hidden />
      </button>
    </div>, slots.rail)}
    {draft && host.tool === "text" && createPortal(<div className="cv-text-options" data-canvas-text-ui data-key-area="canvas">
      <label>{t("canvas.text.family")}
        <select className="cr-input" value={draft.style.family} onChange={(event) => style({ family: event.currentTarget.value })}>
          {[...new Set([draft.style.family, ...(families ?? [])])].map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>{t("canvas.text.colour")}
        <input type="color" value={draft.style.colour} onChange={(event) => style({ colour: event.currentTarget.value })} />
      </label>
      <label>{t("canvas.text.size")}
        <input className="cr-input" type="number" min={TEXT_SIZE_RANGE.min} max={TEXT_SIZE_RANGE.max} step={1} value={draft.style.size}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (event.currentTarget.validity.valid && Number.isFinite(value)) style({ size: value });
          }} />
      </label>
      <label>{t("canvas.text.weight")}
        <input className="cr-input" type="number" min={100} max={900} step={100} value={draft.style.weight}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (event.currentTarget.validity.valid && Number.isFinite(value)) style({ weight: value });
          }} />
      </label>
      {busy && <span role="status">{t("canvas.working")}</span>}
      {problem != null && <span role="alert">{t("canvas.text.failed", {
        code: problem instanceof Error && "code" in problem ? String((problem as { code?: unknown }).code) : "canvas_operation_failed",
      })}</span>}
    </div>, slots.options)}
    {draft && host.tool === "text" && createPortal(<div ref={box} className="cv-text-box" data-canvas-text-ui data-canvas-tools-ui
      style={{
        fontFamily: draft.style.family, fontWeight: draft.style.weight, fontStyle: draft.style.italic ? "italic" : "normal",
        lineHeight: draft.style.lineSpacing, textAlign: draft.style.align, color: draft.style.colour,
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}>
      <textarea ref={area} className="cv-text-input" aria-label={t("canvas.text.content")} value={draft.text}
        rows={Math.max(2, draft.text.split("\n").length)} spellCheck={false}
        onChange={(event) => {
          const next = current.current;
          if (next) update({ ...next, text: event.currentTarget.value });
        }} />
      <button type="button" className="cv-text-handle" aria-label={t("canvas.text.scale")}
        onKeyDown={(event) => {
          const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!delta) return;
          event.preventDefault();
          event.stopPropagation();
          const resized = scaledTextStyle({ boxWidth: draft.boxWidth, size: draft.style.size },
            draft.boxWidth + delta * (event.shiftKey ? 10 : 1));
          update({ ...draft, boxWidth: resized.boxWidth, style: { ...draft.style, size: resized.size } });
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          scaleDrag.current = { pointer: event.pointerId, startX: event.clientX, boxWidth: draft.boxWidth, size: draft.style.size };
        }}
        onPointerMove={(event) => {
          const dragging = scaleDrag.current;
          const next = current.current;
          if (!dragging || dragging.pointer !== event.pointerId || !next) return;
          const resized = scaledTextStyle({ boxWidth: dragging.boxWidth, size: dragging.size },
            dragging.boxWidth + (event.clientX - dragging.startX) / scale());
          update({ ...next, boxWidth: resized.boxWidth, style: { ...next.style, size: resized.size } });
        }}
        onLostPointerCapture={() => { scaleDrag.current = null; }} />
    </div>, slots.viewport)}
  </>;
}
