import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Download, Heart, ImagePlus, Trash2, Undo2, ThumbsDown, X, type LucideIcon } from "lucide-react";
import type { TaskView } from "./createStore";
import type { WorkSummary } from "../../lib/art";
import { batchFor, pendingOf, worksOf, type BatchId } from "./feedLogic";
import { referencesReady, useFeed } from "./feedStore";

const ICONS: Record<BatchId, LucideIcon> = { like: Heart, dislike: ThumbsDown, reference: ImagePlus, download: Download, remove: Trash2 };

/** Over the feed: the actions for the selected cells, the "Undo" of a deletion that waits, and what went wrong. */
export default function BatchBar({ tasks, order: feedOrder, found }: {
  tasks: TaskView[]; order?: string[]; found?: WorkSummary[];
}) {
  const { t } = useTranslation();
  const selection = useFeed((s) => s.selection);
  const hidden = useFeed((s) => s.hidden);
  const sent = useFeed((s) => s.sent);
  const notice = useFeed((s) => s.notice);
  const clearSelection = useFeed((s) => s.clearSelection);
  const prune = useFeed((s) => s.prune);
  const markWorks = useFeed((s) => s.markWorks);
  const takeAsReference = useFeed((s) => s.takeAsReference);
  const saveWorks = useFeed((s) => s.saveWorks);
  const removeWorks = useFeed((s) => s.removeWorks);
  const undoRemove = useFeed((s) => s.undoRemove);
  const dismissNotice = useFeed((s) => s.dismissNotice);
  const order = useMemo(() => feedOrder ?? tasks.map((task) => task.id), [feedOrder, tasks]);
  useEffect(() => { prune(order); }, [order, prune]);
  const works = worksOf(tasks, selection.cells, found);
  const run = (id: BatchId) => {
    switch (id) {
      case "like": void markWorks(works, "favorite"); break;
      case "dislike": void markWorks(works, "disliked"); break;
      case "reference": takeAsReference(works); break;
      case "download": saveWorks(works); break;
      case "remove": removeWorks(works); clearSelection(); break;
    }
  };
  return (
    <div className="cr-bars">
      {selection.cells.length > 0 && (
        <div className="cr-batch" role="toolbar" aria-label={t("create.feed.batch")}>
          <b>{t("create.feed.selected", { count: works.length })}</b>
          {batchFor(works.length, referencesReady).map((item) => {
            const Icon = ICONS[item.id];
            return (
              <button key={item.id} type="button" className={`cr-chip cr-small${item.id === "remove" ? " bad" : ""}`} disabled={!item.enabled} title={item.reason ? t(item.reason as "create.soon") : undefined} onClick={() => run(item.id)}>
                <Icon size={14} />{t(`create.feed.batchAction.${item.id}`)}
              </button>
            );
          })}
          <button type="button" className="cr-icon" title={t("create.feed.clear")} aria-label={t("create.feed.clear")} onClick={clearSelection}><X size={16} /></button>
        </div>
      )}
      {hidden.length > 0 && (
        <div className="cr-batch" role="status">
          <span>{t("create.feed.deleted", { count: hidden.length })}</span>
          {pendingOf(hidden, sent).length > 0 && <button type="button" className="cr-chip cr-small" onClick={undoRemove}><Undo2 size={14} />{t("create.feed.undo")}</button>}
        </div>
      )}
      {notice && (
        <div className={notice.ok ? "cr-batch" : "cr-batch bad"} role={notice.ok ? "status" : "alert"}>
          <span>{t(notice.words.key, notice.words.values ?? {})}{notice.detail ? ` (${notice.detail})` : ""}</span>
          <button type="button" className="cr-icon" title={t("create.feed.dismiss")} aria-label={t("create.feed.dismiss")} onClick={dismissNotice}><X size={16} /></button>
        </div>
      )}
    </div>
  );
}
