export type TokenKind = "text" | "comment" | "choice" | "wildcard" | "variable" | "error";

/** A slice of the prompt text; the slices cover the whole text without gaps. `choice` is only the marks of a group (`{`, `|`, `}`, a weight `2::`, a pick `2$$`); `variable` the marks of `${name=` / `${name}` and the closing `}`; `error` a mark the service refuses. */
export type Token = { kind: TokenKind; from: number; to: number };

const ESCAPABLE = "{}|$#/_\\";
const RESERVED = new Set(["con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9"]);
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const SPACE = /^\s$/u;

type Context = "top" | "choice" | "define";

const isNameChar = (char: string) => LETTER_OR_DIGIT.test(char) || char === "-" || char === "_" || char === "/";

/** The name of a wildcard as the service accepts it: segments of letters, digits, `-` and `_` joined by `/`, none starting or ending with `_`, holding `__` or naming a device of Windows. */
export function validWildcardName(name: string): boolean {
  return name !== "" && name.split("/").every((segment) =>
    segment !== ""
    && [...segment].every((char) => LETTER_OR_DIGIT.test(char) || char === "-" || char === "_")
    && !segment.includes("__") && !segment.startsWith("_") && !segment.endsWith("_")
    && !RESERVED.has(segment.toLowerCase()));
}

/** The inside of `__name(...)__` as the service reads it: `name=value` pairs split at commas, names of letters, digits and `_` not starting with a digit. */
function validArguments(inside: string): boolean {
  return inside.split(",").filter((part) => part.trim() !== "").every((part) => {
    const eq = part.indexOf("=");
    if (eq < 0) return false;
    const name = part.slice(0, eq).trim();
    return name !== "" && !/^[0-9]/.test(name) && [...name].every((char) => LETTER_OR_DIGIT.test(char) || char === "_");
  });
}

