import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard, Size } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { openSettings } from "../../lib/settingsNav";
import { heard } from "../../lib/keyStore";
import { mainLabel, sameAsTask, type MainLabel } from "./createLogic";
import { useCreate, type TaskView } from "./createStore";
import { useSize } from "./form/hooks";
import { blocking, launchProblems } from "./launch";
import { fourVariants, openVariations, pickStartFile, refineShown, repeatExactly, repeatSettings, shownWork, varyNow } from "./launchActions";
import { contributed, problemsOf, useSections, type Problem } from "./sections";
import { shownOf } from "./taskViews";
import { stripComments } from "./prompt/syntax";
import { runMemoryExit } from "./useMemoryExit";
import { useGrid } from "./sections/grid/store";
import { gridCellsNow } from "./sections/grid/fields";
import { compareKey } from "./sections/grid/entry";
import { JobCancelledError } from "../../lib/api";
import { activeContextTab, canvasContext, isCurrentContext, launchCanvasContext } from "../canvas/contextLaunch";
import { useCanvas, type CanvasTab } from "../canvas/canvasStore";
import { regionError } from "../canvas/region/regionApi";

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
function askToNotify() {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  Notification.requestPermission().catch((problem: unknown) => console.warn("[create] the notification permission was not asked:", problem));
}

export type Launch = {
  label: string;
  /** The button's name for a screen reader: the label and every reason it does not launch. */
  name: string;
  problems: Problem[];
  stops: Problem[];
  listOpen: boolean;
  closeList: () => void;
  go: (options?: { ahead?: boolean }) => void;
  context: boolean;
  contextError: string | null;
  cancelContext: (() => void) | null;
};

