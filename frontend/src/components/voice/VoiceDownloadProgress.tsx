import { useTranslation } from "react-i18next";
import { Loader2, Pause, Play, RotateCw, TriangleAlert } from "lucide-react";
import { fmtBytes } from "../../lib/format";
import { downloadPct, packLabel, voiceProblemText } from "../../lib/voicePacks";
import type { VoiceDownload } from "../../lib/voiceApi";

/** Progress of a TinyASR pack download: phase, bytes of total, speed, pause/resume, error and retry. */
export default function VoiceDownloadProgress({ download, busy, onPause, onResume }: {
  download: VoiceDownload;
  busy?: boolean;
  onPause?: () => void;
  onResume?: () => void;
}) {
  const { t } = useTranslation();
  const failed = Boolean(download.error);
  const paused = download.paused && !failed;
  const active = !failed && !paused;
  const pct = downloadPct(download);
  const action = active ? (download.phase === "extract" ? undefined : onPause) : onResume;
  const Icon = active ? Pause : failed ? RotateCw : Play;
  const actionLabel = active ? t("downloads.pause") : failed ? t("voice.retry") : t("downloads.resume");
  const title = failed
    ? t("voice.failed")
    : paused
      ? t("downloads.paused")
      : download.phase === "extract"
        ? t("downloads.phaseExtract")
        : t("downloads.phaseDownload");
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/50 px-3 py-2.5">
      <div className="flex items-center gap-2">
        {failed ? (
          <TriangleAlert size={14} className="shrink-0 text-[var(--color-warn)]" aria-hidden="true" />
        ) : active ? (
          <Loader2 size={14} className="shrink-0 motion-safe:animate-spin text-[var(--color-accent)]" aria-hidden="true" />
        ) : null}
        <span role="status" className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[12px] font-medium">{packLabel(download.pack)} · {title}</span>
        {action && (
          <button type="button" aria-disabled={busy || undefined} onClick={busy ? undefined : action}
            className={`inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] aria-disabled:opacity-50 ${active
              ? "border border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]"
              : "bg-[var(--color-accent-fill)] font-semibold text-[var(--color-on-accent)] hover:brightness-105"}`}>
            <Icon size={11} aria-hidden="true" />{actionLabel}
          </button>
        )}
      </div>
      {failed && download.error && (
        <p role="alert" className="mt-1.5 text-[11px] leading-snug text-[var(--color-warn)] break-words">
          {voiceProblemText(t, download.error)}
        </p>
      )}
      {!failed && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]" role="progressbar" aria-label={packLabel(download.pack)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={download.total > 0 ? Math.round(pct) : undefined}>
          <div className="h-full bg-[var(--color-accent)] motion-safe:transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </div>
      )}
      {!failed && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 mono text-[11px] text-[var(--color-muted)]">
          {download.total > 0 && <span>{t("downloads.progress", { done: fmtBytes(download.downloaded), total: fmtBytes(download.total) })}</span>}
          {active && download.speed_bps > 0 && <span>{t("downloads.speed", { speed: fmtBytes(download.speed_bps) })}</span>}
          {active && download.total > 0 && <span>{Math.round(pct)}%</span>}
        </div>
      )}
    </div>
  );
}
