import type { MemoryProblem, QueueTaskStatus, Recipe } from "./art";

/** One axis of a comparison grid as the service takes it (`grids::Axis`). */
export type GridAxis =
  | { kind: "value"; field: string; values?: (number | string)[]; range?: GridRange }
  | { kind: "model"; values: string[] }
  | { kind: "lora_weight"; asset: string; values?: number[]; range?: GridRange }
  | { kind: "replace"; find: string; values: string[] }
  | { kind: "matrix"; fragments: string[] }
  | { kind: "drop"; fragments: string[] };
export type GridRange = { from: number; to: number; step: number };
export type GridOrder = { base: Recipe; axes: GridAxis[]; project?: string };

/** What `POST /grids/plan` answers: the cells, the header of each axis, the seed they share, their time and memory. */
export type GridPlan = {
  cells: number; labels: string[][]; reset: string[]; seed: number; seconds: number; seconds_unknown: number;
  vram_bytes: number; ram_bytes: number; model_loads: number; blocked: { cell: number; problems: MemoryProblem[] }[];
};
/** A cell's status is its task's; `gone` when the queue no longer knows the task. */
export type GridCellStatus = QueueTaskStatus | "gone";
export type GridCell = {
  at: number[]; task: string | null; status: GridCellStatus; work?: string; pct?: number; eta_s?: number; position?: number;
  error?: string; error_text?: string; seed?: number;
  /** What the cell's recipe sets: a model axis leaves the size to the model, so it may be absent. */
  model?: string; prompt?: string; width?: number; height?: number; steps?: number;
};
export type GridView = {
  id: string; created_at: number; project: string | null; base: Recipe; axes: GridAxis[]; reset: string[]; labels: string[][];
  live: boolean; counts: Record<string, number>; cells: GridCell[];
};
export type GridSummary = {
  id: string; created_at: number; project: string | null; cells: number; tasks: string[]; axes: GridAxis[]; labels: string[][]; model: string; prompt: string;
  broken?: string;
};

/** The most values an axis takes and the most cells a grid has, as the service holds them. */
export const MOST_VALUES = 12;
export const MOST_CELLS = 256;
export const MOST_AXES = 3;

/** Numbers typed for an axis, separated by commas, semicolons or spaces; the decimal mark is a point, as in A1111's grids. */
export function parseNumbers(text: string): { values: number[]; wrong: string[] } {
  const words = text.split(/[,;\s]+/).filter(Boolean);
  const values: number[] = [];
  const wrong: string[] = [];
  for (const word of words) {
    const value = Number(word);
    if (Number.isFinite(value)) values.push(value);
    else wrong.push(word);
  }
  return { values, wrong };
}

/** Words typed for an axis, one value a line: prompts have commas of their own. Empty lines are left out. */
export function parseLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** The values of a range from `from` to `to` by `step`, as the service expands it; empty for a range that goes nowhere. */
export function rangeValues(range: GridRange): number[] {
  const { from, to, step } = range;
  if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || step === 0 || (to - from) / step < 0) return [];
  const decimals = Math.max(...[from, to, step].map((value) => (String(value).split(".")[1] ?? "").length));
  const count = Math.floor((to - from) / step + 1e-9) + 1;
  return Array.from({ length: Math.min(count, MOST_VALUES + 1) }, (_, index) => Number((from + index * step).toFixed(decimals)));
}

/** How many values an axis has, as far as the window can tell before the service expands it. */
export function axisCount(axis: GridAxis): number {
  switch (axis.kind) {
    case "value":
    case "lora_weight":
      return axis.range ? rangeValues(axis.range).length : (axis.values?.length ?? 0);
    case "model":
      return axis.values.length;
    case "replace":
      return axis.values.length + 1;
    case "matrix":
      return 2 ** axis.fragments.length;
    case "drop":
      return axis.fragments.length + 1;
  }
}

export function cellCount(axes: GridAxis[]): number {
  return axes.reduce((total, axis) => total * axisCount(axis), axes.length ? 1 : 0);
}

/** A page of a grid laid out: the first axis over the columns, the second beside the rows, the third as pages. */
export type GridPage = { columns: string[]; rows: string[]; cells: (GridCell | null)[][] };

export function pageCount(view: Pick<GridView, "labels">): number {
  return view.labels[2]?.length ?? 1;
}

export function layoutPage(view: Pick<GridView, "labels" | "cells">, page: number): GridPage {
  const columns = view.labels[0] ?? [];
  const rows = view.labels[1] ?? [""];
  const cells: (GridCell | null)[][] = rows.map(() => columns.map(() => null));
  for (const cell of view.cells) {
    if ((cell.at[2] ?? 0) !== page) continue;
    const [column, row = 0] = cell.at;
    if (cells[row] && column < columns.length) cells[row][column] = cell;
  }
  return { columns, rows, cells };
}

/** How far a grid has come: cells made, failed, and the cells it has. */
export function progress(view: Pick<GridView, "cells">): { done: number; failed: number; total: number } {
  const done = view.cells.filter((cell) => cell.status === "done").length;
  const failed = view.cells.filter((cell) => cell.status === "failed").length;
  return { done, failed, total: view.cells.length };
}
