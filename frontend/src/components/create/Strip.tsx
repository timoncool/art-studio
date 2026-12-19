import { modelLabelById } from "./modelLabel";
import PanelResize from "./PanelResize";
import PanelHelp from "../shell/PanelHelp";
import GenerationGallery from "./GenerationGallery";
import { Images, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import LiveFrame from "./LiveFrame";
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, CircleHelp, Clock, Link2, PanelRightDashed, PictureInPicture2, RotateCcw, Rows2, Rows3, Search, TriangleAlert, X } from "lucide-react";
import { art, type WorkSummary } from "../../lib/art";
import { useFrame } from "../../lib/frame";
import { useKeyAction, useKeymap, withKey } from "../../lib/keyStore";
import { pageZoom } from "../../lib/uiScale";
import { modalOpen } from "../../lib/modal";
import { useFloatable } from "../../lib/useFloatable";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { dragWork } from "./feedDrag";
import { cellOf, feedKey, orderOf, shownWork, worksOf } from "./feedLogic";
import { useFeed } from "./feedStore";
import { runKeyItem } from "./pictureActions";
import { askPromptFocus } from "./promptFocus";
import { useUnitLabel } from "./useUnitLabel";
import type { GridSummary } from "../../lib/grids";
import { useGrids } from "./grid/gridsStore";
import GridEntries from "./grid/GridEntries";
import { useFeedSearch } from "./search/feedSearch";
import FeedFiltersMenu from "./search/FeedFiltersMenu";
import { SearchField } from "./search/SearchBar";
import { SearchChips } from "./search/SearchChips";
import { SearchFeedback, SearchMore } from "./search/SearchResults";
import { searchOperationLabel } from "./search/searchLabels";
import { filterCount, isFiltered } from "./search/worksQuery";

type Peek = { work: string; top: number; left: number };

type CellItem = { task: TaskView; work?: never } | { task?: never; work: WorkSummary };

