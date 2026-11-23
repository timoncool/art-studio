import { getCoded } from "./api";

/** One line of the run journal: a picture the engines made, with what it took and what the engine applied. */
export type RunLine = {
  at: number; task: string | null; work: string; operation: string; engine: string; backend: string | null;
  model: string; quant: string | null; family: string; width: number; height: number; steps: number; seed: number;
  references: number; tuned: boolean; load_ms: number; steps_ms: number; decode_ms: number;
  peak_vram_bytes: number | null; peak_source: string | null; plan_vram_bytes: number | null; plan_seconds: number | null;
  settings: Record<string, unknown>;
};

/** The medians of one model on one quantization, engine build and size. */
export type RunSummary = {
  model: string; quant: string | null; backend: string; width: number; height: number; runs: number;
  median_step_ms: number | null; median_load_ms: number | null; median_decode_ms: number | null; median_peak_vram_bytes: number | null;
};

export type RunJournal = { runs: RunLine[]; summary: RunSummary[]; unreadable_lines: number; read_error: string | null };

export const LAST_RUNS = 20;

export const loadRuns = (last = LAST_RUNS): Promise<RunJournal> => getCoded<RunJournal>(`/runs?last=${last}`);

/** Milliseconds as seconds with one decimal; a time nobody measured is a dash. */
export function seconds(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}`;
}

/** The latest runs first, as the person wants to read them. */
export const newestFirst = (runs: RunLine[]): RunLine[] => [...runs].sort((a, b) => b.at - a.at);

/** The settings the engine applied, as short `key: value` pairs; the engine's own record of its context stays in the details. */
export function appliedSettings(settings: Record<string, unknown>): { key: string; value: string }[] {
  return Object.entries(settings).map(([key, value]) => ({ key, value: typeof value === "object" && value !== null ? JSON.stringify(value) : String(value) }));
}
