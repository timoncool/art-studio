import { useStore } from "../../store";
import { useBatch } from "./form/useBatch";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard, Size } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { useAssets } from "../models/assetsStore";
import { RECOMMENDED, useModels } from "../models/modelsStore";
import { heard } from "../../lib/keyStore";
import { mainLabel, sameAsTask, type MainLabel } from "./createLogic";
import { basePlanForLaunch, currentGridPlan, extendControls, useCreate, type TaskView } from "./createStore";
import { useSize } from "./form/hooks";
import { blocking, launchProblems } from "./launch";
import { fourVariants, openVariations, pickStartFile, repeatExactly, repeatSettings, shownWork, varyNow } from "./launchActions";
import { contributed, problemsOf, SECTIONS, useSections, type Problem } from "./sections";
import { shownOf } from "./taskViews";
import { stripComments } from "./prompt/syntax";
import { runMemoryExit } from "./useMemoryExit";
import { useGrid } from "./sections/grid/store";
import { gridCellsNow } from "./sections/grid/fields";
import { compareKey } from "./sections/grid/entry";
import { useVariants } from "./prompt/variantsStore";
import { useCanvas } from "../canvas/canvasStore";
import { activeContextTab, canvasContext, isCurrentContext, launchCanvasContext } from "../canvas/contextLaunch";
import { regionError } from "../canvas/region/regionApi";
import { inpaintChoice, useRegion } from "../canvas/region/regionState";
import { hasInlineText, subscribeInlineText } from "../canvas/fabric/inlineText";
import { prepareRefinement } from "./neuralize";

const LABEL_KEYS = {
  go: "create.go", again: "create.again", enqueue: "create.enqueue", upscale: "create.upscale", extend: "create.extend",
  vary: "create.launch.vary", refine: "create.launch.refine",
} as const satisfies Record<MainLabel, string>;

/** The time now, read again every second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // a layout effect: the clock is set before the first paint of an activation, not a second after it
  useLayoutEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** The end of a task is told by a system notification only when the person let the window show them; asked once, at a launch. */
export function askToNotify() {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  Notification.requestPermission().catch((problem: unknown) => console.warn("[create] the notification permission was not asked:", problem));
}

export type Launch = {
  inpaintLabel?: string;
  promptOnly?: boolean;
  chooseRefine?: () => void;
  label: string;
  receipt?: { task: string | null } | null;
  /** The button's name for a screen reader: the label and every reason it does not launch. */
  name: string;
  problems: Problem[];
  stops: Problem[];
  listOpen: boolean;
  closeList: () => void;
  go: (options?: { ahead?: boolean }) => void;
};

/** Ordinary and canvas submissions share one sequence, advanced only by a launch event. */
function useLaunchAttempt() {
  const attempt = useRef(0);
  return () => {
    const ticket = ++attempt.current;
    return () => ticket === attempt.current;
  };
}

