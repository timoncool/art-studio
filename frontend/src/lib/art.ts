import { BASE, WINDOW_ID } from "./api";

/** What a model family can do through its engine: the zero value can do nothing. */
export type Caps = {
  create: boolean; refine: boolean; mask: "none" | "native"; edit_by_words: boolean; references: number;
  /** The strongest a refine may be, from 0 to 1; null or absent lets it go to 1. The service refuses a refine above it. */
  max_refine_strength?: number | null;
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
export type Planned = { recipe: Recipe; plan: Plan };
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
export type Refusal = { code?: string; requested?: Size; alternative?: Size };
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

/** What `/prompts/random` answers: ready prompts and prompts that show the syntax, in `language`. */
export type PromptSamples = { language: string; prompts: string[]; syntax: string[] };
/** The words a prompt route reads; `seed` fixes the draw of `{a|b}` and wildcards. */
export type WrittenPrompt = { prompt: string; negative?: string; styles?: string[]; model?: string; seed?: number };
export type ComposedPrompt = { seed: number; prompt: string; negative?: string | null; template?: string | null; negative_dropped?: string[] };
export type PromptVariants = { total: number; capped: boolean; variants: { n: number; prompt: string; negative?: string }[]; negative_dropped?: string[] };
export type WildcardListing = { wildcards: { name: string; count: number }[]; total: number };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { ...init, headers });
  const text = await response.text();
  if (!response.ok) {
    let body: { error?: string; detail?: string } & Refusal = {};
    try { body = JSON.parse(text) as typeof body; } catch { body = { detail: text }; }
    throw new ArtError(body.error ?? `http_${response.status}`, body.detail ?? text, { requested: body.requested, alternative: body.alternative });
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
  index: number; seed: number; job_id: string; status: QueueUnitStatus; work: string | null; error: string | null; error_text?: string;
  stage?: string | null; pct?: number | null; eta_s?: number | null; position?: number | null; cancelling?: boolean;
};
export type QueueTaskStatus = "running" | "queued" | "removed" | "interrupted" | "failed" | "cancelled" | "done" | "broken";
/** A task of the queue; a `broken` one has no recipe and no pictures, only the code and the words of what is wrong with its record. */
export type QueueTask = {
  id: string; status: QueueTaskStatus; count: number; units: QueueUnit[]; created_at?: number; stopping?: boolean; partial?: boolean;
  counts?: Record<string, number>; eta_s?: number | null; recipe?: Recipe; code?: string; error_text?: string;
};
export const art = {
  models: () => call<{ models: ModelCard[] }>("/models").then((answer) => answer.models),
  plan: (recipe: Recipe) => post<Planned>("/tasks/plan", recipe),
  assets: (query: { kind?: Asset["kind"]; family?: string; text?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<{ assets: Asset[] }>(`/assets${given.length ? `?${given.join("&")}` : ""}`).then((answer) => answer.assets);
  },
  /** Ready prompts to start from and prompts that show the syntax; the service's language when `lang` is not given. */
  randomPrompts: (query: { count?: number; lang?: string } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value != null).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<PromptSamples>(`/prompts/random${given.length ? `?${given.join("&")}` : ""}`);
  },
  composePrompt: (ask: WrittenPrompt) => post<ComposedPrompt>("/prompts/compose", ask),
  promptVariants: (ask: WrittenPrompt & { mode?: "all" | "random"; first?: number; count?: number }) => post<PromptVariants>("/prompts/variants", ask),
  wildcards: (query: { text?: string; limit?: number } = {}) => {
    const given = Object.entries(query).filter(([, value]) => value != null && value !== "").map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<WildcardListing>(`/prompts/wildcards${given.length ? `?${given.join("&")}` : ""}`);
  },
  wildcard: (name: string) => call<{ name: string; values: string[] }>(`/prompts/wildcards/one?name=${encodeURIComponent(name)}`),
  assetCoverUrl: (id: string, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/cover${full ? "?size=full" : ""}`,
  assetExampleUrl: (id: string, n: number, full = false) => `${BASE}/assets/${encodeURIComponent(id)}/examples/${n}${full ? "?size=full" : ""}`,
  /** `ahead` asks for the first place in the queue: the service reads it as `first`. */
  create: (recipe: Recipe, options: { ahead?: boolean } = {}) => post<Task>("/tasks", options.ahead ? { ...recipe, first: true } : recipe),
  /** `polled`: the window asks by itself to keep a screen current, which the hub counts as no feature. */
  works: (query: { limit?: number; before?: number; task?: string } = {}, polled = false) => {
    const given = Object.entries(query).filter(([, value]) => value != null).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
    return call<{ works: WorkSummary[]; next: number | null }>(`/works${given.length ? `?${given.join("&")}` : ""}`, polled ? { headers: { "x-hub-skip": "1" } } : {});
  },
  work: (id: string) => call<Work>(`/works/${encodeURIComponent(id)}`),
  deleteWork: (id: string, keepalive = false) => call<{ deleted: string }>(`/works/${encodeURIComponent(id)}`, { method: "DELETE", keepalive }),
  /** A like takes a dislike away and the other way round; the answer carries both marks as they now are. */
  markWork: (id: string, marks: { favorite?: boolean; disliked?: boolean }) =>
    call<{ favorite: boolean; disliked: boolean }>(`/works/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(marks) }),
  cancelJob: (jobId: string) => post<unknown>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {}),
  queueTasks: () => call<{ tasks: QueueTask[]; queue: QueueState }>("/tasks"),
  queuePause: () => post<QueueState>("/queue/pause", {}),
  queueResume: () => post<QueueState>("/queue/resume", {}),
  queueClearFinished: () => post<{ jobs: number; tasks: number }>("/jobs/clear", {}),
  queueCancel: () => post<{ waiting_cancelled: number; running_stopping: string[]; queue: QueueState }>("/queue/cancel", {}),
  queueSave: (path: string) => post<{ path: string; tasks: number }>("/queue/save", { path }),
  taskStop: (id: string, when: "after_current" | "now") => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/stop`, { when }),
  taskMove: (id: string, to: QueuePlace) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/move`, { to }),
  taskRemove: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/remove`, {}),
  taskRestore: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/restore`, {}),
  taskRepeat: (id: string) => post<Task>(`/tasks/${encodeURIComponent(id)}/repeat`, {}),
  taskRetry: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/retry`, {}),
  taskContinue: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/continue`, {}),
  taskDiscard: (id: string) => post<QueueTask>(`/tasks/${encodeURIComponent(id)}/discard`, {}),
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
