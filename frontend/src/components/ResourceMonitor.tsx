import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { Move, PictureInPicture2, Minimize2 } from "lucide-react";
import { api, type HwSnapshot } from "../lib/api";
import { frameApi } from "../lib/art";
import { nextPeak, wantsTimings, type RunPeak } from "../lib/runPeak";
import { useFloatable, dockSlot } from "../lib/useFloatable";
import { useFrame } from "../lib/frame";
import { COMPACT_BELOW, headerLevel, placeOf } from "../lib/headerLevels";
import { useEscapeLayer } from "../lib/escape";
import { useStore } from "../store";
import PanelHelp from "./shell/PanelHelp";

const gb = (n: number) => n / 1024 ** 3;

function heat(pct: number): string {
  if (pct >= 90) return "var(--color-danger, #ef4444)";
  if (pct >= 70) return "var(--color-warn, #f59e0b)";
  return "var(--color-accent, #22d3ee)";
}

/// A glowing indicator dot coloured by load; shared by the chip and the header of the float panel.
function Dot({ pct }: { pct: number | null }) {
  const color = pct === null ? "var(--color-muted)" : heat(pct);
  return <span aria-hidden="true" className="w-1.5 h-1.5 shrink-0 rounded-full" style={{ background: color, boxShadow: pct === null ? undefined : `0 0 8px ${color}` }} />;
}

function Bar({ label, pct, right }: { label: string; pct: number; right: string }) {
  const p = Math.max(0, Math.min(100, pct));
  const c = heat(p);
  return (
    <div>
      <div className="flex items-baseline justify-between text-[11px] mb-1">
        <span className="text-[var(--color-muted)]">{label}</span>
        <span className="mono tabular-nums text-[var(--color-text)]">{right}</span>
      </div>
      <div className="h-1.5 rounded-full bg-[var(--color-surface-2)] overflow-hidden">
        <div className="h-full rounded-full transition-[width] duration-500 ease-out"
          style={{ width: `${p}%`, background: c, boxShadow: `0 0 8px ${c}` }} />
      </div>
    </div>
  );
}

export type MonitorFocus = "chip" | "readings";

function useMonitorSlots() {
  const overlay = useStore((s) => s.overlay);
  const [slots, setSlots] = useState<{ dock: HTMLElement | null; actions: HTMLElement | null }>({ dock: null, actions: null });

  useLayoutEffect(() => {
    const slot = dockSlot();
    const header = slot?.closest("header");
    const selector = overlay === "news" ? "[data-news-monitor-slot]" : "[data-settings-monitor-scope] [data-settings-monitor-slot]";
    let mounted = true;
    const update = () => {
      if (!mounted) return;
      const actions = overlay && header ? header.querySelector<HTMLElement>(selector) : null;
      setSlots((previous) => previous.dock === slot && previous.actions === actions ? previous : { dock: slot, actions });
    };
    queueMicrotask(update);
    const observer = new MutationObserver(update);
    if (overlay && header) observer.observe(header, { childList: true, subtree: true });
    return () => { mounted = false; observer.disconnect(); };
  }, [overlay]);

  const { dock, actions } = slots;
  const owner = actions?.hasAttribute("data-news-monitor-slot") ? "news" : "settings";
  return { dock, actions: actions?.isConnected && overlay === owner ? actions : null };
}

