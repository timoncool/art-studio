import { useTranslation } from "react-i18next";
import { Grid2x2Plus } from "lucide-react";
import { compare, compareLora } from "./entry";
import type { What } from "./logic";
import { useGrid } from "./store";
import "./grid.css";

/**
 * The button beside a control of the form: compares its values in a grid. Shown on hover and focus, and always
 * while the control is an axis, which its title then says.
 */
export default function CompareButton({ what = "value", field = "", asset = "", values = [], name, label }: {
  what?: What; field?: string; asset?: string; values?: unknown[]; name: string; label?: string;
}) {
  const { t } = useTranslation();
  const on = useGrid((s) => s.drafts.some((draft) => draft.what === what && (what === "lora_weight" ? draft.asset === asset : what === "model" || draft.field === field)));
  const words = label ?? t("grid.compareField", { name });
  const title = on ? t("grid.isAxis", { what: words }) : words;
  return (
    <button type="button" className={`cr-icon gr-compare${on ? " on" : ""}`} title={title} aria-label={title}
      onClick={() => (what === "lora_weight" ? compareLora(asset) : compare(what, field, values))}>
      <Grid2x2Plus size={14} />
    </button>
  );
}
