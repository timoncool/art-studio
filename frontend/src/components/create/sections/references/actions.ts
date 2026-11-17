import { sizeFor } from "../../../../lib/art";
import { aspectFor } from "../../createLogic";
import { useCreate } from "../../createStore";
import { cropToShape, nearestAspect, sameShape, shapeOf, type Slot } from "./logic";
import { addFile, addWork, dismissOffer, noticeNotKept, setCrop, setPad } from "./store";

const formModel = () => {
  const form = useCreate.getState();
  return { form, model: form.models.find((card) => card.id === form.modelId) };
};

/**
 * Sends a work of the library into the references. The size of the form follows when a size of the model has the
 * picture's own; when the shape only differs, the card offers to crop it to the form or to set it on margins.
 */
export async function addReference(work: string): Promise<void> {
  let slot: Slot;
  try {
    slot = await addWork(work, true);
  } catch (problem) {
    noticeNotKept(problem);
    return;
  }
  const { form, model } = formModel();
  if (!model) return;
  const own = aspectFor(model, { width: slot.width, height: slot.height });
  if (own) {
    form.set({ aspect: own });
    dismissOffer(slot.id);
    return;
  }
  const target = sizeFor(model, form.aspect);
  if (sameShape(slot.width / slot.height, target.width / target.height)) dismissOffer(slot.id);
}

/** Puts the tag of a reference at the end of the prompt. */
export function insertTag(number: number): void {
  const { form } = formModel();
  if (form.mode) return;
  const gap = form.prompt === "" || /\s$/.test(form.prompt) ? "" : " ";
  form.set({ prompt: `${form.prompt}${gap}@${number} ` });
}

/** Adds the pictures among the given files, in their order. */
export async function addFiles(files: Iterable<Blob>): Promise<void> {
  for (const file of files) await addFile(file);
}

/** Sets the form to the aspect nearest to the shape of the reference as it will be sent. */
export function takeSizeFrom(slot: Slot): void {
  useCreate.getState().set({ aspect: nearestAspect(shapeOf(slot)) });
}

function formShape(): number | null {
  const { form, model } = formModel();
  if (!model) return null;
  const size = sizeFor(model, form.aspect);
  return size.width / size.height;
}

/** Crops the reference to the shape of the form. */
export function cropToForm(slot: Slot): void {
  const shape = formShape();
  if (shape !== null) setCrop(slot.id, cropToShape(slot.width, slot.height, shape));
}

/** Sets the reference on a canvas of the form's shape; the margins are plain, nothing is drawn in them. */
export function fitToForm(slot: Slot): void {
  const shape = formShape();
  if (shape !== null) setPad(slot.id, shape);
}
