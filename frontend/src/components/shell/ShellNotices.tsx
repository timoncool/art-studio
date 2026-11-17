import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleCheck, Download, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { api } from "../../lib/api";
import { checkOutcome, checkUpdates, crashAnswer, installUpdate, networkReport, postponeUpdate, seenNews, shellChanged, startMachineCheck, updateEngine, updatesView, useShell } from "../../lib/shell";
import { openNews } from "../../lib/studioHub";
import { openSettings } from "../../lib/settingsNav";
import { useCommands } from "../../lib/commands";
import { errorText, shown, type Shown } from "../../lib/errorText";
import { Problem } from "./Problem";
import { fmtBytes } from "../../lib/format";
import { useStore } from "../../store";

const CRASH_SEEN = "art-crash-seen";

const crashSeen = (): string | null => {
  try {
    return sessionStorage.getItem(CRASH_SEEN);
  } catch {
    return null;
  }
};

const button = "shrink-0 px-2.5 py-1 rounded-md border border-[var(--color-border)] text-[12px] hover:border-[var(--color-accent)] disabled:opacity-40";

/** The strips under the header that belong to the studio itself: an update of the program, updates of the engines
 * with their size and a way to put them off, the news of a new version once, and the crash the last run ended in.
 * Its commands go to the palette. */
