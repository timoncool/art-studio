import { create } from "zustand";
import { art, type ModelCard, type PictureRef, type Size } from "../../../../lib/art";
import { currentProjectVersion } from "../../../projects/current";
import { sizeNow } from "../../form/size";
import { useCreate } from "../../createStore";
import type { SwitchChange, SwitchLine, Words } from "../../sections";
import { bitmapOf, rendered } from "./image";
import { addVerdict, codeOf, cropToShape, cutCount, sameShape, followLimit, limitOf, moved, orderMap, PictureError, renderPlan, renumbered, unworded, type Detail, type Layout, type Meaning, type Rect, type Slot } from "./logic";

type Notice = Words & { replacementSlot?: string };

type State = {
  slots: Slot[];
  detail: Detail;
  /** What the person should know about the last change of the slots (a cut after a model switch, a refused file). */
  notice: Notice | null;
  /** Slots taken away a moment ago, with the places they had; null when there is nothing to take back. */
  undo: { removed: { at: number; slot: Slot }[]; token: number; promptBefore: string; promptAfter: string } | null;
};

export const UNDO_MS = 8000;

export const useReferences = create<State>(() => ({ slots: [], detail: "normal", notice: null, undo: null }));

const state = () => useReferences.getState();
let counter = 0;
const asked = new Map<string, number>();

/** Keeps the `@N` the person typed on the same pictures after the order of the slots changed. */
function renumberPrompt(before: Slot[], after: Slot[]): void {
  const form = useCreate.getState();
  const next = renumbered(form.prompt, orderMap(before, after));
  if (next !== form.prompt) form.set({ prompt: next });
}

function patch(id: string, change: Partial<Slot>) {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.id === id ? { ...slot, ...change } : slot)) }));
}

export const urlOf = (source: PictureRef): string => (source.work ? art.fileUrl(source.work) : art.inputUrl(source.input ?? ""));

async function keepRendered(png: Blob): Promise<PictureRef> {
  const input = await art.addInput(png);
  return { input: input.id };
}

/** Makes the picture of a slot ready for the model: as it is, or drawn again (cropped, with margins, reduced) and kept as an input. */
export async function prepare(id: string): Promise<void> {
  let slot = state().slots.find((one) => one.id === id);
  if (!slot) return;
  const ask = ++counter;
  asked.set(id, ask);
  const unknownSize = slot.width === 0 || slot.height === 0;
  const verify = unknownSize || slot.sent.state === "failed";
  // A project may deliberately keep the current form. Replacing the form or
  // changing its crop invalidates the request, not merely a project name change.
  const current = () => asked.get(id) === ask;
  let bitmap: ImageBitmap | undefined;
  patch(id, { sent: { state: "pending" } });
  try {
    if (verify) {
      bitmap = await bitmapOf(urlOf(slot.source));
      if (!current()) return;
      patch(id, { width: bitmap.width, height: bitmap.height });
      slot = state().slots.find((one) => one.id === id);
      if (!slot) return;
    }
    const plan = renderPlan(slot, state().detail);
    let ref: PictureRef = slot.source;
    if (plan.kind === "render") {
      bitmap ??= await bitmapOf(urlOf(slot.source));
      if (!current()) return;
      const png = await rendered(bitmap, plan);
      if (!current()) return;
      ref = await keepRendered(png);
    }
    if (current()) patch(id, { sent: { state: "ready", ref } });
  } catch (problem) {
    if (!current()) return;
    console.warn("[references] a reference was not prepared:", problem);
    patch(id, { sent: { state: "failed", code: codeOf(problem, "prepare_failed") } });
  } finally {
    bitmap?.close();
  }
}

function newSlot(id: string, source: PictureRef, size: Size, offer: boolean): Slot {
  return {
    id, source, width: size.width, height: size.height, enabled: true, meaning: "none", crop: null, pad: null, offer,
    sent: { state: "pending" },
  };
}

