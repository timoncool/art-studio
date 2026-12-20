import { paidTask } from "./cloudTask";
import { BASE, WINDOW_ID } from "./api";
import { outputHeaders } from "./outputFolder";
import { jobFollower, type JobRow } from "./jobFollower";
import type { UpscaleRequest } from "../components/upscale/upscaleState";
import type { TimingStep } from "./runPeak";
import type { GridOrder, GridPlan, GridSummary, GridView } from "./grids";
import type { Role } from "./families";

export type HiresProfile = { scale: number; denoise: number; steps: number };

/** What a model family can do through its engine: the zero value can do nothing. */
export type Caps = {
  batch_size?: number;
  create: boolean; refine: boolean; mask: "none" | "native"; edit_by_words: boolean; references: number;
  /** The strongest a refine may be, from 0 to 1; null or absent lets it go to 1. The service refuses a refine above it. */
  max_refine_strength?: number | null;
  /** Opt-in second pass for an existing image; ordinary requests do not apply it. */
  hires_profile?: HiresProfile;
  required_reference?: string;
  required_mask?: string;
  lora: boolean; negative_prompt: boolean; preview: boolean; cancel: boolean; upscale: boolean;
};
export type SizeRule = { min_side: number; max_side: number; multiple: number; max_pixels: number };
export type MissingModelPart = {
  slot: string;
  label: string;
  role: Role;
  requirement: "required" | "one_of" | "optional";
  reason: "missing_file" | "unrecognised" | "saved_choice_unavailable" | "no_catalogue_file";
  download: { family: string; quant: string; only: [string]; bytes: number } | null;
};
export type ModelCard = {
  id: string; name: string; engine: string; engine_name: string; family: string; place: "local" | "cloud";
  /** Reported by the region backend. Older services expose only caps. */
  inpaint?: "dedicated" | "latent" | "software";
  unavailable: { code: string; detail: string } | null;
  /** Missing parts of the effective quantization on this card. Older services omit this field. */
  model_parts?: { quant: string; missing: MissingModelPart[]; reference_downloads?: import("./families").AccessoryDownload[] };
  /** Ids of the downloads (components of /setup/status) the model consists of. */
  components: string[];
  caps: Caps;
  defaults: { width: number; height: number; steps: number; guidance: number | null; sampler: string | null; scheduler: string | null };
  size: SizeRule;
  /** The settings of the family beyond the normalised ones; a recipe carries their values in `raw`. */
  params: ParamSpec[];
  /** What the model predicts at a step; absent while the service does not say it. */
  prediction?: "eps" | "v" | "flow";
};
/** One setting a family describes as data (`ParamSpec` of the engine contract): the form draws a control for it. */
export type ParamSpec = {
  key: string;
  kind: "int" | "float" | "bool" | "choice" | "text" | "multi_select" | "color" | "palette" | "rectangle" | "area";
  min: number | null; max: number | null; step: number | null; default: unknown; choices: string[];
  label?: Record<string, string>;
  hint?: Record<string, string>;
  visible_if?: ParamPredicate;
  enabled_if?: ParamPredicate;
  required?: boolean;
};
type ParamPredicate = { key: string; equals: boolean | number | string | null };
export type Operation = "create" | "refine" | "fill" | "edit" | "upscale" | "extend";
/** Pixels added on each side of the source by an extension. */
export type Sides = { left: number; right: number; top: number; bottom: number };
/** A picture a recipe names: a work of the library or an uploaded input, by id. */
export type PictureRef = { work?: string; input?: string };
/** A picture kept as an input of the library, with its size. */
export type Input = { id: string; width: number; height: number };
/** A LoRA by the id of its installed asset; an absent weight is the asset's own. */
export type LoraRef = { asset: string; weight?: number };
/** The request as the service takes it (`Recipe` of `create/recipe.rs`); an unknown field is refused there. */
export type Recipe = {
  model: string; operation?: Operation; prompt?: string; negative?: string;
  width?: number; height?: number; steps?: number; seed?: number; count?: number;
  auto_batch?: boolean; batch_count?: number; batch_size?: number; seed_mode?: "random" | "up" | "locked";
  guidance?: number; sampler?: string; scheduler?: string;
  source?: { work?: string; input?: string; of?: string; strength?: number }; mask?: PictureRef;
  upscale?: { factor: number }; extend?: Sides; extend_context?: number;
  references?: PictureRef[]; loras?: LoraRef[]; raw?: Record<string, unknown>;
  /** Ids of styles that wrap the prompt when the pictures are queued, the first innermost. */
  styles?: string[];
  /** `random` writes each picture's text from its seed, `all` takes the ways the prompt can be written in order; the service default is `random`. */
  variants?: "random" | "all";
  /** The typed prompt; either template marks both texts as final for exact repetition. */
  template?: string;
  /** The typed Avoid when it differs from the effective negative; an empty string means it was left blank. */
  negative_template?: string;
};
export type Plan = { fit: "fits" | "with_offload" | "does_not_fit"; vram_bytes: number; ram_bytes: number; seconds: number | null; strategy: string };
/** One way out of a memory problem (`Exit` of `engines/advice.rs`): `kind` says which field the click applies. */
export type MemoryExit = {
  /** Seconds of a picture after the exit, where a run on this computer measured them. */
  seconds?: number; text: string;
} & (
  | { kind: "weights_to_ram" | "weights_from_disk"; setting: { key: string; value: string } }
  | { kind: "smaller_size"; size: Size }
  /** `setting` chooses the quantization for the family; it is downloaded first when not `installed`. */
  | { kind: "smaller_quant"; setting: { key: string; value: string }; quant: { family: string; quant: string; bytes: number; installed: boolean } }
  | { kind: "tiled_decode"; raw: { key: string; value: unknown } }
);
/** What stops a picture for lack of memory: which memory, when, and the ways out. */
export type MemoryProblem = {
  code: "model_larger_than_card" | "memory_short" | "work_memory" | "out_of_memory";
  blocks: boolean; memory: "card" | "ram"; when: "loading" | "drawing" | "decoding";
  needed_bytes: number; budget_bytes: number; text: string; exits: MemoryExit[];
};
/** A known cause from the symptom guide, in the window's language. */
export type Symptom = { code: string; text: string };
export type AutoBatch = {
  reason: "selected" | "manual" | "single" | "unsupported" | "different_prompts" | "no_measurements" | "memory" | "no_gain";
  batch_count: number; batch_size: number; single_ms?: number; batch_ms?: number; peak_vram_bytes?: number;
};
export type Planned = { peak_estimate_bytes?: number; weights_layout?: { card_bytes: number; ram_bytes: number; disk_bytes: number } | null; auto_batch?: AutoBatch; memory?: { native_placement?: boolean; card_budget_bytes?: number | null }; recipe: Recipe; plan: Plan; problems: MemoryProblem[]; time_source: "measured" | "measured_other_start" | "engine" | "journal" | "unknown"; time_stale: boolean };
/** The memory rules of the settings as the service reads them. */
export type MemoryRules = { mode: "auto" | "ram" | "disk"; reserve_bytes: number; limit_bytes: number | null; idle: number | null; pin: boolean; weights: "quant" | "full" };
export type MemoryCard = { index: number; name: string; total_bytes: number; free_bytes: number; shared: boolean; live: boolean; counted_total_bytes: number; counted_free_bytes: number };
export type MemoryMeasure = { engine: string; set: string; backend: string; offload: boolean; calibrated: boolean; driver: string | null; stale: boolean; runs: number; last_at: number | null };
export type ChosenQuant = { family: string; name: string; quant: string; in_use: boolean };
export type MemoryStatus = {
  rules: MemoryRules;
  limits: { vram_reserve_mb: [number, number]; vram_limit_mb: [number, number]; idle_unload_seconds: [number, number] };
  cards: MemoryCard[]; ram: { total_bytes: number; free_bytes: number }; budget: { card_bytes: number | null; ram_bytes: number };
  status: { busy: boolean; loaded: { engine: string; set: string; family: string; vram_bytes: number | null; idle_seconds: number; pinned: boolean; unloads_in_seconds: number | null } | null };
  driver: string | null; measures: MemoryMeasure[];
  /** The quantization a person chose per family; `in_use` is false while its files are not on disk. */
  quants: ChosenQuant[];
  last_run: { set: string; planned_vram_bytes: number; peak_vram_bytes: number | null; peak_within: boolean | null; planned_seconds: number | null; seconds: number; time_within: boolean | null; symptom: Symptom | null } | null;
};
/** A picture an installed file keeps with the prompt and the settings it was made with. */
export type AssetExample = { n: number; url: string; prompt: string | null; negative: string | null; params: Record<string, unknown>; width: number | null; height: number | null; adult_level: number };
/** A file of the library the program holds: a model, a LoRA, a decoder, an upscaler. */
export type Asset = {
  id: string; name: string; kind: "checkpoint" | "lora" | "vae" | "upscaler" | "embedding" | "other"; sub_kind: string | null;
  /** The program's family; null when nothing says which, and such a LoRA is offered to every model. */
  family: string | null; base: string | null; bytes: number; verified: boolean;
  sha256?: string;
  /** Under the data folder, with `/`. */
  file: string;
  triggers: { word: string; from: string }[]; description: string | null; cover: boolean; examples: AssetExample[]; problems: string[];
};
export type Unit = { index: number; job_id: string; seed: number; seeds?: number[]; works?: string[] };
/** `history_error`: the prompt history could not keep the prompt; the pictures are made anyway. */
export type Task = { id: string; auto_batch?: AutoBatch; batch_count?: number; batch_size?: number; recipe: Recipe; units: Unit[]; history_error?: { code: string; detail: string } };
export type WorkSummary = {
  folder?: string;
  /** Server insertion order for stable groups when frames share a timestamp. */
  n?: number;
  score?: number | null; visual_score?: number | null; quality_score?: number | null;
  detector_level?: number; detector_categories?: string[];
  id: string; created_at: number; width: number; height: number; prompt: string; operation: string;
  model: string; seed: number; parent: string | null; task: string | null; favorite: boolean; disliked: boolean; kept?: boolean;
  /** The project the work was made in; absent for a work made outside one. */
  project?: string | null;
};
export type WorksQuery = {
  limit?: number; before?: number; task?: string; project?: string; q?: string; model?: string[];
  operation?: string[]; favorite?: boolean; disliked?: boolean; kept?: boolean; metric_tag?: string; prompt_tag?: string;
  detector_level?: number; detector_category?: string; min_detector_level?: number; since?: number; until?: number; facets?: true;
  semantic?: 1;
  artifact?: string;
  max_quality?: number; min_quality?: number; max_technical_score?: number; min_technical_score?: number; max_visual_score?: number; min_visual_score?: number;
  syntax?: "expression";
  color?: string;
  color_distance?: number;
  prompt_exact?: string;
  seed?: string; size?: string;
  steps?: string; sampler?: string; cfg?: string;
  sort?: "random" | "detail" | "score" | "visual_score" | "detector_level" | "quality"; random_seed?: number; cursor?: string;
};
export type WorkFacet<T> = { value: T; count: number };
export type WorksFacets = {
  total: number;
  semantic_ready?: boolean;
  /** The server facets count filter candidates, not the number of ranked works returned. */
  semantic_results?: boolean;
  model: WorkFacet<string>[];
  operation: WorkFacet<string>[];
  project: WorkFacet<string | null>[];
  favorite: WorkFacet<boolean>[];
  disliked: WorkFacet<boolean>[];
  detector_levels?: WorkFacet<number>[];
  detector_categories?: WorkFacet<string>[];
  metric_tags?: WorkFacet<string>[];
  artifacts?: WorkFacet<string>[];
  palette?: { hex: string; count: number }[];
};
export type IndexedWork = WorkSummary & { n: number };
export type DuplicateWorksPage = {
  groups: { project: string | null; digest: string; work_ids: string[]; protected_ids?: string[]; detector_level?: number }[];
  next_cursor: string | null;
};
export type WorksPage = { works: IndexedWork[]; next: number | null; next_cursor?: string | null; facets?: WorksFacets };

