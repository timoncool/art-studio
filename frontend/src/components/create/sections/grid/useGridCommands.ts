import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../../lib/art";
import { useCommands } from "../../../../lib/commands";
import { useGrids } from "../../grid/gridsStore";
import { gridName } from "../../grid/names";
import { compare, compareLora } from "./entry";
import { useLora } from "../lora/store";
import { fieldsNow } from "./fields";
import { useGrid } from "./store";

/** Comparing and the grids made as commands of the palette, while the Create screen is open. */
export function useGridCommands(model: ModelCard | undefined): void {
  const { t } = useTranslation();
  const on = useGrid((s) => s.on);
  const list = useGrids((s) => s.list);
  const shown = useGrids((s) => (s.shown ? s.views[s.shown] ?? null : null));
  const drafts = useGrid((s) => s.drafts.length);
  const interrupted = shown?.cells.filter((cell) => cell.status === "interrupted").length ?? 0;
  const failed = shown?.cells.filter((cell) => cell.status === "failed").length ?? 0;
  const made = shown?.cells.filter((cell) => cell.status === "done").length ?? 0;
  const entries = useLora((s) => s.entries);
  const loras = entries.filter((entry) => entry.enabled);
  const group = t("create.layer.grid");
  const words = t("grid.compareWords");
  useCommands("create-grid", model?.place === "cloud" ? [] : [
    ...fieldsNow(model).map((field) => {
      const name = "key" in field.label ? t(field.label.key) : field.label.text;
      return { id: `grid-field-${field.id}`, label: t("grid.compareField", { name }), group, run: () => compare("value", field.id) };
    }),
    { id: "grid-models", label: t("grid.compareModels"), group, disabled: !model, run: () => compare("model", "", model ? [model.id] : []) },
    ...loras.map((entry) => ({ id: `grid-lora-${entry.asset}`, label: t("grid.compareField", { name: `${t("lora.weight")} · ${entry.name}` }), group, run: () => compareLora(entry.asset) })),
    ...(["replace", "matrix", "drop"] as const).map((what) => ({ id: `grid-words-${what}`, label: `${words}: ${t(`grid.what.${what}`)}`, group, run: () => compare(what) })),
    { id: "grid-off", label: t("grid.off"), group, disabled: !on, run: () => useGrid.getState().setOn(false) },
    { id: "grid-add-axis", label: t("grid.addAxis"), group, disabled: drafts >= 3, run: () => compare("value") },
    ...(shown ? [
      { id: "grid-stop-after", label: `${t("grid.view.stop")}: ${t("grid.view.stopAfter")}`, group, disabled: !shown.live, run: () => void useGrids.getState().stop(shown.id, "after_current") },
      { id: "grid-stop-now", label: `${t("grid.view.stop")}: ${t("grid.view.stopNow")}`, group, disabled: !shown.live, run: () => void useGrids.getState().stop(shown.id, "now") },
      { id: "grid-continue", label: t("grid.view.continue", { count: interrupted }), group, disabled: interrupted === 0, run: () => void useGrids.getState().resume(shown.id) },
      { id: "grid-retry", label: t("grid.view.retry", { count: failed }), group, disabled: failed === 0, run: () => void useGrids.getState().retry(shown.id) },
      { id: "grid-save", label: t("grid.view.save"), group, disabled: made === 0, run: () => void useGrids.getState().savePicture(shown.id, useGrids.getState().page) },
      { id: "grid-close", label: t("grid.view.close"), group, run: () => useGrids.getState().close() },
    ] : []),
    ...list.map((grid) => ({ id: `grid-open-${grid.id}`, label: t("grid.view.open", { name: gridName(grid, t) }), group, run: () => void useGrids.getState().open(grid.id) })),
  ]);
}
