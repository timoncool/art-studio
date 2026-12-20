import type { ModelCard } from "../../lib/art";

// A card id selects the entire route. Family alone can include unrelated fine-tunes.
type Route = Pick<ModelCard, "id" | "name" | "engine" | "engine_name">;

// Form controls and history cells share an immutable /models snapshot. Index it
// once, not once per option or progress update.
type Index = { byId: Map<string, Route>; byName: Map<string, Route[]> };
const indexes = new WeakMap<readonly Route[], Index>();

function indexOf(models: readonly Route[]): Index {
  const cached = indexes.get(models);
  if (cached) return cached;
  const byId = new Map<string, Route>();
  const byName = new Map<string, Route[]>();
  for (const card of models) {
    byId.set(card.id, card);
    const group = byName.get(card.name);
    if (group) group.push(card);
    else byName.set(card.name, [card]);
  }
  const index = { byId, byName };
  indexes.set(models, index);
  return index;
}

export function engineLabel(card: Route, models: readonly Route[]): string {
  const label = card.engine_name || card.engine;
  const ambiguous = indexOf(models).byName.get(card.name)?.some(other => other.engine !== card.engine
    && (other.engine_name || other.engine) === label);
  return ambiguous ? card.engine : label;
}

export function modelLabel(card: Route, models: readonly Route[]): string {
  return indexOf(models).byName.get(card.name)?.some(other => other.engine !== card.engine)
    ? `${card.name} · ${engineLabel(card, models)}`
    : card.name;
}

/** /models resolves the selected quant, or the offered one for a missing card. */
export function modelQuant(card: ModelCard | undefined): string | undefined {
  return card?.place === "cloud" ? undefined : card?.model_parts?.quant.trim() || undefined;
}

export function modelChoiceLabel(card: ModelCard, models: readonly ModelCard[]): string {
  const label = modelLabel(card, models);
  if (card.place === "cloud" && label === card.name) return label + " · " + engineLabel(card, models);
  const quant = modelQuant(card);
  return quant ? `${label} · ${quant}` : label;
}

export function modelLabelById(models: readonly Route[], id: string): string {
  const card = indexOf(models).byId.get(id);
  return card ? modelLabel(card, models) : id;
}