let workMarkGeneration = 0;
export const nextWorkMarkGeneration = () => ++workMarkGeneration;
/** A whole work as its sidecar keeps it; the recipe is the prepared one, with every field the model needs filled. */
export type DetectorReport = {
  preset?: string; preset_title?: string; model_version?: string; labels_version?: string;
  nsfw?: { safe: number; light: number; medium: number; explicit: number };
  signals?: { child: number; person_animal: number; zoo: number };
  categories?: { category: string; score: number; detected: boolean }[];
  tags?: { facet: string; facet_title?: string; tag: string; tag_title?: string; score: number }[];
  boxes?: { label: string; score: number; x: number; y: number; w: number; h: number }[];
  box_space?: { width: number; height: number };
  quality?: { mos: number; defects: number[]; attrs: number[] };
};
export type Work = {
  metrics?: {version:number; semantic?: { model: string; tags: string[]; score: number }; detector?: DetectorReport; detectors?: Record<string, DetectorReport>; score?:number; prompt_tags?:string[]; detail:number; brightness:number; saturation:number; tags: ("dark"|"bright"|"colorful"|"monochrome")[]};
  detector?: DetectorReport;
  detectors?: Record<string, DetectorReport>;
  id: string; created_at: number; file: string; width: number; height: number; recipe: Recipe; prompt: string; operation: string;
  origin: { engine: string; engine_version: string; model: string; family: string; place: string; seed: number; settings: Record<string, unknown> };
  timings: { load_ms: number; steps_ms: number; decode_ms: number };
  parent?: { work: string; relation: string }; task?: string; project?: string; favorite: boolean; disliked: boolean; kept?: boolean;
};
export type Size = { width: number; height: number };
export type PreviewFrame = Size & { frame: number };
export type PreviewFrames = { frames: (Size & { number: number; batch_index?: number })[] };
/** What a refusal carries beside its words: the size a model would take instead, the LoRA (an installed asset's id) a refusal is about. */
export type Refusal = { code?: string; requested?: Size; alternative?: Size; asset?: string; problems?: MemoryProblem[]; symptoms?: Symptom[]; cell?: number };
export type ArtJobEvent =
  | { type: "queued"; position: number }
  | { type: "running" }
  | { type: "progress"; stage?: string; step?: number; steps?: number; pct?: number; preview?: number; eta_s?: number }
  | { type: "done"; result: { work: string; seed: number; works?: string[]; seeds?: number[]; width: number; height: number } }
  | { type: "error"; error: string; details?: { code: string } & Refusal }
  | { type: "cancelled" };

