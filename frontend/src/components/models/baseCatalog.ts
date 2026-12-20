import type { SetupStatus } from "../../lib/api";
import type { FamilyView, Overview, SetView, Variant } from "../../lib/families";

export type BaseGroup = { id: string; name: string; sets: SetView[]; versions: FamilyView[] };

// Sets are install plans, not exhaustive taxonomies. Keep the server's
// membership intact for consent, even when displaying sibling modifications.
const siblings = new Map([
  ["krea2-raw", "krea2-turbo"],
  ["flux3-klein-base", "flux3-klein"],
  ["ideogram4-6", "ideogram4"],
]);

export function baseGroups(overview: Overview): BaseGroup[] {
  const groups = new Map<string, BaseGroup>();
  const membership = new Map<string, string>();
  for (const set of overview.sets) {
    const id = siblings.get(set.id) ?? set.id;
    let group = groups.get(id);
    if (!group) {
      group = { id, name: set.name, sets: [], versions: [] };
      groups.set(id, group);
    }
    group.sets.push(set);
    for (const version of set.families) if (!membership.has(version)) membership.set(version, id);
  }
  for (const version of overview.families) {
    const id = membership.get(version.id) ?? siblings.get(version.id) ?? version.id;
    const group = groups.get(id);
    if (group) group.versions.push(version);
    else groups.set(id, { id, name: version.name, sets: [], versions: [version] });
  }
  const entries = [...groups.values()];
  for (const group of entries) {
    if (group.versions.length > 1) {
      if (group.id === "ideogram4") group.name = "Ideogram";
      if (group.id === "krea2-turbo") group.name = "Krea 2";
    }
    const members = group.sets.flatMap(set => set.families);
    const priority = (version: FamilyView) => {
      const index = members.indexOf(version.id);
      return index < 0 ? members.length : index;
    };
    group.versions.sort((a, b) => priority(a) - priority(b));
  }
  return entries.filter(group => group.versions.length > 0);
}

export function hasLocalWeights(family: FamilyView, status?: SetupStatus | null) {
  return family.complete || family.variants.some(variant => variant.installed || partialQuant(variant, status))
    || family.files.some(file => file.role === "diffusion" && file.presence !== "missing");
}

export function partialQuant(variant: Variant, status?: SetupStatus | null) {
  return !variant.installed && variant.files.some(file =>
    file.presence !== "missing" || status?.components.some(item => item.id === file.id && item.bytesOnDisk > 0)
      || status?.active?.parts.some(item => item.id === file.id && item.done > 0));
}

export function allVersionFiles(family: FamilyView) {
  const files = [...family.missing, ...family.files, ...(family.selection ?? []).flatMap(row => row.parts), ...family.variants.flatMap(v => v.files),
    ...family.slots.flatMap(slot => slot.choices), ...(family.optional_files ?? [])];
  return [...new Map(files.map(file => [file.id, file])).values()];
}
