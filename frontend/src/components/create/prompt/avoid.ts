import type { ModelCard } from "../../../lib/art";

export const avoidReasonKey = {
  noModel: "create.prompt.avoidNoModel",
  unused: "create.prompt.avoidUnused",
  cfgOne: "create.prompt.avoidCfgOne",
} as const;

export type AvoidState = { usable: true } | { usable: false; reason: keyof typeof avoidReasonKey };

export function avoidState(model: ModelCard | undefined, guidance: unknown): AvoidState {
  if (!model) return { usable: false, reason: "noModel" };
  if (!model.caps.negative_prompt) return { usable: false, reason: "unused" };
  if (model.defaults.guidance != null && guidance === 1) return { usable: false, reason: "cfgOne" };
  return { usable: true };
}
