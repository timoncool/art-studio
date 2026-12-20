import type { ModelCard } from "../../lib/art";
import type { CloudForm } from "../../lib/cloudModels";

type Stage = "create" | "edit";
const keyFor = (stage: Stage) => "art-studio:openrouter:preferred:" + stage;
const offers = new WeakSet<ModelCard>();
const seedable = new WeakSet<ModelCard>();
export const acceptsSeed = (model: ModelCard) => model.place !== "cloud" || seedable.has(model);

export function providerCard(card: ModelCard, form: CloudForm) {
  const named = { ...card, name: form.name || card.name };
  offers.add(named);
  if (form.fields.some(f => f.key === "seed" && f.type === "integer")) seedable.add(named);
  return named;
}

// Only the picker writes this preference, not a restore, auto-pick or recipe.
export function rememberCloudChoice(stage: Stage, id: string) {
  try {
    localStorage.setItem(keyFor(stage), id);
  } catch {
    // The current selection is still usable without local storage.
  }
}

export function preferredCloudChoice(stage: Stage, cards: readonly ModelCard[], previous?: string) {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(keyFor(stage));
  } catch {
    // Session state and the sorted catalogue still work.
  }
  const eligible = cards.filter(card => card.place === "cloud" && !card.unavailable && offers.has(card));
  return eligible.find(card => card.id === saved) ?? eligible.find(card => card.id === previous) ?? eligible[0];
}