/** A refusal of the service: its stable code, its words in the window's language, and a way out when it has one. */
export class ArtError extends Error {
  code: string;
  refusal: Refusal;
  /** The rest of the refusal's body: where in the text it went wrong, the name that is missing. */
  details: ArtErrorDetails;
  status?: number;
  constructor(code: string, detail: string, refusal: Refusal, details: ArtErrorDetails = {}, status?: number) {
    super(detail);
    this.name = "ArtError";
    this.code = code;
    this.refusal = refusal;
    this.details = details;
    this.status = status;
  }
}

/** Where a fault of a prompt is: characters counted from 0 for `position`, from 1 for `line` and `column`; a fault inside a wildcard or a style has none of its own and names it. */
export type PromptFault = { position?: number; line?: number; column?: number; name?: string; inner?: PromptFault & { error?: string; code?: string } };
type ArtErrorDetails = PromptFault & { reason?: string; start_utf16?: number; end_utf16?: number };
/** What `/prompts/random` answers: ready prompts and prompts that show the syntax, in `language`. */
export type PromptSamples = { language: string; prompts: string[]; syntax: string[] };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.method === "POST") for (const [key, value] of Object.entries(outputHeaders())) headers.set(key, value);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    let body: { error?: string; detail?: string } & Refusal & ArtErrorDetails = {};
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    const expression = body.error === "works_expression_invalid" ? {
      reason: typeof body.reason === "string" ? body.reason : undefined,
      start_utf16: typeof body.start_utf16 === "number" ? body.start_utf16 : undefined,
      end_utf16: typeof body.end_utf16 === "number" ? body.end_utf16 : undefined,
    } : {};
    throw new ArtError(
      body.error ?? `http_${response.status}`,
      body.detail ?? text,
      { code: body.error, requested: body.requested, alternative: body.alternative, asset: body.asset, problems: body.problems, symptoms: body.symptoms, cell: body.cell },
      { position: body.position, line: body.line, column: body.column, name: body.name, inner: body.inner, ...expression },
      response.status,
    );
  }
  return JSON.parse(text) as T;
}

