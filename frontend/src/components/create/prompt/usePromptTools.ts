import { useEffect } from "react";
import type { ModelCard } from "../../../lib/art";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { useCreate } from "../createStore";
import { useStyle } from "../sections/style/store";
import { avoidState } from "./avoid";
import { useVariants } from "./variantsStore";
import { useWildcards } from "./wildcards";

const RENDER_POLL_MS = 2500;

/** What keeps the prompt's tools current while the prompt is on screen: the lists of styles and wildcards, the count of variants, the pictures being made for styles. */
export function usePromptTools(model: ModelCard | undefined, mode: boolean, value: string): void {
  const chosen = useStyle((s) => s.chosen);
  const rendering = useStyle((s) => s.list.some((style) => style.preview_job !== undefined));
  const negative = useCreate((s) => s.negative);
  const usable = avoidState(model).usable;
  const modelId = model?.id;
  useEffect(() => {
    void useStyle.getState().load();
    void useWildcards.getState().load();
  }, []);
  useChanged(PROMPTS_CHANGED, (notice) => {
    if (notice.changed === "styles") void useStyle.getState().load();
    else void useWildcards.getState().load();
    // a refusal of the prompt may name a list or a style that has just been made or fixed; a preview never changes a text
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
}
