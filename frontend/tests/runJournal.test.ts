import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE, WINDOW_ID, journalApi, subscribeToLocalJournalWrites, type JournalLine } from "../src/lib/api";
import {
  activityLevel, appliedSettings, filterActivity, loadRuns, measuredTiming, newestFirst, seconds,
  type ActivityLine, type RunLine,
} from "../src/lib/runJournal";

const line = (at: number, settings: Record<string, unknown> = {}): RunLine => ({
  at, task: null, work: `w${at}`, operation: "create", engine: "sdcpp", backend: "cuda12", model: "flux3-klein", quant: "Q8_0", family: "flux3-klein",
  width: 1024, height: 1024, steps: 4, seed: 1, references: 0, tuned: false, load_ms: 900, steps_ms: 3000, decode_ms: 400,
  peak_vram_bytes: 9e9, peak_source: "card", plan_vram_bytes: 9.2e9, plan_seconds: null, settings,
});

const activity = (id: number, source: JournalLine["source"], tone: JournalLine["tone"]): JournalLine => ({
  id, at: id, source, tone, verb: "", kind: "", target: "", text: "",
});

afterEach(() => vi.unstubAllGlobals());

describe("the run journal of the window", () => {
  it("keeps the old default query and encodes an exact model filter", async () => {
    const answer = { runs: [line(1)], summary: [], unreadable_lines: 0, read_error: null };
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(answer)),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await loadRuns()).toEqual(answer);
    await loadRuns(0, "model /é+&?#=", true);
    await loadRuns(5, "");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/runs?last=20`,
      `${BASE}/runs?last=0&model=model+%2F%C3%A9%2B%26%3F%23%3D`,
      `${BASE}/runs?last=5`,
    ]);
    expect(new Headers(fetch.mock.calls[0][1].headers).get("x-hub-skip")).toBeNull();
    expect(new Headers(fetch.mock.calls[1][1].headers).get("x-hub-skip")).toBe("1");
    expect(new Headers(fetch.mock.calls[1][1].headers).get("x-art-window")).toBe(WINDOW_ID);
  });

  it("shows the latest run first and breaks ties by append order", () => {
    const runs = [line(1), line(3), line(2), { ...line(3), work: "later" }];
    expect(newestFirst(runs).map((run) => run.work)).toEqual(["later", "w3", "w2", "w1"]);
    expect(runs[0].work).toBe("w1");
  });

  it("formats measured seconds locally and distinguishes measured zero from missing timing", () => {
    const format = { locale: "en", unit: "s", missing: "Not recorded" };
    expect(seconds(900, format)).toBe("0.90 s");
    expect(seconds(12_345, { ...format, locale: "fr" })).toBe("12,3 s");
    expect(seconds(1, format)).toBe("0.001 s");
    const measured = { ...line(1), load_ms: 0, decode_ms: 0 };
    const partial: RunLine = { ...measured, missing_timings: ["decode_ms"], settings: null };
    expect(seconds(measuredTiming(measured, "decode_ms"), format)).toBe("0 s");
    expect(seconds(measuredTiming(partial, "load_ms"), format)).toBe("0 s");
    expect(seconds(measuredTiming(partial, "decode_ms"), format)).toBe("Not recorded");
    for (const unknown of [null, undefined]) expect(seconds(unknown, format)).toBe("Not recorded");
  });

  it("lists every setting the engine applied, nested ones as JSON", () => {
    expect(appliedSettings(null)).toEqual([]);
    expect(appliedSettings({})).toEqual([]);
    expect(appliedSettings({ steps: 8, hires: { width: 1152 }, ok: true, cfg: 2.5 }, "fr")).toEqual([
      { key: "steps", value: "8" },
      { key: "hires", value: '{"width":1152}' },
      { key: "ok", value: "true" },
      { key: "cfg", value: "2,5" },
    ]);
  });

  it("filters source and level independently, including empty results", () => {
    const studioError = { ...activity(3, "studio", "error"), text: "Disk unavailable" };
    const agentError = { ...studioError, id: 5, source: "agent" as const };
    const lines = [activity(1, "studio", "work"), activity(2, "studio", "done"), studioError,
      activity(4, "agent", "agent"), agentError];
    expect(filterActivity(lines, "any", "any")).toEqual(lines);
    expect(filterActivity(lines, "studio", "any")).toEqual(lines.slice(0, 3));
    expect(filterActivity(lines, "any", "work")).toEqual([lines[0]]);
    expect(filterActivity(lines, "any", "done")).toEqual([lines[1]]);
    expect(filterActivity(lines, "any", "error")).toEqual([studioError, agentError]);
    expect(filterActivity(lines, "agent", "error")).toEqual([agentError]);
    expect(filterActivity(lines, "studio", "error")).toEqual([studioError]);
    expect(filterActivity(lines, "studio", "agent")).toEqual([]);
    expect(filterActivity([], "any", "any")).toEqual([]);
  });

  it("filters historical rows without misclassifying them as agent", async () => {
    const studio = activity(1, "studio", "work");
    const agent = { ...activity(4, "agent", "agent"), verb: "save", kind: "project" };
    const error = activity(8, "agent", "error");
    const historical: ActivityLine = { id: 2, at: 2, verb: "save", kind: "project", target: "", text: "Original note" };
    const fixtures: ActivityLine[] = [
      studio,
      historical,
      { ...historical, id: 3, source: " ", tone: "agent" },
      agent,
      { ...historical, id: 5, source: "import", tone: "error" },
      { ...historical, id: 6, source: "agent", tone: "" },
      { ...historical, id: 7, source: "studio", tone: "notice" },
      error,
      { ...historical, id: 9, source: "agent" },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fixtures))));
    const lines: ActivityLine[] = await journalApi.read();
    expect(lines.map(activityLevel)).toEqual(["work", "neutral", "neutral", "agent", "neutral", "neutral", "neutral", "error", "neutral"]);
    expect(filterActivity(lines, "studio", "any")).toEqual([studio]);
    expect(filterActivity(lines, "agent", "any")).toEqual([agent, error]);
    expect(filterActivity(lines, "any", "agent")).toEqual([agent]);
    expect(filterActivity(lines, "any", "error")).toEqual([error]);
    expect(filterActivity(lines, "any", "neutral")).toEqual(fixtures.filter((row) => row !== studio && row !== agent && row !== error));
    expect(filterActivity(lines, "any", "any")).toEqual(fixtures);
  });

  it("keeps unknown tones neutral without changing an explicit studio level", () => {
    const studio = activity(1, "studio", "work");
    const legacy = [{ ...studio, tone: "notice" }, { ...studio, id: 2, tone: "" }, { ...studio, id: 3, tone: undefined }];
    const agent = { ...legacy[0], id: 4, source: "agent" as const };
    const explicitAgent = activity(5, "studio", "agent");
    const lines = [...legacy, agent, explicitAgent];

    expect(lines.map(activityLevel)).toEqual(["neutral", "neutral", "neutral", "neutral", "agent"]);
    expect(filterActivity(lines, "any", "neutral")).toEqual([...legacy, agent]);
    expect(filterActivity(lines, "any", "agent")).toEqual([explicitAgent]);
    expect(filterActivity(lines, "studio", "any")).toEqual([explicitAgent]);
    expect(filterActivity(lines, "agent", "any")).toEqual([]);
    expect(filterActivity(lines, "any", "any")).toEqual(lines);
  });

  it("notifies Activity once when an already pending local journal write succeeds", async () => {
    const saved = activity(1, "studio", "work");
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(JSON.stringify(saved)))
      .mockResolvedValueOnce(new Response("disk unavailable", { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(saved)));
    vi.stubGlobal("fetch", fetch);
    const write = journalApi.write;
    const pending = write("work", "Creating");
    const onWrite = vi.fn();
    const unsubscribe = subscribeToLocalJournalWrites(onWrite);
    try {
      expect(journalApi.write).toBe(write);
      expect(onWrite).not.toHaveBeenCalled();
      expect(await pending).toEqual(saved);
      expect(onWrite).toHaveBeenCalledTimes(1);
      expect(new Headers(fetch.mock.calls[0][1].headers).get("x-art-window")).toBe(WINDOW_ID);
      await expect(journalApi.write("error", "Failed")).rejects.toThrow("disk unavailable");
      await journalApi.clear();
      expect(fetch.mock.calls[2][1].method).toBe("DELETE");
      expect(onWrite).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
    await journalApi.write("work", "Creating again");
    expect(onWrite).toHaveBeenCalledTimes(1);
  });

  it("marks only background Activity reads to skip hub counting", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify([])),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await journalApi.read(true)).toEqual([]);
    expect(await journalApi.read()).toEqual([]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BASE}/journal`, `${BASE}/journal`]);
    expect(fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("x-hub-skip"))).toEqual(["1", null]);
  });

  it("keeps a journal read failure distinct from a successful empty response", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response("journal.jsonl: access denied", { status: 500 }))
      .mockResolvedValueOnce(new Response("[]"));
    vi.stubGlobal("fetch", fetch);
    await expect(journalApi.read(true)).rejects.toMatchObject({
      code: "http_500",
      detail: "journal.jsonl: access denied",
    });
    await expect(journalApi.read()).resolves.toEqual([]);
  });
});
