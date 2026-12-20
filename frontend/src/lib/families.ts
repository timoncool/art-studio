import { call } from "./catalogClient";

export type Role = "diffusion" | "uncond_diffusion" | "text_encoder" | "projector" | "vae" | "preview_decoder" | "connector" | "lora";
export type Presence = "installed" | "outdated" | "unrecognised" | "missing";
export type Fit = "fits" | "fits_with_swap" | "fits_with_offload" | "does_not_fit" | "no_card";
export type CompatState = "works" | "installs_wont_run" | "not_supported";
export type FormatId = "full" | "fp8" | "q8" | "q5" | "q4";
export type Need = { resident_bytes: number; swap_bytes: number };
export type Offload = { card_bytes: number; ram_bytes: number };
export type Compat = { state: CompatState; reason: string; text: string };
export type Licence = { name: string | null; url: string | null };
export type Access = "open" | "on_request";

export type PartFile = {
  id: string; name: string; role: Role; slot: string | null; quant: string | null; bytes: number;
  file: string; presence: Presence; required: boolean;
  selection_id?: string;
};
export type Variant = {
  quant: string; format: FormatId; bytes: number; files: PartFile[]; need: Need; fit: Fit; offload: Offload | null;
  installed: boolean; picked: boolean;
};
export type Slot = {
  slot: string; role: Role; label: string; required: boolean; one_of: string | null; default: boolean;
  encoder: { kind: string; width: number } | null;
  choices: PartFile[];
};
export type Pick = { quant: string; reason: string; text: string; fit: Fit; need: Need; offload: Offload | null };
export type Blocking = { slot: string; text: string };
export type Defaults = { steps: number | null; guidance: number | null; sampler: string | null; width: number | null; height: number | null; size_multiple: number | null };

export type PlatformSelection = {
  platform: string; release: string; build: string; status: "published_match" | "unverified";
};

export type RecordedSelection = Omit<PlatformSelection, "status"> & {
  components: string[]; modes: string[]; source: string; hardware: string; width: number; height: number;
  identity: { component_ids: Record<string, string> } | null;
  step_range: { min: number; max: number } | null;
};

export type SelectionRow = {
  quant: string | null; bytes: number | null; need: Need | null;
  configuration: "selected" | "plan" | null; parts: PartFile[];
  licence: Licence; access: Access; original_access: Access | null; default_steps: number | null;
  edit_claims: string[]; control_claims: string[]; lora_enabled_here: boolean; lora_weight: number;
  platforms: PlatformSelection[]; recorded: RecordedSelection[];
};

export type CataloguePreset = { name: string; steps?: number | null; guidance?: number | null; sampler?: string | null; scheduler?: string | null };
export type Edition = {
  community?: boolean; published: string; billions: number; repo: string;
  weights: { label: string; files: string[]; bytes: number; repo?: string; gated?: boolean }[];
  featured: { thumbnail?: string; name: string; downloads: number; likes: number; id: string; version?: string }[];
};

export type FamilyView = {
  edition?: Edition;
  presets?: CataloguePreset[];
  optional_files?: PartFile[];
  search_names?: string[];
  id: string; name: string; engine: string; compat: Compat; licence: Licence; access: Access; original_access: Access | null;
  can: string[]; defaults: Defaults; lora_weight: number;
  memory_min_bytes: number | null;
  variants: Variant[]; slots: Slot[]; pick: Pick | null;
  selection?: SelectionRow[];
  files: PartFile[]; files_total: number; files_on_disk: number; complete: boolean;
  missing: PartFile[]; missing_bytes: number; blocking: Blocking[];
};
export type ModelTerms = { id: string; name: string; licence: Licence; access: Access; original_access: Access | null };

export type SetView = {
  category_labels?: Record<string, string>;
  id: string; name: string; role: string; role_text: string; families: string[]; for_gb: { from: number; with_swap_from: number };
  compat: Compat; wont_run: string[]; recommended: boolean; fit: Fit | null;
  total_bytes?: number | null; // Older servers omit this field; null means the set is not fully listed.
  files_total: number; files_on_disk: number; complete: boolean; missing: PartFile[]; missing_bytes: number;
  unrecognised_text?: string | null;
};

export function setSizes(set: { total_bytes?: number | null; missing_bytes: number; complete: boolean; unrecognised_text?: string | null }) {
  const { total_bytes, missing_bytes, unrecognised_text } = set;
  const total = typeof total_bytes === "number" && Number.isSafeInteger(total_bytes) && total_bytes > 0 ? total_bytes : null;
  const missing = (total_bytes === undefined || total !== null) && Number.isSafeInteger(missing_bytes)
    && (missing_bytes > 0 || (missing_bytes === 0 && set.complete && unrecognised_text === null))
    && (total === null || missing_bytes <= total) ? missing_bytes : null;
  return { total, missing, blockedText: unrecognised_text };
}

export type FormatView = { id: FormatId; text: string };
export type Overview = {
  schema_version: number; revision: number; updated: string | null; origin: "shipped" | "fetched"; checked_at: number | null;
  refused: { code: string; detail: string } | null;
  vram_bytes: number; recommended_set: string | null; formats: FormatView[]; lora_any_format: string;
  families: FamilyView[]; sets: SetView[];
  on_disk_bytes: number; free_bytes: number | null; url: string; offline: boolean;
};

export type AccessoryDownload = { family: string; quant?: string; only: [string]; bytes: number; name: string };
export type InstallAsk = { family?: string; set?: string; quant?: string; only?: string[]; update?: boolean };
export type WontRun = { family: string; state: CompatState; reason: string; text: string };
export type Installed =
  | { installed: true; outdated: { files: string[]; text: string | null }; wont_run: WontRun[] }
  | { download: unknown; ids: string[]; bytes: number; free_bytes: number | null; outdated: { files: string[]; text: string | null }; unrecognised: { files: string[]; text: string | null }; wont_run: WontRun[] };

export const familiesApi = {
  overview: () => call<Overview>("/families"),
  install: (ask: InstallAsk) => call<Installed>("/families/install", { method: "POST", body: JSON.stringify(ask) }),
  refresh: () => call<{ taken: string; revision: number }>("/families/refresh", { method: "POST" }),
};
