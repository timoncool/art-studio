import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { Move, PictureInPicture2, Minimize2 } from "lucide-react";
import { api, type HwSnapshot } from "../lib/api";
import { frameApi } from "../lib/art";
import { nextPeak, wantsTimings, type RunPeak } from "../lib/runPeak";
import { useFloatable, dockSlot } from "../lib/useFloatable";
import { useFrame } from "../lib/frame";
import { COMPACT_BELOW, headerLevel, placeOf } from "../lib/headerLevels";
import PanelHelp from "./shell/PanelHelp";

const gb = (n: number) => n / 1024 ** 3;

function heat(pct: number): string {
  if (pct >= 90) return "var(--color-danger, #ef4444)";
  if (pct >= 70) return "var(--color-warn, #f59e0b)";
  return "var(--color-accent, #22d3ee)";
}

/// A glowing indicator dot coloured by load; shared by the chip and the header of the float panel.
function Dot({ pct }: { pct: number }) {
  const c = heat(pct);
  return <span className="w-1.5 h-1.5 rounded-full" style={{ background: c, boxShadow: `0 0 8px ${c}` }} />;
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

export default function ResourceMonitor() {
  const { t } = useTranslation();
  const unitGb = t("units.gb");
  const fmtGb = (n: number) => `${gb(n).toFixed(1)} ${unitGb}`;
  const [hw, setHw] = useState<HwSnapshot | null>(null);
  const [ok, setOk] = useState(true);
  const [peak, setPeak] = useState<RunPeak>(null);
  const [, force] = useState(0);
  const fl = useFloatable("monitor", { x: window.innerWidth - 268, y: 64 });
  const timer = useRef<number | null>(null);
  const peakFailing = useRef(false);
  const peakNow = useRef<RunPeak>(null);
  const words = useFrame((s) => placeOf(headerLevel(s.width ?? COMPACT_BELOW), "monitor") === "words");

  useEffect(() => { const frame = requestAnimationFrame(() => force((n) => n + 1)); return () => cancelAnimationFrame(frame); }, []); // wait for #dock-slot
  useEffect(() => {
    let alive = true;
    let reading = false;
    const poll = async () => {
      if (reading) return;
      reading = true;
      try { await readOnce(); } finally { reading = false; }
    };
    const readOnce = async () => {
      let s: HwSnapshot;
      try { s = await api.hwSnapshot(); if (alive) { setHw(s); setOk(true); } }
      catch { if (alive) setOk(false); return; }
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
    poll();
    timer.current = window.setInterval(poll, 1000);
    return () => { alive = false; if (timer.current) window.clearInterval(timer.current); };
  }, []);

  if (!ok || !hw || (!hw.gpuName && hw.totalRam === 0)) return null;

  const vramPct = hw.totalVram ? (hw.usedVram / hw.totalVram) * 100 : 0;
  const ramPct = hw.totalRam ? (hw.usedRam / hw.totalRam) * 100 : 0;
  const powerPct = hw.powerLimit ? (hw.powerDraw / hw.powerLimit) * 100 : 0;
  const hasGpu = !!hw.gpuName;
  const lead = hasGpu ? hw.gpuUtilization : ramPct;

  // the compact chip in the header (docked mode)
  if (!fl.floating) {
    const slot = dockSlot();
    if (!slot) return null;
    return createPortal(
      <button onClick={fl.pop} title={t("monitor.popOut")} aria-label={t("monitor.popOut")}
        className="inline-flex shrink-0 whitespace-nowrap items-center gap-2 px-2.5 h-8 rounded-md bg-[var(--color-surface-2)] border border-[var(--color-border)] hover:border-[var(--color-accent)] transition-colors">
        <Dot pct={lead} />
        {hasGpu && <span className="mono text-[11px] tabular-nums">{Math.round(hw.gpuUtilization)}%</span>}
        {words && <span className="mono text-[10px] text-[var(--color-muted)] tabular-nums">{hasGpu ? `${fmtGb(hw.usedVram)}/${fmtGb(hw.totalVram)}` : `RAM ${Math.round(ramPct)}%`}</span>}
        <PictureInPicture2 size={13} className="text-[var(--color-muted)]" />
      </button>,
      slot,
    );
  }

  // the detached drag panel
  return (
    <div className="fixed z-50 select-none w-[248px]" style={{ left: fl.pos.x, top: fl.pos.y }}>
      <div className="rounded-xl glass-panel overflow-hidden">
        <div onPointerDown={(event) => { if (!(event.target as Element).closest("button")) fl.onDragStart(event); }}
          className={`flex items-center gap-2 px-3 py-2 ${fl.dragging ? "cursor-grabbing" : "cursor-grab"} border-b border-[var(--color-border)]`}>
          <Move size={12} className="text-[var(--color-muted)]" />
          <Dot pct={lead} />
          <span className="text-[12px] font-semibold truncate flex-1">{hasGpu ? hw.gpuName.replace(/NVIDIA GeForce /i, "") : t("monitor.title")}</span>
          {hasGpu && <span className="mono text-[11px] text-[var(--color-muted)]">{Math.round(hw.temperature)}°</span>}
          <PanelHelp topic="memory" />
          <button onClick={fl.dock} title={t("float.dock")} className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><Minimize2 size={13} /></button>
        </div>
        <div className="px-3 pb-3 pt-2 space-y-2.5">
          {hasGpu && (
            <>
              <Bar label="GPU" pct={hw.gpuUtilization} right={`${Math.round(hw.gpuUtilization)}%`} />
              <Bar label="VRAM" pct={vramPct} right={`${fmtGb(hw.usedVram)} / ${fmtGb(hw.totalVram)}`} />
              {peak && peak.bytes != null && (
                <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]" data-run-peak={peak.running ? "running" : "last"} title={t("monitor.peakTip")}>
                  <span>{t(peak.running ? "monitor.peakNow" : "monitor.peakLast")}</span><span className="mono tabular-nums">{fmtGb(peak.bytes)}</span>
                </div>
              )}
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--color-muted)]">{t("monitor.power")}</span>
                <span className="mono tabular-nums">{Math.round(hw.powerDraw)} / {Math.round(hw.powerLimit)} {t("units.watt")}</span>
              </div>
              <div className="h-1 rounded-full bg-[var(--color-surface-2)] overflow-hidden">
                <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, powerPct)}%`, background: heat(powerPct) }} />
              </div>
            </>
          )}
          <Bar label="RAM" pct={ramPct} right={`${fmtGb(hw.usedRam)} / ${fmtGb(hw.totalRam)}`} />
          <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]">
            <span>{t("monitor.process")}</span><span className="mono tabular-nums">{fmtGb(hw.processRam)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