function open(source: PictureRef, size: Size, offer: boolean, crop: Rect | null = null): Slot {
  const slot = { ...newSlot(`ref-${++counter}`, source, size, offer), crop };
  useReferences.setState((now) => ({ slots: [...now.slots, slot], notice: null, undo: null }));
  void prepare(slot.id);
  return slot;
}

/** Adds a picture of the library: a work by its id. */
export async function addWork(work: string, offer = false): Promise<Slot | null> {
  const project = currentProjectVersion();
  const found = await art.work(work);
  if (currentProjectVersion() !== project || refusesAdd()) return null;
  return open({ work }, { width: found.width, height: found.height }, offer);
}

export function refusesAdd(target?: Slot): boolean {
  const form = useCreate.getState();
  const model = form.models.find((card) => card.id === form.modelId);
  // A disabled slot stays disabled, so replacement needs support but no capacity.
  const used = target?.enabled === false ? [] : state().slots.filter((slot) => slot !== target);
  const why = addVerdict(model, used);
  if (why) setNotice(target ? { ...why, replacementSlot: target.id } : why);
  return why !== null;
}

function replacementTarget(id: string): Slot {
  const target = state().slots.find((slot) => slot.id === id);
  if (!target) throw new PictureError("reference_slot_missing");
  return target;
}

async function replaceSource(id: string, source: PictureRef, size: Size, project: number, preloaded?: ImageBitmap): Promise<Slot | null> {
  if (currentProjectVersion() !== project || refusesAdd(replacementTarget(id))) return null;
  let bitmap = preloaded;
  let own = false;
  try {
    const slot = newSlot(id, source, size, false);
    let detail: Detail;
    let ref: PictureRef;
    do {
      if (currentProjectVersion() !== project) return null;
      detail = state().detail;
      const plan = renderPlan(slot, detail);
      ref = source;
      if (plan.kind === "render") {
        if (!bitmap) {
          bitmap = await bitmapOf(urlOf(source));
          own = true;
        }
        if (currentProjectVersion() !== project) return null;
        const png = await rendered(bitmap, plan);
        if (currentProjectVersion() !== project) return null;
        ref = await keepRendered(png);
      }
    } while (detail !== state().detail);

    if (currentProjectVersion() !== project) return null;
    const target = replacementTarget(id);
    if (refusesAdd(target)) return null;
    const replacement: Slot = {
      ...slot, enabled: target.enabled, autoOff: target.autoOff, meaning: target.meaning, sent: { state: "ready", ref },
    };
    // Results from the old picture must not publish under the retained slot ID.
    asked.delete(id);
    useReferences.setState((now) => ({
      slots: now.slots.map((one) => one === target ? replacement : one),
      notice: now.notice?.replacementSlot !== id ? now.notice : now.undo ? removalNotice(now.undo.removed.length) : null,
    }));
    return replacement;
  } finally {
    if (own) bitmap?.close();
  }
}

export async function replaceWork(id: string, work: string, project: number): Promise<Slot | null> {
  if (currentProjectVersion() !== project || refusesAdd(replacementTarget(id))) return null;
  await art.work(work);
  if (currentProjectVersion() !== project) return null;
  const source = { work };
  const bitmap = await bitmapOf(urlOf(source));
  try {
    return await replaceSource(id, source, { width: bitmap.width, height: bitmap.height }, project, bitmap);
  } finally {
    bitmap.close();
  }
}

/** Adds a picture already kept in the library inputs. */
export function addStoredInput(input: { id: string; width: number; height: number }): Slot | null {
  if (refusesAdd()) return null;
  return open({ input: input.id }, { width: input.width, height: input.height }, false);
}

/** Replaces a slot's picture with an input that was already kept. */
export function replaceStoredInput(id: string, input: { id: string; width: number; height: number }, project: number): Promise<Slot | null> {
  return replaceSource(id, { input: input.id }, { width: input.width, height: input.height }, project);
}

