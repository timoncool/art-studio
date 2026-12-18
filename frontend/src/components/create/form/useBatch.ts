import { batchLimit, fitsBatch, MAX_PICTURES } from "../batch";
import { stripComments } from "../prompt/syntax";
import { launchPlanOf, useVariants } from "../prompt/variantsStore";
import { useCreate } from "../createStore";
import { contributed, useSections } from "../sections";
import { useGrid } from "../sections/grid/store";
import { useKept } from "./kept";
import { useSettings } from "./hooks";
import { settingsPart } from "./settings";

export function useBatch() {
  const model = useCreate(s => s.models.find(card => card.id === s.modelId));
  const variants = useVariants(s => launchPlanOf(s)?.pictures);
  const mode = useCreate(s => s.mode);
  const count = useCreate(s => s.count);
  const requested = useCreate(s => s.batchSize);
  const grid = useGrid(s => s.on);
  const settings = useSettings();
  const kept = useKept(s => model && s.defaults[model.id]);
  const limit = useSections(() => {
    if (!model || (model.caps.batch_size ?? 1) <= 1 || grid || mode || variants) return 1;
    const recipe = contributed({ model: model.id, prompt: stripComments(useCreate.getState().prompt).trim(), ...settingsPart(settings, model, kept) }, model);
    return batchLimit(model, recipe);
  });
  const automatic = requested === "auto" && limit > 1;
  const size = requested !== "auto" && fitsBatch(requested, count, limit) ? requested : 1;
  return { size, count, automatic, total: (!mode && variants) || count * size, limit, maxCount: Math.floor(MAX_PICTURES / size) };
}
