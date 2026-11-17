import { create } from "zustand";
import { api, type SetupComponent } from "../../lib/api";
import { art, type ModelCard } from "../../lib/art";
import { CatalogFailure } from "../../lib/catalog";
import { familiesApi, type Installed, type Overview } from "../../lib/families";
import { consentOfFamily, consentOfSet, consentOfUpdate, engineNeed, engineOf, familyOf, isEmpty, membersOf, type Consent } from "./familiesLogic";

/** A refusal or failure told in the service's own words with its stable code. */
export type Trouble = { code: string; detail: string };

const trouble = (problem: unknown): Trouble =>
  problem instanceof CatalogFailure ? { code: problem.code, detail: problem.message } : { code: "window", detail: problem instanceof Error ? problem.message : String(problem) };

/** What the last install answered with the question it was asked: the models that install and will not run, the files left as they are. */
export type Last = { answer: Installed; consent: Consent };

type State = {
  overview: Overview | null;
  /** The model cards and the downloads of /setup/status: what the engine builds of a family are and whether they are on disk. */
  cards: Pick<ModelCard, "id" | "family" | "components" | "unavailable">[];
  components: Pick<SetupComponent, "id" | "name" | "size" | "installed">[];
  phase: "idle" | "loading" | "ready" | "failed";
  problem: Trouble | null;
  /** The install being asked about: what, how big, and whether the free space holds it. */
  asking: Consent | null;
  starting: boolean;
  /** The families whose quantization the person chose on a card, by family id. */
  quants: Record<string, string>;
  last: Last | null;
  installProblem: Trouble | null;
  refreshing: boolean;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  ask: (consent: Consent | null) => void;
  /** Asks for a family at the quantization chosen on its card, or at the program's pick; `only` narrows it to named files. */
  askFamily: (id: string, only?: string[], pick?: boolean) => void;
  askSet: (id: string) => void;
  /** Asks again for the answered install with `update` on. */
  askUpdate: () => void;
  start: () => Promise<boolean>;
  chooseQuant: (family: string, quant: string | null) => void;
  clearInstallProblem: () => void;
  clearLast: () => void;
};

/** The newest request of `load` wins: an older answer arriving late is dropped. */
let sequence = 0;

export const useFamilies = create<State>((set, get) => ({
  overview: null,
  cards: [],
  components: [],
  phase: "idle",
  problem: null,
  asking: null,
  starting: false,
  quants: {},
  last: null,
  installProblem: null,
  refreshing: false,
  load: async () => {
    const mine = ++sequence;
    if (get().overview === null) set({ phase: "loading" });
    try {
      const [overview, cards, status] = await Promise.all([familiesApi.overview(), art.models(), api.setupStatus()]);
      if (mine === sequence) set({ overview, cards, components: status.components, phase: "ready", problem: null });
    } catch (problem) {
      if (mine === sequence) set({ phase: "failed", problem: trouble(problem) });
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
  ask: (consent) => set({ asking: consent, installProblem: null, last: null }),
  askFamily: (id, only, pick = false) => {
    const { overview, quants, cards, components } = get();
    const family = familyOf(overview, id);
    if (!overview || !family) return;
    get().ask(consentOfFamily(overview, family, pick ? null : quants[id] ?? null, only, only ? [] : engineNeed(family, cards, components)));
  },
  askSet: (id) => {
    const { overview, cards, components } = get();
    const target = overview?.sets.find((one) => one.id === id);
    if (!overview || !target) return;
    get().ask(consentOfSet(overview, target, membersOf(overview, target), engineOf(overview, { set: id }, cards, components)));
  },
  askUpdate: () => {
    const { overview, last, cards, components } = get();
    if (!overview || !last) return;
    const consent = consentOfUpdate(overview, last.consent, engineOf(overview, last.consent.ask, cards, components));
    if (consent) get().ask(consent);
  },
  start: async () => {
    const consent = get().asking;
    if (!consent || isEmpty(consent)) return false;
    set({ starting: true, installProblem: null });
    try {
      const answer = await familiesApi.install(consent.ask);
      set({ last: { answer, consent }, asking: null });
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
  clearLast: () => set({ last: null }),
}));;
