import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useLibraryEditorWork } from "../editor/editorStore";
import LibraryBackToTop from "./LibraryBackToTop";
import BatchExport from "./BatchExport";
import { useTransfers } from "../../lib/transfers";
import { ArrowDownWideNarrow, Layers2, Settings2, ChevronDown, Download, Star, Images, SlidersHorizontal, Sparkles, Check, ArchiveX, Trash2, X } from "lucide-react";
import { art, nextWorkMarkGeneration, type Work, type WorkSummary } from "../../lib/art";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { heard, useKeyAction } from "../../lib/keyStore";
import { useStore } from "../../store";
import { useFeed } from "../create/feedStore";
import { useCreate } from "../create/createStore";
import { readGenerationModels } from "../create/generationModels";
import { useProjects } from "../projects/projectStore";
import { mergedTasks, NO_SELECTION, pruned, summaryOf, type Selection } from "../create/feedLogic";
import { typedOf, type RecallPart } from "../create/createLogic";
import { fromWorks, lineageOf } from "../create/taskViews";
import { restoreWork } from "../create/workspaceSelection";
import { currentProjectVersion } from "../projects/current";
import { recallSections } from "../create/sections";
import FaultNote from "../create/prompt/FaultNote";
import { faultOf, type Fault } from "../create/prompt/faults";
import { SearchField } from "../create/search/SearchBar";
import { SearchChips } from "../create/search/SearchChips";
import { SearchFilterGroups } from "../create/search/FiltersMenu";
import { useCanvas } from "../canvas/canvasStore";
import { LibraryColorFilter } from "./LibraryColorFilter";
import { SearchFeedback, SearchMore } from "../create/search/SearchResults";
import { searchOperationLabel } from "../create/search/searchLabels";
import { chipsOf, isFiltered, isSortedOrder } from "../create/search/worksQuery";
import { useLibraryNav } from "./libraryNav";
import { libraryQuery, subscribeLibraryTrash, useLibraryBatch, useLibrarySearch, useLibraryTrash } from "./librarySearch";
import LibrarySavedViews from "./LibrarySavedViews";
import LibraryPromptGroups from "./LibraryPromptGroups";
import LibraryDuplicates from "./LibraryDuplicates";
import { serializePromptGroupsQuery } from "./promptGroupsClient";
import LibraryDuplicateMaintenance from "./LibraryDuplicateMaintenance";
import LibrarySearchHelp from "./LibrarySearchHelp";
import LibraryTrashNotice from "./LibraryTrashNotice";
import LibraryGrid from "./LibraryGrid";
import LibraryFolders from "./LibraryFolders";
import LibraryDetectorNav from "./LibraryDetectorNav";
import LibraryFilterFields, { LibraryReviewFilter } from "./LibraryFilterFields";
import { activeScore } from "./scoreRange";
import LibraryQuickActions from "./LibraryQuickActions";
import { applyQuickCleanup, clearedState, QUICK_CLEANUPS, quickCleanupOf, type QuickCleanupId } from "./quickActions";
import { galleryThumbWidth, storeGalleryPreferences, useGalleryPreferences } from "./galleryPreferences";
import GalleryFields from "./GalleryFields";
import { openSettings } from "../../lib/settingsNav";
import { askPromptFocus } from "../create/promptFocus";
import Lightbox from "../viewer/Lightbox";
import { itemOfWork } from "../viewer/lightboxLogic";
import { repeatSavedUpscale, repeatSettings } from "../viewer/repeat";
import "./library.css";

const WIDE_LIBRARY = "(min-width: 1280px)";

