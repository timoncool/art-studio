import { ApiError, BASE, WINDOW_ID, coded } from "../../lib/api";

export type Step = { id: string; label: string; kind: "recipe"; recipe: unknown };
type Pin = { id: string; label: string; step: string; field: string };
type PortRef = { step: string; port: string };
type Edge = { from: PortRef; to: PortRef };

export type Pipeline = {
  id: string;
  name: string;
  revision: number;
  steps: Step[];
  pins: Pin[];
  edges?: Edge[];
  edges_derived?: true;
};

type DefinitionArrays = { steps: string; pins: string };
const definitionArrays = new WeakMap<Pipeline, DefinitionArrays>();
const utf8 = new TextEncoder();
const itemId = /^[A-Za-z0-9_-]{1,64}$/u;
const pinFields = new Set(["prompt", "negative", "seed", "steps", "guidance", "width", "height"]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validStepLabel(label: string): boolean {
  return /[^\p{White_Space}]/u.test(label) && utf8.encode(label).length <= 200;
}

function usesPreviousSource(step: Step): boolean {
  const recipe = step.recipe;
  return record(recipe) && record(recipe.source) && recipe.source.previous === true
    && Object.keys(recipe.source).length === 1;
}

export function canLeadPipeline(step: Step, current: Pipeline): boolean {
  if (!usesPreviousSource(step)) return true;
  return current.edges_derived !== true && current.edges?.some(({ from, to }) =>
    from.port === "image" && to.port === "source" && to.step === step.id) === true
    && current.steps.some((saved) => saved.id === step.id && usesPreviousSource(saved));
}

export function validStepEdits(current: Pipeline, steps: readonly Step[]): boolean {
  const ids = new Set(steps.map(({ id }) => id));
  const pinIds = new Set(current.pins.map(({ id }) => id));
  const targets = new Set(current.pins.map(({ step, field }) => JSON.stringify([step, field])));
  return ids.size === steps.length && ids.size === current.steps.length
    && new Set(current.steps.map(({ id }) => id)).size === ids.size
    && current.steps.every(({ id }) => ids.has(id) && itemId.test(id))
    && steps.every(({ label }) => validStepLabel(label))
    && (!steps.length || canLeadPipeline(steps[0], current))
    && pinIds.size === current.pins.length && targets.size === current.pins.length
    && current.pins.every(({ id, step, field }) => itemId.test(id) && ids.has(step) && pinFields.has(field));
}

function portRef(value: unknown): value is PortRef {
  return record(value) && typeof value.step === "string" && typeof value.port === "string";
}

function pipeline(value: unknown): value is Pipeline {
  if (!record(value)) return false;
  const { id, name, revision, steps, pins, edges, edges_derived } = value;
  return typeof id === "string" && id !== "" && typeof name === "string"
    && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
    && Array.isArray(steps) && steps.every((step: unknown) => record(step)
      && typeof step.id === "string" && typeof step.label === "string" && step.kind === "recipe" && "recipe" in step)
    && Array.isArray(pins) && pins.every((pin: unknown) => record(pin)
      && typeof pin.id === "string" && typeof pin.label === "string" && typeof pin.step === "string" && typeof pin.field === "string")
    && (edges === undefined || (Array.isArray(edges) && edges.every((edge: unknown) =>
      record(edge) && portRef(edge.from) && portRef(edge.to))))
    && (edges_derived === undefined || (edges_derived === true && edges !== undefined));
}

function request(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-art-window", WINDOW_ID);
  return fetch(`${BASE}${path}`, { ...init, headers });
}

// Keep the original arrays from valid JSON. Recipe numbers may be larger than a JS safe integer.
function arraysIn(source: string): DefinitionArrays | null {
  const kept: Partial<DefinitionArrays> = {};
  let depth = 0;
  let lookingForKey = false;
  let key: keyof DefinitionArrays | null = null;
  let start = -1;
  for (const { 0: token, index } of source.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{},]|\[|\]/gu)) {
    if (depth === 1 && lookingForKey && token.startsWith('"')) {
      const name: unknown = JSON.parse(token);
      key = name === "steps" || name === "pins" ? name : null;
      lookingForKey = false;
    } else if (token === "{" || token === "[") {
      if (depth === 1 && key && token === "[") start = index;
      if (depth === 0 && token === "{") lookingForKey = true;
      depth += 1;
    } else if (token === "}" || token === "]") {
      depth -= 1;
      if (depth === 1 && start >= 0 && key) {
        kept[key] = source.slice(start, index + 1);
        start = -1;
      }
    } else if (depth === 1 && token === ",") {
      lookingForKey = true;
      key = null;
    }
  }
  return kept.steps !== undefined && kept.pins !== undefined ? { steps: kept.steps, pins: kept.pins } : null;
}

