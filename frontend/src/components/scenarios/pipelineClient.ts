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

async function read(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, { method: "GET", signal, headers: { "x-art-window": WINDOW_ID } });
  return coded<unknown>(response);
}

export async function listPipelines(signal?: AbortSignal): Promise<Pipeline[]> {
  const value = await read("/pipelines", signal);
  if (!record(value) || !Array.isArray(value.pipelines) || !value.pipelines.every(pipeline)
    || new Set(value.pipelines.map(({ id }) => id)).size !== value.pipelines.length) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value.pipelines;
}

export async function getPipeline(id: string, signal?: AbortSignal): Promise<Pipeline> {
  const value = await read(`/pipelines/${encodeURIComponent(id)}`, signal);
  if (!pipeline(value) || value.id !== id) throw new ApiError("pipelines_invalid_response", "");
  return value;
}

export async function createPipelineDraft(name: string, signal?: AbortSignal): Promise<Pipeline> {
  const headers = { "x-art-window": WINDOW_ID, "Content-Type": "application/json" };
  const body = JSON.stringify({ name, steps: [], pins: [] });
  const response = await fetch(`${BASE}/pipelines`, { method: "POST", signal, headers, body });
  const value = await coded<unknown>(response);
  if (response.status !== 201 || !pipeline(value) || value.revision !== 1 || value.steps.length || value.pins.length) {
    throw new ApiError("pipelines_invalid_response", "");
  }
  return value;
}
