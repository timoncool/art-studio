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
  const transcribing = useVoiceStore((s) => s.transcribing);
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
      await refresh();
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <div className="mono text-[11px] text-[var(--color-muted)]">
        {error ? <div role="alert" className="flex flex-wrap items-center gap-2">
          {voiceProblemText(t, error)}
          <button type="button" className="cr-chip" disabled={busy} onClick={() => { clearError(); void refresh(); }}>{t("voice.retry")}</button>
        </div> : <Loader2 role="status" aria-label={t("voice.settings.packLabel")} size={16} className="motion-safe:animate-spin" />}
      </div>
    );
  }

  const current = selectedPack(status);
  const ready = current?.installed && status.vad_installed;
  const download = status.download;
  const installed = installedPacks(status);
  const inUse = status.installing || status.recording || transcribing;
  const locked = busy || inUse;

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
            disabled={inUse}
            aria-disabled={busy || undefined}
            onChange={(e) => {
              if (locked) return;
              const next = e.currentTarget.value;
              void run(() => voiceApi.select(next));
            }}
            className="min-w-0 max-w-full basis-48 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none disabled:opacity-50"
          >
            {status.packs.map((pack) => (
              <option key={pack.id} value={pack.id} disabled={busy && pack.id !== status.selected_pack}>
                {packLabel(pack.id)} · {fmtBytes(pack.installed ? pack.installed_bytes : pack.download_bytes)}{pack.installed && status.vad_installed ? ` · ${t("voice.installed")}` : ""}
              </option>
            ))}
          </select>
        </div>

        {current && (
          <div className="flex items-start gap-2.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2">
            <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${ready ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12px] font-medium">{packLabel(current.id)} <span className="mono text-[10px] text-[var(--color-muted)]">({current.id})</span></div>
              <div className="mono text-[10px] text-[var(--color-muted)] break-words">
                {ready
                  ? t("voice.settings.installedStatus", { size: fmtBytes(current.installed_bytes), path: current.file })
                  : t("voice.settings.missingStatus", { size: fmtBytes(status.download_bytes) })}
              </div>
              {status.free_bytes != null && (
                <div className="mono text-[10px] text-[var(--color-muted)]">{t("voice.settings.freeSpace", { free: fmtBytes(status.free_bytes) })}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {ready ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-good)]">
                  <Check size={12} aria-hidden="true" />{t("voice.installed")}
                </span>
              ) : download?.pack === current.id ? null : (
                <button type="button" disabled={locked} onClick={() => void run(() => voiceApi.install(current.id))}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] text-[var(--color-accent-2)] hover:border-[var(--color-accent)] disabled:opacity-40">
                  <Download size={12} aria-hidden="true" />{t("voice.settings.install")}
                </button>
              )}
            </div>
          </div>
        )}

        {download && (
          <VoiceDownloadProgress
            download={download}
            busy={busy || status.recording || transcribing}
            onPause={() => void run(() => voiceApi.pause())}
            onResume={() => void run(() => voiceApi.install(download.pack))}
          />
        )}
        {status.installing && !download && (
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
                <button type="button" disabled={locked} onClick={() => setRemoving(pack.id)}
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
          disabled={locked}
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
