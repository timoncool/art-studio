import { useCreate } from "../../createStore";
import { openSection } from "../../sections";
import type { What } from "./logic";
import { useGrid } from "./store";

/** Opens the panel on the Comparison section: every entry point leads there. */
export function showComparison(): void {
  useCreate.getState().set({ panelOpen: true });
  openSection("grid");
}

/**
 * Starts comparing from a control: an axis of that field with its value and the model's own already in, the
 * panel open on it and the focus there. A field that is already an axis gets the focus back.
 */
export function compare(what: What, field = "", values: unknown[] = []): void {
  const given = [...new Set(values.filter((value) => value !== null && value !== undefined && value !== "").map(String))];
  useGrid.getState().add(what, field, given);
  showComparison();
}

/** The key G: the section opens with the focus on its first axis. */
export function compareKey(): void {
  const first = useGrid.getState().drafts[0];
  if (first) useGrid.setState({ focus: first.id });
  showComparison();
}
