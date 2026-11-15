import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FolderDown, RefreshCw } from "lucide-react";
import { api, SELECTION_CHANGED, slot, SetupError, type EngineSettings, type SetupComponent } from "../../lib/api";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { useDownloadErrorText, useGpuReasonText } from "../../lib/setupText";
import { fmtBytes } from "../../lib/format";
import GpuNotice from "../GpuNotice";
import DownloadProgress from "../DownloadProgress";
import RemoveComponent from "../RemoveComponent";
import ModelsFolder from "../ModelsFolder";
import ConfirmDialog from "../ConfirmDialog";
import Hint from "../Hint";
import { takenFromLabel } from "../../lib/programs";

// Models and components in settings: the list from /setup/status with download / resume buttons and progress.

export default function ModelsSection() {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const gpuReasonText = useGpuReasonText();
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);
  const loadSettings = () => api.engineSettings().then(setSettings).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  const { status, error: statusErr, refresh: refreshStatus, adopt, downloading } = useSetupStatus(() => { void loadSettings(); });
  const prog = downloading ? status?.active ?? null : null;
  const partPct = (id: string) => {
    const p = prog?.parts.find((x) => x.id === id);
    return p && p.total > 0 ? (p.done / p.total) * 100 : prog?.ids.includes(id) ? 0 : null;
  };
  useEffect(() => { void loadSettings(); }, []);
  const setupErr = (e: unknown) => setErr(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : e instanceof Error ? e.message : String(e));
  const dl = (ids: string[]) => { if (!downloading) setAsking(ids); };
  const startDownload = async (ids: string[]) => {
    setAsking(null);
    setErr(null);
    try { await api.setupDownload(ids); await refreshStatus(); } catch (e) { setupErr(e); }
  };
  const confirmDownload = () => {
    if (!asking || !status) return null;
    const comps = asking.map((id) => status.components.find((c) => c.id === id)).filter((c): c is SetupComponent => !!c);
    const size = comps.reduce((n, c) => n + Math.max(0, c.size - c.bytesOnDisk), 0);
    const need = comps.reduce((n, c) => n + c.spaceNeeded, 0);
    const vram = Math.max(0, ...comps.map((c) => c.vram ?? 0));
    const fits = status.freeBytes == null || need <= status.freeBytes;
    const message = [
      t("settings.dlSize", { size: fmtBytes(size), need: fmtBytes(need) }),
      status.freeBytes != null ? t(fits ? "settings.dlFree" : "settings.dlNoSpace", { free: fmtBytes(status.freeBytes) }) : "",
      vram ? t("settings.dlVram", { vram: fmtBytes(vram) }) : "",
    ].filter(Boolean).join(" ");
    return <ConfirmDialog title={t("settings.dlTitle", { name: comps.map((c) => c.name).join(", ") })} message={message} confirmLabel={t("setup.downloadOne")}
      disabled={!fits} onConfirm={() => startDownload(asking)} onCancel={() => setAsking(null)} />;
  };
  const pause = () => { api.setupCancel().then(() => refreshStatus()).catch(setupErr); };
  useChanged(SETTINGS_CHANGED, () => { void loadSettings(); refreshStatus().catch(setupErr); });
  useChanged(SELECTION_CHANGED, () => { void loadSettings(); refreshStatus().catch(setupErr); });
  const browseId = async (id: string) => {
    if (prog) return;
    try {
      const r = await api.setupBrowse(id);
      if (r.picked) adopt(r.status);
      if (r.errors.length > 0) setErr(`${t("downloads.importErrors")} · ${r.errors.join("; ")}`);
    } catch (e) { setupErr(e); }
  };
  const browseBtn = (id: string) => (
    <button onClick={() => browseId(id)} disabled={!!prog} title={t("settings.browseFolder")}
      className="shrink-0 inline-flex items-center px-1.5 py-1 rounded-md border border-[var(--color-border)] text-[var(--color-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-text)] disabled:opacity-40">
      <FolderDown size={12} />
    </button>
  );

  if (!status) return <div className="mono text-[11px] text-[var(--color-muted)]">{statusErr ?? "…"}</div>;

  const rowView = (c: SetupComponent) => {
    const pct = partPct(c.id);
    const active = pct != null;
    return (
      <div key={c.id} className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-[var(--color-surface-2)] border border-[var(--color-border)]">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.installed ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium truncate">{c.name} {c.purpose && <Hint text={c.purpose} />}</div>
          <div className="mono text-[10px] text-[var(--color-muted)] break-words">{c.vram ? `${fmtBytes(c.vram)} VRAM · ` : ""}{fmtBytes(c.size)} {t("settings.disk")}{c.installed ? "" : ` · ${t("settings.notInstalled")}`}</div>
          {c.takenFrom && <div className="text-[10px] text-[var(--color-accent)]">{takenFromLabel(t, c.takenFrom)}</div>}
        </div>
        {active ? (
          <div className="w-24 shrink-0">
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-[var(--color-accent)] transition-[width]" style={{ width: `${pct ?? 0}%` }} /></div>
            <div className="mono text-[10px] text-[var(--color-muted)] text-right mt-0.5">{Math.round(pct ?? 0)}%</div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            <RemoveComponent c={c} disabled={!!prog} onDone={(s) => { adopt(s); void loadSettings(); }} onError={setErr} />
            {browseBtn(c.id)}
            {c.fitsVram === false && !c.installed
              ? <span className="text-[11px] text-[var(--color-warn)]">{t("setup.noVramShort")}</span>
              : <button onClick={() => dl([c.id])} disabled={!!prog}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] border border-[var(--color-border)] text-[var(--color-accent-2)] hover:border-[var(--color-accent)] disabled:opacity-40">
                  {c.installed ? <RefreshCw size={12} /> : <Download size={12} />}{c.installed ? t("settings.redownload") : t("setup.downloadOne")}
                </button>}
          </div>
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
      <GpuNotice gpu={status.gpu} driverUrl={status.components.find((c) => c.delivery === "external")?.externalUrl} />
      {prog && prog.status !== "completed" && <DownloadProgress job={prog} onPause={pause} onResume={(ids) => dl(ids)} />}
      <ModelsFolder status={status} />
      {settings && (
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
      <div className="space-y-1.5">{status.components.map(rowView)}</div>
    </div>
  );
}
