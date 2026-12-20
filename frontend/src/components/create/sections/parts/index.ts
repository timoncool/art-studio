import type { ModelCard, Recipe } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { isNotInstalled } from "../../modelDownload";
import { engineBytes, engineNeed, familyOf, requiredCount, stopsOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { openSection, touchSections, type Problem, type Section, type Words } from "../../sections";
import Body from "./Body";

useFamilies.subscribe((state, before) => {
  if (state.overview !== before.overview) touchSections();
});

/** /models decides whether a model can run: a part is named here only while that card says "not installed", never from the catalogue alone. */
function problems(model: ModelCard | undefined): Problem[] {
  if (!model || model.place !== "local" || !isNotInstalled(model)) return [];
  if (model.model_parts) {
    return model.model_parts.missing
      .filter((part) => part.requirement !== "optional" || part.reason === "saved_choice_unavailable")
      .map((part) => ({
        id: "parts." + part.slot,
        blocks: true,
        words: { key: `create.parts.diagnosisReason.${part.reason}`, values: { name: part.label } },
        fix: { words: { key: "create.layer.parts" }, run: () => openSection("parts") },
      }));
  }
  const { overview, cards, components } = useFamilies.getState();
  const family = familyOf(overview, model.family);
  if (!overview || !family) return [];
  return stopsOf(family).map((stop) => {
    const problem: Problem = { id: "parts." + stop.slot, blocks: true, words: { key: "create.parts.problem", values: { text: stop.text } } };
    const occupied = family.files.some((file) => file.slot === stop.slot && file.presence === "unrecognised");
    if (occupied && stop.ids.length === 0) return problem;
    const bytes = stop.ids.length === 0
      ? family.missing_bytes + engineBytes(engineNeed(family, cards, components))
      : family.missing.filter((file) => stop.ids.includes(file.id)).reduce((n, file) => n + file.bytes, 0);
    return {
      ...problem,
      fix: {
        words: { key: "create.parts.fix", values: { size: fmtBytes(bytes) } },
        run: () => useFamilies.getState().askFamily(family.id, stop.ids.length === 0 ? undefined : stop.ids, true),
      },
    };
  });
}

export const section: Section = {
  id: "parts",
  order: 25,
  contribute: (recipe: Recipe) => recipe,
  summary: (model): Words | null => {
    if (model?.model_parts && model.place === "local") {
      const { missing } = model.model_parts;
      if (!missing.length) return null;
      return missing.some((part) => part.requirement !== "optional" || part.reason === "saved_choice_unavailable")
        ? { key: "create.parts.diagnosisSummary" } : { key: "create.parts.diagnosisOptional" };
    }
    const family = familyOf(useFamilies.getState().overview, model?.family);
    if (!family) return null;
    if (family.files_total === 0) return null;
    const { done, total, complete } = requiredCount(family);
    if (!total) return null;
    if (complete) return { key: "create.parts.summaryDone", values: { count: total } };
    return { key: "create.parts.summaryMissing", values: { done, count: total } };
  },
  changed: () => false,
  problems,
  recall: () => {},
  Body,
};
