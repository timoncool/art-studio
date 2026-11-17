import { BASE, WINDOW_ID } from "./api";
import { CatalogFailure } from "./catalog";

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

/** A file of a model as the catalogue lists it. */
export type PartFile = {
  /** The id of the download. */
  id: string; name: string; role: Role; slot: string | null; quant: string | null; bytes: number;
  file: string; presence: Presence; required: boolean;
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

export type FamilyView = {
  id: string; name: string; engine: string; compat: Compat; licence: Licence; access: Access; original_access: Access | null;
  can: string[]; defaults: Defaults; lora_weight: number;
  /** The least memory a quantization of the model draws on. */
  memory_min_bytes: number | null;
  variants: Variant[]; slots: Slot[]; pick: Pick | null;
  files: PartFile[]; files_total: number; files_on_disk: number; complete: boolean;
  missing: PartFile[]; missing_bytes: number; blocking: Blocking[];
};
export type SetView = {
  id: string; name: string; role: string; role_text: string; families: string[]; for_gb: { from: number; with_swap_from: number };
  compat: Compat; wont_run: string[]; recommended: boolean; fit: Fit | null;
  files_total: number; files_on_disk: number; complete: boolean; missing: PartFile[]; missing_bytes: number;
};
export type FormatView = { id: FormatId; text: string };
export type Overview = {
  schema_version: number; revision: number; updated: string | null; origin: "shipped" | "fetched"; checked_at: number | null;
  refused: { code: string; detail: string } | null;
  vram_bytes: number; recommended_set: string | null; formats: FormatView[]; lora_any_format: string;
  families: FamilyView[]; sets: SetView[];
  on_disk_bytes: number; free_bytes: number | null; url: string; offline: boolean;
};

/** What an install of a family or a set is asked for. */
export type InstallAsk = { family?: string; set?: string; quant?: string; only?: string[]; update?: boolean };
export type WontRun = { family: string; state: CompatState; reason: string; text: string };
export type Installed =
  | { installed: true; outdated: { files: string[]; text: string | null }; wont_run: WontRun[] }
  | { download: unknown; ids: string[]; bytes: number; free_bytes: number | null; outdated: { files: string[]; text: string | null }; unrecognised: { files: string[]; text: string | null }; wont_run: WontRun[] };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    let body: { error?: string; code?: string; detail?: string; details?: Record<string, unknown> };
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    throw new CatalogFailure(body.error ?? body.code ?? `http_${response.status}`, body.detail ?? text, body.details ?? {});
  }
  return JSON.parse(text) as T;
}

export const familiesApi = {
  overview: () => call<Overview>("/families"),
  install: (ask: InstallAsk) => call<Installed>("/families/install", { method: "POST", body: JSON.stringify(ask) }),
  refresh: () => call<{ taken: string; revision: number }>("/families/refresh", { method: "POST" }),
};
