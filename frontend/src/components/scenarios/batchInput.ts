import type { Settings } from "../create/form/settings";

type Column = "prompt" | "seed" | "model" | "settings";
type Setting = Exclude<keyof Settings, "raw">;
type BatchSettings = Partial<{ steps: number; guidance: number; sampler: string; scheduler: string }>;

export type BatchInputError =
  | { code: "missing_header" | "malformed_quote" | "missing_prompt" | "invalid_seed" | "seed_out_of_range" | "invalid_settings" }
  | { code: "unknown_column" | "duplicate_column" | "missing_column"; column: string }
  | { code: "row_length"; expected: number; actual: number }
  | { code: "unsupported_setting" | "invalid_setting"; setting: string };

export type BatchInputRow = {
  line: number;
  prompt: string;
  seed?: string;
  model?: string;
  settings?: BatchSettings;
  errors: BatchInputError[];
};

export type BatchInputPreview = {
  headerErrors: BatchInputError[];
  rows: BatchInputRow[];
  launchable: boolean;
};

type CsvRecord = { line: number; cells: string[]; errors: BatchInputError[] };
const columns: readonly Column[] = ["prompt", "seed", "model", "settings"];
const settings: readonly Setting[] = ["steps", "guidance", "sampler", "scheduler"];
const maxSeed = "18446744073709551615";

function readCsv(source: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let line = 1;
  let startLine = 1;
  let cells: string[] = [];
  let value = "";
  let state: "start" | "unquoted" | "quoted" | "closed" = "start";
  let malformed = false;

  for (const { 0: token } of source.matchAll(/\r\n|[\s\S]/gu)) {
    if (state === "quoted") {
      if (token === '"') state = "closed";
      else value += token;
    } else if (token === ",") {
      cells.push(value);
      value = "";
      state = "start";
    } else if (token === "\r\n" || token === "\n" || token === "\r") {
      records.push({ line: startLine, cells: [...cells, value], errors: malformed ? [{ code: "malformed_quote" }] : [] });
      cells = [];
      value = "";
      state = "start";
      malformed = false;
      startLine = line + 1;
    } else if (state === "start" && token === '"') {
      state = "quoted";
    } else if (state === "closed" && token === '"') {
      value += token;
      state = "quoted";
    } else {
      if (state === "closed" || token === '"') malformed = true;
      value += token;
      state = "unquoted";
    }
    if (token === "\r\n" || token === "\n" || token === "\r") line++;
  }
  if (cells.length || state !== "start") {
    records.push({
      line: startLine,
      cells: [...cells, value],
      errors: malformed || state === "quoted" ? [{ code: "malformed_quote" }] : [],
    });
  }
  return records;
}

function readSettings(source: string, errors: BatchInputError[]): BatchSettings | undefined {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    errors.push({ code: "invalid_settings" });
    return undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    errors.push({ code: "invalid_settings" });
    return undefined;
  }
  const parsed: BatchSettings = {};
  for (const [setting, entry] of Object.entries(value)) {
    if (!settings.some((known) => known === setting)) {
      errors.push({ code: "unsupported_setting", setting });
    } else if (setting === "steps" && typeof entry === "number" && Number.isSafeInteger(entry) && entry > 0) {
      parsed.steps = entry;
    } else if (setting === "guidance" && typeof entry === "number" && Number.isFinite(entry)) {
      parsed.guidance = entry;
    } else if ((setting === "sampler" || setting === "scheduler") && typeof entry === "string" && entry.trim()) {
      parsed[setting] = entry;
    } else {
      errors.push({ code: "invalid_setting", setting });
    }
  }
  return parsed;
}

export function parseBatchInput(input: string, mode: "csv" | "text"): BatchInputPreview {
  const source = input.replace(/^\uFEFF/u, "");
  const headerErrors: BatchInputError[] = [];
  let rows: BatchInputRow[];
  if (mode === "text") {
    const lines = source.split(/\r\n|\n|\r/u);
    if (lines.at(-1) === "") lines.pop();
    rows = lines.map((prompt, index) => ({
      line: index + 1,
      prompt,
      errors: prompt.trim() ? [] : [{ code: "missing_prompt" }],
    }));
  } else {
    const [header, ...records] = readCsv(source);
    if (!header) return { headerErrors: [{ code: "missing_header" }], rows: [], launchable: false };
    headerErrors.push(...header.errors);
    const indices = new Map<Column, number>();
    header.cells.forEach((cell, index) => {
      const name = cell.trim();
      const column = columns.find((known) => known === name);
      if (!column) headerErrors.push({ code: "unknown_column", column: name });
      else if (indices.has(column)) headerErrors.push({ code: "duplicate_column", column });
      else indices.set(column, index);
    });
    if (!indices.has("prompt")) headerErrors.push({ code: "missing_column", column: "prompt" });

    rows = records.map(({ line, cells, errors }) => {
      if (cells.length !== header.cells.length) {
        errors.push({ code: "row_length", expected: header.cells.length, actual: cells.length });
      }
      const cellFor = (column: Column) => {
        const index = indices.get(column);
        return index === undefined || index >= cells.length ? "" : cells[index];
      };
      const row: BatchInputRow = { line, prompt: cellFor("prompt"), errors };
      if (!row.prompt.trim()) errors.push({ code: "missing_prompt" });
      const seed = cellFor("seed").trim();
      if (seed) {
        const magnitude = seed.replace(/^0+/u, "");
        if (/[^0-9]/u.test(seed)) errors.push({ code: "invalid_seed" });
        else if (magnitude.length > maxSeed.length || (magnitude.length === maxSeed.length && magnitude > maxSeed)) {
          errors.push({ code: "seed_out_of_range" });
        } else row.seed = seed;
      }
      const model = cellFor("model").trim();
      if (model) row.model = model;
      const settingSource = cellFor("settings").trim();
      if (settingSource) row.settings = readSettings(settingSource, errors);
      return row;
    });
  }
  return { headerErrors, rows, launchable: headerErrors.length === 0 && rows.length > 0 && rows.every(({ errors }) => !errors.length) };
}
