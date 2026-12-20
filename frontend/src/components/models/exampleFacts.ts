import type { Example } from "../../lib/catalog";

function number(value: unknown): number | undefined {
  const parsed = typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

/** Display metadata only. Local execution uses the separate validated recipe. */
export function exampleFacts(params: Example["params"]) {
  const model = text(params.model);
  return {
    model: model ? [model, text(params.quant)].filter(Boolean).join(" · ") : undefined,
    steps: number(params.steps), seed: number(params.seed), guidance: number(params.cfg),
    sampler: text(params.sampler), scheduler: text(params.scheduler),
  };
}