/** The main button's state: what it is called now, what stops it, and the press itself. */
export function useLaunch({ model, task, busy, focusPrompt, shake, canvas = false }: {
  model: ModelCard | undefined; task: TaskView | null; busy: boolean; focusPrompt: () => void; shake: () => void; canvas?: boolean;
}): Launch {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const upscaleRestore = useCreate((s) => s.upscaleRestore);
  const variation = useCreate((s) => s.variation);
  const prompt = stripComments(useCreate((s) => s.prompt));
  const modePrompt = stripComments(useCreate((s) => s.modePrompt));
  const size = useSize(model);
  const { total: count } = useBatch();
  const plan = useCreate(basePlanForLaunch);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const submitting = useCreate((s) => s.submitting || s.preparingCanvas);
  const models = useCreate((s) => s.models);
  const hasPicture = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const pictureModel = useCreate((s) => shownOf(s).task?.model ?? null);
  const set = useCreate((s) => s.set);
  const press = useCreate((s) => s.press);
  const gridOn = useGrid((s) => s.on) && !mode;
  useCreate((s) => gridOn ? currentGridPlan(s) : null);
  const allVariants = useVariants((s) => s.launch === "all");
  const tab = useCanvas((s) => canvas ? activeContextTab(s) : undefined);
  const contextual = !mode && !upscaleRestore && !start && !gridOn && !allVariants;
  const maskKey = contextual && tab?.selection ? JSON.stringify([tab.doc.pid, tab.doc.id, tab.doc.sourceWork]) : null;
  const mainModelId = useCreate(s => maskKey ? s.modelId : null);
  const region = useRegion(s => maskKey ? s.documents[maskKey] : undefined);
  const contextModel = maskKey ? inpaintChoice(region?.cards ?? models, mainModelId, region?.draft.model) : model;
  const context = canvasContext(contextual ? tab : undefined, contextModel, prompt);
  const inpaintLabel = maskKey && context.kind !== "create"
    ? contextModel?.name ?? t("canvasRegion.reason.chooseModel") : undefined;
  const inline = useSyncExternalStore(subscribeInlineText, () => !!tab && hasInlineText(tab.key));
  const promptOnly = !!(contextual && context.kind === "create" && tab?.doc.sourceWork && (tab.pixelGeneration > 0 || inline));
  useSections((s) => s.revision + s.shown);
  const [listOpen, setListOpen] = useState(false);
  const beginAttempt = useLaunchAttempt();
  const receipt = useCreate((s) => s.launchReceipt);
  async function send(options?: { ahead?: boolean }) {
    const isLatest = beginAttempt();
    try {
      await press(options);
    } catch (error) {
      if (isLatest()) useCreate.setState({ submitError: error instanceof Error ? error.message : String(error) });
    }
  }
  const ordinaryProblems = launchProblems(
    {
      mode, variation, model, prompt, plan: gridOn ? null : plan, sides, hasStart: !!start || hasPicture,
      sections: problemsOf(model, SECTIONS.filter((section) => gridOn || section.id !== "grid")),
      noWords: (mode === "refine" && !!start && modePrompt.trim() === "") && prompt.trim() === "",
      picture: hasPicture && pictureModel ? { id: pictureModel, card: models.find((card) => card.id === pictureModel) } : null,
    },
    {
      openPanel: () => set({ panelOpen: true }),
      openModels: () => {
        useModels.getState().close();
        useAssets.getState().open(null);
        useModels.getState().setTab(RECOMMENDED);
        useStore.getState().setSection("models");
      },
      focusPrompt, pickStart: pickStartFile,
      useSize: (size) => atSize(size),
      retryPlan: () => { void useCreate.getState().askPlan({ keepRefusal: true }); },
      exit: (exit) => void runMemoryExit(exit), word: (words) => t(words.key, words.values ?? {}),
    },
  );
  const contextReason = tab?.busy ? "batching.canvasBusy" : tab && context.kind !== "create" && !isCurrentContext(tab) ? "canvas.stale" : context.reason;
  const problems: Problem[] = context.kind === "create" ? ordinaryProblems
    : contextReason ? [{ id: "canvas-context", words: { key: contextReason }, blocks: true }] : [];
  const stops = blocking(problems);
  function atSize(size: Size) {
    useCreate.setState({ exactSize: size });
    // the refusal itself is still listed until the plan is asked again; any other reason keeps the launch stopped
    if (submitting || stops.some((problem) => problem.id !== "refused")) return;
    askToNotify();
    void send();
  }
  if (listOpen && stops.length === 0) setListOpen(false);
  const sent = model && prompt.trim() ? contributed({ model: model.id, prompt: prompt.trim() }, model).prompt ?? prompt : prompt;
  const launching = useGrid((s) => s.launching);
  const cells = gridOn ? gridCellsNow(model) : null;
  const base = launching
    ? t("grid.launching")
    : gridOn
    ? t("grid.launch", { cells: cells ?? "…" })
    : t(LABEL_KEYS[mainLabel({ mode, busy, again: sameAsTask(task, { prompt: sent, model: model?.id ?? null, count, size }) })]);
  const label = stops.length ? t("create.launch.problems", { label: base, count: stops.length }) : base;
  const reasons = stops.map((problem) => t(problem.words.key, problem.words.values ?? {})).join("; ");
  const go = (options: { ahead?: boolean } = {}) => {
    const state = useCreate.getState();
    if (state.submitting || state.preparingCanvas) return;
    useCreate.setState({ launchReceipt: null });
    // The upscale dialog submits its current draft, not the legacy Create recipe.
    if (canvas && (state.upscaleRestore || (state.mode === "upscale" && shownOf(state).unit?.work))) return;
    if (canvas && !state.mode && !state.start && !useGrid.getState().on && useVariants.getState().launch !== "all") {
      const active = activeContextTab(useCanvas.getState());
      const currentMask = active?.selection ? JSON.stringify([active.doc.pid, active.doc.id, active.doc.sourceWork]) : null;
      const latest = currentMask ? useRegion.getState().documents[currentMask] : undefined;
      const selectedModel = currentMask ? inpaintChoice(latest?.cards ?? state.models, state.modelId, latest?.draft.model)
        : state.models.find((card) => card.id === state.modelId);
      const words = stripComments(state.prompt).trim();
      const decision = canvasContext(active, selectedModel, words);
      if (context.kind !== "create" || decision.kind !== "create") {
        if (active?.busy) {
          setListOpen(true);
          return;
        }
        if (!tab || !isCurrentContext(tab) || maskKey !== currentMask || (currentMask && selectedModel?.id !== contextModel?.id)) {
          useCreate.setState({ submitError: t("canvas.stale") });
          return;
        }
        if (decision.reason || !selectedModel) {
          const reason = decision.reason ?? "canvasRegion.reason.chooseModel";
          if (contextReason !== reason) useCreate.setState({ submitError: t(reason) });
          setListOpen(true);
          return;
        }
        const maxStrength = decision.kind === "refine" ? selectedModel.caps.max_refine_strength ?? 1 : 1;
        askToNotify();
        useCreate.setState({ submitting: true, submitError: null });
        const isLatest = beginAttempt();
        let accepted = false;
        void launchCanvasContext(tab, selectedModel, {
          model: selectedModel.id, prompt: words, strength: Math.min(state.strength / 100, maxStrength),
          ...(decision.kind === "extend" ? { extendContext: state.extendContext, ...extendControls(state, selectedModel) } : {}),
        }, new AbortController(), () => {
          // Watching the submitted jobs must not hold the next POST open.
          accepted = true;
          useCreate.setState({ submitting: false });
          useCreate.getState().acknowledgeLaunch(null);
        }, options.ahead === true).catch((error: unknown) => {
          // A late watch error belongs to the previous job, not a later POST.
          if (accepted) {
            if (!isLatest() || useCreate.getState().submitting) {
              useStore.getState().pushActivity(regionError(error), "error");
            } else {
              useCreate.setState({ launchReceipt: null });
              useCreate.setState({ submitError: regionError(error) });
            }
          } else {
            useCreate.setState({ submitting: false, submitError: regionError(error) });
          }
        });
        return;
      }
    }
    const ordinaryStops = blocking(ordinaryProblems);
    if (ordinaryStops.length) {
      setListOpen(true);
      if (ordinaryStops.some((problem) => problem.id === "empty-prompt")) {
        shake();
        focusPrompt();
      }
      return;
    }
    askToNotify();
    void send(options);
  };
  const chooseRefine = () => prepareRefinement(canvas && !mode, shownOf(useCreate.getState()).unit?.work ?? null);
  return { label, inpaintLabel, promptOnly, chooseRefine, receipt, name: reasons ? `${label}: ${reasons}` : label, problems, stops, listOpen: listOpen && stops.length > 0, closeList: () => setListOpen(false), go };
}

