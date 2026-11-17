import { useTranslation } from "react-i18next";
import { Download, Loader2, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { useStore } from "../../store";
import { useAssets } from "./assetsStore";
import { UndoToasts } from "./DeleteConfirm";
import { downloadsMark } from "./modelsLogic";
import "./models.css";

/**
 * The downloads in the window's frame, on every screen: a mark that says what runs, what waits, what was downloaded and what needs a person,
 * and opens the Models screen with its downloads bar; and the "Deleted · Undo" lines of the installed files, which outlive the screen they
 * were started on.
 */
export default function DownloadsMark() {
  const { t } = useTranslation();
  const job = useAssets((s) => s.job);
  const aside = useAssets((s) => s.aside);
  const waiting = useAssets((s) => s.waiting);
  const done = useAssets((s) => s.finished.length);
  const unread = useAssets((s) => s.driveProblem);
  const deleteProblem = useAssets((s) => s.deleteProblem);
  const mark = downloadsMark(job, aside, waiting, done, unread !== null);
  const words = mark ? [
    mark.running ? (mark.pct === null ? t("models.frame.running") : t("models.frame.runningAt", { pct: mark.pct })) : null,
    mark.stopped ? t("models.frame.stopped") : null,
    mark.queued > 0 ? t("models.frame.queued", { count: mark.queued }) : null,
    mark.attention > 0 ? t("models.frame.attention", { count: mark.attention }) : null,
    mark.done > 0 ? t("models.frame.done", { count: mark.done }) : null,
  ].filter(Boolean).join(" · ") : "";
  const number = mark ? (mark.attention > 0 ? mark.attention : mark.queued + (mark.running || mark.stopped ? 1 : 0)) : 0;
  return (
    <>
      {mark && (
        <button type="button" data-downloads-mark={mark.attention > 0 ? "attention" : mark.running ? "running" : "idle"} title={`${t("models.frame.open")}: ${words}`} aria-label={`${t("models.frame.open")}: ${words}`}
          onClick={() => useStore.getState().setSection("models")}
          className={`relative shrink-0 inline-flex items-center gap-1 px-2 h-8 rounded-md text-[12px] transition-colors hover:bg-[var(--color-surface-2)] ${mark.attention > 0 ? "text-[var(--color-warn)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
          {mark.attention > 0 ? <TriangleAlert size={16} /> : mark.running ? <Loader2 size={16} className="animate-spin text-[var(--color-accent)]" /> : <Download size={16} />}
          {mark.running && mark.pct !== null && mark.attention === 0 ? <span className="mono">{mark.pct}%</span> : number > 0 && <span className="mono">{number}</span>}
        </button>
      )}
      <UndoToasts />
      {deleteProblem && (
        <div className="md-toasts frame problem" role="alert">
          <div className="md-toast">
            <span>{t("models.delete.failed", { why: deleteProblem.text ?? t("models.error.offline") })}</span>
            <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={() => useAssets.setState({ deleteProblem: null })}><X size={16} /></button>
          </div>
        </div>
      )}
    </>
  );
}
