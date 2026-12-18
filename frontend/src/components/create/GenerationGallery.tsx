import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Maximize, ImagePlus, Heart, Download } from "lucide-react";
import { art, nextWorkMarkGeneration, type WorkSummary } from "../../lib/art";
import { defaultWorkFormat, exportUrl } from "../../lib/workExport";
import { fromWorks, shownOf } from "./taskViews";
import { HoverPicture } from "../library/LibraryGrid";
import { pageZoom } from "../../lib/uiScale";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { useCreate, type TaskView } from "./createStore";
import { dragWork } from "./feedDrag";
import { useFeed } from "./feedStore";
import { useGrids } from "./grid/gridsStore";
import { createWorksSearch } from "./search/searchStore";
import { SearchField } from "./search/SearchBar";
import { SearchFeedback, SearchMore } from "./search/SearchResults";

const useGallery = createWorksSearch({
  alwaysOpen: true,
  onPage: (works, generation) => useCreate.getState().knowMarks(works, generation),
});

// Fetch the whole run even when the current page or search only contains one of its pictures.
export async function openGalleryWork(work: WorkSummary) {
  useGrids.getState().close();
  const selected = await useFeed.getState().showWork(work.id);
  if (!selected || !work.task || selected.units.some(unit => unit.status !== "done")) return;
  const generation = nextWorkMarkGeneration();
  try {
    const series: WorkSummary[] = [];
    let before: number | undefined;
    do {
      const page = await art.works({ task: work.task, limit: 120, before });
      series.push(...page.works.filter(w => w.task === work.task));
      if (page.next == null || page.next === before) break;
      before = page.next;
    } while (true);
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
    console.warn("Could not expand the selected series", problem);
  }
}

export default function GenerationGallery({ projectId, tasks }: {projectId: string | null; tasks: TaskView[]}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [columns, setColumns] = useState(3);
  const found = useGallery(s => s.found);
  const phase = useGallery(s => s.phase);
  const hidden = useFeed(s => s.hidden);
  const marks = useCreate(s => s.marks);
  const active = useCreate(s => shownOf(s).unit?.work ?? tasks[0]?.units[0]?.work);
  const completed = tasks.reduce((sum, task) => sum + task.units.filter(u => u.work).length, 0);
  useEffect(() => {
    const store = useGallery.getState();
    if (store.projectId !== projectId) store.setProject(projectId);
    else void store.search();
  }, [projectId]);
  useEffect(() => { useGallery.getState().reread(); }, [completed]);
  useChanged(WORKS_CHANGED, () => useGallery.getState().reread());
  return <div className="cr-gallery">
    <SearchField store={useGallery} inputRef={input} />
    <label className="cr-density">
      <input type="range" min={2} max={5} value={columns} aria-label={t("library.gallery.size")}
        onChange={event => setColumns(Number(event.target.value))} />
      {columns}
    </label>
    <div className="cr-gallery-scroll" onScroll={({currentTarget: el}) => {
      const state = useGallery.getState();
      if (state.next !== null && state.phase === "ready" && el.scrollHeight - el.scrollTop - el.clientHeight < 160) void state.more();
    }}>
      {(!found.length || phase === "failed") && <SearchFeedback store={useGallery} projectName={null} modelName={id => id} />}
      <div className="cr-mosaic" style={{gridTemplateColumns: "repeat(" + columns + ",minmax(0,1fr))"}}>
        {found.filter(w => !hidden.includes(w.id)).map(work => (
          <div className="cr-tile" key={work.id}>
          <button className="cr-tile-image" type="button" aria-current={work.id === active}
            title={work.width + " × " + work.height + " · " + work.prompt} aria-label={work.prompt || work.id}
            draggable onDragStart={event => dragWork(event, work.id)}
            onContextMenu={event => {
              event.preventDefault();
              useFeed.getState().openContext(work.id, event.clientX / pageZoom(), event.clientY / pageZoom());
            }}
            onClick={() => void openGalleryWork(work)}>
            <HoverPicture id={work.id} width={work.width} height={work.height} thumbWidth={192} />
          </button>
          <div className="cr-tile-tools">
            <button type="button" title={t("viewer.open")} aria-label={t("viewer.open")} onClick={() => useCreate.getState().set({viewing: work.id})}><Maximize size={14}/></button>
            <button type="button" title={t("create.cell.toReference")} aria-label={t("create.cell.toReference")} onClick={() => useFeed.getState().takeAsReference([work.id])}><ImagePlus size={14}/></button>
            <a title={t("create.cell.download")} aria-label={t("create.cell.download")} href={exportUrl(art.fileUrl(work.id), defaultWorkFormat())} download={defaultWorkFormat() === "original" ? true : work.id+"."+defaultWorkFormat()}><Download size={14}/></a>
            <button type="button" title={t("create.like")} aria-label={t("create.like")} aria-pressed={marks[work.id]?.favorite ?? work.favorite} onClick={() => void useCreate.getState().mark(work.id,"favorite")}><Heart size={14}/></button>
          </div>
          </div>
        ))}
      </div>
      <SearchMore store={useGallery} />
    </div>
  </div>;
}