function Cell({ item: { task, work }, id, order, active, selected, picking, roving, onPeek, onOpen }: {
  item: CellItem; id: string; order: string[]; active: boolean; selected: boolean; picking: boolean; roving: boolean;
  onPeek: (peek: Peek | null) => void; onOpen: () => void;
}) {
  const { t } = useTranslation();
  const label = useUnitLabel();
  const models = useCreate((s) => s.models);
  const openContext = useFeed((s) => s.openContext);
  const cell = task ? cellOf(task) : null;
  const shown = work ? work.id : shownWork(task);
  const running = cell?.running;
  const live = running && running.frame > 0 && running.jobId ? { jobId: running.jobId, frame: running.frame } : null;
  const unit = running ?? task?.units.find((one) => one.status === "queued");
  const failure = task?.units.find((one) => one.status === "error" || one.status === "cancelled");
  const title = work
    ? work.prompt || searchOperationLabel(t, work.operation)
    : task.prompt || t(`create.operation.${task.operation === "upscale" || task.operation === "extend" ? task.operation : "create"}`);
  const model = work ? work.model : task.model;
  const name = modelLabelById(models, model);
  const failureLine = (one: UnitView) => (one.status === "cancelled" ? t("create.cancelled") : t("create.feed.failed", { code: one.refusal.code ?? one.error ?? "?" }));
  let line = name;
  if (task && cell) {
    line = unit
      ? (unit.status === "queued" && cell.place ? t("create.queued", { position: cell.place }) : label(unit))
      : cell.phase === "failed" && failure ? failureLine(failure) : `${name} · ${t("create.pictures", { count: task.units.length })}`;
  }
  const retry = cell?.phase === "failed" ? task?.recipe : undefined;
  const peek = (target: HTMLElement) => {
    if (!shown || (cell && cell.phase !== "done")) return onPeek(null);
    const box = target.getBoundingClientRect();
    const zoom = pageZoom();
    const right = box.right / zoom + 16;
    const left = right + 256 <= window.innerWidth / zoom ? right : Math.max(8, box.left / zoom - 272);
    onPeek({ work: shown, top: Math.max(8, Math.min(window.innerHeight / zoom - 280, (box.top + box.height / 2) / zoom - 136)), left });
  };
  return (
    <li className={`cr-cell${selected ? " picked" : ""}${picking ? " picking" : ""}`} data-cell={id} data-mcp-row={title}>
      <button
        type="button"
        className="cr-tr cr-cell-main"
        title={title}
        aria-label={title}
        aria-current={active}
        tabIndex={roving ? 0 : -1}
        draggable={!!shown}
        onClick={onOpen}
        onContextMenu={(event) => { if (!shown) return; event.preventDefault(); onPeek(null); openContext(shown, event.clientX / pageZoom(), event.clientY / pageZoom()); }}
        onDragStart={(event) => { onPeek(null); if (shown) dragWork(event, shown); }}
        onPointerEnter={(event) => peek(event.currentTarget)}
        onPointerLeave={() => onPeek(null)}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) peek(event.currentTarget); }}
        onBlur={() => onPeek(null)}
      >
        <span className={`cr-tk${active ? " on" : ""}${cell?.phase === "waiting" || (cell?.phase === "running" && !shown && !live) ? " wait" : ""}${cell?.phase === "failed" ? " bad" : ""}`}>
          {live ? <LiveFrame key={live.jobId} {...live} /> : shown && <img src={art.thumbUrl(shown, work ? 384 : 192)} alt="" />}
          {running && <i className="cr-tkbar" style={{ width: `${running.pct}%` }} />}
          {task && <span className="cr-n mono">{task.units.length}</span>}
          {running && running.steps > 0 && <span className="cr-ov mono">{running.step}/{running.steps}</span>}
          {cell?.phase === "waiting" && <span className="cr-ov mono"><Clock size={11} />{cell.place ?? ""}</span>}
          {cell && cell.failed > 0 && failure && <span className="cr-ov bad" title={`${failureLine(failure)} ${t("create.feed.failedHint")}`}><TriangleAlert size={12} /></span>}
        </span>
        <span className="cr-ti">
          <b>{title}</b>
          <small className={cell?.phase === "failed" ? "bad" : undefined}>{task?.source && <Link2 size={11} aria-label={t("create.feed.madeFrom")} />}{line}</small>
          {cell?.phase === "failed" && <small className="bad">{t("create.feed.failedHint")}</small>}
        </span>
      </button>
      {cell?.phase === "failed" && (
        <button
          type="button"
          className="cr-chip cr-small cr-retry"
          disabled={!retry}
          title={retry ? t("create.feed.retry") : t("create.feed.retryUnknown")}
          tabIndex={roving ? 0 : -1}
          onClick={() => { if (retry) void useCreate.getState().enqueue(retry, task?.units[0]?.size); }}
        ><RotateCcw size={14} /><span className="cr-rl">{t("create.feed.retry")}</span></button>
      )}
      <PickBox id={id} title={title} order={order} selected={selected} roving={roving} />
    </li>
  );
}

function PickBox({ id, title, order, selected, roving }: { id: string; title: string; order: string[]; selected: boolean; roving: boolean }) {
  const { t } = useTranslation();
  const toggleCell = useFeed((s) => s.toggleCell);
  const pickCell = useFeed((s) => s.pickCell);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      className="cr-pick"
      title={t("create.feed.pick", { title })}
      aria-label={t("create.feed.pick", { title })}
      tabIndex={roving ? 0 : -1}
      onClick={(event: MouseEvent) => (event.shiftKey ? pickCell(order, id, { ctrl: event.ctrlKey || event.metaKey, shift: true }) : toggleCell(order, id))}
    >
      {selected && <Check size={12} strokeWidth={3} />}
    </button>
  );
}

