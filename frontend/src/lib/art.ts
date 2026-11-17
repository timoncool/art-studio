import { BASE, WINDOW_ID } from "./api";

/** What a model family can do through its engine: the zero value can do nothing. */
export type Caps = {
  create: boolean; refine: boolean; mask: "none" | "native"; edit_by_words: boolean; references: number;
  lora: boolean; negative_prompt: boolean; preview: boolean; cancel: boolean; upscale: boolean;
};
export type SizeRule = { min_side: number; max_side: number; multiple: number; max_pixels: number };
export type ModelCard = {
  id: string; name: string; engine: string; engine_name: string; family: string; place: "local" | "cloud";
  unavailable: { code: string; detail: string } | null;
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
  key: string; kind: "int" | "float" | "bool" | "choice" | "text";
  min: number | null; max: number | null; step: number | null; default: unknown; choices: string[];
};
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
  guidance?: number; sampler?: string; scheduler?: string;
  source?: { work?: string; input?: string; of?: string; strength?: number }; mask?: PictureRef;
  upscale?: { factor: number }; extend?: Sides;
  references?: PictureRef[]; loras?: LoraRef[]; raw?: Record<string, unknown>;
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
export type Planned = { recipe: Recipe; plan: Plan; problems: MemoryProblem[]; time_source: "measured" | "measured_other_start" | "engine" | "unknown"; time_stale: boolean };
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
  /** Under the data folder, with `/`. */
  file: string;
  triggers: { word: string; from: string }[]; description: string | null; cover: boolean; examples: AssetExample[]; problems: string[];
};
export type Unit = { index: number; job_id: string; seed: number };
export type Task = { id: string; recipe: Recipe; units: Unit[] };
export type WorkSummary = {
  id: string; created_at: number; width: number; height: number; prompt: string; operation: Operation;
  model: string; seed: number; parent: string | null; task: string | null; favorite: boolean; disliked: boolean;
};
/** A whole work as its sidecar keeps it; the recipe is the prepared one, with every field the model needs filled. */
export type Work = {
  id: string; created_at: number; file: string; width: number; height: number; recipe: Recipe; prompt: string; operation: string;
  origin: { engine: string; engine_version: string; model: string; family: string; place: string; seed: number; settings: Record<string, unknown> };
  timings: { load_ms: number; steps_ms: number; decode_ms: number };
  parent?: { work: string; relation: string }; task?: string; project?: string; favorite: boolean; disliked: boolean;
};
export type Size = { width: number; height: number };
/** What a refusal carries beside its words: the size a model would take instead. */
export type Refusal = { code?: string; requested?: Size; alternative?: Size; problems?: MemoryProblem[]; symptoms?: Symptom[] };
export type ArtJobEvent =
  | { type: "queued"; position: number }
  | { type: "running" }
  | { type: "progress"; stage?: string; step?: number; steps?: number; pct?: number; preview?: number; eta_s?: number }
  | { type: "done"; result: { work: string; seed: number; width: number; height: number } }
  | { type: "error"; error: string; details?: { code: string } & Refusal }
  | { type: "cancelled" };

/** A refusal of the service: its stable code, its words in the window's language, and a way out when it has one. */
export class ArtError extends Error {
  code: string;
  refusal: Refusal;
  constructor(code: string, detail: string, refusal: Refusal) {
    super(detail);
    this.name = "ArtError";
    this.code = code;
    this.refusal = refusal;
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    let body: { error?: string; detail?: string } & Refusal = {};
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    throw new ArtError(body.error ?? `http_${response.status}`, body.detail ?? text, { requested: body.requested, alternative: body.alternative, problems: body.problems, symptoms: body.symptoms });
  }
  return JSON.parse(text) as T;
}

const post = <T,>(path: string, body: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body) });

export const art = {
  models: () => call<{ models: ModelCard[] }>("/models").then((answer) => answer.models),
  plan: (recipe: Recipe) => post<Planned>("/tasks/plan", recipe),
  memory: () => call<MemoryStatus>("/memory"),
  /** Runs the model at three sizes; its plans are then made from what the runs took. */
  calibrate: (model: string) => post<{ memory: MemoryStatus }>("/memory/calibrate", { model }).then((answer) => answer.memory),
  /** Starts the download of one quantization of a family of the catalogue. */
  installQuant: (family: string, quant: string) => post<unknown>("/families/install", { family, quant }),
  assets: (query: { kind?: Asset["kind"]; family?: string; text?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<{ assets: Asset[] }>(`/assets${given.length ? `?${given.join("&")}` : ""}`).then((answer) => answer.assets);
  },
  assetCoverUrl: (id: string, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/cover${full ? "?size=full" : ""}`,
  assetExampleUrl: (id: string, n: number, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/examples/${n}${full ? "?size=full" : ""}`,
  /** `ahead` asks for the first place in the queue: the service reads it as `first`. */
  create: (recipe: Recipe, options: { ahead?: boolean } = {}) => post<Task>("/tasks", options.ahead ? { ...recipe, first: true } : recipe),
  works: (query: { limit?: number; before?: number; task?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value != null).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<{ works: WorkSummary[]; next: number | null }>(`/works${given.length ? `?${given.join("&")}` : ""}`);
  },
  work: (id: string) => call<Work>(`/works/${encodeURIComponent(id)}`),
  deleteWork: (id: string, keepalive = false) => call<{ deleted: string }>(`/works/${encodeURIComponent(id)}`, { method: "DELETE", keepalive }),
  /** A like takes a dislike away and the other way round; the answer carries both marks as they now are. */
  markWork: (id: string, marks: { favorite?: boolean; disliked?: boolean }) =>
    call<{ favorite: boolean; disliked: boolean }>(`/works/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(marks) }),
  cancelJob: (jobId: string) => post<unknown>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {}),
  /** Keeps a picture (PNG, JPEG or WebP bytes) as an input a recipe can name; the same bytes give the same id. */
  addInput: (picture: Blob) => call<Input>("/inputs", { method: "POST", body: picture, headers: { "Content-Type": picture.type || "application/octet-stream" } }),
  inputUrl: (id: string) => `${BASE}/inputs/${encodeURIComponent(id)}`,
  fileUrl: (id: string) => `${BASE}/works/${encodeURIComponent(id)}/file`,
  thumbUrl: (id: string, width: number) => `${BASE}/works/${encodeURIComponent(id)}/thumb?width=${width}`,
  /** The frame number keeps the address new, so the picture is read again when the frame changes. */
  previewUrl: (jobId: string, frame: number) => `${BASE}/jobs/${encodeURIComponent(jobId)}/preview?frame=${frame}`,
};

/** Follows a job's events until it ends. Returns the function that stops following. */
export function followJob(jobId: string, on: (event: ArtJobEvent) => void): () => void {
  const source = new EventSource(`${BASE}/jobs/${encodeURIComponent(jobId)}/events`);
  source.onmessage = (message) => {
    const event = JSON.parse(message.data as string) as ArtJobEvent;
    on(event);
    if (event.type === "done" || event.type === "error" || event.type === "cancelled") source.close();
  };
  return () => source.close();
}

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
