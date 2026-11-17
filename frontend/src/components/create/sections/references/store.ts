import { create } from "zustand";
import { art, ArtError, type PictureRef, type Size } from "../../../../lib/art";
import type { Words } from "../../sections";
import { bitmapOf, rendered } from "./image";
import { cutCount, moved, renderPlan, type Detail, type Meaning, type Rect, type Slot } from "./logic";

type State = {
  slots: Slot[];
  detail: Detail;
  /** What the person should know about the last change of the slots (a cut after a model switch, a refused file). */
  notice: Words | null;
  /** Slots taken away a moment ago, with the places they had; null when there is nothing to take back. */
  undo: { removed: { at: number; slot: Slot }[]; token: number } | null;
};

export const UNDO_MS = 8000;

export const useReferences = create<State>(() => ({ slots: [], detail: "normal", notice: null, undo: null }));

const state = () => useReferences.getState();
let counter = 0;
const asked = new Map<string, number>();

const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

function patch(id: string, change: Partial<Slot>) {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.id === id ? { ...slot, ...change } : slot)) }));
}

export const urlOf = (source: PictureRef): string => (source.work ? art.fileUrl(source.work) : art.inputUrl(source.input ?? ""));

/** Makes the picture of a slot ready for the model: as it is, or drawn again (cropped, with margins, reduced) and kept as an input. */
export async function prepare(id: string): Promise<void> {
  let slot = state().slots.find((one) => one.id === id);
  if (!slot) return;
  const ask = ++counter;
  asked.set(id, ask);
  const unknownSize = slot.width === 0 || slot.height === 0;
  const verify = unknownSize || slot.sent.state === "failed";
  patch(id, { sent: { state: "pending" } });
  let reading = false;
  try {
    if (verify) {
      reading = true;
      const bitmap = await bitmapOf(urlOf(slot.source));
      reading = false;
      if (asked.get(id) !== ask) return;
      patch(id, { width: bitmap.width, height: bitmap.height });
      slot = state().slots.find((one) => one.id === id);
      if (!slot) return;
    }
    const plan = renderPlan(slot, state().detail);
    let ref: PictureRef = slot.source;
    if (plan.kind === "render") {
      const input = await art.addInput(await rendered(await bitmapOf(urlOf(slot.source)), plan));
      ref = { input: input.id };
    }
    if (asked.get(id) === ask) patch(id, { sent: { state: "ready", ref } });
  } catch (problem) {
    if (asked.get(id) === ask) patch(id, { sent: { state: "failed", code: reading ? "picture_gone" : problem instanceof ArtError ? problem.code : "prepare_failed", detail: message(problem) } });
  }
}

function open(source: PictureRef, size: Size, offer: boolean): Slot {
  const slot: Slot = {
    id: `ref-${++counter}`, source, width: size.width, height: size.height, enabled: true, meaning: "none", crop: null, pad: null, offer,
    sent: { state: "pending" },
  };
  useReferences.setState((now) => ({ slots: [...now.slots, slot], notice: null, undo: null }));
  void prepare(slot.id);
  return slot;
}

/** Adds a picture of the library: a work by its id. */
export async function addWork(work: string, offer = false): Promise<Slot> {
  const found = await art.work(work);
  return open({ work }, { width: found.width, height: found.height }, offer);
}

/** Adds a picture given as a file; anything that is not a picture is refused with words. */
export async function addFile(file: Blob): Promise<Slot | null> {
  if (!file.type.startsWith("image/")) {
    useReferences.setState({ notice: { key: "create.refs.notPicture" } });
    return null;
  }
  try {
    const input = await art.addInput(file);
    return open({ input: input.id }, { width: input.width, height: input.height }, false);
  } catch (problem) {
    noticeNotKept(problem);
    return null;
  }
}

export function setNotice(notice: Words): void {
  useReferences.setState({ notice });
}

export function noticeNotKept(problem: unknown): void {
  useReferences.setState({ notice: { key: "create.refs.notKept", values: { detail: message(problem) } } });
}

function takeAway(ids: string[]): void {
  const removed = state().slots.flatMap((slot, at) => (ids.includes(slot.id) ? [{ at, slot }] : []));
  if (removed.length === 0) return;
  for (const { slot } of removed) asked.delete(slot.id);
  const token = ++counter;
  useReferences.setState((now) => ({
    slots: now.slots.filter((slot) => !ids.includes(slot.id)),
    notice: { key: "create.refs.removed", values: { count: removed.length } },
    undo: { removed, token },
  }));
  setTimeout(() => {
    if (state().undo?.token === token) useReferences.setState({ undo: null, notice: null });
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
  const slots = state().slots.slice();
  for (const { at, slot } of undo.removed) slots.splice(Math.min(at, slots.length), 0, slot);
  useReferences.setState({ slots, undo: null, notice: null });
  for (const { slot } of undo.removed) if (slot.sent.state === "pending") void prepare(slot.id);
}

export function toggle(id: string): void {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.id === id ? { ...slot, enabled: !slot.enabled } : slot)) }));
}

export function switchOffAll(): void {
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => ({ ...slot, enabled: false })) }));
}

/** Leaves the first `limit` references on and switches the later ones off. */
export function keepFirst(limit: number): void {
  let on = 0;
  useReferences.setState((now) => ({ slots: now.slots.map((slot) => (slot.enabled && ++on > limit ? { ...slot, enabled: false } : slot)) }));
}

/** Makes the change a problem's fix names. */
export function applyFix(fix: { kind: "off" | "first" | "retry"; values?: Record<string, string | number>; slot?: string }): void {
  if (fix.kind === "off") switchOffAll();
  else if (fix.kind === "first") keepFirst(Number(fix.values?.limit ?? 0));
  else if (fix.slot) void prepare(fix.slot);
}

export function move(id: string, step: -1 | 1): void {
  useReferences.setState((now) => ({ slots: moved(now.slots, now.slots.findIndex((slot) => slot.id === id), step) }));
}

export function setMeaning(id: string, meaning: Meaning): void {
  patch(id, { meaning });
}

export function setCrop(id: string, crop: Rect | null): void {
  patch(id, { crop, offer: false });
  void prepare(id);
}

export function setPad(id: string, pad: number | null): void {
  patch(id, { pad, offer: false });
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

/** Gives the slots back what a past recipe sent; a recipe without references leaves none. */
export function recallRefs(refs: PictureRef[] | undefined): void {
  asked.clear();
  const list = (refs ?? []).filter((ref) => ref.work || ref.input);
  const slots: Slot[] = list.map((ref) => ({
    id: `ref-${++counter}`, source: ref, width: 0, height: 0, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
    sent: { state: "pending" },
  }));
  useReferences.setState({ slots, notice: null, undo: null });
  for (const slot of slots) void prepare(slot.id);
}