export default function ShellNotices() {
  const { t } = useTranslation();
  const [asked, setAsked] = useState<number | null>(null);
  const updates = useShell(updatesView, 20000);
  const outcome = checkOutcome(asked, updates.value);
  const { reload } = updates;
  useEffect(() => {
    if (outcome !== "checking") return;
    const timer = window.setInterval(reload, 1500);
    return () => window.clearInterval(timer);
  }, [outcome, reload]);
  const crash = useShell(crashAnswer);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ shown: Shown; again: () => void } | null>(null);
  const [seen, setSeen] = useState<string | null>(crashSeen);
  const tell = useStore((s) => s.pushActivity);

  const act = (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    work().then(shellChanged, (e: unknown) => setProblem({ shown: shown(e), again: () => act(what, work) })).finally(() => setBusy(null));
  };

  const network = useShell(networkReport);
  const offered = updates.value?.program && (!updates.value.program.postponed || outcome === "found");
  const done = (work: Promise<unknown>) => { work.then(shellChanged, (e: unknown) => tell(errorText(e), "error")); };
  const check = () => act("check", () => checkUpdates().then((answer) => setAsked(answer.round)));
  const later = () => act("later", () => postponeUpdate("program").then(() => setAsked(null)));
  useCommands("shell", [
    { id: "updates.check", label: t("shell.cmd.checkUpdates"), group: t("shell.cmd.group"), disabled: busy === "check" || outcome === "checking", run: check },
    { id: "updates.install", label: t("shell.cmd.install"), group: t("shell.cmd.group"), disabled: !offered, run: () => done(installUpdate()) },
    { id: "updates.later", label: t("shell.cmd.later"), group: t("shell.cmd.group"), disabled: !offered, run: later },
    { id: "engines.open", label: t("shell.cmd.engines"), group: t("shell.cmd.group"), run: () => openSettings("engines") },
    { id: "machine.check", label: t("shell.cmd.machine"), group: t("shell.cmd.group"), run: () => { done(startMachineCheck()); openSettings("models:machine"); } },
    {
      id: "offline.toggle", label: network.value?.offline ? t("shell.cmd.offlineOff") : t("shell.cmd.offlineOn"), group: t("shell.cmd.group"), disabled: !network.value,
      run: () => done(api.setSelection("offline", network.value?.offline ? "off" : "on")),
    },
  ]);

  const view = updates.value;
  const found = crash.value?.last;
  const showCrash = found && seen !== found.crash.when;
  const program = view?.program && (!view.program.postponed || outcome === "found") ? view.program : null;
  const engines = (view?.engines ?? []).filter((offer) => !offer.postponed);
  const progress = view?.progress;
  const unread = [{ error: updates.error, reload: updates.reload }, { error: crash.error, reload: crash.reload }].filter((read) => read.error !== null);
  const checkLine = outcome === "checking" || outcome === "latest";
  if (!program && engines.length === 0 && !view?.whats_new && !showCrash && !problem && unread.length === 0 && !checkLine && progress?.state !== "failed" && progress?.state !== "check_failed") return null;

  const strip = "flex items-center gap-3 px-4 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] text-[12px]";
  const notice = "mx-4 my-1 bg-[var(--color-surface)]";
  return (
    <div role="region" aria-label={t("shell.notices")} className="shrink-0">
      {outcome === "checking" && (
        <div role="status" className={strip}>
          <Loader2 size={14} className="shrink-0 animate-spin text-[var(--color-muted)]" />
          <span className="min-w-0 flex-1">{t("shell.update.checking")}</span>
        </div>
      )}
      {outcome === "latest" && view && (
        <div role="status" className={strip}>
          <CircleCheck size={14} className="shrink-0 text-[var(--color-accent)]" />
          <span className="min-w-0 flex-1">{t("shell.update.latest", { version: view.current })}</span>
          <button type="button" aria-label={t("shell.whatsNew.dismiss")} title={t("shell.whatsNew.dismiss")} className="shrink-0 p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]" onClick={() => setAsked(null)}><X size={14} /></button>
        </div>
      )}
      {program && (
        <div className={strip}>
          <Download size={14} className="shrink-0 text-[var(--color-accent)]" />
          <span className="min-w-0 flex-1">
            <b className="font-semibold">{t("shell.update.to", { version: program.version })}</b>
            <span className="ml-2 text-[var(--color-muted)]">
              {progress?.state === "downloading"
                ? t("shell.update.downloading", { done: fmtBytes(progress.done), total: progress.total === null ? "?" : fmtBytes(progress.total) })
                : program.in_place ? t("shell.update.signed") : t("shell.update.page")}
            </span>
          </span>
          <button type="button" className={button} disabled={busy !== null || progress?.state === "downloading"} onClick={() => act("install", installUpdate)}>
            {busy === "install" ? <Loader2 size={12} className="inline animate-spin" /> : program.in_place ? t("shell.update.install") : t("shell.update.open")}
          </button>
          <button type="button" className={button} disabled={busy !== null} onClick={later}>{t("shell.update.later")}</button>
        </div>
      )}
      {progress?.state === "failed" && (
        <Problem className={notice} problem={{ text: progress.code === "no_update_found" ? t("shell.update.notFound") : t("shell.update.failed", { detail: progress.detail }), code: progress.code }}
          actions={progress.code === "offline"
            ? [{ label: t("shell.problem.network"), run: () => openSettings("network:offline") }]
            : [{ label: t("shell.cmd.checkUpdates"), run: check }]} />
      )}
      {progress?.state === "check_failed" && outcome !== "checking" && (
        <Problem className={notice} problem={{ text: t("shell.update.checkFailed", { detail: progress.detail }), code: progress.state }}
          actions={[{ label: t("shell.cmd.checkUpdates"), run: check }]} />
      )}
      {engines.map((offer) => (
        <div key={offer.id} className={strip}>
          <Download size={14} className="shrink-0 text-[var(--color-muted)]" />
          <span className="min-w-0 flex-1">
            <b className="font-semibold">{t("shell.update.engine", { name: offer.name })}</b>
            <span className="ml-2 text-[var(--color-muted)]">{t("shell.update.engineSize", { size: fmtBytes(offer.bytes) })}</span>
          </span>
          <button type="button" className={button} disabled={busy !== null} onClick={() => act(`engine-${offer.id}`, () => updateEngine(offer.id))}>{t("shell.update.download")}</button>
          <button type="button" className={button} disabled={busy !== null} onClick={() => act(`later-${offer.id}`, () => postponeUpdate(offer.id))}>{t("shell.update.later")}</button>
        </div>
      ))}
      {view?.whats_new && (
        <div className={strip}>
          <Sparkles size={14} className="shrink-0 text-[var(--color-muted)]" />
          <span className="min-w-0 flex-1">{t("shell.whatsNew.updated", { version: view.whats_new })}</span>
          <button type="button" className={button} onClick={() => { openNews(); act("seen", seenNews); }}>{t("shell.whatsNew.show")}</button>
          <button type="button" aria-label={t("shell.whatsNew.dismiss")} title={t("shell.whatsNew.dismiss")} className="shrink-0 p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]" onClick={() => act("seen", seenNews)}><X size={14} /></button>
        </div>
      )}
      {showCrash && found && (
        <div role="alert" className={strip}>
          <TriangleAlert size={14} className="shrink-0 text-[var(--color-warn)]" />
          <span className="min-w-0 flex-1 break-words">
            <b className="font-semibold">{t("shell.crash.title")}</b>
            <span className="ml-2 text-[var(--color-muted)]">{found.explained?.text ?? t("shell.crash.unknown", { code: found.crash.code ?? found.crash.kind })}</span>
          </span>
          <button type="button" className={button} onClick={() => openSettings("quality:diagnostics")}>{t("shell.crash.details")}</button>
          <button type="button" aria-label={t("shell.whatsNew.dismiss")} title={t("shell.whatsNew.dismiss")} className="shrink-0 p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]"
            onClick={() => {
              try { sessionStorage.setItem(CRASH_SEEN, found.crash.when); } catch (e) { setProblem({ shown: shown(e), again: () => setSeen(found.crash.when) }); }
              setSeen(found.crash.when);
            }}><X size={14} /></button>
        </div>
      )}
      {problem && <Problem className={notice} problem={problem.shown} actions={[{ label: t("shell.problem.retry"), run: problem.again }, { label: t("shell.whatsNew.dismiss"), run: () => setProblem(null) }]} />}
      {unread.map((read) => read.error && <Problem key={read.error.text} className={notice} problem={read.error} actions={[{ label: t("shell.problem.retry"), run: read.reload }]} />)}
    </div>
  );
}
