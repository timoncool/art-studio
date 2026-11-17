import { create } from "zustand";
import type { ParseKeys } from "i18next";

/** What a notice says, in the window's words. */
export type Words = { key: ParseKeys<"t">; values?: Record<string, string | number> };

/** A reversible action that was done at once and can be taken back while its notice is shown. `commit` runs when the
 * notice goes away without "Undo": the moment the action becomes final. */
export type Offer = { words: Words; undo: () => void; commit?: () => void; ms?: number };
export type UndoItem = { id: number; words: Words; ms: number };

/** The least time a notice with "Undo" stays, and the time it stays by default. */
export const UNDO_MIN_MS = 6000;
export const UNDO_MS = 8000;
/** More notices than this at once: the oldest becomes final and leaves. */
export const UNDO_SHOWN = 3;

type Live = { offer: Offer; timer: ReturnType<typeof setTimeout> | null; left: number; since: number };

type State = {
  items: UndoItem[];
  /** Does nothing by itself: the action is already done. Shows its notice and returns the notice's id. */
  offer: (offer: Offer) => number;
  /** Takes the action back and removes its notice; false when the notice is already gone. */
  takeBack: (id: number) => boolean;
  /** Takes back the newest action still on offer; false when there is none. */
  takeBackLast: () => boolean;
  /** Removes the notice at once and makes the action final. */
  dismiss: (id: number) => void;
  /** Stops the notice's clock while the pointer or the focus is on it, and starts it again with the time that was left. */
  hold: (id: number) => void;
  release: (id: number) => void;
};

const live = new Map<number, Live>();
let nextId = 1;

export const useUndo = create<State>((set, get) => {
  const drop = (id: number): Live | undefined => {
    const entry = live.get(id);
    if (!entry) return undefined;
    if (entry.timer !== null) clearTimeout(entry.timer);
    live.delete(id);
    set({ items: get().items.filter((item) => item.id !== id) });
    return entry;
  };
  const finish = (id: number) => drop(id)?.offer.commit?.();
  const start = (id: number) => {
    const entry = live.get(id);
    if (!entry) return;
    entry.since = Date.now();
    entry.timer = setTimeout(() => finish(id), entry.left);
  };
  return {
    items: [],
    offer: (offer) => {
      const id = nextId++;
      const ms = Math.max(UNDO_MIN_MS, offer.ms ?? UNDO_MS);
      live.set(id, { offer, timer: null, left: ms, since: 0 });
      const items = [...get().items, { id, words: offer.words, ms }];
      set({ items });
      start(id);
      for (const old of items.slice(0, Math.max(0, items.length - UNDO_SHOWN))) finish(old.id);
      return id;
    },
    takeBack: (id) => {
      const entry = drop(id);
      entry?.offer.undo();
      return entry !== undefined;
    },
    takeBackLast: () => {
      const last = get().items.at(-1);
      return last ? get().takeBack(last.id) : false;
    },
    dismiss: finish,
    hold: (id) => {
      const entry = live.get(id);
      if (!entry || entry.timer === null) return;
      clearTimeout(entry.timer);
      entry.timer = null;
      entry.left = Math.max(1000, entry.left - (Date.now() - entry.since));
    },
    release: (id) => {
      const entry = live.get(id);
      if (entry && entry.timer === null) start(id);
    },
  };
});

/** Shows a notice with "Undo" for an action that was already done. */
export const offerUndo = (offer: Offer): number => useUndo.getState().offer(offer);