const post = <T,>(path: string, body: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body) });

/** The queue as a whole: the picture in hand, how many wait, how many were taken out and are parked. */
export type QueueState = { paused: boolean; running: string | null; cancelling: boolean; waiting: number; removed: number };
/** Where an order puts a task: the front (ahead of everything), one place up or down, or after this many other waiting pictures. */
export type QueuePlace = "top" | "up" | "down" | number;
export type QueueUnitStatus = "queued" | "running" | "done" | "error" | "cancelled" | "interrupted" | "removed";
/** A picture of a task as the service tells it now: `position` counts the picture in hand, `error` is the stable code and `error_text` its words. */
export type QueueUnit = {
  step?: number; steps?: number; preview?: number;
  seeds?: number[]; works?: string[];
  index: number; seed: number; job_id: string; status: QueueUnitStatus; work: string | null; error: string | null; error_text?: string;
  stage?: string | null; pct?: number | null; eta_s?: number | null; position?: number | null; cancelling?: boolean;
};
const QUEUE_TASK_STATUSES = ["running", "queued", "removed", "interrupted", "failed", "cancelled", "done", "broken"] as const;
export type QueueTaskStatus = typeof QUEUE_TASK_STATUSES[number];
export type ZoneBoundarySettings = { expansion: number; blend: number; softness: number };
export type TaskDuplicatePatch = { prompt?: string; settings?: Partial<ZoneBoundarySettings> };
/** A task of the queue; a `broken` one has no recipe and no pictures, only the code and the words of what is wrong with its record. */
export type QueueTask = {
  grid?: unknown;
  batch_count?: number; batch_size?: number;
  id: string; status: QueueTaskStatus; count: number; units: QueueUnit[]; created_at?: number; stopping?: boolean; partial?: boolean;
  counts?: Record<string, number>; eta_s?: number | null;
  recipe?: Recipe & { kind?: string; settings?: ZoneBoundarySettings }; code?: string; error_text?: string;
};
function workSearchParams(query: WorksQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      if (value.length) params.set(key, value.join(","));
    } else {
      params.set(key, String(typeof value === "boolean" ? Number(value) : value));
    }
  }
  return params;
}