/** Adds a picture given as a file; anything that is not a picture is refused with words. */
export async function addFile(file: Blob): Promise<Slot | null> {
  if (!file.type.startsWith("image/") && !("name" in file && /\.(jph|jxl)$/i.test(String(file.name)))) {
    useReferences.setState({ notice: { key: "create.refs.notPicture" } });
    return null;
  }
  const project = currentProjectVersion();
  try {
    const input = await art.addInput(file);
    if (project !== currentProjectVersion() || refusesAdd()) return null;
    const form = useCreate.getState();
    const model = form.models.find((one) => one.id === form.modelId);
    if (!model) return null;
    const target = sizeNow(model, form);
    const shape = target.width / target.height;
    const crop = sameShape(input.width / input.height, shape) ? null : cropToShape(input.width, input.height, shape);
    return open({ input: input.id }, { width: input.width, height: input.height }, false, crop);
  } catch (problem) {
    if (currentProjectVersion() === project) noticeNotKept(problem);
    return null;
  }
}

export function setNotice(notice: Notice): void {
  useReferences.setState({ notice });
}

export function noticeNotKept(problem: unknown, replacementSlot?: string): void {
  const notice: Words = { key: "create.refs.notKept", values: { code: codeOf(problem, "add_failed") } };
  setNotice(replacementSlot === undefined ? notice : { ...notice, replacementSlot });
}

const REMOVAL_NOTICE = "create.refs.removed";
const removalNotice = (count: number): Words => ({ key: REMOVAL_NOTICE, values: { count } });

function takeAway(ids: string[]): void {
  const before = state().slots;
  const removed = before.flatMap((slot, at) => (ids.includes(slot.id) ? [{ at, slot }] : []));
  if (removed.length === 0) return;
  for (const { slot } of removed) asked.delete(slot.id);
  const token = ++counter;
  const after = before.filter((slot) => !ids.includes(slot.id));
  const promptBefore = useCreate.getState().prompt;
  useReferences.setState({ slots: after, notice: removalNotice(removed.length) });
  renumberPrompt(before, after);
  useReferences.setState({ undo: { removed, token, promptBefore, promptAfter: useCreate.getState().prompt } });
  setTimeout(() => {
    const { undo, notice } = state();
    if (undo?.token !== token) return;
    useReferences.setState({ undo: null, notice: notice?.key === REMOVAL_NOTICE ? null : notice });
  }, UNDO_MS);
}

export function remove(id: string): void {
  takeAway([id]);
}

export function clear(): void {
  takeAway(state().slots.map((slot) => slot.id));
}

/** Puts back what the last removal took away, each at the place it had. */
export function undoRemoval(): void {
  const undo = state().undo;
  if (!undo) return;
  const kept = state().slots;
  const slots = kept.slice();
  for (const { at, slot } of undo.removed) slots.splice(Math.min(at, slots.length), 0, slot);
  useReferences.setState({ slots, undo: null, notice: null });
  const form = useCreate.getState();
  if (form.prompt === undo.promptAfter) form.set({ prompt: undo.promptBefore });
  else renumberPrompt(kept, slots);
  for (const { slot } of undo.removed) if (slot.sent.state === "pending") void prepare(slot.id);
}

/** What the person chose stands against a later model switch: the slot no longer comes back by itself. */
const decided = (slot: Slot, enabled: boolean): Slot => {
  const made: Slot = { ...slot, enabled };
  delete made.autoOff;
  return made;
};

export function toggle(id: string): void {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.id === id ? decided(slot, !slot.enabled) : slot)) }));
}

export function switchOffAll(): void {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => decided(slot, false)) }));
}

/** Leaves the first `limit` references on and switches the later ones off. */
export function keepFirst(limit: number): void {
  let on = 0;
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.enabled && ++on > limit ? { ...slot, enabled: false } : slot)) }));
}

