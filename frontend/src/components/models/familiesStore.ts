import { create } from "zustand";
import { CatalogFailure } from "../../lib/catalog";
import { familiesApi, type Installed, type Overview } from "../../lib/families";
import type { Consent } from "./familiesLogic";

/** A refusal or failure told in the service's own words with its stable code. */
export type Trouble = { code: string; detail: string };

const trouble = (problem: unknown): Trouble =>
  problem instanceof CatalogFailure ? { code: problem.code, detail: problem.message } : { code: "window", detail: problem instanceof Error ? problem.message : String(problem) };

type State = {
  overview: Overview | null;
  phase: "idle" | "loading" | "ready" | "failed";
  problem: Trouble | null;
  /** The install being asked about: what, how big, and whether the free space holds it. */
  asking: Consent | null;
  starting: boolean;
  /** The families whose quantization the person chose on a card, by family id. */
  quants: Record<string, string>;
  /** What the last install answered: the models that install and will not run, and the files left as they are. */
  last: Installed | null;
  installProblem: Trouble | null;
  refreshing: boolean;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  ask: (consent: Consent | null) => void;
  start: () => Promise<boolean>;
  chooseQuant: (family: string, quant: string | null) => void;
  clearInstallProblem: () => void;
};

export const useFamilies = create<State>((set, get) => ({
  overview: null,
  phase: "idle",
  problem: null,
  asking: null,
  starting: false,
  quants: {},
  last: null,
  installProblem: null,
  refreshing: false,
  load: async () => {
    if (get().overview === null) set({ phase: "loading" });
    try {
      set({ overview: await familiesApi.overview(), phase: "ready", problem: null });
    } catch (problem) {
      set({ phase: "failed", problem: trouble(problem) });
    }
  },
  refresh: async () => {
    set({ refreshing: true, installProblem: null });
    try {
      await familiesApi.refresh();
      await get().load();
    } catch (problem) {
      set({ installProblem: trouble(problem) });
    } finally {
      set({ refreshing: false });
    }
  },
  ask: (consent) => set({ asking: consent, installProblem: null }),
  start: async () => {
    const consent = get().asking;
    if (!consent) return false;
    set({ starting: true, installProblem: null });
    try {
      const answer = await familiesApi.install(consent.ask);
      set({ last: answer, asking: null });
      await get().load();
      return true;
    } catch (problem) {
      set({ installProblem: trouble(problem), asking: null });
      return false;
    } finally {
      set({ starting: false });
    }
  },
  chooseQuant: (family, quant) => set((state) => {
    const quants = { ...state.quants };
    if (quant === null) delete quants[family];
    else quants[family] = quant;
    return { quants };
  }),
  clearInstallProblem: () => set({ installProblem: null }),
}));
