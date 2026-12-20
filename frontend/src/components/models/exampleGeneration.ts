import type { ModelCard, Recipe, Size } from "../../lib/art";
import type { Example, KeptExample } from "../../lib/catalog";
import { fitting, SAMPLERS, SCHEDULERS } from "../create/form/sampling";
import { accepts, nearest, sideRange } from "../create/form/size";
import { exampleRecipe } from "./modelsLogic";

type Input = Example | KeptExample;
type Result = { recipe: Recipe; size: Size; useDefaults: boolean } | { reason: "prompt" | "model" | "unsupported" };

function key(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/[\s_-]+/g, "") : "";
}

function checkpointKey(value: unknown, quant: string) {
  if (typeof value !== "string" || /[/\\:]/.test(value)) return "";
  const name = key(value.trim().replace(/\.(?:gguf|safetensors|ckpt)$/i, ""));
  return quant && name.endsWith(quant) ? name.slice(0, -quant.length).replace(/\.$/, "") : name;
}

function target(models: readonly ModelCard[], current: string | null, family: string | null,
  params: Input["params"], checkpoint?: string | null) {
  const installed = models.filter(m => m.place === "local" && m.caps.create && !m.unavailable &&
    !m.model_parts?.missing?.length && !/^cloud(?:$|:)/i.test(m.engine) && !/^cloud:/i.test(m.id) && !/^cloud:/i.test(m.family));
  const selected = installed.find(m => m.id === current);
  // A model name in the image metadata outranks the enclosing checkpoint page.
  // Never infer an exact match from the base family or a partial hash alone.
  const quant = key(params.quant);
  for (const name of [checkpointKey(params.model, quant), checkpointKey(checkpoint, quant)]) {
    if (!name) continue;
    const exact = installed.filter(m => name === key(m.id) || name === checkpointKey(m.name, quant));
    if (!exact.length) continue;
    // /models already resolves the installed quant. Never set a global preference or pass a raw quant.
    const sameQuant = quant ? exact.filter(m => key(m.model_parts?.quant) === quant) : [];
    const candidates = sameQuant.length ? sameQuant : exact;
    return candidates.find(m => m.id === current) ?? candidates.find(m => m.family === family) ?? candidates[0];
  }
  const compatible = installed.filter(m => m.family === family);
  const preferred = quant ? compatible.find(m => key(m.model_parts?.quant) === quant) : undefined;
  return compatible.find(m => m.id === current) ?? preferred ?? compatible[0] ?? selected;
}

/** Matching a base family alone is not evidence that an image used the same fine-tune.
 * In particular, do not apply a base model's sampling profile to a distilled sibling. */
function sameProfile(model: ModelCard, family: string | null, params: Input["params"], checkpoint?: string | null) {
  if (family && family !== model.family) return false;
  const quant = key(params.quant);
  if (quant && quant !== key(model.model_parts?.quant)) return false;
  // A conflicting model tag takes precedence over the page the picture appeared on.
  const source = checkpointKey(params.model ?? checkpoint, quant);
  return !!source && (source === key(model.id) || source === checkpointKey(model.name, quant));
}

function words(value: string | null) {
  return (value ?? "")
    .replace(/<\s*(?:lora|lyco|hypernet|embedding|locon|lycoris)\s*:[^>]*>/gi, "")
    .replace(/(?:https?:\/\/|file:\/\/|data:image\/|www\.)\S+/gi, "")
    .replace(/(?:^|\s)--[a-z][\w-]*(?:[=\s]+[^,\n]*)?/gi, "")
    .trim();
}

function exampleSize(example: Input, model: ModelCard): Size | null {
  const { size: rule, defaults } = model;
  const media = "media" in example ? example.media : example;
  const size = example.params.size;
  const match = typeof size === "string" && /^(\d+)\s*[x×]\s*(\d+)$/i.exec(size.trim());
  const width = match ? Number(match[1]) : media.width;
  const height = match ? Number(match[2]) : media.height;
  const { min, max } = sideRange(rule);
  if (min > max) return null;
  let requested: Size = { width: defaults.width, height: defaults.height };
  if (width && height && Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0) {
    const scale = Math.min(max / Math.max(width, height), Math.max(1, min / Math.min(width, height)));
    requested = { width: width * scale, height: height * scale };
  }
  const sizeOnGrid = nearest(rule, requested);
  return accepts(rule, sizeOnGrid) ? sizeOnGrid : null;
}

function sampling(params: Input["params"], model: ModelCard): Pick<Recipe, "sampler" | "scheduler"> {
  if (!model.defaults.sampler) return {};
  // Civitai often combines the two labels, e.g. "DPM++ 2M Karras".
  const raw = typeof params.sampler === "string" ? params.sampler.trim() : "";
  const suffix = SCHEDULERS.find(item => raw.toLowerCase().endsWith(" " + item.name));
  const sampler = key(suffix ? raw.slice(0, -suffix.name.length) : raw);
  const scheduler = key(params.scheduler ?? suffix?.name);
  const sample = fitting(SAMPLERS, model.prediction, [model.defaults.sampler]).find(name => key(name) === sampler);
  const schedule = fitting(SCHEDULERS, model.prediction, [model.defaults.scheduler]).find(name => key(name) === scheduler);
  return { ...(sample && { sampler: sample }), ...(schedule && { scheduler: schedule }) };
}

/** One literal Create request, independent of the editor, active styles, references and queue settings. */
export function exampleGeneration(example: Input, family: string | null, models: readonly ModelCard[],
  modelId: string | null, checkpoint?: string | null): Result {
  const prompt = words(example.prompt);
  if (!prompt) return { reason: "prompt" };
  if ("media" in example && example.media.kind !== "image") return { reason: "unsupported" };
  const params = example.params;
  const model = target(models, modelId, family, params, checkpoint);
  if (!model) return { reason: "model" };
  const size = exampleSize(example, model);
  if (!size) return { reason: "unsupported" };
  const parsed = exampleRecipe(example, model);
  if (!parsed) return { reason: "prompt" };
  // A final template prevents Studio from interpreting a third-party wildcard or variant as a local directive.
  const recipe: Recipe = {
    operation: "create", model: model.id, prompt, template: prompt, ...size, count: 1,
  };
  if (parsed.seed !== null) recipe.seed = parsed.seed;
  if (!sameProfile(model, family, params, checkpoint)) return { recipe, size, useDefaults: true };
  Object.assign(recipe, sampling(params, model));
  if (parsed.steps !== null && parsed.steps <= Math.max(50, model.defaults.steps * 3)) recipe.steps = parsed.steps;
  const cfg = typeof params.cfg === "string" && /^\d+(?:\.\d+)?$/.test(params.cfg.trim()) ? Number(params.cfg) : params.cfg;
  if (model.defaults.guidance != null && typeof cfg === "number" && cfg >= 1 && cfg <= 20) recipe.guidance = cfg;
  const negative = words(parsed.negative);
  if (negative && (recipe.guidance ?? model.defaults.guidance) !== 1) recipe.negative = negative;
  return { recipe, size, useDefaults: false };
}
