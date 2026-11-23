import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { postCoded } from "../../lib/api";
import { fmtBytes } from "../../lib/format";
import { shown, type Shown } from "../../lib/errorText";
import { backendName } from "../../lib/shell";
import { Problem } from "../shell/Problem";
import { appliedSettings, loadRuns, newestFirst, seconds, type RunJournal as Journal } from "../../lib/runJournal";

/** What the pictures took on this computer: the medians of load, step and decode and the memory at the peak for each model and quantization, and the latest runs with the settings the engine applied. */
export default function RunJournal() {
  const { t, i18n } = useTranslation();
  const [journal, setJournal] = useState<Journal | null>(null);
  const [problem, setProblem] = useState<Shown | null>(null);
  const [loading, setLoading] = useState(true);
  const fetchRuns = useCallback(() => loadRuns()
    .then((j) => { setJournal(j); setProblem(null); }, (e: unknown) => setProblem(shown(e)))
    .finally(() => setLoading(false)), []);
  useEffect(() => { void fetchRuns(); }, [fetchRuns]);
  const load = () => { setLoading(true); void fetchRuns(); };
  const [logsProblem, setLogsProblem] = useState<Shown | null>(null);
  const revealLogs = () => { setLogsProblem(null); postCoded("/diagnostics/logs/reveal", {}).catch((e: unknown) => setLogsProblem(shown(e))); };
  const actions = [{ label: t("runs.refresh"), run: load }, { label: t("diag.logs"), run: revealLogs }];
  const btn = "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[12px] hover:border-[var(--color-accent)] disabled:opacity-40";
  const operations: Record<string, string> = {
    create: t("runs.operation.create"), refine: t("runs.operation.refine"), fill: t("runs.operation.fill"),
    edit: t("runs.operation.edit"), upscale: t("runs.operation.upscale"), extend: t("runs.operation.extend"),
  };
  const sources: Record<string, string> = {
    process: t("runs.source.process"), card: t("runs.source.card"), engine: t("runs.source.engine"), none: t("runs.source.none"),
  };
  const cell = "px-2 py-1 text-right whitespace-nowrap";
  const head = "px-2 py-1 text-left font-normal text-[var(--color-muted)] whitespace-nowrap";
  const number = "px-2 py-1 text-right font-normal text-[var(--color-muted)] whitespace-nowrap";
  return (
    <section className="mb-5" data-settings-part="runs">
      <h4 className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-2">{t("runs.title")}</h4>
      <p className="mb-2 text-[12px] text-[var(--color-muted)] leading-relaxed">{t("runs.hint")}</p>
      <div className="flex flex-wrap gap-2 mb-2">
        <button onClick={load} disabled={loading} aria-busy={loading} className={btn}>
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />{t("runs.refresh")}
        </button>
      </div>
      {problem && <Problem className="mb-2" problem={{ text: t("runs.problem", { detail: problem.text }), code: problem.code }} actions={actions} />}
      {logsProblem && <Problem className="mb-2" problem={logsProblem} actions={[{ label: t("diag.logs"), run: revealLogs }]} />}
      {journal?.read_error && <Problem className="mb-2" problem={{ text: t("runs.unreadable", { detail: journal.read_error }), code: null }} actions={actions} />}
      {journal && journal.unreadable_lines > 0 && <p className="mb-2 text-[11px] text-[var(--color-warn)]">{t("runs.badLines", { count: journal.unreadable_lines })}</p>}
      {!journal && !problem && <Loader2 size={14} className="animate-spin text-[var(--color-muted)]" />}
      {journal && journal.runs.length === 0 && !journal.read_error && <p className="text-[12px] text-[var(--color-muted)]">{t("runs.empty")}</p>}
      {journal && journal.summary.length > 0 && (
        <>
        <h5 id="runs-medians" className="mb-1 text-[11px] text-[var(--color-muted)]">{t("runs.medians")}</h5>
        <div className="mb-3 overflow-x-auto rounded-lg border border-[var(--color-border)]">
          <table className="w-full mono text-[11px]" aria-labelledby="runs-medians">
            <thead><tr>
              <th scope="col" className={head}>{t("runs.col.model")}</th><th scope="col" className={head}>{t("runs.col.quant")}</th><th scope="col" className={head}>{t("runs.col.build")}</th>
              <th scope="col" className={number}>{t("runs.col.size")}</th><th scope="col" className={number}>{t("runs.col.runs")}</th><th scope="col" className={number}>{t("runs.col.load")}</th>
              <th scope="col" className={number}>{t("runs.col.step")}</th><th scope="col" className={number}>{t("runs.col.decode")}</th><th scope="col" className={number}>{t("runs.col.peak")}</th>
            </tr></thead>
            <tbody>
              {journal.summary.map((row) => (
                <tr key={`${row.model}|${row.quant}|${row.backend}|${row.width}x${row.height}`} className="border-t border-[var(--color-border)]">
                  <td className="px-2 py-1 whitespace-nowrap">{row.model}</td>
                  <td className="px-2 py-1 whitespace-nowrap">{row.quant ?? "–"}</td>
                  <td className="px-2 py-1 whitespace-nowrap">{row.backend ? backendName(t, row.backend) : "–"}</td>
                  <td className={cell}>{row.width}×{row.height}</td>
                  <td className={cell}>{row.runs}</td>
                  <td className={cell}>{seconds(row.median_load_ms)} {t("runs.unit.s")}</td>
                  <td className={cell}>{row.median_step_ms === null ? "–" : `${Math.round(row.median_step_ms)} ${t("runs.unit.ms")}`}</td>
                  <td className={cell}>{seconds(row.median_decode_ms)} {t("runs.unit.s")}</td>
                  <td className={cell}>{row.median_peak_vram_bytes === null ? "–" : fmtBytes(row.median_peak_vram_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {journal && journal.runs.length > 0 && <h5 id="runs-last" className="mb-1 text-[11px] text-[var(--color-muted)]">{t("runs.last")}</h5>}
      {journal && journal.runs.length > 0 && (
        <ul className="grid gap-1.5" aria-labelledby="runs-last">
          {newestFirst(journal.runs).map((run) => (
            <li key={`${run.work}|${run.at}`} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[11px]">
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 mono">
                <span>{new Date(run.at * 1000).toLocaleString(i18n.language)}</span>
                <span>{run.model}{run.quant ? ` · ${run.quant}` : ""}</span>
                <span>{operations[run.operation] ?? run.operation}</span>
                <span>{run.width}×{run.height}, {t("runs.steps", { count: run.steps })}</span>
                <span>{t("runs.took", { load: seconds(run.load_ms), step: seconds(run.steps_ms), decode: seconds(run.decode_ms) })}</span>
                <span>{run.peak_vram_bytes === null ? t("runs.noPeak") : t("runs.peak", { size: fmtBytes(run.peak_vram_bytes), source: sources[run.peak_source ?? "none"] ?? run.peak_source ?? "" })}</span>
                {run.plan_vram_bytes !== null && <span>{t("runs.plan", { size: fmtBytes(run.plan_vram_bytes) })}</span>}
              </div>
              <details className="mt-1">
                <summary className="cursor-pointer text-[var(--color-muted)]">{t("runs.applied")}</summary>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 mono break-all">
                  {appliedSettings(run.settings).map((one) => <div key={one.key} className="contents"><dt className="text-[var(--color-muted)]">{one.key}</dt><dd>{one.value}</dd></div>)}
                </dl>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