export default function ResourceMonitor() {
  const { t } = useTranslation();
  const unitGb = t("units.gb");
  const fmtGb = (n: number) => `${gb(n).toFixed(1)} ${unitGb}`;
  const [hw, setHw] = useState<HwSnapshot | null>(null);
  const [offline, setOffline] = useState(false);
  const [peak, setPeak] = useState<RunPeak>(null);
  const { dock, actions } = useMonitorSlots();
  const newsScope = actions?.getAttribute("data-news-monitor-slot") ?? null;
  const pending = actions?.hasAttribute("data-pending-monitor-slot") === true;
  const inlinePanel = newsScope !== null || pending;
  const settingsScope = actions?.closest<HTMLElement>("[data-settings-monitor-scope]")?.dataset.settingsMonitorScope;
  const [openedSettings, setOpenedSettings] = useState<string | null>(null);
  const [openedNews, setOpenedNews] = useState<string | null>(null);
  const modalOpen = newsScope !== null ? openedNews === newsScope : openedSettings === settingsScope;
  const newsOffset = useRef<{ scope: string; top: number } | null>(null);
  const readingsRef = useCallback((readings: HTMLDivElement | null) => {
    if (!readings || newsScope === null) return;
    const offset = newsOffset.current;
    if (offset?.scope === newsScope) readings.scrollTop = offset.top;
    return () => {
      if (readings.isConnected) newsOffset.current = { scope: newsScope, top: readings.scrollTop };
    };
  }, [newsScope]);
  const panelId = useId();
  const chipButton = useRef<HTMLButtonElement>(null);
  const dockButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const fl = useFloatable("monitor", { x: window.innerWidth - 268, y: 64 });
  const peakFailing = useRef(false);
  const peakNow = useRef<RunPeak>(null);
  const snapshotFailing = useRef(false);
  const words = useFrame((s) => placeOf(headerLevel(s.width ?? COMPACT_BELOW), "monitor") === "words");

  const collapse = () => {
    const chip = chipButton.current;
    if (chip?.parentElement?.contains(document.activeElement)) chip.focus({ preventScroll: true });
    if (newsScope !== null) setOpenedNews(null);
    else setOpenedSettings(null);
  };
  // Ready Settings registers its own Escape handler when it replaces the loading dialog.
  useEscapeLayer(collapse, modalOpen && pending, false, chipButton);
  useEscapeLayer(collapse, modalOpen && !pending, false, chipButton);
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (fl.floating ? dockButton.current : chipButton.current)?.focus({ preventScroll: true });
  }, [fl.floating]);

  useEffect(() => {
    let alive = true;
    let reading = false;
    const poll = async () => {
      if (reading) return;
      reading = true;
      try { await readOnce(); } finally { reading = false; }
    };
    const readOnce = async () => {
      try {
        const snapshot = await api.hwSnapshot();
        if (!alive) return;
        setHw(snapshot);
        setOffline(false);
        snapshotFailing.current = false;
      } catch (problem) {
        if (!alive) return;
        const disconnected = problem instanceof TypeError;
        setHw(null);
        setOffline(disconnected);
        if (!disconnected && !snapshotFailing.current) console.error("[ERROR] the resource monitor could not read the hardware snapshot:", problem);
        snapshotFailing.current = !disconnected;
        return;
      }
      let read = "whether a run goes on";
      try {
        const engines = await frameApi.engines();
        read = "the card memory peaks of the run's pictures";
        const steps = wantsTimings(peakNow.current, engines.busy) ? await frameApi.timings() : null;
        const next = nextPeak(peakNow.current, engines.busy, Date.now() / 1000, steps);
        peakNow.current = next;
        if (alive) setPeak(next);
        peakFailing.current = false;
      } catch (problem) {
        if (!(problem instanceof TypeError) && !peakFailing.current) console.error(`[ERROR] the monitor could not read ${read}:`, problem);
        peakFailing.current = true;
      }
    };
    queueMicrotask(() => { if (alive) void poll(); });
    const timer = window.setInterval(poll, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const gpu = hw?.gpuName ? hw : null;
  const ramPct = hw?.totalRam ? (hw.usedRam / hw.totalRam) * 100 : null;
  const vramPct = gpu?.totalVram ? (gpu.usedVram / gpu.totalVram) * 100 : null;
  const powerPct = gpu?.powerLimit ? (gpu.powerDraw / gpu.powerLimit) * 100 : null;
  const pctText = (pct: number) => `${Math.round(pct)}%`;
  const gpuText = gpu ? pctText(gpu.gpuUtilization) : null;
  const ramText = ramPct === null ? null : `RAM ${pctText(ramPct)}`;
  const memoryText = gpu?.totalVram ? `${fmtGb(gpu.usedVram)} / ${fmtGb(gpu.totalVram)}` : null;
  const readings = [gpuText && `GPU ${gpuText}`, memoryText && `VRAM ${memoryText}`, ramText].filter(Boolean).join(" · ");
  const unavailable = t(offline ? "frame.chip.offline" : "runs.source.none");
  const status = `${t("monitor.title")}: ${readings || unavailable}`;
  const lead = gpu?.gpuUtilization ?? ramPct;

  const panel = (
    <section id={panelId} aria-label={status} className="rounded-xl glass-panel overflow-hidden">
      {!actions && (
        <div onPointerDown={(event) => { if (!(event.target as Element).closest("button")) fl.onDragStart(event); }}
          className={`flex items-center gap-2 px-3 py-2 ${fl.dragging ? "cursor-grabbing" : "cursor-grab"} border-b border-[var(--color-border)]`}>
          <Move size={12} className="text-[var(--color-muted)]" />
          <Dot pct={lead} />
          <span className="text-[12px] font-semibold truncate flex-1">{gpu ? gpu.gpuName.replace(/NVIDIA GeForce /i, "") : t("monitor.title")}</span>
          {gpu && <span className="mono text-[11px] text-[var(--color-muted)]">{Math.round(gpu.temperature)}°</span>}
          <PanelHelp topic="memory" />
          <button ref={dockButton} type="button" onClick={() => { moveFocus.current = true; fl.dock(); }} title={t("float.dock")} aria-label={t("float.dock")}
            className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><Minimize2 size={13} /></button>
        </div>
      )}
      <div ref={newsScope !== null ? readingsRef : undefined} tabIndex={actions ? 0 : undefined}
        data-monitor-focus={actions ? "readings" : undefined}
        className={`px-3 pb-3 pt-2 space-y-2.5 overflow-y-auto ${actions ? "max-h-[min(32dvh,18rem)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-accent)]" : "max-h-[min(48vh,18rem)]"}`}>
        {lead === null && <p className="text-[11px] text-[var(--color-muted)]">{unavailable}</p>}
        {gpu && (
          <>
            <Bar label="GPU" pct={gpu.gpuUtilization} right={pctText(gpu.gpuUtilization)} />
            <Bar label="VRAM" pct={vramPct ?? 0} right={memoryText ?? "—"} />
            {peak && peak.bytes != null && (
              <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]" data-run-peak={peak.running ? "running" : "last"} title={t("monitor.peakTip")}>
                <span>{t(peak.running ? "monitor.peakNow" : "monitor.peakLast")}</span><span className="mono tabular-nums">{fmtGb(peak.bytes)}</span>
              </div>
            )}
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--color-muted)]">{t("monitor.power")}</span>
              <span className="mono tabular-nums">{powerPct === null ? "—" : `${Math.round(gpu.powerDraw)} / ${Math.round(gpu.powerLimit)} ${t("units.watt")}`}</span>
            </div>
            <div className="h-1 rounded-full bg-[var(--color-surface-2)] overflow-hidden">
              <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, powerPct ?? 0)}%`, background: heat(powerPct ?? 0) }} />
            </div>
          </>
        )}
        <Bar label="RAM" pct={ramPct ?? 0} right={hw?.totalRam ? `${fmtGb(hw.usedRam)} / ${fmtGb(hw.totalRam)}` : "—"} />
        <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]">
          <span>{t("monitor.process")}</span><span className="mono tabular-nums">{hw?.processRam ? fmtGb(hw.processRam) : "—"}</span>
        </div>
      </div>
    </section>
  );

  if (fl.floating && !actions) {
    return (
      <div data-resource-monitor className="fixed z-50 select-none w-[min(248px,calc(100%_-_8px))]"
        style={{ left: `clamp(4px, ${fl.pos.x}px, calc(100% - 252px))`, top: `clamp(4px, ${fl.pos.y}px, max(4px, 100% - 336px))` }}>
        {panel}
      </div>
    );
  }

  const slot = actions ?? dock;
  if (!slot) return null;
  const toggle = () => {
    if (modalOpen) collapse();
    else if (newsScope !== null) {
      newsOffset.current = null;
      setOpenedNews(newsScope);
    } else if (settingsScope !== undefined) setOpenedSettings(settingsScope);
    else { moveFocus.current = true; fl.pop(); }
  };
  return createPortal(
    <div data-resource-monitor className={inlinePanel ? "flex flex-col items-end gap-2" : actions ? "relative shrink-0 ml-2" : "shrink-0"}>
      <button ref={chipButton} type="button" onClick={toggle} data-monitor-focus="chip"
        title={actions ? status : `${status} · ${t("monitor.popOut")}`} aria-label={status}
        aria-expanded={actions ? modalOpen : undefined} aria-controls={modalOpen ? panelId : undefined}
        className="inline-flex h-8 w-8 sm:w-auto justify-center whitespace-nowrap items-center gap-1 sm:gap-2 px-1 sm:px-2.5 rounded-md bg-[var(--color-surface-2)] border border-[var(--color-border)] hover:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] transition-colors">
        <Dot pct={lead} />
        <span aria-hidden="true" className="hidden sm:inline mono text-[11px] tabular-nums">{gpuText ?? ramText ?? "—"}</span>
        {!actions && words && memoryText && <span aria-hidden="true" className="hidden sm:inline mono text-[10px] text-[var(--color-muted)] tabular-nums">{memoryText}</span>}
        <PictureInPicture2 aria-hidden="true" size={13} className="shrink-0 text-[var(--color-muted)]" />
      </button>
      {modalOpen && <div className={inlinePanel ? "w-[min(248px,70vw)]" : "absolute bottom-full right-0 z-10 mb-2 w-[min(248px,70vw)]"}>{panel}</div>}
    </div>,
    slot,
  );
}
