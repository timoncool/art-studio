import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Maximize, ImagePlus, Star, Download, Ellipsis } from "lucide-react";
import { useGalleryPeek } from "./GalleryPeek";
import { shownOf } from "./taskViews";
import { useGalleryPreferences } from "../library/galleryPreferences";
import { HoverPicture } from "../library/LibraryGrid";
import { pageZoom } from "../../lib/uiScale";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { useCreate, type TaskView } from "./createStore";
import { dragWork } from "./feedDrag";
import { useFeed } from "./feedStore";
import { openGalleryWork } from "./openGalleryWork";
import { createWorksSearch } from "./search/searchStore";
import { SearchField } from "./search/SearchBar";
import { SearchFeedback, SearchMore } from "./search/SearchResults";

const TILE_COLUMNS = "art-studio:quick-gallery-columns";

function initialColumns() {
  try {
    const value = Number(localStorage.getItem(TILE_COLUMNS));
    if (Number.isInteger(value) && value >= 2 && value <= 5) return value;
  } catch (problem) {
    console.warn("[gallery] Could not read tile size:", problem);
  }
  return 3;
}

const useGallery = createWorksSearch({
  alwaysOpen: true,
  onPage: (works, generation) => useCreate.getState().knowMarks(works, generation),
});

export default function GenerationGallery({ projectId, tasks }: {projectId: string | null; tasks: TaskView[]}) {
  const { t } = useTranslation();
  const { blurMature } = useGalleryPreferences();
  const input = useRef<HTMLInputElement>(null);
  const mosaic = useRef<HTMLDivElement>(null);
  const { events, preview, hide, describedBy } = useGalleryPeek(false, work => void openGalleryWork(work, "preview"));
  const [columns, setColumns] = useState(initialColumns);
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (event.defaultPrevented || event.nativeEvent.isComposing ||
      !(target instanceof HTMLButtonElement) || !target.classList.contains("cr-tile-image") ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const tiles = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".cr-tile-image"));
    const index = tiles.indexOf(target);
    const next = new Map([
      ["ArrowLeft", index - 1], ["ArrowRight", index + 1], ["ArrowUp", index - columns], ["ArrowDown", index + columns],
      ["Home", 0], ["End", tiles.length - 1],
    ]).get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (next < 0 && event.key === "ArrowUp") input.current?.focus();
    else tiles[next]?.focus();
  };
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
    <SearchField store={useGallery} inputRef={input}
      onDown={() => mosaic.current?.querySelector<HTMLButtonElement>(".cr-tile-image")?.focus()} />
    <label className="cr-density">
      <input type="range" min={2} max={5} value={columns} aria-label={t("library.gallery.size")}
        onChange={event => {
          setColumns(Number(event.target.value));
          try { localStorage.setItem(TILE_COLUMNS, event.target.value); }
          catch (problem) { console.warn("[gallery] Could not save tile size:", problem); }
        }} />
      {columns}
    </label>
    <div className="cr-gallery-scroll">
      {(!found.length || phase === "failed") && <SearchFeedback store={useGallery} projectName={null} modelName={id => id} />}
      <div ref={mosaic} className="cr-mosaic" onKeyDown={navigate} style={{gridTemplateColumns: "repeat(" + columns + ",minmax(0,1fr))"}}>
        {found.filter(w => !hidden.includes(w.id)).map(work => {
          const blurred = blurMature && (work.detector_level ?? 0) >= 2;
          return <div className="cr-tile" key={work.id} {...(blurred ? {} : events(work))}>
          <button className="cr-tile-image" type="button" aria-current={work.id === active}
            data-blurred={blurred || undefined} aria-label={work.prompt || work.id}
            aria-describedby={blurred ? undefined : describedBy(work)} aria-keyshortcuts={blurred ? undefined : "F2"}
            onKeyDown={event => {
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              event.stopPropagation();
              hide();
              const rect = event.currentTarget.getBoundingClientRect();
              useFeed.getState().openContext(work.id, rect.left / pageZoom(), rect.bottom / pageZoom(), { summary: work, opener: event.currentTarget });
            }}
            draggable={!blurred} onDragStart={event => {
              if (blurred) event.preventDefault();
              else dragWork(event, work.id);
            }}
            onContextMenu={event => {
              event.preventDefault();
              hide();
              useFeed.getState().openContext(work.id, event.clientX / pageZoom(), event.clientY / pageZoom(), { summary: work });
            }}
            onClick={() => void openGalleryWork(work)}>
            <HoverPicture id={work.id} width={work.width} height={work.height} thumbWidth={192} />
          </button>
          <div className="cr-tile-tools">
            <button type="button" className="cr-tile-more" aria-haspopup="menu" title={t("create.more")} aria-label={t("create.more")}
              onClick={event => {
                const opener = event.currentTarget;
                const rect = opener.getBoundingClientRect();
                useFeed.getState().openContext(work.id, rect.left / pageZoom(), rect.bottom / pageZoom(), { summary: work, opener });
              }}><Ellipsis size={14}/></button>
            <button type="button" title={t("viewer.open")} aria-label={t("viewer.open")} onClick={() => void openGalleryWork(work, "preview")}><Maximize size={14}/></button>
            <button type="button" title={t("create.cell.toReference")} aria-label={t("create.cell.toReference")} onClick={() => useFeed.getState().takeAsReference([work.id])}><ImagePlus size={14}/></button>
            <button type="button" title={t("create.cell.download")} aria-label={t("create.cell.download")} onClick={() => void useFeed.getState().saveWorks([work.id])}><Download size={14}/></button>
            <button type="button" title={t("libraryReview.favorite")} aria-label={t("libraryReview.favorite")} aria-pressed={marks[work.id]?.favorite ?? work.favorite} onClick={() => void useCreate.getState().mark(work.id,"favorite")}><Star size={14}/></button>
          </div>
          </div>;
        })}
      </div>
      {preview}
      <SearchMore automatic store={useGallery} />
    </div>
  </div>;
}