// A saved recipe can carry the legacy count alias. The wire accepts one count only.
function requestRecipe(recipe: Recipe): Recipe {
  if (recipe.batch_count == null || recipe.count == null) return recipe;
  const copy = { ...recipe };
  delete copy.count;
  return copy;
}

const cloudModels = new Set<string>();

/** All Create entry points (including shortcuts, examples and canvas) use this boundary.
 * A historical recipe must never carry forward an earlier consent. */
function submitRecipe(recipe: Recipe & { first?: boolean; project?: string; cloud_approval?: unknown }) {
  delete recipe.cloud_approval;
  const requestCloudApproval = () => {
    // Freeze nested references, raw options and the seed request before waiting for a human.
    const body = JSON.stringify(recipe);
    return paidTask(
      signal => call<unknown>("/cloud/quote", { method: "POST", body, signal }),
      approval => post<Task>("/tasks", { ...JSON.parse(body), cloud_approval: approval }),
    );
  };
  if (cloudModels.has(recipe.model) || recipe.model.startsWith("cloud:")) return requestCloudApproval();
  // A card can be introduced from another window before this one refreshes /models.
  return post<Task>("/tasks", recipe).catch(error => {
    if (error instanceof ArtError && error.code === "cloud_confirmation_required") {
      cloudModels.add(recipe.model);
      return requestCloudApproval();
    }
    throw error;
  });
}

