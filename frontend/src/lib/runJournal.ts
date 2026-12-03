import { BASE, WINDOW_ID, coded, type JournalLine } from "./api";

type TimingField = "load_ms" | "steps_ms" | "decode_ms";

/** One line of the run journal: a picture the engines made, with what it took and what the engine applied. */
export type RunLine = {
  at: number; task: string | null; work: string; operation: string; engine: string; backend: string | null;
  engine_version?: string | null;
  build_id?: string | null;
  model: string; quant: string | null; family: string; width: number; height: number; steps: number; seed: number;
  references: number; tuned: boolean; load_ms: number; steps_ms: number; decode_ms: number;
  missing_timings?: TimingField[];
  peak_vram_bytes: number | null; peak_source: string | null; plan_vram_bytes: number | null; plan_seconds: number | null;
  settings: Record<string, unknown> | null;
};

/** The medians of one model on one quantization, engine build and size. */
export type RunSummary = {
  model: string; quant: string | null; backend: string; width: number; height: number; runs: number;
  engine_version?: string | null; median_steps_ms?: number | null;
  median_step_ms: number | null; median_load_ms: number | null; median_decode_ms: number | null; median_peak_vram_bytes: number | null;
};

export type RunJournal = { runs: RunLine[]; summary: RunSummary[]; unreadable_lines: number; read_error: string | null };

export const LAST_RUNS = 20;

export function loadRuns(last = LAST_RUNS, model?: string, background = false): Promise<RunJournal> {
  const query = new URLSearchParams({ last: String(last) });
  if (model) query.set("model", model);
  const headers = new Headers({ "x-art-window": WINDOW_ID });
  if (background) headers.set("x-hub-skip", "1");
  return fetch(`${BASE}/runs?${query}`, { headers }).then(coded<RunJournal>);
}

export function measuredTiming(run: RunLine, field: TimingField): number | null {
  return run.missing_timings?.includes(field) ? null : run[field];
}

export function seconds(ms: number | null | undefined, { locale, unit, missing }: { locale: string; unit: string; missing: string }): string {
  if (ms == null) return missing;
  const digits = ms === 0 ? 0 : ms < 1 ? 4 : ms < 10 ? 3 : ms < 10_000 ? 2 : 1;
  const formatted = (ms / 1000).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${formatted} ${unit}`;
}

/** Journal append order breaks ties for pictures finished in the same second. */
export const newestFirst = (runs: RunLine[]): RunLine[] => [...runs].reverse().sort((a, b) => b.at - a.at);

export function appliedSettings(settings: RunLine["settings"], locale?: string): { key: string; value: string }[] {
  if (settings === null) return [];
  return Object.entries(settings).map(([key, value]) => ({
    key, value: typeof value === "number" ? value.toLocaleString(locale, { maximumSignificantDigits: 21 })
      : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value),
  }));
}

export type ActivitySource = JournalLine["source"] | "any";
type NormalizedActivityLevel = JournalLine["tone"] | "neutral";
export type ActivityLevel = NormalizedActivityLevel | "any";
export type ActivityLine = Omit<JournalLine, "source" | "tone" | "text"> & {
  source?: string | null;
  tone?: string | null;
  text?: string | null;
};

export function activityLevel(line: ActivityLine): NormalizedActivityLevel {
  if (line.source !== "studio" && line.source !== "agent") return "neutral";
  switch (line.tone) {
    case "work":
    case "done":
    case "error":
    case "agent":
      return line.tone;
    default:
      return "neutral";
  }
}

export function filterActivity(lines: ActivityLine[], source: ActivitySource, level: ActivityLevel): ActivityLine[] {
  return lines.filter((line) => {
    const classifiedLevel = activityLevel(line);
    return (source === "any" || (classifiedLevel !== "neutral" && line.source === source))
      && (level === "any" || classifiedLevel === level);
  });
}
