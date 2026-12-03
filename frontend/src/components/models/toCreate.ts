import { art, type ModelCard } from "../../lib/art";
import type { Asset, Example, FileAsk } from "../../lib/catalog";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { SAMPLERS, SCHEDULERS } from "../create/form/sampling";
import { askPromptFocus } from "../create/promptFocus";
import { fitOf, recommendedWeight } from "../create/sections/lora/logic";
import { useLora } from "../create/sections/lora/store";
import { useAssets } from "./assetsStore";
import { useFamilies } from "./familiesStore";
import { assetOf, exampleRecipe, fileJobId, setFor, withTriggers } from "./modelsLogic";
import { useModels } from "./modelsStore";

type ExampleInput = Pick<Example, "prompt" | "negative" | "params">;
type InstalledLora = { asset: Asset; weight: number | null };
export type ExampleLora = InstalledLora | { ask: FileAsk; sha256: string; label: string; bytes: number; url: string; weight: number | null };

const DRAFT_FIELDS = [
  "modelId", "prompt", "negative", "sizeLock", "aspect", "budget", "exactSize", "count", "seed", "seedMode",
  "steps", "guidance", "sampler", "scheduler", "raw", "loop", "mode", "modePrompt",
] as const;

let cancelPending: (() => void) | undefined;

export function cancelExampleDownload(): void {
  cancelPending?.();
}

function samplingName(value: unknown, names: typeof SAMPLERS): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const key = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, "");
  return names.find((one) => key(one.name) === key(value))?.name ?? value.trim();
}

export function exampleTarget(example: ExampleInput, family: string | null, models: ModelCard[], current: string | null): ModelCard | null {
  if (!family || !example.prompt?.trim()) return null;
  const compatible = models.filter((model) => model.family === family && !model.unavailable && model.caps.lora);
  return setFor(family, compatible, current);
}

/** Fills the Create form and shows it; false when the example has no prompt. */
export function sendToCreate(example: ExampleInput, family: string | null, loras?: InstalledLora[]): boolean {
  cancelExampleDownload();
  const create = useCreate.getState();
  const exampleModel = loras?.length ? exampleTarget(example, family, create.models, create.modelId) : null;
  const set = exampleModel ?? setFor(family, create.models, create.modelId);
  const recipe = exampleRecipe(example, set);
  if (!recipe) return false;
  const cfg = example.params.cfg;
  const guidance = typeof cfg === "number" || (typeof cfg === "string" && cfg.trim() !== "") ? Number(cfg) : NaN;
  const sampler = samplingName(example.params.sampler, SAMPLERS);
  const scheduler = samplingName(example.params.scheduler, SCHEDULERS);
  create.moveTo({
    modelId: set?.id ?? create.modelId, prompt: recipe.prompt, negative: recipe.negative, exactSize: recipe.size,
    steps: recipe.steps === null ? "" : String(recipe.steps), seed: recipe.seed === null ? "" : String(recipe.seed),
    ...(Number.isFinite(guidance) && { guidance: String(guidance) }),
    ...(sampler !== undefined && { sampler }),
    ...(scheduler !== undefined && { scheduler }),
    mode: null, modePrompt: "",
  }, loras !== undefined);
  if (loras !== undefined) {
    const compatible = set ? loras.filter(({ asset }) => fitOf(set, asset.family) === "ok") : [];
    const installed = compatible.map(({ asset }) => ({ ...asset, examples: asset.examples.map((one) => ({ ...one, url: art.assetExampleUrl(asset.id, one.n) })) }));
    const families = useFamilies.getState().overview?.families;
    useLora.getState().recall({ model: set?.id ?? "", loras: compatible.map(({ asset, weight }, at) => ({
      asset: asset.id, weight: weight ?? recommendedWeight(installed[at], families?.find((one) => one.id === asset.family)?.lora_weight),
    })) }, installed);
    useLora.getState().applyModel(set ?? undefined, true);
  }
  askPromptFocus();
  useStore.getState().setSection("create");
  return true;
}

