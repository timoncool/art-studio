import { canvasError } from "../canvas/canvasApi";
import { useCanvas } from "../canvas/canvasStore";
import { useCreate } from "./createStore";

/** Sends the edited canvas composite to img2img (refine) with the form's prompt and starts it at once. */
export async function neuralizeCanvas(tabKey: string): Promise<void> {
  if (!(await useCanvas.getState().flush(tabKey))) throw canvasError("canvas_unsaved");
  const png = await useCanvas.getState().compositePixels(tabKey);
  await useCreate.getState().startFrom(png);
  if (useCreate.getState().submitError) return;
  await useCreate.getState().press();
}
