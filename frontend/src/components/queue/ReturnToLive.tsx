import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import { useCreate } from "../create/createStore";
import { shownOf } from "../create/taskViews";
import { useCanvas } from "../canvas/canvasStore";
import { useGrids } from "../create/grid/gridsStore";
import { useQueue } from "./queueStore";
import { currentPicture, showOnCanvas } from "./runningCanvas";

export default function ReturnToLive({ narrow }: { narrow: boolean }) {
  const { t } = useTranslation();
  const task = useQueue(currentPicture);
  const job = task?.units.find(u => u.status === "running" && u.job_id)?.job_id;
  const visible = useCreate(s => {
    if (!job || s.viewing) return false;
    const { unit } = shownOf(s);
    if (s.held?.task === task?.id && unit?.work === s.held?.work) {
      return s.tasks.some(t => t.id === task?.id && t.units.some(u => u.jobId === job && u.status === "running"));
    }
    return unit?.jobId === job && unit.status === "running";
  });
  const editor = useCanvas(s => !!s.active || !!s.opening);
  const grid = useGrids(s => !!s.shown);
  if (!task || (visible && !editor && !grid)) return null;
  const label = t("queue.returnToLive");
  return <button type="button" title={label} aria-label={label} onClick={() => showOnCanvas(task.id)}
    className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--color-border)] px-2 text-xs text-[var(--color-accent)] hover:bg-[var(--color-surface-2)]">
    <Eye size={14} aria-hidden="true" />{!narrow && label}
  </button>;
}
