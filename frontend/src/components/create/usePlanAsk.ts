import { useEffect, useRef } from "react";
import { useCreate } from "./createStore";
import { useSections } from "./sections";

/** Asks the service for the plan of the form a moment after it last changed: a screen with the main button keeps its plan line current with this. */
export function usePlanAsk(): void {
  const loaded = useCreate((s) => s.loaded);
  const askPlan = useCreate((s) => s.askPlan);
  const sectionsRevision = useSections((s) => s.revision);
  const planKey = useCreate((s) => [s.modelId, s.prompt.trim(), s.aspect, s.exactSize ? `${s.exactSize.width}x${s.exactSize.height}` : "", s.count, s.steps, sectionsRevision].join("|"));
  const asked = useRef("");
  useEffect(() => {
    if (!loaded || asked.current === planKey) return;
    const timer = window.setTimeout(() => { asked.current = planKey; void askPlan(); }, 320);
    return () => window.clearTimeout(timer);
  }, [loaded, planKey, askPlan]);
}
