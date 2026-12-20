import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { FileOutput, Download, Loader2, TriangleAlert, X } from "lucide-react";
import { api } from "../../lib/api";
import { useStore } from "../../store";
import { named } from "../../lib/a11y";
import { useTransfers } from "../../lib/transfers";
import UtilityWindow from "../shell/UtilityWindow";
import TransferList from "./TransferList";
import { useAssets } from "./assetsStore";
import { UndoToasts } from "./DeleteConfirm";
import type { SetupHistory } from "./DownloadsBar";
import { FINISHED_KEPT, askOfJob, downloadsMark } from "./modelsLogic";
import "./models.css";

const LibraryExport = lazy(() => import("../library/LibraryExport"));

// The toolbar stays mounted while the window is collapsed. Catalog files
// already have their own finished rows in assetsStore; keep setup jobs separate.
function useSetupHistory(): SetupHistory {
  const [rows, setRows] = useState<SetupHistory["rows"]>([]);
  useEffect(() => {
    const seen = new Set<string>();
    const capture = ({ job }: Pick<ReturnType<typeof useAssets.getState>, "job">) => {
      if (!job || job.status !== "completed" || !job.ids.length || askOfJob(job.ids[0]) || seen.has(job.id)) return;
      seen.add(job.id);
      const { id, ids, label, total } = job;
      setRows(old => [{ id, ids, label, total }, ...old].slice(0, FINISHED_KEPT));
    };
    capture(useAssets.getState());
    return useAssets.subscribe(capture);
  }, []);
  return { rows, remove: id => setRows(old => old.filter(row => row.id !== id)), clear: () => setRows([]) };
}

export default function DownloadsMark() {
  const { t } = useTranslation();
  // The generator can start a setup download while neither Models nor the
  // transfer window is mounted. Pick it up once; assetsStore drives polling.
  const downloading = useStore(s => s.progress.stage === "download");
  useEffect(() => {
    const current = useAssets.getState().job;
    if (!downloading || current?.status === "downloading") return;
    let live = true;
    void api.setupStatus().then(({ active }) => {
      if (live && active && useAssets.getState().job === current) useAssets.getState().seen(active);
    }, () => { /* Status errors and manual retry belong to TransferList. */ });
    return () => { live = false; };
  }, [downloading]);
  const trigger = useRef<HTMLButtonElement>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const open = useTransfers(s => s.downloadsOpen);
  const exporting = useTransfers(s => s.exportRequested);
  const rows = useTransfers(s => s.rows);
  const close = () => useTransfers.setState({ downloadsOpen: false });
  const closeExport = () => useTransfers.setState({ exportRequested: false });
  const job = useAssets((s) => s.job);
  const aside = useAssets((s) => s.aside);
  const waiting = useAssets((s) => s.waiting);
  const history = useSetupHistory();
  const done = useAssets((s) => s.finished.length) + history.rows.length;
  const unread = useAssets((s) => s.driveProblem);
  const deleteProblem = useAssets((s) => s.deleteProblem);
  const model = downloadsMark(job, aside, waiting, done, unread !== null);
  const running = rows.filter(row => row.status === "running");
  const mark = {
    running: !!model?.running || running.length > 0,
    pct: model?.running ? model.pct : running.length === 1 && running[0].total > 1 ? Math.floor(100 * running[0].done / running[0].total) : null,
    stopped: model?.stopped, queued: model?.queued ?? 0,
    attention: (model?.attention ?? 0) + rows.filter(row => row.status === "failed").length,
    done: done + rows.filter(row => row.status === "done").length,
  };
  const words = [
    mark.running ? (mark.pct === null ? t("models.frame.running") : t("models.frame.runningAt", { pct: mark.pct })) : null,
    mark.stopped ? t("models.frame.stopped") : null,
    mark.queued > 0 ? t("models.frame.queued", { count: mark.queued }) : null,
    mark.attention > 0 ? t("models.frame.attention", { count: mark.attention }) : null,
    mark.done > 0 ? t("models.frame.done", { count: mark.done }) : null,
  ].filter(Boolean).join(" · ");
  const label = [t("models.frame.open"), words].filter(Boolean).join(": ");
  const number = mark.attention || mark.queued + running.length + (model?.running || mark.stopped ? 1 : 0);
  return (
    <>
      <button type="button" ref={exportTrigger} data-export-mark="" aria-expanded={exporting}
        aria-controls={exporting ? "library-export" : undefined} aria-haspopup="dialog"
        title={t("libraryExport.title")} aria-label={t("libraryExport.title")}
        className="inline-flex items-center justify-center shrink-0 w-8 h-8 rounded-md text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] aria-expanded:text-[var(--color-accent)]"
        onClick={() => useTransfers.setState({ exportRequested: !exporting })}><FileOutput size={16} /></button>
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={open ? "transfers" : undefined} aria-haspopup="dialog" data-downloads-mark={mark.attention > 0 ? "attention" : mark.running ? "running" : "idle"} title={label} aria-label={label}
          onClick={() => useTransfers.setState({ downloadsOpen: !open })}
          className={`relative shrink-0 inline-flex items-center gap-1 px-2 h-8 rounded-md text-[12px] transition-colors hover:bg-[var(--color-surface-2)] ${mark.attention > 0 ? "text-[var(--color-warn)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
          {mark.attention > 0 ? <TriangleAlert size={16} /> : mark.running ? <Loader2 size={16} className="animate-spin text-[var(--color-accent)]" /> : <Download size={16} />}
          {mark.running && mark.pct !== null && mark.attention === 0 ? <span className="mono">{mark.pct}%</span> : number > 0 && <span className="mono">{number}</span>}
      </button>
      {open && <UtilityWindow id="transfers" title={t("models.bar.title")} width={496} anchor={trigger} close={close}>
        <TransferList history={history} />
      </UtilityWindow>}
      {exporting && <UtilityWindow id="library-export" title={t("libraryExport.title")} width={452} anchor={exportTrigger} close={closeExport}>
        <Suspense fallback={<p className="transfer-empty">{t("models.loading")}</p>}>
          <LibraryExport onClose={closeExport} />
        </Suspense>
      </UtilityWindow>}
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
