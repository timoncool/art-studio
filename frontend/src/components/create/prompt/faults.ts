import type { ArtError, PromptStyle } from "../../../lib/art";
import { tokenize, type TokenKind } from "./syntax";

const SYNTAX = /[{}$\\]|__/;

/** Whether the service has anything to expand or check in the text: without syntax and without styles a prompt is one text. */
export const usesSyntax = (text: string, styles: readonly string[]): boolean => styles.length > 0 || SYNTAX.test(text);

/** Why a text could not be written: the service's code and words, and where in the typed text it went wrong when it says. */
export type Fault = { code: string; detail: string; position: number | null; line: number | null; column: number | null; field: "prompt" | "negative" | "style" };

export function faultOf(problem: unknown): Fault {
  if (problem instanceof Error && problem.name === "ArtError") {
    const refusal = problem as ArtError;
    const { position, line, column } = refusal.details;
    return { code: refusal.code, detail: refusal.message, position: position ?? null, line: line ?? null, column: column ?? null, field: "prompt" };
  }
  return { code: "failed", detail: problem instanceof Error ? problem.message : String(problem), position: null, line: null, column: null, field: "prompt" };
}

/** The same fault told to belong to a field other than the prompt: it has no place in the typed prompt. */
export const inField = (fault: Fault, field: Fault["field"]): Fault => (field === "prompt" ? fault : { ...fault, field, position: null, line: null, column: null });

/** A refusal of what was written, as against a failure to ask at all (no network, the program failing, an unknown model). */
export const refusesText = (fault: Fault): boolean => {
  const fix = fixOf(fault.code);
  return fix !== "other" && fix !== "model";
};

/** The UTF-16 index of a character counted the way the service counts, in code points. */
export function utf16At(text: string, offset: number): number {
  let index = 0;
  for (let seen = 0; seen < offset && index < text.length; seen += 1) index += (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
  return index;
}

/** The part of the text a fault marks: the character at its position, or the last one when the position is the end. */
export function errorRange(text: string, position: number | null): [number, number] | null {
  if (position === null || text === "") return null;
  const from = utf16At(text, position);
  if (from >= text.length) {
    const last = [...text].pop() ?? "";
    return [text.length - last.length, text.length];
  }
  return [from, from + ((text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1)];
}

export type Slice = { text: string; kind: TokenKind; marked: boolean };

/** The text in slices of one colour each, the marked range cut out of whatever slice holds it. */
export function slices(text: string, range: [number, number] | null): Slice[] {
  const out: Slice[] = [];
  for (const token of tokenize(text)) {
    const cuts = range ? [token.from, range[0], range[1], token.to].filter((cut) => cut >= token.from && cut <= token.to) : [token.from, token.to];
    const edges = [...new Set(cuts)].sort((a, b) => a - b);
    for (let at = 0; at < edges.length - 1; at += 1) {
      const [from, to] = [edges[at], edges[at + 1]];
      out.push({ text: text.slice(from, to), kind: token.kind, marked: range !== null && from >= range[0] && to <= range[1] });
    }
  }
  return out;
}

/** What the variants button shows: the number of texts the prompt makes, or nothing for one text. */
export function countBadge(total: number, capped: boolean, formatted: (value: number) => string = (value) => String(value)): string | null {
  if (total <= 1 && !capped) return null;
  return capped ? `${formatted(total)}+` : formatted(total);
}

/** A style's own words that stand whole in a final text, for the eye to mark. A style that has syntax of its own is not found by its letters and is left alone. */
export function styleWords(final: string, styles: Pick<PromptStyle, "prompt" | "negative">[], part: "prompt" | "negative"): [number, number][] {
  const found: [number, number][] = [];
  for (const style of styles) {
    const own = part === "prompt" ? style.prompt : style.negative ?? "";
    for (const piece of own.split("{prompt}")) {
      const words = piece.replace(/^[\s,]+|[\s,]+$/g, "");
      if (words === "" || SYNTAX.test(words) || /(^|\s)(#|\/\/)/.test(words)) continue;
      const from = final.indexOf(words);
      if (from >= 0) found.push([from, from + words.length]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/** A final text cut at the ranges the eye marks; overlapping ranges are merged first. */
export function marked(text: string, ranges: [number, number][]): { text: string; style: boolean }[] {
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  const parts: { text: string; style: boolean }[] = [];
  let at = 0;
  for (const [from, to] of merged) {
    if (from > at) parts.push({ text: text.slice(at, from), style: false });
    parts.push({ text: text.slice(from, to), style: true });
    at = to;
  }
  if (at < text.length) parts.push({ text: text.slice(at), style: false });
  return parts;
}

/** What the person can do about a refusal of the text, by its code; the words are the `prompts.fix.<this>` texts. */
export function fixOf(code: string): "syntax" | "wildcard" | "variable" | "style" | "size" | "model" | "other" {
  switch (code) {
    case "prompt_unclosed":
    case "prompt_unmatched_brace":
    case "prompt_bad_weight":
    case "prompt_bad_pick":
    case "prompt_bad_variable": return "syntax";
    case "wildcard_unknown":
    case "wildcard_syntax": return "wildcard";
    case "variable_unknown": return "variable";
    case "style_not_found":
    case "style_syntax":
    case "style_bad":
    case "style_name_taken":
    case "style_builtin":
    case "style_bad_param":
    case "style_loras_unsupported": return "style";
    case "prompt_too_deep":
    case "prompt_too_long": return "size";
    case "unknown_model": return "model";
    default: return "other";
  }
}
