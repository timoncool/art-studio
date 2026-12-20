import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { art } from "../../lib/art";
import BatchExport from "./BatchExport";
import { exportWorkIds, type ExportScope } from "./exportScope";
import "./libraryExport.css";

const periods = ["today", "week", "month", "custom", "all"] as const;
type Result = { scope: ExportScope; ids: string[]; error?: "range" | "badQuery" | "failed" };

function initial(): ExportScope {
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(v => String(v).padStart(2, "0")).join("-");
  return { period: "today", from: date, to: date };
}

/** Contents of the floating exporter. Selection, paging and the open project do not narrow the export. */
export default function LibraryExport({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [scope, setScope] = useState(initial);
  const [folders, setFolders] = useState<string[] | null>();
  const [folderAttempt, setFolderAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const invalid = scope.period === "custom" && (!scope.from || !scope.to || scope.from > scope.to);
  const current = result?.scope === scope ? result : undefined;
  const ids = current?.ids ?? [];
  const narrowed = !!scope.query || scope.folder !== undefined;
  const error = invalid ? "range" : current?.error;
  function change(patch: Partial<ExportScope>) {
    setScope(state => ({ ...state, ...patch }));
  }
  useEffect(() => {
    let live = true;
    void art.workFolders().then(response => {
      if (live) setFolders([...new Set(response.folders.filter(Boolean))]);
    }).catch(() => { if (live) setFolders(null); });
    return () => { live = false; };
  }, [folderAttempt]);

  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void exportWorkIds(scope, controller.signal).then(ids => {
        if (!controller.signal.aborted) setResult({ scope, ids });
      }).catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setResult({ scope, ids: [], error: cause instanceof RangeError ? "badQuery" : "failed" });
      });
    }, scope.query ? 260 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [scope, invalid]);

  return <div className="lb-export">
    <div role="group" aria-label={t("create.search.group.when")} className="lb-export-periods">
      {periods.map(period => (
        <button className="cr-chip cr-small" type="button" key={period} aria-pressed={scope.period === period}
          onClick={() => change({ period })}>
          {period === "custom" ? t("libraryExport.custom") :
            period === "all" && !narrowed ? t("libraryExport.all") : t(`create.search.when.${period}` as const)}
        </button>
      ))}
    </div>
    {scope.period === "custom" && <div className="lb-export-dates">
      <label>{t("libraryExport.from")}
        <input type="date" value={scope.from} max={scope.to} onChange={e => change({ from: e.target.value })} />
      </label>
      <label>{t("libraryExport.to")}
        <input type="date" value={scope.to} min={scope.from} onChange={e => change({ to: e.target.value })} />
      </label>
    </div>}
    <label>{t("libraryExport.query")}
      <input type="search" placeholder={t("create.search.placeholder")} value={scope.query ?? ""}
        onChange={e => change({ query: e.target.value })} />
    </label>
    <label>{t("libraryExport.folder")}
      <select value={scope.folder === undefined ? "*" : "=" + scope.folder}
        onChange={e => change({ folder: e.target.value === "*" ? undefined : e.target.value.slice(1) })}>
        <option value="*">{t("libraryExport.any")}</option>
        <option value="=">{t("library.folders.unfiled")}</option>
        {folders?.map(name => <option key={name} value={"=" + name}>{name}</option>)}
      </select>
    </label>
    {folders === null && <button type="button" className="cr-chip cr-small" onClick={() => setFolderAttempt(n => n + 1)}>
      {t("libraryExport.reloadFolders")}
    </button>}
    <div className="lb-export-summary" role="status" aria-live="polite">
      {error ? <span className="text-[var(--color-warn)]">{t(`libraryExport.${error}` as const)}</span> :
        !current ? t("libraryExport.counting") :
          ids.length ? t("libraryExport.found", { n: ids.length.toLocaleString(i18n.language) }) : t("libraryExport.empty")}
      {narrowed &&
        <button type="button" className="cr-chip cr-small ml-auto" onClick={() => setScope({ ...initial(), period: "all" })}>
          {t("libraryExport.all")}
        </button>}
      {error === "failed" && <button type="button" className="cr-chip cr-small" onClick={() => change({})}>{t("create.prompt.retry")}</button>}
    </div>
    <BatchExport embedded ids={ids} disabled={!!error || !ids.length} onStarted={onClose} />
  </div>;
}
