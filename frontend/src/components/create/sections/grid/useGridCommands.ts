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
  const entries = useLora((s) => s.entries);
  const loras = entries.filter((entry) => entry.enabled);
  const group = t("create.layer.grid");
  const words = t("grid.compareWords");
  useCommands("create-grid", [
    ...fieldsNow(model).map((field) => {
      const name = "key" in field.label ? t(field.label.key) : field.label.text;
      return { id: `grid-field-${field.id}`, label: t("grid.compareField", { name }), group, run: () => compare("value", field.id) };
    }),
    { id: "grid-models", label: t("grid.compareModels"), group, disabled: !model, run: () => compare("model", "", model ? [model.id] : []) },
    ...loras.map((entry) => ({ id: `grid-lora-${entry.asset}`, label: t("grid.compareField", { name: `${t("lora.weight")} · ${entry.name}` }), group, run: () => compareLora(entry.asset) })),
    ...(["replace", "matrix", "drop"] as const).map((what) => ({ id: `grid-words-${what}`, label: `${words}: ${t(`grid.what.${what}`)}`, group, run: () => compare(what) })),
    { id: "grid-off", label: t("grid.off"), group, disabled: !on, run: () => useGrid.getState().setOn(false) },
    ...list.map((grid) => ({ id: `grid-open-${grid.id}`, label: t("grid.view.open", { name: gridName(grid, t) }), group, run: () => void useGrids.getState().open(grid.id) })),
  ]);
}
