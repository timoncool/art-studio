import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal } from "lucide-react";
import { canvasError } from "../canvasApi";
import { isCanvasConflict, useCanvas, type CanvasTab } from "../canvasStore";
import {
  adjustmentLimit, adjustmentPreview, applyBrightnessContrastAsLayer, canApplyAdjustmentAsLayer,
  commitBrightnessContrast, readAdjustmentPng,
  resolveAdjustmentTarget, type AdjustmentPixels, type AdjustmentRefusal, type AdjustmentTarget, type BrightnessContrast,
} from "./brightnessContrast";

type Session = {
  key: string;
  target: AdjustmentTarget;
  layers: CanvasTab["layers"];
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
      && live.layers.some(layer => layer.id === target.parent.id)
      && !isCanvasConflict(live);
  };
  const check = () => {
    if (controller.signal.aborted || !valid(useCanvas.getState())) throw canvasError("canvas_stale_action");
  };
  check();
  let writing = false;
  const stopTracking = useCanvas.subscribe(state => { if (!writing && !valid(state)) controller.abort(); });
  return {
    key, target, layers: tab.layers, signal: controller.signal, check,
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
  const rasterText = t as typeof t & ((key: "canvas.adjustment.applyAsLayer" | "canvas.adjustment.applyAsLayerUnsupported") => string);
  const [settings, setSettings] = useState(session.target.settings);
  const [data, setData] = useState<{ source: Blob; pixels: AdjustmentPixels }>();
  const [failure, setFailure] = useState<"stale" | "failed">();
  const [applying, setApplying] = useState(false);
  const pending = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  const supported = canApplyAdjustmentAsLayer(session.target.parent, session.layers);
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

  const apply = async (asLayer: boolean) => {
    if (!data || pending.current || session.signal.aborted) return;
    pending.current = true;
    setApplying(true);
    setFailure(undefined);
    try {
      const { key, check, write } = session;
      const port: Parameters<typeof commitBrightnessContrast>[0] = {
        check,
        prepare: async () => {
          if (!await useCanvas.getState().flush(key)) throw canvasError("canvas_unsaved");
        },
        addLayer: async (draft, placement) => write(() => useCanvas.getState().addLayer(key, draft, placement).id),
        patchLayer: async (layer, patch) => {
          write(() => useCanvas.getState().patchLayer(key, layer, patch));
        },
      };
      const name = t("canvas.adjustment.title");
      if (asLayer) {
        await applyBrightnessContrastAsLayer(port, session.target.parent, session.layers, data.source, data.pixels, settings, name);
      } else {
        await commitBrightnessContrast(port, session.target, data.source, data.pixels, settings, name);
      }
      close();
    } catch {
      if (!session.signal.aborted) setFailure("failed");
    } finally {
      pending.current = false;
      if (!session.signal.aborted) setApplying(false);
    }
  };

  return <form id={id} aria-labelledby={`${id}-title`} style={{ display: "grid", gap: 6 }}
    onSubmit={event => { event.preventDefault(); void apply(false); }}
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
    {!supported && <small>{rasterText("canvas.adjustment.applyAsLayerUnsupported")}</small>}
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      <button type="submit" className="cr-chip cr-small" disabled={!data || applying || failure === "stale"}>{t("canvas.adjustment.apply")}</button>
      <button type="button" className="cr-chip cr-small" disabled={!supported || !data || applying || failure === "stale"}
        onClick={() => void apply(true)}>{rasterText("canvas.adjustment.applyAsLayer")}</button>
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
  const title = t(typeof target !== "string" && target.filter ? "canvas.adjustment.edit" : "canvas.adjustment.add");
  return <div className="cv-adjust-trigger">
    <button ref={trigger} type="button" className="cr-chip cr-small" aria-expanded={!!session}
      aria-controls={session ? id : undefined} onClick={open} aria-label={title} title={title}>
      <SlidersHorizontal size={15} /><span>{title}</span>
    </button>
    {!session && reason && <small role="status">{t(reason === "stale" ? "canvas.stale" : `canvas.adjustment.${reason}`)}</small>}
    {session && <Editor session={session} close={close} id={id} />}
  </div>;
}
