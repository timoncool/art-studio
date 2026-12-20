import type { Mode } from "../../createLogic";
import type { Asset, ModelCard, Recipe, Size } from "../../../../lib/art";

function profile(family: string, component: string, steps: 2 | 3 | 4 | 8, bytes: number, sha256: string) {
  // Setup installs a component; the recipe must instead name the content-addressed asset.
  return { family, component, steps, bytes, sha256, asset: sha256.slice(0, 32) };
}

const profiles = [
  profile("p-h3-image", "image-lora-p-h3-pdmd-2step", 2, 1956194168, "5feaeef13df31f98f36364a95e7ce9e8ff0afd71570d1c53d7c3be599e3a0f22"),
  profile("qwen-image-21-uncensored", "image-lora-qwen21-omni-turbo-4step", 4, 671148320, "9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc"),
  profile("qwen-image-21-uncensored", "image-lora-qwen21-omni-turbo-8step", 8, 671148320, "77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43"),
  profile("krea2-turbo", "image-lora-krea2-turbo-3step", 3, 438141072, "3631128d2155baea39820be5b3c8d3713b1a4396ccacc2d11272d3c50c57b0c9"),
  profile("krea2-turbo", "image-lora-krea2-turbo-4step", 4, 438141176, "27a3d1644fa1a8c137b8549591e50acc4746f8e9bc736fccff80e506a8ee8ac7"),
  profile("moss-image-sft", "image-lora-moss-sft-3step", 3, 1189176752, "cde8e7e8cadab93c7081cca1892bc73aaced8bdb583c7dfb9903d2f4e66aa4b2"),
  profile("moss-image-sft", "image-lora-moss-sft-4step", 4, 1189176752, "154c7f1455c3bf9925945c2f1ea2e4f09d0d0c67256081384a094b2b585f913f"),
];

export type Profile = typeof profiles[number];
export type Speed = { model: string; profile: Profile };
export const speedOf = (id: string) => profiles.find((p) => p.asset === id);
export const profilesFor = (model?: ModelCard) =>
  model?.place === "local" && model.engine === "sdcpp" && model.caps.lora
    ? profiles.filter((p) => p.family === model.family) : [];
export const matchesProfile = (model: ModelCard | undefined, speed: Speed) =>
  model?.id === speed.model && profilesFor(model).some((p) => p.component === speed.profile.component);
export const installed = (p: Profile, assets: Asset[]) => assets.some((a) =>
  a.kind === "lora" && a.id === p.asset && a.family === p.family && a.bytes === p.bytes && a.sha256 === p.sha256);

export function restriction(family: string, size: Size, mode: Mode, grid: boolean) {
  if (grid || (mode && (family !== "qwen-image-21-uncensored" || mode === "upscale" || mode === "extend"))) return "lora.speed.createOnly";
  if (family === "moss-image-sft" && size.width * size.height > 1024 * 1024) return "lora.speed.size";
  return null;
}

export function recalledSpeed(recipe: Recipe): Speed | null {
  const refs = recipe.loras?.filter((ref) => speedOf(ref.asset));
  if (refs?.length !== 1 || refs[0].weight !== 1) return null;
  const p = speedOf(refs[0].asset);
  return p && recipe.steps === p.steps && recipe.guidance === 1 && recipe.sampler === "euler" && recipe.scheduler === "simple"
    ? { model: recipe.model, profile: p } : null;
}

/** Overlay only this launch. Turning the section off restores every original setting. */
export function withSpeed(recipe: Recipe, model: ModelCard, speed: Speed | null, assets: Asset[]): Recipe {
  if (recipe.operation && recipe.operation !== "create" && recipe.operation !== "edit" && recipe.operation !== "refine") return recipe;
  if (!speed || recipe.model !== speed.model || !matchesProfile(model, speed) ||
    !installed(speed.profile, assets) || recipe.loras?.some((l) => speedOf(l.asset)) ||
    restriction(model.family, { width: recipe.width ?? model.defaults.width, height: recipe.height ?? model.defaults.height },
      recipe.operation === "edit" || recipe.operation === "refine" ? "refine" : null, false)) return recipe;
  return { ...recipe, steps: speed.profile.steps, guidance: 1, sampler: "euler", scheduler: "simple",
    loras: [...(recipe.loras ?? []), { asset: speed.profile.asset, weight: 1 }] };
}
