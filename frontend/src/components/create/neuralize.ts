import i18n from "../../lib/i18n";
import { canvasError } from "../canvas/canvasApi";
import { isCurrentContext } from "../canvas/contextLaunch";
import { useCanvas } from "../canvas/canvasStore";
import { useCreate } from "./createStore";

/** Sends the edited canvas composite to img2img (refine) with the form's prompt and starts it at once. */
export async function neuralizeCanvas(tabKey: string): Promise<void> {
  const state = useCreate.getState();
  if (state.preparingCanvas || state.submitting) return;
  if (useCanvas.getState().tabs[tabKey]?.busy) throw new Error(i18n.t("batching.canvasBusy"));
  // The canvas must be saved before press() takes the normal submission lock.
  useCreate.setState({ preparingCanvas: true, launchReceipt: null, submitError: null });
  try {
    if (!(await useCanvas.getState().flush(tabKey))) throw canvasError("canvas_unsaved");
    const tab = useCanvas.getState().tabs[tabKey];
    const png = await useCanvas.getState().compositePixels(tabKey);
    await useCreate.getState().startFrom(png, () => {
      const current = useCreate.getState();
      if (useCanvas.getState().tabs[tabKey]?.busy) throw new Error(i18n.t("batching.canvasBusy"));
      if (!tab || !isCurrentContext(tab) || current.mode !== state.mode || current.modelId !== state.modelId ||
          current.prompt !== state.prompt || current.activeTask !== state.activeTask || current.activeUnit !== state.activeUnit) {
        throw canvasError("canvas_stale_action");
      }
    });
  } finally {
    useCreate.setState({ preparingCanvas: false });
  }
  if (useCreate.getState().submitError) return;
  if (!(await useCreate.getState().press())) throw new Error(i18n.t("canvasRegion.reason.modelUnavailable"));
}
