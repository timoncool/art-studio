import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleCheck, Download, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { api } from "../../lib/api";
import { checkOutcome, checkProgram, crashAnswer, installUpdate, networkReport, postponeUpdate, seenNews, setupStatusView, shellChanged, startMachineCheck, updateEngine, updatesView, useEngineOffers, useShell, useUpdateCheck } from "../../lib/shell";
import { openNews } from "../../lib/studioHub";
import { openSettings } from "../../lib/settingsNav";
import { useCommands } from "../../lib/commands";
import { errorText, shown, type Shown } from "../../lib/errorText";
import { Problem } from "./Problem";
import { fmtBytes } from "../../lib/format";
import { engineStep, fmtEngineBytes, hasResumableCatalogueDownload, stripText } from "../../lib/engineOffers";
import { LINKS } from "../../lib/links";
import { useStore } from "../../store";
import { useAssets } from "../models/assetsStore";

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
  const { t, i18n } = useTranslation();
  const { asked, checking, problem: checkProblem, setAsked, observeRound } = useUpdateCheck();
  const updates = useShell(updatesView, 20000);
  const { value: view, revision, error: updatesError, reload, poll: pollUpdates } = updates;
  const outcome = checking ? "checking" : checkOutcome(asked, view);
  const round = view?.check.round;
  const updateRead = view?.read;
  useEffect(() => {
    if (round !== undefined && updateRead !== undefined) observeRound(round, updateRead);
  }, [round, updateRead, observeRound]);
  useEffect(() => {
    if (outcome !== "checking") return;
    const timer = window.setInterval(pollUpdates, 1500);
    return () => window.clearInterval(timer);
  }, [outcome, pollUpdates]);
  const crash = useShell(crashAnswer);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ shown: Shown; again: () => void } | null>(null);
  const [seen, setSeen] = useState<string | null>(crashSeen);
  const tell = useStore((s) => s.pushActivity);

  const engineQueue = useEngineOffers();
  const aside = useAssets((s) => s.aside);
  const engines = view ? view.engines.filter((offer) => !offer.postponed) : [];
  const engineLine = stripText(engines);
  const enginePending = engineQueue.current !== null || engineQueue.queue.length > 0;
  const watchSetup = engineLine !== null || enginePending;
  const { value: status, revision: setupRevision, error: setupError, reload: reloadSetup, poll: pollSetup } = useShell(setupStatusView, null, watchSetup);
  const setupPollMs = enginePending || status?.active?.status === "downloading" ? 1000 : 10000;
  useEffect(() => {
    if (!watchSetup) return;
    const timer = window.setInterval(pollSetup, setupPollMs);
    return () => window.clearInterval(timer);
  }, [watchSetup, pollSetup, setupPollMs]);
  const setupAfter = useRef(0);
  const revalidation = useRef<{ settling: string | null; idle: boolean; revision: number; setupAfter: number | null } | null>(null);
  const postponing = useRef(false);
  const [laterBusy, setLaterBusy] = useState(false);
  const [laterRevision, setLaterRevision] = useState<number | null>(null);
  const [laterProblems, setLaterProblems] = useState<Record<string, Shown>>({});
  const focusAfterLater = useRef<Element | null>(null);
  const engineStrip = useRef<HTMLDivElement>(null);
  const notices = useRef<HTMLDivElement>(null);
  const waitingForLater = laterRevision !== null && (updatesError !== null || revision === null || revision < laterRevision);
  if (laterRevision !== null && !waitingForLater) setLaterRevision(null);

  useEffect(() => {
    if (postponing.current) return;
    const before = useEngineOffers.getState();
    const active = status?.active;
    let fresh = setupError === null && setupRevision !== null && setupRevision >= setupAfter.current;
    let offers = view && updatesError === null && !waitingForLater ? view.engines : null;
    const downloadId = before.current?.downloadId;
    if (fresh && setupRevision !== null) {
      const settling = downloadId && (active?.id !== downloadId || active.status !== "downloading") ? downloadId : null;
      const idle = active?.status !== "downloading" && !hasResumableCatalogueDownload(active, aside);
      if (settling || (idle && !before.current && before.queue.length > 0)) {
        let validation = revalidation.current;
        // A read started before the download stopped cannot confirm installation or an external deferral.
        if (!validation || (settling !== null && validation.settling !== settling) || (!validation.idle && idle)) {
          let installationRead = validation?.setupAfter ?? null;
          if (settling && validation?.settling !== settling) {
            shellChanged();
            installationRead = active?.id !== settling || active.status === "completed" ? reloadSetup() : null;
          }
          validation = { settling, idle, revision: reload(), setupAfter: installationRead };
          revalidation.current = validation;
        }
        if (validation.setupAfter !== null && setupRevision < validation.setupAfter) fresh = false;
        if (revision === null || revision < validation.revision) offers = null;
      } else {
        revalidation.current = null;
      }
    }

    const { start, state } = engineStep(before, { offers, status, fresh, aside });
    if (state.refused !== before.refused && before.current) {
      const { id, name } = before.current;
      state.refused[id] = { ...state.refused[id], name };
    }
    if (start === null) {
      if (state !== before) {
        useEngineOffers.setState({
          ...state,
          waiting: before.waiting && state.queue.includes(before.waiting) ? before.waiting : null,
        });
      }
      return;
    }

    const name = view?.engines.find((offer) => offer.id === start)?.name ?? start;
    if (!before.claim(start, name, before, state)) return;
    revalidation.current = null;
    void updateEngine(start).then(({ download }) => {
      shellChanged();
      setupAfter.current = reloadSetup();
      before.started(start, download.id);
    }, (error: unknown) => {
      setupAfter.current = reloadSetup();
      const problem = shown(error);
      if (problem.code === "busy") {
        before.wait(start);
      } else {
        before.refuse(start, { ...problem, name });
      }
    });
  }, [engineQueue, aside, view, revision, updatesError, status, setupRevision, setupError, waitingForLater, reload, reloadSetup]);

  useEffect(() => {
    const origin = focusAfterLater.current;
    if (laterBusy || waitingForLater || !origin) return;
    focusAfterLater.current = null;
    const focused = document.activeElement;
    if (focused !== document.body && focused !== origin) return;
    const enabledButton = "button:not([disabled])";
    if (focused === origin && origin.isConnected && origin.matches(enabledButton)) return;
    const next = engineLine
      ? engineStrip.current?.querySelector<HTMLButtonElement>(enabledButton)
      : notices.current?.querySelector<HTMLButtonElement>(`[data-after-engines] ${enabledButton}`);
    if (next) {
      next.focus();
    } else {
      const main = document.querySelector("main");
      if (!main) return;
      if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
      main.focus();
    }
  }, [laterBusy, waitingForLater, engineLine]);

  const act = (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    work().then(shellChanged, (e: unknown) => setProblem({ shown: shown(e), again: () => act(what, work) })).finally(() => setBusy(null));
  };

  const network = useShell(networkReport);
  const offered = updates.value?.program && (!updates.value.program.postponed || outcome === "found");
  const done = (work: Promise<unknown>) => { work.then(shellChanged, (e: unknown) => tell(errorText(e), "error")); };
  const check = () => { void checkProgram().catch(reload); };
  const later = () => act("later", () => postponeUpdate("program").then(() => setAsked(null)));
  const active = status?.active?.status === "downloading" ? status.active : null;
  const activeOffer = active && engines.find((offer) => active.ids.includes(offer.id));
  const workingOffer = activeOffer || engines.find((offer) => offer.id === engineQueue.current?.id);
  const part = activeOffer && active?.parts.find((item) => item.id === activeOffer.id);
  const catalogueWaiting = hasResumableCatalogueDownload(status?.active, aside);
  const otherDownload = catalogueWaiting || engineQueue.waiting !== null || (active !== null && !activeOffer);
  const queuedNames = engineQueue.queue.filter((id) => id !== workingOffer?.id)
    .map((id) => engines.find((offer) => offer.id === id)?.name).filter((name) => name !== undefined).join(", ");
  const engineWorking = !!activeOffer || engineQueue.current !== null;
  const engineActionsBusy = laterBusy || waitingForLater;
  const downloadDisabled = !engineLine || engineWorking || engineActionsBusy || engineQueue.queue.length > 0;
  const laterDisabled = !engineLine || engineWorking || engineActionsBusy;
  const queueEngines = (ids: string[]) => {
    if (postponing.current || waitingForLater) return;
    setLaterProblems((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !ids.includes(id))));
    revalidation.current = null;
    setupAfter.current = reloadSetup();
    const { enqueue } = useEngineOffers.getState();
    enqueue(ids);
  };
  const downloadEngines = () => queueEngines(engines.map((offer) => offer.id));
  const laterEngines = async (ids: string[], origin: Element | null = null) => {
    if (postponing.current || laterDisabled || useEngineOffers.getState().current) return;
    postponing.current = true;
    focusAfterLater.current = origin;
    setLaterBusy(true);
    useEngineOffers.getState().cancelQueued(ids);
    const problems: Record<string, Shown> = {};
    for (const id of ids) {
      try {
        await postponeUpdate(id);
        useEngineOffers.getState().drop(id);
      } catch (error) {
        problems[id] = shown(error);
      }
    }
    setLaterProblems((previous) => {
      const remaining = { ...previous };
      for (const id of ids) delete remaining[id];
      return { ...remaining, ...problems };
    });
    postponing.current = false;
    setLaterRevision(reload());
    setLaterBusy(false);
  };
  const postponeEngines = (origin: Element | null = null) => { void laterEngines(engines.map((offer) => offer.id), origin); };
  const engineSettings = { label: t("shell.problem.engines"), run: () => openSettings("engines") };
  const networkSettings = { label: t("shell.problem.network"), run: () => openSettings("network:offline") };
  useCommands("shell", [
    { id: "updates.check", label: t("shell.cmd.checkUpdates"), group: t("shell.cmd.group"), disabled: outcome === "checking", run: check },
    { id: "updates.install", label: t("shell.cmd.install"), group: t("shell.cmd.group"), disabled: !offered, run: () => done(installUpdate()) },
    { id: "updates.later", label: t("shell.cmd.later"), group: t("shell.cmd.group"), disabled: !offered, run: later },
    { id: "engines.open", label: t("shell.cmd.engines"), group: t("shell.cmd.group"), run: () => openSettings("engines") },
    { id: "engines.download", label: t("shell.cmd.enginesDownload"), group: t("shell.cmd.group"), disabled: downloadDisabled, run: downloadEngines },
    { id: "engines.later", label: t("shell.cmd.enginesLater"), group: t("shell.cmd.group"), disabled: laterDisabled, run: () => postponeEngines() },
    { id: "machine.check", label: t("shell.cmd.machine"), group: t("shell.cmd.group"), run: () => { done(startMachineCheck()); openSettings("models:machine"); } },
    {
      id: "offline.toggle", label: network.value?.offline ? t("shell.cmd.offlineOff") : t("shell.cmd.offlineOn"), group: t("shell.cmd.group"), disabled: !network.value,
      run: () => done(api.setSelection("offline", network.value?.offline ? "off" : "on")),
    },
  ]);

  const found = crash.value?.last;
  const showCrash = found && seen !== found.crash.when;
  const program = view?.program && (!view.program.postponed || outcome === "found") ? view.program : null;
  const progress = view?.progress;
  const unread = [{ error: updates.error, reload: updates.reload }, { error: crash.error, reload: crash.reload }].filter((read) => read.error !== null);
  const checkLine = outcome === "checking" || outcome === "latest";
  const engineProblems = Object.entries(engineQueue.refused).filter(([id]) => !Object.hasOwn(laterProblems, id));
  const postponeProblems = Object.entries(laterProblems);
  if (!program && !watchSetup && !view?.whats_new && !showCrash && !problem && !checkProblem && engineProblems.length === 0 && postponeProblems.length === 0 && unread.length === 0 && !checkLine && progress?.state !== "failed" && progress?.state !== "check_failed") return null;

  const strip = "flex items-center gap-3 px-4 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] text-[12px]";
  const notice = "mx-4 my-1 bg-[var(--color-surface)]";
  const engineBytes = (bytes: number) => fmtEngineBytes(bytes, i18n.language, t);
  return (
    <div ref={notices} role="region" aria-label={t("shell.notices")} className="shrink-0">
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
      {progress?.state === "check_failed" && outcome !== "checking" && !checkProblem && (
        <Problem className={notice} problem={{ text: t("shell.update.checkFailed", { detail: progress.detail }), code: progress.state }}
          actions={[{ label: t("shell.cmd.checkUpdates"), run: check }]} />
      )}
      {checkProblem && (
        <Problem className={notice}
          problem={{
            ...checkProblem,
            text: checkProblem.code === "no_shell" ? t("shell.update.noShell")
              : checkProblem.code === "offline" ? t("shell.update.checkOffline") : checkProblem.text,
          }}
          actions={checkProblem.code === "no_shell"
            ? [{ label: t("shell.update.open"), run: () => window.open(LINKS.releases, "_blank", "noopener,noreferrer") }]
            : checkProblem.code === "offline" ? [networkSettings] : [{ label: t("shell.problem.retry"), run: check }]} />
      )}
      {engineLine && (
        <div ref={engineStrip} className={`${strip} flex-wrap`}>
          {engineWorking
            ? <Loader2 aria-hidden="true" size={14} className="shrink-0 animate-spin text-[var(--color-muted)]" />
            : <Download aria-hidden="true" size={14} className="shrink-0 text-[var(--color-muted)]" />}
          <span role="status" className="min-w-48 flex-1">
            {workingOffer
              ? part
                ? t("shell.update.engineDownloading", { name: workingOffer.name, done: engineBytes(part.done), total: engineBytes(part.total) })
                : t("shell.update.enginePreparing", { name: workingOffer.name })
              : t(engineLine.key, { names: engineLine.names, name: engineLine.names, size: engineBytes(engineLine.bytes) })}
            {workingOffer && queuedNames && <span className="text-[var(--color-muted)]">{t("shell.update.engineThen", { names: queuedNames })}</span>}
            {!engineWorking && otherDownload && engineQueue.queue.length > 0 &&
              <span className="block text-[var(--color-muted)]">{t(catalogueWaiting ? "shell.update.otherDownloadPending" : "shell.update.otherDownload")}</span>}
          </span>
          {!engineWorking && engineQueue.queue.length === 0 &&
            <button type="button" className={button} disabled={downloadDisabled} onClick={downloadEngines}>
              {t(otherDownload ? "shell.update.afterOther" : "shell.update.download")}
            </button>}
          <span className="flex shrink-0 items-center gap-2">
            <button type="button" className={button} disabled={laterDisabled} onClick={(event) => postponeEngines(event.currentTarget)}>{t("shell.update.later")}</button>
            {engineWorking && <span className="text-[var(--color-muted)]">{t("shell.update.laterAfter")}</span>}
          </span>
          <button type="button" className={button} onClick={engineSettings.run}>{engineSettings.label}</button>
        </div>
      )}
      {engineProblems.map(([id, refusal]) => {
        const close = { label: t("a11y.close"), run: () => useEngineOffers.getState().drop(id) };
        const retry = { label: t("shell.problem.retry"), run: () => queueEngines([id]) };
        const canRetry = engines.some((offer) => offer.id === id);
        let actions = canRetry ? [retry, close] : [close];
        let role: "alert" | "status" = "alert";
        const name = refusal.name ?? id;
        let text = refusal.text;
        if (refusal.downloadStatus) {
          const detail = text || (refusal.downloadStatus === "paused"
            ? t("shell.update.enginePaused") : t("shell.update.engineStopped"));
          text = t("shell.update.engineFailed", { name, detail });
        } else {
          switch (refusal.code) {
            case "download_unconfirmed":
              text = t("shell.update.engineUnconfirmed", { name });
              if (!canRetry) actions = [engineSettings, close];
              break;
            case "engine_busy":
              role = "status";
              break;
            case "engine_in_use":
              role = "status";
              actions = [close];
              break;
            case "engine_incompatible":
              text = t("shell.update.incompatible", { name });
              role = "status";
              actions = [close];
              break;
            case "unknown_build":
              text = t("shell.update.unknownBuild", { name });
              role = "status";
              actions = [close];
              break;
            case "held":
              text = t("shell.update.held", { name });
              role = "status";
              actions = [engineSettings, close];
              break;
            case "offline":
              text = t("shell.update.offline");
              role = "status";
              actions = [networkSettings, close];
              break;
          }
        }
        return <Problem key={id} role={role} className={notice} problem={{ text, code: refusal.code }} actions={actions} />;
      })}
      {postponeProblems.map(([id, refusal]) => {
        const close = { label: t("a11y.close"), run: () => setLaterProblems((previous) =>
          Object.fromEntries(Object.entries(previous).filter(([other]) => other !== id))) };
        const retry = { label: t("shell.problem.retry"), run: () => { void laterEngines([id], document.activeElement); } };
        return <Problem key={id} className={notice} problem={refusal}
          actions={!laterDisabled && engines.some((offer) => offer.id === id) ? [retry, close] : [close]} />;
      })}
      {watchSetup && setupError !== null && (
        <Problem className={notice} problem={{ text: t("shell.update.setupUnread", { detail: setupError.text }), code: setupError.code }}
          actions={[{ label: t("shell.problem.retry"), run: reloadSetup }]} />
      )}
      {view?.whats_new && (
        <div data-after-engines="" className={strip}>
          <Sparkles size={14} className="shrink-0 text-[var(--color-muted)]" />
          <span className="min-w-0 flex-1">{t("shell.whatsNew.updated", { version: view.whats_new })}</span>
          <button type="button" className={button} onClick={() => { openNews(); act("seen", seenNews); }}>{t("shell.whatsNew.show")}</button>
          <button type="button" aria-label={t("shell.whatsNew.dismiss")} title={t("shell.whatsNew.dismiss")} className="shrink-0 p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]" onClick={() => act("seen", seenNews)}><X size={14} /></button>
        </div>
      )}
      {showCrash && found && (
        <div data-after-engines="" role="alert" className={strip}>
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
