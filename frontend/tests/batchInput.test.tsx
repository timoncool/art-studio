import { describe, expect, it } from "vitest";
import { parseBatchInput } from "../src/components/scenarios/batchInput";

describe("prompt-list preview", () => {
  it("preserves quoted prompts, physical line positions and exact seeds", () => {
    const source = '\uFEFFmodel,prompt,seed,settings\r\n'
      + 'model-a,"  comma, ""quote""\r\nsecond line  ",18446744073709551615,"{""steps"":12,""guidance"":2.5}"\r\n'
      + ',next,0009007199254740993,\r\n';

    expect(parseBatchInput(source, "csv")).toEqual({
      headerErrors: [],
      launchable: true,
      rows: [
        { line: 2, prompt: '  comma, "quote"\r\nsecond line  ', seed: "18446744073709551615", model: "model-a",
          settings: { steps: 12, guidance: 2.5 }, errors: [] },
        { line: 4, prompt: "next", seed: "0009007199254740993", errors: [] },
      ],
    });
  });

  it("parses explicit plain text for files or clipboard without interpreting CSV", () => {
    expect(parseBatchInput('\uFEFFprompt,seed\r\n\r\n  "literal"  \n', "text")).toEqual({
      headerErrors: [],
      launchable: false,
      rows: [
        { line: 1, prompt: "prompt,seed", errors: [] },
        { line: 2, prompt: "", errors: [{ code: "missing_prompt" }] },
        { line: 3, prompt: '  "literal"  ', errors: [] },
      ],
    });
  });

  it("reports header problems without treating the first record as a prompt", () => {
    const result = parseBatchInput("seed,seed,extra\n1,2,value", "csv");
    expect(result.headerErrors).toEqual([
      { code: "duplicate_column", column: "seed" },
      { code: "unknown_column", column: "extra" },
      { code: "missing_column", column: "prompt" },
    ]);
    expect(result.rows.map(({ line, prompt }) => ({ line, prompt }))).toEqual([{ line: 2, prompt: "" }]);
    expect(result.launchable).toBe(false);
  });

  it("keeps all recoverable rows and reports independent validation failures", () => {
    const result = parseBatchInput('prompt,seed,settings\n'
      + 'first,18446744073709551616,"{""unknown"":true}"\n'
      + 'bad"quote,1e5,[]\n'
      + '\n'
      + '"closed"x,0,"{""steps"":-1}"\n'
      + 'valid,0,\n'
      + '"unterminated', "csv");

    expect(result.rows.map(({ line, errors }) => [line, errors.map(({ code }) => code)])).toEqual([
      [2, ["seed_out_of_range", "unsupported_setting"]],
      [3, ["malformed_quote", "invalid_seed", "invalid_settings"]],
      [4, ["row_length", "missing_prompt"]],
      [5, ["malformed_quote", "invalid_setting"]],
      [6, []],
      [7, ["malformed_quote", "row_length"]],
    ]);
    expect(result.launchable).toBe(false);
  });

  it("never marks a preview without data launchable", () => {
    expect(parseBatchInput("", "csv")).toEqual({
      headerErrors: [{ code: "missing_header" }], rows: [], launchable: false,
    });
    expect(parseBatchInput("prompt\n", "csv").launchable).toBe(false);
    expect(parseBatchInput("\uFEFF", "text").launchable).toBe(false);
  });
});
