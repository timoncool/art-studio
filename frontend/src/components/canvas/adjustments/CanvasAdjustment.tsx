import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { canvasError } from "../canvasApi";
import { isCanvasConflict, useCanvas, type CanvasTab } from "../canvasStore";
import {
  adjustmentLimit, adjustmentPreview, commitBrightnessContrast, readAdjustmentPng,
  resolveAdjustmentTarget, type AdjustmentPixels, type AdjustmentRefusal, type AdjustmentTarget, type BrightnessContrast,
} from "./brightnessContrast";

type Session = {
  key: string;
  target: AdjustmentTarget;
  signal: AbortSignal;
  check(): void;
  write<T>(action: () => T): T;
  cancel(): void;
};

function startSession(tab: CanvasTab, target: AdjustmentTarget): Session {
  const controller = new AbortController();
  const { key, incarnation, activeLayerId, generation } = tab;
  const valid = (state: ReturnType<typeof useCanvas.getState>) => {
    const live = state.tabs[key];
    return state.active === key && live?.incarnation === incarnation && live.generation === generation
      && live.activeLayerId === activeLayerId && !live.transitioning && !live.painting && !live.pendingStroke
      && !isCanvasConflict(live);
  };
  const check = () => {
    if (controller.signal.aborted || !valid(useCanvas.getState())) throw canvasError("canvas_stale_action");
  };
  check();
  let writing = false;
  const stopTracking = useCanvas.subscribe(state => { if (!writing && !valid(state)) controller.abort(); });
  return {
    key, target, signal: controller.signal, check,
    write: (action) => {
      check();
      writing = true;
      try {
        const result = action();
        stopTracking();
        return result;
      } finally {
        writing = false;
      }
    },
    cancel: () => {
      stopTracking();
      controller.abort();
    },
  };
}

function Preview({ pixels, settings, label }: { pixels: AdjustmentPixels; settings: BrightnessContrast; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = Math.min(1, 192 / Math.max(pixels.width, pixels.height));
  const width = Math.max(1, Math.round(scale * pixels.width)), height = Math.max(1, Math.round(scale * pixels.height));
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.putImageData(new ImageData(adjustmentPreview(pixels, settings, width, height), width, height), 0, 0);
  }, [pixels, settings, width, height]);
  return <canvas ref={canvas} width={width} height={height} role="img" aria-label={label}
    style={{ display: "block", maxWidth: "100%", height: "auto" }} />;
}

function Editor({ session, close, id }: { session: Session; close(): void; id: string }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(session.target.settings);
  const [data, setData] = useState<{ source: Blob; pixels: AdjustmentPixels }>();
  const [failure, setFailure] = useState<"stale" | "failed">();
  const [applying, setApplying] = useState(false);
  const pending = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let mounted = true;
    const stale = () => { if (mounted) setFailure("stale"); };
    session.signal.addEventListener("abort", stale);
    const load = async () => {
      try {
        session.check();
        const source = await useCanvas.getState().layerPixels(session.key, session.target.parent.id);
        session.check();
        const pixels = await readAdjustmentPng(source);
        session.check();
        if (mounted) setData({ source, pixels });
      } catch {
        if (mounted) setFailure(session.signal.aborted ? "stale" : "failed");
      }
    };
    void load();
    first.current?.focus();
    return () => {
      mounted = false;
      session.signal.removeEventListener("abort", stale);
    };
  }, [session]);

  const apply = async () => {
    if (!data || pending.current || session.signal.aborted) return;
    pending.current = true;
    setApplying(true);
    setFailure(undefined);
    try {
      const { key, check, write } = session;
      await commitBrightnessContrast({
        check,
        prepare: async () => {
          if (!await useCanvas.getState().flush(key)) throw canvasError("canvas_unsaved");
        },
        addLayer: async (draft) => write(() => useCanvas.getState().addLayer(key, draft).id),
        patchLayer: async (layer, patch) => {
          write(() => useCanvas.getState().patchLayer(key, layer, patch));
        },
      }, session.target, data.source, data.pixels, settings, t("canvas.adjustment.title"));
      close();
    } catch {
      if (!session.signal.aborted) setFailure("failed");
    } finally {
      pending.current = false;
      if (!session.signal.aborted) setApplying(false);
    }
  };

  return <form id={id} aria-labelledby={`${id}-title`} style={{ display: "grid", gap: 6 }}
    onSubmit={event => { event.preventDefault(); void apply(); }}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    }}>
    <strong id={`${id}-title`}>{t("canvas.adjustment.title")}</strong>
    {(["brightness", "contrast"] as const).map(name => (
      <label key={name} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 3 }}>
        {t(`canvas.adjustment.${name}`)}
        <output aria-hidden="true">{settings[name]}</output>
        <input ref={name === "brightness" ? first : undefined} type="range"
          style={{ gridColumn: "1 / -1" }} min={-100} max={100} step={1} value={settings[name]} disabled={applying || failure === "stale"}
          onChange={event => setSettings({ ...settings, [name]: adjustmentLimit(event.currentTarget.valueAsNumber) })} />
      </label>
    ))}
    {data ? <Preview pixels={data.pixels} settings={settings} label={t("canvas.adjustment.preview")} />
      : !failure && <small role="status">{t("canvas.working")}</small>}
    {failure && <small role="alert">{t(failure === "stale" ? "canvas.stale" : "canvas.adjustment.failed")}</small>}
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      <button type="submit" className="cr-chip cr-small" disabled={!data || applying || failure === "stale"}>{t("canvas.adjustment.apply")}</button>
      <button type="button" className="cr-chip cr-small" onClick={close}>{t("common.cancel")}</button>
    </div>
  </form>;
}

export default function CanvasAdjustment({ tab }: { tab: CanvasTab }) {
  const { t } = useTranslation();
  const [session, setSession] = useState<Session>();
  const [issue, setIssue] = useState<{ id: string | null; reason: AdjustmentRefusal | "stale" }>();
  const activeSession = useRef<Session>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const target = resolveAdjustmentTarget(tab.layers, tab.activeLayerId);
  useEffect(() => () => activeSession.current?.cancel(), []);
  const close = () => {
    activeSession.current?.cancel();
    activeSession.current = null;
    setSession(undefined);
    trigger.current?.focus();
  };
  const open = () => {
    if (session) { close(); return; }
    if (typeof target === "string") { setIssue({ id: tab.activeLayerId, reason: target }); return; }
    try {
      const current = startSession(tab, target);
      activeSession.current = current;
      setSession(current);
      setIssue(undefined);
    } catch {
      setIssue({ id: tab.activeLayerId, reason: "stale" });
    }
  };
  const reason = issue?.id === tab.activeLayerId && issue.reason;
  return <div style={{ padding: "4px 8px 8px", display: "grid", gap: 6 }}>
    <button ref={trigger} type="button" className="cr-chip cr-small" aria-expanded={!!session}
      aria-controls={session ? id : undefined} onClick={open} style={{ justifySelf: "start" }}>
      {t(typeof target !== "string" && target.filter ? "canvas.adjustment.edit" : "canvas.adjustment.add")}
    </button>
    {!session && reason && <small role="status">{t(reason === "stale" ? "canvas.stale" : `canvas.adjustment.${reason}`)}</small>}
    {session && <Editor session={session} close={close} id={id} />}
  </div>;
}
