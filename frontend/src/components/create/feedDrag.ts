import type { DragEvent } from "react";
import { pageZoom } from "../../lib/uiScale";
import { WORK_DRAG } from "./feedLogic";
import { useFeed } from "./feedStore";

/** Opens the picture menu of a work at the pointer in place of the browser's menu; a picture not finished leaves the browser's own. */
export function contextOf(event: Pick<MouseEvent, "preventDefault" | "clientX" | "clientY">, work: string | null): void {
  if (!work) return;
  event.preventDefault();
  useFeed.getState().openContext(work, event.clientX / pageZoom(), event.clientY / pageZoom());
}

/** Starts dragging a work: the data is its id under the type a slot of the form reads. */
export function dragWork(event: DragEvent, work: string): void {
  event.dataTransfer.setData(WORK_DRAG, work);
  event.dataTransfer.effectAllowed = "copy";
}