export function installExample(example: ExampleInput, family: string | null, loras: ExampleLora[]): void {
  cancelExampleDownload();
  const { modelId, models } = useCreate.getState();
  const target = exampleTarget(example, family, models, modelId);
  const files = loras.filter((one) => "ask" in one);
  const enqueue = () => {
    for (const { ask, label, bytes, url } of files) useAssets.getState().enqueue(ask, label, bytes, url);
  };
  if (!target) {
    enqueue();
    return;
  }

  const jobs = new Set(files.map(({ ask }) => fileJobId(ask)));
  const earlier = new Set(useAssets.getState().finished);
  const completed = new Set<string>();
  type Downloads = ReturnType<typeof useAssets.getState>;
  const pending = (state: Downloads, id: string) =>
    (state.flying && fileJobId(state.flying.ask) === id) || state.waiting.some((row) => fileJobId(row.ask) === id);

  function settle(state: Downloads, before: Downloads) {
    if (state.waiting.some((row) => row.problem && jobs.has(fileJobId(row.ask)))) return cancel();
    if (state.job && state.aside === state.job.id && state.job.ids.some((id) => jobs.has(id))) return cancel();

    for (const row of state.finished) {
      if (earlier.has(row)) continue;
      const id = fileJobId(row.ask);
      if (jobs.has(id)) completed.add(id);
    }
    if (state.waiting !== before.waiting) {
      const dropped = before.waiting.map((row) => fileJobId(row.ask)).filter((id) => jobs.has(id) && !pending(state, id));
      if (dropped.length > 0) {
        if (state.cancelling) return cancel();
        // A successful queue handoff removes its waiting row before publishing the running or finished row.
        queueMicrotask(() => {
          if (cancelPending !== cancel) return;
          const now = useAssets.getState();
          if (dropped.some((id) => !completed.has(id) && !pending(now, id))) cancel();
        });
      }
    }
    if (state.cancelling || state.phase !== "ready" || completed.size !== jobs.size || [...jobs].some((id) => pending(state, id))) return;

    const compatible = state.assets.filter((asset) => asset.kind === "lora" && asset.family === family);
    const installed = loras.flatMap((one): InstalledLora[] => {
      if ("asset" in one) {
        const asset = compatible.find((asset) => asset.id === one.asset.id);
        return asset ? [{ asset, weight: one.weight }] : [];
      }
      const hashes = compatible.filter((asset) => asset.sha256.toLowerCase() === one.sha256.toLowerCase());
      const asset = assetOf(one.ask, hashes) ?? hashes[0];
      return asset ? [{ asset, weight: one.weight }] : [];
    });
    if (installed.length === loras.length) sendToCreate(example, family, installed);
    else if (state.assets !== before.assets) cancel();
  }

  const stopAssets = useAssets.subscribe(settle);
  const stopCreate = useCreate.subscribe((state, before) => {
    const selected = exampleTarget(example, family, state.models, state.modelId);
    if (DRAFT_FIELDS.some((field) => state[field] !== before[field]) || selected?.id !== target.id) cancel();
  });
  const stopLora = useLora.subscribe(({ entries }, before) => {
    if (entries === before.entries) return;
    if (entries.length !== before.entries.length || entries.some(({ asset, weight, enabled }, index) => {
      const previous = before.entries[index];
      return asset !== previous.asset || weight !== previous.weight || enabled !== previous.enabled;
    })) cancel();
  });
  const catalogue = useModels.getState();
  const stopCatalogue = useModels.subscribe(({ opened, version }) => {
    if (opened && (opened.source !== catalogue.opened?.source || opened.id !== catalogue.opened.id ||
      (version !== null && version !== catalogue.version))) cancel();
  });
  const stopSection = useStore.subscribe((state, before) => {
    if (state.section !== before.section) cancel();
  });
  function cancel() {
    stopAssets();
    stopCreate();
    stopLora();
    stopCatalogue();
    stopSection();
    if (cancelPending === cancel) cancelPending = undefined;
  }
  cancelPending = cancel;
  enqueue();
}

export function addToPrompt(words: string[]): void {
  const create = useCreate.getState();
  create.set({ prompt: withTriggers(create.prompt, words) });
}
