import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Loader2, RefreshCw } from "lucide-react";
import { journalApi, postCoded, subscribeToLocalJournalWrites } from "../../lib/api";
import { shown, type Shown } from "../../lib/errorText";
import { JOURNAL_CHANGED, WORKS_CHANGED, useChanged } from "../../lib/mcpBridge";
import {
  activityLevel, appliedSettings, filterActivity, loadRuns, measuredTiming, newestFirst, seconds,
  type ActivityLevel, type ActivityLine, type ActivitySource, type RunJournal,
} from "../../lib/runJournal";
import { backendName } from "../../lib/shell";
import en from "../../locales/en.json";
import { Problem } from "../shell/Problem";

const control = "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[12px] hover:border-[var(--color-accent)]";
const muted = "text-[var(--color-muted)]";
const cell = "px-2 py-1 text-right whitespace-nowrap";
const label = "px-2 py-1 text-left whitespace-nowrap";
const head = `font-normal ${muted}`;
const sources = ["any", "studio", "agent"] as const;
const levels = ["any", "work", "done", "error", "agent", "neutral"] as const;
const summaryColumns = ["model", "quant", "backend", "installedBuild", "size", "runs", "load", "stepsTotal", "perStep", "decode", "peak"] as const;

export default function RunsView() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [view, setView] = useState<"runs" | "activity">("runs");
  const [journal, setJournal] = useState<RunJournal | null>(null);
  const [activity, setActivity] = useState<ActivityLine[] | null>(null);
  const [source, setSource] = useState<ActivitySource>("any");
  const [level, setLevel] = useState<ActivityLevel>("any");
  const [problem, setProblem] = useState<Shown | null>(null);
  const [loading, setLoading] = useState(true);
  const [logsProblem, setLogsProblem] = useState<Shown | null>(null);
  const requests = useRef({ latest: 0 });

  const refresh = useCallback((background = false) => {
    const tracker = requests.current;
    const request = ++tracker.latest;
    const isLatest = () => request === tracker.latest;
    const pending = view === "runs"
      ? loadRuns(undefined, undefined, background).then((next) => {
        if (isLatest()) setJournal(next);
      })
      : journalApi.read(background).then((next) => { if (isLatest()) setActivity(next); });
    void pending.then(
      () => { if (isLatest()) setProblem(null); },
      (error: unknown) => { if (isLatest()) setProblem(shown(error)); },
    ).finally(() => { if (isLatest()) setLoading(false); });
  }, [view]);

  useEffect(() => {
    const tracker = requests.current;
    refresh(view === "activity");
    return () => { tracker.latest++; };
  }, [refresh, view]);
  useChanged(WORKS_CHANGED, () => { if (view === "runs") refresh(true); });
  useChanged(JOURNAL_CHANGED, () => { if (view === "activity") refresh(true); });
  useEffect(() => {
    if (view === "activity") return subscribeToLocalJournalWrites(() => refresh(true));
  }, [refresh, view]);

  const selectView = (next: typeof view) => {
    if (view === next) return;
    requests.current.latest++;
    setProblem(null);
    setLoading(true);
    setView(next);
  };
  const reload = () => { setLoading(true); refresh(); };
  const revealLogs = () => {
    setLogsProblem(null);
    postCoded("/diagnostics/logs/reveal", {}).catch((error: unknown) => setLogsProblem(shown(error)));
  };
  const actions = [{ label: t("runs.refresh"), run: reload }, { label: t("diag.logs"), run: revealLogs }];

  const missing = t("runs.missing");
  const number = (value: number) => value.toLocaleString(locale);
  const size = (width: number, height: number) => `${number(width)}×${number(height)}`;
  const timeFormat = { locale, unit: t("runs.unit.s"), missing };
  const time = (value: number | null | undefined) => seconds(value, timeFormat);
  const bytes = (value: number) => {
    if (value >= 1e9) return `${(value / 1e9).toLocaleString(locale, { maximumFractionDigits: 1 })} ${t("units.gb")}`;
    if (value >= 1e6) return `${number(Math.round(value / 1e6))} ${t("units.mb")}`;
    if (value >= 1e3) return `${number(Math.round(value / 1e3))} ${t("units.kb")}`;
    return `${number(value)} ${t("units.b")}`;
  };
  const activityText = (line: ActivityLine, classifiedLevel: ReturnType<typeof activityLevel>) => {
    if (line.source !== "agent" || classifiedLevel === "neutral" || !line.verb?.trim() || !line.kind?.trim()) {
      return line.text?.trim() ? line.text : missing;
    }
    const verb = Object.hasOwn(en.journal.verb, line.verb) ? t(`journal.verb.${line.verb as keyof typeof en.journal.verb}`) : line.verb;
    const kind = Object.hasOwn(en.journal.kind, line.kind) ? t(`journal.kind.${line.kind as keyof typeof en.journal.kind}`) : line.kind;
    return t("journal.line", { verb, kind, target: line.target ? ` ${t("journal.quoted", { name: line.target })}` : "" });
  };
  const visibleActivity = activity && filterActivity(activity, source, level).reverse();
  const operations = en.runs.operation;
  const peakSources = en.runs.source;

  return (
    <section className="mb-5" data-settings-part="runs">
      <h4 className={`mb-2 text-[11px] uppercase tracking-[0.14em] ${muted}`}>{t("runs.title")}</h4>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          <button type="button" className={`${control} aria-pressed:border-[var(--color-accent)]`} aria-pressed={view === "runs"} onClick={() => selectView("runs")}>{t("runs.generation")}</button>
          <button type="button" className={`${control} aria-pressed:border-[var(--color-accent)]`} aria-pressed={view === "activity"} onClick={() => selectView("activity")}>{t("runs.activity.title")}</button>
        </div>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={control} onClick={reload} aria-busy={loading}>
            <RefreshCw aria-hidden="true" size={13} className={loading ? "animate-spin" : ""} />{t("runs.refresh")}
          </button>
          <button type="button" className={control} onClick={revealLogs}><FolderOpen aria-hidden="true" size={13} />{t("diag.logs")}</button>
        </div>
      </div>
      {problem && <Problem className="mb-2" problem={{ text: t(view === "runs" ? "runs.problem" : "runs.activity.problem", { detail: problem.text }), code: problem.code }} actions={actions} />}
      {logsProblem && <Problem className="mb-2" problem={logsProblem} actions={[{ label: t("diag.logs"), run: revealLogs }]} />}
      {loading && !(view === "runs" ? journal : activity) && <Loader2 aria-hidden="true" size={14} className={`animate-spin ${muted}`} />}
      {view === "runs" ? (
        <>
          {journal?.read_error && <Problem className="mb-2" problem={{ text: t("runs.unreadable", { detail: journal.read_error }), code: null }} actions={actions} />}
          {journal && journal.unreadable_lines > 0 && <p className="mb-2 text-[11px] text-[var(--color-warn)]">{t("runs.badLines", { count: journal.unreadable_lines })}</p>}
          {journal && journal.runs.length === 0 && !journal.read_error && <p className={`text-[12px] ${muted}`}>{t("runs.empty")}</p>}
          {journal && journal.summary.length > 0 && (
            <>
              <h5 id="runs-medians" className={`mb-1 text-[11px] ${muted}`}>{t("runs.medians")}</h5>
              <div className="mb-3 overflow-x-auto rounded-lg border border-[var(--color-border)]" tabIndex={0} role="region" aria-labelledby="runs-medians">
                <table className="w-full mono text-[11px]" aria-labelledby="runs-medians">
                  <thead><tr>
                    {summaryColumns.map((column, index) => <th key={column} scope="col" className={`${head} ${index < 4 ? label : cell}`}>{t(`runs.col.${column}`)}</th>)}
                  </tr></thead>
                  <tbody>
                    {journal.summary.map((row) => (
                      <tr key={JSON.stringify([row.model, row.quant, row.backend, row.engine_version, row.width, row.height])} className="border-t border-[var(--color-border)]">
                        <td className={label}>{row.model}</td>
                        <td className={label}>{row.quant ?? missing}</td>
                        <td className={label}>{row.backend ? backendName(t, row.backend) : missing}</td>
                        <td className={label}>{row.engine_version?.trim() || missing}</td>
                        <td className={cell}>{size(row.width, row.height)}</td>
                        <td className={cell}>{number(row.runs)}</td>
                        <td className={cell}>{time(row.median_load_ms)}</td>
                        <td className={cell}>{time(row.median_steps_ms)}</td>
                        <td className={cell}>{row.median_step_ms !== null
                          ? `${row.median_step_ms.toLocaleString(locale, { maximumSignificantDigits: 3 })} ${t("runs.unit.ms")}` : missing}</td>
                        <td className={cell}>{time(row.median_decode_ms)}</td>
                        <td className={cell}>{row.median_peak_vram_bytes === null ? missing : bytes(row.median_peak_vram_bytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {journal && journal.runs.length > 0 && (
            <>
              <h5 id="runs-last" className={`mb-1 text-[11px] ${muted}`}>{t("runs.last")}</h5>
              <ul className="grid gap-1.5" aria-labelledby="runs-last">
                {newestFirst(journal.runs).map((run) => {
                  const settings = appliedSettings(run.settings, locale);
                  const build = run.build_id;
                  const operation = Object.hasOwn(operations, run.operation) ? t(`runs.operation.${run.operation as keyof typeof operations}`) : run.operation;
                  const peakSource = run.peak_source && Object.hasOwn(peakSources, run.peak_source)
                    ? t(`runs.source.${run.peak_source as keyof typeof peakSources}`) : run.peak_source || t("runs.source.none");
                  return (
                    <li key={`${run.work}|${run.at}`} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[11px]">
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 mono">
                        <span className={muted}>{new Date(run.at * 1000).toLocaleString(locale)}</span>
                        <span>{run.model}{run.quant ? ` · ${run.quant}` : ""}</span>
                        <span>{operation}</span>
                        <span>{size(run.width, run.height)}</span>
                        <span>{t("runs.steps", { replace: { count: number(run.steps) } })}</span>
                        {run.backend && <span>{backendName(t, run.backend)}</span>}
                        {build && <span>{t("runs.col.installedBuild")}: {build}</span>}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 mono">
                        <span>{t("runs.col.load")}: {time(measuredTiming(run, "load_ms"))}</span>
                        <span>{t("runs.col.stepsTotal")}: {time(measuredTiming(run, "steps_ms"))}</span>
                        <span>{t("runs.col.decode")}: {time(measuredTiming(run, "decode_ms"))}</span>
                        <span>{run.peak_vram_bytes === null ? t("runs.noPeak") : t("runs.peak", { size: bytes(run.peak_vram_bytes), source: peakSource })}</span>
                        {run.plan_vram_bytes !== null && <span>{t("runs.plan", { size: bytes(run.plan_vram_bytes) })}</span>}
                      </div>
                      {settings.length > 0 ? (
                        <details className="mt-1">
                          <summary className={`cursor-pointer ${muted}`}>{t("runs.applied")}</summary>
                          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 mono break-all">
                            {settings.map((entry) => <div key={entry.key} className="contents"><dt className={muted}>{entry.key}</dt><dd>{entry.value}</dd></div>)}
                          </dl>
                        </details>
                      ) : <p className={`mt-1 ${muted}`}>{t("runs.noSettings")}</p>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap gap-2 text-[12px]">
            <label className="flex items-center gap-1.5">
              {t("runs.activity.source")}
              <select className={control} value={source} onChange={(event) => setSource(event.currentTarget.value as ActivitySource)}>
                {sources.map((option) => <option key={option} value={option}>{t(`runs.activity.sources.${option}`)}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              {t("runs.activity.level")}
              <select className={control} value={level} onChange={(event) => setLevel(event.currentTarget.value as ActivityLevel)}>
                {levels.map((option) => <option key={option} value={option}>{t(`runs.activity.levels.${option}`)}</option>)}
              </select>
            </label>
          </div>
          {visibleActivity?.length === 0 && <p className={`text-[12px] ${muted}`}>{t("runs.activity.empty")}</p>}
          {visibleActivity && visibleActivity.length > 0 && (
            <ul aria-label={t("runs.activity.title")} className="grid gap-1.5">
              {visibleActivity.map((line) => {
                const classifiedLevel = activityLevel(line);
                const sourceLabel = classifiedLevel !== "neutral" && (line.source === "studio" || line.source === "agent")
                  ? t(`runs.activity.sources.${line.source}`) : missing;
                return (
                  <li key={line.id} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[12px]">
                    <div className={`flex flex-wrap gap-x-3 text-[11px] ${muted}`}>
                      <span className="mono">{new Date(line.at).toLocaleString(locale)}</span>
                      <span>{sourceLabel}</span>
                      <span className={classifiedLevel === "error" ? "text-[var(--color-warn)]" : undefined}>{t(`runs.activity.levels.${classifiedLevel}`)}</span>
                    </div>
                    <p className="break-words">{activityText(line, classifiedLevel)}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
