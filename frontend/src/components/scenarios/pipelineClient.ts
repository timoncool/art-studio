import { ApiError, BASE, WINDOW_ID, coded } from "../../lib/api";

type Step = { id: string; label: string; kind: "recipe"; recipe: unknown };
type Pin = { id: string; label: string; step: string; field: string };

export type Pipeline = {
  id: string;
  name: string;
  revision: number;
  steps: Step[];
  pins: Pin[];
};

type DefinitionArrays = { steps: string; pins: string };
const definitionArrays = new WeakMap<Pipeline, DefinitionArrays>();

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pipeline(value: unknown): value is Pipeline {
  if (!record(value)) return false;
  const { id, name, revision, steps, pins } = value;
  return typeof id === "string" && id !== "" && typeof name === "string"
    && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
    && Array.isArray(steps) && steps.every((step: unknown) => record(step)
      && typeof step.id === "string" && typeof step.label === "string" && step.kind === "recipe" && "recipe" in step)
    && Array.isArray(pins) && pins.every((pin: unknown) => record(pin)
      && typeof pin.id === "string" && typeof pin.label === "string" && typeof pin.step === "string" && typeof pin.field === "string");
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
  const headers = { "Content-Type": "application/json" };
  const body = `{"revision":${current.revision},"name":${JSON.stringify(name)},"steps":${arrays.steps},"pins":${arrays.pins}}`;
  const response = await request(`/pipelines/${encodeURIComponent(current.id)}`, { method: "PUT", signal, headers, body });
  const value = await readDefinition(response);
  if (value.id !== current.id || value.revision !== current.revision + 1) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value;
}
