import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { SAMPLERS, SCHEDULERS } from "../create/form/sampling";
import type { CataloguePreset, FamilyView } from "../../lib/families";
import { OWN_SETTINGS, usableCard } from "./familiesLogic";
import { useFamilies } from "./familiesStore";

export function supportsPreset(preset: CataloguePreset): boolean {
  return (preset.sampler == null || SAMPLERS.some((item) => item.name === preset.sampler))
    && (preset.scheduler == null || SCHEDULERS.some((item) => item.name === preset.scheduler));
}

export function applySettings(family: FamilyView, preset?: CataloguePreset): boolean {
  if (preset && !supportsPreset(preset)) return false;
  const card = usableCard(family, useFamilies.getState().cards);
  if (!card) return false;
  const create = useCreate.getState();
  create.set({ modelId: card.id });
  create.setForm(preset ? {
    steps: String(preset.steps ?? ""), guidance: String(preset.guidance ?? ""),
    sampler: preset.sampler ?? "", scheduler: preset.scheduler ?? "",
  } : { ...OWN_SETTINGS });
  useStore.getState().setSection("create");
  return true;
}
