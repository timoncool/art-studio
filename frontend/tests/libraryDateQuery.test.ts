import { describe, expect, it } from "vitest";
import { parseLibraryDateQuery } from "../src/components/library/libraryDateQuery";

const seconds = (date: Date) => date.getTime() / 1000;
const now = new Date(2026, 6, 16, 17, 35);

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
