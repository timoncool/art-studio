import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ExternalLink, FileSearch, FolderOpen, KeyRound, Loader2, Pause, Play, RotateCw, Trash2, TriangleAlert, X } from "lucide-react";
import ConfirmDialog from "../ConfirmDialog";
import type { DownloadJob } from "../../lib/api";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import { useDownloadErrorText } from "../../lib/setupText";
import type { ModelInstall } from "../create/useModelInstall";
import { useFamilies } from "./familiesStore";
import { LOST, useAssets } from "./assetsStore";
import { assetOf, downloadsSum, fileJobId, oldFiles, shownJob, wantsKey, type Waiting } from "./modelsLogic";
import { MINE, useModels } from "./modelsStore";

type SetupRow = Pick<DownloadJob, "id" | "ids" | "label" | "total">;
export type SetupHistory = { rows: SetupRow[]; remove: (id: string) => void; clear: () => void };

/** A removal that leaves a part of a file on the disk, while it is being confirmed. */
type Dropping = { title: string; label: string; message: string; run: () => void; trigger: HTMLButtonElement; queueJobId?: string | null };

const PHASES = { waiting: "downloads.phaseWaiting", verify: "downloads.phaseVerify", download: "downloads.phaseDownload", extract: "downloads.phaseExtract", metadata: "downloads.phaseMetadata", "": "downloads.phaseStarting" } as const;

/**
 * The model transfers in the floating downloads window: the one that runs or is stopped, the files that wait for it, the ones that need a person
 * (refused at the start, or failed while they were downloaded) and the ones that were downloaded, until they are cleared; their sum, the
 * free space and the result of the batch; and what went wrong with a download's action or with reading the downloader.
 */
