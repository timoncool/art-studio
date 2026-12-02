import { useEffect } from "react";
import type { ModelCard } from "../../../lib/art";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { useCreate } from "../createStore";
import { useKept } from "../form/kept";
import { NO_SETTINGS, valueOf } from "../form/settings";
import { useStyle } from "../sections/style/store";
import { avoidState, type AvoidState } from "./avoid";
import { useVariants } from "./variantsStore";
import { useWildcardNames, type WildcardNames } from "./wildcardNames";

const RENDER_POLL_MS = 2500;

/** What keeps the prompt's tools current while the prompt is on screen: the lists of styles and wildcards, the count of variants, the pictures being made for styles; gives the names of the lists the field offers. */
export function usePromptTools(model: ModelCard | undefined, mode: boolean, value: string): { wildcards: WildcardNames; avoid: AvoidState } {
  const wildcards = useWildcardNames();
  const chosen = useStyle((s) => s.chosen);
  const rendering = useStyle((s) => s.list.some((style) => style.preview_job !== undefined));
  const negative = useCreate((s) => s.negative);
  const guidance = useCreate((s) => s.guidance);
  const kept = useKept((s) => model && s.defaults[model.id]);
  const avoid = avoidState(model, model && valueOf({ ...NO_SETTINGS, guidance }, model, kept, "guidance"));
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
    useVariants.getState().check(mode || blank ? null : { prompt: value, negative: usable && typed ? typed : undefined, styles: chosen, model: modelId });
  }, [mode, value, negative, usable, chosen, modelId]);
  return { wildcards, avoid };
}
