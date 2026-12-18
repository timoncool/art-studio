import { art, nextWorkMarkGeneration, type WorkSummary } from "../../lib/art";
import { fromWorks, lineageOf, shownOf } from "./taskViews";
import { useGrids } from "./grid/gridsStore";
import { useCreate } from "./createStore";
import { useFeed } from "./feedStore";

let latestOpen = 0;

// Fetch the whole run even when the current page or search only contains one of its pictures.
export async function openGalleryWork(work: WorkSummary, fullscreen = false) {
  const request = ++latestOpen;
  const currentSelection = () => request === latestOpen && shownOf(useCreate.getState()).unit?.work === work.id;
  useGrids.getState().close();
  const selected = await useFeed.getState().showWork(work.id);
  if (!selected || !currentSelection()) return;
  if (fullscreen) useCreate.getState().set({ viewing: work.id, viewingCompare: false });
  if (!work.task || selected.units.some(unit => unit.status !== "done")) return;
  const generation = nextWorkMarkGeneration();
  try {
    const series = new Map<string, WorkSummary>();
    const cursors = new Set<number>();
    let before: number | undefined;
    for (;;) {
      const page = await art.works({ task: work.task, limit: 120, before });
      if (!currentSelection()) return;
      for (const row of page.works) if (row.task === work.task) series.set(row.id, row);
      if (page.next == null || cursors.has(page.next)) break;
      cursors.add(page.next);
      before = page.next;
    }
    const state = useCreate.getState();
    const current = shownOf(state).unit?.work;
    if (!state.tasks.includes(selected)) return;
    if (current !== work.id || state.activeTask !== selected.id) return;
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
      activeUnit: index, lineage: { ...state.lineage, ...lineageOf(rows) },
    });
  } catch (problem) {
    if (currentSelection()) {
      useFeed.setState({ notice: { words: { key: "create.feed.readFailed" }, detail: problem instanceof Error ? problem.message : String(problem) } });
    }
  }
}
