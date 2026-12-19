import { art } from "../../../../lib/art";
import { currentProjectVersion } from "../../../projects/current";
import { batchChoice, batchLimit, fitsBatch } from "../../batch";
import { recalled } from "../../createLogic";
import { useCreate } from "../../createStore";
import { WORK_DRAG } from "../../feedLogic";
import { useKept } from "../../form/kept";
import { fieldsOf } from "../../form/settings";
import { accepts, canonicalSizes, choiceOf, reduced, sizeNow } from "../../form/size";
import { recallSections, useSections } from "../../sections";
import { fromWorks } from "../../taskViews";
import { codeOf, cropToShape, nearestAspect, PictureError, renderPlan, type Layout, type Slot } from "./logic";
import { addFile, addWork, dismissOffer, noticeNotKept, refusesAdd, replaceWork, setCrop, setLayout, setNotice, useReferences } from "./store";
import { sceneEdit } from "../../prompt/sceneEdit";
import { readPngRecipe } from "./recipeDrop";

/** The data type a work of the feed or the library carries while it is dragged. */
export const WORK_TYPE = WORK_DRAG;

const formModel = () => {
  const form = useCreate.getState();
  return { form, model: form.models.find((card) => card.id === form.modelId) };
};

let turns: Promise<unknown> = Promise.resolve();

/** Runs adds one after another, so the limit is checked when the earlier add already holds its slot. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = turns.then(job);
  turns = run.catch(() => undefined);
  return run;
}

export const carriesPicture = (data: DataTransfer | null): boolean =>
  !!data && (data.types.includes(WORK_TYPE) || Array.from(data.items).some((item) => item.kind === "file" && item.type.startsWith("image/")));

export function workDropSlot(target: EventTarget | null, data: DataTransfer | null): string | undefined {
  if (!data?.types.includes(WORK_TYPE) || !(target instanceof Element)) return undefined;
  return target.closest<HTMLElement>("[data-reference-slot]")?.dataset.referenceSlot;
}

export function takeDrop(data: DataTransfer, slotId?: string): void {
  const work = data.getData(WORK_TYPE);
  if (work || slotId !== undefined) void addReference(work, slotId);
  else void addFiles(Array.from(data.files).filter((file) => file.type.startsWith("image/") || /\.(jph|jxl)$/i.test(file.name)));
}

const recalledFields = [
  "modelId", "prompt", "negative", "mode", "modePrompt", "activeTask", "activeUnit",
  "aspect", "budget", "exactSize", "count", "batchSize", "steps", "guidance", "sampler", "scheduler", "raw", "seed", "seedMode",
] as const;

/** A late file or work read must not replace a newer draft. */
function watchDrop(signal?: AbortSignal) {
  let stale = false;
  const project = currentProjectVersion();
  const stops = [
    useCreate.subscribe((next, prior) => {
      if (recalledFields.some((field) => next[field] !== prior[field])) stale = true;
    }),
    useSections.subscribe((next, prior) => {
      if (next.revision !== prior.revision) stale = true;
    }),
  ];
  return {
    current: () => !stale && !signal?.aborted && currentProjectVersion() === project,
    stop: () => stops.forEach(stop => stop()),
  };
}

