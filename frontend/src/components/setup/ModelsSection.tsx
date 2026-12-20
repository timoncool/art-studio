import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import PartsBrowser from "./PartsBrowser";
import ComponentActions from "./ComponentActions";
import { useGeneratorFiles } from "./hardwareComponents";
import { api, SELECTION_CHANGED, slot, SetupError, type EngineSettings, type SetupComponent } from "../../lib/api";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { useDownloadErrorText, useGpuReasonText } from "../../lib/setupText";
import { fmtBytes, fmtMemory } from "../../lib/format";
import GpuNotice from "../GpuNotice";
import DownloadProgress from "../DownloadProgress";
import ModelsFolder from "../ModelsFolder";
import DownloadConfirm from "../DownloadConfirm";
import Hint from "../Hint";
import VisionDevice from "./VisionDevice";
import { takenFromLabel } from "../../lib/programs";

// Runtime and shared components only. Generator weights are managed from the model catalogue.

export default function ModelsSection({ parts }: { parts?: boolean } = {}) {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const gpuReasonText = useGpuReasonText();
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);
  const loadSettings = () => api.engineSettings().then(setSettings).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  const { status, error: statusErr, refresh: refreshStatus, adopt, downloading } = useSetupStatus(() => { void loadSettings(); });
  const { ids: generators, info, retry } = useGeneratorFiles(status?.components);
  const allowed = (id: string) => !!generators && !generators.has(id)
    && !!status?.components.some((item) => item.id === id && item.delivery === "download");
  const prog = downloading ? status?.active ?? null : null;
  const partPct = (id: string) => {
    const p = prog?.parts.find((x) => x.id === id);
    return p && p.total > 0 ? (p.done / p.total) * 100 : prog?.ids.includes(id) ? 0 : null;
  };
  useEffect(() => { void loadSettings(); }, []);
  const setupErr = (e: unknown) => setErr(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : e instanceof Error ? e.message : String(e));
  const dl = (ids: string[]) => { if (!downloading && ids.length && ids.every(allowed)) setAsking(ids); };
  const startDownload = async (ids: string[]) => {
    setAsking(null);
    if (downloading || !ids.length || !ids.every(allowed)) return;
    setErr(null);
    try { await api.setupDownload(ids); await refreshStatus(); } catch (e) { setupErr(e); }
  };
  const confirmDownload = () => asking && status && asking.every(allowed)
    ? <DownloadConfirm ids={asking} status={status} onConfirm={() => startDownload(asking)} onCancel={() => setAsking(null)} />
    : null;
  const pause = () => { api.setupCancel().then(() => refreshStatus()).catch(setupErr); };
  useChanged(SETTINGS_CHANGED, () => { void loadSettings(); refreshStatus().catch(setupErr); });
  useChanged(SELECTION_CHANGED, () => { void loadSettings(); refreshStatus().catch(setupErr); });
  if (!status) return <>
    <div className="mono text-[11px] text-[var(--color-muted)] break-words">{statusErr ?? "…"}</div>
    {statusErr != null && <VisionDevice />}
  </>;

  const rowView = (c: SetupComponent) => {
    if (c.delivery === "external" || !generators || generators.has(c.id)) return null;
    const pct = partPct(c.id);
    const active = pct != null;
    return (
      <div key={c.id} className="flex items-center gap-2.5 px-2.5 py-2 hover:bg-[var(--color-surface-2)]">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.installed ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium break-words">{c.name} {c.purpose && <Hint text={c.purpose} />}</div>
          <div className="mono text-[10px] text-[var(--color-muted)] break-words">{c.vram ? `${fmtMemory(c.vram)} VRAM · ` : ""}{fmtBytes(c.size)} {t("settings.disk")}{c.installed ? "" : ` · ${t("settings.notInstalled")}`}</div>
          {c.takenFrom && <div className="text-[10px] text-[var(--color-accent)]">{takenFromLabel(t, c.takenFrom)}</div>}
        </div>
        {active ? (
          <div className="w-24 shrink-0">
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-[var(--color-accent)] transition-[width]" style={{ width: `${pct ?? 0}%` }} /></div>
            <div className="mono text-[10px] text-[var(--color-muted)] text-right mt-0.5">{Math.round(pct ?? 0)}%</div>
          </div>
        ) : (
          <ComponentActions component={c} busy={!!prog} onDownload={(id) => dl([id])}
            onStatus={(next) => { adopt(next); void loadSettings(); }} onError={setErr} />
        )}
      </div>
    );
  };

  const backend = settings ? slot(settings.selection, "local_backend") ?? "auto" : "auto";
  const gpuOff = !status.gpu.cudaBuild;
  const label = (id: string) => (id === "auto" ? t("settings.auto") : id === "gpu" ? "GPU (CUDA)" : id === "vulkan" ? "Vulkan" : "CPU");

  return (
    <div className="max-w-2xl space-y-3">
      {err && <div role="alert" className="mono text-[11px] text-[var(--color-warn)] break-words">{err}</div>}
      {confirmDownload()}
      {parts !== true && <GpuNotice gpu={status.gpu} driverUrl={status.components.find((c) => c.delivery === "external")?.externalUrl} />}
      {prog && prog.ids.length > 0 && prog.ids.every(allowed) && prog.status !== "completed" && <DownloadProgress job={prog} onPause={pause} onResume={(ids) => dl(ids)} />}
      {parts !== false && <ModelsFolder status={status} />}
      {parts !== true && settings && (
        <div className="mb-3">
          <div className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-1.5">{t("settings.engineTab")}</div>
          <div className="flex gap-1">
            {settings.choices.local_backend.map((id) => (
              <button key={id} onClick={() => api.setSelection("local_backend", id).then(() => loadSettings()).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))}
                disabled={id === "gpu" && gpuOff && backend !== "gpu"} title={id === "gpu" && gpuOff ? gpuReasonText(status.gpu) : undefined}
                className={`flex-1 px-2 py-1.5 rounded-md text-[12px] font-medium border transition-colors ${backend === id ? "border-[var(--color-accent)] bg-[color-mix(in_oklab,var(--color-accent)_14%,transparent)] text-[var(--color-text)]" : "border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]"} disabled:opacity-40`}>{label(id)}</button>
            ))}
          </div>
        </div>
      )}
      {parts !== true && <VisionDevice />}
      {parts !== false && generators === null && (
        <div role="alert" className="flex items-center gap-2 text-xs">
          {t("prefs.hardware.failed")}
          <button type="button" className="cr-chip" onClick={retry}>{t("shell.problem.retry")}</button>
        </div>
      )}
      {parts !== false && <div className="space-y-1.5" aria-busy={generators === undefined && status.components.length > 0}>
        {generators !== null && <PartsBrowser pending={!generators && status.components.length > 0}
          items={generators ? status.components.filter(c => c.delivery !== "external" && !generators.has(c.id) && !c.id.startsWith("sd-engine-")) : []}
          info={info} renderRow={rowView} />}
      </div>}
    </div>
  );
}
