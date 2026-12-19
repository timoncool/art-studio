import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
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
  review, setReview, reviewCount, count, index, item, navigate, busy, preparing, waiting, stopping, progress, cancelled,
  error, readMore, checking, stop, move, accept, discard, undoDiscard, undoAccept, toLibrary, retry, retryLast,
}: {
  review: boolean; setReview: (review: boolean) => void; reviewCount: number; count: number; index: number; item: Staged | null;
  navigate: (index: number) => void; busy: boolean; preparing: boolean; waiting: boolean; stopping: boolean;
  progress: Progress | null; cancelled: boolean; error: unknown; readMore: (() => void) | null; checking: boolean;
  stop: () => void; move: (() => void) | null; accept: ((hidden: boolean) => void) | null; discard: (() => void) | null;
  undoDiscard: (() => void) | null; undoAccept: (() => void) | null; toLibrary: (() => void) | null;
  retry: (() => void) | null; retryLast: (() => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 5 });
  return (
    <section className="region-results" data-key-area="canvas" aria-label={t("canvasRegion.results")}>
      <div className="region-results-line">
        <button type="button" aria-pressed={!review} onClick={() => setReview(false)}>{t("canvasRegion.results")}</button>
        <button type="button" aria-pressed={review} onClick={() => setReview(true)}>{t("canvasRegion.reviewCount", { total: format.format(reviewCount) })}</button>
        {count > 0 && <>
          <button type="button" className="region-icon" disabled={index <= 0} onClick={() => navigate(index - 1)}
            aria-label={t("canvasRegion.previous")}><ChevronLeft size={16} aria-hidden /></button>
          <span role="status">{t("canvasRegion.resultIndex", { index: format.format(index + 1), total: format.format(count) })}</span>
          <button type="button" className="region-icon" disabled={index + 1 >= count} onClick={() => navigate(index + 1)}
            aria-label={t("canvasRegion.next")}><ChevronRight size={16} aria-hidden /></button>
        </>}
        {readMore && <button type="button" disabled={checking} onClick={readMore}>{t("canvasRegion.more")}</button>}
        {checking && <span role="status">{t("canvasRegion.loadingReview")}</span>}
        {item && <>
          {item.status === "accepted" && <>
            <img className="region-thumb" src={art.thumbUrl(item.id, 96)} alt={t("canvasRegion.resultPreview")} />
            {accept && <button type="button" className="region-primary" disabled={busy} onClick={() => accept(false)}>{t("canvasRegion.accept")}</button>}
            {accept && <button type="button" disabled={busy} onClick={() => accept(true)}>{t("canvasRegion.acceptHidden")}</button>}
          </>}
          {toLibrary && <button type="button" onClick={toLibrary}>{t("canvasRegion.toLibrary")}</button>}
          {retry && <button type="button" disabled={busy} onClick={retry}>{t("canvasRegion.retry")}</button>}
          {discard && <button type="button" disabled={busy} onClick={discard}>{t("canvasRegion.discard")}</button>}
          {undoDiscard && <button type="button" onClick={undoDiscard}>{t("canvasRegion.undoDiscard")}</button>}
        </>}
        {undoAccept && <button type="button" disabled={busy} onClick={undoAccept}>{t("canvasRegion.undoAccept")}</button>}
      </div>
      {item?.status === "to_check" && <p>{t("canvasRegion.error.review_no_candidate")}</p>}
      {item?.review && review && <p>{t("canvasRegion.reviewReason", {
        step: t(`canvasRegion.step.${item.review.step as keyof Messages["step"]}`, { defaultValue: item.review.step }),
        check: t(`canvasRegion.check.${item.review.check as keyof Messages["check"]}`, { defaultValue: item.review.check }),
        value: format.format(item.review.value), limit: format.format(item.review.limit),
      })}</p>}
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
