import { modelLabelById } from "../../modelLabel";
import type { ModelCard } from "../../../../lib/art";
import { cellCount } from "../../../../lib/grids";
import type { Problem, Section } from "../../sections";
import Body from "./Body";
import { fieldsNow, promptNow } from "./fields";
import { axesOf, cellsOver, labelsOf } from "./logic";
import { useGrid, type GridPlanLine } from "./store";
import { currentGridPlan, useCreate } from "../../createStore";
import { showComparison } from "./entry";

function problems(model: ModelCard | undefined): Problem[] {
  const { on, drafts } = useGrid.getState();
  if (!on || useCreate.getState().mode) return [];
  const open = { words: { key: "grid.fix.open" as const }, run: showComparison };
  const fields = fieldsNow(model);
  const made = axesOf(drafts, fields, promptNow());
  if ("wrong" in made) return [{ id: "grid.axis", blocks: true, words: made.wrong, fix: open }];
  const over = cellsOver(cellCount(made.axes));
  if (over) return [{ id: "grid.cells", blocks: true, words: over, fix: open }];
  const plan = currentGridPlan();
  if (!plan || plan.state === "asking") {
    return [{ id: "grid.planning", blocks: true, words: { key: "grid.plan.asking" }, fix: open }];
  }
  return planProblems(plan, model).map((problem) => problem.fix ? problem : { ...problem, fix: open });
}

export function planProblems(plan: Extract<GridPlanLine, { state: "ok" | "refused" }>, model: ModelCard | undefined): Problem[] {
  const { drafts } = useGrid.getState();
  const { models } = useCreate.getState();
  const fields = fieldsNow(model);
  const prompt = promptNow();
  const label = (cell: number) => labelsOf(drafts, fields, prompt, cell, (id) => modelLabelById(models, id));
  if (plan.state === "refused") {
    const where = plan.cell ? label(plan.cell) : "";
    return [{
      id: "grid.refused", blocks: true,
      words: { key: where ? "grid.problem.cell" : "grid.problem.refused", values: { where, detail: plan.text } },
      fix: { words: { key: "create.prompt.retry" }, run: () => void useCreate.getState().askPlan({ keepRefusal: true }) },
    }];
  }
  return plan.plan.blocked.flatMap(({ cell, problems }) => problems.map((problem, at) => {
    return {
      id: `grid.memory.${cell}.${at}`, blocks: problem.blocks,
      words: { key: "grid.problem.cell", values: { where: label(cell), detail: problem.text } },
    };
  }));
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
