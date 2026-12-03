import { art, type Size, type Work } from "../../lib/art";
import i18n from "../../lib/i18n";
import { isAdvancedUpscaleRecipe } from "../upscale/upscaleState";
import { useCreate } from "./createStore";
import { restoreStyleGuidanceWhenReady, useKept } from "./form/kept";
import { exactRecipe, repeatedSettings, withNewSeeds, type Variation } from "./launch";
import { recallSections } from "./sections";
import { useStyle } from "./sections/style/store";
import { shownOf } from "./taskViews";

const told = (problem: unknown) => useCreate.setState({ submitError: problem instanceof Error ? problem.message : String(problem) });

/** The finished picture on screen, with its size. */
export function shownWork(): { work: string; size: Size } | null {
  const { unit } = shownOf(useCreate.getState());
  return unit?.status === "done" && unit.work ? { work: unit.work, size: unit.size } : null;
}

const sizeOf = (work: string): Size | undefined =>
  useCreate.getState().tasks.flatMap((task) => task.units).find((unit) => unit.work === work)?.size;

/** "4 variants with other seeds": the picture's own recipe, four times, each with a new seed. */
export async function fourVariants(work: string, options: { ahead?: boolean } = {}): Promise<void> {
  await useCreate.getState().queue(async () => withNewSeeds(await art.work(work), 4), sizeOf(work), options);
}

/** "Repeat exactly": the picture again with its own settings and seed; the form stays as it is. */
export function repeatExactly(work: string, { ahead, upscale }: { ahead?: boolean; upscale?: Work } = {}): Promise<boolean> {
  const expected = upscale ? { width: upscale.width, height: upscale.height } : sizeOf(work);
  return useCreate.getState().queue(async () => {
    if (!work || work !== work.trim()) throw new Error(i18n.t("viewer.steps.cannotRepeat"));
    const saved = upscale ?? await art.work(work);
    if (isAdvancedUpscaleRecipe(saved.recipe)) {
      if (saved.id !== work) throw new Error(i18n.t("viewer.steps.cannotRepeat"));
      return { replayUpscaleWork: work };
    }
    if (upscale) throw new Error(i18n.t("viewer.steps.cannotRepeat"));
    const recipe = exactRecipe(saved);
    if (!recipe) throw new Error(i18n.t("viewer.steps.cannotRepeat"));
    return recipe;
  }, expected, { ahead });
}

/** "Repeat the settings": the picture's prompt, steps, seed and sections go to the form; its size and a model that is not installed do not. */
export async function repeatSettings(work: string): Promise<void> {
  try {
    const whole = await art.work(work);
    const form = useCreate.getState();
    const kept = useKept.getState().defaults;
    const { phase, list } = useStyle.getState();
    const { patch, missingModel } = repeatedSettings(whole, form.models, { kept, styles: phase === "ready" ? list : undefined });
    const model = form.models.find((card) => card.id === patch.modelId);
    if (model) restoreStyleGuidanceWhenReady(whole.recipe, model, patch.guidance);
    // the canvas stays as it is, whatever the picture's model takes
    form.moveTo({
      ...patch, exactSize: form.exactSize, budget: form.budget, mode: null, modePrompt: "", start: null, submitError: null,
      notice: missingModel ? { key: "create.launch.modelKept", values: { name: missingModel } } : null,
    }, true);
    recallSections(whole.recipe);
  } catch (problem) {
    told(problem);
  }
}

/** Opens the variations of the picture on screen with one kind chosen. */
export function openVariations(kind?: Variation): void {
  if (kind) useCreate.setState({ variation: kind });
  useCreate.getState().setMode("vary");
}

/** Makes a variation of the picture on screen at once. */
export async function varyNow(kind: Variation, options: { ahead?: boolean } = {}): Promise<void> {
  openVariations(kind);
  const state = useCreate.getState();
  const model = state.models.find((card) => card.id === state.modelId);
  // a redrawn variation the form's model cannot make stays open, so the main button names the reason
  if (state.mode !== "vary" || (kind !== "alike" && (!model || !!model.unavailable || !model.caps.refine))) return;
  await state.press(options);
}

/** Opens the refinement of the picture on screen. */
export function refineShown(): void {
  useCreate.setState({ start: null });
  useCreate.getState().setMode("refine");
}

/** Asks for a picture file and opens its refinement. */
export function pickStartFile(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) void useCreate.getState().startFrom(file);
  };
  input.click();
}