/** Where the comment starting at `at` ends (the line break), if one starts there: `#` or `//` at the start of a line or after a space, so `http://` and `C#` are text. */
function commentEnd(text: string, at: number): number | null {
  const starts = text[at] === "#" || text.startsWith("//", at);
  if (!starts || (at > 0 && !SPACE.test(text[at - 1]))) return null;
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

/** Reads a prompt the way the service's parser does (`prompts/syntax.rs`), so a colour says what the service will do with the text. */
class Scanner {
  readonly out: Token[] = [];
  private at = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  run(): Token[] {
    this.sequence("top");
    return this.out;
  }

  private push(kind: TokenKind, from: number, to: number): number {
    const last = this.out[this.out.length - 1];
    if (kind === "text" && last?.kind === "text" && last.to === from) {
      last.to = to;
      return this.out.length - 1;
    }
    this.out.push({ kind, from, to });
    return this.out.length - 1;
  }

  /** Reads until the context ends: the end of the text, a `|` of a choice, or a `}`. */
  private sequence(context: Context): "end" | "bar" | "close" {
    const { text } = this;
    while (this.at < text.length) {
      const here = this.at;
      const comment = commentEnd(text, here);
      if (comment !== null) {
        this.push("comment", here, comment);
        this.at = comment;
        continue;
      }
      const char = text[here];
      if (char === "\\") {
        const next = text[here + 1];
        const size = next !== undefined && ESCAPABLE.includes(next) ? 2 : 1;
        this.push("text", here, here + size);
        this.at += size;
      } else if (char === "{") {
        this.choice();
      } else if (char === "}") {
        if (context === "top") {
          this.push("error", here, here + 1);
          this.at += 1;
        } else {
          return "close";
        }
      } else if (char === "|" && context === "choice") {
        return "bar";
      } else if (char === "$" && text[here + 1] === "{") {
        this.variable();
      } else if (char === "_" && text[here + 1] === "_" && this.wildcard()) {
        continue;
      } else {
        this.push("text", here, here + 1);
        this.at += 1;
      }
    }
    return "end";
  }

  private choice(): void {
    const open = this.at;
    const mark = this.push("choice", open, open + 1);
    this.at += 1;
    const pick = this.pickPrefix();
    let options = 0;
    for (;;) {
      this.weight();
      const stop = this.sequence("choice");
      options += 1;
      if (stop === "end") {
        this.out[mark].kind = "error";
        return;
      }
      this.push("choice", this.at, this.at + 1);
      this.at += 1;
      if (stop === "close") break;
    }
    if (pick && (pick.min > pick.max || pick.max === 0 || pick.max > options)) this.out[mark].kind = "error";
  }

  /** `2$$` or `1-2$$ and $$` after the opening brace: how many options are taken and what joins them. */
  private pickPrefix(): { min: number; max: number } | null {
    const { text } = this;
    const start = this.at;
    const number = (): number | null => {
      const from = this.at;
      while (/[0-9]/.test(text[this.at] ?? "")) this.at += 1;
      return this.at > from ? Number(text.slice(from, this.at)) : null;
    };
    const min = number();
    let max = min;
    if (min !== null && text[this.at] === "-") {
      this.at += 1;
      max = number();
    }
    if (min === null || max === null || !text.startsWith("$$", this.at)) {
      this.at = start;
      return null;
    }
    this.at += 2;
    let look = this.at;
    while (look < text.length && !text.startsWith("$$", look) && !"|{}".includes(text[look])) look += 1;
    if (text.startsWith("$$", look)) this.at = look + 2;
    this.push("choice", start, this.at);
    return { min, max };
  }

  /** `2::` before an option: its weight; a weight that is not a positive number is an error. */
  private weight(): void {
    const { text } = this;
    const start = this.at;
    let end = start;
    while (text[end] === " " || text[end] === "\t") end += 1;
    const number = end;
    while (end < text.length && /[0-9.]/.test(text[end])) end += 1;
    if (end === number || !text.startsWith("::", end)) return;
    const value = text.slice(number, end);
    const good = /^(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(value) && Number(value) > 0;
    this.push(good ? "choice" : "error", start, end + 2);
    this.at = end + 2;
  }

  /** `${name}` uses a variable, `${name=value}` defines it; a bad name or an unclosed definition is an error. */
  private variable(): void {
    const { text } = this;
    const open = this.at;
    this.at += 2;
    const nameFrom = this.at;
    while (this.at < text.length && (LETTER_OR_DIGIT.test(text[this.at]) || text[this.at] === "_")) this.at += 1;
    const named = this.at > nameFrom && !/[0-9]/.test(text[nameFrom]);
    const next = text[this.at];
    if (named && next === "}") {
      this.at += 1;
      this.push("variable", open, this.at);
    } else if (named && next === ":") {
      const close = text.indexOf("}", this.at);
      if (close < 0) {
        this.push("error", open, this.at + 1);
        this.at += 1;
      } else {
        this.at = close + 1;
        this.push("variable", open, this.at);
      }
    } else if (named && next === "=") {
      this.at += 1;
      const mark = this.push("variable", open, this.at);
      if (this.sequence("define") === "end") {
        this.out[mark].kind = "error";
      } else {
        this.push("variable", this.at, this.at + 1);
        this.at += 1;
      }
    } else {
      this.push("error", open, this.at);
    }
  }

  /** `__name__` as a wildcard; false (nothing taken) for underscores that are only text. */
  private wildcard(): boolean {
    const { text } = this;
    const start = this.at;
    let end = start + 2;
    for (;;) {
      const char = text[end];
      if (char === undefined) {
        if (end > start + 2) {
          this.push("error", start, start + 2);
          this.at = start + 2;
          return true;
        }
        return false;
      }
      if (char === "_" && text[end + 1] === "_") break;
      if (char === "(" && end > start + 2) break;
      if (!isNameChar(char)) return false;
      end += 1;
    }
    if (!validWildcardName(text.slice(start + 2, end).toLowerCase())) return false;
    if (text[end] === "(") {
      const close = text.indexOf(")", end);
      if (close < 0) return this.wildcardFault(start, text.length);
      if (!validArguments(text.slice(end + 1, close))) return this.wildcardFault(start, close + 1);
      if (!text.startsWith("__", close + 1)) return this.wildcardFault(start, close + 1);
      this.push("wildcard", start, close + 3);
      this.at = close + 3;
      return true;
    }
    this.push("wildcard", start, end + 2);
    this.at = end + 2;
    return true;
  }

  private wildcardFault(start: number, to: number): true {
    this.push("error", start, to);
    this.at = to;
    return true;
  }
}

export function tokenize(text: string): Token[] {
  return new Scanner(text).run();
}

export const isComment = (tokens: Token[], at: number): boolean => tokens.some((token) => token.kind === "comment" && at >= token.from && at <= token.to);

/** The prompt as the model gets it, cut as the service cuts it: a line of nothing but a comment goes whole, the space before a comment goes. */
export function stripComments(text: string): string {
  let cut = false;
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    let start = -1;
    for (let at = 0; at < line.length; at += 1) {
      if (commentEnd(line, at) !== null) {
        start = at;
        break;
      }
    }
    if (start < 0) {
      kept.push(line.replace(/\r+$/, ""));
      continue;
    }
    cut = true;
    const before = line.slice(0, start).trimEnd();
    if (before !== "") kept.push(before);
  }
  return cut ? kept.join("\n").trim() : text;
}
