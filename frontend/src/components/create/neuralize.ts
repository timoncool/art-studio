import i18n from "../../lib/i18n";
import { canvasError } from "../canvas/canvasApi";
import { isCurrentContext } from "../canvas/contextLaunch";
import { useCanvas } from "../canvas/canvasStore";
import { formRecipe, useCreate } from "./createStore";
import { art } from "../../lib/art";
import { recoverSnapshot } from "../canvas/cutout/recoverSnapshot";
import { flushInlineText } from "../canvas/fabric/inlineText";
import { heldStrength, refineRecipe } from "./launch";
import { stripComments } from "./prompt/syntax";
import { refineShown } from "./launchActions";

export function prepareRefinement(canvas: boolean, work: string | null) {
  const { active, tabs } = useCanvas.getState();
  if (!canvas) {
    refineShown();
    return;
  }
  if (!active || !work || tabs[active]?.doc.sourceWork !== work) {
    useCreate.setState({ submitError: canvasError("canvas_stale_action").message });
    return;
  }
  void neuralizeCanvas(active).catch((error: unknown) => {
    useCreate.setState({ submitError: error instanceof Error ? error.message : String(error) });
  });
}

/** Finish a live text object before snapshotting the visible layers, even on blur. */
async function withCanvas<T>(key: string, read: (png: Blob, validate: () => void) => Promise<T>) {
  const state = useCreate.getState();
  const initial = useCanvas.getState().tabs[key];
  if (!initial) throw canvasError("canvas_stale_action");
  await flushInlineText(key);
  const before = useCanvas.getState().tabs[key];
  if (before?.busy) throw new Error(i18n.t("batching.canvasBusy"));
  if (!before || before.incarnation !== initial.incarnation || !isCurrentContext(before)) throw canvasError("canvas_stale_action");
  const validate = () => {
    const current = useCreate.getState();
    if (!isCurrentContext(before) || current.mode !== state.mode || current.modelId !== state.modelId ||
        current.prompt !== state.prompt || current.activeTask !== state.activeTask || current.activeUnit !== state.activeUnit) {
      throw canvasError("canvas_stale_action");
    }
  };
  if (!(await useCanvas.getState().flush(key))) throw canvasError("canvas_unsaved");
  validate();
  const png = await useCanvas.getState().compositePixels(key);
  validate();
  const snapshot = before.recoverCutout === false ? png : await recoverSnapshot(png, before, validate);
  validate();
  return read(snapshot, validate);
}

/** Prepare an editable source for the existing keyboard/menu command. */
export async function neuralizeCanvas(tabKey: string) {
  const state = useCreate.getState();
  if (state.preparingCanvas || state.submitting) return;
  useCreate.setState({ preparingCanvas: true, launchReceipt: null, submitError: null });
  try {
    await withCanvas(tabKey, state.startFrom);
  } finally {
    useCreate.setState({ preparingCanvas: false });
  }
}

/** The panel shows exactly the PNG it will send. A stale work is never a text-only request. */
export async function captureCanvas(key: string, work: string) {
  if (useCanvas.getState().tabs[key]?.doc.sourceWork !== work) throw canvasError("canvas_stale_action");
  return withCanvas(key, async (png, validate) => {
    const { width, height } = useCanvas.getState().tabs[key].doc;
    return { png, validate, size: { width, height } };
  });
}

export type CanvasSnapshot = Awaited<ReturnType<typeof captureCanvas>>;

export async function transformCanvas(source: CanvasSnapshot, prompt: string, passes: number, percent: number, ahead = false) {
  const state = useCreate.getState();
  const model = state.models.find(card => card.id === state.modelId);
  const words = stripComments(prompt).trim();
  if (!model?.caps.refine || !words || state.mode) throw canvasError("canvas_stale_action");
  source.validate();
  const base = formRecipe({ ...state, mode: "refine", prompt: words }, model);
  const strength = heldStrength(percent, model) / 100;
  return state.queue(async () => {
    const kept = await art.addInput(source.png);
    source.validate();
    const recipe = refineRecipe(base, { input: kept.id }, strength, base.prompt ?? words);
    return passes > 1 ? { ...recipe, count: 1, loopback_count: passes } : recipe;
  }, source.size, { ahead });
}
