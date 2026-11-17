import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import type { FamilyView } from "../../lib/families";
import { OWN_SETTINGS, usableCard } from "./familiesLogic";
import { useFamilies } from "./familiesStore";

/** Puts the family's installed model with its own steps, guidance and sampler into the Create form and shows it; false when no model of the family can run. */
export function applySettings(family: FamilyView): boolean {
  const card = usableCard(family, useFamilies.getState().cards);
  if (!card) return false;
  const create = useCreate.getState();
  create.set({ modelId: card.id });
  create.setForm({ ...OWN_SETTINGS });
  useStore.getState().setSection("create");
  return true;
}
