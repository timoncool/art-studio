import { useEffect } from "react";
import type { ModelCard } from "../../../lib/art";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { formRecipe, useCreate } from "../createStore";
import { useKept } from "../form/kept";
import { useSections } from "../sections";
import { useStyle } from "../sections/style/store";
import { avoidState, guidanceOverride, type AvoidState } from "./avoid";
import { useVariants } from "./variantsStore";
import { useWildcardNames, type WildcardNames } from "./wildcardNames";

const RENDER_POLL_MS = 2500;

/** The preview and length sample use the generation recipe, including the reference aliases, styles and enabled LoRAs. */
export function useEffectivePromptRequest(model: ModelCard | undefined, prompt: string, sampleSeed?: number): string {
  useSections((s) => s.revision);
  const chosen = useStyle((s) => s.chosen);
  useKept((s) => model && s.defaults[model.id]);
  return useCreate((state) => {
    if (!model) return JSON.stringify({ prompt, styles: chosen, seed: sampleSeed ?? 0 });
    const recipe = formRecipe({ ...state, prompt }, model);
    return JSON.stringify({
      prompt: recipe.prompt,
      negative: recipe.negative,
      styles: recipe.styles,
      model: recipe.model,
      guidance: recipe.guidance,
      seed: sampleSeed ?? recipe.seed ?? 0,
    });
  });
}

/** What keeps the prompt's tools current while the prompt is on screen: the lists of styles and wildcards, the count of variants, the pictures being made for styles; gives the names of the lists the field offers. */
export function usePromptTools(model: ModelCard | undefined, mode: boolean, value: string): { wildcards: WildcardNames; avoid: AvoidState; guidance: number | undefined } {
  const wildcards = useWildcardNames();
  const chosen = useStyle((s) => s.chosen);
  const styles = useStyle((s) => s.list);
  const rendering = styles.some((style) => style.preview_job !== undefined);
  const negative = useCreate((s) => s.negative);
  const typedGuidance = useCreate((s) => s.guidance);
  const kept = useKept((s) => model && s.defaults[model.id]);
  const guidance = guidanceOverride(model, typedGuidance, kept);
  const avoid = avoidState(model, guidance, chosen, styles);
  const usable = avoid.usable;
  const modelId = model?.id;
  useEffect(() => {
    void useStyle.getState().load();
  }, []);
  useChanged(PROMPTS_CHANGED, (notice) => {
    if (notice.changed !== "wildcards") void useStyle.getState().load();
    // a preview never changes a style's text
    if (!notice.preview) useVariants.getState().retry();
  });
  useEffect(() => {
    if (!rendering) return;
    const timer = window.setInterval(() => void useStyle.getState().load(), RENDER_POLL_MS);
    return () => window.clearInterval(timer);
  }, [rendering]);
  useEffect(() => {
    const typed = negative.trim();
    const blank = value.trim() === "" && chosen.length === 0;
    useVariants.getState().check(mode || blank ? null : { prompt: value, negative: usable && typed ? typed : undefined, styles: chosen, model: modelId, guidance });
  }, [mode, value, negative, usable, chosen, modelId, guidance]);
  return { wildcards, avoid, guidance };
}
