import type { ModelCard } from "../../../../lib/art";
import { cellCount } from "../../../../lib/grids";
import type { Problem, Section } from "../../sections";
import Body from "./Body";
import { fieldsNow, promptNow } from "./fields";
import { axesOf, cellsOver, labelsOf } from "./logic";
import { useGrid } from "./store";
import { useCreate } from "../../createStore";
import { showComparison } from "./entry";

function problems(model: ModelCard | undefined): Problem[] {
  const { on, drafts, plan } = useGrid.getState();
  if (!on) return [];
  const open = { words: { key: "grid.fix.open" as const }, run: showComparison };
  const fields = fieldsNow(model);
  const made = axesOf(drafts, fields, promptNow());
  if ("wrong" in made) return [{ id: "grid.axis", blocks: true, words: made.wrong, fix: open }];
  const over = cellsOver(cellCount(made.axes));
  if (over) return [{ id: "grid.cells", blocks: true, words: over, fix: open }];
  if (plan.state === "refused") {
    const models = useCreate.getState().models;
    const where = plan.cell ? labelsOf(drafts, fields, promptNow(), plan.cell, (id) => models.find((card) => card.id === id)?.name ?? id) : "";
    return [{ id: "grid.refused", blocks: true, words: { key: where ? "grid.problem.cell" : "grid.problem.refused", values: { where, detail: plan.text } }, fix: open }];
  }
  if (plan.state === "ok" && plan.plan.blocked.length > 0) {
    return [{ id: "grid.blocked", blocks: false, words: { key: "grid.problem.blocked", values: { count: plan.plan.blocked.length } }, fix: open }];
  }
  return [];
}

export const section: Section = {
  id: "grid",
  order: 90,
  // the grid is no part of the recipe: the main button sends the form's recipe as the base of its cells
  contribute: (recipe) => recipe,
  summary: (model) => {
    const { on, drafts } = useGrid.getState();
    if (!on) return null;
    const made = axesOf(drafts, fieldsNow(model), promptNow());
    return "wrong" in made ? { key: "grid.summaryWrong" } : { key: "grid.summary", values: { count: cellCount(made.axes) } };
  },
  changed: () => useGrid.getState().drafts.length > 0,
  problems,
  // a past work's recipe never carries a grid
  recall: () => {},
  Body,
};
