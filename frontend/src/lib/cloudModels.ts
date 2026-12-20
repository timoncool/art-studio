import { getCoded } from "./api";
import type { Operation } from "./art";

// Shared controls render only the intersection of provider fields and engine parameters.
export const cloudChoiceKeys = ["aspect_ratio", "resolution", "quality", "background", "output_format"] as const;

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

/** Available models first, then by the same name shown in the picker. */
export function sortCloudModels(forms: readonly CloudForm[]): CloudForm[] {
  const blocked = (f: CloudForm) => Number(!!f.restriction || !!f.display_only_reason);
  return [...forms].sort((a, b) => blocked(a) - blocked(b)
    || (a.name || a.model).localeCompare(b.name || b.model, undefined, { numeric: true }));
}
