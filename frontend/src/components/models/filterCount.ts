import type { Hide } from "./modelsLogic";

export const HIDES = ["installed", "early", "paid"] as const;

export function filterCount(hide: Hide, favouritesOnly: boolean, bannedCount: number): number {
  return Number(favouritesOnly) + HIDES.filter((what) => hide[what]).length + (hide.banned ? bannedCount : 0);
}
