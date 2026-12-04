import { describe, expect, it } from "vitest";
import { moveIn } from "../src/components/create/grid/tableKeys";
import { axisOf, blank, fieldsFor, labelsOf } from "../src/components/create/sections/grid/logic";
import type { ModelCard, ParamSpec } from "../src/lib/art";
import { axisCount, cellCount, layoutPage, pageCount, parseLines, parseNumbers, progress, rangeValues, type GridCell } from "../src/lib/grids";

describe("the values typed for an axis", () => {
  it("reads numbers separated by commas, semicolons or spaces and names what is not a number", () => {
    expect(parseNumbers("8, 16,32; 4.5  x")).toEqual({ values: [8, 16, 32, 4.5], wrong: ["x"] });
    expect(parseNumbers("  ")).toEqual({ values: [], wrong: [] });
  });

  it("reads words one value a line, since a prompt has commas of its own", () => {
    expect(parseLines("a red fox, snow\n\n  a wolf \r\n")).toEqual(["a red fox, snow", "a wolf"]);
  });

  it("expands a range as the service does, without drifting decimals", () => {
    expect(rangeValues({ from: 1, to: 2, step: 0.25 })).toEqual([1, 1.25, 1.5, 1.75, 2]);
    expect(rangeValues({ from: 0.1, to: 0.3, step: 0.1 })).toEqual([0.1, 0.2, 0.3]);
    expect(rangeValues({ from: 30, to: 10, step: -10 })).toEqual([30, 20, 10]);
    expect(rangeValues({ from: 1, to: 5, step: 0 })).toEqual([]);
    expect(rangeValues({ from: 5, to: 1, step: 1 })).toEqual([]);
    expect(rangeValues({ from: 0, to: 1000, step: 1 }).length).toBe(13);
  });

  it("counts the cells: a matrix doubles with each fragment, a replace and a word check add the prompt as it is", () => {
    expect(axisCount({ kind: "matrix", fragments: ["a", "b", "c"] })).toBe(8);
    expect(axisCount({ kind: "drop", fragments: ["a", "b"] })).toBe(3);
    expect(axisCount({ kind: "replace", find: "fox", values: ["wolf"] })).toBe(2);
    expect(cellCount([{ kind: "value", field: "steps", range: { from: 4, to: 12, step: 4 } }, { kind: "model", values: ["a", "b"] }])).toBe(6);
    expect(cellCount([])).toBe(0);
  });
});

describe("axes for model parameters", () => {
  function compare(kind: ParamSpec["kind"], values: string[], required = false) {
    const param: ParamSpec = { key: "setting", kind, required, default: null, min: null, max: null, step: null, choices: ["a", "b"] };
    const model = { defaults: { guidance: null, sampler: null }, params: [param] } as ModelCard;
    const fields = fieldsFor(model, { samplers: [], schedulers: [] });
    return axisOf({ ...blank(1, "value", "raw.setting"), values }, fields, "");
  }

  it.each<{ kind: ParamSpec["kind"]; input: string[]; expected: unknown[] }>([
    { kind: "bool", input: ["true", "false"], expected: [true, false] },
    { kind: "text", input: ["", "   ", " true, false "], expected: ["", "   ", " true, false "] },
    { kind: "color", input: ["#38ad0F"], expected: ["#38ad0F"] },
    { kind: "multi_select", input: ['["a","b"]'], expected: [["a", "b"]] },
    { kind: "palette", input: ['[{"color":"#ff0000","weight":0.5}]'], expected: [[{ color: "#ff0000", weight: 0.5 }]] },
    { kind: "rectangle", input: ['{"x":0,"y":0,"w":1,"h":1}'], expected: [{ x: 0, y: 0, w: 1, h: 1 }] },
    { kind: "area", input: ['[{"x":0,"y":0,"w":1,"h":1}]'], expected: [[{ x: 0, y: 0, w: 1, h: 1 }]] },
  ])("keeps $kind values in their declared wire representation", ({ kind, input, expected }) => {
    expect(compare(kind, input)).toEqual({ axis: { kind: "value", field: "raw.setting", values: expected } });
  });

  it.each<{ kind: ParamSpec["kind"]; text: string }>([
    { kind: "bool", text: '"true"' },
    { kind: "int", text: "1.5" },
    { kind: "choice", text: "c" },
    { kind: "color", text: "#123" },
    { kind: "multi_select", text: '["a","a"]' },
    { kind: "palette", text: '[{"color":"#ff0000","weight":2}]' },
    { kind: "rectangle", text: '{"x":0,"y":0,"w":1' },
    { kind: "area", text: '[{"x":0,"y":0,"w":0,"h":1}]' },
  ])("refuses incompatible $kind input", ({ kind, text }) => {
    expect(compare(kind, [text])).toEqual({ wrong: { key: "create.launch.problem.refused", values: { text } } });
  });

  it("refuses blank required text even when the other value is valid", () => {
    expect(compare("text", ["valid", "   "], true)).toEqual({
      wrong: { key: "create.launch.problem.refused", values: { text: "   " } },
    });
  });

  it("names a structured cell value as JSON", () => {
    const field = "raw.region";
    const param: ParamSpec = { key: "region", kind: "rectangle", default: null, min: null, max: null, step: null, choices: [] };
    const value = '{"x":0,"y":0,"w":1,"h":1}';
    expect(labelsOf([{ ...blank(1, "value", field), values: [value] }], [
      { id: field, kind: "rectangle", param, label: { text: "region" } },
    ], "", 1)).toBe(value);
  });
});

