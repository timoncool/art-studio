import PictureTools from "./PictureTools";
import { contextOf } from "./feedDrag";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelRightOpen } from "lucide-react";
import type { WorkSummary } from "../../lib/art";
import { areaAt } from "../../lib/keyArea";
import { resolveKey } from "../../lib/keymap";
import { currentOverrides, hasHandler, isPaletteOpen, isRecording } from "../../lib/keyStore";
import { FAMILIES_CHANGED, GRIDS_CHANGED, QUEUE_CHANGED, useChanged, WORKS_CHANGED, type ChangeNotice } from "../../lib/mcpBridge";
import { modalOpen } from "../../lib/modal";
import { comboOf, typingIn } from "../../lib/shortcuts";
import { gridTasks, useGrids } from "./grid/gridsStore";
import GridStage from "./grid/GridStage";
import { useGrid } from "./sections/grid/store";
import FieldMenu from "./sections/grid/FieldMenu";
import { useStore } from "../../store";
import CanvasSession from "../canvas/CanvasSession";
import { useCanvasAnchors } from "../canvas/canvasAnchors";
import { useCanvas, useCanvasAvailability } from "../canvas/canvasStore";
import Lightbox from "../viewer/Lightbox";
import { itemOfWork, itemsOfTask } from "../viewer/lightboxLogic";
import { CREATE_STEPS } from "../viewer/repeat";
import { replacementOf, useCreate } from "./createStore";
import { useRunningCanvas } from "../queue/runningCanvas";
import { inProject, useProjects } from "../projects/projectStore";
import { usePlanAsk } from "./usePlanAsk";
import { LaunchWorkActions } from "./LaunchParts";
import { useLaunchKeys } from "./useLaunch";
import { useReplanOnSettings } from "./useReplan";
import { shownOf } from "./taskViews";
import { orderOf, withoutWorks, WORK_DRAG } from "./feedLogic";
import { useFeed } from "./feedStore";
import { useFeedSearch } from "./search/feedSearch";
import { viewingAfter as searchViewingAfter } from "./search/searchStore";
import { isFiltered } from "./search/worksQuery";
import BatchBar from "./BatchBar";
import FeedCommands from "./FeedCommands";
import { PictureContext } from "./PictureMenu";
import Strip from "./Strip";
import Stage from "./Stage";
import HudGroup from "./HudGroup";
import EditHud from "./EditHud";
import Actions from "./Actions";
import Composer from "./Composer";
import Panel from "./Panel";
import LayoutTabs from "../shell/LayoutTabs";
import ModelSwitchNotice from "./ModelSwitchNotice";
import { ConsentDialog, InstallTrouble } from "../models/FamilyBits";
import { useFamilies } from "../models/familiesStore";
import { useModelInstall } from "./useModelInstall";
import "./create.css";
import "./compactSides.css";

const modelsInstalled = () => {
  void useFamilies.getState().load();
  void useCreate.getState().load();
};

