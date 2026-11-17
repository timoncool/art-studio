import { useCallback } from "react";
import { SELECTION_CHANGED } from "../../lib/api";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { useCreate } from "./createStore";

/** Asks the plan again when a setting it is made against changes: the memory rules or a chosen quantization,
 * set in this window (Settings, the palette, a way out) or by an agent through MCP. */
export function useReplanOnSettings(): void {
  const replan = useCallback(() => {
    const state = useCreate.getState();
    if (state.loaded) void state.askPlan();
  }, []);
  useChanged(SELECTION_CHANGED, replan);
  useChanged(SETTINGS_CHANGED, replan);
}