/** Only the prompt composer interprets native PNG metadata as a recipe. */
export async function takeComposerDrop(data: DataTransfer, signal: AbortSignal): Promise<void> {
  const work = data.getData(WORK_TYPE);
  if (work) return recallWork(work, signal);
  const files = Array.from(data.files);
  const file = files[0];
  if (files.length !== 1 || !file || (!["image/png", "image/webp","image/jph","image/jxl"].includes(file.type) && !/\.(jph|jxl)$/i.test(file.name))) {
    return takeDrop(data);
  }

  const drop = watchDrop(signal);

  let read;
  try {
    read = await readPngRecipe(file);
  } catch {
    if (drop.current()) {
      setNotice({ key: "create.refs.recallFileUnreadable" });
    }
    return;
  } finally {
    drop.stop();
  }
  if (!drop.current()) return;
  if (read.kind === "none") {
    await addFiles(files);
    return;
  }
  if (read.kind === "invalid") {
    setNotice({ key: read.reason === "unsupported_recipe" ? "create.refs.recallFileUnsupported" : "create.refs.recallFileUnreadable" });
    return;
  }

  const { recipe } = read;
  const form = useCreate.getState();
  const model = form.models.find((card) => card.id === recipe.model);
  const { width, height } = recipe;
  const validSize = width === undefined && height === undefined ||
    width !== undefined && height !== undefined && !!model && accepts(model.size, { width, height });
  const fields = model ? fieldsOf(model) : [];
  const supportedSettings = (["guidance", "sampler", "scheduler"] as const)
    .every((field) => recipe[field] === undefined || fields.includes(field));
  const limit = batchLimit(model, recipe);
  if (!model?.caps.create || model.unavailable || !validSize ||
    (recipe.auto_batch && (limit <= 1 || (recipe.batch_size ?? 1) !== 1)) ||
    (recipe.negative && !model.caps.negative_prompt) ||
    !fitsBatch(recipe.batch_size ?? 1, recipe.batch_count ?? recipe.count ?? 1, limit) ||
    !supportedSettings || form.recallRecipe(recipe)) {
    setNotice({ key: "create.refs.recallFileUnsupported" });
    return;
  }
  const seedMode = recipe.seed_mode ?? (recipe.seed === undefined ? "random" : "locked");
  form.setForm({ seed: seedMode === "random" || recipe.seed === undefined ? "" : String(recipe.seed), seedMode });
}

/** A work dropped on the prompt field brings its prompt and settings back, as a click on its task does. */
export async function recallWork(work: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const form = useCreate.getState();
  const task = form.tasks.find((one) => one.units.some((unit) => unit.work === work));
  if (task) {
    if (task.operation !== "create") {
      setNotice({ key: "create.refs.recallNone" });
      return;
    }
    form.select(task.id);
    return form.recall(task.id);
  }
  const drop = watchDrop(signal);
  let found;
  try {
    found = await art.work(work);
  } catch (problem) {
    if (drop.current()) setNotice({ key: "create.refs.recallFailed", values: { code: codeOf(problem, "recall_failed") } });
    return;
  } finally {
    drop.stop();
  }
  if (!drop.current()) return;
  try {
    const [view] = fromWorks([{
      id: found.id, created_at: found.created_at, width: found.width, height: found.height, prompt: found.prompt, operation: found.recipe.operation ?? "create",
      model: found.origin.model, seed: found.origin.seed, parent: found.parent?.work ?? null, task: found.task ?? null, favorite: found.favorite, disliked: found.disliked,
    }]);
    const given = recalled(view, found.recipe, useCreate.getState().models);
    if (!given) {
      setNotice({ key: "create.refs.recallNone" });
      return;
    }
    useCreate.getState().moveTo(given, true);
    // A saved single work must not inherit the previous draft's entire GPU group.
    useCreate.getState().setForm({ batchSize: batchChoice(found.recipe) });
    recallSections(found.recipe);
  } catch (problem) {
    setNotice({ key: "create.refs.recallFailed", values: { code: codeOf(problem, "recall_failed") } });
  }
}