/** The box of the picture on the stage, where the editing surface sits: it follows the picture, it does not replace it. */
function StageSurface({ bind, work }: { work: string; bind: (element: HTMLElement | null) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    box.current = element;
    bind(element);
  }, [bind]);
  useLayoutEffect(() => {
    const element = box.current;
    const stage = element?.parentElement;
    if (!element || !stage) return;
    const hero = stage.querySelector<HTMLElement>(".cr-hero");
    const target = hero ?? stage;
    const place = () => {
      const outer = stage.getBoundingClientRect();
      const inner = target.getBoundingClientRect();
      const zoom = pageZoom();
      element.style.left = `${(inner.left - outer.left) / zoom}px`;
      element.style.top = `${(inner.top - outer.top) / zoom}px`;
      element.style.width = `${(inner.width) / zoom}px`;
      element.style.height = `${(inner.height) / zoom}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(stage);
    if (hero) observer.observe(hero);
    window.addEventListener(UI_SCALE_EVENT, place);
    return () => {
      window.removeEventListener(UI_SCALE_EVENT, place);
      observer.disconnect();
    };
  }, []);
  // CanvasSession portals its pixels here. React events follow the portal's
  // owner, so capture on the actual DOM surface, not its React parent.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const menu = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true], [role=textbox]")) return;
      contextOf(event, work);
    };
    element.addEventListener("contextmenu", menu, true);
    return () => element.removeEventListener("contextmenu", menu, true);
  }, [work]);
  return <div ref={attach} className="cr-edit-surface"><PictureTools id={work} editor /></div>;
}

const MODE_KEYS = { upscale: "create.keys.upscale", extend: "create.keys.extend", vary: "create.launch.keys.vary", refine: "create.launch.keys.refine" } as const;

/** The keys of the mode on screen, in the window's status line, while the screen is open. */
function useModeKeys() {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const setStatusKeys = useStore((s) => s.setStatusKeys);
  useEffect(() => {
    if (!mode) return setStatusKeys(null);
    const keys = [{ keys: "Enter", label: t(MODE_KEYS[mode]) }, { keys: "Esc", label: t("create.keys.cancel") }];
    setStatusKeys(mode === "extend" ? [...keys, { label: t("create.keys.drag") }] : keys);
  }, [mode, t, setStatusKeys]);
  useEffect(() => () => setStatusKeys(null), [setStatusKeys]);
}

export default function CreateScreen() {
  useRunningCanvas();
  const { t } = useTranslation();
  const loadError = useCreate((s) => s.loadError);
  const load = useCreate((s) => s.load);
  const stored = useCreate((s) => s.tasks);
  const hidden = useFeed((s) => s.hidden);
  const project = useProjects((s) => s.current?.id ?? null);
  const projectName = useProjects((s) => s.current?.name ?? null);
  useLayoutEffect(() => {
    const search = useFeedSearch.getState();
    const sameQuery = search.projectId === project || search.state.scope === "all";
    search.setProject(project);
    if (sameQuery) search.reread();
  }, [project]);
  const gridList = useGrids((s) => s.list);
  const owner = useMemo(() => gridTasks(gridList), [gridList]);
  const grids = useMemo(() => gridList.filter((grid) => (grid.project ?? null) === project), [gridList, project]);
  const gridShown = useGrids((s) => s.shown);
  const visible = useMemo(() => withoutWorks(stored, hidden), [stored, hidden]);
  const available = useMemo(() => inProject(visible, project), [visible, project]);
  const tasks = useMemo(() => available.filter((task) => !owner.has(task.id)), [available, owner]);
  const searching = useFeedSearch((s) => s.open && isFiltered(s.state));
  const matches = useFeedSearch((s) => s.found);
  const foundViewing = useFeedSearch((s) => s.viewing);
  const feedOrder = useMemo(() => orderOf(tasks, matches, hidden, searching), [tasks, matches, hidden, searching]);
  const found = useMemo(() => {
    const byId = new Map(matches.map((work) => [`work:${work.id}`, work]));
    return feedOrder.flatMap((id) => byId.get(id) ?? []);
  }, [matches, feedOrder]);
  const hiddenCount = matches.filter(({ id }) => hidden.includes(id)).length;
  const loaded = useCreate(s => s.loaded);
  const chosenTask = useCreate((s) => s.activeTask);
  // The queue is global. Show its live preview without moving work into the current project's feed.
  const watched = useCreate(s => s.followBatch === s.activeTask ? s.tasks.find(t => t.id === s.activeTask) : undefined);
  const external = watched && !tasks.some(t => t.id === watched.id) && watched.units.some(u => u.status === "running") ? watched : null;
  // A grid owns its cells in the strip only. A restored cell is visible on
  // stage without pinning it over the next live queue snapshot.
  const pinned = useCreate(s => s.canvasPinned);
  const stageTasks = pinned ? visible : available;
  const activeUnit = useCreate((s) => s.activeUnit);
  const activeTask = external?.id ?? (stageTasks.some(one => one.id === chosenTask &&
    one.units.some(unit => unit.index === activeUnit)) ? chosenTask : null);
  const compact = useCreate((s) => !!s.desktopSidebars);
  useLayoutEffect(() => {
    const restore = () => {
      const { desktopSidebars } = useCreate.getState();
      if (desktopSidebars) useCreate.setState({ ...desktopSidebars, desktopSidebars: null });
    };
    const measure = () => {
      const zoom = pageZoom();
      const narrow = window.matchMedia?.("(max-width: 850px)")?.matches || (zoom !== 1 && window.innerWidth / zoom <= 850);
      if (!narrow) return restore();
      const { desktopSidebars, tasksOpen, panelOpen } = useCreate.getState();
      if (!desktopSidebars) useCreate.setState({ desktopSidebars: { tasksOpen, panelOpen }, tasksOpen: false, panelOpen: false });
    };
    // Commands, validation errors and hotkeys can open a panel without clicking an edge button.
    const unsubscribe = useCreate.subscribe((current, previous) => {
      if (current.desktopSidebars && current.tasksOpen && current.panelOpen) {
        useCreate.setState(previous.tasksOpen ? { tasksOpen: false } : { panelOpen: false });
      }
    });
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener(UI_SCALE_EVENT, measure);
    return () => {
      unsubscribe();
      window.removeEventListener("resize", measure);
      window.removeEventListener(UI_SCALE_EVENT, measure);
      restore();
    };
  }, []);
  const [settingsRequest, requestSettings] = useState(0);
  const panelOpen = useCreate((s) => s.panelOpen);
  const tasksOpen = useCreate((s) => s.tasksOpen);
  const screen = useRef<HTMLDivElement>(null);
  const center = useRef<HTMLElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const wasPanelOpen = useRef(false);
  const wasCompact = useRef(compact);
  useLayoutEffect(() => {
    const restoringDesktop = wasCompact.current && !compact;
    wasCompact.current = compact;
    if (wasPanelOpen.current === panelOpen) return;
    wasPanelOpen.current = panelOpen;
    const panel = screen.current?.querySelector(":scope > .cr-panel");
    if (!panel || modalOpen()) return;
    const active = document.activeElement;
    if (panelOpen) {
      // Restoring a desktop preference on resize/zoom is not an open command.
      if (restoringDesktop) return;
      settingsOpener.current = lastFocused.current;
      if (!panel.contains(active)) panel.querySelector<HTMLButtonElement>("button[data-close-settings]")?.focus();
    } else if (panel.contains(active) || (active === document.body && panel.contains(lastFocused.current))) {
      const opener = settingsOpener.current;
      if (opener?.isConnected && !opener.closest("[inert], [hidden]") && !opener.matches(":disabled")) opener.focus();
      else settingsButton.current?.focus();
    }
  }, [panelOpen, compact]);
  const mode = useCreate((s) => s.mode);
  const viewing = useCreate((s) => s.viewing);
  const viewingCompare = useCreate((s) => s.viewingCompare);
  const previousFound = useRef<WorkSummary[]>([]);
  const foundItems = useMemo(() => found.map(itemOfWork), [found]);
  useLayoutEffect(() => {
    const next = viewing || !searching ? null : searchViewingAfter(foundViewing, previousFound.current, found);
    previousFound.current = found;
    if (next !== foundViewing) useFeedSearch.getState().view(next);
  }, [found, foundViewing, searching, viewing]);
  const set = useCreate((s) => s.set);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const canvasTab = useCanvas((s) => s.active ? s.tabs[s.active] : undefined);
  const canvasOpening = useCanvas((s) => s.opening);
  const canvasProblem = useCanvas((s) => s.openProblem);
  const canvasTarget = useCanvas((s) => s.openTarget);
  const automaticTarget = useRef<typeof canvasTarget>(null);
  const [editRequest, requestEdit] = useState(0);
  const openEditorDock = useCallback(() => {
    requestEdit(value => value + 1);
    set({ panelOpen: true });
  }, [set]);
  useLayoutEffect(() => useCanvas.subscribe((next, previous) => {
    if (!next.active) return;
    const explicitEntry = (next.active !== previous.active || (previous.openTarget && !next.openTarget))
      && (!previous.openTarget || previous.openTarget !== automaticTarget.current);
    const changedTool = next.active === previous.active &&
      next.tabs[next.active]?.tool !== previous.tabs[next.active]?.tool;
    if (explicitEntry || changedTool) openEditorDock();
  }), [openEditorDock]);
  const install = useModelInstall(modelsInstalled);
  useModeKeys();
  useLaunchKeys();
  useReplanOnSettings();
  useEffect(() => () => { void useFeed.getState().flush(); }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void useGrids.getState().load(); }, []);
  useEffect(() => {
    const showPreview = useCanvas.getState().deactivate;
    const stopTasks = useCreate.subscribe((next, previous) => {
      // The first load can fill the default task while a canvas is opening.
      if (next.activeTask && next.loaded === previous.loaded
        && (next.activeTask !== previous.activeTask || next.activeUnit !== previous.activeUnit)) showPreview();
    });
    const stopGrids = useGrids.subscribe((next, previous) => {
      if (next.shown !== previous.shown) showPreview();
    });
    return () => { stopTasks(); stopGrids(); };
  }, []);
  useChanged(GRIDS_CHANGED, () => void useGrids.getState().load());
  const madeElsewhere = (notice: ChangeNotice) => {
    // the cells of a grid being queued are no tasks of the strip: the grid shows them once it is made
    if (useGrid.getState().launching || (notice.task && gridTasks(useGrids.getState().list).has(notice.task))) return;
    const known = useCreate.getState().tasks.some((one) => one.id === notice.task || one.units.some((made) => made.work === notice.work));
    if (!known && !notice.deleted) void load();
  };
  useChanged(WORKS_CHANGED, (notice) => {
    const search = useFeedSearch.getState();
    if (notice.deleted && notice.work) search.forget([notice.work]);
    else search.reread();
    madeElsewhere(notice);
  });
  useChanged(QUEUE_CHANGED, madeElsewhere);
  useChanged(FAMILIES_CHANGED, () => void load());
  useChanged("art:cloud-models-changed", () => void load());
  usePlanAsk();
  const { task, unit } = shownOf({ tasks: external ? [external] : stageTasks, activeTask, activeUnit });
  const viewingTask = viewing ? available.find(item => item.units.some(u => u.work === viewing)) ?? task : null;
  const shownResult = unit?.status === "done" && !mode && gridShown === null ? unit.work : null;
  const resultProject = task?.project !== undefined ? task.project : project;
  const matchingCanvas = !!shownResult && canvasTab?.doc?.sourceWork === shownResult &&
    (resultProject === null || canvasTab.doc.pid === resultProject);
  const previewKey = matchingCanvas && !canvasOpening && task && unit
    ? JSON.stringify([canvasTab.incarnation, task.id, unit.index, unit.work]) : null;
  const [preview, setPreview] = useState<string | null>(null);
  if (preview !== null && preview !== previewKey) setPreview(null);
  const showResult = preview !== null && preview === previewKey;
  // A held result stays selected until success so cancellation can reveal the
  // same document. Its editor sits above Hero: hide it while Hero is live,
  // without deactivating the tab or discarding any local edits.
  const liveReplacement = useCreate(s => replacementOf(s, unit)?.units.some(u => u.status === "running") === true);
  const editing = matchingCanvas && !showResult && !liveReplacement;
  const canvasReady = useCanvasAvailability(!!shownResult);
  useLayoutEffect(() => {
    if (mode || gridShown !== null || (!loaded && !shownResult)) return;
    const state = useCanvas.getState();
    if (state.openTarget !== canvasTarget || state.opening !== canvasOpening || state.openProblem !== canvasProblem ||
      (state.active ? state.tabs[state.active] : undefined) !== canvasTab) return;
    // A gallery pick can happen while Create is unmounted, or reuse a task/unit on reload.
    // Detach the stale editor before paint, retaining its dirty tab and save queue.
    if (canvasTarget && (canvasTarget.work !== shownResult || canvasTarget.pid !== resultProject)) {
      state.deactivate();
      return;
    }
    if (canvasTab && !matchingCanvas && !canvasOpening) {
      state.deactivate();
      return;
    }
    if (!canvasReady || !shownResult || canvasTab || canvasOpening || canvasProblem) return;
    // openWork publishes its request synchronously. Match by identity, not work ID:
    // an explicit request for the same picture is still an edit.
    void state.openWork(shownResult, resultProject);
    automaticTarget.current = useCanvas.getState().openTarget;
  }, [canvasReady, shownResult, resultProject, canvasOpening, canvasProblem, canvasTab, canvasTarget, matchingCanvas, mode, gridShown, loaded]);
  const gridOnStage = !editing && gridShown !== null;
  const { anchors, viewportRef, railRef, optionsRef, panelRef, historyRef, historyActionsRef, resultsRef } = useCanvasAnchors();
  useLayoutEffect(() => {
    const column = center.current;
    if (!column) return;
    const resize = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      column.toggleAttribute("data-tight-launch", width <= 400 || ((panelOpen || gridOnStage) && width <= 560));
    });
    resize.observe(column);
    return () => resize.disconnect();
  }, [gridOnStage, panelOpen]);
  useLayoutEffect(() => {
    if (previewKey === null || liveReplacement) return;
    const toggle = (event: KeyboardEvent) => {
      const combo = comboOf(event);
      if (combo === null || event.defaultPrevented || event.repeat || event.isComposing
        || isRecording() || isPaletteOpen() || modalOpen() || document.querySelector('[role="menu"]')) return;
      const target = event.target;
      const focus = document.activeElement;
      if (typingIn(target) || typingIn(focus) || target instanceof HTMLSelectElement || focus instanceof HTMLSelectElement) return;
      const area = areaAt(target instanceof Element ? target : null, "create");
      if (area === "viewer") return;
      const overrides = currentOverrides();
      if (area !== "canvas" && resolveKey(combo, { area, typing: false }, overrides, hasHandler)) return;
      const action = resolveKey(combo, { area: "canvas", typing: false }, overrides, (id) => id === "canvas-preview" || hasHandler(id));
      if (action?.id !== "canvas-preview") return;
      event.preventDefault();
      event.stopPropagation();
      if (showResult) openEditorDock();
      setPreview((previous) => previous === previewKey ? null : previewKey);
    };
    document.addEventListener("keydown", toggle);
    return () => document.removeEventListener("keydown", toggle);
  }, [previewKey, liveReplacement, showResult, openEditorDock]);
  const viewerSteps = {
    ...CREATE_STEPS,
    edit: async (id: string) => {
      // Resolve the viewer item, not the frame that happened to be selected
      // before the user started browsing a series or search results.
      if (!await useFeed.getState().showWork(id)) return;
      const state = useCreate.getState();
      state.set({ viewing: null, viewingCompare: false });
      useFeedSearch.getState().view(null);
      setPreview(null);
      openEditorDock();
    },
  };
  const units = tasks.flatMap((one) => one.units);
  const busy = !!external || units.some((one) => one.status === "queued" || one.status === "running");
  const state = [
    compact && "cr-compact-sides", panelOpen && "panel-open", tasksOpen && "tasks-open", unit?.status === "done" && "has-result",
    mode && "editing", mode === "upscale" && "m-up", mode === "extend" && "m-out",
  ].filter(Boolean).join(" ");
  return (
    <div ref={screen} className={`cr-screen ${state}`} onFocusCapture={(event) => {
      if (event.target instanceof HTMLElement) lastFocused.current = event.target;
    }} onKeyDown={(event) => {
      if (panelOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !modalOpen()
        && event.target instanceof Element && event.target.closest(".cr-panel")) {
        event.preventDefault();
        event.stopPropagation();
        set({ panelOpen: false });
      }
    }}>
      <span className="cr-rail-left">
            <button ref={settingsButton} type="button" className="cr-icon" title={t("create.settings")} aria-label={t("create.settings")}
              aria-expanded={panelOpen} onClick={() => {
                if (!panelOpen) requestSettings(value => value + 1);
                set({ panelOpen: !panelOpen });
              }}>
              <PanelRightOpen size={18} aria-hidden="true" />
            </button>
          </span>
      <Panel model={model} open={panelOpen} install={install} settingsRequest={settingsRequest}
        editRequest={editRequest} editDock={editing ? onDock => <HudGroup group="edit">
          <EditHud onDock={onDock} forceDock={compact} id="options" label={t("canvas.toolOptions")} className="cr-hud-options" minW={228} minH={80} autoHeight
            place={(stage) => stage
              ? { x: Math.round(stage.left + 60), y: Math.round(stage.top + 8), w: 288, h: 280 }
              : { x: 424, y: 80, w: 288, h: 280 }}>
            <div ref={optionsRef} />
          </EditHud>
          <EditHud onDock={onDock} forceDock={compact} id="layers" label={t("canvas.layers")} className="cr-hud-layers" minW={200} minH={120}
            place={(stage) => stage
              ? { x: Math.round(stage.right - 252), y: Math.round(stage.top + 8), w: 244, h: 420 }
              : { x: 900, y: 80, w: 244, h: 420 }}>
            <div ref={panelRef} />
          </EditHud>
          <EditHud onDock={onDock} forceDock={compact} id="history" label={t("canvas.history")} className="cr-hud-history"
            minW={220} minH={96} headerAction={<span className="cr-hud-actions" ref={historyActionsRef} />}
            place={stage => ({ x: Math.round((stage?.right ?? 960) - 288), y: Math.round((stage?.top ?? 80) + 160), w: 280, h: 288 })}>
            <div ref={historyRef} />
          </EditHud>
        </HudGroup> : undefined} />
      <section ref={center} inert={compact && (panelOpen || tasksOpen)} className="cr-center" onDragOver={(event) => {
        if (!event.defaultPrevented && event.dataTransfer.types.includes(WORK_DRAG)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }} onDrop={(event) => {
        if (event.defaultPrevented) return;
        const work = event.dataTransfer.getData(WORK_DRAG);
        if (work) { event.preventDefault(); void useFeed.getState().showWork(work); }
      }}>
        <LayoutTabs />
        {loadError && <div className="cr-failure">{loadError}</div>}
        <BatchBar tasks={tasks} order={feedOrder} found={found} />
        {gridShown ? <GridStage id={gridShown} /> : (
          <>
            <div className="cr-stage-actions">
              <Actions task={task} unit={unit} canvasEditing={editing}
                showOriginal={previewKey === null ? undefined : () => setPreview(previewKey)} />
            </div>
            <div className={editing ? "cr-edit-space" : "cr-stage-slot"}>
            <div className={editing ? "cr-editor-column" : "cr-stage-slot"}>
              <Stage task={task} unit={unit} overlay={editing && shownResult ? <StageSurface work={shownResult} bind={viewportRef} /> : null} />
              {editing && <div className="cr-hud-results" ref={resultsRef} />}
            </div>
            {editing && (
              <>
                <EditHud id="tools" label={t("canvas.tool.label")} className="cr-hud-tools" minW={52} minH={120}
                  place={(stage) => stage
                    ? { x: Math.round(stage.left + 8), y: Math.round(stage.top + stage.height / 2 - 210), w: 56, h: 420 }
                    : { x: 372, y: 200, w: 56, h: 420 }}>
                  <div className="cr-hud-rail" ref={railRef} role="toolbar" onClickCapture={event => {
                    // Clicking the already selected tool produces no store change.
                    if (event.target instanceof Element && event.target.closest('button[aria-pressed="true"]')) openEditorDock();
                  }} />
                </EditHud>
              </>
            )}
            </div>
          </>
        )}
        {editing && anchors && <CanvasSession anchors={anchors} />}
        <InstallTrouble />
        <Composer model={model} task={task} busy={busy} canvasEditing={editing} />
      </section>
      {/* The selected series can precede its first frame. Only the stage requires a matching unit. */}
      <Strip tasks={tasks} active={gridShown ? null : chosenTask} grids={grids} order={feedOrder} found={found}
        projectId={project} projectName={projectName} hiddenCount={hiddenCount} onOpenFound={(id) => {
          set({ viewing: null, viewingCompare: false });
          useFeedSearch.getState().view(id);
        }} />
      <FeedCommands tasks={tasks} unit={unit} order={feedOrder} found={found} />
      <PictureContext />
      <FieldMenu />
      <ModelSwitchNotice />
      <ConsentDialog onStarted={install.reload} />
      {viewing && viewingTask && (
        <Lightbox
          items={itemsOfTask(viewingTask)}
          currentId={viewing}
          steps={viewerSteps}
          startCompare={viewingCompare}
          onChange={(id) => set({ viewing: id })}
          onClose={() => set({ viewing: null, viewingCompare: false })}
          actions={(item) => <LaunchWorkActions work={item.id} onPick={() => set({ viewing: null, viewingCompare: false })} />}
        />
      )}
      {!viewing && foundViewing && foundItems.some(({ id }) => id === foundViewing) && (
        <Lightbox items={foundItems} currentId={foundViewing} steps={viewerSteps}
          onChange={(id) => useFeedSearch.getState().view(id)} onClose={() => useFeedSearch.getState().view(null)}
          actions={(item) => <LaunchWorkActions work={item.id} onPick={() => useFeedSearch.getState().view(null)} />} />
      )}
    </div>
  );
}
