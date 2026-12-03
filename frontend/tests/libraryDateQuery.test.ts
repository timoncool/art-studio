import { describe, expect, it, vi } from "vitest";
import { originalSpan, parseLibraryDateQuery, parseLibraryDateQueryWithSourceMap } from "../src/components/library/libraryDateQuery";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { art } from "../src/lib/art";

const seconds = (date: Date) => date.getTime() / 1000;
const now = new Date(2026, 6, 16, 17, 35);

it("continues a restored random date search but restarts at the same seed when its date window moves", async () => {
  const created_at = seconds(new Date(2026, 6, 15, 12));
  const first = {
    id: "fox-a", n: 2, prompt: "fox", width: 512, height: 512, seed: 1, model: "test",
    operation: "create", created_at, parent: null, task: null, favorite: true, disliked: false,
  };
  const second = { ...first, id: "fox-b", n: 1 };
  const facets = { total: 2, model: [], operation: [], project: [], favorite: [], disliked: [] };
  const read = vi.spyOn(art, "works")
    .mockResolvedValueOnce({ works: [first], next: null, next_cursor: "first cursor", facets })
    .mockResolvedValueOnce({ works: [second], next: null, next_cursor: "old tail" })
    .mockResolvedValueOnce({ works: [second], next: null, next_cursor: "new head cursor", facets });
  vi.useFakeTimers();
  vi.setSystemTime(now);
  try {
    const { state, applyState, search, more } = useLibrarySearch.getState();
    const randomSeed = 0xffff_ffff;
    applyState({ ...state, words: "fox from:2026-07-14 to:yesterday", rating: "liked", sort: "random", randomSeed });
    await search();

    const query = {
      q: "fox", favorite: true, since: seconds(new Date(2026, 6, 14)),
      until: seconds(new Date(2026, 6, 16)) - 1, sort: "random", random_seed: randomSeed, limit: 60,
    };
    expect(read).toHaveBeenNthCalledWith(1, { ...query, facets: true }, false);
    await more();
    expect(read).toHaveBeenNthCalledWith(2, { ...query, cursor: "first cursor" }, false);
    expect(useLibrarySearch.getState().found.map(({ id }) => id)).toEqual(["fox-a", "fox-b"]);
    expect(useLibrarySearch.getState().next).toBe("old tail");

    vi.setSystemTime(new Date(2026, 6, 17, 1));
    await more();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenNthCalledWith(3, {
      ...query, until: seconds(new Date(2026, 6, 17)) - 1, facets: true,
    }, true);
    expect(useLibrarySearch.getState().found.map(({ id }) => id)).toEqual(["fox-b"]);
    expect(useLibrarySearch.getState().next).toBe("new head cursor");
  } finally {
    read.mockRestore();
    vi.useRealTimers();
  }
});

