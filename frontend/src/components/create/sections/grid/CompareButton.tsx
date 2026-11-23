import { useTranslation } from "react-i18next";
import { Grid2x2Plus } from "lucide-react";
import { compare } from "./entry";
import type { What } from "./logic";
import { useGrid } from "./store";
import "./grid.css";

/** The button beside a control of the form: compares its values in a grid. Shown on hover and focus, and always while the field is an axis. */
export default function CompareButton({ what = "value", field = "", values = [], name }: { what?: What; field?: string; values?: unknown[]; name: string }) {
  const { t } = useTranslation();
  const on = useGrid((s) => s.drafts.some((draft) => draft.what === what && draft.field === field));
  const label = t("grid.compareField", { name });
  return (
    <button type="button" className={`cr-icon gr-compare${on ? " on" : ""}`} title={label} aria-label={label} aria-pressed={on} onClick={() => compare(what, field, values)}>
      <Grid2x2Plus size={14} />
    </button>
  );
}