/** The main button's state: what it is called now, what stops it, and the press itself. */
export function useLaunch({ model, task, busy, focusPrompt, shake }: {
  model: ModelCard | undefined; task: TaskView | null; busy: boolean; focusPrompt: () => void; shake: () => void;
}): Launch {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const variation = useCreate((s) => s.variation);
  const prompt = stripComments(useCreate((s) => s.prompt));
  const modePrompt = stripComments(useCreate((s) => s.modePrompt));
  const size = useSize(model);
  const count = useCreate((s) => s.count);
  const plan = useCreate((s) => s.plan);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const submitting = useCreate((s) => s.submitting);
  const models = useCreate((s) => s.models);
  const hasPicture = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const pictureModel = useCreate((s) => shownOf(s).task?.model ?? null);
  const set = useCreate((s) => s.set);
  const press = useCreate((s) => s.press);
  useSections((s) => s.revision + s.shown);
  const [listOpen, setListOpen] = useState(false);
  const tab = useCanvas(activeContextTab);
  const words = prompt.trim();
  const context = canvasContext(tab, model, words);
  const onCanvas = context.kind !== "create";
  const [pending, setPending] = useState<{ tab: CanvasTab; controller: AbortController } | null>(null);
  const pendingRef = useRef(pending);
  const [failure, setFailure] = useState<{ tab: CanvasTab; error: string } | null>(null);
  const currentPending = pending && isCurrentContext(pending.tab) ? pending : null;
  useEffect(() => () => pendingRef.current?.controller.abort(), []);
  const contextReason = context.reason ?? (onCanvas && (tab?.busy || tab?.painting || tab?.transitioning || tab?.previews.size)
    ? "canvas.working" : null);
  const problems: Problem[] = onCanvas ? (contextReason ? [{
    id: contextReason === "canvasRegion.reason.needPrompt" ? "empty-prompt" : "canvas-context",
    blocks: true, words: { key: contextReason },
  }] : []) : launchProblems(
    {
      mode, variation, model, prompt, plan, sides, hasStart: !!start || hasPicture, sections: problemsOf(model),
      noWords: mode === "refine" && !!start && modePrompt.trim() === "" && prompt.trim() === "",
      picture: hasPicture && pictureModel ? { id: pictureModel, card: models.find((card) => card.id === pictureModel) } : null,
    },
    {
      openPanel: () => set({ panelOpen: true }), openModels: () => openSettings("models"), focusPrompt, pickStart: pickStartFile,
      useSize: (size) => atSize(size),
      retryPlan: () => { void useCreate.getState().askPlan({ keepRefusal: true }); },
      exit: (exit) => void runMemoryExit(exit), word: (words) => t(words.key, words.values ?? {}),
    },
  );
  const stops = blocking(problems);
  function atSize(size: Size) {
    useCreate.setState({ exactSize: size });
    // the refusal itself is still listed until the plan is asked again; any other reason keeps the launch stopped
    if (submitting || stops.some((problem) => problem.id !== "refused")) return;
    askToNotify();
    void press();
  }
  if (listOpen && stops.length === 0) setListOpen(false);
  const sent = model && prompt.trim() ? contributed({ model: model.id, prompt: prompt.trim() }, model).prompt ?? prompt : prompt;
  const gridOn = !onCanvas && !mode && useGrid.getState().on;
  const launching = useGrid((s) => s.launching);
  const cells = gridOn ? gridCellsNow(model) : null;
  const base = currentPending ? t("canvas.working")
    : context.kind !== "create" ? t(`canvasRegion.verb.${context.kind}`)
    : launching
    ? t("grid.launching")
    : gridOn
    ? t("grid.launch", { cells: cells ?? "…" })
    : t(LABEL_KEYS[mainLabel({ mode, busy, again: sameAsTask(task, { prompt: sent, model: model?.id ?? null, count, size }) })]);
  const label = stops.length ? t("create.launch.problems", { label: base, count: stops.length }) : base;
  const reasons = stops.map((problem) => t(problem.words.key, problem.words.values ?? {})).join("; ");
  const go = (options: { ahead?: boolean } = {}) => {
    const current = activeContextTab(useCanvas.getState());
    const live = useCreate.getState();
    const active = pendingRef.current;
    if (live.submitting || (active && isCurrentContext(active.tab))) return;
    if (current?.incarnation !== tab?.incarnation || current?.doc !== tab?.doc ||
      current?.selection !== tab?.selection || current?.generation !== tab?.generation ||
      live.mode !== mode || (model && live.modelId !== model.id)) return;
    if (stops.length) {
      setListOpen(true);
      if (stops.some((problem) => problem.id === "empty-prompt")) {
        shake();
        focusPrompt();
      }
      return;
    }
    if (onCanvas) {
      if (!current || !model || current.busy || current.previews.size || !isCurrentContext(current)) return;
      const controller = new AbortController();
      const run = { tab: current, controller };
      pendingRef.current = run;
      setPending(run);
      setFailure(null);
      const strength = Math.min(live.strength / 100, context.kind === "refine" ? model.caps.max_refine_strength ?? 1 : 1);
      void launchCanvasContext(current, model, { model: model.id, prompt: words, strength }, controller)
        .catch((error: unknown) => {
          if (isCurrentContext(current) && controller.signal.reason?.code !== "canvas_stale_action" &&
              error !== controller.signal.reason && !(error instanceof JobCancelledError)) {
            setFailure({ tab: current, error: regionError(error) });
          }
        }).finally(() => {
          if (pendingRef.current === run) {
            pendingRef.current = null;
            setPending(null);
          }
        });
      return;
    }
    askToNotify();
    void press(options);
  };
  return {
    label, name: reasons ? `${label}: ${reasons}` : label, problems, stops, listOpen: listOpen && stops.length > 0,
    closeList: () => setListOpen(false), go, context: onCanvas,
    contextError: onCanvas && failure && isCurrentContext(failure.tab) ? failure.error : null,
    cancelContext: currentPending ? () => currentPending.controller.abort() : null,
  };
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
    { id: "create-refine", label: t("create.launch.refine"), group, disabled: !has, run: refineShown },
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
