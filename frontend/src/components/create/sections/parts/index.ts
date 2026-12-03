import type { ModelCard, Recipe } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { isNotInstalled } from "../../modelDownload";
import { engineBytes, engineNeed, familyOf, stopsOf, wantedOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { openSection, touchSections, type Problem, type Section, type Words } from "../../sections";
import Body from "./Body";

useFamilies.subscribe((state, before) => {
  if (state.overview !== before.overview) touchSections();
});

function missingSelectedSlots(family: NonNullable<ReturnType<typeof familyOf>>, model: ModelCard | undefined) {
  const detail = model?.unavailable?.detail;
  if (model?.unavailable?.code !== "not_installed" || !detail) return [];
  const parts = new Set(detail.split(",").map((one) => one.trim()));
  return family.slots.filter(({ slot }) => parts.has(`part.${family.id}.${slot}`));
}

/** /models decides whether a model can run: a part is named here only while that card says "not installed", never from the catalogue alone. */
function problems(model: ModelCard | undefined): Problem[] {
  const { overview, cards, components } = useFamilies.getState();
  const family = model && model.place === "local" && isNotInstalled(model) ? familyOf(overview, model.family) : null;
  if (!overview || !family) return [];
  const selected = missingSelectedSlots(family, model);
  const unavailable: Problem[] = selected.map(({ slot }) => ({
    id: "parts." + slot,
    blocks: true,
    words: { key: "create.parts.choiceMissing" },
    fix: { words: { key: "create.layer.parts" }, run: () => openSection("parts") },
  }));
  return unavailable.concat(stopsOf(family).filter((stop) => !selected.some(({ slot }) => slot === stop.slot)).map((stop) => {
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
  }));
}

export const section: Section = {
  id: "parts",
  order: 25,
  contribute: (recipe: Recipe) => recipe,
  summary: (model): Words | null => {
    const family = familyOf(useFamilies.getState().overview, model?.family);
    if (!family) return null;
    if (missingSelectedSlots(family, model).length > 0) return { key: "create.parts.choiceMissingOption" };
    if (family.files_total === 0) return null;
    const wanted = wantedOf(family, null);
    if (wanted.complete && family.blocking.length === 0) return { key: "create.parts.summaryDone", values: { count: wanted.total } };
    const blocked = new Set(family.blocking.map((part) => part.slot));
    const unusable = wanted.files.filter((file) => file.presence === "unrecognised" && file.slot && blocked.has(file.slot)).length;
    return { key: "create.parts.summaryMissing", values: { done: wanted.done - unusable, count: wanted.total } };
  },
  changed: () => false,
  problems,
  recall: () => {},
  Body,
};
