import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import type { FamilyView } from "../../lib/families";
import { OWN_SETTINGS, usableCard } from "./familiesLogic";
import { useFamilies } from "./familiesStore";

export function applySettings(family: FamilyView): boolean {
  const card = usableCard(family, useFamilies.getState().cards);
  if (!card) return false;
  const create = useCreate.getState();
  create.set({ modelId: card.id });
  create.setForm({ ...OWN_SETTINGS });
  useStore.getState().setSection("create");
  return true;
}
