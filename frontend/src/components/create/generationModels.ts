import { art, type ModelCard } from "../../lib/art";
import { getCoded } from "../../lib/api";
import { fetchCloudModels, sortCloudModels, type CloudForm } from "../../lib/cloudModels";
import { providerCard } from "./cloudChoices";

type Route = "cloud" | "local";
type Routes = { create: Route; edit: Route; upscale: Route };
export type Editor = { card: ModelCard; form: CloudForm };
const local: Routes = { create: "local", edit: "local", upscale: "local" };
export const schemas = new WeakMap<ModelCard[], Promise<CloudForm[]>>();

export function generationModels(cards: ModelCard[], routes: Routes, forms: CloudForm[]) {
  const models = routes.create === "local" ? cards.filter(card => card.place !== "cloud") : [];
  const create: CloudForm[] = [];
  const edit: CloudForm[] = [];
  const routesByFamily = new Map<string, ModelCard>();
  const usable = new Map(forms.filter(f => f.provider === "openrouter" && !f.display_only_reason && !f.restriction).map(f => [f.family, f]));
  for (const card of cards) {
    if (card.place !== "cloud" || card.unavailable) continue;
    const form = usable.get(card.family);
    if (!form || card.family !== "cloud:openrouter:" + form.model) continue;
    routesByFamily.set(form.family, providerCard(card, form));
    if (routes.create === "cloud" && card.caps.create && form.operations.includes("create")) create.push(form);
    if (routes.edit === "cloud" && card.caps.edit_by_words && form.operations.includes("edit")
      && form.fields.some(f => f.key === "input_references" && f.type === "media" && (f.max ?? 0) >= 1 && (f.min ?? 0) <= 1)) {
      edit.push(form);
    }
  }
  models.push(...sortCloudModels(create).map(form => routesByFamily.get(form.family)!));
  const cloudEditors = sortCloudModels(edit).map(form => ({ card: routesByFamily.get(form.family)!, form }));
  schemas.set(models, Promise.resolve(forms));
  return { models, cloudEditors, cloudCreate: routes.create === "cloud", cloudEdit: routes.edit === "cloud" };
}

// Read the local Studio cache only. The app may have no cloud credentials or an older server.
export async function readGenerationModels() {
  const [cards, policy] = await Promise.all([art.models(),
    getCoded<{ stages: Routes }>("/cloud/policy").catch(() => null)]);
  // A policy is required before exposing a cloud route. On old installations
  // with only local models /cloud/policy may not exist yet.
  const routes = policy?.stages ?? local;
  const forms = (routes.create === "cloud" || routes.edit === "cloud") && cards.some(card => card.place === "cloud")
    ? await fetchCloudModels().catch(() => [] as CloudForm[]) : [];
  return generationModels(cards, routes, forms);
}
