import { create } from "zustand";
import { art, type PromptAsk, type VariantList } from "../../../lib/art";
import { touchSections } from "../sections";
import { faultOf, usesSyntax, type Fault } from "./faults";

export type VariantMode = "all" | "random";
export const PAGE = 20;
export const MOST = 200;
const DELAY_MS = 350;

type State = {
  /** The text the answer below was made for; null while nothing is asked. */
  asked: PromptAsk | null;
  phase: "idle" | "loading" | "ready" | "error";
  total: number;
  capped: boolean;
  list: VariantList["variants"];
  fault: Fault | null;
  open: boolean;
  mode: VariantMode;
  shown: number;
  seed: number;
  /** Asks the service about the text after a pause in typing; a text with no syntax and no styles is one text and is not asked. */
  check: (ask: PromptAsk | null) => void;
  setOpen: (open: boolean) => void;
  setMode: (mode: VariantMode) => void;
  more: () => void;
  again: () => void;
};

let timer: ReturnType<typeof setTimeout> | undefined;
let turn = 0;

const same = (a: PromptAsk | null, b: PromptAsk | null) => JSON.stringify(a) === JSON.stringify(b);
const blank = { phase: "idle" as const, total: 1, capped: false, list: [], fault: null };

export const useVariants = create<State>((set, get) => {
  const run = async () => {
    const { asked, mode, shown, seed, open } = get();
    if (!asked) return;
    const mine = (turn += 1);
    set({ phase: "loading" });
    const styled = (asked.styles ?? []).length > 0;
    try {
      // the count and the faults are those of the text with its styles; the list the person picks from is the typed text alone
      const counted = !open || styled ? await art.variants({ ...asked, mode: "all", first: 1 }) : null;
      const listed = open ? await art.variants({ ...asked, styles: undefined, mode, first: mode === "all" ? shown : undefined, count: mode === "random" ? shown : undefined, seed: mode === "random" ? seed : undefined }) : null;
      if (mine !== turn) return;
      const answer = counted ?? listed;
      if (!answer) return;
      set({ phase: "ready", total: answer.total, capped: answer.capped, list: listed ? listed.variants : [], fault: null });
    } catch (problem) {
      if (mine !== turn) return;
      set({ phase: "error", total: 0, capped: false, list: [], fault: faultOf(problem) });
    }
    touchSections();
  };
  const settle = (immediate: boolean) => {
    clearTimeout(timer);
    const { asked, open } = get();
    if (!asked || (!open && !usesSyntax(asked.prompt, asked.styles ?? []))) {
      turn += 1;
      set(blank);
      touchSections();
      return;
    }
    if (immediate) void run();
    else timer = setTimeout(() => void run(), DELAY_MS);
  };
  return {
    asked: null, ...blank, open: false, mode: "all", shown: PAGE, seed: 1,
    check: (ask) => {
      if (same(get().asked, ask)) return;
      set({ asked: ask });
      settle(false);
    },
    setOpen: (open) => {
      set({ open, ...(open ? { shown: PAGE, seed: Math.floor(Math.random() * 2 ** 31) } : {}) });
      settle(true);
    },
    setMode: (mode) => {
      set({ mode, shown: PAGE });
      settle(true);
    },
    more: () => {
      set({ shown: Math.min(MOST, get().shown + PAGE) });
      settle(true);
    },
    again: () => {
      set({ seed: Math.floor(Math.random() * 2 ** 31) });
      settle(true);
    },
  };
});