describe("a grid laid out", () => {
  const cell = (at: number[], status: GridCell["status"] = "done"): GridCell => ({ at, task: `t${at.join("")}`, status });
  const view = {
    labels: [["8", "16"], ["fox", "wolf"], ["a", "b"]],
    cells: [cell([0, 0, 0]), cell([1, 0, 0], "running"), cell([0, 1, 0], "failed"), cell([1, 1, 0]), cell([0, 0, 1]), cell([1, 0, 1]), cell([0, 1, 1]), cell([1, 1, 1], "queued")],
  };

  it("puts the first axis over the columns, the second beside the rows and the third on pages", () => {
    expect(pageCount(view)).toBe(2);
    const second = layoutPage(view, 1);
    expect(second.columns).toEqual(["8", "16"]);
    expect(second.rows).toEqual(["fox", "wolf"]);
    expect(second.cells[1][1]?.status).toBe("queued");
    expect(layoutPage(view, 0).cells[0][1]?.status).toBe("running");
  });

  it("lays a grid of one axis out as one row, and leaves a cell the service did not name empty", () => {
    const one = layoutPage({ labels: [["a", "b", "c"]], cells: [cell([0]), cell([2])] }, 0);
    expect(one.rows).toEqual([""]);
    expect(one.cells[0].map((found) => found?.at ?? null)).toEqual([[0], null, [2]]);
    expect(pageCount({ labels: [["a"]] })).toBe(1);
  });

  it("counts the cells made and failed", () => {
    expect(progress(view)).toEqual({ done: 5, failed: 1, total: 8 });
  });
});

describe("the keys of a grid's table", () => {
  it("moves by the arrows and stops at the edges, Home and End go to the ends of the row", () => {
    // 3 columns × 2 rows: 0 1 2 / 3 4 5
    expect(moveIn("ArrowRight", 1, 3, 2)).toBe(2);
    expect(moveIn("ArrowRight", 2, 3, 2)).toBe(2);
    expect(moveIn("ArrowDown", 1, 3, 2)).toBe(4);
    expect(moveIn("ArrowDown", 4, 3, 2)).toBe(4);
    expect(moveIn("ArrowUp", 1, 3, 2)).toBe(1);
    expect(moveIn("ArrowLeft", 3, 3, 2)).toBe(3);
    expect(moveIn("Home", 5, 3, 2)).toBe(3);
    expect(moveIn("End", 3, 3, 2)).toBe(5);
    expect(moveIn("a", 3, 3, 2)).toBeNull();
  });
});

describe("where a refused cell stands", () => {
  const fields = [{ id: "steps", kind: "number" as const, label: { text: "steps" } }];
  it("counts the cells with the first axis changing fastest, as the service does, and names models by their names", () => {
    const steps = { ...blank(1, "value", "steps"), values: ["8", "16"] };
    const models = { ...blank(2, "model"), values: ["klein", "krea"] };
    const name = (id: string) => ({ klein: "FLUX.3 Klein", krea: "Krea 2" })[id] ?? id;
    expect(labelsOf([steps, models], fields, "a fox", 1, name)).toBe("8 × FLUX.3 Klein");
    expect(labelsOf([steps, models], fields, "a fox", 2, name)).toBe("16 × FLUX.3 Klein");
    expect(labelsOf([steps, models], fields, "a fox", 3, name)).toBe("8 × Krea 2");
  });
});
