import { isComment, tokenize } from "./syntax";

/** A tag of a booru dictionary: its name as the dictionary writes it (words joined by `_`) and how often it is used. */
export type Tag = { name: string; count: number };

export type Word = { kind: "tag" | "wildcard"; from: number; query: string };
export type Suggestion = { kind: "tag" | "wildcard"; label: string; insert: string };

const MIN_TAG_CHARS = 2;
const LIMIT = 8;

/** The word under the caret that can be completed: a wildcard name after `__`, else a tag; nothing inside a comment. */
export function wordAt(text: string, caret: number): Word | null {
  if (isComment(tokenize(text.slice(0, caret)), caret)) return null;
  const head = text.slice(0, caret);
  const wildcard = /__([\p{L}\p{N}_\-/]*)$/u.exec(head);
  if (wildcard) return { kind: "wildcard", from: wildcard.index, query: wildcard[1] };
  const tag = /[A-Za-z0-9_'.\-()]+$/.exec(head);
  if (tag && tag[0].length >= MIN_TAG_CHARS) return { kind: "tag", from: tag.index, query: tag[0] };
  return null;
}

const spaced = (name: string) => name.replace(/_/g, " ");

/** Prefix matches first, the more used first, then the names that only contain the query. */
export function suggestTags(query: string, tags: Tag[], limit = LIMIT): Suggestion[] {
  const needle = query.toLowerCase();
  const prefix: Tag[] = [];
  const inside: Tag[] = [];
  for (const tag of tags) {
    const name = tag.name.toLowerCase();
    if (name.startsWith(needle)) prefix.push(tag);
    else if (name.includes(needle)) inside.push(tag);
  }
  const byUse = (a: Tag, b: Tag) => b.count - a.count || a.name.localeCompare(b.name);
  return [...prefix.sort(byUse), ...inside.sort(byUse)].slice(0, limit).map((tag) => ({ kind: "tag", label: spaced(tag.name), insert: spaced(tag.name) }));
}

export function suggestWildcards(query: string, names: string[], limit = LIMIT): Suggestion[] {
  const needle = query.toLowerCase();
  const found = names.filter((name) => name.toLowerCase().includes(needle));
  const starts = found.filter((name) => name.toLowerCase().startsWith(needle));
  return [...new Set([...starts, ...found])].slice(0, limit).map((name) => ({ kind: "wildcard", label: `__${name}__`, insert: `__${name}__` }));
}

export function suggest(word: Word, tags: Tag[], wildcards: string[]): Suggestion[] {
  return word.kind === "wildcard" ? suggestWildcards(word.query, wildcards) : suggestTags(word.query, tags);
}

/** The text with the word replaced by the suggestion; a tag gets the separator after it unless one follows already. */
export function accept(text: string, caret: number, word: Word, picked: Suggestion): { text: string; caret: number } {
  const tail = text.slice(caret);
  const gap = /^[ \t]*/.exec(tail)![0];
  const rest = tail.slice(gap.length);
  const separator = picked.kind !== "tag" || /^[,.\n]/.test(rest) ? "" : gap && rest ? "," : ", ";
  const head = text.slice(0, word.from) + picked.insert + separator;
  return { text: head + tail, caret: head.length };
}