describe("library date tokens", () => {
  it("extracts inclusive dates while leaving normalized plain and quoted words", () => {
    const text = '  red\t fox from:2026-07-14  "leave to:yesterday alone" to:yesterday\n model:xx ';
    expect(parseLibraryDateQuery(text, now)).toEqual({
      q: 'red fox "leave to:yesterday alone" model:xx',
      since: seconds(new Date(2026, 6, 14)),
      until: seconds(new Date(2026, 6, 16)) - 1,
    });
    expect(now.getTime()).toBe(new Date(2026, 6, 16, 17, 35).getTime());
  });

  it("keeps date prefixes inside quotes, escaped quotes and incomplete quoted groups", () => {
    const text = String.raw`"date:today with \"quoted\" from:2026-07-14" plain "unfinished to:yesterday`;
    expect(parseLibraryDateQuery(text, now)).toEqual({ q: text });
  });

  it("intersects repeated bounds in either order and allows a one-day intersection", () => {
    const text = "from:2026-07-14 to:2026-07-15 from:2026-07-15 to:2026-07-18";
    expect(parseLibraryDateQuery(text, now)).toEqual({
      q: "", since: seconds(new Date(2026, 6, 15)), until: seconds(new Date(2026, 6, 16)) - 1,
    });
    expect(parseLibraryDateQuery("from:2026-07-14 date:today to:2026-07-16", now)).toEqual({
      q: "", since: seconds(new Date(2026, 6, 16)), until: seconds(new Date(2026, 6, 17)) - 1,
    });
  });

  it("maps all three short tokens to inclusive local calendar intervals across DST", () => {
    const spring = new Date(2026, 2, 10, 18);
    for (const [token, days] of [["7d", 7], ["2w", 14], ["1m", 30]] as const) {
      expect(parseLibraryDateQuery(`fox ${token}`, spring)).toEqual({
        q: "fox", since: seconds(new Date(2026, 2, 11 - days)), until: seconds(new Date(2026, 2, 11)) - 1,
      });
    }
  });

  it("intersects the short window with explicit dates and reports an empty intersection", () => {
    expect(parseLibraryDateQuery("1m 7d from:2026-07-12 to:yesterday", now)).toEqual({
      q: "", since: seconds(new Date(2026, 6, 12)), until: seconds(new Date(2026, 6, 16)) - 1,
    });
    expect(parseLibraryDateQuery("to:2026-07-01 7d", now)).toEqual({ error: "range", start: 14, end: 16 });
  });

  it("treats quoted tokens and words with a matching prefix or suffix as ordinary text", () => {
    const text = '"7d 2w 1m" 7days 2weeks 1month project-7d 31m';
    expect(parseLibraryDateQuery(text, now)).toEqual({ q: text });
  });

  it.each(["from:", "from:2026-7-14", "to:2026-02-31", "to:2025-02-29", "date:tomorrow", "from:yesterday", 'from:"not a date"'])(
    "reports a precise UTF-16 span for malformed or nonexistent token %s",
    (token) => {
      const prefix = "📷 fox ";
      expect(parseLibraryDateQuery(`${prefix}${token} after`, now))
        .toEqual({ error: "date", start: prefix.length, end: prefix.length + token.length });
    },
  );

  it("accepts a Gregorian leap day and rejects a bound outside the service's Unix range", () => {
    expect(parseLibraryDateQuery("to:2024-02-29", now)).toEqual({
      q: "", until: seconds(new Date(2024, 2, 1)) - 1,
    });
    expect(parseLibraryDateQuery("from:1960-01-01", now)).toEqual({ error: "date", start: 0, end: 15 });
  });

  it.each([
    ["from:2026-07-16", "to:2026-07-15"],
    ["to:2026-07-15", "from:2026-07-16"],
    ["date:today", "to:yesterday"],
  ])("highlights the token that first makes the intersection empty (%s then %s)", (first, last) => {
    expect(parseLibraryDateQuery(`${first} ${last}`, now))
      .toEqual({ error: "range", start: first.length + 1, end: first.length + 1 + last.length });
  });

  it.each([new Date(2026, 2, 8, 12), new Date(2026, 10, 1, 12)])(
    "uses the next local midnight, including the days when a DST offset changes (%s)",
    (today) => {
      const year = today.getFullYear();
      const month = today.getMonth();
      const day = today.getDate();
      const first = new Date(year, month, day);
      const next = new Date(year, month, day + 1);
      expect(parseLibraryDateQuery("date:today", today)).toEqual({
        q: "", since: seconds(first), until: seconds(next) - 1,
      });
      const offsetChange = next.getTimezoneOffset() - first.getTimezoneOffset();
      expect(seconds(next) - seconds(first)).toBe(86_400 + offsetChange * 60);
    },
  );

  it.each(["2026-07-14T00:05:00Z", "2026-07-14T23:55:00Z"])(
    "resolves relative dates by the local day of a UTC boundary instant (%s)",
    (instant) => {
      const today = new Date(instant);
      const year = today.getFullYear();
      const month = today.getMonth();
      const day = today.getDate();
      expect(parseLibraryDateQuery("date:today", today)).toEqual({
        q: "", since: seconds(new Date(year, month, day)), until: seconds(new Date(year, month, day + 1)) - 1,
      });
      expect(parseLibraryDateQuery("to:yesterday", today)).toEqual({ q: "", until: seconds(new Date(year, month, day)) - 1 });
    },
  );
});

