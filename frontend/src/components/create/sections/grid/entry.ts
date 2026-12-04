import { useCreate } from "../../createStore";
import { openSection } from "../../sections";
import type { What } from "./logic";
import { EMPTY_FOCUS, useGrid } from "./store";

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
  const raw = what === "value" && field.startsWith("raw.");
  const given = [...new Set(values.filter((value) => value != null && (value !== "" || raw)).map(String))];
  useGrid.getState().add(what, field, given);
  showComparison();
}

/** Compares the weight of one LoRA of the stack, from 0 to 1 by a quarter to start with. */
export function compareLora(asset: string): void {
  const grid = useGrid.getState();
  const same = grid.drafts.find((draft) => draft.what === "lora_weight" && draft.asset === asset);
  if (same) useGrid.setState({ on: true, focus: same.id });
  else {
    grid.add("lora_weight", `lora:${asset}`);
    const made = useGrid.getState().drafts.at(-1);
    if (made?.what === "lora_weight" && !made.asset) grid.update(made.id, { field: "", asset, how: "range", range: { from: "0", to: "1", step: "0.25" } });
  }
  showComparison();
}

/** The key G: the section opens with the focus on its first axis. */
export function compareKey(): void {
  const first = useGrid.getState().drafts[0];
  useGrid.setState({ focus: first ? first.id : EMPTY_FOCUS });
  showComparison();
}
