import { loraSyntax } from "../../models/modelsLogic";
import { WEIGHT_MAX, WEIGHT_MIN } from "../sections/lora/logic";
import { isComment, tokenize } from "./syntax";

export type PromptReferenceScope = {
  documentId: string;
  revision: number;
  layers: readonly { id: string; name: string }[];
  loras: readonly { id: string; file: string; compatible: boolean }[];
};

type ReferenceKind = "layer" | "lora";
type Range = [from: number, to: number];

export type ReferenceDiagnostic = { range: Range } & (
  | { code: "missing" | "ambiguous" }
  | { code: "invalid"; reason: "syntax" | "incompatible" }
);

export type ReferenceSuggestion = { kind: ReferenceKind; label: string; insert: string };

type Target = { id: string; name: string; compatible: boolean };

const referencePattern = /<(layer|lora):("(?:[^"\\\r\n]|\\[^\r\n])*")?([^<>\r\n]*)(>?)/g;
const openTokenEnd = /,|\s+(?:#|\/\/)/;
const quotedName = /^"((?:[^"\\\r\n]|\\["\\])*)(")?$/;
const unquotedName = /^[^"\\<>:\r\n]*$/;
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function nameOf(raw: string, partial = false): string | null {
  if (!raw.startsWith('"')) return unquotedName.test(raw) ? (partial ? raw.trimStart() : raw.trim()) : null;
  const match = quotedName.exec(raw);
  return match && (partial || match[2]) ? match[1].replace(/\\(["\\])/g, "$1") : null;
}

function spellName(name: string): string {
  if (unquotedName.test(name) && name.trim() === name && !name.includes(",")) return name;
  return '"' + name.replace(/["\\]/g, "\\$&") + '"';
}

export function resolvePromptReferences(text: string, scope: PromptReferenceScope) {
  const targets: Record<ReferenceKind, Map<string, Target[]>> = { layer: new Map(), lora: new Map() };
  const entries: Record<ReferenceKind, Target[]> = {
    layer: scope.layers.map((layer) => ({ ...layer, compatible: true })),
    lora: scope.loras.map((asset) => ({ ...asset, name: loraSyntax(asset).slice("<lora:".length, -":1>".length) })),
  };
  for (const kind of ["layer", "lora"] as const) {
    for (const target of entries[kind]) {
      const same = targets[kind].get(target.name);
      if (same) same.push(target);
      else targets[kind].set(target.name, [target]);
    }
  }

  const spans = [...text.matchAll(referencePattern)].map((match) => {
    const kind: ReferenceKind = match[1] === "layer" ? "layer" : "lora";
    const closed = match[4] === ">";
    const nameFrom = match.index + kind.length + 2;
    const quoted = match[2] || "";
    const body = quoted + (closed ? match[3] : match[3].split(openTokenEnd, 1)[0].trimEnd());
    const range: Range = [match.index, nameFrom + body.length + Number(closed)];
    return { kind, closed, nameFrom, quoted, body, range };
  });
  // Keep offsets and comment boundaries while hiding prompt syntax inside reference names.
  let masked = "";
  let previousEnd = 0;
  for (const { range: [from, to] } of spans) {
    masked += text.slice(previousEnd, from) + "x".repeat(to - from);
    previousEnd = to;
  }
  const comments = tokenize(masked + text.slice(previousEnd)).filter((token) => token.kind === "comment");
  const references = spans.filter(({ range }) => !isComment(comments, range[0])).map(({ kind, closed, nameFrom, quoted, body, range }) => {
    const separator = kind === "lora" && (quoted !== "" || !body.startsWith('"')) ? body.indexOf(":", quoted.length) : -1;
    const rawName = separator < 0 ? body : body.slice(0, separator);
    const name = nameOf(rawName);
    const weightText = separator < 0 ? "" : body.slice(separator + 1);
    const weight = decimal.test(weightText) ? Number(weightText) : NaN;
    const validWeight = weight >= WEIGHT_MIN && weight <= WEIGHT_MAX;
    const same = name === null ? undefined : targets[kind].get(name);
    let diagnostic: ReferenceDiagnostic | null = null;
    let target: { id: string; weight: number | null } | null = null;
    if (!closed || !name?.trim() || (kind === "lora" && !validWeight)) diagnostic = { code: "invalid", reason: "syntax", range };
    else if (!same) diagnostic = { code: "missing", range };
    else if (same.length !== 1) diagnostic = { code: "ambiguous", range };
    else if (!same[0].compatible) diagnostic = { code: "invalid", reason: "incompatible", range };
    else target = { id: same[0].id, weight: kind === "lora" ? weight : null };
    return { kind, range, closed, nameFrom, rawName, weightText, validWeight, same, diagnostic, target };
  });

  return {
    documentId: scope.documentId,
    revision: scope.revision,
    references: references.map(({ kind, range, diagnostic, target }) => ({ kind, range, diagnostic, target })),
    completeAt(caret: number): { range: Range; options: ReferenceSuggestion[] } | null {
      const reference = references.find(({ range: [from, to], closed }) =>
        caret > from && (closed ? caret < to : caret <= to));
      if (!reference) return null;
      const { kind, range, nameFrom, rawName, same, closed, diagnostic, validWeight, weightText } = reference;
      const options: ReferenceSuggestion[] = [];
      const completion = { range, options };
      const query = caret >= nameFrom ? nameOf(rawName.slice(0, caret - nameFrom), true) : null;
      if (query === null || (same && (same.length !== 1 || !same[0].compatible))) return completion;
      if (closed && diagnostic && (kind === "lora" || diagnostic.code !== "missing")) return completion;
      if (weightText !== "" && !validWeight) return completion;
      const weight = validWeight ? weightText : "1";
      const needle = query.toLowerCase();
      for (const [name, matches] of targets[kind]) {
        if (matches.length !== 1 || !matches[0].compatible || !name.trim() || /[\r\n]/.test(name)) continue;
        if (!name.toLowerCase().startsWith(needle)) continue;
        const insert = kind === "layer" ? `<layer:${spellName(name)}>` : `<lora:${spellName(name)}:${weight}>`;
        options.push({ kind, label: insert, insert });
        if (options.length === 8) break;
      }
      return completion;
    },
  };
}
