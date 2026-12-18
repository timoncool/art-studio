import { useEffect, useRef } from "react";
import { useCreate } from "./createStore";
import { useSections } from "./sections";
import { useGrid } from "./sections/grid/store";

/** Asks the service for the plan of the form a moment after it last changed: a screen with the main button keeps its plan line current with this. */
export function usePlanAsk(): void {
  const loaded = useCreate((s) => s.loaded);
  const askPlan = useCreate((s) => s.askPlan);
  const sectionsRevision = useSections((s) => s.revision);
  const gridOn = useGrid((s) => s.on);
  const planKey = useCreate((s) => JSON.stringify([
    s.modelId, s.prompt.trim(), s.aspect, s.exactSize?.width, s.exactSize?.height, s.count, s.batchSize, s.sampler, s.steps, sectionsRevision,
    gridOn ? s.negative.trim() : "",
  ]));
  const asked = useRef("");
  const previousModel = useRef<string | null>(null);
  useEffect(() => useSections.subscribe((state, before) => {
    if (state.revision !== before.revision && useCreate.getState().plan.state !== "idle") {
      useCreate.setState({ plan: { state: "idle" } });
    }
  }), []);
  useEffect(() => {
    if (!loaded || asked.current === planKey) return;
    const timer = window.setTimeout(() => {
      asked.current = planKey;
      const model = useCreate.getState().modelId;
      const selection = !!previousModel.current && previousModel.current !== model;
      previousModel.current = model;
      void askPlan(selection ? { selection: true } : undefined);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [loaded, planKey, askPlan]);
}
