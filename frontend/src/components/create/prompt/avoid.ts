import type { ModelCard } from "../../../lib/art";

export type AvoidState = { usable: true } | { usable: false; reason: "noModel" | "unused" };

/** Whether the chosen model takes a negative prompt; the service's capability is the truth, the window guesses nothing. */
export function avoidState(model: ModelCard | undefined): AvoidState {
  if (!model) return { usable: false, reason: "noModel" };
  return model.caps.negative_prompt ? { usable: true } : { usable: false, reason: "unused" };
}
