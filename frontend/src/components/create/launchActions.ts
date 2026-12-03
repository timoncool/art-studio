import { art, type Size, type Work } from "../../lib/art";
import i18n from "../../lib/i18n";
import { isAdvancedUpscaleRecipe } from "../upscale/upscaleState";
import { useCreate } from "./createStore";
import { restoreStyleGuidanceWhenReady, useKept } from "./form/kept";
import { modelDefault } from "./form/settings";
import { accepts } from "./form/size";
import { exactRecipe, heldStrength, REFINE, refineRecipe, repeatedSettings, withNewSeeds, type Variation } from "./launch";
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

export async function refineHiRes(work: string): Promise<void> {
  await useCreate.getState().queue(async () => {
    const saved = await art.work(work);
    const model = useCreate.getState().models.find((card) => card.id === saved.recipe.model);
    if (!model || model.unavailable) throw new Error(i18n.t("canvasRegion.reason.modelUnavailable"));

    const scaleParam = model.params.find((param) => param.key === "hires_scale");
    const denoise = modelDefault(model, "raw.hires_denoise");
    const steps = modelDefault(model, "raw.hires_steps");
    const publishedScale = scaleParam?.default;
    // The manifest's neutral value leaves the second pass off for ordinary recipes.
    const scale = publishedScale === 1 ? 1.5 : publishedScale;
    if (!model.caps.refine || !scaleParam || typeof scale !== "number" || !Number.isFinite(scale) || scale <= 1 ||
      (scaleParam.min !== null && scale < scaleParam.min) || (scaleParam.max !== null && scale > scaleParam.max) ||
      typeof denoise !== "number" || !Number.isFinite(denoise) || typeof steps !== "number" || !Number.isInteger(steps)) {
      throw new Error(i18n.t("canvasRegion.reason.unsupported"));
    }

    const sourceSize = { width: saved.width, height: saved.height };
    const multiple = Math.max(1, model.size.multiple);
    const scaledSide = (side: number) => Math.max(1, Math.round(side * scale / multiple)) * multiple;
    const targetSize = { width: scaledSide(saved.width), height: scaledSide(saved.height) };
    for (const size of [sourceSize, targetSize]) {
      if (!accepts(model.size, size)) throw new Error(i18n.t("create.form.sizeRefused", { ...size, multiple }));
    }
    if (targetSize.width === sourceSize.width && targetSize.height === sourceSize.height) {
      throw new Error(i18n.t("canvasRegion.reason.unsupported"));
    }

    const base = { model: model.id, count: 1, raw: { hires_scale: scale, hires_denoise: denoise, hires_steps: steps } };
    const strength = heldStrength(REFINE.initial, model) / 100;
    // Without an explicit canvas, ordinary Refine can shrink the source before sampling.
    return { ...refineRecipe(base, { work }, strength, saved.prompt), ...sourceSize };
  });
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
