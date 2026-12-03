type DateQuery = { q: string; since?: number; until?: number };
type DateQueryError = { error: "date" | "range"; start: number; end: number };
const invalid = (error: DateQueryError["error"], span: Pick<DateQueryError, "start" | "end">): DateQueryError => ({ error, ...span });

const RELATIVE_DAYS = new Map([["7d", 7], ["2w", 14], ["1m", 30]]);

function* tokens(text: string) {
  let start = 0;
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at];
    if (character === "\\") {
      at += 1;
      continue;
    }
    if (character === '"') quoted = !quoted;
    if (!quoted && /\s/u.test(character)) {
      if (at > start) yield { start, end: at };
      start = at + 1;
    }
  }
  if (start < text.length) yield { start, end: text.length };
}

function localDay(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(0, 0, 0, 0);
  return date;
}

function dayOffset(date: Date, days: number): Date {
  return localDay(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function explicitDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = localDay(year, month, day);
  return year > 0 && date.getFullYear() === year && date.getMonth() === month && date.getDate() === day ? date : null;
}

function parseDay(kind: string, value: string, now: Date): Date | null {
  if (kind === "date") return value === "today" ? dayOffset(now, 0) : null;
  if (kind === "to" && value === "yesterday") return dayOffset(now, -1);
  return explicitDay(value);
}

/** Returns inclusive Unix seconds and a half-open UTF-16 span for an invalid token. */
export function parseLibraryDateQuery(text: string, now: Date): DateQuery | DateQueryError {
  const words: string[] = [];
  let since: number | undefined;
  let until: number | undefined;
  for (const span of tokens(text)) {
    const token = text.slice(span.start, span.end);
    const days = RELATIVE_DAYS.get(token);
    const match = /^(from|to|date):([\s\S]*)$/u.exec(token);
    if (!match && days === undefined) {
      words.push(token);
      continue;
    }

    const [, kind, value] = match ?? [];
    const day = days === undefined ? parseDay(kind, value, now) : dayOffset(now, 1 - days);
    if (day === null) return invalid("date", span);
    const first = day.getTime() / 1000;
    const last = dayOffset(days === undefined ? day : now, 1).getTime() / 1000 - 1;
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)
      || (kind !== "to" && first < 0) || (kind !== "from" && last < 0)) {
      return invalid("date", span);
    }
    if (kind !== "to") since = Math.max(since ?? first, first);
    if (kind !== "from") until = Math.min(until ?? last, last);
    if (since !== undefined && until !== undefined && since > until) return invalid("range", span);
  }
  return { q: words.join(" "), ...(since === undefined ? {} : { since }), ...(until === undefined ? {} : { until }) };
}
