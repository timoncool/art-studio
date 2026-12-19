import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Download, FolderOpen, Loader2, Trash2 } from "lucide-react";
import ConfirmDialog from "../ConfirmDialog";
import { fmtBytes } from "../../lib/format";
import { installedPacks, packLabel, selectedPack, voiceProblemText } from "../../lib/voicePacks";
import { useVoiceStore, voiceApi } from "../../lib/voiceApi";
import VoiceDownloadProgress from "./VoiceDownloadProgress";

/** Settings > Voice input: the TinyASR pack choice, installation state, download, installed packs. */
export default function VoiceSettings() {
  const { t } = useTranslation();
  const status = useVoiceStore((s) => s.status);
  const error = useVoiceStore((s) => s.error);
  const refresh = useVoiceStore((s) => s.refresh);
  const clearError = useVoiceStore((s) => s.clearError);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const selectId = useId();

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!status?.installing) return;
    const id = window.setInterval(() => { void refresh(); }, 600);
    return () => window.clearInterval(id);
  }, [status?.installing, refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    clearError();
    try {
      await action();
    } catch (e) {
      useVoiceStore.getState().setError(e);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  if (!status) {
    return (
      <div className="mono text-[11px] text-[var(--color-muted)]">
        {error ? voiceProblemText(t, error) : "…"}
      </div>
    );
  }

  const current = selectedPack(status);
  const download = status.download;
  const installed = installedPacks(status);
  const activeDownload = download && !download.error ? download : null;
  const failedDownload = download && download.error ? download : null;

  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-[12px] leading-snug text-[var(--color-muted)]">{t("voice.settings.intro")}</p>
      {error && <p role="alert" className="mono text-[11px] break-words text-[var(--color-warn)]">{voiceProblemText(t, error)}</p>}

      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40 p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={selectId} className="text-[12px] font-medium shrink-0">{t("voice.settings.packLabel")}</label>
          <select
            id={selectId}
            value={status.selected_pack}
            disabled={busy || Boolean(activeDownload)}
            onChange={(e) => void run(() => voiceApi.select(e.target.value))}
            className="min-w-48 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none disabled:opacity-50"
          >
            {status.packs.map((pack) => (
              <option key={pack.id} value={pack.id}>
                {packLabel(pack.id)} · {fmtBytes(pack.download_bytes)}{pack.installed ? ` · ${t("voice.installed")}` : ""}
              </option>
            ))}
          </select>
        </div>

        {current && (
          <div className="flex items-start gap-2.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2">
            <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${current.installed ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12px] font-medium">{packLabel(current.id)} <span className="mono text-[10px] text-[var(--color-muted)]">({current.id})</span></div>
              <div className="mono text-[10px] text-[var(--color-muted)] break-words">
                {current.installed && status.vad_installed
                  ? t("voice.settings.installedStatus", { size: fmtBytes(current.installed_bytes), path: current.file })
                  : t("voice.settings.missingStatus", { size: fmtBytes(current.download_bytes) })}
              </div>
              {status.free_bytes != null && (
                <div className="mono text-[10px] text-[var(--color-muted)]">{t("voice.settings.freeSpace", { free: fmtBytes(status.free_bytes) })}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {current.installed && status.vad_installed ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-good)]">
                  <Check size={12} aria-hidden="true" />{t("voice.installed")}
                </span>
              ) : (
                <button type="button" disabled={busy || Boolean(activeDownload)} onClick={() => void run(() => voiceApi.install(current.id))}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] text-[var(--color-accent-2)] hover:border-[var(--color-accent)] disabled:opacity-40">
                  <Download size={12} aria-hidden="true" />{t("voice.settings.install")}
                </button>
              )}
              {current.installed && (
                <button type="button" disabled={busy || status.installing} onClick={() => setRemoving(current.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-muted)] hover:border-[var(--color-bad)] hover:text-[var(--color-bad)] disabled:opacity-40"
                  aria-label={t("voice.settings.remove")}>
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {activeDownload && (
          <VoiceDownloadProgress
            download={activeDownload}
            onPause={() => void run(() => voiceApi.pause())}
            onResume={() => void run(() => voiceApi.install(activeDownload.pack))}
          />
        )}
        {failedDownload && (
          <VoiceDownloadProgress
            download={failedDownload}
            onResume={() => void run(() => voiceApi.install(failedDownload.pack))}
          />
        )}
        {status.installing && !activeDownload && !failedDownload && (
          <div className="flex items-center gap-2 text-[11px] text-[var(--color-muted)]">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />{t("voice.installing", { pct: status.install_pct })}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)]">{t("voice.settings.installedTitle", { count: installed.length })}</div>
        {installed.length === 0 ? (
          <p className="text-[12px] text-[var(--color-muted)]">{t("voice.settings.installedEmpty")}</p>
        ) : (
          <ul className="space-y-1.5">
            {installed.map((pack) => (
              <li key={pack.id} className="flex items-center gap-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-2">
                <Check size={14} className="shrink-0 text-[var(--color-good)]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium">{packLabel(pack.id)} <span className="mono text-[10px] text-[var(--color-muted)]">({pack.id})</span></div>
                  <div className="mono text-[10px] text-[var(--color-muted)] break-words">{fmtBytes(pack.installed_bytes)} · {pack.file}</div>
                </div>
                <button type="button" disabled={busy || status.installing} onClick={() => setRemoving(pack.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-muted)] hover:border-[var(--color-bad)] hover:text-[var(--color-bad)] disabled:opacity-40">
                  <Trash2 size={12} aria-hidden="true" />{t("voice.settings.remove")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="flex items-center gap-1.5 mono text-[10px] text-[var(--color-muted)] break-all">
          <FolderOpen size={12} className="shrink-0" aria-hidden="true" />{t("voice.settings.modelsDir", { path: status.models_dir })}
        </p>
      </div>

      {removing && (
        <ConfirmDialog
          danger
          title={t("voice.settings.removeTitle", { pack: packLabel(removing) })}
          message={t("voice.settings.removeBody")}
          confirmLabel={t("voice.settings.remove")}
          onConfirm={async () => {
            const pack = removing;
            setRemoving(null);
            await run(() => voiceApi.remove(pack));
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