export const art = {
  models: () => call<{ models: ModelCard[] }>("/models").then(({ models }) => {
    for (const model of models) {
      if (model.place === "cloud" || model.family?.startsWith("cloud:")) cloudModels.add(model.id);
      else cloudModels.delete(model.id);
    }
    return models;
  }),
  plan: (recipe: Recipe, selection = false) => post<Planned>(selection ? "/tasks/plan?selection=1" : "/tasks/plan", requestRecipe(recipe)),
  memory: () => call<MemoryStatus>("/memory"),
  /** Runs the model at three sizes; its plans are then made from what the runs took. */
  calibrate: (model: string) => post<{ memory: MemoryStatus }>("/memory/calibrate", { model }).then((answer) => answer.memory),
  /** Starts the download of one quantization of a family of the catalogue. */
  installQuant: (family: string, quant: string) => post<unknown>("/families/install", { family, quant }),
  assets: (query: { kind?: Asset["kind"]; family?: string; text?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<{ assets: Asset[] }>(`/assets${given.length ? `?${given.join("&")}` : ""}`).then((answer) => answer.assets);
  },
  promptExamples: () => call<{ prompts: string[]; path: string }>("/prompts/examples", { cache: "no-store" }),
  /** Ready prompts to start from and prompts that show the syntax; the service's language when `lang` is not given. */
  randomPrompts: (query: { count?: number; lang?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value != null).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<PromptSamples>(`/prompts/random${given.length ? `?${given.join("&")}` : ""}`);
  },
  assetCoverUrl: (id: string, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/cover${full ? "?size=full" : ""}`,
  assetExampleUrl: (id: string, n: number, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/examples/${n}${full ? "?size=full" : ""}`,
  /** `ahead` asks for the first place in the queue: the service reads it as `first`. */
  create: (recipe: Recipe, options: { ahead?: boolean; project?: string | null } = {}) =>
    submitRecipe({ ...requestRecipe(recipe), ...(options.ahead ? { first: true } : {}), ...(options.project ? { project: options.project } : {}) }),
  createUpscale: (request: UpscaleRequest, options: { ahead: boolean; project: string | null }) =>
    post<Pick<Task, "id" | "units">>("/tasks", { ...request, ...(options.ahead ? { first: true } : {}), ...(options.project ? { project: options.project } : {}) }),
  replayUpscale: (workId: string, options: { ahead?: boolean; project: string | null }) =>
    post<Task & { recipe: { options?: { model: string } } }>("/tasks", {
      kind: "image_upscale_replay", work_id: workId,
      ...(options.ahead ? { first: true } : {}), ...(options.project ? { project: options.project } : {}),
    }),
  /** `polled`: the window asks by itself to keep a screen current, which the hub counts as no feature. */
  workFolders: () => call<{ folders: string[] }>("/works/folders", { cache: "no-store" }),
  works: (query: WorksQuery = {}, polled = false, signal?: AbortSignal): Promise<WorksPage> => {
    const encoded = workSearchParams(query).toString();
    return call<WorksPage>(encoded ? `/works?${encoded}` : "/works", { ...(polled ? POLLED : {}), signal });
  },
  workDuplicates: (query: WorksQuery, cursor: string | null, signal: AbortSignal) => {
    const params = workSearchParams(query);
    params.delete("before");
    params.delete("facets");
    params.delete("purpose");
    if (cursor !== null) params.set("cursor", cursor);
    const encoded = params.toString();
    return call<DuplicateWorksPage>(encoded ? `/works/duplicates?${encoded}` : "/works/duplicates", { signal });
  },
  duplicateReadiness: ({ project, limit }: { project: string | null; limit: number }, signal: AbortSignal) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (project !== null) query.set("project", project);
    return call<{ remaining: number; has_more: boolean }>(`/works/duplicates/readiness?${query}`, { signal });
  },
  backfillDuplicates: (request: { project: string | null; limit: number; after: string | null }, signal: AbortSignal) =>
    call<{ examined: number; updated: number; skipped: number; next: string | null }>("/works/duplicates/backfill", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal,
    }),
  work: (id: string, polled = false) => call<Work>(`/works/${encodeURIComponent(id)}`, polled ? POLLED : {}),
  deleteWork: (id: string, keepalive = false) => call<{ deleted: string }>(`/works/${encodeURIComponent(id)}`, { method: "DELETE", keepalive }),
  /** A like takes a dislike away and the other way round; the answer carries both marks as they now are. */
  markWork: (id: string, marks: { favorite?: boolean; disliked?: boolean; kept?: boolean }) =>
    call<{ favorite: boolean; disliked: boolean; kept?: boolean }>(`/works/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(marks) }),
  cancelJob: (jobId: string) => post<unknown>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {}),
  queueTasks: () => call<{ tasks: QueueTask[]; queue: QueueState }>("/tasks"),
  queueTask: async (id: string, signal?: AbortSignal): Promise<QueueTask | null> => {
    try {
      const task = await call<QueueTask>(`/tasks/${encodeURIComponent(id)}`, signal ? { ...POLLED, signal } : {});
      if (!task || task.id !== id || !QUEUE_TASK_STATUSES.includes(task.status) || !Array.isArray(task.units) || task.units.some((unit) => !unit)) {
        throw new ArtError("invalid_task_response", "", {});
      }
      return task;
    } catch (problem) {
      if (problem instanceof ArtError && problem.status === 404 && problem.code === "not_found") return null;
      throw problem;
    }
  },
  queuePause: () => post<QueueState>("/queue/pause", {}),
  queueResume: () => post<QueueState>("/queue/resume", {}),
  queueClearFinished: () => post<{ jobs: number; tasks: number }>("/jobs/clear", { what: "done" }),
  queueClearErrors: () => post<{ jobs: number; tasks: number }>("/jobs/clear", { what: "errors" }),
  queueClearAll: () => post<{ jobs: number; tasks: number }>("/jobs/clear", { what: "all" }),
  queueCancel: () => post<{ waiting_cancelled: number; running_stopping: string[]; queue: QueueState }>("/queue/cancel", {}),
  queueSave: (path: string) => post<{ path: string; tasks: number }>("/queue/save", { path }),
  restartTaskRuntime: (id: string, jobId: string) => post<{ reset: true }>(`/tasks/${encodeURIComponent(id)}/stop`, { when: "restart_runtime", job_id: jobId }),
  taskStop: (id: string, when: "after_current" | "now") => post<QueueTask & { stopped?: { running_finishing: string[] } }>(`/tasks/${encodeURIComponent(id)}/stop`, { when }),
  taskMove: (id: string, to: QueuePlace) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/move`, { to }),
  taskRemove: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/remove`, {}),
  taskRestore: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/restore`, {}),
  taskRepeat: (id: string) => post<Task>(`/tasks/${encodeURIComponent(id)}/repeat`, {}),
  taskDuplicate: (id: string, patch: TaskDuplicatePatch) => post<Pick<Task, "id">>(`/tasks/${encodeURIComponent(id)}/duplicate`, { patch }),
  taskRetry: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/retry`, {}),
  taskContinue: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/continue`, {}),
  taskDiscard: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/discard`, {}),
  gridPlan: (order: GridOrder) => post<GridPlan>("/grids/plan", order),
  gridCreate: (order: GridOrder) => post<GridView>("/grids", order),
  grids: () => call<{ grids: GridSummary[] }>("/grids").then((answer) => answer.grids),
  grid: (id: string) => call<GridView>(`/grids/${encodeURIComponent(id)}`),
  gridStop: (id: string, when: "after_current" | "now") => post<GridView>(`/grids/${encodeURIComponent(id)}/stop`, { when }),
  gridContinue: (id: string) => post<GridView>(`/grids/${encodeURIComponent(id)}/continue`, {}),
  gridRetry: (id: string) => post<GridView>(`/grids/${encodeURIComponent(id)}/retry`, {}),
  gridRemove: (id: string) => call<{ id: string; removed: boolean }>(`/grids/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** The picture of a page as the service draws it; `stamp` makes the address new when the cells changed. */
  gridPictureUrl: (id: string, page: number, stamp = 0) => `${BASE}/grids/${encodeURIComponent(id)}/picture?page=${page}&v=${stamp}`,
  gridPictureSave: (id: string, page: number) => post<{ grid: string; page: number; work: Work }>(`/grids/${encodeURIComponent(id)}/picture`, { page }),
  /** Keeps a picture (PNG, JPEG or WebP bytes) as an input a recipe can name; the same bytes give the same id. */
  addInput: (picture: Blob, signal?: AbortSignal) => call<Input>("/inputs", { method: "POST", signal, body: picture, headers: { "Content-Type": picture.type || "application/octet-stream" } }),
  inputUrl: (id: string) => `${BASE}/inputs/${encodeURIComponent(id)}`,
  convertWork: (id: string, format: string) => post<{file: string}>('/works/'+encodeURIComponent(id)+'/convert',{format}),
  fileUrl: (id: string) => BASE+'/works/'+encodeURIComponent(id)+'/display',
  gridDownloadUrl: (id: string) => BASE + "/works/" + encodeURIComponent(id) + "/grid.png",
  progressUrl: (id: string) => BASE + "/works/" + encodeURIComponent(id) + "/progress",
  thumbUrl: (id: string, width: number) => `${BASE}/works/${encodeURIComponent(id)}/thumb?width=${width}`,
  /** The frame number keeps the address new, so the picture is read again when the frame changes. */
  previewUrl: (jobId: string, frame: number) => `${BASE}/jobs/${encodeURIComponent(jobId)}/preview?frame=${frame}`,
  previewFrames: (jobId: string, signal: AbortSignal) =>
    call<PreviewFrames>(`/jobs/${encodeURIComponent(jobId)}/preview?frames=true`, { ...POLLED, signal, cache: "no-store" }),
  wildcards: (query: { text?: string; limit?: number } = {}) => call<WildcardList>(`/prompts/wildcards${queryOf(query)}`),
  wildcard: (name: string) => call<WildcardFile>(`/prompts/wildcards/one${queryOf({ name })}`),
  putWildcard: (name: string, values: string[]) => call<WildcardSaved>("/prompts/wildcards/one", { method: "PUT", body: JSON.stringify({ name, values }) }),
  deleteWildcards: (names: string[]) => post<{ deleted: string[]; missing: string[] }>("/prompts/wildcards/delete", { names }),
  importWildcards: (source: string | { path?: string; url?: string }, conflict: ImportConflict) =>
    post<WildcardImport>("/prompts/wildcards/import", typeof source === "string" ? { path: source, conflict } : { ...source, conflict }),
  searchCivitaiWildcards: (query = "", page = 1) =>
    call<{
      items: {
        id: number; name: string; creator: string; downloads: number; version_id: number;
        version_name: string; file_name: string; size_kb: number; download_url: string;
        page_url: string; preview_url: string | null;
      }[];
    }>(`/prompts/wildcards/civitai${queryOf({ query: query.trim() || undefined, page: page > 1 ? String(page) : undefined })}`),
  styles: (query: { text?: string; favorites?: boolean } = {}) =>
    call<{ styles: PromptStyle[] }>(`/prompts/styles${queryOf({ text: query.text, favorites: query.favorites ? "1" : undefined })}`).then((answer) => answer.styles),
  createStyle: (style: { name: string; prompt?: string; negative?: string; params?: Record<string, unknown>; from_work?: string }) => post<PromptStyle>("/prompts/styles", style),
  exportStyles: (format: "csv" | "json") => call<{ format: "csv" | "json"; count: number; text: string }>(`/prompts/styles/export${queryOf({ format })}`),
  importStyles: (source: string | { path?: string; url?: string }) =>
    post<{ created: string[]; skipped: string[]; failed: { name: string; code: string; detail: string }[] }>(
      "/prompts/styles/import",
      typeof source === "string" ? { path: source } : source,
    ),
  updateStyle: (id: string, patch: { name?: string; prompt?: string; negative?: string | null; params?: Record<string, unknown>; favorite?: boolean }) =>
    call<PromptStyle>(`/prompts/styles/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteStyle: (id: string) => call<{ deleted: string }>(`/prompts/styles/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** The cover of a style; the note it was made with and the count of previews finished in the window keep the address new when the cover is made again. */
  styleCoverUrl: (style: Pick<PromptStyle, "id" | "cover">, revision = 0) => `${BASE}/prompts/styles/${encodeURIComponent(style.id)}/cover?rev=${encodeURIComponent(`${style.cover?.model ?? ""}|${style.cover?.subject ?? ""}|${revision}`)}`,
  previewStyle: (id: string, ask: { model: string; subject?: string; seed?: number }) =>
    post<{ style: string; task: Task }>(`/prompts/styles/${encodeURIComponent(id)}/preview`, ask),
  compose: (ask: PromptAsk, options?: { automatic: boolean }) => call<Composed>("/prompts/compose", {
    method: "POST", body: JSON.stringify(ask), ...(options?.automatic ? POLLED : undefined),
  }).then((answer) => {
    const ranges = answer?.style_ranges;
    if (typeof answer?.prompt !== "string"
      || (answer.negative != null && typeof answer.negative !== "string")
      || (ranges !== undefined && (
        !validStyleRanges(ranges?.prompt, answer.prompt)
        || !validStyleRanges(ranges?.negative, answer.negative ?? "")
      ))) {
      throw new ArtError("compose_response_invalid", "/prompts/compose: invalid style_ranges or text", {});
    }
    return answer;
  }),
  variants: (ask: PromptAsk & { mode?: "all" | "random"; first?: number; count?: number }) => post<VariantList>("/prompts/variants", ask),
};

