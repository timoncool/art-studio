import type { TFunction } from "i18next";
import type { ModelCard } from "../../lib/art";
import { cloudPriceUsd, cloudRank, type CloudForm } from "../../lib/cloudModels";

type Stage = "create" | "edit";
const keyFor = (stage: Stage) => "art-studio:openrouter:preferred:" + stage;
const offers = new WeakMap<ModelCard, CloudForm>();

export function providerCard(card: ModelCard, form: CloudForm) {
  const named = { ...card, name: form.name || card.name };
  offers.set(named, form);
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
  const priced = eligible.filter(card => cloudPriceUsd(offers.get(card)!) != null);
  return eligible.find(card => card.id === saved) ?? priced.find(card => card.id === previous) ?? priced[0];
}

export function offerLabel(card: ModelCard, t: TFunction, language: string) {
  const form = offers.get(card);
  if (!form) return "";
  const amount = cloudPriceUsd(form);
  const rank = cloudRank(form);
  const price = amount == null ? t("create.cloudControls.unknown") : t("create.cloudControls.perImage", {
    price: new Intl.NumberFormat(language, { style: "currency", currency: "USD", maximumFractionDigits: 8 }).format(amount),
  });
  return rank ? "#" + rank + " · " + price : price;
}

export function rankingSource(cards: readonly ModelCard[]) {
  const ranked = cards.map(card => offers.get(card)).find(form => form && cloudRank(form) != null);
  return ranked ? ranked.rankings_as_of?.slice(0, 10) ?? "" : null;
}
