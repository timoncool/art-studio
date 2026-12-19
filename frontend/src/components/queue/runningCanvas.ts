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
  const job = useQueue(s => currentPicture(s)?.units.find(u => u.status === "running" && u.job_id)?.job_id);
  // A job may start while another surface owns the preview. Reconsider the
  // same job when it closes, even if no later queue event ever arrives.
  const blocked = useCreate(s => s.submitting || !!s.mode || !!s.viewing);
  const restored = useCreate(s => s.restoredWork);
  const editor = useCanvas(s => {
    if (!s.active && !s.opening) return false;
    if (!restored) return true;
    if (s.opening) return s.openTarget?.work !== restored;
    const tab = s.active ? s.tabs[s.active] : undefined;
    return !tab || tab.doc?.sourceWork !== restored || tab.generation !== 0 || tab.busy ||
      tab.painting || tab.transitioning || tab.saving || !!tab.pendingStroke || !!tab.selection;
  });
  const grid = useGrids(s => !!s.shown);
  const browsing = useFeedSearch(s => !!s.viewing);
  useLayoutEffect(() => () => { useCreate.setState({ canvasPinned: false }); }, []);
  useLayoutEffect(() => {
    if (!job || blocked || editor || grid || browsing) return;
    const state = useCreate.getState();
    const task = currentPicture(useQueue.getState());
    const heldAttempt = state.held?.task === task?.id && state.tasks.some(t =>
      t.id === task?.id && t.units.some(u => u.jobId === job));
    if (!task || state.canvasPinned || state.mode || state.viewing || heldAttempt ||
        useGrids.getState().shown ||
        useFeedSearch.getState().viewing) return;
    if (state.watchRunning(task) && state.restoredWork) {
      const canvas = useCanvas.getState();
      if (canvas.active || canvas.opening) canvas.deactivate();
    }
  }, [job, blocked, editor, grid, browsing]);
}
