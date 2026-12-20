import { dragWork } from "../../create/feedDrag";
import { ChevronLeft, ChevronRight, Images, Loader2, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { art } from "../../../lib/art";
import type en from "../../../locales/en.json";
import { regionError, type Progress } from "./regionApi";
import type { Staged } from "./regionState";

type Messages = typeof en.canvasRegion;

function ProgressLine({ progress, preparing, stopping }: { progress: Progress | null; preparing: boolean; stopping: boolean }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.resolvedLanguage);
  const stage = preparing ? "preparing" : progress?.stage ?? (progress?.type === "running" ? "starting_engine" : "queued");
  return (
    <span className="region-progress" role="status">
      <Loader2 size={15} aria-hidden />
      {stopping ? t("canvasRegion.stage.stopping") : t(`canvasRegion.stage.${stage as keyof Messages["stage"]}`, { defaultValue: t("canvasRegion.stage.running") })}
      {progress?.position != null && <span>{t("canvasRegion.queuePosition", { position: format.format(progress.position) })}</span>}
      {progress?.region_step && <span>{t(`canvasRegion.step.${progress.region_step as keyof Messages["step"]}`, { defaultValue: progress.region_step })}</span>}
      {progress?.step != null && progress.steps != null &&
        <span>{t("canvasRegion.progressSteps", { step: format.format(progress.step), total: format.format(progress.steps) })}</span>}
      {progress?.eta_s != null && <span>{t("canvasRegion.eta", { seconds: format.format(progress.eta_s) })}</span>}
      {progress?.msg && <span>{progress.msg}</span>}
    </span>
  );
}

export default function ResultStrip({
  previewing, togglePreview, count, index, item, navigate, busy, preparing, waiting, stopping, progress, cancelled,
  error, stop, move, accept, discard, undoDiscard, undoAccept, toLibrary, restoreMask, retry, retryLast,
}: {
  previewing: boolean; togglePreview: () => void; count: number; index: number; item: Staged | null;
  navigate: (index: number) => void; busy: boolean; preparing: boolean; waiting: boolean; stopping: boolean;
  progress: Progress | null; cancelled: boolean; error: unknown;
  stop: () => void; move: (() => void) | null; accept: ((hidden: boolean) => void) | null; discard: (() => void) | null;
  undoDiscard: (() => void) | null; undoAccept: (() => void) | null; toLibrary: (() => void) | null;
  restoreMask: (() => void) | null; retry: (() => void) | null; retryLast: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.resolvedLanguage);
  return (
    <section className="region-results" data-key-area="canvas" aria-label={t("canvasRegion.results")}>
      <div className="region-results-line">
        {count > 1 && <>
          <button type="button" className="region-icon" disabled={index <= 0} onClick={() => navigate(index - 1)}
            aria-label={t("canvasRegion.previous")}><ChevronLeft size={16} aria-hidden /></button>
          <span role="status">{t("canvasRegion.resultIndex", { index: format.format(index + 1), total: format.format(count) })}</span>
          <button type="button" className="region-icon" disabled={index + 1 >= count} onClick={() => navigate(index + 1)}
            aria-label={t("canvasRegion.next")}><ChevronRight size={16} aria-hidden /></button>
        </>}
        {item && <>
          {item.status === "accepted" && <>
            <button type="button" aria-pressed={previewing} onClick={togglePreview} disabled={!accept || preparing || waiting}
              title={t("canvasRegion.resultPreview")} aria-label={t("canvasRegion.resultPreview")}>
              <img draggable onDragStart={event => dragWork(event, item.id)} className="region-thumb" src={art.thumbUrl(item.id, 96)} alt="" />
            </button>
            {accept && <button type="button" className="region-primary" disabled={busy} onClick={() => accept(false)}>{t("canvasRegion.accept")}</button>}
            {accept && <button type="button" disabled={busy} onClick={() => accept(true)}>{t("canvasRegion.acceptHidden")}</button>}
          </>}
          {toLibrary && <button type="button" className="region-secondary" onClick={toLibrary}
            aria-label={t("canvasRegion.toLibrary")} title={t("canvasRegion.toLibrary")}>
            <Images size={15} aria-hidden /><span>{t("canvasRegion.toLibrary")}</span>
          </button>}
        </>}
        {/* A transient native disabled drops keyboard focus while decoding the mask. */}
        {restoreMask && <button type="button" aria-disabled={busy} onClick={busy ? undefined : restoreMask}>
          {t("canvasRegion.restoreMask")}
        </button>}
        {item && <>
          {retry && <button type="button" disabled={busy} onClick={retry}>{t("canvasRegion.retry")}</button>}
          {discard && <button type="button" className="region-secondary" disabled={busy} onClick={discard}
            aria-label={t("canvasRegion.discard")} title={t("canvasRegion.discard")}>
            <Trash2 size={15} aria-hidden /><span>{t("canvasRegion.discard")}</span>
          </button>}
          {undoDiscard && <button type="button" onClick={undoDiscard}>{t("canvasRegion.undoDiscard")}</button>}
        </>}
        {undoAccept && <button type="button" disabled={busy} onClick={undoAccept}>{t("canvasRegion.undoAccept")}</button>}
      </div>
      {(preparing || waiting) && <div className="region-results-line">
        <ProgressLine {...{ progress, preparing, stopping }} />
        <button type="button" disabled={stopping} onClick={stop}>{t("common.cancel")}</button>
        {move && <button type="button" disabled={stopping} onClick={move}>{t("canvasRegion.moveFirst")}</button>}
      </div>}
      {cancelled && <p role="status">{t("canvasRegion.cancelled")}</p>}
      {error != null && <div className="region-results-line">
        <p role="alert">{regionError(error)}</p>
        {retryLast && <button type="button" disabled={busy} onClick={retryLast}>{t("canvasRegion.retry")}</button>}
      </div>}
    </section>
  );
}
