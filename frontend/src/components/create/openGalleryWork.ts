import { nextWorkMarkGeneration, type WorkSummary } from "../../lib/art";
import { fromWorks, lineageOf, shownOf } from "./taskViews";
import type { TaskView } from "./createStore";
import { mergedTasks } from "./feedLogic";
import { seriesByTask } from "./workspaceSelection";
import { restoreGalleryDraft } from "./galleryRecall";
import { useGrids } from "./grid/gridsStore";
import { useCanvas } from "../canvas/canvasStore";
import { currentProjectVersion } from "../projects/current";
import { useCreate } from "./createStore";
import { useFeed } from "./feedStore";

let latestOpen = 0;

// Fetch the whole run even when the current page or search only contains one of its pictures.
export async function openGalleryWork(work: WorkSummary, fullscreen: boolean | "preview" = false) {
  // A quick look is independent of any ongoing click-to-restore operation.
  const request = fullscreen === "preview" ? latestOpen : ++latestOpen;
  const project = currentProjectVersion();
  if (useFeed.getState().hidden.includes(work.id)) return;
  const form = useCreate.getState();
  if (!fullscreen && form.loop) form.setForm({ loop: false });
  // The index already supplies a complete tile. Pin synchronously, even beyond the
  // first 120 works, so a queued preview cannot take the canvas during the read.
  let selected = form.tasks.find(task => task.units.some(unit => unit.work === work.id));
  if (!selected) {
    const tasks = mergedTasks(form.tasks, fromWorks([work]));
    selected = tasks.find(task => task.units.some(unit => unit.work === work.id));
    if (!selected) return;
    useCreate.setState({ tasks, lineage: { ...form.lineage, ...lineageOf([work]) } });
    form.knowMarks([work], nextWorkMarkGeneration());
  }
  const previewOnly = fullscreen && (fullscreen === "preview" || !!form.mode || !!form.start || !!useCanvas.getState().active ||
    useCanvas.getState().opening || !!useGrids.getState().shown);
  if (!previewOnly) form.select(selected.id, selected.units.find(unit => unit.work === work.id)!.index, !fullscreen);
  if (fullscreen) form.set({ viewing: work.id, viewingCompare: false });
  else {
    // In narrow windows the drawer covers the entire stage and makes it inert.
    // Dismiss on selection, never on an async response after the user has reopened it.
    if (form.desktopSidebars && form.tasksOpen) useCreate.setState({ tasksOpen: false });
    const canvas = useCanvas.getState();
    if (canvas.active || canvas.opening) canvas.deactivate();
    form.set({ viewing: null, viewingCompare: false });
    useFeed.setState({ notice: null });
  }
  const currentSelection = () => {
    const state = useCreate.getState();
    return request === latestOpen && project === currentProjectVersion() && !useFeed.getState().hidden.includes(work.id) &&
      (previewOnly ? state.viewing === work.id : state.canvasPinned && shownOf(state).unit?.work === work.id);
  };
  const series = readSeries(work, selected, currentSelection, previewOnly);
  await Promise.all([series, fullscreen ? undefined : restoreGalleryDraft(work.id, currentSelection, series)]);
}

async function readSeries(work: WorkSummary, selected: TaskView, currentSelection: () => boolean, previewOnly: boolean) {
  if (!work.task || selected.units.some(unit => unit.status !== "done")) return;
  const generation = nextWorkMarkGeneration();
  try {
    const series = await seriesByTask(work.task, currentSelection);
    if (!series || !currentSelection()) return;
    const state = useCreate.getState();
    const current = shownOf(state).unit?.work;
    if (!state.tasks.includes(selected)) return;
    if (previewOnly && state.activeTask === selected.id) return; // Reordering would move the source under an active edit.
    if (!previewOnly && (current !== work.id || state.activeTask !== selected.id)) return;
    const hidden = new Set(useFeed.getState().hidden);
    const rows = [...series.values()].filter(w => !hidden.has(w.id));
    const [task] = fromWorks(rows);
    const index = task?.units.findIndex(u => u.work === work.id) ?? -1;
    if (index < 0 || selected.units.some(u => u.work && !series.has(u.work))) return;
    state.knowMarks(rows, generation);
    // Merging an older click into a partially loaded series appends it after newer
    // neighbours. Even an equal-length result can therefore need reordering.
    if (selected.units.some(u => u.jobId) || selected.units.some(u => u.work && hidden.has(u.work))) return;
    useCreate.setState({
      tasks: state.tasks.map(item => item === selected ? { ...item, units: task.units } : item),
      ...(previewOnly ? {} : { activeUnit: index }), lineage: { ...state.lineage, ...lineageOf(rows) },
    });
  } catch (problem) {
    if (currentSelection() && !useFeed.getState().notice) {
      useFeed.setState({ notice: { words: { key: "create.feed.readFailed" }, detail: problem instanceof Error ? problem.message : String(problem) } });
    }
  }
}
