type MetadataKey = "seed" | "size" | "steps" | "sampler" | "cfg";
type QueryMetadata = Partial<Record<MetadataKey, string>>;
type DateQuery = { q: string; since?: number; until?: number } & QueryMetadata;
type Span = { start: number; end: number };
type DateQueryError = Span & { error: "date" | "range" | MetadataKey };
type SourceSegment = Span & { queryStart: number; queryEnd: number };
type MappedDateQuery = DateQuery & { sourceMap: { sourceLength: number; segments: SourceSegment[] } };
const invalid = (error: DateQueryError["error"], span: Span): DateQueryError => ({ error, ...span });

const RELATIVE_DAYS = new Map([["7d", 7], ["2w", 14], ["1m", 30]]);
const MAX_SEED = "18446744073709551615";
const MAX_SIZE_SIDE = "16384";
const MAX_STEPS = "4294967295";
const MAX_CFG = 3.4028234663852886e38;
const utf8 = new TextEncoder();

function decimalWithin(value: string, maximum: string, allowZero: boolean): boolean {
  if (!/^[0-9]+$/u.test(value)) return false;
  // Compare decimal strings so the 64-bit seed never passes through a JS number.
  const digits = value.replace(/^0+/u, "") || "0";
  return (allowZero || digits !== "0") &&
    (digits.length < maximum.length || (digits.length === maximum.length && digits <= maximum));
}

function validSize(value: string): boolean {
  if (value === "landscape" || value === "portrait" || value === "square") return true;
  const sides = /^([0-9]+)[x:]([0-9]+)$/u.exec(value);
  return sides !== null && decimalWithin(sides[1], MAX_SIZE_SIDE, false) && decimalWithin(sides[2], MAX_SIZE_SIDE, false);
}

function validSteps(value: string): boolean {
  const [min, max = min] = value.split("-", 2);
  return /^[0-9]+(?:-[0-9]+)?$/u.test(value)
    && decimalWithin(min, MAX_STEPS, false) && decimalWithin(max, MAX_STEPS, false)
    && Number(min) <= Number(max);
}

function samplerId(raw: string): string | null {
  let value: unknown = raw;
  if (raw.startsWith('"')) {
    try { value = JSON.parse(raw); } catch { return null; }
  } else if (/["\s]/u.test(raw)) {
    return null;
  }
  // Preserve the exact ID and reject values that URLSearchParams would replace.
  if (typeof value !== "string" || !/[^\p{White_Space}]/u.test(value) || value.includes("\0")
    || /[\uD800-\uDFFF]/u.test(value) || utf8.encode(value).length > 128) return null;
  return value;
}

function validCfg(value: string): boolean {
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u.test(value)) return false;
  const cfg = Number(value);
  return Number.isFinite(Math.fround(cfg)) && cfg <= MAX_CFG;
}

function metadataValue(key: MetadataKey, value: string): string | null {
  switch (key) {
    case "seed": return decimalWithin(value, MAX_SEED, true) ? value : null;
    case "size": return validSize(value) ? value : null;
    case "steps": return validSteps(value) ? value : null;
    case "sampler": return samplerId(value);
    case "cfg": return validCfg(value) ? value : null;
  }
}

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

function parseDateQuery(text: string, now: Date, segments?: SourceSegment[]): DateQuery | DateQueryError {
  const words: string[] = [];
  let since: number | undefined;
  let until: number | undefined;
  const metadata: QueryMetadata = {};
  for (const span of tokens(text)) {
    const token = text.slice(span.start, span.end);
    const setting = /^(seed|size|steps|sampler|cfg):([\s\S]*)$/u.exec(token);
    if (setting) {
      const key = setting[1] as MetadataKey;
      const value = metadataValue(key, setting[2]);
      if (metadata[key] !== undefined || value === null) return invalid(key, span);
      metadata[key] = value;
      continue;
    }
    const days = RELATIVE_DAYS.get(token);
    const match = /^(from|to|date):([\s\S]*)$/u.exec(token);
    if (!match && days === undefined) {
      if (segments) {
        const queryStart = (segments.at(-1)?.queryEnd ?? -1) + 1;
        segments.push({ ...span, queryStart, queryEnd: queryStart + token.length });
      }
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
  return {
    q: words.join(" "),
    ...(since === undefined ? {} : { since }),
    ...(until === undefined ? {} : { until }),
    ...metadata,
  };
}

/** Extracts Library filters and returns the half-open UTF-16 span of an invalid token. */
export function parseLibraryDateQuery(text: string, now: Date): DateQuery | DateQueryError {
  return parseDateQuery(text, now);
}

/** Records the source and normalized UTF-16 bounds of each retained token. */
export function parseLibraryDateQueryWithSourceMap(text: string, now: Date): MappedDateQuery | DateQueryError {
  const segments: SourceSegment[] = [];
  const parsed = parseDateQuery(text, now, segments);
  return "error" in parsed ? parsed : { ...parsed, sourceMap: { sourceLength: text.length, segments } };
}

function splitsSurrogatePair(text: string, at: number): boolean {
  const high = text.charCodeAt(at - 1);
  const low = text.charCodeAt(at);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/** Projects a half-open UTF-16 span in q onto the original search field. */
export function originalSpan(parsed: MappedDateQuery, span: unknown): Span | null {
  if (!span || typeof span !== "object" || !("start" in span) || !("end" in span)) return null;
  const { start, end } = span;
  if (typeof start !== "number" || typeof end !== "number" ||
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > parsed.q.length) {
    return null;
  }

  function sourceIndex(queryIndex: number): number {
    const { segments, sourceLength } = parsed.sourceMap;
    let previousEnd = sourceLength;
    for (const segment of segments) {
      // Each generated space maps to the first delimiter following the preceding retained token.
      if (queryIndex < segment.queryStart) return previousEnd;
      if (queryIndex < segment.queryEnd) return segment.start + queryIndex - segment.queryStart;
      previousEnd = segment.end;
    }
    return previousEnd;
  }

  const sourceStart = sourceIndex(splitsSurrogatePair(parsed.q, start) ? start - 1 : start);
  if (start === end) return { start: sourceStart, end: sourceStart };
  const finalCharacter = splitsSurrogatePair(parsed.q, end) ? end : end - 1;
  return { start: sourceStart, end: sourceIndex(finalCharacter) + 1 };
}
