import { art, nextWorkMarkGeneration, type WorkSummary } from "../../lib/art";
import { fromWorks, shownOf } from "./taskViews";
import { useGrids } from "./grid/gridsStore";
import { useCreate } from "./createStore";
import { useFeed } from "./feedStore";

// Fetch the whole run even when the current page or search only contains one of its pictures.
export async function openGalleryWork(work: WorkSummary, fullscreen = false) {
  useGrids.getState().close();
  const selected = await useFeed.getState().showWork(work.id);
  if (!selected || shownOf(useCreate.getState()).unit?.work !== work.id) return;
  if (fullscreen) useCreate.getState().set({ viewing: work.id, viewingCompare: false });
  if (!work.task || selected.units.some(unit => unit.status !== "done")) return;
  const generation = nextWorkMarkGeneration();
  try {
    const series: WorkSummary[] = [];
    let before: number | undefined;
    for (;;) {
      const page = await art.works({ task: work.task, limit: 120, before });
      series.push(...page.works.filter(w => w.task === work.task));
      if (page.next == null || page.next === before) break;
      before = page.next;
    }
    const state = useCreate.getState();
    const current = shownOf(state).unit?.work;
    if (!state.tasks.includes(selected)) return;
    if (current !== work.id || state.activeTask !== selected.id) return;
    const [task] = fromWorks(series.filter(w => !useFeed.getState().hidden.includes(w.id)));
    const index = task?.units.findIndex(u => u.work === work.id) ?? -1;
    if (index < 0 || task.units.length <= selected.units.length) return;
    state.knowMarks(series, generation);
    useCreate.setState({ tasks: state.tasks.map(item => item === selected ? task : item), activeUnit: index });
  } catch (problem) {
    if (shownOf(useCreate.getState()).unit?.work === work.id) {
      useFeed.setState({ notice: { words: { key: "create.feed.readFailed" }, detail: problem instanceof Error ? problem.message : String(problem) } });
    }
  }
}
