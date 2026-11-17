import type { Tag } from "./autocomplete";

/** Dictionaries are data files `src/data/tags/<name>.json`: an array of `[name, count]` pairs, names as the booru writes them. */
const FILES = import.meta.glob<string>("../../../data/tags/*.json", { query: "?url", import: "default", eager: true });

let loaded: Promise<Tag[]> | null = null;

/** The installed tag dictionaries, read once on the first call; no file there means no tag suggestions. */
export function loadTags(): Promise<Tag[]> {
  loaded ??= Promise.all(Object.values(FILES).map(readDictionary)).then((all) => all.flat().map(([name, count]) => ({ name, count })));
  return loaded;
}

async function readDictionary(url: string): Promise<[string, number][]> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: HTTP ${answer.status}`);
  return (await answer.json()) as [string, number][];
}
