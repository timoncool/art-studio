import type { FamilyView } from "../../lib/families";
import editions from "./modelEditions.json";

// Repository publication, not the date of the latest quant. Parameter counts
// describe the generator only (total, not active, for MoE). The provider page
// is always read again before a download; these are hints, not install plans.
export type Edition = {
  published: string; billions: number; repo: string;
  weights: { label: string; files: string[]; bytes: number; repo?: string; gated?: boolean }[];
  featured: { name: string; downloads: number; likes: number; id: string; version?: string }[];
};
const index: Record<string, Edition> = editions;
export const editionOf = (id: string): Edition | undefined => Object.hasOwn(index, id) ? index[id] : undefined;

export function publicationDate(stamp: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(stamp));
}

export function newestFirst(a: { id: string }, b: { id: string }) {
  return (editionOf(b.id)?.published ?? "").localeCompare(editionOf(a.id)?.published ?? "");
}

export function editionKeywords(family: Pick<FamilyView, "id">) {
  const info = editionOf(family.id);
  return info ? [info.repo, info.published, info.billions + "B", ...info.weights.map(w => w.label),
    ...info.featured.map(f => f.name)].join(" ") : "";
}
