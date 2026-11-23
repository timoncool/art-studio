import type { MouseEvent } from "react";
import { create } from "zustand";
import { pageZoom } from "../../../../lib/uiScale";

/** One line of a field's context menu: its words and what it does. */
export type FieldItem = { label: string; run: () => void };

type State = { at: { x: number; y: number; items: FieldItem[] } | null; close: () => void };

export const useFieldMenu = create<State>((set) => ({ at: null, close: () => set({ at: null }) }));

/** Opens the context menu of a control of the form where the pointer is; the browser's own menu does not show. */
export function openFieldMenu(event: MouseEvent, items: FieldItem[]): void {
  if (items.length === 0) return;
  event.preventDefault();
  const zoom = pageZoom();
  useFieldMenu.setState({ at: { x: event.clientX / zoom, y: event.clientY / zoom, items } });
}
