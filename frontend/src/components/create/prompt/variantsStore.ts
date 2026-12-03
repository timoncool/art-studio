import { create } from "zustand";
import { art, type PromptAsk, type VariantList } from "../../../lib/art";
import { touchSections } from "../sections";
import { faultOf, inField, refusesText, usesSyntax, type Fault } from "./faults";
import { stripComments } from "./syntax";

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
  /** How many ways the typed text alone has, which the list is drawn from; `total` also counts the ways the chosen styles add. */
  listTotal: number;
  listCapped: boolean;
  /** The service refused the text. */
  fault: Fault | null;
  /** The ask itself failed (no network, the program failing): the text is not judged and the launch is not blocked. */
  failure: Fault | null;
  open: boolean;
  /** How the list in the panel is made. */
  mode: VariantMode;
  /** How the pictures of a launch are made: each from its seed, or one for every way the prompt can be written. */
  launch: VariantMode;
  shown: number;
  seed: number;
  /** Asks the service about the text after a pause in typing; a text with no syntax and no styles is one text and is not asked. */
  check: (ask: PromptAsk | null) => void;
  /** Asks again about the same text, as after a failure. */
  retry: () => void;
  setOpen: (open: boolean) => void;
  setMode: (mode: VariantMode) => void;
  setLaunch: (launch: VariantMode) => void;
  more: () => void;
  again: () => void;
};

let timer: ReturnType<typeof setTimeout> | undefined;
let turn = 0;

const same = (a: PromptAsk | null, b: PromptAsk | null) => JSON.stringify(a) === JSON.stringify(b);
const hasSyntax = ({ prompt, negative = "", styles = [] }: PromptAsk): boolean =>
  usesSyntax(prompt, styles) || usesSyntax(negative, []);
const blank = { phase: "idle" as const, total: 1, capped: false, list: [], listTotal: 1, listCapped: false, fault: null, failure: null };

const refusalOf = async (ask: PromptAsk): Promise<Fault | null> => {
  try {
    await art.variants({ ...ask, mode: "all", first: 1 });
    return null;
  } catch (problem) {
    const fault = faultOf(problem);
    if (!refusesText(fault)) throw problem;
    return fault;
  }
};

/** Whose fault a refusal is: the typed prompt on its own is asked first, then with its styles; the negative part and the styles are separate texts, so a place they name is not a place of the prompt field. */
export async function locate(asked: PromptAsk, fault: Fault): Promise<Fault> {
  const styles = asked.styles ?? [];
  if (!asked.negative && styles.length === 0) return fault;
  const alone = await refusalOf({ prompt: asked.prompt, model: asked.model, guidance: asked.guidance });
  if (alone) return alone;
  if (asked.negative && (styles.length === 0 || !(await refusalOf({ prompt: asked.prompt, styles, model: asked.model, guidance: asked.guidance })))) return inField(fault, "negative");
  return inField(fault, "style");
}

/** The most pictures one launch makes (`MAX_COUNT` of the service). */
export const MOST_PICTURES = 64;

export type LaunchPlan = { ways: "all"; pictures: number } | null;

/** What the launch makes in the mode "all combinations": a picture for every way the text is written. Null while the mode is random, the text is one text, or the answer is not in. */
export function launchPlanOf(state: Pick<State, "launch" | "asked" | "phase" | "total" | "fault">, prompt?: string): LaunchPlan {
  if (state.launch !== "all" || !state.asked || state.phase !== "ready" || state.fault || state.total <= 1) return null;
  if (prompt !== undefined && stripComments(state.asked.prompt).trim() !== prompt.trim()) return null;
  return { ways: "all", pictures: state.total };
}

/** The all-combinations launch has no count to go by yet: the text was changed and the service has not answered. */
export const countingFor = (state: Pick<State, "launch" | "asked" | "phase">): boolean => state.launch === "all" && state.asked !== null && state.phase === "loading";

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
      const own = listed ?? answer;
      set({ phase: "ready", total: answer.total, capped: answer.capped, list: listed ? listed.variants : [], listTotal: own.total, listCapped: own.capped, fault: null, failure: null });
    } catch (problem) {
      const first = faultOf(problem);
      let fault: Fault | null = null;
      let failure: Fault | null = null;
      if (refusesText(first)) {
        try {
          fault = await locate(asked, first);
        } catch (second) {
          failure = faultOf(second);
        }
      } else {
        failure = first;
      }
      if (mine !== turn) return;
      set({ phase: "error", total: 1, capped: false, list: [], listTotal: 1, listCapped: false, fault, failure });
    }
    touchSections();
  };
  const settle = (immediate: boolean) => {
    clearTimeout(timer);
    const { asked, open } = get();
    if (!asked || (!open && !hasSyntax(asked))) {
      turn += 1;
      set(blank);
      touchSections();
      return;
    }
    if (immediate) void run();
    else timer = setTimeout(() => void run(), DELAY_MS);
  };
  return {
    asked: null, ...blank, open: false, mode: "all", launch: "random", shown: PAGE, seed: 1,
    check: (ask) => {
      if (same(get().asked, ask)) return;
      turn += 1;
      // the answer in hand belongs to the old text: until the new one is in, nothing may be counted from it
      const waits = ask !== null && (get().open || hasSyntax(ask));
      set({ asked: ask, ...(waits ? { phase: "loading" as const, fault: null, failure: null } : {}) });
      settle(false);
      touchSections();
    },
    retry: () => settle(true),
    setOpen: (open) => {
      set({ open, ...(open ? { shown: PAGE, seed: Math.floor(Math.random() * 2 ** 31) } : {}) });
      settle(true);
    },
    setMode: (mode) => {
      set({ mode, shown: PAGE });
      settle(true);
    },
    setLaunch: (launch) => {
      set({ launch });
      touchSections();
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
