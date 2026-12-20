import { art, type Recipe, type Size } from "../../lib/art";
import { isAdvancedUpscaleRecipe, restoreUpscaleRecipe } from "../upscale/upscaleState";
import { useCreate } from "./createStore";
import { readGenerationModels } from "./generationModels";
import { useFeed } from "./feedStore";
import { recordedRecipe } from "./form/settings";
import { formChanged } from "./form/localDraft";
import type { Words } from "./sections";
import { shownOf } from "./taskViews";
import { fitsBatch, MAX_PICTURES } from "./batch";
import { REFINE } from "./launch";
import { useGrid } from "./sections/grid/store";
import { bitmapOf } from "./sections/references/image";

async function sourceSize(source: NonNullable<Recipe["source"]>): Promise<Size | null> {
  if (source.input) {
    const image = await bitmapOf(art.inputUrl(source.input));
    const { width, height } = image;
    image.close();
    return { width, height };
  }
  if (!source.work || useFeed.getState().hidden.includes(source.work)) return null;
  const original = await art.work(source.work);
  if (original.id !== source.work || useFeed.getState().hidden.includes(source.work)) return null;
  return { width: original.width, height: original.height };
}

/** Opening a picture is a draft operation, never a launch. Resolve everything before changing fields. */
export async function restoreGalleryDraft(id: string, selected: () => boolean, series: Promise<void>) {
  let changed = false;
  const stop = useCreate.subscribe((state, before) => {
    if (!selected() || formChanged(state, before) || state.mode !== before.mode || state.modePrompt !== before.modePrompt) changed = true;
  });
  const current = () => !changed && selected();
  const fail = (key: Words["key"], model?: string, detail: string | null = null) => {
    if (current()) useFeed.setState({ notice: { words: { key, values: model ? { model } : undefined }, detail } });
  };
  try {
    const work = await art.work(id);
    if (!current()) return;
    let saved = recordedRecipe(work);
    // A canvas edit (e.g. region_edit) is a valid picture, not a Create
    // recipe. A plain click already selected it; leave the draft untouched.
    if (work.id !== id) return fail("create.feed.readFailed");
    if (!saved) return;
    const advanced = isAdvancedUpscaleRecipe(saved);
    const restore = restoreUpscaleRecipe(saved);
    if (advanced && !restore) return;
    const operation = restore ? "upscale" : saved.operation ?? work.operation;
    if (operation !== "create" && operation !== "refine" && operation !== "extend" && operation !== "upscale") return;
    if (operation === "extend" && !saved.extend) return;
    const model = restore ? restore.draft.model : saved.model;
    if (model && !useCreate.getState().models.length && !useCreate.getState().loaded) {
      const catalogue = await readGenerationModels();
      if (!current()) return;
      if (!useCreate.getState().models.length && !useCreate.getState().loaded) useCreate.setState(catalogue);
    }
    const card = useCreate.getState().models.find(m => m.id === model);
    if ((!card || card.unavailable) && (!restore || model)) return fail("queue.noModel", model || work.origin.model);
    if (card && ((operation === "extend" && card.caps.mask === "none") || (operation === "refine" && !card.caps.refine))) {
      return fail("queue.noMode", card.name);
    }

    // The server stores a single-picture recipe with each work. Only use the
    // task for grouping: its seed and expanded text may be for another member.
    if ((operation === "create" || operation === "refine" || operation === "extend") && work.task) {
      const local = shownOf(useCreate.getState()).task?.recipe;
      const task = local || saved.count || saved.batch_count ? null : await art.queueTask(work.task).catch(() => null);
      if (!current()) return;
      const group = local ?? task?.recipe;
      const recorded = Number(work.origin.settings?.batch_size);
      const size = saved.batch_size ?? group?.batch_size ?? task?.batch_size ?? (recorded || 1);
      let count = saved.batch_count ?? saved.count ?? group?.batch_count ?? group?.count ?? task?.batch_count ?? task?.count;
      if (!count && !group && !task) {
        await series;
        if (!current()) return;
        const members = shownOf(useCreate.getState()).task?.units.length ?? 1;
        count = Math.ceil(members / size);
      }
      const loops = group && "loopback_count" in group && typeof group.loopback_count === "number" ? group.loopback_count : 1;
      if (loops > 1) count = 1;
      if (!fitsBatch(size, count ?? 1, MAX_PICTURES)) return;
      saved = { ...saved, count: count ?? 1, batch_size: size, seed_mode: saved.seed_mode ?? group?.seed_mode,
        ...(loops > 1 ? { loopback_count: loops } : {}) };
    }

    let original = null;
    if (operation !== "create") {
      const source = restore ? { work: restore.workId } : saved.source;
      if (!source || (operation === "upscale" && !source.work)) return fail("queue.noSource");
      const size = await sourceSize(source).catch(() => null);
      if (!current()) return;
      if (!size || size.width <= 0 || size.height <= 0) return fail("queue.noSource");
      original = { result: id, source, size, sides: saved.extend };
    }

    const seed = work.origin.seed;
    if (operation !== "upscale" && !Number.isSafeInteger(seed)) return;
    stop();
    const form = useCreate.getState();
    useGrid.getState().setOn(false);
    if (!restore) {
      const multiple = (saved.batch_count ?? saved.count ?? 1) * (saved.batch_size ?? 1) > 1;
      const seed_mode = saved.seed_mode === "up" || (multiple && saved.seed_mode !== "locked") ? "up" : "locked";
      form.recallGallery({ ...saved, operation, prompt: saved.prompt ?? work.prompt,
        negative: saved.negative_template ?? saved.negative ?? "", seed, seed_mode,
        width: saved.width ?? work.width, height: saved.height ?? work.height });
    }
    const source = original?.source;
    const loops = "loopback_count" in saved && typeof saved.loopback_count === "number" ? saved.loopback_count : 1;
    useCreate.setState({
      mode: operation === "create" ? null : operation,
      modePrompt: operation === "create" || restore ? "" : useCreate.getState().prompt,
      gallerySource: original, upscaleRestore: restore, loopbackCount: loops,
      start: operation === "refine" && source?.input && original ? { input: source.input, size: original.size } : null,
      ...(operation === "refine" ? { strength: (source?.strength ?? REFINE.initial / 100) * 100 } : {}),
      ...(operation === "extend" && saved.extend ? { sides: saved.extend, extendContext: saved.extend_context ?? 384 } : {}),
      ...(operation === "upscale" ? { factor: saved.upscale?.factor === 4 ? 4 as const : 2 as const } : {}),
      submitError: null, submitRefusal: {}, submitRefusalModel: null,
    });
  } catch (error) {
    fail("create.feed.readFailed", undefined, error instanceof Error ? error.message : String(error));
  } finally {
    stop();
  }
}
