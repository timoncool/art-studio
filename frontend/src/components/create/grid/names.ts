import type { ParseKeys, TFunction } from "i18next";
import type { GridAxis, GridView } from "../../../lib/grids";

const FIELD_KEYS: Partial<Record<string, ParseKeys>> = {
  steps: "create.steps", guidance: "create.form.guidance", sampler: "create.form.sampler", scheduler: "create.form.scheduler",
  seed: "create.seed", size: "create.size", width: "create.form.width", height: "create.form.height",
};

/** What an axis compares, in the window's words. */
export function axisTitle(axis: GridAxis, t: TFunction): string {
  switch (axis.kind) {
    case "value":
    {
      const key = FIELD_KEYS[axis.field];
      return key ? t(key) : axis.field.replace(/^raw\./, "");
    }
    case "lora_weight":
      return `${t("grid.what.lora_weight")}: ${axis.asset}`;
    case "replace":
      return `${t("grid.what.replace")}: «${axis.find}»`;
    default:
      return t(`grid.what.${axis.kind}`);
  }
}

/** A grid's name: what its first two axes compare. */
export const gridName = (view: Pick<GridView, "axes">, t: TFunction) => view.axes.slice(0, 2).map((axis) => axisTitle(axis, t)).join(" × ");
