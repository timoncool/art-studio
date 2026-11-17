import type { Tag } from "./autocomplete";

/** Dictionaries are data files `src/data/tags/<name>.json`: an array of `[name, count]` pairs, names as the booru writes them. */
const FILES = import.meta.glob<[string, number][]>("../../../data/tags/*.json", { import: "default" });

let loaded: Promise<Tag[]> | null = null;

/** The installed tag dictionaries, read once on the first call; no file there means no tag suggestions. */
export function loadTags(): Promise<Tag[]> {
  loaded ??= Promise.all(Object.values(FILES).map((read) => read())).then((all) => all.flat().map(([name, count]) => ({ name, count })));
  return loaded;
}

export const hasTagFiles = (): boolean => Object.keys(FILES).length > 0;
