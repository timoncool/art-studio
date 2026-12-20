import HfMirror from "./HfMirror";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, KeyRound, Loader2, RefreshCw } from "lucide-react";
import { api, SetupError, type FirstRunHow, type FirstRunReport, type RunMode, type SetupStatus } from "../../lib/api";
import { useStore } from "../../store";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { useDownloadErrorText } from "../../lib/setupText";
import { hubChanged, setTelemetry, statsBoxValue, statsToRecord, useHubState } from "../../lib/studioHub";
import { openSettings } from "../../lib/settingsNav";
import { fmtEngineBytes } from "../../lib/engineOffers";
import { setSizes } from "../../lib/families";
import { howInstalled } from "../../lib/firstRunPlan";
import { playUiSfx as playSfx } from "../../lib/sfx";
import GpuNotice from "../GpuNotice";
import HubTelemetryPreview from "../HubTelemetryPreview";
import ComponentsUpdate from "./ComponentsUpdate";
import DownloadStep from "./DownloadStep";
import PictureStep from "./PictureStep";

type Step = "machine" | "download" | "picture";
const STEPS: Step[] = ["machine", "download", "picture"];
const MODES: RunMode[] = ["local", "cloud", "mixed"];

/** The first run: the machine, the download and the first picture, each skippable. A release that replaces components shows its update list instead. */
export default function FirstRun() {
  const { t, i18n } = useTranslation();
  const errText = useDownloadErrorText();
  const setStage = useStore((s) => s.setStage);
  const [report, setReport] = useState<FirstRunReport | null>(null);
  const [step, setStep] = useState<Step>("machine");
  const [mode, setMode] = useState<RunMode>("local");
  const hub = useHubState(i18n.language);
  const [statsTouched, setStatsTouched] = useState<boolean | null>(null);
  const statsOn = statsBoxValue(hub?.telemetry, statsTouched);
  const byEnv = hub?.telemetry.disabledByEnv === true;
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastError, setLastError] = useState<{ error: unknown } | null>(null);

  const explain = (e: unknown) => e instanceof SetupError ? `${errText(e.code)} · ${e.detail} (${e.code})` : e instanceof Error ? e.message : String(e);
  const failed = (e: unknown) => setError(t("firstRun.actionFailed", { error: explain(e) }));
  const ownAtStart = useRef<boolean | null>(null);
  const imported = useRef(false);
  const latest = useRef(0);
  const modeShown = useRef(false);
  const adoptReport = (r: FirstRunReport) => {
    latest.current += 1;
    setReport(r);
    setLastError(null);
  };
  const loadReport = useCallback(() => {
    const mine = ++latest.current;
    return api.firstRun().then((r) => {
      if (mine !== latest.current) return;
      ownAtStart.current ??= r.minimum?.models_ready === true;
      setReport(r);
      if (!modeShown.current) {
        modeShown.current = true;
        setMode(r.mode);
      }
      setLastError(null);
    }, (e: unknown) => { if (mine === latest.current) setLastError({ error: e }); });
  }, []);
  useEffect(() => { void loadReport(); }, [loadReport]);

  const onSettled = (job: { status: string; error?: string | null; errorCode?: string | null }, s: SetupStatus) => {
    void loadReport();
    if (job.status === "failed") useStore.getState().pushActivity(`${errText(job.errorCode)} · ${job.error ?? ""}`, "error");
    if (job.status === "completed" && s.ready) {
      playSfx("success");
      setStep((current) => (current === "download" ? "picture" : current));
    }
  };
  const { status, adopt, refresh, downloading } = useSetupStatus(onSettled);

  // A hub that is not there (it did not start) must not hold the person in the first run: the failure goes to the journal and nothing is sent anyway.
  const rememberStats = () => {
    const choice = statsToRecord(hub?.telemetry, statsTouched);
    if (choice === null) return Promise.resolve();
    return setTelemetry(choice, true).then(hubChanged).catch((e: Error) => {
      useStore.getState().pushActivity(t("firstRun.actionFailed", { error: e.message }), "error");
    });
  };
  const leave = async (how: FirstRunHow) => {
    setBusy(true);
    setError(null);
    try {
      await rememberStats();
      await api.firstRunFinish(how);
      setStage("ready");
    } catch (e) { failed(e); } finally { setBusy(false); }
  };
  const leaveForCloud = async (chosen: RunMode) => {
    setBusy(true);
    setError(null);
    try {
      await rememberStats();
      await api.firstRunMode(chosen);
      setStage("ready");
      openSettings("cloud:key");
    } catch (e) { failed(e); } finally { setBusy(false); }
  };
  const next = async () => {
    if (mode !== "local") { await leaveForCloud(mode); return; }
    setBusy(true);
    setError(null);
    try {
      await rememberStats();
      adoptReport(await api.firstRunMode("local"));
      setStep("download");
    } catch (e) { failed(e); } finally { setBusy(false); }
  };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { failed(e); } finally { setBusy(false); }
  };
  const start = () => act(async () => { await api.firstRunStart(); await refresh(); });
  const resume = (ids: string[]) => act(async () => { await api.setupDownload(ids); await refresh(); });
  const pause = () => act(async () => { await api.setupCancel(); await refresh(); });
  const folder = () => act(async () => {
    const picked = await api.setupBrowse();
    if (picked.picked) adopt(picked.status);
    if (picked.imported.length > 0) imported.current = true;
    await loadReport();
    if (picked.errors.length > 0) throw new Error(picked.errors.join("; "));
  });
  const recheck = () => act(async () => { adoptReport(await api.firstRunRecheck()); });
  const lowMemory = (on: boolean) => act(async () => { adoptReport(await api.firstRunLowMemory(on)); });

  if (status?.updates?.length) return <ComponentsUpdate />;
  const shell = (body: ReactNode) => (
    <div className="flex-1 min-h-0 overflow-y-auto grid place-items-start justify-center px-6 py-10">
      <div className="w-full max-w-2xl">
        <div className="mono text-[11px] tracking-[0.2em] text-[var(--color-muted)] flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] shadow-[0_0_8px_var(--color-accent)]" />{t("firstRun.kicker")}
        </div>
        <ol className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px]" aria-label={t("firstRun.kicker")}>
          {STEPS.map((id, at) => (
            <li key={id} aria-current={id === step ? "step" : undefined} className={id === step ? "font-semibold text-[var(--color-text)]" : "text-[var(--color-muted)]"}>{at + 1}. {t(`firstRun.steps.${id}`)}</li>
          ))}
        </ol>
        {error && <div role="alert" className="mt-4 rounded-lg border border-[var(--color-warn)]/40 px-3 py-2 text-[13px] text-[var(--color-warn)] break-words">{error}</div>}
        {lastError && (
          <div role="alert" className="mt-4 rounded-lg border border-[var(--color-warn)]/40 px-3 py-2 text-[13px] text-[var(--color-warn)] break-words space-y-2">
            <p>{t("firstRun.loadFailed", { error: explain(lastError.error) })}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void loadReport()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--color-border)] text-[13px] text-[var(--color-text)] hover:border-[var(--color-accent)]">
                <RefreshCw size={13} />{t("setupStatus.retry")}
              </button>
              {!report && (
                <button type="button" onClick={() => void leave("look_around")} disabled={busy} className="px-3 py-1.5 rounded-lg border border-[var(--color-border)] text-[13px] text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:opacity-40">{t("firstRun.skip")}</button>
              )}
            </div>
          </div>
        )}
        {body}
      </div>
    </div>
  );

  if (!report && lastError) return shell(null);
  if (!report) return shell(<div className="mt-6 flex items-center gap-2 text-[13px] text-[var(--color-muted)]"><Loader2 size={16} className="animate-spin" />{t("firstRun.checking")}</div>);

  if (step === "download") {
    return shell(
      <DownloadStep report={report} status={status} active={status?.active ?? null} busy={busy || downloading} onStart={() => void start()} onPause={() => void pause()} onResume={(ids) => void resume(ids)}
        onFolder={() => void folder()} onLook={() => void leave("look_around")} onNext={() => setStep("picture")} onBack={() => setStep("machine")} />,
    );
  }
  if (step === "picture") {
    const family = report.minimum?.picture_family;
    const done = () => void leave(howInstalled(ownAtStart.current === true, imported.current));
    return shell(family
      ? <PictureStep family={family} onOpen={done} onSkip={done} />
      : <div className="mt-6 text-[13px]">{t("firstRun.notReady")}</div>);
  }

  const vram = report.gpu.vram_bytes;
  const cannot = report.verdict === "cannot";
  return shell(
    <div className="mt-6 space-y-4">
      <h1 className="text-2xl font-extrabold tracking-tight">{t("firstRun.machineTitle")}</h1>
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 text-[14px] leading-relaxed">
        <div className="flex items-center gap-2">
          <span className={`text-[10px] px-1.5 py-0.5 rounded uppercase tracking-wide ${cannot ? "bg-[color-mix(in_oklab,var(--color-warn)_16%,transparent)] text-[var(--color-warn)]" : "bg-[color-mix(in_oklab,var(--color-accent)_16%,transparent)] text-[var(--color-accent)]"}`}>{t(`firstRun.verdict.${report.verdict}`)}</span>
          {vram > 0 && <span className="mono text-[11px] text-[var(--color-muted)]">{t("firstRun.memory", { gb: Math.round(vram / 2 ** 30) })}</span>}
        </div>
        <p className="mt-2">{report.reason}</p>
      </div>
      {status && <GpuNotice gpu={status.gpu} driverUrl={status.components.find((c) => c.delivery === "external")?.externalUrl} />}
      {cannot && (
        <section aria-label={t("firstRun.exitsTitle")} className="rounded-xl border border-[var(--color-warn)]/40 px-3.5 py-3">
          <div className="text-[13px] font-semibold">{t("firstRun.exitsTitle")}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {report.exits.map((exit) => (
              <button key={exit} type="button" disabled={busy}
                onClick={() => void (exit === "cloud" ? leaveForCloud("cloud") : exit === "look_around" ? leave("look_around") : recheck())}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--color-border)] text-[13px] hover:border-[var(--color-accent)] disabled:opacity-40">
                {exit === "check_again" ? <RefreshCw size={13} /> : exit === "cloud" ? <KeyRound size={13} /> : null}{t(`firstRun.exit.${exit}`)}
              </button>
            ))}
          </div>
        </section>
      )}
      <fieldset className="space-y-2">
        <legend className="text-[13px] font-semibold">{t("firstRun.modeTitle")}</legend>
        {MODES.map((id) => (
          <label key={id} className="flex items-start gap-2.5 rounded-lg border border-[var(--color-border)] px-3 py-2 cursor-pointer has-[:checked]:border-[var(--color-accent)]">
            <input type="radio" name="run-mode" className="mt-1 accent-[var(--color-accent)]" checked={mode === id} onChange={() => setMode(id)} />
            <span>
              <span className="block text-[14px] font-semibold">{t(`firstRun.mode.${id}`)}</span>
              <span className="block text-[12px] text-[var(--color-muted)]">{t(`firstRun.mode.${id}Hint`)}</span>
            </span>
          </label>
        ))}
        {mode !== "local" && <p className="text-[12px] text-[var(--color-muted)]">{t("firstRun.keysNote")}</p>}
      </fieldset>
      {mode === "local" && !cannot && (
        <label className="flex items-start gap-2.5 text-[13px]">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]" checked={report.low_memory} disabled={busy} onChange={(e) => void lowMemory(e.target.checked)} />
          <span>{t("firstRun.lowMemory")}<span className="block text-[12px] text-[var(--color-muted)]">{t("firstRun.lowMemoryHint")}</span></span>
        </label>
      )}
      {mode !== "cloud" && <HfMirror disabled={busy} />}
      <section aria-label={t("firstRun.setsTitle")}>
        <div className="text-[13px] font-semibold">{t("firstRun.setsTitle")}</div>
        <ul className="mt-2 space-y-1.5">
          {report.sets.map((set) => {
            const { total, missing, blockedText } = setSizes(set);
            return (
              <li key={set.id} className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{set.name}</span>
                  {set.recommended && <span className="text-[10px] px-1.5 py-0.5 rounded uppercase tracking-wide bg-[color-mix(in_oklab,var(--color-accent)_16%,transparent)] text-[var(--color-accent)]">{t("firstRun.setRecommended")}</span>}
                  <span className={`inline-flex items-center gap-1 text-[12px] ${set.compat.state === "works" ? "text-[var(--color-accent)]" : "text-[var(--color-muted)]"}`}>
                    {set.compat.state === "works" && <Check size={12} strokeWidth={3} />}{set.compat.state === "works" ? t("firstRun.setWorks") : t("firstRun.setWontRun")}
                  </span>
                  <span className="mono text-[11px] text-[var(--color-muted)] ml-auto">{t("firstRun.setFor", { gb: set.for_gb.from })}</span>
                </div>
                <div className="text-[12px] text-[var(--color-muted)]">{set.role_text}</div>
                {(total !== null || missing !== null) && (
                  <div className="mt-1 flex flex-wrap gap-x-3 text-[12px] text-[var(--color-muted)]">
                    {total !== null && <span>{t("firstRun.total", { size: fmtEngineBytes(total, i18n.language, t) })}</span>}
                    {missing !== null && <span>{missing === 0 ? t("models.families.consentEmpty") : t("home.library.size", { size: fmtEngineBytes(missing, i18n.language, t) })}</span>}
                  </div>
                )}
                {blockedText && <p className="mt-1 text-[12px]">{blockedText}</p>}
              </li>
            );
          })}
        </ul>
      </section>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--color-muted)]">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={statsOn} disabled={!hub || byEnv} onChange={(e) => setStatsTouched(e.target.checked)} />
          {t("hub.checkbox")}
        </label>
        <button type="button" onClick={() => setPreview(true)} className="underline underline-offset-2 hover:text-[var(--color-text)]">{t("hub.what")}</button>
        <span className="basis-full text-[12px]">{byEnv ? t("hub.byEnv") : t("firstRun.stats")}</span>
        {preview && <HubTelemetryPreview onClose={() => setPreview(false)} />}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {(!cannot || mode !== "local") && (
          <button type="button" onClick={() => void next()} disabled={busy} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-sm font-semibold disabled:opacity-40 hover:brightness-105">
            {busy && <Loader2 size={16} className="animate-spin" />}{t("firstRun.next")}
          </button>
        )}
        <button type="button" onClick={() => void leave("look_around")} disabled={busy} className="px-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:opacity-40">{t("firstRun.skip")}</button>
      </div>
    </div>,
  );
}
