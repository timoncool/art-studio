import type { ModelCard, Recipe } from "../../lib/art";
import { modeOf, type SeedMode } from "./form/seed";

export const MAX_PICTURES = 64;

export function batchLimit(card: ModelCard | undefined, recipe: Recipe) {
  if (!card || card.place !== "local" || !card.caps.create || !card.caps.batch_size ||
      recipe.source || recipe.mask || recipe.references?.length || recipe.variants === "all" ||
      Number(recipe.raw?.hires_scale) > 1 ||
      (recipe.operation && recipe.operation !== "create")) return 1;
  const sampler = recipe.sampler || card.defaults.sampler;
  if (sampler && sampler !== "euler" && sampler !== "dpm++2m") return 1;
  const limit = card.caps.batch_size;
  return Number.isSafeInteger(limit) ? Math.min(MAX_PICTURES, Math.max(1, limit)) : 1;
}

/** A saved group must fit both the active engine and the whole series. */
export function fitsBatch(size: number, count: number, limit: number) {
  return Number.isSafeInteger(size) && size > 0 && size <= limit &&
    Number.isSafeInteger(count) && count > 0 && count * size <= MAX_PICTURES;
}

export type BatchChoice = number | "auto";
export const batchChoice = (recipe: Recipe): BatchChoice => recipe.auto_batch ? "auto" : recipe.batch_size ?? 1;

export function batchRecipe(recipe: Recipe, size: BatchChoice, mode: SeedMode, seed: string): Recipe {
  const count = recipe.count ?? 1;
  const chosen = modeOf(mode, seed);
  // Old presets walked backwards between launches but forwards inside one launch.
  const seed_mode = chosen === "down" ? "up" : chosen;
  if (size === "auto") return { ...recipe, auto_batch: true, batch_size: 1, count, seed_mode };
  if (size <= 1) return count > 1 ? { ...recipe, seed_mode } : recipe;
  const result = { ...recipe, batch_count: count, batch_size: size, seed_mode };
  delete result.count;
  return result;
}

/** Replays, grids and a loop iteration always request one picture, never a saved GPU group. */
export function singlePicture(recipe: Recipe): Recipe {
  const single = { ...recipe, count: 1 };
  delete single.auto_batch;
  delete single.batch_count;
  delete single.batch_size;
  delete single.seed_mode;
  return single;
}