export default function DownloadsBar({ install, enterModels, history }: { install: ModelInstall; enterModels?: () => void; history?: SetupHistory }) {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const waiting = useAssets((s) => s.waiting);
  const finished = useAssets((s) => s.finished);
  const completed = finished.length + (history?.rows.length ?? 0);
  const overview = useFamilies(s => s.overview);
  const components = useFamilies(s => s.components);
  const last = useFamilies(s => s.last);
  const jobName = (row: SetupRow) => {
    if (row.label) return row.label;
    const task = last && "download" in last.answer ? last.answer.download : null;
    if (last && task && typeof task === "object" && "id" in task && task.id === row.id) return last.consent.name;
    const names = overview?.families.filter(family => family.variants.some(variant =>
      variant.files.some(file => file.role === "diffusion" && row.ids.includes(file.id)))).map(family => family.name);
    if (names?.length) return names.join(", ");
    const parts = row.ids.map(id => install.status?.components?.find(part => part.id === id)?.name ??
      components.find(part => part.id === id)?.name).filter(Boolean);
    return parts.join(", ") || t("models.bar.program");
  };
  const cancelled = useAssets((s) => s.cancelled);
  const assets = useAssets((s) => s.assets);
  const aside = useAssets((s) => s.aside);
  const placed = useAssets((s) => s.placed);
  const driveProblem = useAssets((s) => s.driveProblem);
  const cancelling = useAssets((s) => s.cancelling);
  const observed = useAssets((s) => s.job);
  const cancelProblem = useAssets((s) => s.cancelProblem);
  const sources = useModels((s) => s.sources);
  const [dropping, setDropping] = useState<Dropping | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [headingFocused, setHeadingFocused] = useState(false);
  const job = shownJob(observed, aside);
  const free = install.status ? install.status.freeBytes : null;
  const sum = downloadsSum(job, waiting, free);
  const unread = install.statusError ?? driveProblem;
  const refused = waiting.filter((one) => one.problem).length;
  const actionProblem = cancelProblem ?? install.error;
  if (sum.count === 0 && refused === 0 && completed === 0 && cancelled.length === 0 && !actionProblem && !unread && !dropping && !headingFocused) return null;

  const running = job?.status === "downloading";
  const place = job ? placed[job.ids[0]] : undefined;
  const cancellingDownload = (one: DownloadJob | null, batch: boolean, consent?: ReadonlySet<Waiting>) => {
    void useAssets.getState().cancelDownloads(one, batch, consent).then(install.reload);
  };
  /** Runs a removal at once, or after a confirmation when it leaves `size` bytes of an unfinished file on the disk. */
  const removing = (trigger: HTMLButtonElement, title: string, label: string, size: number, run: () => void) => (size > 0 ? setDropping({ title, label, message: t("models.bar.dropPart", { size: fmtBytes(size) }), run, trigger }) : run());
  const dropTitle = (name: string) => t("models.bar.dropTitle", { name });
  const activeId = job?.ids[0];
  const extraActive = job && job.status !== "failed" && !waiting.some((one) => !one.problem && fileJobId(one.ask) === activeId);
  const batchCount = waiting.length - refused + (extraActive ? 1 : 0);
  const cancelBatch = (trigger: HTMLButtonElement) => {
    const label = t("models.bar.cancelQueue", { count: batchCount });
    const consent = new Set(waiting.filter((one) => !one.problem));
    setDropping({ title: label, label, message: t("models.bar.cancelQueueConfirm"), trigger, queueJobId: job?.id ?? null, run: () => cancellingDownload(job, true, consent) });
  };
  const toMine = (asset: string) => {
    enterModels?.();
    useModels.getState().setTab(MINE);
    useAssets.getState().open(asset);
  };
  const state = !job ? ""
    : running ? t(PHASES[job.phase])
    : job.status === "paused" ? t("downloads.paused")
    : job.status === "interrupted" ? t("downloads.interrupted")
    : errText(job.errorCode);
  const activeName = job ? jobName(job) : "";
  const pct = job && job.total > 0 ? Math.min(100, (job.downloaded / job.total) * 100) : 0;

  return (
    <section className="md-bar" aria-label={t("models.bar.title")}>
      {unread && (
        <div className="md-bar-alert" role="alert">
          <TriangleAlert size={14} />
          <span className="md-bar-alert-text"><b>{t("models.alert.unread")}</b><small title={unread}>{t("models.alert.unreadWhat", { why: unread })}</small></span>
          <button type="button" className="md-btn" onClick={() => { install.reload(); void useAssets.getState().drive(); }}><RotateCw size={14} />{t("models.error.retry")}</button>
        </div>
      )}
      {actionProblem && (
        <div className="md-bar-alert" role="alert">
          <TriangleAlert size={14} />
          <span className="md-bar-alert-text">
            <b className="[overflow-wrap:anywhere]">{t(cancelProblem === null ? "models.alert.refused" : "models.alert.stopFailed")}</b>
            {cancelProblem !== null && <span className="text-[13px] [overflow-wrap:anywhere]">{t("models.alert.stopRetry")}</span>}
            <small>{actionProblem}</small>
          </span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={() => { useAssets.setState({ cancelProblem: null }); install.clearError(); }}><X size={16} /></button>
        </div>
      )}
      <div className="md-bar-sum" aria-live="polite">
        <h2 ref={heading} tabIndex={-1} className="md-kick"
          onFocus={() => setHeadingFocused(true)} onBlur={() => setHeadingFocused(false)}>{t(enterModels ? "rail.models" : "models.bar.title")}</h2>
        {sum.count > 0 && <span className="mono">{t("models.bar.sum", { count: sum.count, done: fmtBytes(sum.done), total: fmtBytes(sum.total) })}</span>}
        {sum.speed > 0 && <span className="mono">{t("downloads.speed", { speed: fmtBytes(sum.speed) })}</span>}
        {(completed > 0 || refused > 0) && <span className={refused > 0 ? "bad" : "good"}>{t("models.done.sum", { done: completed, failed: refused })}</span>}
        <span className="md-grow" />
        {sum.count > 0 && (
          <span className={`mono${sum.short > 0 ? " bad" : ""}`}>
            {sum.free === null ? t("downloads.freeUnknown") : sum.short > 0 ? t("downloads.noSpace", { need: fmtBytes(sum.left), free: fmtBytes(sum.free) }) : t("downloads.free", { size: fmtBytes(sum.free) })}
          </span>
        )}
        {refused > 0 && <button type="button" className="md-btn" onClick={() => useAssets.getState().retryFailed()}><RotateCw size={14} />{t("models.alert.retryFailed", { count: refused })}</button>}
        {completed > 0 && <button type="button" className="md-btn" onClick={() => { history?.clear(); useAssets.getState().clearFinished(); }}>{t("models.done.clear", { count: completed })}</button>}
        {batchCount > 1 && <button type="button" className="md-btn" disabled={cancelling} onClick={(event) => cancelBatch(event.currentTarget)}>{t("models.bar.cancelQueue", { count: batchCount })}</button>}
      </div>
      <ul className="md-bar-rows">
        {job && (
          <li key={job.id} className="md-bar-row">
            {running && <Loader2 size={14} className="animate-spin" />}
            <span className="md-bar-text">
              <b title={activeName}>{activeName}</b>
              <small className={job.status === "failed" ? "bad" : ""} title={job.error ?? undefined}>
                {state}
                {job.total > 0 && <span className="mono">{t("downloads.progress", { done: fmtBytes(job.downloaded), total: fmtBytes(job.total) })}</span>}
                {running && job.waitingS > 0 && <span>{t("downloads.waitingServer", { s: job.waitingS })}</span>}
                {place && <span className="mono" title={place}>{t("models.bar.to", { path: place })}</span>}
              </small>
              {job.status === "failed" && job.error && <small className="md-bar-cause">{job.error}</small>}
              {job.status === "failed" && job.errorCode === "http_status" && <small>{t("models.alert.terms")}</small>}
              {job.total > 0 && <span className="cr-dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><i style={{ width: `${pct}%` }} /></span>}
            </span>
            {running
              ? <button type="button" className="md-btn" disabled={cancelling} onClick={() => install.pause(job.id)}><Pause size={14} />{t("downloads.pause")}</button>
              : <button type="button" className="md-btn" disabled={cancelling} onClick={() => { void install.start(job.ids); }}>
                  {job.status === "failed" ? <RotateCw size={14} /> : <Play size={14} />}{job.status === "failed" ? t("models.error.retry") : t("downloads.resume")}
                </button>}
            <button type="button" className="md-icon" {...named(t("models.bar.drop"))} disabled={cancelling} onClick={(event) => removing(event.currentTarget, dropTitle(activeName), t("models.bar.drop"), job.downloaded, () => cancellingDownload(job, false))}><X size={16} /></button>
          </li>
        )}
        {waiting.map((one) => {
          const { problem } = one;
          const from = sources.find((source) => source.id === one.ask.source);
          const keyed = problem && one.ran ? (from && wantsKey(from) ? from : undefined) : sources.find((source) => source.id === problem?.keyOf);
          const link = problem?.url ?? (problem ? one.url : null);
          const gone = problem?.code === LOST;
          return (
            <li key={fileJobId(one.ask)} className="md-bar-row">
              <span className="md-bar-text">
                <b title={one.name}>{one.name}</b>
                <small className={problem ? "bad" : ""}>
                  {!problem ? t("models.bar.waits") : gone ? t("models.done.lost") : one.ran ? errText(problem.code) : problem.text ?? t("models.error.offline")}
                  {one.bytes > 0 && <span className="mono">{fmtBytes(one.bytes)}</span>}
                </small>
                {problem && one.ran && problem.text && <small className="md-bar-cause">{problem.text}</small>}
                {problem && one.ran && problem.code === "http_status" && <small>{t("models.alert.terms")}</small>}
              </span>
              {keyed && !gone && <button type="button" className="md-btn" onClick={() => { enterModels?.(); useModels.getState().setKeysOf(keyed.id); }}><KeyRound size={14} />{t("models.keys.open", { site: keyed.name })}</button>}
              {problem && <button type="button" className="md-btn" onClick={() => { enterModels?.(); void useModels.getState().open({ source: one.ask.source, id: one.ask.entry }); }}><FileSearch size={14} />{t("models.own.page")}</button>}
              {link && <a className="md-btn" href={link} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t("models.openSite")}</a>}
              {problem && <button type="button" className="md-btn" onClick={() => useAssets.getState().retry(one.ask)}><RotateCw size={14} />{t("models.error.retry")}</button>}
              <button type="button" className="md-icon" {...named(t("models.bar.drop"))} onClick={(event) => removing(event.currentTarget, dropTitle(one.name), t("models.bar.drop"), one.part, () => useAssets.getState().drop(one.ask))}><X size={16} /></button>
            </li>
          );
        })}
        {cancelled.map((one) => (
          <li key={`cancelled:${fileJobId(one.ask)}`} className="md-bar-row">
            <span className="md-bar-text">
              <b title={one.name}>{one.name}</b>
              <small>{t("models.bar.cancelledMember")}</small>
            </span>
            <button type="button" className="md-icon" {...named(t("models.done.drop"))} onClick={() => useAssets.getState().dropCancelled(one.ask)}><X size={16} /></button>
          </li>
        ))}
        {history?.rows.map(row => {
          const name = jobName(row);
          return <li key={"setup:" + row.id} className="md-bar-row">
            <Check size={14} className="good" />
            <span className="md-bar-text">
              <b title={name}>{name}</b>
              <small><span className="good">{t("models.done.mark")}</span>
                {row.total > 0 && <span className="mono">{fmtBytes(row.total)}</span>}
              </small>
            </span>
            <button type="button" className="md-icon" {...named(t("models.done.drop"))} onClick={() => history.remove(row.id)}><X size={16} /></button>
          </li>;
        })}
        {finished.map((one) => {
          const made = assetOf(one.ask, assets);
          const old = oldFiles(one, assets);
          return (
            <li key={fileJobId(one.ask)} className="md-bar-row">
              <Check size={14} className="good" />
              <span className="md-bar-text">
                <b title={one.name}>{one.name}</b>
                <small>
                  <span className="good">{t("models.done.mark")}</span>
                  {one.bytes > 0 && <span className="mono">{fmtBytes(one.bytes)}</span>}
                  {one.path && <span className="mono" title={one.path}>{t("models.bar.to", { path: one.path })}</span>}
                </small>
                {old.length > 0 && <small>{t("models.done.oldAsk", { names: old.map((asset) => asset.name).join(", ") })}</small>}
              </span>
              {old.length > 0 && (
                <>
                  <button type="button" className="md-btn" onClick={() => useAssets.getState().answerOld(one.ask, true)}>
                    <Trash2 size={14} />{t("models.done.oldBin", { size: fmtBytes(old.reduce((sum, asset) => sum + asset.bytes, 0)) })}
                  </button>
                  <button type="button" className="md-btn" onClick={() => useAssets.getState().answerOld(one.ask, false)}>{t("models.done.oldKeep")}</button>
                </>
              )}
              {made && <button type="button" className="md-btn" onClick={() => toMine(made.id)}><FolderOpen size={14} />{t("models.own.show")}</button>}
              <button type="button" className="md-icon" {...named(t("models.done.drop"))} onClick={() => useAssets.getState().dropFinished(one.ask)}><X size={16} /></button>
            </li>
          );
        })}
      </ul>
      {dropping && (
        <ConfirmDialog danger title={dropping.title} message={dropping.message}
          confirmLabel={dropping.label}
          onConfirm={() => {
            const triggerAvailable = dropping.trigger.isConnected && !dropping.trigger.disabled;
            const current = useAssets.getState();
            const queueJobId = shownJob(current.job, current.aside)?.id ?? null;
            const sameTarget = dropping.queueJobId === undefined || dropping.queueJobId === queueJobId;
            if (dropping.queueJobId !== undefined || !triggerAvailable) heading.current?.focus();
            if (triggerAvailable && sameTarget) dropping.run();
            setDropping(null);
          }}
          onCancel={() => {
            if (dropping.trigger.isConnected && !dropping.trigger.disabled) dropping.trigger.focus();
            else heading.current?.focus();
            setDropping(null);
          }} />
      )}
    </section>
  );
}
