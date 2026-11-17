import options from "../../../data/frame-options.json";
import { tokenize } from "./syntax";

export const GROUPS = ["camera", "lens", "focal", "aperture", "framing", "light", "film"] as const;
export type Group = (typeof GROUPS)[number];
/** The chosen option id of each group; null for a group left empty. */
export type Frame = Record<Group, string | null>;
/** `label` is set for names that read the same in every language; the others are worded by `create.frame.opt.<id>`. */
export type Option = { id: string; phrase: string; label?: string };

export const EMPTY_FRAME: Frame = { camera: null, lens: null, focal: null, aperture: null, framing: null, light: null, film: null };

export const optionsOf = (group: Group): Option[] => options[group];

type Found = { group: Group; id: string; from: number; to: number };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

const VOCABULARY = GROUPS.flatMap((group) => optionsOf(group).map((option) => ({ group, id: option.id, phrase: option.phrase })))
  .sort((a, b) => b.phrase.length - a.phrase.length)
  .map((entry) => ({ ...entry, pattern: new RegExp(`(?<![A-Za-z0-9/])${escape(entry.phrase)}(?![A-Za-z0-9])(?!\\.\\d)`, "gi") }));

/** Every option phrase written in the prompt outside comments; a longer phrase takes its words before a shorter one inside it can. */
function findPhrases(text: string): Found[] {
  let masked = text;
  for (const token of tokenize(text)) if (token.kind === "comment") masked = masked.slice(0, token.from) + " ".repeat(token.to - token.from) + masked.slice(token.to);
  const found: Found[] = [];
  const taken = (from: number, to: number) => found.some((one) => from < one.to && to > one.from);
  for (const entry of VOCABULARY) {
    for (const match of masked.matchAll(entry.pattern)) {
      const from = match.index;
      const to = from + match[0].length;
      if (!taken(from, to)) found.push({ group: entry.group, id: entry.id, from, to });
    }
  }
  return found.sort((a, b) => a.from - b.from);
}

/** The card as the text says it: the first phrase of each group, in reading order. */
export function readFrame(text: string): Frame {
  const frame: Frame = { ...EMPTY_FRAME };
  for (const one of findPhrases(text)) if (frame[one.group] === null) frame[one.group] = one.id;
  return frame;
}

export const isEmptyFrame = (frame: Frame): boolean => GROUPS.every((group) => frame[group] === null);

/** The text with every option phrase taken out, each with the comma that joined it to its neighbour. */
export function withoutFrame(text: string): string {
  let out = text;
  for (const one of [...findPhrases(text)].reverse()) out = cutPhrase(out, one.from, one.to);
  return out;
}

/** Takes a phrase out with the comma that joined it to its neighbour. */
function cutPhrase(text: string, start: number, end: number): string {
  let from = start;
  let to = end;
  const lead = /,[ \t]*$/.exec(text.slice(0, from));
  if (lead) from -= lead[0].length;
  else to += /^[ \t]*,[ \t]*/.exec(text.slice(to))?.[0].length ?? 0;
  return text.slice(0, from) + text.slice(to);
}

/** Adds a phrase as the last part of the prompt; a comment on the last line is not extended. */
function appendPhrase(text: string, phrase: string): string {
  const base = text.trimEnd();
  if (!base) return phrase;
  const last = tokenize(base).at(-1);
  if (last?.kind === "comment" && last.to === base.length) return `${base}\n${phrase}`;
  return /[.,]$/.test(base) ? `${base} ${phrase}` : `${base}, ${phrase}`;
}

export function composeFragment(frame: Frame): string {
  return GROUPS.flatMap((group) => optionsOf(group).filter((option) => option.id === frame[group]).map((option) => option.phrase)).join(", ");
}

/** The prompt after the card changed: a group's phrase is replaced where it stands, added at the end when new, cut with its comma when cleared; the rest of the text is untouched. */
export function applyFrame(text: string, frame: Frame): string {
  let out = text;
  for (const group of GROUPS) {
    const own = findPhrases(out).filter((one) => one.group === group);
    const wanted = optionsOf(group).find((option) => option.id === frame[group]);
    if (own.length && own[0].id === wanted?.id && own.length === 1) continue;
    if (!wanted) {
      for (const one of [...own].reverse()) out = cutPhrase(out, one.from, one.to);
    } else if (own.length) {
      for (const one of [...own].slice(1).reverse()) out = cutPhrase(out, one.from, one.to);
      out = out.slice(0, own[0].from) + wanted.phrase + out.slice(own[0].to);
    } else {
      out = appendPhrase(out, wanted.phrase);
    }
  }
  return out;
}
