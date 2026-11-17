export type TokenKind = "text" | "comment" | "choice" | "wildcard" | "variable";

/** A slice of the prompt text; the slices cover the whole text without gaps. `choice` is only the marks `{`, `|`, `}` of a group. */
export type Token = { kind: TokenKind; from: number; to: number };

const WILDCARD = /__[A-Za-z0-9][A-Za-z0-9_\-/.]*?__/y;
const VARIABLE = /\$\{[A-Za-z_]\w*(?::[^}\n]*)?\}/y;

/** `//` opens a comment at the start of a line or after a space (so `http://` stays text); `#` only when a space or the end of the line follows, so `#ff0000` stays text. */
function commentAt(text: string, at: number): boolean {
  const before = at === 0 ? "\n" : text[at - 1];
  if (before !== "\n" && before !== " " && before !== "\t") return false;
  if (text.startsWith("//", at)) return true;
  if (text[at] !== "#") return false;
  const after = text[at + 1];
  return after === undefined || after === " " || after === "\t" || after === "\n";
}

function commentEnd(text: string, from: number): number {
  const end = text.indexOf("\n", from);
  return end < 0 ? text.length : end;
}

/** The positions of the marks of every `{a|b}` group: its `{`, the `|` of its own level and its `}`. A brace without a `|` is plain text. */
function choiceMarks(text: string): Set<number> {
  const marks = new Set<number>();
  const open: { at: number; pipes: number[]; variable: boolean }[] = [];
  let at = 0;
  while (at < text.length) {
    if (commentAt(text, at)) {
      at = commentEnd(text, at);
      continue;
    }
    const char = text[at];
    if (char === "{") open.push({ at, pipes: [], variable: at > 0 && text[at - 1] === "$" });
    else if (char === "|" && open.length) open[open.length - 1].pipes.push(at);
    else if (char === "}" && open.length) {
      const group = open.pop()!;
      if (group.pipes.length && !group.variable) {
        marks.add(group.at);
        group.pipes.forEach((pipe) => marks.add(pipe));
        marks.add(at);
      }
    }
    at += 1;
  }
  return marks;
}

export function tokenize(text: string): Token[] {
  const marks = choiceMarks(text);
  const tokens: Token[] = [];
  const push = (kind: TokenKind, from: number, to: number) => {
    const last = tokens[tokens.length - 1];
    if (last && last.kind === kind && last.to === from && kind !== "choice") last.to = to;
    else tokens.push({ kind, from, to });
  };
  let at = 0;
  while (at < text.length) {
    if (commentAt(text, at)) {
      const end = commentEnd(text, at);
      push("comment", at, end);
      at = end;
      continue;
    }
    if (marks.has(at)) {
      push("choice", at, at + 1);
      at += 1;
      continue;
    }
    if (text.startsWith("__", at)) {
      WILDCARD.lastIndex = at;
      const found = WILDCARD.exec(text);
      if (found) {
        push("wildcard", at, at + found[0].length);
        at += found[0].length;
        continue;
      }
    }
    if (text.startsWith("${", at)) {
      VARIABLE.lastIndex = at;
      const found = VARIABLE.exec(text);
      if (found) {
        push("variable", at, at + found[0].length);
        at += found[0].length;
        continue;
      }
    }
    push("text", at, at + 1);
    at += 1;
  }
  return tokens;
}

export const isComment = (tokens: Token[], at: number): boolean => tokens.some((token) => token.kind === "comment" && at >= token.from && at <= token.to);

/** The prompt as the model gets it: comments cut out, and a line that held only a comment gone with its break. */
export function stripComments(text: string): string {
  const tokens = tokenize(text).filter((token) => token.kind === "comment");
  if (!tokens.length) return text;
  let out = text;
  for (const token of [...tokens].reverse()) {
    const lineStart = out.lastIndexOf("\n", token.from - 1) + 1;
    const head = out.slice(lineStart, token.from);
    if (head.trim() === "") {
      const next = out[token.to] === "\n" ? token.to + 1 : token.to;
      out = out.slice(0, lineStart) + out.slice(next);
    } else {
      out = out.slice(0, lineStart) + head.trimEnd() + out.slice(token.to);
    }
  }
  return out;
}
