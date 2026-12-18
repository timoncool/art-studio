import { fitsBatch, MAX_PICTURES } from "../batch";
import type { useCreate } from "../createStore";
import { seedNumber } from "./seed";
import { ratioOf } from "./size";

type State = ReturnType<typeof useCreate.getState>;
const KEY = "art-studio:create:draft:v1";
// Allow only the typed Create controls. Never restore a queue, an active work,
// loop, file handles, temporary edit sources or actions from local storage.
const fields = ["modelId", "prompt", "negative", "aspect", "count", "batchSize", "steps", "seed", "exactSize",
  "budget", "sizeLock", "guidance", "sampler", "scheduler", "raw", "seedMode"] as const;
type Draft = Pick<State, (typeof fields)[number]>;
const pick = (state: Draft) => Object.fromEntries(fields.map(field => [field, state[field]])) as Draft;
export const formChanged = (state: Draft, before: Draft) => fields.some(field => state[field] !== before[field]);

export function keepDraft(state: State): void {
  if (state.mode || !state.modelId) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(pick(state)));
  } catch {
    // Storage may be disabled or full. Never interrupt an edit.
  }
}

export function localDraft(): Draft | null {
  try {
    const saved = localStorage.getItem(KEY);
    if (!saved) return null;
    const draft = JSON.parse(saved) as Draft;
    const { modelId, prompt, negative, steps, guidance, sampler, scheduler, seed, aspect, budget,
      exactSize, raw, count, batchSize, sizeLock, seedMode } = draft;
    if (!modelId || ![modelId, prompt, negative, steps, guidance, sampler, scheduler, seed, aspect].every(v => typeof v === "string")
        || !ratioOf(aspect) || typeof sizeLock !== "boolean"
        || (budget !== null && budget !== "2k" && !(typeof budget === "number" && Number.isFinite(budget) && budget > 0))
        || (exactSize !== null && ![exactSize.width, exactSize.height].every(side => Number.isSafeInteger(side) && side > 0))
        || !["random", "locked", "up", "down"].includes(seedMode) || (seed !== "" && seedNumber(seed) === undefined)
        || !fitsBatch(batchSize === "auto" ? 1 : batchSize, count, MAX_PICTURES)
        || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return pick(draft);
  } catch {
    return null;
  }
}
