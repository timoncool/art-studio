import { useTranslation } from "react-i18next";
import { Check, Download, FolderDown, Loader2 } from "lucide-react";
import type { DownloadJob, FirstRunReport, SetupStatus } from "../../lib/api";
import ModelsFolder from "../ModelsFolder";
import { fmtBytes } from "../../lib/format";
import DownloadProgress from "../DownloadProgress";
import { downloadPlan, firstRunModelTerms } from "../../lib/firstRunPlan";
import { DownloadModelTerms } from "../models/DownloadModelTerms";
import { takenFromLabel } from "../../lib/programs";

const CAN = ["create", "edit", "lora", "library"] as const;

/** The second screen of the first run: what will be downloaded with sizes and their sum, the free space, and what the studio does meanwhile. */
export default function DownloadStep({ report, status, active, busy, onStart, onPause, onResume, onFolder, onLook, onNext, onBack }: {
  report: FirstRunReport;
  status: SetupStatus | null;
  active: DownloadJob | null;
  busy: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: (ids: string[]) => void;
  onFolder: () => void;
  onLook: () => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const running = active?.status === "downloading";
  const { rows, missing, found } = downloadPlan(report, t("firstRun.engine"), status?.components ?? []);
  const modelTerms = firstRunModelTerms(report.minimum);
  const noSpace = report.free_bytes != null && missing > report.free_bytes;
  return (
    <div className="mt-6 space-y-4">
      <h2 className="text-lg font-bold">{t("firstRun.downloadTitle")}</h2>
      <p className="text-[14px] text-[var(--color-muted)]">{t("firstRun.downloadLead")}</p>
      {active && active.status !== "completed" && <DownloadProgress job={active} onPause={onPause} onResume={onResume} />}
      {found && <p className="text-[13px]">{t("firstRun.foundModel", { name: found })}</p>}
      <ul className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px]">
            <span className="w-4 shrink-0 text-[var(--color-accent)]">{row.done && <Check size={15} strokeWidth={3} />}</span>
            <span className="min-w-0 flex-1 truncate">{row.name}{row.takenFrom && <span className="ml-2 text-[11px] text-[var(--color-accent)]">{takenFromLabel(t, row.takenFrom)}</span>}</span>
            <span className="mono text-[11px] text-[var(--color-muted)]">{fmtBytes(row.bytes)}</span>
          </li>
        ))}
      </ul>
      {modelTerms && <DownloadModelTerms models={[modelTerms]} />}
      {status && <ModelsFolder status={status} need={missing} />}
      <div className="text-[13px] text-[var(--color-muted)] space-y-0.5">
        {missing > 0 ? <div className="font-semibold text-[var(--color-text)]">{t("firstRun.total", { size: fmtBytes(missing) })}</div> : <div>{t("firstRun.nothingToFetch")}</div>}
        {!status && report.free_bytes != null && <div className={noSpace ? "text-[var(--color-warn)]" : ""}>{noSpace ? t("downloads.noSpace", { need: fmtBytes(missing), free: fmtBytes(report.free_bytes) }) : t("firstRun.free", { free: fmtBytes(report.free_bytes) })}</div>}
        <div>{t("firstRun.neighbours")}</div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {missing > 0 ? (
          <button type="button" onClick={onStart} disabled={busy || running || noSpace}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-sm font-semibold disabled:opacity-40 hover:brightness-105">
            {running ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}{t("firstRun.start")}
          </button>
        ) : (
          <button type="button" onClick={onNext} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-sm font-semibold hover:brightness-105">{t("firstRun.next")}</button>
        )}
        <button type="button" onClick={onLook} className="px-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">{t("firstRun.lookMeanwhile")}</button>
        {!running && (
          <button type="button" onClick={onFolder} className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-text)]">
            <FolderDown size={14} />{t("firstRun.folder")}
          </button>
        )}
        <button type="button" onClick={onBack} className="px-3 py-2.5 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">{t("firstRun.back")}</button>
      </div>
      <section aria-label={t("firstRun.canTitle")} className="rounded-xl border border-[var(--color-border)] px-3.5 py-3">
        <div className="text-[13px] font-semibold">{t("firstRun.canTitle")}</div>
        <ul className="mt-2 space-y-1 text-[13px] text-[var(--color-muted)]">
          {CAN.map((key) => <li key={key}>{t(`firstRun.can.${key}`)}</li>)}
        </ul>
      </section>
    </div>
  );
}
