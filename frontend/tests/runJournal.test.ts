import { describe, expect, it } from "vitest";
import { appliedSettings, newestFirst, seconds, type RunLine } from "../src/lib/runJournal";

const line = (at: number, settings: Record<string, unknown> = {}): RunLine => ({
  at, task: null, work: `w${at}`, operation: "create", engine: "sdcpp", backend: "cuda12", model: "flux3-klein", quant: "Q8_0", family: "flux3-klein",
  width: 1024, height: 1024, steps: 4, seed: 1, references: 0, tuned: false, load_ms: 900, steps_ms: 3000, decode_ms: 400,
  peak_vram_bytes: 9e9, peak_source: "card", plan_vram_bytes: 9.2e9, plan_seconds: null, settings,
});

describe("the run journal of the window", () => {
  it("shows the latest run first", () => {
    expect(newestFirst([line(1), line(3), line(2)]).map((run) => run.at)).toEqual([3, 2, 1]);
  });

  it("writes a time as seconds and a time nobody measured as a dash", () => {
    expect(seconds(900)).toBe("0.90");
    expect(seconds(12_345)).toBe("12.3");
    expect(seconds(null)).toBe("–");
  });

  it("lists every setting the engine applied, nested ones as JSON", () => {
    expect(appliedSettings({ steps: 8, hires: { width: 1152 }, ok: true })).toEqual([
      { key: "steps", value: "8" },
      { key: "hires", value: '{"width":1152}' },
      { key: "ok", value: "true" },
    ]);
  });
});