/** The tasks of the session, newest first, as cells: a picture each, its place in the queue or its live step, and the flag for a batch action. */
export default function Strip({
  tasks, active, grids = [], order: feedOrder, found = [], projectId = null, projectName = null, hiddenCount, onOpenFound,
}: {
  tasks: TaskView[]; active: string | null; grids?: GridSummary[]; order?: string[]; found?: WorkSummary[];
  projectId?: string | null; projectName?: string | null; hiddenCount?: number; onOpenFound?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const keymap = useKeymap();
  const select = useCreate((s) => s.select);
  const recall = useCreate((s) => s.recall);
  const set = useCreate((s) => s.set);
  const tasksOpen = useCreate((s) => s.tasksOpen);
  const toggleTasks = useCreate((s) => s.toggleTasks);
  const helpOpen = useFrame((s) => s.helpOpen);
  const selection = useFeed((s) => s.selection);
  const density = useFeed((s) => s.density);
  const toggleDensity = useFeed((s) => s.toggleDensity);
  const pickCell = useFeed((s) => s.pickCell);
  const toggleCell = useFeed((s) => s.toggleCell);
  const extendCells = useFeed((s) => s.extendCells);
  const selectEvery = useFeed((s) => s.selectEvery);
  const clearSelection = useFeed((s) => s.clearSelection);
  const removeWorks = useFeed((s) => s.removeWorks);
  const models = useCreate((s) => s.models);
  const searchOpen = useFeedSearch((s) => s.open);
  const searchState = useFeedSearch((s) => s.state);
  const openSearch = useFeedSearch((s) => s.openSearch);
  const closeSearch = useFeedSearch((s) => s.closeSearch);
  const viewResult = onOpenFound ?? useFeedSearch.getState().view;
  const byTask = useCreate(s => s.groupByTask);
  const gallery = !byTask && !searchOpen;
  const searchVisible = tasksOpen && searchOpen;
  const searching = searchOpen && isFiltered(searchState);
  const searchLabel = t(searchVisible ? "create.search.close" : "create.search.open");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);
  const float = useFloatable("create.tasks", { x: 16, y: 72 });
  const compact = useCreate((s) => !!s.desktopSidebars);
  const floating = float.floating && !compact;
  const floatButton = useRef<HTMLButtonElement>(null);
  const lastFocusedCell = useRef<string | null>(null);
  const dockEntry = useRef<string | null>(null);
  const restoreHostFocus = useRef(false);
  const strip = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasCompactOpen = useRef(false);
  useLayoutEffect(() => {
    if (compact && tasksOpen && !wasCompactOpen.current && !searchOpen) {
      strip.current?.querySelector<HTMLButtonElement>(".cr-sh > button:last-child")?.focus();
    } else if (!tasksOpen && wasCompactOpen.current && !modalOpen()
      && (!compact || !useCreate.getState().panelOpen)
      && (document.activeElement === document.body || strip.current?.contains(document.activeElement))) {
      trigger.current?.focus();
    }
    wasCompactOpen.current = compact && tasksOpen;
  }, [compact, tasksOpen, searchOpen]);
  const list = useRef<HTMLUListElement>(null);
  const searchPanel = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const order = feedOrder ?? orderOf(tasks, found, [], searching);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const resultByCell = new Map(found.map((work) => [`work:${work.id}`, work]));
  const firstResult = order.find((id) => resultByCell.has(id));
  const modelName = (id: string) => modelLabelById(models, id);
  const roving = focusId && order.includes(focusId) ? focusId : active && order.includes(active) ? active : order[0] ?? null;
  const chosen = new Set(selection.cells);
  const floatLabel = t(floating ? "frame.panel.dock" : "frame.panel.detach");
  const zoom = pageZoom();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  useLayoutEffect(() => {
    const panel = strip.current;
    if (!floating || !tasksOpen || !panel) return;
    const measure = () => setMeasuredWidth(panel.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel, { box: "border-box" });
    return () => observer.disconnect();
  }, [floating, tasksOpen]);
  const floatWidth = measuredWidth || (density === "compact" ? 288 : 304);
  const left = Math.max(4, Math.min(float.pos.x, window.innerWidth / zoom - floatWidth - 4));
  const top = Math.max(4, Math.min(float.pos.y, window.innerHeight / zoom - 184));

  const showSearch = () => {
    if (searchVisible && searchInput.current) {
      searchInput.current.focus();
      return;
    }
    if (gallery) {
      if (!tasksOpen) toggleTasks();
      requestAnimationFrame(() => strip.current?.querySelector<HTMLInputElement>('[role="searchbox"]')?.focus());
      return;
    }
    focusSearch.current = true;
    if (!tasksOpen) toggleTasks();
    openSearch();
  };
  useKeyAction("feed-search", showSearch);
  useLayoutEffect(() => {
    if (!searchVisible || !focusSearch.current) return;
    focusSearch.current = false;
    searchInput.current?.focus();
  }, [searchVisible]);

  const revealStage = () => {
    if (!compact) return;
    setPeek(null);
    useCreate.setState({ tasksOpen: false });
  };
  const open = (task: TaskView, viewer: boolean) => {
    revealStage();
    useGrids.getState().close();
    select(task.id);
    void recall(task.id);
    const work = shownWork(task);
    if (viewer && work) set({ viewing: work });
  };
  const openFound = (work: WorkSummary) => {
    revealStage();
    const fromGrid = work.operation === "grid" ||
      useGrids.getState().list.some((grid) => work.task !== null && grid.tasks?.includes(work.task));
    if (fromGrid || (work.project ?? null) !== projectId) {
      viewResult(work.id);
      return;
    }
    useGrids.getState().close();
    void useFeed.getState().branchFrom(work.id);
  };
  const focusCell = useCallback((id: string): boolean => {
    const button = list.current?.querySelector<HTMLButtonElement>(`[data-cell="${CSS.escape(id)}"] .cr-cell-main`);
    if (!button || !useCreate.getState().tasksOpen) return false;
    setFocusId(id);
    button.focus();
    return true;
  }, []);
  useLayoutEffect(() => {
    if (!restoreHostFocus.current) return;
    restoreHostFocus.current = false;
    const entry = dockEntry.current;
    if (!floating) dockEntry.current = null;
    if (entry && focusCell(entry)) return;
    if (roving && focusCell(roving)) return;
    floatButton.current?.focus();
  }, [floating, focusCell, roving]);

  const switchHost = () => {
    setPeek(null);
    restoreHostFocus.current = true;
    if (floating) float.dock();
    else {
      const lastCell = lastFocusedCell.current;
      dockEntry.current = lastCell && order.includes(lastCell) ? lastCell : roving;
      float.pop();
    }
  };
  const focusAdded = (id: string) => {
    window.requestAnimationFrame(() => {
      const { open, found } = useFeedSearch.getState();
      const start = found.findIndex((work) => work.id === id);
      if (open && start >= 0) found.slice(start).some((work) => focusCell(`work:${work.id}`));
    });
  };
  const focusFirst = () => {
    if (order[0]) focusCell(order[0]);
    else searchPanel.current?.querySelector<HTMLButtonElement>('[role="group"] button.gh')?.focus();
  };
  const escapeSearch = () => {
    if (filterCount(searchState) > 0) {
      focusFirst();
      return;
    }
    closeSearch();
    if (tasks[0]) {
      const first = tasks[0].id;
      window.requestAnimationFrame(() => {
        if (!useFeedSearch.getState().open) focusCell(first);
      });
      return;
    }
    const prompt = strip.current?.closest(".cr-screen")?.querySelector<HTMLTextAreaElement>(".cr-composer textarea");
    if (prompt) prompt.focus();
    else askPromptFocus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (floating && event.key === "Escape") return;
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-cell]")?.dataset.cell ?? null;
    if (!id || ((target.getAttribute("role") === "checkbox" || target.classList.contains("cr-retry")) && (event.key === "Enter" || event.key === " "))) return;
    if (searchVisible && id === order[0] && event.key === "ArrowUp" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      searchInput.current?.focus();
      return;
    }
    const act = feedKey(order, id, event, selection.cells.length > 0);
    if (!act) return;
    event.preventDefault();
    switch (act.do) {
      case "focus":
        focusCell(act.id);
        if (act.extend) extendCells(order, id, act.id);
        break;
      case "toggle": toggleCell(order, act.id); break;
      case "open": {
        const work = resultByCell.get(act.id);
        const task = taskById.get(act.id);
        if (work) {
          revealStage();
          viewResult(work.id);
        } else if (task) open(task, true);
        break;
      }
      case "remove": {
        const cells = selection.cells.length ? selection.cells : [id];
        removeWorks(worksOf(tasks, cells, found));
        clearSelection();
        const next = order.find((one, at) => at > order.indexOf(id) && !cells.includes(one)) ?? [...order].reverse().find((one) => !cells.includes(one));
        if (next) window.requestAnimationFrame(() => focusCell(next));
        break;
      }
      case "item": {
        const task = taskById.get(act.id);
        const work = resultByCell.get(act.id)?.id ?? (task ? shownWork(task) : null);
        if (work) runKeyItem(act.item, work);
        break;
      }
      case "all": selectEvery(order); break;
      case "clear": clearSelection(); break;
    }
  };
  const feed = (
    <aside ref={strip} className={`cr-strip${density === "compact" ? " dense" : ""}${floating ? " glass-panel cr-strip-float" : ""}`}
      data-feed-host={floating ? "floating" : "docked"}
      style={floating && tasksOpen ? { left, top, maxHeight: `calc(100% - ${top + 4}px)` } : undefined}
      aria-label={t(gallery ? "rail.library" : "create.tasks")} aria-hidden={!tasksOpen} inert={!tasksOpen} onKeyDown={(event) => {
        if (compact && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          toggleTasks();
          return;
        }
        if (!floating || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        switchHost();
      }}>
      <div className={`cr-sh${floating ? " cursor-grab" : ""}`}
        onPointerDown={floating ? (event) => {
          if ((event.target as Element).closest("button")) return;
          // Drag from the displayed origin even when the saved header was clamped.
          float.onDragStart({
            ...event, currentTarget: event.currentTarget, preventDefault: () => event.preventDefault(),
            clientX: event.clientX + (float.pos.x - left) * zoom,
            clientY: event.clientY + (float.pos.y - top) * zoom,
          });
        } : undefined}>
        <span className="cr-kick">{t(gallery ? "rail.library" : "create.tasks")}</span>
        <span className="cr-grow" />
        {!gallery && <>
        <button type="button" className="cr-icon" title={t("rail.library")} aria-label={t("rail.library")}
          onClick={() => { closeSearch(); useCreate.setState({ groupByTask: false }); }}>
          <Images size={16} />
        </button>
        <button type="button" className="cr-icon" title={withKey(searchLabel, "feed-search", keymap.overrides)} aria-label={searchLabel}
          aria-expanded={searchVisible} onClick={searchVisible ? closeSearch : showSearch}>
          {searchVisible ? <X size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
        </button>
        <button type="button" className="cr-icon" title={t("frame.help.title")} aria-label={t("frame.help.title")}
          aria-expanded={helpOpen} onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            useFrame.getState().toggleHelp();
          }}>
          <CircleHelp size={18} aria-hidden="true" />
        </button>
        <button type="button" className="cr-icon" title={t("create.feed.density")} aria-label={t("create.feed.density")} aria-pressed={density === "compact"} onClick={toggleDensity}>
          {density === "compact" ? <Rows2 size={16} /> : <Rows3 size={16} />}
        </button>
        </>}
        {gallery && tasksOpen && <PanelHelp topic="panels" />}
        <button hidden={compact} ref={floatButton} type="button" className="cr-icon" title={floatLabel} aria-label={floatLabel} aria-pressed={floating} onClick={switchHost}>
          {floating ? <PanelRightDashed size={16} /> : <PictureInPicture2 size={16} />}
        </button>
        <button type="button" className="cr-icon" title={t(gallery ? "rail.library" : "create.tasksToggle")} aria-label={t(gallery ? "rail.library" : "create.tasksToggle")} onClick={toggleTasks}><PanelLeftClose size={16} /></button>
      </div>
      {gallery && tasksOpen ? <GenerationGallery projectId={projectId} tasks={tasks} /> : <>
      {searchVisible && (
        <div className="cr-search-panel grid min-w-0 gap-2" ref={searchPanel}>
          <div className="flex min-w-0 items-center gap-1">
            <SearchField store={useFeedSearch} inputRef={searchInput} onDown={focusFirst} onEscape={escapeSearch} />
            <FeedFiltersMenu store={useFeedSearch} projectName={projectName} modelName={modelName} operationName={(id) => searchOperationLabel(t, id)} />
          </div>
          <SearchChips store={useFeedSearch} modelName={modelName} onCleared={() => searchInput.current?.focus()} />
          <SearchFeedback store={useFeedSearch} projectName={projectName} modelName={modelName} hiddenCount={hiddenCount} />
        </div>
      )}
      {!searching && <GridEntries grids={grids} />}
      <ul className="cr-task-list" ref={list} aria-label={t("create.tasks")} onKeyDown={onKeyDown} onKeyUp={(event) => { if (event.key === " " && (event.target as HTMLElement).classList.contains("cr-cell-main")) event.preventDefault(); }} onFocus={(event) => {
        lastFocusedCell.current = (event.target as HTMLElement).closest<HTMLElement>("[data-cell]")?.dataset.cell ?? null;
      }} onClickCapture={(event) => {
        const main = (event.target as HTMLElement).closest<HTMLElement>(".cr-cell-main");
        const id = main?.closest<HTMLElement>("[data-cell]")?.dataset.cell;
        if (!id) return;
        setFocusId(id);
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          pickCell(order, id, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey }, roving);
        }
      }}>
        {order.map((id) => {
          const task = taskById.get(id);
          const work = resultByCell.get(id);
          const item = work ? { work } : task ? { task } : null;
          if (!item) return null;
          return (
            <Fragment key={id}>
              {id === firstResult && <li className="cr-search-heading cr-kick">{t("create.search.foundTitle")}</li>}
              <Cell item={item} id={id} order={order} active={id === active} selected={chosen.has(id)} picking={chosen.size > 0}
                roving={id === roving} onPeek={setPeek} onOpen={() => {
                  if (work) openFound(work);
                  else if (task) open(task, false);
                }} />
            </Fragment>
          );
        })}
      </ul>
      {searchVisible && searching && <SearchMore store={useFeedSearch} onAdded={focusAdded}
        command={{ id: "create-feed-search-more", group: t("palette.groups.create") }} />}
      {tasksOpen && peek && <div className="cr-peek" style={{ top: peek.top, left: peek.left }} aria-hidden="true"><img src={art.thumbUrl(peek.work, 384)} alt="" /></div>}
      </>}
      {tasksOpen && !compact && <PanelResize left={true} floating={floating} label={t("rail.library")} />}
    </aside>
  );
  return (
    <>
      {feed}
      <div className="cr-rail cr-rail-right">
        <button type="button" className="cr-icon" title={t(gallery ? "rail.library" : "create.tasks")} aria-label={t(gallery ? "rail.library" : "create.tasks")}
          ref={trigger} aria-expanded={tasksOpen} onClick={() => { if (!tasksOpen && searchOpen) focusSearch.current = true; toggleTasks(); }}>
          <PanelLeftOpen size={18} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
