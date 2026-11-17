import { useTranslation } from "react-i18next";
import { ListOrdered } from "lucide-react";
import { useQueue } from "./queueStore";
import "./queue.css";
import { useQueueCounts } from "./useQueueCounts";

/** The queue's counter in the status line: what is made and what waits, and it slides the queue out. */
export default function QueueMark() {
  const { t } = useTranslation();
  const counts = useQueueCounts();
  const open = useQueue((s) => s.panelOpen);
  const words = counts.active === 0 && counts.interrupted === 0 ? t("queue.status.idle") : t("queue.status.busy", { running: counts.running, waiting: counts.waiting });
  const attention = counts.interrupted > 0 ? ` · ${t("queue.status.interrupted", { n: counts.interrupted })}` : "";
  const label = `${words}${attention}${counts.paused ? ` · ${t("queue.paused")}` : ""}`;
  return (
    <button type="button" data-queue-mark className="qu-mark" aria-expanded={open} title={t("queue.openPanel")} aria-label={`${t("queue.openPanel")}: ${label}`} onClick={() => useQueue.getState().setPanel(!open)}>
      <ListOrdered size={12} />{label}
    </button>
  );
}
