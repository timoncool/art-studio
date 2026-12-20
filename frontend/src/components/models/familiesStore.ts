import { create } from "zustand";
import { api, SetupError, type SetupComponent } from "../../lib/api";
import { art, ArtError, type ModelCard } from "../../lib/art";
import { familiesApi, type Installed, type Overview } from "../../lib/families";
import i18n from "../../lib/i18n";
import { notify } from "../../lib/notices";
import { consentOfFamily, consentOfSet, consentOfUpdate, engineNeed, engineOf, familyOf, isEmpty, type Consent, type Refreshed } from "./familiesLogic";
import { failureView, type FailureView } from "./modelsLogic";

export type Trouble = FailureView;

export function restrictedAccess(model: Pick<Overview["families"][number], "access" | "original_access">) {
  return model.access === "on_request" || model.original_access === "on_request";
}

/** Only called from an explicit catalogue Download action. Updates and accessories keep their own confirmation. */
export async function downloadBase(target: { family: string; only?: string[] } | { set: string }, reload?: () => void) {
  const { overview, cards, components, quants, start, starting, refreshing } = useFamilies.getState();
  if (!overview || starting || refreshing) return;
  let plan: Consent;
  if ("family" in target) {
    const family = familyOf(overview, target.family);
    if (!family) return;
    plan = consentOfFamily(overview, family, quants[family.id] ?? null, target.only, target.only ? [] : engineNeed(family, cards, components));
    // An individual file must never silently expand to an entire variant.
    if (target.only && !plan.ask.only) return;
  } else {
    const set = overview.sets.find(one => one.id === target.set);
    if (!set) return;
    plan = consentOfSet(overview, set, engineOf(overview, target, cards, components));
  }
  if (await start(plan)) reload?.();
}

export function troubleOf(problem: unknown): Trouble {
  if (problem instanceof ArtError) return { ...failureView(null), code: problem.code, text: problem.message.trim() || null };
  if (problem instanceof SetupError) return { ...failureView(null), code: problem.code, text: problem.detail.trim() || null };
  return failureView(problem);
}

const planChanged = () => ({ asking: null, failed: null, installProblem: { ...failureView(null), text: i18n.t("create.parts.downloadPlanChanged") } });

export type Last = { answer: Installed; consent: Consent };

type State = {
  overview: Overview | null;
  cards: Pick<ModelCard, "id" | "family" | "components" | "unavailable">[];
  components: Pick<SetupComponent, "id" | "name" | "size" | "installed">[];
  phase: "idle" | "loading" | "ready" | "failed";
  problem: Trouble | null;
  asking: Consent | null;
  starting: boolean;
  quants: Record<string, string>;
  last: Last | null;
  installProblem: Trouble | null;
  failed: Consent | null;
  refreshing: boolean;
  catalogueBeforeRefresh: Overview | null;
  refreshed: Refreshed;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  ask: (consent: Consent | null) => void;
  askFamily: (id: string, only?: string[], pick?: boolean) => void;
  askSet: (id: string) => void;
  askUpdate: () => void;
  start: (direct?: Consent) => Promise<boolean>;
  chooseQuant: (family: string, quant: string | null) => void;
  clearInstallProblem: () => void;
  retryInstall: () => void;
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
  failed: null,
  refreshing: false,
  catalogueBeforeRefresh: null,
  refreshed: null,
  load: async () => {
    const mine = ++sequence;
    if (get().overview === null) set({ phase: "loading" });
    try {
      const [overview, cards, status] = await Promise.all([familiesApi.overview(), art.models(), api.setupStatus()]);
      if (mine === sequence) set((state) => ({
        overview, cards, components: status.components, phase: "ready", problem: null,
        // The same family ID can point to a new licence, file set or engine after refresh.
        ...(state.overview && state.overview.revision !== overview.revision && !state.starting &&
          (state.asking || state.failed) ? planChanged() : {}),
        refreshed: !state.refreshing && overview.checked_at !== state.overview?.checked_at ? null : state.refreshed,
      }));
    } catch (problem) {
      if (mine === sequence) set((state) => ({ phase: state.overview ? "ready" : "failed", problem: troubleOf(problem) }));
    }
  },
  refresh: async () => {
    const { refreshing, overview: before } = get();
    if (refreshing) return;
    set({ refreshing: true, catalogueBeforeRefresh: before, installProblem: null, failed: null });
    let refreshed: Refreshed = null;
    let failure: Trouble | null = null;
    try {
      const { taken } = await familiesApi.refresh();
      if (taken !== "newer" && taken !== "same" && taken !== "older") throw new SetupError("invalid_refresh_result", "");
      refreshed = taken;
    } catch (problem) {
      failure = troubleOf(problem);
    }
    await get().load();
    const { overview, problem } = get();
    const code = failure?.code;
    const inCatalogue = !problem && code && (code === overview?.refused?.code || (code === "offline" && overview?.offline));
    set({ refreshing: false, catalogueBeforeRefresh: null, refreshed: problem ? null : refreshed, installProblem: inCatalogue ? null : failure ?? get().installProblem });
  },
  ask: (consent) => set({ asking: consent, installProblem: null, failed: null, last: null }),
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
    get().ask(consentOfSet(overview, target, engineOf(overview, { set: id }, cards, components)));
  },
  askUpdate: () => {
    const { overview, last, cards, components } = get();
    if (!overview || !last) return;
    // A one-file question only confirms a missing file. An outdated-file reply needs a new review.
    if (last.consent.canConfirm) {
      set({ ...planChanged(), last: null });
      return;
    }
    const consent = consentOfUpdate(overview, last.consent, engineOf(overview, last.consent.ask, cards, components));
    if (consent) get().ask(consent);
  },
  start: async (direct) => {
    const { asking, starting, refreshing } = get();
    if (direct && asking) return false;
    const consent = direct ?? asking;
    if (direct && (direct.fits === false || direct.canConfirm || direct.modelTerms.some(restrictedAccess))) {
      get().ask(direct);
      return false;
    }
    if (starting || refreshing || !consent || isEmpty(consent)) return false;
    set({ starting: true, installProblem: null, failed: null, last: null });
    try {
      if (get().asking !== asking) return false;
      if (consent.canConfirm && !consent.canConfirm(consent.ask)) {
        set(planChanged());
        return false;
      }
      const answer = await familiesApi.install(consent.ask);
      set({ last: { answer, consent }, asking: null });
      if ("download" in answer) notify(i18n.t("models.families.started", { name: consent.name }), "success");
      else if (!answer.outdated.files.length && !answer.wont_run.length) notify(i18n.t("models.families.alreadyWhole", { name: consent.name }));
      await get().load();
      return true;
    } catch (problem) {
      set({ installProblem: troubleOf(problem), failed: consent, asking: null });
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
  clearInstallProblem: () => set({ installProblem: null, failed: null }),
  retryInstall: () => {
    const { failed, starting } = get();
    if (starting) return;
    if (failed?.canConfirm && !failed.canConfirm(failed.ask)) set(planChanged());
    else if (failed) get().ask(failed);
    else void get().refresh();
  },
  clearLast: () => set({ last: null }),
}));
