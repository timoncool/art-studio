import type { ModelCard, Recipe } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { isNotInstalled } from "../../modelDownload";
import { engineBytes, engineNeed, familyOf, stopsOf, wantedOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { touchSections, type Problem, type Section, type Words } from "../../sections";
import Body from "./Body";

useFamilies.subscribe((state, before) => {
  if (state.overview !== before.overview || state.quants !== before.quants) touchSections();
});

/** /models decides whether a model can run: a part is named here only while that card says "not installed", never from the catalogue alone. */
function problems(model: ModelCard | undefined): Problem[] {
  const { overview, cards, components } = useFamilies.getState();
  const family = model && model.place === "local" && isNotInstalled(model) ? familyOf(overview, model.family) : null;
  if (!overview || !family) return [];
  return stopsOf(family).map((stop) => ({
    id: `parts.${stop.slot}`,
    blocks: true,
    words: { key: "create.parts.problem", values: { text: stop.text } },
    fix: {
      words: { key: "create.parts.fix", values: { size: fmtBytes(stop.ids.length === 0 ? family.missing_bytes + engineBytes(engineNeed(family, cards, components)) : family.missing.filter((file) => stop.ids.includes(file.id)).reduce((n, file) => n + file.bytes, 0)) } },
      run: () => useFamilies.getState().askFamily(family.id, stop.ids.length === 0 ? undefined : stop.ids, true),
    },
  }));
}

export const section: Section = {
  id: "parts",
  order: 25,
  contribute: (recipe: Recipe) => recipe,
  summary: (model): Words | null => {
    const family = familyOf(useFamilies.getState().overview, model?.family);
    if (!family || family.files_total === 0) return null;
    const wanted = wantedOf(family, model ? useFamilies.getState().quants[model.family] ?? null : null);
    if (!wanted.exact) return { key: "create.parts.summaryChosen" };
    if (wanted.complete) return { key: "create.parts.summaryDone", values: { count: wanted.total } };
    return { key: "create.parts.summaryMissing", values: { done: wanted.done, count: wanted.total } };
  },
  changed: () => false,
  problems,
  recall: () => {},
  Body,
};
