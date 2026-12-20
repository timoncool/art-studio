import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, ExternalLink, FolderOpen, Loader2, Play, RotateCcw, ShieldAlert } from "lucide-react";
import { api } from "../../lib/api";
import { shown, type Shown } from "../../lib/errorText";
import { openSettings } from "../../lib/settingsNav";
import { Problem } from "../shell/Problem";
import { fmtBytes } from "../../lib/format";
import {
  backendName, enginesView, holdEngine, machineReport, rollbackEngine, setEngineFolder, shellChanged, startMachineCheck, updateEngine, useShell,
  type BackendView, type CompatRow, type EngineView,
} from "../../lib/shell";


const btn = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[12px] hover:border-[var(--color-accent)] disabled:opacity-40";
const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]";
const buildButton = `${btn} ${focus} min-w-0 max-w-full text-left aria-disabled:opacity-40`;
const heading = "text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-2";

/** The revisions of the engine this version of the program takes, and which one is on the disk. */
function CompatTable({ rows }: { rows: CompatRow[] }) {
  const { t } = useTranslation();
  return (
    <table className="w-full text-[12px]">
      <thead>
        <tr className="text-left text-[var(--color-muted)]">
          <th className="py-1 pr-3 font-medium">{t("shell.engines.compat.engine")}</th>
          <th className="py-1 pr-3 font-medium">{t("shell.engines.compat.revision")}</th>
          <th className="py-1 pr-3 font-medium">{t("shell.engines.compat.role")}</th>
          <th className="py-1 font-medium">{t("shell.engines.compat.state")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.engine}-${row.commit}`} className="border-t border-[var(--color-border)]">
            <td className="py-1 pr-3">{row.engine}</td>
            <td className="py-1 pr-3 mono">{row.commit}</td>
            <td className="py-1 pr-3">{t(`shell.engines.compat.${row.role}`)}</td>
            <td className="py-1">{row.installed ? t("shell.engines.compat.installed", { program: row.program }) : t("shell.engines.compat.taken", { program: row.program })}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Build({ engine, build, act, busy }: { engine: EngineView; build: BackendView; act: (what: string, work: () => Promise<unknown>) => void; busy: string | null }) {
  const { t } = useTranslation();
  const component = build.component;
  const key = `${engine.id}-${build.id}`;
  const updating = busy === `${key}-update`;
  const rollingBack = busy === `${key}-back`;
  const missing = !component?.installed && build.reason?.code === "engine_library_missing";
  return (
    <div className="px-3 py-2.5 space-y-1 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13px] font-semibold">{backendName(t, build.id)}</b>
        <span className={`text-xs ${build.supported ? "text-[var(--color-accent)]" : missing ? "text-[var(--color-muted)]" : "text-[var(--color-warn)]"}`}>
          {missing ? t("settings.notInstalled") : build.supported ? t("shell.engines.supported") : t("shell.engines.notSupported")}
        </span>
        {component?.held && <span className="text-xs text-[var(--color-muted)]">{t("shell.engines.held")}</span>}
        {component && <div className="ml-auto flex flex-wrap items-center gap-2">
          {component.installed && !component.update
            ? <span className="inline-flex items-center gap-1 text-xs text-[var(--color-muted)]"><Check size={13} aria-hidden="true" />{t("shell.engines.current")}</span>
            : <button type="button" className={buildButton} aria-disabled={updating || undefined}
            disabled={(busy !== null && !updating) || component.held}
            onClick={() => { if (busy === null) act(`${key}-update`, () => updateEngine(component.id)); }}>
            {updating && <Loader2 size={12} className="shrink-0 animate-spin" />}
            <span className="min-w-0">{component.installed ? t("shell.engines.update", { size: fmtBytes(component.update_bytes) }) : t("shell.engines.download", { size: fmtBytes(component.update_bytes || component.size) })}</span>
          </button>}
          {build.previous_commit && (
            <button type="button" className={buildButton} aria-disabled={rollingBack || undefined}
              disabled={(busy !== null && !rollingBack) || build.rollback_staged}
              onClick={() => { if (busy === null) act(`${key}-back`, () => rollbackEngine(component.id)); }}>
              <RotateCcw size={12} className="shrink-0" />
              <span className="min-w-0">{t("shell.engines.rollback", { commit: build.previous_commit })}</span>
            </button>
          )}
        </div>}
      </div>
      {build.installed_commit && <span className="mono text-[11px] text-[var(--color-muted)]">{t("shell.engines.onDisk", { commit: build.installed_commit })}</span>}
      {build.rollback_staged && <span className="ml-2 text-xs text-[var(--color-warn)]">{t("shell.engines.rollbackStaged")}</span>}
      {build.reason && !missing && <p className="text-xs leading-snug text-[var(--color-muted)] break-words">{build.reason.text}</p>}
      {component && (
        <details className="text-[11px] text-[var(--color-muted)]">
          <summary className="cursor-pointer py-1 hover:text-[var(--color-text)]">{t("partsBrowser.details")} · {fmtBytes(component.size)}</summary>
          <p className="mono text-[10px] text-[var(--color-muted)]" title={component.url ?? undefined}>
            {component.sha256 && <span className="block">{t("shell.engines.sha")} {component.sha256}</span>}
            {component.listed_commit && component.listed_commit !== build.installed_commit && component.listed_commit}
          </p>
          {component.installed && <label className="inline-flex items-center gap-1.5 text-[12px] cursor-pointer">
            <input type="checkbox" className={`h-3.5 w-3.5 shrink-0 accent-[var(--color-accent)] ${focus}`} checked={component.held} disabled={busy !== null}
              onChange={(e) => act(`${key}-hold`, () => holdEngine(component.id, e.target.checked))} />
            {t("partsBrowser.hold")}
          </label>}
        </details>
      )}
    </div>
  );
}

function OwnFolder({ engine, act, busy }: { engine: EngineView; act: (what: string, work: () => Promise<unknown>) => void; busy: string | null }) {
  const { t } = useTranslation();
  const [backend, setBackend] = useState(engine.own_folder?.backend ?? engine.backends[0]?.id ?? "");
  const choose = () => act(`${engine.id}-folder`, async () => {
    const picked = await api.pickFolder();
    if (picked.dir) await setEngineFolder(engine.id, backend, picked.dir);
  });
  return (
    <div className="px-3 py-2.5 space-y-1.5 border-t border-[var(--color-border)]">
      <div className="text-[12px] font-medium">{t("shell.engines.own.title")}</div>
      <p className="text-[11px] text-[var(--color-muted)] leading-snug">{t("shell.engines.own.hint")}</p>
      {engine.own_folder && <p className="mono text-[11px] break-all">{engine.own_folder.dir} ({backendName(t, engine.own_folder.backend)})</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select value={backend} onChange={(e) => setBackend(e.target.value)} aria-label={t("shell.engines.own.backend")}
          className="px-2 py-1 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] text-[12px]">
          {engine.backends.map((b) => <option key={b.id} value={b.id}>{backendName(t, b.id)}</option>)}
        </select>
        <button type="button" className={btn} disabled={busy !== null} onClick={choose}><FolderOpen size={12} />{t("shell.engines.own.choose")}</button>
        {engine.own_folder && <button type="button" className={btn} disabled={busy !== null} onClick={() => act(`${engine.id}-folder`, () => setEngineFolder(engine.id, null, null))}>{t("shell.engines.own.clear")}</button>}
      </div>
    </div>
  );
}

/** "Check this machine": a short run of every model that can run here, and its report to copy. */
export function MachineCheck() {
  const { t, i18n } = useTranslation();
  const last = useShell(machineReport);
  const [started, setStarted] = useState(false);
  const running = started || (last.value?.running ?? false);
  const [stage, setStage] = useState<string | null>(null);
  const [problem, setProblem] = useState<Shown | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => { if (timer.current !== null) window.clearInterval(timer.current); timer.current = null; };
  useEffect(() => stop, []);

  const follow = (jobId: string | null) => {
    stop();
    timer.current = window.setInterval(() => {
      machineReport().then(async (now) => {
        if (jobId) {
          const job = await api.job(jobId);
          setStage(job.msg ?? job.stage);
          if (job.status === "error") setProblem({ text: t("shell.machine.failed", { detail: job.error ?? job.stage ?? "" }), code: job.status });
          if (job.status === "cancelled") setCancelled(true);
        }
        if (!now.running) { stop(); setStarted(false); setStage(null); shellChanged(); }
      }).catch((e: unknown) => { stop(); setStarted(false); setProblem(shown(e)); });
    }, 1500);
  };
  useEffect(() => {
    if (last.value?.running && timer.current === null) follow(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last.value?.running]);
  const start = () => {
    setProblem(null);
    setCancelled(false);
    setStarted(true);
    startMachineCheck().then((job) => follow(job.job_id), (e: unknown) => { setStarted(false); setProblem(shown(e)); });
  };
  const copy = () => {
    const text = last.value?.report?.text;
    if (text) navigator.clipboard.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }, (e: unknown) => setProblem(shown(e)));
  };
  const report = last.value?.report;
  const failure = problem ?? last.error;
  return (
    <section data-settings-part="machine" className="mt-6">
      <h4 className={heading}>{t("shell.machine.title")}</h4>
      <p className="mb-2 text-[12px] leading-relaxed text-[var(--color-muted)]">{t("shell.machine.hint")}</p>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <button type="button" className={btn} disabled={running} onClick={start}>
          {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}{running ? t("shell.machine.running") : t("shell.machine.start")}
        </button>
        {report && <button type="button" className={btn} onClick={copy}>{copied ? <Check size={13} className="text-[var(--color-accent)]" /> : <Copy size={13} />}{copied ? t("prefs.copied") : t("shell.machine.copy")}</button>}
        {stage && <span className="mono text-[11px] text-[var(--color-muted)]">{stage}</span>}
      </div>
      {failure && !running && (
        <Problem className="mb-2" problem={failure} actions={problem
          ? [{ label: t("shell.machine.again"), run: start }, { label: t("shell.problem.engines"), run: () => openSettings("engines") }]
          : [{ label: t("shell.problem.retry"), run: last.reload }]} />
      )}
      {cancelled && !running && !failure && <p role="status" className="mb-2 text-[12px] text-[var(--color-muted)]">{t("shell.machine.cancelled")}</p>}
      {report
        ? (
          <>
            <p className="mb-1 text-[11px] text-[var(--color-muted)]">{t("shell.machine.at", { when: new Date(report.at * 1000).toLocaleString(i18n.language) })}</p>
            {report.results.some((r) => Object.keys(r.switched_off).length > 0) && <p className="mb-1 text-[12px]">{t("shell.machine.switchedOff")}</p>}
            <pre className="max-h-64 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2 mono text-[11px] leading-snug whitespace-pre-wrap break-words">{report.text}</pre>
          </>
        )
        : !running && <p className="text-[12px] text-[var(--color-muted)]">{t("shell.machine.none")}</p>}
    </section>
  );
}

/** Settings > Engines: what each engine is and how this computer supports it, the build on the disk with its
 * checksum, updates held back or taken, going back to the earlier build, a folder of the person's own, the table of
 * revisions the program takes. The check of this machine sits in Models and hardware. */
export default function EnginesSection() {
  const { t } = useTranslation();
  const view = useShell(enginesView);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ shown: Shown; again: () => void } | null>(null);
  const act = (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    work().then(shellChanged, (e: unknown) => setProblem({ shown: shown(e), again: () => act(what, work) })).finally(() => setBusy(null));
  };
  const data = view.value;
  return (
    <div className="min-w-0 max-w-2xl space-y-5">
      {problem && <Problem problem={problem.shown} actions={[{ label: t("shell.problem.retry"), run: problem.again }, { label: t("shell.whatsNew.dismiss"), run: () => setProblem(null) }]} />}
      {!problem && view.error && <Problem problem={view.error} actions={[{ label: t("shell.problem.retry"), run: view.reload }]} />}
      {data?.restart_needed && <p className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-[12px]">{t("shell.engines.restart")}</p>}
      {data && !data.cpu.ok && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--color-warn)] px-3 py-2 text-[12px]">
          <ShieldAlert size={15} className="mt-0.5 shrink-0 text-[var(--color-warn)]" />
          <span>{t("shell.engines.cpuLow", { missing: data.cpu.missing.join(", ").toUpperCase(), required: data.cpu.required.join(", ").toUpperCase() })}</span>
        </div>
      )}
      {!data && !view.error && <Loader2 size={14} className="animate-spin text-[var(--color-muted)]" />}
      {data?.engines.map((engine) => (
        <section key={engine.id} data-settings-part={`engine-${engine.id}`} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
          <div className="px-3 py-2.5 wrap-anywhere">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-[14px] font-semibold">{engine.name}</h4>
              <span className="mono text-[11px] text-[var(--color-muted)]">{engine.version}{engine.pin && engine.pin !== engine.version ? ` · ${t("shell.engines.pin", { pin: engine.pin })}` : ""}</span>
            </div>
            <p className="mt-1 text-[12px] text-[var(--color-muted)]">
              {t("shell.engines.about", { author: engine.about.author, publisher: engine.about.publisher, license: engine.about.license })}
            </p>
            {engine.about.url && (
              <a href={engine.about.url} target="_blank" rel="noreferrer" className={`mt-1 inline-flex items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline ${focus}`}>
                {t("shell.engines.source")}<ExternalLink size={11} />
              </a>
            )}
          </div>
          <div className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
            {engine.backends.map((build) => <Build key={build.id} engine={engine} build={build} act={act} busy={busy} />)}
          </div>
          {engine.backends.some((build) => build.component) && <OwnFolder engine={engine} act={act} busy={busy} />}
        </section>
      ))}
      {!!data?.compat.length && (
        <details data-settings-part="compat" className="border-t border-[var(--color-border)] pt-3">
          <summary className="cursor-pointer text-[13px] font-medium py-2">{t("shell.engines.compat.title")}</summary>
          <p className="mb-2 text-[11px] text-[var(--color-muted)]">{t("shell.engines.compat.hint", { program: data.program })}</p>
          <div className="wrap-anywhere overflow-x-auto"><CompatTable rows={data.compat} /></div>
        </details>
      )}
    </div>
  );
}
