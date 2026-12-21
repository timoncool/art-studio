import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Circle, Download, ImagePlus, Loader2 } from "lucide-react";
import { api, SELECTION_CHANGED, SetupError, type FirstRunReport } from "../../lib/api";
import { art } from "../../lib/art";
import { startExample } from "../../lib/example";
import { useStore } from "../../store";
import { firstRunModelTerms } from "../../lib/firstRunPlan";
import { fmtBytes } from "../../lib/format";
import { useDownloadErrorText } from "../../lib/setupText";
import { useCreate } from "../create/createStore";
import FirstRunAsk from "../setup/FirstRunAsk";

const WHILE_DOWNLOADING_MS = 4000;
const IDLE_MS = 30_000;

/** A quiet strip above the screens until the first picture is made: engine, models, first picture, and the one step that is next. */
export default function GettingStarted() {
  const { t } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const errText = useDownloadErrorText();
  const [asking, setAsking] = useState(false);
  const [report, setReport] = useState<FirstRunReport | null>(null);
  const [made, setMade] = useState<boolean | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);

  const [mark, setMark] = useState(0);
  useEffect(() => {
    const again = () => setMark((n) => n + 1);
    window.addEventListener(SELECTION_CHANGED, again);
    return () => window.removeEventListener(SELECTION_CHANGED, again);
  }, []);

  const done = made === true;
  // A quick first generation can finish well before the next setup poll.
  const hasResult = useCreate(s => !done && s.tasks.some(task =>
    task.units.some(unit => unit.status === "done" && unit.work)));
  useEffect(() => {
    if (done) return;
    let alive = true;
    let timer = 0;
    const look = () => {
      Promise.all([api.firstRun(), art.works({ limit: 1 }, true), api.setupStatus()]).then(([first, works, setup]) => {
        if (!alive) return;
        const active = setup.active?.status === "downloading";
        setReport(first);
        setMade(works.works.length > 0);
        setDownloading(active);
        setUnread(null);
        if (first.mode === "local") timer = window.setTimeout(look, active ? WHILE_DOWNLOADING_MS : IDLE_MS);
      }, (e: Error) => {
        if (!alive) return;
        setAsking(false);
        setUnread(e.message);
        timer = window.setTimeout(look, WHILE_DOWNLOADING_MS);
      });
    };
    look();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [done, mark, hasResult]);

  const least = report?.minimum;
  const unreadBanner = unread
    ? <div role="alert" className="px-4 py-1.5 text-[12px] text-[var(--color-warn)] border-b border-[var(--color-border)] break-words">{t("strip.unread", { error: unread })}</div>
    : null;
  if (done || !report || !least || report.mode !== "local" || report.verdict === "cannot") return done ? null : unreadBanner;
  const engine = least.builds.every((build) => build.installed);
  const models = least.models_ready || least.files.every((file) => file.presence !== "missing");
  const sizeText = t("firstRun.total", { size: fmtBytes(least.missing_bytes) });
  const say = (e: unknown) => setError(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : e instanceof Error ? e.message : String(e));
  const run = (work: () => Promise<unknown>) => {
    setWorking(true);
    setError(null);
    work().catch(say).finally(() => setWorking(false));
  };
  const item = (done: boolean, label: string) => (
    <li className={`inline-flex items-center gap-1.5 ${done ? "text-[var(--color-text)]" : "text-[var(--color-muted)]"}`}>
      {done ? <Check size={13} strokeWidth={3} className="text-[var(--color-accent)]" /> : <Circle size={11} />}{label}
    </li>
  );
  return (
    <>
    {unreadBanner}
    <div role="region" aria-label={t("strip.title")} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-[12px] border-b border-[var(--color-border)] bg-[var(--color-surface)]">
      <span className="font-semibold">{t("strip.title")}</span>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {item(engine, t("strip.engine"))}
        {item(models, t("strip.models"))}
        {item(false, t("strip.picture"))}
      </ul>
      {engine && models ? (
        <button type="button" disabled={working} onClick={() => run(async () => { await startExample(least.picture_family, t("firstRun.examplePrompt")); setSection("create"); })}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] font-semibold disabled:opacity-40">
          {working ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={12} />}{working ? t("strip.making") : t("strip.example")}
        </button>
      ) : (downloading || !unread) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {!downloading && (
            <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-[var(--color-muted)] break-words">
              <span>{sizeText}</span>
              {report.free_bytes == null ? <span>{t("downloads.freeUnknown")}</span>
                : report.free_bytes < least.missing_bytes
                  ? <span className="text-[var(--color-warn)]">{t("downloads.noSpace", { need: fmtBytes(least.missing_bytes), free: fmtBytes(report.free_bytes) })}</span>
                  : <span>{t("firstRun.free", { free: fmtBytes(report.free_bytes) })}</span>}
            </div>
          )}
          <button type="button" disabled={working || downloading || asking} onClick={() => setAsking(true)}
            className="inline-flex min-w-0 items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] font-semibold disabled:opacity-40">
            {working || downloading ? <Loader2 size={12} className="shrink-0 animate-spin" /> : <Download size={12} className="shrink-0" />}
            <span className="min-w-0 break-words">{downloading ? t("strip.downloading") : t("strip.download")}</span>
          </button>
        </div>
      )}
      {asking && !downloading && !(engine && models) && (
        <FirstRunAsk name={least.picture_name} sizeText={sizeText} need={least.missing_bytes} free={report.free_bytes}
          modelTerms={firstRunModelTerms(least)}
          onConfirm={() => { setAsking(false); run(async () => { await api.firstRunStart(); setMark((n) => n + 1); }); }} onCancel={() => setAsking(false)} />
      )}
      {error && <span role="alert" className="text-[var(--color-warn)] break-words">{t("strip.failed", { error })}</span>}
    </div>
    </>
  );
}
