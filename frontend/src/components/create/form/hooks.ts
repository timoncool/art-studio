import { useMemo } from "react";
import type { ModelCard, Size } from "../../../lib/art";
import { sizeNow } from "./size";
import { useCreate } from "../createStore";
import { setField } from "./actions";
import { useKept } from "./kept";
import { defaultOf, isChanged, modelDefault, valueOf, type FieldId, type Settings } from "./settings";

/** The settings of the form as one value that changes only when one of them does. */
export function useSettings(): Settings {
  const steps = useCreate((s) => s.steps);
  const guidance = useCreate((s) => s.guidance);
  const sampler = useCreate((s) => s.sampler);
  const scheduler = useCreate((s) => s.scheduler);
  const raw = useCreate((s) => s.raw);
  return useMemo(() => ({ steps, guidance, sampler, scheduler, raw }), [steps, guidance, sampler, scheduler, raw]);
}

/** A field's value, what it follows, and the way to type it: a value equal to what it follows is not kept as typed. */
export function useField(model: ModelCard, field: FieldId) {
  const settings = useSettings();
  const kept = useKept((s) => s.defaults[model.id]);
  const follows = defaultOf(model, kept, field);
  return {
    value: valueOf(settings, model, kept, field),
    follows,
    recommended: modelDefault(model, field),
    changed: isChanged(settings, model, kept, field),
    own: !!kept && field in kept,
    put: (value: unknown) => setField(field, value === follows ? undefined : value),
  };
}

/** The size the form asks for now, by the model's rule. */
export function useSize(model: ModelCard | undefined): Size | null {
  const aspect = useCreate((s) => s.aspect);
  const budget = useCreate((s) => s.budget);
  const exactSize = useCreate((s) => s.exactSize);
  return useMemo(() => (model ? sizeNow(model, { aspect, budget, exactSize }) : null), [model, aspect, budget, exactSize]);
}
