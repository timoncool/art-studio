import { useLayoutEffect } from "react";
import type { QueueTask } from "../../lib/art";
import { useStore } from "../../store";
import { useCanvas } from "../canvas/canvasStore";
import { useCreate } from "../create/createStore";
import { useGrids } from "../create/grid/gridsStore";
import { useFeedSearch } from "../create/search/feedSearch";
import { useProjects } from "../projects/projectStore";
import { useQueue } from "./queueStore";

export function livePicture(task: QueueTask): boolean {
  return task.status === "running" && !task.grid && !!task.recipe && task.recipe.kind !== "image_upscale"
    && task.units.some(unit => unit.status === "running" && !!unit.job_id);
}

export const currentPicture = (state: { tasks: QueueTask[] }) => state.tasks.find(livePicture);

export function showOnCanvas(id: string) {
  const queue = useQueue.getState();
  const task = queue.tasks.find(t => t.id === id && livePicture(t));
  if (!task || !useCreate.getState().watchRunning(task)) return;
  useCanvas.getState().deactivate();
  useGrids.getState().close();
  useFeedSearch.getState().view(null);
  useProjects.getState().set({ page: false });
  queue.setPanel(false);
  useStore.getState().setSection("create");
}

/** Follow the accepted queue snapshot, not a submit/retry response. That also
 * covers startup, jobs created elsewhere and a new series behind this one. */
export function useRunningCanvas() {
  const job = useQueue(s => currentPicture(s)?.units.find(u => u.status === "running")?.job_id);
  const submitting = useCreate(s => s.submitting);
  useLayoutEffect(() => () => { useCreate.setState({ canvasPinned: false }); }, []);
  useLayoutEffect(() => {
    if (!job || submitting) return;
    const state = useCreate.getState();
    const task = currentPicture(useQueue.getState());
    if (!task || state.canvasPinned || state.mode || state.viewing || state.held?.task === task.id ||
        useCanvas.getState().active || useCanvas.getState().opening || useGrids.getState().shown ||
        useFeedSearch.getState().viewing) return;
    state.watchRunning(task);
  }, [job, submitting]);
}
