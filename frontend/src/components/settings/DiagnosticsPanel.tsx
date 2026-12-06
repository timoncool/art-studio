import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bug, Check, Copy, FolderOpen, Loader2, Package, RefreshCw } from "lucide-react";
import { getCoded, postCoded, type GpuReport } from "../../lib/api";
import { issueReportUrl } from "../../lib/links";
import { shown, type Shown } from "../../lib/errorText";
import { crashAnswer, useShell } from "../../lib/shell";
import { Problem } from "../shell/Problem";

type Diagnostics = { text: string; report: { gpu: GpuReport } };
type DiagnosticCommand =
  | { kind: "copy" | "makePack" | "revealLogs" }
  | { kind: "reveal"; path: string };

/** How the run before this one ended: the crash in words with what to do, and the table of every code the studio
 * explains. */
function CrashBlock() {
  const { t } = useTranslation();
  const answer = useShell(crashAnswer);
  const [table, setTable] = useState(false);
  const data = answer.value;
  return (
    <div className="mb-3" data-settings-part="crash">
      {data?.last && <h5 className="text-[12px] font-medium mb-1">{t("shell.crash.title")}</h5>}
      {answer.error && <Problem problem={answer.error} actions={[{ label: t("shell.problem.retry"), run: answer.reload }]} />}
      {data && (data.last
        ? (
          <div className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-[12px] space-y-1">
            <p className="mono text-[11px] text-[var(--color-muted)] break-all">{data.last.crash.when} · {data.last.crash.code ?? data.last.crash.kind}{data.last.crash.module ? ` · ${data.last.crash.module}` : ""}</p>
            <p className="leading-snug">{data.last.explained?.text ?? t("shell.crash.unknown", { code: data.last.crash.code ?? data.last.crash.kind })}</p>
          </div>
        )
        : <p className="text-[12px] text-[var(--color-muted)]">{t("shell.crash.none")}</p>)}
      {data && (
        <>
          <button type="button" onClick={() => setTable((on) => !on)} aria-expanded={table} className="mt-1 text-[11px] underline text-[var(--color-muted)] hover:text-[var(--color-text)]">{t("shell.crash.table")}</button>
          {table && (
            <dl className="mt-1 space-y-1.5 text-[12px]">
              {data.table.map((row) => (
                <div key={row.code}><dt className="mono text-[11px]">{row.code}</dt><dd className="leading-snug text-[var(--color-muted)]">{row.text}</dd></div>
              ))}
            </dl>
          )}
        </>
      )}
    </div>
  );
}

/** The system as the studio sees it (card, driver, CUDA, ffmpeg, components, missing DLLs, the latest log), to copy into
 * an issue or to pack with the activity journal for a bug report; keys never get in. */
export default function DiagnosticsPanel() {
  const { t } = useTranslation();
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [readProblem, setReadProblem] = useState<Shown | null>(null);
  const [actionProblem, setActionProblem] = useState<{ command: DiagnosticCommand; problem: Shown } | null>(null);
  const [copied, setCopied] = useState(false);
  const [packing, setPacking] = useState(false);
  const [pack, setPack] = useState<string | null>(null);
  const latestRead = useRef(0);
  const pendingCommands = useRef(new Set<DiagnosticCommand["kind"]>());
  const load = useCallback(() => {
    const read = ++latestRead.current;
    getCoded<Diagnostics>("/diagnostics").then(
      (value) => {
        if (read !== latestRead.current) return;
        setDiag(value);
        setReadProblem(null);
      },
      (error: unknown) => {
        if (read === latestRead.current) setReadProblem(shown(error));
      },
    );
  }, []);
  useEffect(load, [load]);
  const commandLabels = {
    copy: t("diag.copy"),
    makePack: t("diag.pack"),
    reveal: t("diag.show"),
    revealLogs: t("diag.logs"),
  };
  const runCommand = async (command: DiagnosticCommand) => {
    const { kind } = command;
    const pending = pendingCommands.current;
    if (pending.has(kind)) return;
    pending.add(kind);
    try {
      switch (kind) {
        case "copy":
          if (!diag) return;
          await navigator.clipboard.writeText(diag.text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
          break;
        case "makePack": {
          setPacking(true);
          const report = await postCoded<{ path: string }>("/diagnostics/report", {});
          setPack(report.path);
          break;
        }
        case "reveal":
          await postCoded("/diagnostics/report/reveal", { path: command.path });
          break;
        case "revealLogs":
          await postCoded("/diagnostics/logs/reveal", {});
          break;
      }
      setActionProblem((current) => {
        if (current?.command.kind !== kind) return current;
        if (command.kind === "reveal" && current.command.kind === "reveal" && current.command.path !== command.path) return current;
        return null;
      });
    } catch (error) {
      setActionProblem({ command, problem: shown(error) });
    } finally {
      if (kind === "makePack") setPacking(false);
      pending.delete(kind);
    }
  };
  const btn = "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[12px] hover:border-[var(--color-accent)] disabled:opacity-40";
  return (
    <section className="mb-5" data-settings-part="diagnostics">
      <h4 className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)] mb-2">{t("diag.title")}</h4>
      <p className="mb-2 text-[12px] text-[var(--color-muted)] leading-relaxed">{t("diag.hint")}</p>
      <div className="flex flex-wrap gap-2 mb-2">
        <button onClick={() => void runCommand({ kind: "copy" })} disabled={!diag} className={btn}>{copied ? <Check size={13} className="text-[var(--color-accent)]" /> : <Copy size={13} />}{copied ? t("prefs.copied") : commandLabels.copy}</button>
        <button onClick={() => void runCommand({ kind: "makePack" })} disabled={packing} className={btn}>{packing ? <Loader2 size={13} className="animate-spin" /> : <Package size={13} />}{commandLabels.makePack}</button>
        <a href={issueReportUrl(__APP_VERSION__, diag?.report.gpu)} target="_blank" rel="noreferrer" className={btn}><Bug size={13} />{t("diag.report")}</a>
        <button onClick={() => void runCommand({ kind: "revealLogs" })} className={btn}><FolderOpen size={13} />{commandLabels.revealLogs}</button>
        <button onClick={load} className={btn}><RefreshCw size={13} />{t("diag.refresh")}</button>
      </div>
      {pack && (
        <p className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-[var(--color-muted)]">{t("diag.packed")}</span>
          <span className="mono break-all">{pack}</span>
          <button onClick={() => void runCommand({ kind: "reveal", path: pack })} className="inline-flex items-center gap-1 underline text-[var(--color-muted)] hover:text-[var(--color-text)]"><FolderOpen size={12} />{commandLabels.reveal}</button>
        </p>
      )}
      {readProblem && <Problem problem={readProblem} actions={[{ label: t("diag.refresh"), run: load }]} className="mb-2" />}
      {actionProblem && <Problem problem={actionProblem.problem} actions={[{
        label: commandLabels[actionProblem.command.kind],
        run: () => void runCommand(actionProblem.command),
      }]} className="mb-2" />}
      <CrashBlock />
      {diag ? <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2 mono text-[11px] leading-snug whitespace-pre-wrap break-words">{diag.text}</pre>
        : !readProblem && <Loader2 size={14} className="animate-spin text-[var(--color-muted)]" />}
    </section>
  );
}