function queryOf(query: Record<string, string | number | undefined>): string {
  const given = Object.entries(query).filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
  return given.length ? `?${given.join("&")}` : "";
}

export type WildcardList = { wildcards: { name: string; count: number }[]; total: number };
export type WildcardFile = { name: string; values: string[] };
export type WildcardSaved = { name: string; count: number; created: boolean };
export type ImportConflict = "skip" | "replace" | "keep_both";
export type WildcardImport = {
  created: string[]; replaced: string[]; skipped: string[]; renamed: { from: string; to: string }[];
  failed: { file: string; name: string | null; code: string; detail: string }[]; ignored: string[];
};
/** A style as the service lists it: text that wraps a prompt, with the picture it is shown by. */
export type PromptStyle = {
  id: string; name: string; prompt: string; negative?: string; params?: Record<string, unknown>;
  builtin: boolean; favorite: boolean; has_cover: boolean;
  cover?: { model: string; subject: string };
  preview_job?: string;
  preview_error?: { job: string; code: string; detail: string };
};
/** What a text is asked of the service with: the typed prompt, its negative part, the styles and the model that will make it. */
export type PromptAsk = { prompt: string; negative?: string; styles?: string[]; model?: string; guidance?: number; seed?: number };
/** A half-open span in the final text, measured in UTF-16 code units. */
export type StyleRange = [start: number, end: number];
export type Composed = {
  seed: number; prompt: string; negative?: string | null; template?: string | null; negative_dropped?: string[];
  style_ranges?: { prompt: StyleRange[]; negative: StyleRange[] };
};

