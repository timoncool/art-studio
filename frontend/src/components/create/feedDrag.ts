import type { DragEvent } from "react";
import { WORK_DRAG } from "./feedLogic";

/** Starts dragging a work: the data is its id under the type a slot of the form reads. */
export function dragWork(event: DragEvent, work: string): void {
  event.dataTransfer.setData(WORK_DRAG, work);
  event.dataTransfer.effectAllowed = "copy";
}
