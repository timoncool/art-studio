import { editionKeywords } from "./editionIndex";
import type { FamilyView, SetView } from "../../lib/families";

type SearchSet = Pick<SetView, "id" | "name" | "role" | "category_labels">;

export function categoryLabel(set: SearchSet, language: string): string {
  const labels = set.category_labels;
  return labels?.[language] || labels?.[language.split("-")[0]] || labels?.en || set.role;
}

export function matchesCatalogue(set: SearchSet, families: FamilyView[], text: string, category: string): boolean {
  if (!text.trim()) return true;
  const words = [set.name, set.id, set.role, category, ...Object.values(set.category_labels ?? {})];
  for (const family of families) {
    words.push(editionKeywords(family), family.id, family.name, family.engine, ...(family.search_names ?? []), ...family.can);
    for (const preset of family.presets ?? []) {
      words.push(preset.name, preset.sampler ?? "", preset.scheduler ?? "");
    }
    for (const slot of family.slots) words.push(slot.label, slot.slot);
    for (const variant of family.variants) words.push(variant.quant, variant.format);
    for (const part of [...family.files, ...(family.optional_files ?? []), ...family.slots.flatMap((slot) => slot.choices),
      ...family.variants.flatMap((variant) => variant.files)]) {
      words.push(part.name, part.id, part.file, part.role, part.quant ?? "", part.slot ?? "");
    }
  }
  const full = words.join(" ").normalize("NFC").toLowerCase();
  return text.trim().normalize("NFC").toLowerCase().split(/\s+/).every((term) => full.includes(term));
}