describe("original spans for the normalized Library search", () => {
  function mapped(text: string) {
    const parsed = parseLibraryDateQueryWithSourceMap(text, now);
    if ("error" in parsed) throw new Error(`Unexpected date error: ${parsed.error}`);
    return parsed;
  }

  it("maps retained operations across repeated dates, tabs, leading spaces and removed gaps", () => {
    const text = "  fox\tfrom:2026-07-11   to:2026-07-18   model:xx\n  7d  tail\t";
    const parsed = mapped(text);
    const { sourceMap, ...query } = parsed;
    const fox = text.indexOf("fox");
    const model = text.indexOf("model:xx");
    const tail = text.indexOf("tail");
    expect(query).toEqual(parseLibraryDateQuery(text, now));
    expect(query.q).toBe("fox model:xx tail");
    expect(sourceMap).toEqual({
      sourceLength: text.length,
      segments: [
        { queryStart: 0, queryEnd: 3, start: fox, end: fox + 3 },
        { queryStart: 4, queryEnd: 12, start: model, end: model + 8 },
        { queryStart: 13, queryEnd: 17, start: tail, end: tail + 4 },
      ],
    });
    expect(originalSpan(parsed, { start: 4, end: 12 })).toEqual({ start: model, end: model + 8 });
    expect(originalSpan(parsed, { start: 3, end: 4 })).toEqual({ start: fox + 3, end: fox + 4 });
    expect(originalSpan(parsed, { start: 2, end: 5 })).toEqual({ start: fox + 2, end: model + 1 });
    expect(originalSpan(parsed, { start: 0, end: 4 })).toEqual({ start: fox, end: fox + 4 });
  });

  it("preserves boxed and quoted literals and snaps partial UTF-16 pairs to whole characters", () => {
    const text = String.raw`  [📷] 7d model:"fox  🦊 date:today \"star\"" tail`;
    const parsed = mapped(text);
    expect(parsed.q).toBe(String.raw`[📷] model:"fox  🦊 date:today \"star\"" tail`);
    const boxStart = text.indexOf("[");
    const fox = text.indexOf("🦊");
    const queryFox = parsed.q.indexOf("🦊");
    expect(originalSpan(parsed, { start: 0, end: 4 })).toEqual({ start: boxStart, end: boxStart + 4 });
    expect(originalSpan(parsed, { start: 1, end: 2 })).toEqual({ start: boxStart + 1, end: boxStart + 3 });
    expect(originalSpan(parsed, { start: queryFox + 1, end: queryFox + 2 })).toEqual({ start: fox, end: fox + 2 });
    expect(originalSpan(parsed, { start: queryFox + 1, end: queryFox + 1 })).toEqual({ start: fox, end: fox });
    const literal = "date:today";
    const at = parsed.q.indexOf(literal);
    expect(originalSpan(parsed, { start: at, end: at + literal.length })).toEqual({
      start: text.indexOf(literal), end: text.indexOf(literal) + literal.length,
    });
  });

  it("maps caret positions including empty and normalized end of input", () => {
    const text = " from:2026-07-11  fox  7d   ";
    const parsed = mapped(text);
    const first = text.indexOf("fox");
    expect(originalSpan(parsed, { start: 0, end: 0 })).toEqual({ start: first, end: first });
    expect(originalSpan(parsed, { start: 3, end: 3 })).toEqual({ start: first + 3, end: first + 3 });
    for (const empty of ["", " \t", "   from:2026-07-11 7d  "]) {
      const withoutWords = mapped(empty);
      expect(withoutWords.q).toBe("");
      expect(originalSpan(withoutWords, { start: 0, end: 0 })).toEqual({ start: empty.length, end: empty.length });
    }
  });

  it.each([
    null, undefined, "1:2", {}, { start: 0 }, { start: "0", end: 1 }, { start: 0, end: NaN },
    { start: 0, end: Infinity }, { start: 0.5, end: 2 }, { start: -1, end: 2 }, { start: 2, end: 1 },
    { start: 0, end: 4 }, { start: Number.MAX_SAFE_INTEGER + 1, end: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects malformed or out-of-bounds offsets (%j)", (offset) => {
    expect(originalSpan(mapped("7d fox"), offset)).toBeNull();
  });

  it.each(["📷 fox date:tomorrow", "from:2026-07-16 to:2026-07-15"])("leaves original date errors unchanged (%s)", (text) => {
    expect(parseLibraryDateQueryWithSourceMap(text, now)).toEqual(parseLibraryDateQuery(text, now));
  });
});

describe("seed and size terms in Library search", () => {
  it.each([
    ["0", "1x16384"],
    ["0000", "00001:016384"],
    ["9007199254740993", "32:18"],
    ["18446744073709551615", "landscape"],
    ["00018446744073709551615", "portrait"],
    ["987", "square"],
  ])("keeps the exact seed %s and size %s while extracting dates", (seed, size) => {
    const text = `seed:${seed} from:2026-07-10 size:${size} comet | "night city"`;
    expect(parseLibraryDateQuery(text, now)).toEqual({
      q: 'comet | "night city"', since: seconds(new Date(2026, 6, 10)), seed, size,
    });
  });

  it("leaves quoted, escaped, and non-leading field-like terms in the text expression", () => {
    const text = String.raw`"seed:0 size:16:9" \seed:7 -size:portrait xseed:5 (size:square)`;
    expect(parseLibraryDateQuery(text, now)).toEqual({ q: text });
  });

  it.each([
    ["seed", "seed:"], ["seed", "seed:-1"], ["seed", "seed:+1"], ["seed", "seed:1e2"],
    ["seed", "seed:1.5"], ["seed", "seed:１２"], ["seed", "seed:18446744073709551616"], ["seed", 'seed:"0"'],
    ["size", "size:"], ["size", "size:16"], ["size", "size:16X9"], ["size", "size:16×9"],
    ["size", "size:0x2"], ["size", "size:12:0"], ["size", "size:16385x1"], ["size", "size:1:16385"],
    ["size", "size:1:2:3"], ["size", "size:17:-3"], ["size", "size:land"],
  ])("points to the entire invalid %s token %s", (error, token) => {
    const prefix = "📷 comet ";
    expect(parseLibraryDateQueryWithSourceMap(`${prefix}${token} after`, now)).toEqual({
      error, start: prefix.length, end: prefix.length + token.length,
    });
  });

  it.each([
    ["seed", "seed:0", "seed:000"],
    ["size", "size:16:9", "size:16:9"],
  ])("reports the duplicate %s at the second token", (error, first, second) => {
    const prefix = `${first} 📷 `;
    expect(parseLibraryDateQuery(`${prefix}${second}`, now)).toEqual({
      error, start: prefix.length, end: prefix.length + second.length,
    });
  });

  it("maps a server expression span through extracted seed, size and date tokens", () => {
    const text = "📷cat seed:0 from:2026-07-11 size:16:9  |";
    const parsed = parseLibraryDateQueryWithSourceMap(text, now);
    if ("error" in parsed) throw new Error(`Unexpected ${parsed.error} issue`);
    expect(parsed.q).toBe("📷cat |");
    expect(originalSpan(parsed, { start: 6, end: 7 })).toEqual({ start: text.indexOf("|"), end: text.length });
  });
});

describe("recipe settings in Library search", () => {
  it("combines exact recipe settings with the existing metadata, dates, and text expression", () => {
    const text = 'steps:20-32 seed:0 sampler:"dpm plus" from:2026-07-10 cfg:75e-1 size:16:9 comet | "night city"';
    const parsed = parseLibraryDateQueryWithSourceMap(text, now);
    if ("error" in parsed) throw new Error(`Unexpected ${parsed.error} issue`);
    const { sourceMap, ...query } = parsed;
    expect(query).toEqual({
      q: 'comet | "night city"', since: seconds(new Date(2026, 6, 10)), seed: "0", size: "16:9",
      steps: "20-32", sampler: "dpm plus", cfg: "75e-1",
    });
    expect(sourceMap.segments).toHaveLength(3);
    const pipe = text.indexOf("|");
    expect(originalSpan(parsed, { start: 6, end: 7 })).toEqual({ start: pipe, end: pipe + 1 });
  });

  it.each([
    ["1", "0"], ["4294967295", "0.3"], ["1-4294967295", "3e-1"], ["00020-00020", "1E+2"],
    ["3-8", "3.4028234e38"], ["42", "1e-47"],
  ])("preserves accepted steps %s and cfg %s spellings", (steps, cfg) => {
    expect(parseLibraryDateQuery(`steps:${steps} cfg:${cfg}`, now)).toEqual({ q: "", steps, cfg });
  });

  it("decodes a complete sampler ID in double quotes and preserves exact UTF-8 IDs", () => {
    const longest = "🦊".repeat(32);
    for (const [typed, sampler] of [
      ["euler", "euler"], ["ehr's", "ehr's"], [longest, longest],
      ['"  dpm plus  "', "  dpm plus  "],
      [JSON.stringify('a "quoted" \\ sampler'), 'a "quoted" \\ sampler'],
    ]) {
      expect(parseLibraryDateQuery(`sampler:${typed}`, now)).toEqual({ q: "", sampler });
    }
    const phrase = '"steps:20 sampler:euler cfg:7.5"';
    expect(parseLibraryDateQuery(phrase, now)).toEqual({ q: phrase });
  });

  it.each([
    ["steps", "steps:"], ["steps", "steps:0"], ["steps", "steps:4294967296"], ["steps", "steps:1-4294967296"],
    ["steps", "steps:20-19"], ["steps", "steps:20-0"], ["steps", "steps:+20"], ["steps", "steps:1-2-3"],
    ["cfg", "cfg:"], ["cfg", "cfg:-0"], ["cfg", "cfg:+1"], ["cfg", "cfg:.5"], ["cfg", "cfg:1."],
    ["cfg", "cfg:01"], ["cfg", "cfg:1e-"], ["cfg", "cfg:NaN"], ["cfg", "cfg:Infinity"], ["cfg", "cfg:1e400"],
    ["cfg", "cfg:3.40282347e38"], ["sampler", "sampler:"], ["sampler", 'sampler:" "'],
    ["sampler", 'sampler:"dpm plus'], ["sampler", 'sampler:"euler"extra'],
    ["sampler", 'sampler:"\\u0000"'], ["sampler", 'sampler:"\\ud800"'], ["sampler", `sampler:${"🦊".repeat(33)}`],
  ])("rejects invalid %s settings at the full token (%s)", (error, token) => {
    const before = "📷 comet ";
    expect(parseLibraryDateQueryWithSourceMap(`${before}${token}`, now)).toEqual({
      error, start: before.length, end: before.length + token.length,
    });
  });

  it.each([
    ["steps", "steps:20", "steps:20-32"], ["sampler", "sampler:euler", 'sampler:"dpm plus"'],
    ["cfg", "cfg:7.5", "cfg:75e-1"],
  ])("marks only the duplicate %s term", (error, first, second) => {
    const before = `${first} 📷 `;
    expect(parseLibraryDateQuery(`${before}${second} comet`, now)).toEqual({
      error, start: before.length, end: before.length + second.length,
    });
  });
});