function subscribeLibraryWidth(onChange: () => void) {
  const query = window.matchMedia(WIDE_LIBRARY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function wideLibrary() {
  return window.matchMedia(WIDE_LIBRARY).matches;
}

type LibraryAction = "edit" | "version" | "restore" | RecallPart;
type Viewing = { id: string; works: WorkSummary[]; awaitsFirstPage?: boolean };
type DuplicateOpen = { key: string; signal: AbortSignal; button: HTMLButtonElement | null };

function LibraryActions({ work, again, recallFault, restore, retry }: {
  restore: () => void;
  work: WorkSummary;
  again: () => void;
  recallFault: Fault | null;
  retry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {work.operation !== "upscale" && <button type="button" className="lb-act" onClick={restore}
        title={t("viewer.steps.restoreTip")}>{t("viewer.steps.restore")}</button>}
      {recallFault && <FaultNote fault={recallFault} action={{ label: t("create.prompt.retry"), run: retry }} />}
      {work.prompt && <button type="button" className="lb-act" onClick={again}><Sparkles size={16} />{t("library.again")}</button>}
      <button type="button" className="lb-act" onClick={(event) => {
        event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
        useLibraryTrash.getState().remove([work.id]);
      }}>
        <Trash2 size={16} aria-hidden="true" />{t("library.delete")}
      </button>
    </>
  );
}

export default function LibraryScreen() {
  const { t, i18n } = useTranslation();
  const preferences = useGalleryPreferences();
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const thumbWidth = galleryThumbWidth(preferences.size, window.devicePixelRatio);
  const [mode, setMode] = useState<"works" | "prompts" | "folders" | "duplicates">("works");
  const works = useLibrarySearch((state) => state.found);
  const searchState = useLibrarySearch((state) => state.state);
  const { promptExact } = searchState;
  // Prompt and duplicate groups run lexical SQL only; never apply the wrong filter to a delete action.
  const lexicalOnly = mode === "prompts" || mode === "duplicates";
  const ranked = useLibrarySearch(state => state.facets?.semantic_results === true);
  const matchMode = lexicalOnly || searchState.semantic === false ? "literal" : searchState.semantic ? "meaning" : "auto";
  useLayoutEffect(() => {
    if (!lexicalOnly) return;
    const original = useLibrarySearch.getState().state;
    useLibrarySearch.setState({ literalOnly: true });
    return () => {
      useLibrarySearch.setState({ literalOnly: false });
      const search = useLibrarySearch.getState();
      if (search.state !== original && search.state.words.trim() && search.state.semantic !== false &&
          (search.state.semantic || search.state.promptExact === undefined)) {
        search.applyState(search.state);
      }
    };
  }, [lexicalOnly]);
  const hidden = useLibraryTrash((state) => state.hidden);
  const hiddenIds = useMemo(() => new Set(hidden), [hidden]);
  const visibleWorks = useMemo(() => works.filter(({ id, prompt }) =>
    !hiddenIds.has(id) && (promptExact === undefined || prompt === promptExact)), [works, hiddenIds, promptExact]);
  const order = useMemo(() => visibleWorks.map(({ id }) => id), [visibleWorks]);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [pendingCleanup, setPendingCleanup] = useState<QuickCleanupId | null>(null);
  const deletingSelection = useRef<Selection | null>(null);
  const changeSelection = (next: Selection) => {
    deletingSelection.current = null;
    setSelection(next);
  };
  const visibleSelection = useMemo(() => selection === NO_SELECTION ? selection : pruned(selection, order), [selection, order]);
  if (visibleSelection !== selection) setSelection(visibleSelection);
  const batchBusy = useLibraryBatch((state) => state.busy);
  const batchFailure = useLibraryBatch((state) => state.failure);
  const selectedWorks = useMemo(() => {
    const selectedIds = new Set(visibleSelection.cells);
    if (!selectedIds.size) return [];
    return visibleWorks.filter(({ id }) => selectedIds.has(id));
  }, [visibleWorks, visibleSelection]);
  const phase = useLibrarySearch((state) => state.phase);
  const activeFilterCount = chipsOf(searchState).length + (searchState.color ? 1 : 0);
  const applySearchState = useLibrarySearch((state) => state.applyState);
  const queryIssue = useLibrarySearch((state) => state.queryIssue);
  const invalidWords = useLibrarySearch((state) => state.queryIssue ? state.state.words : "");
  const filtered = useLibrarySearch((state) => isFiltered(state.state));
  const partialFolders = useLibrarySearch(state => state.next !== null || state.phase !== "ready");
  const project = useProjects((state) => state.current);
  const projectId = project?.id ?? null;
  const projectName = project?.name ?? null;
  const models = useCreate((state) => state.models);
  const modelName = (id: string) => models.find((model) => model.id === id)?.name ?? id;
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const viewedId = viewing?.id;
  useLibraryEditorWork(viewedId ?? (visibleSelection.cells.length === 1 ? visibleSelection.cells[0] : null));
  const recallScope = useMemo(() => ({ id: viewedId }), [viewedId]);
  const recallRequest = useRef(0);
  const [recallFailure, setRecallFailure] = useState<{ scope: typeof recallScope; fault: Fault; action: LibraryAction } | null>(null);
  useLayoutEffect(() => () => { recallRequest.current += 1; }, [recallScope]);
  const [duplicateRevision, setDuplicateRevision] = useState(0);
  const [added, setAdded] = useState<{ id: string } | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  // A prompt opened from the Queries tab is already a single, expanded group.
  const grouped = promptExact === undefined && (preferences.groupByPrompt ?? true);
  const stackToggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const worksModeButton = useRef<HTMLButtonElement>(null);
  const promptsModeButton = useRef<HTMLButtonElement>(null);
  const exactPromptId = useId();
  const initialized = useRef(false);
  const wide = useSyncExternalStore(subscribeLibraryWidth, wideLibrary);
  const [desktopFiltersOpen, setDesktopFiltersOpen] = useState(true);
  const filterId = useId();
  const searchIssueId = useId();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterDialog = useRef<HTMLDialogElement>(null);
  const pressingScrim = useRef(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);
  const setSection = useStore((s) => s.setSection);
  const [readFault, setAskFault] = useState<{ id: string; fault: Fault; duplicate?: DuplicateOpen } | null>(null);
  const duplicateScope = useRef<AbortSignal | null>(null);
  const activeCleanup = mode === "works" ? quickCleanupOf(searchState) : null;
  const semanticOrder = useMemo(() => {
    if (!searchState.semantic) return ranked;
    const query = libraryQuery(searchState, projectId);
    return !("issue" in query) && query.semantic === 1;
  }, [searchState, projectId, ranked]);
  const scoreField = activeScore(searchState) ?? (semanticOrder ? undefined : searchState.sort === "quality" ? "quality_score"
    : searchState.sort === "score" || searchState.sort === "visual_score" ? searchState.sort : undefined);
  const applyCleanup = (id: QuickCleanupId) => {
    if (activeCleanup === id) {
      setPendingCleanup(null);
      changeSelection(NO_SELECTION);
      applySearchState(clearedState(searchState.scope));
      return;
    }
    setMode("works");
    changeSelection(NO_SELECTION);
    setPendingCleanup(QUICK_CLEANUPS.find((preset) => preset.id === id)?.autoSelect ? id : null);
    applySearchState(applyQuickCleanup(searchState, id));
  };
  if (pendingCleanup && (mode !== "works" || queryIssue || phase === "failed"
    || (phase === "ready" && activeCleanup !== pendingCleanup))) setPendingCleanup(null);
  else if (pendingCleanup && activeCleanup === pendingCleanup && phase === "ready") {
    setPendingCleanup(null);
    if (visibleWorks.length > 0) setSelection({ cells: visibleWorks.map(({ id }) => id), anchor: visibleWorks[0].id });
  }
  const duplicateQuery = mode === "duplicates" && !queryIssue ? libraryQuery({ ...searchState, semantic: false }, projectId) : null;
  const duplicateKey = duplicateQuery && !("issue" in duplicateQuery)
    ? serializePromptGroupsQuery(duplicateQuery)
    : null;
  const failedDuplicate = readFault?.duplicate;
  const askFault = failedDuplicate && (failedDuplicate.signal.aborted || failedDuplicate.key !== duplicateKey)
    ? null
    : readFault;
  const openRequest = useRef(0);
  const request = useLibraryNav((s) => s.request);
  useLayoutEffect(() => useLibraryNav.subscribe((next, previous) => {
    if (next.filterRevision === previous.filterRevision) return;
    openRequest.current++;
    setMode("works");
    setSelection(NO_SELECTION);
    setPendingCleanup(null);
    setAskFault(null);
  }), []);
  useKeyAction("library-search", viewing ? null : () => {
    if (!filterDialog.current?.open) input.current?.focus();
  });
  if (viewing?.awaitsFirstPage && phase === "ready") {
    const extra = viewing.works.filter((one) => !works.some((work) => work.id === one.id));
    setViewing({ id: viewing.id, works: [...extra, ...works] });
  } else if (viewing && hiddenIds.has(viewing.id)) {
    const index = viewing.works.findIndex(({ id }) => id === viewing.id);
    const next = viewing.works.slice(index + 1).find(({ id }) => !hiddenIds.has(id))
      ?? viewing.works.slice(0, index).findLast(({ id }) => !hiddenIds.has(id));
    setViewing(next ? { ...viewing, id: next.id } : null);
  }
  const viewingWorks = viewing?.works;
  const items = useMemo(() => (viewingWorks ?? []).filter(({ id }) => !hiddenIds.has(id)).map(itemOfWork), [viewingWorks, hiddenIds]);
  useLayoutEffect(() => {
    const search = useLibrarySearch.getState();
    const projectStartsSearch = search.projectId !== projectId && search.state.scope === "project";
    search.setProject(projectId);
    if (!initialized.current && !projectStartsSearch) void search.search();
    initialized.current = true;
  }, [projectId]);
  useLayoutEffect(() => {
    if (duplicateKey === null) return;
    const controller = new AbortController();
    duplicateScope.current = controller.signal;
    return () => {
      controller.abort();
      duplicateScope.current = null;
    };
  }, [duplicateKey]);
  const readWork = useCallback((id: string, duplicate?: DuplicateOpen) => {
    if (duplicate?.signal.aborted) return;
    const read = ++openRequest.current;
    const isCurrent = () => read === openRequest.current && !duplicate?.signal.aborted;
    art.work(id).then((found) => {
      if (!isCurrent()) return;
      setAskFault(null);
      const gallery = useLibrarySearch.getState().found;
      const works = gallery.some((work) => work.id === id) ? gallery : [summaryOf(found), ...gallery];
      opener.current = duplicate?.button ?? null;
      restoreFocus.current = true;
      if (!duplicate) setMode("works");
      setViewing(duplicate
        ? { id, works: [gallery.find((work) => work.id === id) ?? summaryOf(found)] }
        : { id, works, awaitsFirstPage: gallery.length === 0 });
    }, (error: unknown) => {
      if (isCurrent()) setAskFault({ id, fault: faultOf(error), duplicate });
    });
  }, []);
  useEffect(() => {
    if (!request) return;
    const id = useLibraryNav.getState().take();
    if (id) readWork(id);
  }, [request, readWork]);
  const openWork = (id: string, button: HTMLButtonElement, galleryOrder?: WorkSummary[]) => {
    openRequest.current += 1;
    opener.current = button;
    restoreFocus.current = true;
    setAskFault(null);
    setViewing({ id, works: galleryOrder ?? visibleWorks });
  };
  const selectWork = (id: string) => {
    if (id !== viewedId) recallRequest.current += 1;
    setViewing((current) => current ? { ...current, id } : current);
  };
  const close = useCallback(() => {
    openRequest.current += 1;
    recallRequest.current += 1;
    setAskFault(null);
    setViewing(null);
  }, []);
  // Read before changing the form or the canvas. The viewer may have moved to
  // another picture while the series or the catalogue was being fetched.
  const openInCreate = async (id: string, action: LibraryAction, known?: Work) => {
    const refused = "viewer.steps.cannotRepeat" as const;
    if (id !== recallScope.id) return refused;
    const request = ++recallRequest.current;
    const project = currentProjectVersion();
    const isCurrent = () => request === recallRequest.current && useStore.getState().section === "library"
      && project === currentProjectVersion() && !useLibraryTrash.getState().hidden.includes(id);
    const generation = nextWorkMarkGeneration();
    setRecallFailure(null);
    try {
      const work = known ?? await art.work(id);
      if (!isCurrent()) return refused;
      if (work.id !== id || useFeed.getState().hidden.includes(id)) throw new Error(t("library.readFailed"));
      const summary = { ...summaryOf(work), project: work.project ?? null };
      // The library may explicitly open a work outside the current project.
      const series = await restoreWork(id, summary.project, [summary], isCurrent);
      if (!isCurrent()) return refused;
      const part = action === "version" ? "noSeed" : action === "restore" ? "all" : action;
      const originalPrompt = action === "version" && work.operation !== "create";
      const form = useCreate.getState();
      if (!originalPrompt && (part === "all" || part === "noSeed") && (!form.loaded || form.loadError !== null)) {
        const catalogue = await readGenerationModels();
        if (!isCurrent()) return refused;
        if (form.models === useCreate.getState().models) useCreate.setState({ ...catalogue, loaded: true, loadError: null });
      }
      const hidden = new Set([...useFeed.getState().hidden, ...useLibraryTrash.getState().hidden]);
      const rows = series.filter(row => !hidden.has(row.id));
      if (!rows.some(row => row.id === id)) throw new Error(t("library.readFailed"));
      if (originalPrompt) {
        // A task may have multiple recipes: use this picture, not its first sibling.
        form.set({ prompt: typedOf(work.recipe, work.prompt) });
        recallSections(work.recipe);
      } else if (part !== "edit") {
        const { recipe, width, height } = work;
        const recalled = (recipe.width == null || recipe.height == null) && width > 0 && height > 0
          ? { ...work, recipe: { ...recipe, width, height } }
          : work;
        const reason = await repeatSettings(recalled, part, action === "restore" ? isCurrent : undefined);
        if (!isCurrent()) return refused;
        if (reason !== null) {
          const fault = { ...faultOf(t(reason)), code: reason.slice("viewer.steps.".length) };
          setRecallFailure({ scope: recallScope, fault, action });
          return reason;
        }
      }
      const state = useCreate.getState();
      const tasks = mergedTasks(state.tasks, fromWorks(rows));
      const task = tasks.find(one => one.units.some(unit => unit.work === id));
      const unit = task?.units.find(one => one.work === id);
      if (!task || !unit) throw new Error(t("library.readFailed"));
      useCreate.setState({ tasks, lineage: { ...state.lineage, ...lineageOf(rows) } });
      state.knowMarks(rows, generation);
      state.select(task.id, unit.index);
      close();
      useProjects.getState().set({ page: false });
      if (action === "restore") {
        // Retire the previous editor, never its saved layers. The viewed
        // result is a preview, not an instruction to refine it.
        const canvas = useCanvas.getState();
        if (canvas.active || canvas.opening) canvas.deactivate();
        useCreate.setState({ viewing: null, viewingCompare: false });
      }
      if (action === "version" || action === "restore") askPromptFocus();
      setSection("create");
      return null;
    } catch (error: unknown) {
      if (isCurrent()) setRecallFailure({ scope: recallScope, fault: faultOf(error), action });
      return refused;
    }
  };
  const forgetViewed = useCallback((ids: string[]) => {
    const gone = new Set(ids);
    setViewing((current) => {
      if (!current) return current;
      const remaining = current.works.filter(({ id }) => !gone.has(id));
      if (remaining.length === current.works.length) return current;
      const index = current.works.findIndex(({ id }) => id === current.id);
      const selected = gone.has(current.id)
        ? (current.works.slice(index + 1).find(({ id }) => !gone.has(id))
          ?? current.works.slice(0, index).findLast(({ id }) => !gone.has(id)))?.id
        : current.id;
      return selected === undefined ? null : { ...current, id: selected, works: remaining };
    });
  }, []);
  useEffect(() => {
    const unsubscribe = subscribeLibraryTrash((ids) => {
      forgetViewed(ids);
      setDuplicateRevision((current) => current + 1);
    });
    const unsubscribeSearch = useLibrarySearch.subscribe((next, previous) => {
      if (next.state !== previous.state || next.projectId !== previous.projectId) {
        deletingSelection.current = null;
        setAdded(null);
      }
    });
    const unsubscribeTrash = useLibraryTrash.subscribe((next) => {
      const original = deletingSelection.current;
      if (!original || original.cells.some((id) => next.hidden.includes(id))) return;
      deletingSelection.current = null;
      if (!next.failure) return;
      const { found, state, queryIssue } = useLibrarySearch.getState();
      if (queryIssue) return;
      const failed = new Set(next.failure.ids);
      const visibleFailed = found.filter(({ id, prompt }) =>
        failed.has(id) && (state.promptExact === undefined || prompt === state.promptExact)).map(({ id }) => id);
      const restored = pruned(original, visibleFailed);
      if (restored.cells.length) setSelection(restored);
    });
    const flush = () => { void useLibraryTrash.getState().flush(true); };
    window.addEventListener("pagehide", flush);
    return () => {
      unsubscribe();
      unsubscribeSearch();
      unsubscribeTrash();
      deletingSelection.current = null;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [forgetViewed]);
  useLayoutEffect(() => {
    if (mode !== "works") deletingSelection.current = null;
  }, [mode]);
  useChanged(WORKS_CHANGED, (notice) => {
    if (notice?.deleted && notice.work) {
      useLibrarySearch.getState().forget([notice.work]);
      forgetViewed([notice.work]);
    }
    else useLibrarySearch.getState().reread();
  });
  useEffect(() => {
    if (viewing || !restoreFocus.current) return;
    restoreFocus.current = false;
    const button = opener.current;
    opener.current = null;
    const target = button?.isConnected ? button : screen.current?.querySelector<HTMLButtonElement>(".lb-tile") ?? input.current;
    target?.focus();
  }, [viewing]);
  useLayoutEffect(() => {
    if (wide && filterDialog.current?.open) filterDialog.current.close();
  }, [wide]);
  const removeSelected = (ids: string[]) => {
    input.current?.focus();
    if (visibleSelection.cells.length) deletingSelection.current = visibleSelection;
    setSelection(NO_SELECTION);
    useLibraryTrash.getState().remove(ids);
  };
  const markSelected = (items: WorkSummary[], kind: "favorite" | "disliked" | "kept") => {
    void useLibraryBatch.getState().mark(items, kind);
  };
  const markPressed = (kind: "favorite" | "disliked" | "kept") => {
    const marked = selectedWorks.filter((work) => work[kind]).length;
    return marked === selectedWorks.length ? true : marked > 0 ? "mixed" : false;
  };
  const empty = visibleWorks.length === 0;
  const groupQuery = mode === "prompts" && !queryIssue
    ? libraryQuery({ ...searchState, promptExact: undefined, semantic: false }, projectId)
    : null;
  const backfillDuplicatePage = useCallback(async (
    request: Parameters<typeof art.backfillDuplicates>[0], signal: AbortSignal,
  ) => {
    const response = await art.backfillDuplicates(request, signal);
    if (!signal.aborted && response.updated > 0) setDuplicateRevision((current) => current + 1);
    return response;
  }, []);
  const changeExactPrompt = (prompt: string | undefined) => {
    const search = useLibrarySearch.getState();
    if (search.state.promptExact !== prompt) search.applyState({ ...search.state, promptExact: prompt });
  };
  const blankLibrary = works.length === 0 && phase === "ready" && !filtered;
  const groups = <>
    {mode === "works" && <LibraryReviewFilter />}
    <SearchFilterGroups store={useLibrarySearch} projectName={projectName} mode="sidebar" reviewControls={mode === "works"}
      modelName={modelName} operationName={(id) => searchOperationLabel(t, id)} />
    {mode !== "prompts" && <LibraryColorFilter value={searchState.color}
      onChange={(color) => useLibrarySearch.getState().setFilters({ color })} inline />}
    <LibraryFilterFields visible={mode === "works"} />
    <LibraryDetectorNav visible={mode === "works"} />
  </>;
  const readFeedback = askFault && <div className="lb-feedback">
    <p className="lb-problem" role="alert">{t("library.readFailed")} <span className="mono">[{askFault.fault.code}]</span></p>
    <button type="button" className="lb-act" onClick={() => readWork(askFault.id, askFault.duplicate)}>{t("models.error.retry")}</button>
  </div>;

  return (
    <div className="lb-screen" ref={screen} tabIndex={-1} onKeyDown={(event) => {
      if (viewing || filterDialog.current?.open || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === "Escape" && deletingSelection.current) {
        changeSelection(NO_SELECTION);
        event.preventDefault();
        return;
      }
      const cell = event.target instanceof Element ? event.target.closest(".lb-cell") : null;
      if (!grid.current?.contains(cell)) return;
      const remove = heard(event, "library-delete");
      const favourite = heard(event, "library-favourite");
      if (!remove && !favourite) return;
      const id = cell?.querySelector<HTMLButtonElement>(".lb-tile[data-work-id]")?.dataset.workId;
      const ids = visibleSelection.cells.length ? visibleSelection.cells : (id ? [id] : []);
      if (!ids.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || batchBusy !== null) return;
      if (remove) removeSelected(ids);
      else markSelected(selectedWorks.length ? selectedWorks : visibleWorks.filter((work) => work.id === id), "favorite");
    }}>
      <header className="lb-head">
        <div className="lb-toolbar">
          <div className="lb-tabs" role="group" aria-label={t("library.promptGroups.viewLabel")}>
            <button type="button" className="cr-chip lb-tab aria-pressed:border-[var(--color-accent)]!"
              ref={worksModeButton} aria-pressed={mode === "works"} onClick={() => setMode("works")}>
              {t("library.promptGroups.works")}
            </button>
            <button type="button" className="cr-chip lb-tab aria-pressed:border-[var(--color-accent)]!"
              disabled={!!searchState.color} ref={promptsModeButton} aria-pressed={mode === "prompts"} onClick={() => setMode("prompts")}>
              {t("library.promptGroups.prompts")}
            </button>
            <button type="button" className="cr-chip lb-tab aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={mode === "folders"} onClick={() => setMode("folders")}>
              {t("library.folders.tab")}
            </button>
            <button type="button" className="cr-chip lb-tab aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={mode === "duplicates"} onClick={() => setMode("duplicates")}>
              {t("library.duplicates.heading")}
            </button>
          </div>
          <div className="lb-search-box">
            <SearchField store={useLibrarySearch} inputRef={input} invalid={queryIssue !== null}
              describedBy={queryIssue ? searchIssueId : undefined}
              onDown={mode !== "works" || empty ? undefined : () => grid.current?.querySelector<HTMLButtonElement>(".lb-tile")?.focus()} />
            <select className="cr-input lb-match-mode" aria-label={t("library.semantic.mode")}
              title={t(lexicalOnly ? "library.semantic.groupHint" : "library.semantic.hint")}
              value={matchMode} disabled={lexicalOnly} onChange={(event) => {
                const choice = event.currentTarget.value;
                const semantic = choice === "auto" ? undefined : choice === "meaning";
                const state = { ...searchState, semantic };
                // No words: change only the next search preference. Preserve
                // continuation, selected cards and scroll position.
                if (!state.words.trim()) useLibrarySearch.setState({ state });
                else applySearchState(state);
              }}>
              <option value="auto">{t("library.semantic.auto")}</option>
              <option value="literal">{t("library.semantic.literal")}</option>
              <option value="meaning">{t("library.semantic.meaning")}</option>
            </select>
            <LibrarySearchHelp />
          </div>
          <div className="lb-toolbar-actions">
            <button type="button" ref={filterTrigger} className="cr-chip lb-filter-trigger" title={t("create.search.filters")}
              aria-controls={filterId} aria-expanded={wide ? desktopFiltersOpen : undefined} aria-haspopup={wide ? undefined : "dialog"}
              onClick={() => {
                if (wide) setDesktopFiltersOpen((open) => !open);
                else filterDialog.current?.showModal();
              }}>
              <SlidersHorizontal size={16} aria-hidden="true" /><span>{t("create.search.filters")}</span>
              {activeFilterCount > 0 && <span className="lb-chip-count">{number.format(activeFilterCount)}</span>}
            </button>
            <LibrarySavedViews state={searchState} onApply={(state) => {
              if (state.color || state.sort !== "recent") setMode("works");
              applySearchState(state);
            }} canSave={!queryIssue} />
          </div>
          <div className="lb-viewbar">
            <button type="button" role="switch" className="cr-chip lb-mature" aria-checked={preferences.blurMature}
              onClick={() => storeGalleryPreferences({ ...preferences, blurMature: !preferences.blurMature })}>
              <span aria-hidden="true" className={preferences.blurMature ? "cr-tg on" : "cr-tg"} />
              {t("library.gallery.blurMature")}
            </button>
            <button type="button" className="cr-chip lb-export" title={t("libraryExport.title")} onClick={() => useTransfers.setState({ exportRequested: true })}>
              <Download size={15} aria-hidden /><span>{t("libraryExport.title")}</span>
            </button>
          </div>
        </div>
        {mode === "works" && (
          <div className="lb-results-toolbar">
            <LibraryQuickActions active={activeCleanup} onApply={applyCleanup} />
            <div className="lb-feedback">
              {!blankLibrary && !queryIssue && <SearchFeedback store={useLibrarySearch} projectName={projectName} modelName={modelName}
                hiddenCount={works.length - visibleWorks.length} />}
            </div>
            {!queryIssue && <div className="lb-results-controls">
              <label className="lb-inline-field">
                <ArrowDownWideNarrow size={16} aria-hidden="true" /><span>{t("library.sort.label")}</span>
                <select value={semanticOrder ? "semantic" : searchState.sort} onChange={(event) => {
                  const sort = event.currentTarget.value;
                  const { state } = useLibrarySearch.getState();
                  if (!semanticOrder && sort === state.sort) return;
                  const ordered = semanticOrder ? { ...state, semantic: false } : state;
                  if (isSortedOrder(sort) || sort === "recent") applySearchState({ ...ordered, sort, randomSeed: undefined });
                  if (sort === "random") {
                    const [randomSeed] = crypto.getRandomValues(new Uint32Array(1));
                    applySearchState({ ...ordered, sort, randomSeed });
                  }
                }}>
                  {semanticOrder && <option value="semantic">{t("library.semantic.toggle")}</option>}
                  <option value="recent">{t("library.sort.recent")}</option>
                  <option value="detector_level">{t("library.sort.detector_level")}</option>
                  <option value="quality">{t("library.sort.quality")}</option>
                  <option value="visual_score">{t("semanticReview.score")}</option>
                  <option value="score">{t("libraryReview.score")}</option>
                  <option value="detail">{t("media.detail")}</option>
                  <option value="random">{t("library.sort.random")}</option>
                </select>
              </label>
              {promptExact === undefined && <button type="button" ref={stackToggle} className="cr-chip lb-stack-toggle" title={t("library.stacks.toggle")}
                aria-pressed={grouped} onClick={() => storeGalleryPreferences({ ...preferences, groupByPrompt: !grouped })}>
                <Layers2 size={16} aria-hidden="true" /><span>{t("library.stacks.toggle")}</span>
              </button>}
              <details className="lb-gallery-settings lb-popover" onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }} onKeyDown={(event) => {
                if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.open) return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}>
                <summary title={t("library.gallery.settings")}>
                  <Settings2 size={16} aria-hidden="true" /><span>{t("library.gallery.settings")}</span>
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <div className="lb-gallery-fields lb-popover-panel">
                  <GalleryFields preferences={preferences} hideBlur />
                  {(["library", "detectors"] as const).map(section =>
                    <button key={section} type="button" className="cr-chip cr-small" onClick={event => {
                      const popover = event.currentTarget.closest("details");
                      if (popover) {
                        popover.open = false;
                        popover.querySelector("summary")?.focus();
                      }
                      openSettings(section);
                    }}>{t("prefs.title")}: {t(`prefs.sections.${section}`)}</button>
                  )}
                </div>
              </details>
            </div>}
          </div>
        )}
      </header>
      {queryIssue && (
        <p id={searchIssueId} role="alert" className="cr-note warn wrap-anywhere">
          {t(queryIssue.reason === "steps" ? "library.searchStepsInvalid"
            : queryIssue.reason === "sampler" ? "library.searchSamplerInvalid"
            : queryIssue.reason === "cfg" ? "library.searchCfgInvalid"
            : queryIssue.reason === "seed" ? "library.searchSeedInvalid"
            : queryIssue.reason === "size" ? "library.searchSizeInvalid"
            : queryIssue.reason === "expression" ? "library.searchExpressionInvalid"
            : queryIssue.reason === "date" ? "library.searchDateInvalid" : "library.searchDateRange")}
          {queryIssue.span && queryIssue.span.start < queryIssue.span.end && <>{" "}<mark className="bg-transparent font-semibold text-[var(--color-bad)]">
            <bdi>{invalidWords.slice(queryIssue.span.start, queryIssue.span.end)}</bdi>
          </mark></>}
        </p>
      )}
      <SearchChips store={useLibrarySearch} modelName={modelName} onCleared={() => input.current?.focus()} />
      {mode !== "prompts" && promptExact !== undefined && (
        <button type="button" className="cr-chip min-h-11! max-w-full self-start" aria-label={t("library.promptGroups.clearExact")}
          aria-describedby={exactPromptId} onClick={() => {
            changeExactPrompt(undefined);
            (promptsModeButton.current?.disabled ? worksModeButton : promptsModeButton).current?.focus();
          }}>
          <span id={exactPromptId} className="line-clamp-2 min-w-0 text-start">
            {t("library.promptGroups.exact")}{" "}
            <bdi className="whitespace-break-spaces wrap-anywhere">{promptExact}</bdi>
          </span>
          <X size={14} className="shrink-0" aria-hidden="true" />
        </button>
      )}
      <div className="lb-search-layout">
        {wide && <aside id={filterId} className="lb-filters" aria-label={t("create.search.filters")} hidden={!desktopFiltersOpen}>
          <div className="lb-filter-groups">{groups}</div>
        </aside>}
        <div className="lb-search-results">
          {!viewing && <LibraryTrashNotice store={useLibraryTrash} beforeAction={() => input.current?.focus()} />}
          {!viewing && readFeedback}
          {mode === "folders" && !queryIssue && <>
            <SearchFeedback store={useLibrarySearch} projectName={projectName} modelName={modelName}
              hiddenCount={works.length - visibleWorks.length} />
            <LibraryFolders partial={partialFolders} blankLibrary={blankLibrary}
              listDisk={(!projectId || searchState.scope === "all") && !isFiltered({ ...searchState, scope: "project" })}
              works={visibleWorks} blurMature={preferences.blurMature} thumbWidth={thumbWidth} onOpenWork={(id, folderWorks, button) => {
              openRequest.current += 1;
              opener.current = button;
              restoreFocus.current = true;
              setAskFault(null);
              setViewing({ id, works: folderWorks });
            }} />
            <SearchMore automatic drain store={useLibrarySearch} command={{ id: "library.search.more", group: t("rail.library") }} />
          </>}
          {mode === "prompts" && groupQuery && !("issue" in groupQuery) && (
            <LibraryPromptGroups query={groupQuery} onSelect={(prompt) => {
              changeExactPrompt(prompt);
              setMode("works");
              changeSelection(NO_SELECTION);
              worksModeButton.current?.focus();
            }} />
          )}
          {duplicateKey !== null && duplicateQuery && !("issue" in duplicateQuery) && (
            <div hidden={viewing !== null}>
              <LibraryDuplicates blurMature={preferences.blurMature} key={duplicateRevision} query={duplicateQuery} load={art.workDuplicates} hidden={hidden}
                maintenance={<LibraryDuplicateMaintenance project={duplicateQuery.project ?? null}
                  readiness={art.duplicateReadiness}
                  backfill={backfillDuplicatePage}
                  labels={{
                    pending: ({ remaining, has_more }) => t("library.duplicateMaintenance.pending", {
                      count: remaining, more: has_more ? "+" : "",
                    }),
                    result: ({ examined, updated, skipped }) => t("library.duplicateMaintenance.result", {
                      examined, updated, skipped,
                    }),
                    loading: t("library.duplicateMaintenance.loading"),
                    readinessFailed: t("library.duplicateMaintenance.readinessFailed"),
                    retryReadiness: t("create.search.retry"),
                    run: t("library.duplicateMaintenance.run"),
                    disclosure: t("library.duplicateMaintenance.disclosure"),
                    confirm: t("library.duplicateMaintenance.confirm"),
                    decline: t("common.cancel"),
                    running: t("library.duplicateMaintenance.running"),
                    runFailed: t("library.duplicateMaintenance.runFailed"),
                    retryRun: t("create.search.retry"),
                    continue: t("library.duplicateMaintenance.continue"),
                  }} />}
                onDelete={(ids) => useLibraryTrash.getState().remove(ids)} onOpen={(id) => {
              const signal = duplicateScope.current;
              if (!signal || !screen.current) return;
              const button = Array.from(screen.current.querySelectorAll<HTMLButtonElement>("[data-work-id]"))
                .find((tile) => tile.dataset.workId === id) ?? null;
              readWork(id, { key: duplicateKey, signal, button });
            }} labels={{
              heading: t("library.duplicates.heading"),
              loading: t("library.duplicates.loading"),
              empty: t("library.duplicates.empty"),
              failed: t("library.duplicates.failed"),
              retry: t("create.search.retry"),
              loadMore: t("library.duplicates.more"),
              thumbnail: (index, count) => t("library.duplicates.thumbnail", { index, count }),
              keep: t("library.duplicates.keep"),
              copies: (count) => t("library.duplicates.copies", { count }),
              deleteExtras: (count) => t("library.duplicates.deleteExtras", { count }),
              deleteAllExtras: (count) => t("library.duplicates.deleteAllExtras", { count }),
              }} />
            </div>
          )}
          {mode === "works" && (
            <>
              {batchBusy && <p className="cr-note" role="status">
                {t(batchBusy === "mark" ? "library.marking" : "library.downloading")}
              </p>}
              {batchFailure && <div className="cr-note warn">
                <p role="alert">{t(batchFailure.kind === "mark" ? "library.markFailed" : "create.feed.downloadFailed")}</p>
                <button type="button" className="cr-chip cr-small" disabled={batchBusy !== null} onClick={() => {
                  input.current?.focus();
                  void useLibraryBatch.getState().retry();
                }}>{t("create.search.retry")}</button>
              </div>}
              {!empty && <LibraryGrid stackControl={{ grouped, toggle: stackToggle }} works={visibleWorks} gridRef={grid} filter={searchState} added={added} size={preferences.size} aspect={preferences.aspect}
                blurMature={preferences.blurMature}
                thumbWidth={thumbWidth} selection={visibleSelection} onSelection={changeSelection} onOpen={openWork}
                titleOf={(work) => work.prompt || searchOperationLabel(t, work.operation)}
                pickLabel={(title) => t("library.pick", { title })} locale={i18n.language}
                scoreField={scoreField}
                groupByDate={!semanticOrder && searchState.sort === "recent"}
                onFirstUp={() => input.current?.focus()} />}
              {blankLibrary && !askFault && (
                <div className="lb-empty">
                  <Images size={44} strokeWidth={1.5} aria-hidden="true" />
                  <h2 className="lb-empty-title">{t("library.empty.title")}</h2>
                  <p>{t("library.empty.hint")}</p>
                </div>
              )}
              {!queryIssue && <SearchMore automatic drain={grouped} store={useLibrarySearch} onAdded={(id) => {
                if (searchState.sort !== "random" || document.activeElement !== input.current) setAdded({ id });
              }}
                command={{ id: "library.search.more", group: t("rail.library") }} />}
              {visibleSelection.cells.length > 0 && <div className="cr-batch lb-batch">
                <b role="status">{t("create.feed.selected", { count: visibleSelection.cells.length })}</b>
                <button type="button" className="cr-chip cr-small" disabled={batchBusy !== null} aria-pressed={markPressed("favorite")}
                  onClick={() => markSelected(selectedWorks, "favorite")}>
                  <Star size={14} aria-hidden="true" />{t("libraryReview.favorite")}
                </button>
                <button type="button" className="cr-chip cr-small" disabled={batchBusy !== null} aria-pressed={markPressed("kept")}
                  onClick={() => markSelected(selectedWorks, "kept")}>
                  <Check size={14} aria-hidden="true" />{t("libraryReview.kept")}
                </button>
                <button type="button" className="cr-chip cr-small" disabled={batchBusy !== null} aria-pressed={markPressed("disliked")}
                  onClick={() => markSelected(selectedWorks, "disliked")}>
                  <ArchiveX size={14} aria-hidden="true" />{markPressed("disliked") === true ? t("libraryReview.restore") : t("libraryReview.disliked")}
                </button>
                {visibleSelection.cells.length === 1 && <button type="button" className="cr-chip cr-small" disabled={batchBusy !== null}
                  onClick={() => void useLibraryBatch.getState().save(visibleSelection.cells)}>
                  <Download size={14} aria-hidden="true" />{t("create.feed.batchAction.download")}
                </button>}
                <BatchExport ids={visibleSelection.cells} disabled={batchBusy !== null} quickZip={visibleSelection.cells.length > 1} />
                <button type="button" className="cr-chip cr-small bad" disabled={batchBusy !== null} onClick={() => removeSelected(visibleSelection.cells)}>
                  <Trash2 size={14} aria-hidden="true" />{t("library.delete")}
                </button>
                <button type="button" className="cr-chip cr-small" onClick={() => {
                  grid.current?.querySelector<HTMLButtonElement>('.lb-tile[tabindex="0"]')?.focus();
                  changeSelection(NO_SELECTION);
                }}>
                  <X size={14} aria-hidden="true" />{t("create.feed.clear")}
                </button>
              </div>}
            </>
          )}
          <LibraryBackToTop screen={screen} batch={mode === "works" && visibleSelection.cells.length > 0} />
        </div>
      </div>
      <dialog id={wide ? undefined : filterId} ref={filterDialog} className="lb-filter-dialog"
        aria-labelledby={`${filterId}-title`}
        onClose={() => filterTrigger.current?.focus()}
        onPointerDown={(event) => { pressingScrim.current = event.target === event.currentTarget; }}
        onClick={(event) => {
          if (pressingScrim.current && event.target === event.currentTarget) event.currentTarget.close();
          pressingScrim.current = false;
        }}>
        {!wide && <div className="lb-filter-drawer">
          <div className="lb-filter-heading">
            <h2 id={`${filterId}-title`}>{t("create.search.filters")}</h2>
            <button type="button" className="cr-icon" aria-label={t("prefs.close")} autoFocus
              onClick={() => filterDialog.current?.close()}><X size={18} aria-hidden="true" /></button>
          </div>
          <div className="lb-filter-groups">{groups}</div>
        </div>}
      </dialog>
      {viewing && (
        <Lightbox
          blurMature={preferences.blurMature}
          items={items}
          currentId={viewing.id}
          onChange={selectWork}
          onClose={close}
          feedback={<div className="px-3">
            {readFeedback}
            <LibraryTrashNotice store={useLibraryTrash}
              beforeAction={() => document.activeElement?.closest<HTMLElement>('[role="dialog"]')?.focus()} />
          </div>}
          steps={{
            edit: (id) => void openInCreate(id, "edit"),
            replayUpscale: repeatSavedUpscale,
            repeat: (work, part) => openInCreate(work.id, part, work),
          }}
          actions={(item) => {
            const work = viewing.works.find((one) => one.id === item.id);
            return work ? <LibraryActions restore={() => void openInCreate(work.id, "restore")} key={work.id} work={work} again={() => void openInCreate(work.id, "version")}
              retry={() => void openInCreate(work.id, recallFailure?.action ?? "version")}
              recallFault={recallFailure?.scope === recallScope ? recallFailure.fault : null} /> : null;
          }}
        />
      )}
    </div>
  );
}
