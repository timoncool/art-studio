import type { ModelCard, PromptStyle } from "../../../lib/art";
import { NO_SETTINGS, typedOf, type Kept } from "../form/settings";

export const avoidReasonKey = {
  noModel: "create.prompt.avoidNoModel",
  unused: "create.prompt.avoidUnused",
  cfgOne: "create.prompt.avoidCfgOne",
} as const;

export type AvoidState = { usable: true } | { usable: false; reason: keyof typeof avoidReasonKey };

export function guidanceOverride(model: ModelCard | undefined, typed: string, kept: Kept | undefined): number | undefined {
  if (model?.defaults.guidance == null) return undefined;
  const value = typedOf({ ...NO_SETTINGS, guidance: typed }, "guidance") ?? kept?.guidance;
  return typeof value === "number" ? value : undefined;
}

/** Style parameters fill missing recipe fields, with the last selected style winning. */
export function avoidState(model: ModelCard | undefined, override: number | undefined, chosen: string[] = [], styles: PromptStyle[] = []): AvoidState {
  if (!model) return { usable: false, reason: "noModel" };
  if (!model.caps.negative_prompt) return { usable: false, reason: "unused" };
  let guidance = model.defaults.guidance;
  if (override === undefined) {
    for (const id of chosen) {
      const value = styles.find((style) => style.id === id)?.params?.guidance;
      if (typeof value === "number") guidance = value;
    }
  }
  if ((override ?? guidance) === 1) return { usable: false, reason: "cfgOne" };
  return { usable: true };
}