/** Makes the change a problem's fix names. */
export function applyFix(fix: { kind: "off" | "first" | "retry"; values?: Record<string, string | number>; slot?: string }): void {
  if (fix.kind === "off") switchOffAll();
  else if (fix.kind === "first") {
    const limit = Number(fix.values?.limit);
    if (Number.isNaN(limit)) throw new Error("the fix \"first\" was given no limit");
    keepFirst(limit);
  }
  else if (fix.slot) void prepare(fix.slot);
}

export function move(id: string, step: -1 | 1): void {
  const before = state().slots;
  const after = moved(before, before.findIndex((slot) => slot.id === id), step);
  if (after === before) return;
  useReferences.setState({ slots: after });
  renumberPrompt(before, after);
}

export function setMeaning(id: string, meaning: Meaning): void {
  patch(id, { meaning });
}

export function setCrop(id: string, crop: Rect | null, source?: PictureRef): void {
  // Source identity distinguishes replacements even when the same work is dropped again.
  if (source !== undefined && state().slots.find((slot) => slot.id === id)?.source !== source) return;
  patch(id, { crop, offer: false });
  void prepare(id);
}

export function setLayout(id: string, layout: Layout | undefined): void {
  patch(id, { layout, pad: null, offer: false });
  void prepare(id);
}

export function dismissOffer(id: string): void {
  patch(id, { offer: false });
}

export function setDetail(detail: Detail): void {
  if (detail === state().detail) return;
  useReferences.setState({ detail });
  for (const slot of state().slots) void prepare(slot.id);
}

export function dismissNotice(): void {
  useReferences.setState({ notice: null, undo: null });
}

export function retry(id: string): void {
  void prepare(id);
}

/** Switches off the enabled slots a model cannot take (the later ones); nothing is deleted, a switch on brings one back. */
export function cutTo(limit: number): void {
  const cut = cutCount(state().slots, limit);
  if (cut === 0) return;
  keepFirst(limit);
  useReferences.setState({ notice: { key: "create.refs.cut", values: { limit, removed: cut } }, undo: null });
}

/** Puts the slots in line with the model the form moved to: what it cannot take goes off, what an earlier switch turned off comes back. */
export function followModel(model: ModelCard | undefined): SwitchChange | null {
  if (!model) return null;
  const limit = limitOf(model.caps);
  const before = state().slots;
  const { slots, off, back } = followLimit(before, limit);
  if (off.length === 0 && back.length === 0) return null;
  useReferences.setState({ slots });
  const lines: SwitchLine[] = [];
  if (off.length > 0) lines.push({ key: limit > 0 ? "create.refs.switchOff" : "create.refs.switchOffNone", values: { count: off.length, limit } });
  if (back.length > 0) lines.push({ key: "create.refs.switchBack", values: { count: back.length } });
  const was = new Map(before.map((slot) => [slot.id, { enabled: slot.enabled, autoOff: slot.autoOff }]));
  return {
    lines,
    undo: () => useReferences.setState((now) => ({
      slots: now.slots.map((slot) => {
        const own = was.get(slot.id);
        if (!own) return slot;
        const restored: Slot = { ...slot, enabled: own.enabled };
        if (own.autoOff) restored.autoOff = true;
        else delete restored.autoOff;
        return restored;
      }),
    })),
  };
}

/** Gives the slots back what a past recipe sent; a recipe without references leaves none. */
export function recallRefs(refs: PictureRef[] | undefined, family?: string): void {
  asked.clear();
  const list = refs ? refs.filter((ref) => ref.work || ref.input) : [];
  const form = useCreate.getState();
  const back = unworded(form.prompt, list.length, family);
  if (back.prompt !== form.prompt) form.set({ prompt: back.prompt });
  const slots: Slot[] = list.map((ref, at) => ({
    id: `ref-${++counter}`, source: ref, width: 0, height: 0, enabled: true, meaning: back.meanings[at], crop: null, pad: null, offer: false,
    sent: { state: "pending" },
  }));
  useReferences.setState({ slots, notice: null, undo: null });
  for (const slot of slots) void prepare(slot.id);
}