/** Sends a work into the references and offers a conversion when neither the current size nor a preset matches its pixels. */
export function addReference(work: string, slotId?: string): Promise<void> {
  const project = currentProjectVersion();
  const requested = useCreate.getState();
  if (slotId !== undefined) {
    return inTurn(async () => {
      if (currentProjectVersion() !== project) return;
      if (!work) {
        noticeNotKept(new PictureError("work_id_missing"), slotId);
        return;
      }
      try {
        await replaceWork(slotId, work, project);
      } catch (problem) {
        if (currentProjectVersion() === project) noticeNotKept(problem, slotId);
      }
    });
  }
  return inTurn(async () => {
    if (currentProjectVersion() !== project || refusesAdd()) return;
    let slot: Slot;
    try {
      const found = await addWork(work, true);
      if (!found || currentProjectVersion() !== project) return;
      slot = found;
    } catch (problem) {
      if (currentProjectVersion() === project) noticeNotKept(problem);
      return;
    }
    const { form, model } = formModel();
    if (!model) return;
    const target = sizeNow(model, form);
    if (slot.width === target.width && slot.height === target.height) {
      dismissOffer(slot.id);
      return;
    }
    // The user may have changed the canvas during a queued metadata read.
    // Keep the reference and its conversion offer, not the now-stale auto preset.
    if (form.modelId !== requested.modelId || form.aspect !== requested.aspect ||
        form.budget !== requested.budget || form.exactSize !== requested.exactSize) return;
    const canonical = canonicalSizes(model).find(({ size }) => size.width === slot.width && size.height === slot.height);
    const preset = canonical ? { aspect: canonical.aspect, budget: null } : choiceOf(model, slot, useKept.getState().aspects);
    if (preset) {
      form.setForm({ ...preset, exactSize: null });
      dismissOffer(slot.id);
    }
  });
}

/** Copies the tag of a reference (`@N`) to the clipboard and says whether it was copied. */
export async function copyTag(number: number): Promise<void> {
  const tag = `@${number}`;
  try {
    await navigator.clipboard.writeText(tag);
    setNotice({ key: "create.refs.copied", values: { tag } });
  } catch (problem) {
    console.warn("[references] the clipboard refused the tag:", problem);
    setNotice({ key: "create.refs.notCopied", values: { tag, code: "clipboard_denied" } });
  }
}

/** Puts the tag of a reference at the end of the prompt. */
export function insertTag(number: number): void {
  const { form } = formModel();
  if (form.mode) return;
  if (form.prompt.trimStart().startsWith("{")) {
    const scene = sceneEdit(form.prompt);
    if (scene.invalidDocument) return setNotice({ key: "assistant.checkScene" });
    if (scene.structured) {
      form.set({ prompt: scene.append(`@${number}`) });
      return;
    }
  }
  const gap = form.prompt === "" || /\s$/.test(form.prompt) ? "" : " ";
  form.set({ prompt: `${form.prompt}${gap}@${number} ` });
}

/** Adds the pictures among the given files, in their order. */
export async function addFiles(files: Iterable<Blob>): Promise<void> {
  const project = currentProjectVersion();
  for (const file of files) {
    const refusedNow = await inTurn(async () => {
      if (currentProjectVersion() !== project || refusesAdd()) return true;
      await addFile(file);
      return false;
    });
    if (refusedNow) return;
  }
}

export function takeSizeFrom(slot: Slot): void {
  const { form, model } = formModel();
  if (!model || slot.width <= 0 || slot.height <= 0) return;

  const plan = renderPlan(slot, useReferences.getState().detail);
  const size = plan.kind === "asis" ? { width: slot.width, height: slot.height } : plan.out;
  if (accepts(model.size, size)) {
    form.setForm({ aspect: reduced(size), exactSize: size });
  } else {
    form.setForm({ aspect: nearestAspect(size.width / size.height), exactSize: null });
  }
}

function formShape(): number | null {
  const { form, model } = formModel();
  if (!model) return null;
  const size = sizeNow(model, form);
  return size.width / size.height;
}

/** Crops the reference to the shape of the form. */
export function cropToForm(slot: Slot): void {
  const shape = formShape();
  if (shape !== null) setCrop(slot.id, cropToShape(slot.width, slot.height, shape), slot.source);
}

/** Fits to the form's pixels or extends the canvas to its proportions, with empty margins. */
export function layOutToForm(slot: Slot, kind: Layout["kind"]): void {
  const { form, model } = formModel();
  if (model) setLayout(slot.id, { kind, target: sizeNow(model, form) });
}