async function readDefinition(response: Response): Promise<Pipeline> {
  const source = response.ok ? response.clone().text() : "";
  const [value, raw] = await Promise.all([coded<unknown>(response), source]);
  const arrays = arraysIn(raw);
  if (!pipeline(value) || !arrays) throw new ApiError("pipelines_invalid_response", "");
  definitionArrays.set(value, arrays);
  return value;
}

export async function listPipelines(signal?: AbortSignal): Promise<Pipeline[]> {
  const value = await coded<unknown>(await request("/pipelines", { method: "GET", signal }));
  if (!record(value) || !Array.isArray(value.pipelines) || !value.pipelines.every(pipeline)
    || new Set(value.pipelines.map(({ id }) => id)).size !== value.pipelines.length) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value.pipelines;
}

export async function getPipeline(id: string, signal?: AbortSignal): Promise<Pipeline> {
  const response = await request(`/pipelines/${encodeURIComponent(id)}`, { method: "GET", cache: "no-store", signal });
  const value = await readDefinition(response);
  if (value.id !== id) throw new ApiError("pipelines_invalid_response", "");
  return value;
}

export async function createPipelineDraft(name: string, signal?: AbortSignal): Promise<Pipeline> {
  const headers = { "Content-Type": "application/json" };
  const body = JSON.stringify({ name, steps: [], pins: [] });
  const response = await request("/pipelines", { method: "POST", signal, headers, body });
  const value = await readDefinition(response);
  if (response.status !== 201 || value.revision !== 1 || value.steps.length || value.pins.length) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value;
}

export async function renamePipeline(current: Pipeline, name: string, signal?: AbortSignal): Promise<Pipeline> {
  const arrays = definitionArrays.get(current);
  if (!arrays) throw new ApiError("pipelines_invalid_response", "");
  return replacePipeline(current, name, arrays, signal);
}

export async function savePipelineSteps(current: Pipeline, steps: readonly Step[], signal?: AbortSignal): Promise<Pipeline> {
  if (!validStepEdits(current, steps)) throw new ApiError("pipeline_invalid", "steps");
  const arrays = definitionArrays.get(current);
  if (!arrays) throw new ApiError("pipelines_invalid_response", "");

  // Only splice the top-level label token; the rest of each step stays byte-for-byte intact.
  const rawSteps = new Map<string, { source: string; label: string; labelStart: number; labelEnd: number }>();
  let depth = 0;
  let stepStart = 0;
  let labelStart = 0;
  let labelEnd = 0;
  let readingLabel = false;
  let stepIndex = 0;
  for (const { 0: token, 1: stringToken, 2: colon, index } of arrays.steps.matchAll(/("(?:[^"\\]|\\[\s\S])*")(\s*:)?|[{}]|\[|\]/gu)) {
    if (stringToken !== undefined) {
      if (readingLabel) {
        labelStart = index;
        labelEnd = index + stringToken.length;
      }
      readingLabel = depth === 2 && colon !== undefined && JSON.parse(stringToken) === "label";
    } else if (token === "{" || token === "[") {
      if (depth === 1) {
        stepStart = index;
        labelEnd = 0;
      }
      depth += 1;
    } else {
      depth -= 1;
      if (depth === 1) {
        const step = current.steps[stepIndex++];
        if (!step || labelEnd === 0) throw new ApiError("pipelines_invalid_response", "");
        rawSteps.set(step.id, {
          source: arrays.steps.slice(stepStart, index + 1),
          label: step.label,
          labelStart: labelStart - stepStart,
          labelEnd: labelEnd - stepStart,
        });
      }
    }
  }

  const reordered = steps.map(({ id, label }) => {
    const raw = rawSteps.get(id);
    if (!raw) throw new ApiError("pipelines_invalid_response", "");
    if (label === raw.label) return raw.source;
    return raw.source.slice(0, raw.labelStart) + JSON.stringify(label) + raw.source.slice(raw.labelEnd);
  });
  return replacePipeline(current, current.name, { steps: `[${reordered.join(",")}]`, pins: arrays.pins }, signal);
}

async function replacePipeline(current: Pipeline, name: string, arrays: DefinitionArrays, signal?: AbortSignal): Promise<Pipeline> {
  const headers = { "Content-Type": "application/json" };
  const body = `{"revision":${current.revision},"name":${JSON.stringify(name)},"steps":${arrays.steps},"pins":${arrays.pins}}`;
  const response = await request(`/pipelines/${encodeURIComponent(current.id)}`, { method: "PUT", signal, headers, body });
  const value = await readDefinition(response);
  if (value.id !== current.id || value.revision !== current.revision + 1) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value;
}