const KINDS = { slight: "create.launch.variation.slight", strong: "create.launch.variation.strong", alike: "create.launch.variation.alike" } as const;

/** Every launch of the screen as a command of the palette. */
export function useLaunchCommands(launch: Launch) {
  const { t } = useTranslation();
  const has = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const group = t("create.launch.group");
  const onShown = (run: (work: string) => void) => () => { const shown = shownWork(); if (shown) run(shown.work); };
  useCommands("create-launch", [
    { id: "create-go", label: launch.label, group, run: () => launch.go() },
    { id: "create-first", label: t("create.launch.first"), group, run: () => launch.go({ ahead: true }) },
    { id: "create-vary", label: t("create.launch.vary"), group, disabled: !has, run: () => openVariations() },
    { id: "create-upscale", label: t("create.upscale"), group, disabled: !has, run: () => useCreate.getState().setMode("upscale") },
    ...(["slight", "strong", "alike"] as const).map((kind) => ({
      id: `create-vary-${kind}`, label: `${t("create.launch.vary")}: ${t(KINDS[kind])}`, group, disabled: !has, run: () => void varyNow(kind),
    })),
    { id: "create-four", label: t("create.launch.fourVariants"), group, disabled: !has, run: onShown((work) => void fourVariants(work)) },
    { id: "create-exact", label: t("create.launch.repeatExactly"), group, disabled: !has, run: onShown((work) => void repeatExactly(work)) },
    { id: "create-settings", label: t("create.launch.repeatSettings"), group, disabled: !has, run: onShown((work) => void repeatSettings(work)) },
    { id: "create-refine", label: t("create.launch.refine"), group, disabled: !has, run: launch.chooseRefine ?? (() => prepareRefinement(false, null)) },
    { id: "create-refine-file", label: t("create.launch.refineFile"), group, run: pickStartFile },
  ]);
}


/** V and U on the finished picture of the screen or of its viewer: the key opens the mode, the launch stays a press of the main button. */
export function useLaunchKeys() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const state = useCreate.getState();
      if (!state.viewing && heard(event, "create-compare") && document.querySelectorAll('[aria-modal="true"]').length === 0) {
        event.preventDefault();
        compareKey();
        return;
      }
      const key = heard(event, state.viewing ? "viewer-vary" : "create-vary") ? "vary" : heard(event, state.viewing ? "viewer-upscale" : "create-upscale") ? "upscale" : null;
      if (!key) return;
      // the viewer is itself a modal; anything modal above it, or above the screen, keeps its keys
      if (document.querySelectorAll('[aria-modal="true"]').length > (state.viewing ? 1 : 0)) return;
      if (state.viewing) {
        // the viewer's own upscale step names its refusal and stays open
        if (key === "upscale") return;
        const { task } = shownOf(state);
        const unit = task?.units.find((one) => one.work === state.viewing);
        if (!task || !unit) return;
        state.select(task.id, unit.index);
        state.set({ viewing: null });
      }
      if (!shownWork()) return;
      event.preventDefault();
      if (key === "vary") openVariations();
      else useCreate.getState().setMode("upscale");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
