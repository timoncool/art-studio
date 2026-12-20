import { canvasError } from "../canvas/canvasApi";
import { useCanvas } from "../canvas/canvasStore";
import { isCurrentContext } from "../canvas/contextLaunch";
import { flushInlineText } from "../canvas/fabric/inlineText";

/** Export visible pixels only. Never run refinement, inpainting or generation. */
export function canvasReader(work: string) {
  const { active, tabs } = useCanvas.getState();
  const initial = active ? tabs[active] : null;
  return async () => {
    if (!initial || initial.doc.sourceWork !== work || !isCurrentContext(initial)) throw canvasError("canvas_stale_action");
    await flushInlineText(initial.key);
    const tab = useCanvas.getState().tabs[initial.key];
    if (!tab || tab.incarnation !== initial.incarnation || !isCurrentContext(tab)) throw canvasError("canvas_stale_action");
    const png = await useCanvas.getState().compositePixels(tab.key);
    if (!isCurrentContext(tab)) throw canvasError("canvas_stale_action");
    return png;
  };
}