function validStyleRanges(ranges: unknown, text: string): boolean {
  const splitsPair = (offset: number) => (text.codePointAt(offset - 1) ?? 0) > 0xffff;
  return Array.isArray(ranges) && ranges.every((range: unknown) => {
    if (!Array.isArray(range) || range.length !== 2) return false;
    const [start, end] = range;
    return Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start < end && end <= text.length
      && !splitsPair(start) && !splitsPair(end);
  });
}

export type VariantList = { total: number; capped: boolean; variants: { n: number; prompt: string; negative?: string }[]; negative_dropped?: string[] };

/** Follows a job's events until it ends. Returns the function that stops following. */
export const followJob = jobFollower(
  id => new EventSource(`${BASE}/jobs/${encodeURIComponent(id)}/events`),
  signal => call<{ jobs: JobRow[] }>("/jobs", { ...POLLED, signal, cache: "no-store" }).then(response => response.jobs),
  (id, signal) => art.queueTask(id, signal),
);


/** What the engines hold: whether a run is going and the model kept in memory, with the card memory the engine says it takes. */
export type EnginesStatus = { busy: boolean; loaded: { engine: string; set: string; family: string; vram_bytes: number | null; idle_seconds: number } | null };

const POLLED = { headers: { "x-hub-skip": "1" } };

/** What the window's frame reads by itself to keep the status line current. */
export const frameApi = {
  engines: () => call<{ loaded: EnginesStatus }>("/engines", POLLED).then((answer) => answer.loaded),
  queue: () => call<QueueState>("/queue", POLLED),
  /** Every picture the service still keeps (it keeps the last 500), oldest first. */
  timings: () => call<{ steps: TimingStep[] }>("/timings?last=500", POLLED).then((answer) => answer.steps),
};

export const ASPECTS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"] as const;
export type Aspect = (typeof ASPECTS)[number];

/** The size of an aspect with the model's own number of pixels, on the grid the model accepts. */
export function sizeFor(model: ModelCard, aspect: Aspect): Size {
  const [across, down] = aspect.split(":").map(Number);
  const pixels = Math.min(model.defaults.width * model.defaults.height, model.size.max_pixels);
  const step = Math.max(1, model.size.multiple);
  const fit = (side: number) => Math.min(model.size.max_side, Math.max(model.size.min_side, Math.round(side / step) * step));
  const height = Math.sqrt((pixels * down) / across);
  return { width: fit((height * across) / down), height: fit(height) };
}
