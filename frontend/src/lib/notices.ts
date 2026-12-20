import { useStore } from "../store";

/** Transient messages use the existing status line + journal, never a layout row.
 * Actionable errors and undo controls stay next to the action that needs them. */
export function notify(text: string, kind: "info" | "error" | "success" = "info") {
  useStore.getState().pushActivity(text, kind === "error" ? "error" : kind === "success" ? "done" : "work");
}
