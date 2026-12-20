import type { FamilyView } from "../../lib/families";
import type { BaseGroup } from "./baseCatalog";

export function groupEdition(group: Pick<BaseGroup, "id" | "versions">) {
  return (group.versions.find(v => v.id === group.id) ?? group.versions[0])?.edition;
}

export function publicationDate(stamp: string, locale: string) {
  if (!Number.isFinite(Date.parse(stamp))) return "";
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(stamp));
}

export function newestFirst(a: BaseGroup, b: BaseGroup) {
  return (groupEdition(b)?.published ?? "").localeCompare(groupEdition(a)?.published ?? "");
}

export function editionKeywords(family: Pick<FamilyView, "edition">) {
  const info = family.edition;
  return info ? [info.repo, info.published, info.billions + "B", ...info.weights.map(w => w.label),
    ...info.featured.map(f => f.name)].join(" ") : "";
}
