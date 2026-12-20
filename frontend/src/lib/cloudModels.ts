import { getCoded } from "./api";
import type { Operation } from "./art";

export type CloudField = {
  key: string;
  label: string;
  type: "select" | "size" | "text" | "textarea" | "integer" | "number" | "boolean" | "media";
  options?: { value: unknown; label: string }[];
  min?: number | null;
  max?: number | null;
  advanced: boolean;
  required: boolean;
  description?: string | null;
  role?: string | null;
  default?: unknown;
};

export type CloudForm = {
  rank?: number | null;
  openrouter_modalities?: string[];
  openrouter_inputs?: string[];
  family: string;
  provider: "openrouter" | "fal" | "runware";
  model: string;
  name: string;
  description: string;
  operations: Operation[];
  fields: CloudField[];
  price: { rates: { amount: number; unit: string; label?: string | null }[]; note?: string | null };
  display_only_reason: string | null;
  restriction?: string | null;
  rankings_as_of?: string | null;
};

// Studio's cached schema, not a connection to the provider.
export const fetchCloudModels = () => getCoded<{ models: CloudForm[] }>("/cloud/models").then(data => data.models);

// Only comparable, unambiguous USD per output. Never treat a zero input
// surcharge, a missing rate or a price per token as a free image.
export function cloudPriceUsd(form: CloudForm): number | null {
  let price: number | null = null;
  if (!Array.isArray(form.price?.rates)) return null;
  for (const rate of form.price.rates) {
    if (!Number.isFinite(rate.amount) || rate.amount < 0) return null;
    if (rate.unit !== "output") {
      if (rate.amount !== 0) return null;
      continue;
    }
    if (rate.label?.trim() || (price !== null && price !== rate.amount)) return null;
    price = rate.amount;
  }
  return price;
}

export function cloudRank(form: CloudForm): number | null {
  const rank = form.rank;
  return typeof rank === "number" && Number.isInteger(rank) && rank >= 1 && rank <= 50 ? rank : null;
}

// Use the lower median for the affordable half of *eligible* models, not
// a fixed dollar threshold. Recompute for each operation's candidate set.
export function sortCloudModels(forms: readonly CloudForm[]): CloudForm[] {
  const rows = forms.map(form => ({
    form, blocked: !!form.display_only_reason || !!form.restriction,
    price: cloudPriceUsd(form), rank: cloudRank(form) ?? 51,
  }));
  const prices = rows.flatMap(row => row.blocked || row.price == null ? [] : [row.price]).sort((a, b) => a - b);
  const median = prices[Math.floor((prices.length - 1) / 2)] ?? 0;
  const group = (row: typeof rows[number]) => (row.blocked ? 3 : 0)
    + (row.price == null ? 2 : row.price <= median ? 0 : 1);
  return rows.sort((a, b) => group(a) - group(b) || a.rank - b.rank
    || (a.price ?? Infinity) - (b.price ?? Infinity) || a.form.model.localeCompare(b.form.model))
    .map(row => row.form);
}
