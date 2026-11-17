import type { ModelCard, Recipe } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { consentOfFamily, familyOf, stopsOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { touchSections, type Problem, type Section, type Words } from "../../sections";
import Body from "./Body";

useFamilies.subscribe((state, before) => {
  if (state.overview !== before.overview) touchSections();
});

function problems(model: ModelCard | undefined): Problem[] {
  const { overview, quants } = useFamilies.getState();
  const family = model && !model.unavailable ? familyOf(overview, model.family) : null;
  if (!overview || !family) return [];
  return stopsOf(family).map((stop) => ({
    id: `parts.${stop.slot}`,
    blocks: true,
    words: { key: "create.parts.problem", values: { text: stop.text } },
    fix: stop.ids.length === 0 ? undefined : {
      words: { key: "create.parts.fix", values: { size: fmtBytes(family.missing.filter((file) => stop.ids.includes(file.id)).reduce((n, file) => n + file.bytes, 0)) } },
      run: () => useFamilies.getState().ask(consentOfFamily(overview, family, quants[family.id] ?? null, stop.ids)),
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
    if (family.complete) return { key: "create.parts.summaryDone", values: { total: family.files_total } };
    return { key: "create.parts.summaryMissing", values: { done: family.files_on_disk, total: family.files_total } };
  },
  changed: () => false,
  problems,
  recall: () => {},
  Body,
};
